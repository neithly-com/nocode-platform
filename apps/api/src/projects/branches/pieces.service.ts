import { Inject, Injectable } from "@nestjs/common";
import { applicationsTable, type Db, draftsTable, projectsTable } from "@repo/db";
import { SDK_FOLDER } from "@repo/extensions/apply";
import { projectRuntime } from "@repo/extensions/project-runtime";
import { type Piece, projectName } from "@repo/generator";
import type { addPieceSchema } from "@repo/schemas";
import { and, asc, eq } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import { sdkFiles } from "#src/extensions/sdk-files";
import { withImports, withoutAddedImports } from "#src/projects/branches/added-imports";
import { BranchCommits } from "#src/projects/branches/branch-commits.service";
import { DraftsService } from "#src/projects/branches/drafts.service";
import { type ReadShown, shownFiles } from "#src/projects/branches/shown-files";
import { ExecutorClient, ExecutorError, isMissing } from "#src/projects/repository/executor-client";
import { PIECE_MARKS, RepositoryService } from "#src/projects/repository/repository.service";

const SCHEMA = "packages/db/src/schema.ts";
const ENGINE_EXPORT = 'export * from "@repo/workflow/tables";';
const USERS_EXPORT = 'export * from "./tables/auth-users.table";';
const DEFAULT_PORT = 3000;
const WORKFLOW_FILE = /^apps\/([^/]+)\/src\/.+\.workflow\.ts$/;

/**
 * The schema of the database when the engine comes and the project has tables: the export of the
 * engine's added after them. A merge of the two texts would conflict, as both write the same line.
 */
function withEngineTables(current: string, after: string) {
  if (current.includes(ENGINE_EXPORT)) return current;
  const lines = after.split("\n");
  // The line the generator writes above it, which says whose tables these are.
  const comment = lines[lines.indexOf(ENGINE_EXPORT) - 1];
  const kept = current.replace(/^export \{\};\n?/m, "").trimEnd();
  return `${kept}\n${comment}\n${ENGINE_EXPORT}\n`;
}

type Json = { [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const CLASH = Symbol("clash");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What `after` changes of `before`, put on `current` by key: an entry added, changed or removed is
 * so in `current` too, when `current` still holds what `before` did there. `CLASH` when `current`
 * changed the same entry otherwise; `undefined` is an entry that is not there.
 */
function applyChanges(current: unknown, before: unknown, after: unknown): unknown {
  if (same(before, after) || same(current, after)) return current;
  if (same(current, before)) return after;
  if (!isObject(current) || !isObject(before) || !isObject(after)) return CLASH;
  const merged: Json = { ...current };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const next = applyChanges(current[key], before[key], after[key]);
    if (next === CLASH) return CLASH;
    if (next === undefined) delete merged[key];
    else merged[key] = next;
  }
  return merged;
}

/** A `package.json` merged by its entries, formatted as the one it is merged into. */
function mergedManifest(current: string, before: string, after: string) {
  try {
    const merged = applyChanges(JSON.parse(current), JSON.parse(before), JSON.parse(after));
    if (merged === CLASH || !isObject(merged)) return undefined;
    return `${JSON.stringify(merged, null, 2)}${current.endsWith("\n") ? "\n" : ""}`;
  } catch {
    return undefined;
  }
}

const changedSince = (path: string) =>
  new ExecutorError(
    409,
    "file_exists",
    `${path} was changed since the tool wrote it: the piece cannot be added to it`,
    undefined,
    // The console names it.
    path,
  );

/**
 * The schema of the database when the signed-in users come and the project has tables (ADR 0069):
 * theirs exported after them, for the same reason, with the comment the generator writes above it.
 */
function withUsersTable(current: string, after: string) {
  if (current.includes(USERS_EXPORT)) return current;
  const lines = after.split("\n");
  const at = lines.indexOf(USERS_EXPORT);
  const added = lines.slice(at - 1, at + 1);
  const kept = current.split("\n").filter((line) => line !== "export {};");
  const last = kept.findLastIndex((line) => line.includes(' from "./tables/'));
  // With no table, after the comment at the top of the file.
  kept.splice(last === -1 ? 1 : last + 1, 0, ...added);
  return kept.join("\n");
}

/**
 * Adds to a branch the database, the engine or the signed-in users it lacks (ADR 0025), as drafts, all or none: the
 * files of the piece, and its share of those the project has, merged with what was changed there.
 */
@Injectable()
export class PiecesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
  ) {}

  async add(projectId: string, { branch, piece }: z.output<typeof addPieceSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, branch);
    const { branches } = await this.executor.describeWorkspace(projectId);
    const head = branches.find((known) => known.name === branch)?.head;
    if (head === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${branch} with a commit`);
    }
    const read = await shownFiles(this.db, this.executor, { projectId, branch, head });
    const present: Piece[] = [];
    for (const [known, path] of PIECE_MARKS) {
      if (await read(path)) present.push(known);
    }
    if (present.includes(piece)) return { files: [] };
    const apps = await this.apps(projectId, branch, read);
    if (piece === "engine" && apps.length === 0) {
      throw new ExecutorError(409, "invalid", "The workflow engine needs an API: add one first");
    }
    if (piece === "users" && apps.length === 0) {
      throw new ExecutorError(409, "invalid", "Signed-in users need an API: add one first");
    }
    const added: Piece[] = [piece];
    // A project given a workflow before #1147 has no engine, and does not build without it: it
    // comes with its database.
    if (
      piece === "database" &&
      !present.includes("engine") &&
      (await this.hasWorkflow(projectId, branch, apps, read))
    ) {
      added.push("engine");
    }
    const title = await this.title(projectId, read);
    const before = await this.repositories.filesOf(title, apps, present);
    const after = await this.repositories.filesOf(title, apps, [...present, ...added]);

    const drafts: {
      path: string;
      content: string | null;
      base: string;
      baseSha: string | null;
      previous?: string | null;
    }[] = [];
    for (const [path, content] of after) {
      const then = before.get(path);
      if (then === content) continue;
      const now = await read(path);
      if (!now) {
        // A file the project had and removed stays removed.
        if (then === undefined) drafts.push({ path, content, base: head, baseSha: null });
        continue;
      }
      const merged = await this.merged(
        { projectId, branch, path },
        piece,
        now.content,
        then,
        content,
      );
      if (merged !== now.content) drafts.push({ ...now, path, content: merged });
    }
    // What only a project without the piece holds, such as the admin API with no engine.
    const givenUp: { path: string; previous: string | null }[] = [];
    for (const [path, then] of before) {
      if (after.has(path)) continue;
      const now = await read(path);
      if (now?.content !== then) continue;
      // One only a draft adds is given up: the branch has no file to delete.
      if (now.baseSha === null) givenUp.push({ path, previous: now.previous });
      else drafts.push({ ...now, path, content: null });
    }
    if (piece === "users")
      drafts.push(...(await this.runtime(projectId, branch, head, read, givenUp)));
    await this.drafts.saveMany(projectId, { branch, drafts, remove: givenUp });
    await this.record(projectId, branch, title, apps, present, added);
    return { files: drafts.map((draft) => draft.path).toSorted() };
  }

  /** What the pieces brought, as an update of the code of the tool writes it. */
  private async record(
    projectId: string,
    branch: string,
    title: string,
    apps: readonly { id: string; port: number }[],
    present: readonly Piece[],
    added: readonly Piece[],
  ) {
    const [then, now] = await Promise.all(
      [present, [...present, ...added]].map((pieces) =>
        this.repositories.toolFiles(title, apps, pieces),
      ),
    );
    const before = new Map(then!.map((file) => [file.path, file.content]));
    await this.repositories.recordToolAdditions(
      projectId,
      branch,
      now!.flatMap(({ path, content }) =>
        before.get(path) === content ? [] : [{ path, content, before: before.get(path) }],
      ),
    );
  }

  /**
   * The runtime of the extensions as the tool has it today, where the project has one: the guard of
   * the signed-in users asks it who calls, which one made before it cannot say (ADR 0069).
   */
  private async runtime(
    projectId: string,
    branch: string,
    head: string,
    read: ReadShown,
    givenUp: { path: string; previous: string | null }[],
  ) {
    if (!(await read(`${SDK_FOLDER}/package.json`))) return [];
    // The signed-in users come with the database they are kept in.
    const files = await Promise.all(
      projectRuntime(sdkFiles(), { database: true }).map(async (file) => {
        const path = `${SDK_FOLDER}/${file.path}`;
        if (file.content === null) {
          const former = await read(path);
          if (!former) return [];
          // One only a draft adds is given up, as above: the branch has no file to delete.
          if (former.baseSha === null) givenUp.push({ path, previous: former.previous });
          return former.baseSha === null ? [] : [{ ...former, path, content: null }];
        }
        const { content } = await this.repositories.format(projectId, {
          branch,
          path,
          content: file.content,
        });
        const now = await read(path);
        if (now?.content === content) return [];
        return [{ ...(now ?? { base: head, baseSha: null }), path, content }];
      }),
    );
    return files.flat();
  }

  private async merged(
    file: { projectId: string; branch: string; path: string },
    piece: Piece,
    current: string,
    before: string | undefined,
    after: string,
  ) {
    const { projectId, path } = file;
    if (current === after) return current;
    if (before !== undefined) {
      if (current === before) return after;
      if (path === SCHEMA) {
        return piece === "users"
          ? withUsersTable(current, after)
          : withEngineTables(current, after);
      }
      const merge = await this.executor.mergeTexts(projectId, {
        ours: current,
        ancestor: before,
        theirs: after,
      });
      if (merge.conflicts === 0) return merge.content;
      // The README is the project's own: its text stays.
      if (path === "README.md") return current;
      if (path.endsWith(".ts")) {
        const merged = await this.mergedAroundImports(file, current, before, after);
        if (merged !== undefined) return merged;
      }
      // A dependency added by hand beside those the piece adds is one line next to another, which
      // a merge of lines takes for a clash (test of 2026-12-23, retour 3-dev 1).
      if (path.endsWith("/package.json")) {
        const merged = mergedManifest(current, before, after);
        if (merged !== undefined) return merged;
      }
    }
    throw changedSince(path);
  }

  /** The merge with the imports added since set aside, or nothing when more than they clash. */
  private async mergedAroundImports(
    { projectId, branch, path }: { projectId: string; branch: string; path: string },
    current: string,
    before: string,
    after: string,
  ) {
    const { rest, added } = withoutAddedImports(current, before, after);
    if (added.length === 0) return undefined;
    const merge = await this.executor.mergeTexts(projectId, {
      ours: rest,
      ancestor: before,
      theirs: after,
    });
    if (merge.conflicts > 0) return undefined;
    const content = withImports(merge.content, added);
    try {
      return (await this.repositories.format(projectId, { branch, path, content })).content;
    } catch (error) {
      // A file written by hand that does not parse: the refusal is the one that names it.
      if (error instanceof ExecutorError && error.problem === "unformatted") return undefined;
      throw error;
    }
  }

  /** The APIs the tool wrote on the branch, committed or not, the first declared first. */
  private async apps(projectId: string, branch: string, read: ReadShown) {
    let committed: string[] = [];
    try {
      const { entries } = await this.executor.tree(projectId, branch, "apps");
      committed = entries.flatMap((entry) => (entry.type === "folder" ? [entry.name] : []));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const drafted = await this.db
      .select({ path: draftsTable.path })
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch)));
    const folders = new Set([
      ...committed,
      ...drafted.flatMap(({ path }) => /^apps\/([^/]+)\//.exec(path)?.[1] ?? []),
    ]);
    const declared = await this.db
      .select({ slug: applicationsTable.slug })
      .from(applicationsTable)
      .where(eq(applicationsTable.projectId, projectId))
      .orderBy(asc(applicationsTable.createdAt), asc(applicationsTable.id));
    const rank = (folder: string) => {
      const at = declared.findIndex(({ slug }) => slug === folder);
      return at === -1 ? declared.length : at;
    };
    const apps: { id: string; port: number }[] = [];
    for (const id of [...folders].toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b))) {
      if (!(await read(`apps/${id}/src/admin/admin.module.ts`))) continue;
      const env = await read(`apps/${id}/.env.example`);
      apps.push({
        id,
        port: Number(/^PORT=(\d+)\s*$/m.exec(env?.content ?? "")?.[1] ?? DEFAULT_PORT),
      });
    }
    return apps;
  }

  /** Whether one of those APIs has a workflow on the branch, committed or not. */
  private async hasWorkflow(
    projectId: string,
    branch: string,
    apps: readonly { id: string }[],
    read: ReadShown,
  ) {
    const { paths } = await this.executor.fileList(projectId, branch);
    const drafted = await this.db
      .select({ path: draftsTable.path })
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch)));
    for (const path of [...paths, ...drafted.map((draft) => draft.path)]) {
      const folder = WORKFLOW_FILE.exec(path)?.[1];
      // Read, as a draft may delete it.
      if (apps.some(({ id }) => id === folder) && (await read(path))) return true;
    }
    return false;
  }

  /** The name the tool gave the monorepo, which the volumes of its databases take. */
  private async title(projectId: string, read: ReadShown) {
    const manifest = await read("package.json");
    const { name } = JSON.parse(manifest?.content ?? "{}") as { name?: string };
    const readme = await read("README.md");
    const heading = /^# (.+)$/m.exec(readme?.content ?? "")?.[1]?.trim() ?? "";
    if (name !== undefined && projectName(heading) === name) return heading;
    if (name !== undefined) return name;
    const [project] = await this.db
      .select({ slug: projectsTable.slug })
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId));
    return project!.slug;
  }
}
