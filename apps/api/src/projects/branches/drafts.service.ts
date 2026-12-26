import { createHash } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Db, accountsTable, draftsTable, environmentsTable } from "@repo/db";
import { afterDeletion, type DeletedFile, deletedFile } from "@repo/element-index";
import { SDK_FOLDER } from "@repo/extensions/apply";
import { LOCK_FILE, readLock } from "@repo/extensions/lock";
import {
  type BlockingMigrations,
  type MigrationFix,
  type MigrationTrial,
  type commitDraftsSchema,
  commitTitleProblem,
  type Draft,
  type DraftSummary,
  draftConflicts,
  findSecrets,
  MAX_DRAFT_LENGTH,
  type MigrationHint,
  type deleteFileSchema,
  type moveDraftSchema,
  type RepositorySearch,
  type saveDraftSchema,
  type saveDraftsSchema,
  type startChecksSchema,
  type startLockfileSchema,
  type startMigrationsSchema,
} from "@repo/schemas";
import { scriptRuleRefusal } from "@repo/schemas/builds";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { z } from "zod";

import { DB } from "#src/database";
import { inBackground } from "#src/projects/background";
import { BranchCommits } from "#src/projects/branches/branch-commits.service";
import { composeRenames } from "#src/projects/branches/column-renames";
import { type ReadShown, shownFiles } from "#src/projects/branches/shown-files";
import { DevService } from "#src/projects/dev/dev.service";
import type { CommitAuthor } from "#src/projects/repository/commit-author";
import {
  ExecutorClient,
  ExecutorError,
  ifUnreadable,
  isMissing,
} from "#src/projects/repository/executor-client";
import { isIgnored } from "#src/projects/repository/ignored-paths";
import { RepositoryService } from "#src/projects/repository/repository.service";
import { refuse } from "#src/refusals";

type Row = typeof draftsTable.$inferSelect;

const kindOf = (row: Row): DraftSummary["kind"] =>
  row.content === null ? "deleted" : row.baseSha === null ? "added" : "modified";

const draftOf = (row: Row): Draft => ({
  branch: row.branch,
  path: row.path,
  content: row.content,
  encoding: row.encoding,
  base: row.base,
  baseSha: row.baseSha,
  updatedAt: row.updatedAt.toISOString(),
  savedBy: row.savedBy,
  renames: row.renames,
});

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** A file whose imports the editor wrote again, as the API receives it. */
type Rewrite = z.output<typeof moveDraftSchema>["rewrites"][number];

/** What a draft holds, as a commit writes it: its text, or its bytes. */
const bytesOf = (content: string, encoding: Row["encoding"]) =>
  encoding === "base64" ? Buffer.from(content, "base64") : Buffer.from(content);

/** The id git gives a file as a blob: equal to the branch's, the file is the branch's. */
const blobOf = (bytes: Buffer) =>
  createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/**
 * The drafts of the editor (ADR 0019): kept by the platform, by branch and path, saved as they
 * are typed; merged with what the branch committed since; committed together, after which they go.
 */
/**
 * What a package change writes (ADR 0089): the manifests, the decision on install scripts and the
 * lockfile. Drafts of these written by one call are one change: given up and committed together.
 */
const PACKAGE_FILE = /(?:^|\/)package\.json$|^pnpm-(?:workspace|lock)\.yaml$/;
const PACKAGE_FILE_SQL = "(^|/)package\\.json$|^pnpm-(workspace|lock)\\.yaml$";
const LOCKFILE = "pnpm-lock.yaml";

@Injectable()
export class DraftsService {
  private readonly logger = new Logger(DraftsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(DevService) private readonly dev: DevService,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
  ) {}

  /**
   * A branch as the editor shows it: its head, and a reader of its files, the drafts over the head.
   * What an extension is written over, so that a draft already there is kept and merged, not lost.
   */
  async shown(projectId: string, branch: string): Promise<{ head: string; read: ReadShown }> {
    await this.repositories.existing(projectId);
    const { branches } = await this.executor.describeWorkspace(projectId);
    const head = branches.find((known) => known.name === branch)?.head;
    if (head === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${branch} with a commit`);
    }
    return { head, read: await shownFiles(this.db, this.executor, { projectId, branch, head }) };
  }

  private where(projectId: string, branch: string, path: string) {
    return and(
      eq(draftsTable.projectId, projectId),
      eq(draftsTable.branch, branch),
      eq(draftsTable.path, path),
    );
  }

  /** The row as it was read: unchanged since, by its text and base (a timestamp read in
   * JavaScript loses its microseconds). */
  /**
   * The `.gitkeep` that a commit adds or removes by itself (#499): git keeps no empty folder, so an
   * empty `.gitkeep` holds one. It goes when the commit puts a file in its folder, and comes back
   * when the commit empties a folder of its files, unless the commit deletes a whole folder (several
   * files, all under it: the folder is to go). Only an empty `.gitkeep` is the tool's own:
   * one with a text is the project's and stays.
   */
  private async gitkeepChanges(
    projectId: string,
    branch: string,
    rows: readonly Row[],
  ): Promise<{ path: string; content: string | null }[]> {
    const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const touched = rows.filter((row) => !row.path.endsWith("/.gitkeep"));
    const deletions = touched.filter((row) => row.content === null);
    // Several files, all under one folder: a folder deleted. One file alone is a file deleted: its
    // folder, emptied, stays (a folder of one file deleted from the explorer keeps its `.gitkeep`
    // all the same: nothing in the commit tells the two apart).
    const wholeFolder = (folder: string) =>
      deletions.length > 1 && deletions.every((row) => row.path.startsWith(`${folder}/`));
    // A folder deleted with others (an application: its subfolders are emptied by the same
    // commit): one of its ancestors is left with no file at all. Its subfolders go with it, so none
    // gets a `.gitkeep` back, and one it had goes (G8). Read from the branch's file list; where it
    // cannot be read, only a folder deleted whole by its own files counts.
    let left: readonly string[] | undefined;
    try {
      const gone = new Set(deletions.map((row) => row.path));
      const { paths } = await this.executor.fileList(projectId, branch);
      left = [
        ...paths.filter((path) => !gone.has(path)),
        ...touched.filter((row) => row.content !== null).map((row) => row.path),
      ].filter((path) => !path.endsWith("/.gitkeep"));
    } catch {
      left = undefined;
    }
    const goes = (folder: string) => {
      if (wholeFolder(folder)) return true;
      if (deletions.length < 2 || !left) return false;
      for (let at = folder.indexOf("/"); at !== -1; at = folder.indexOf("/", at + 1)) {
        const above = folder.slice(0, at + 1);
        if (!left.some((path) => path.startsWith(above))) return true;
      }
      return !left.some((path) => path.startsWith(`${folder}/`));
    };
    const changes: { path: string; content: string | null }[] = [];
    for (const folder of new Set(touched.map((row) => folderOf(row.path)))) {
      if (folder === "") continue;
      const keep = `${folder}/.gitkeep`;
      // The commit says what it does to the keeper itself: nothing more to do.
      if (rows.some((row) => row.path === keep)) continue;
      let entries: { path: string; type: string; size: number | null }[] = [];
      try {
        entries = (await this.executor.tree(projectId, branch, folder)).entries;
      } catch {
        // A folder the branch does not have: nothing there to take away, and one to put back only
        // if it had held something.
        continue;
      }
      const after = new Set(entries.map((entry) => entry.path));
      for (const row of touched.filter((item) => folderOf(item.path) === folder)) {
        if (row.content === null) after.delete(row.path);
        else after.add(row.path);
      }
      const held = entries.find((entry) => entry.path === keep);
      after.delete(keep);
      if (held && held.size === 0 && after.size > 0) {
        changes.push({ path: keep, content: null });
      } else if (!held && after.size === 0 && !goes(folder)) {
        changes.push({ path: keep, content: "" });
      } else if (held && held.size === 0 && after.size === 0 && goes(folder)) {
        changes.push({ path: keep, content: null });
      }
    }
    return [...changes, ...(await this.staleKeepers(projectId, branch, rows, changes))];
  }

  /**
   * The empty `.gitkeep` files that older commits left beside other files, in folders this commit
   * does not touch (feedback p. 10): they hold nothing, and go with it. A folder holds something
   * when any path is under it, a file of a subfolder too.
   */
  private async staleKeepers(
    projectId: string,
    branch: string,
    rows: readonly Row[],
    decided: readonly { path: string }[],
  ): Promise<{ path: string; content: null }[]> {
    let paths: readonly string[];
    try {
      ({ paths } = await this.executor.fileList(projectId, branch));
    } catch {
      return [];
    }
    const said = new Set([...rows.map((row) => row.path), ...decided.map((change) => change.path)]);
    // The folders the commit touches are settled above, by what it leaves in them.
    const touched = new Set(rows.map((row) => row.path.slice(0, row.path.lastIndexOf("/") + 1)));
    const candidates = paths.filter(
      (path) =>
        path.endsWith("/.gitkeep") &&
        !said.has(path) &&
        !touched.has(path.slice(0, -".gitkeep".length)) &&
        paths.some(
          (other) => other !== path && other.startsWith(path.slice(0, -".gitkeep".length)),
        ),
    );
    const stale: { path: string; content: null }[] = [];
    for (const keep of candidates) {
      const folder = keep.slice(0, -"/.gitkeep".length);
      try {
        const { entries } = await this.executor.tree(projectId, branch, folder);
        // Only an empty one is the tool's own: one with a text is the project's, and stays.
        if (entries.find((entry) => entry.path === keep)?.size === 0) {
          stale.push({ path: keep, content: null });
        }
      } catch {
        // Gone meanwhile: nothing to take away.
      }
    }
    return stale;
  }

  private unchanged(row: Row) {
    return and(
      this.where(row.projectId, row.branch, row.path),
      sql`${draftsTable.content} is not distinct from ${row.content}`,
      eq(draftsTable.base, row.base),
    );
  }

  private async row(projectId: string, branch: string, path: string) {
    const [row] = await this.db
      .select()
      .from(draftsTable)
      .where(this.where(projectId, branch, path));
    if (!row) throw new ExecutorError(404, "not_found", `No draft of ${path} on ${branch}`);
    return row;
  }

  /** The drafts of a branch, each with whether the branch changed its file since it started. */
  async list(projectId: string, branch: string) {
    await this.repositories.existing(projectId);
    const rows = await this.db
      .select()
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch)))
      // By code point, as git sorts paths: not by the collation of the database.
      .then((found) => found.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
    const status = await this.executor.status(projectId, {
      branch,
      paths: rows.map((row) => row.path),
    });
    const current = new Map(status.files.map((file) => [file.path, file.sha]));
    return {
      branch,
      head: status.head,
      drafts: rows.map((row) => ({
        path: row.path,
        kind: kindOf(row),
        encoding: row.encoding,
        base: row.base,
        baseSha: row.baseSha,
        updatedAt: row.updatedAt.toISOString(),
        savedBy: row.savedBy,
        stale: (current.get(row.path) ?? null) !== row.baseSha,
        conflicted: row.encoding === "utf-8" && draftConflicts(row.content ?? ""),
      })),
    };
  }

  /**
   * Starts the checks of a branch: with `drafts`, of its drafts over its head, each as it is saved
   * (a deleted file, a binary one); the commit alone otherwise, or when it has none.
   */
  async startChecks(projectId: string, body: z.output<typeof startChecksSchema>) {
    await this.repositories.existing(projectId);
    if (!body.drafts) return this.executor.startChecks(projectId, body.branch);
    const rows = await this.db
      .select({
        path: draftsTable.path,
        content: draftsTable.content,
        encoding: draftsTable.encoding,
        updatedAt: draftsTable.updatedAt,
      })
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, body.branch)));
    if (rows.length === 0) return this.executor.startChecks(projectId, body.branch);
    // By code point, as git sorts paths, so the job lists them as the commit would.
    const sorted = rows.toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const savedAt = Math.max(...rows.map((row) => row.updatedAt.getTime()));
    // As the commit will write them: its `format:check` would otherwise fail on a draft the
    // commit formats anyway, a Markdown file written with no final newline for one (test of
    // 2026-12-23: a commit stopped by the checks for a NOTES.md).
    const changes = await this.repositories.formatChanges(
      projectId,
      body.branch,
      sorted.map(({ path, content, encoding }) => ({ path, content, encoding })),
    );
    return this.executor.startChecks(projectId, body.branch, {
      savedAt: new Date(savedAt).toISOString(),
      changes,
    });
  }

  /**
   * A search in the files of a branch, as the editor shows them: each draft of the branch in
   * place of its file, a deleted one hiding it. The executor reads and matches (Ctrl Maj F).
   */
  async search(projectId: string, query: RepositorySearch) {
    await this.repositories.existing(projectId);
    const drafts = await this.db
      .select({
        path: draftsTable.path,
        content: draftsTable.content,
        encoding: draftsTable.encoding,
      })
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, query.branch)));
    return this.executor.search(projectId, {
      ...query,
      // A binary draft hides its file, which the search leaves out as any binary file: its
      // base64 is no text to search.
      drafts: drafts.map(({ path, content, encoding }) => ({
        path,
        content: encoding === "base64" ? null : content,
      })),
    });
  }

  async get(projectId: string, branch: string, path: string, account?: string) {
    await this.repositories.existing(projectId);
    const row = await this.row(projectId, branch, path);
    const [author] =
      row.savedByAccount === null
        ? []
        : await this.db
            .select({ name: accountsTable.name })
            .from(accountsTable)
            .where(eq(accountsTable.id, row.savedByAccount));
    return {
      ...draftOf(row),
      savedByName: author?.name ?? null,
      savedByMe: account !== undefined && row.savedByAccount === account,
    };
  }

  /**
   * Makes the saves of the drafts of a branch wait for each other until the transaction ends: two
   * that both find no draft of a file lock no row, and the later one would write over the other.
   */
  private async oneSaveAtATime(tx: Tx, projectId: string, branch: string) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`drafts:${projectId}:${branch}`}, 0))`,
    );
  }

  /**
   * Refuses a text typed over a draft that is no longer the one there (`previous`, the
   * `updatedAt` the tool gave it; null, no draft): another tab, or someone else, saved it since,
   * and the last save would win over a text the editor never showed. Locks the draft until the
   * transaction ends, so that no save lands between the check and the write. A draft gone since
   * is no conflict: the text typed makes it again.
   */
  private async refuseChanged(
    tx: Tx,
    projectId: string,
    branch: string,
    path: string,
    previous: string | null | undefined,
    typed?: { content: string | null; encoding: string; ancestor: string | undefined },
  ): Promise<{ content: string; conflicts: number } | undefined> {
    if (previous === undefined) return undefined;
    const [current] = await tx
      .select({
        updatedAt: draftsTable.updatedAt,
        content: draftsTable.content,
        encoding: draftsTable.encoding,
      })
      .from(draftsTable)
      .where(this.where(projectId, branch, path))
      .for("update");
    // Compared as the tool gave it, in milliseconds: the same value read the same way.
    if (!current || (previous !== null && current.updatedAt.getTime() === Date.parse(previous))) {
      return undefined;
    }
    // Saved since, by another tab or someone else (ADR 0034): a text file whose ancestor the page
    // says is merged as git does, theirs and this one; any other save is refused, as the last would
    // win over a text the editor never showed.
    if (
      typed?.ancestor !== undefined &&
      typed.content !== null &&
      typed.encoding === "utf-8" &&
      current.encoding === "utf-8" &&
      current.content !== null
    ) {
      return this.executor.mergeTexts(projectId, {
        ours: typed.content,
        ancestor: typed.ancestor,
        theirs: current.content,
      });
    }
    throw new ExecutorError(
      409,
      "draft_changed",
      `The draft of ${path} on ${branch} was saved since it was read`,
    );
  }

  /**
   * Saves a draft as it is typed: the last save wins, unless it says the draft it was typed over
   * (`previous`), which must still be the one there.
   */
  async save(projectId: string, body: z.output<typeof saveDraftSchema>, account?: string) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const { previous, ancestor, savedBy = null, renames, ...typedDraft } = body;
    return this.db.transaction(async (tx) => {
      await this.oneSaveAtATime(tx, projectId, typedDraft.branch);
      const merged = await this.refuseChanged(
        tx,
        projectId,
        typedDraft.branch,
        typedDraft.path,
        previous,
        {
          ...typedDraft,
          ancestor,
        },
      );
      const draft = merged ? { ...typedDraft, content: merged.content } : typedDraft;
      const [held] = await tx
        .select({ renames: draftsTable.renames })
        .from(draftsTable)
        .where(this.where(projectId, draft.branch, draft.path))
        .for("update");
      const known = held?.renames ?? [];
      // By a query: a session whose account is gone by now saves all the same, unnamed.
      const author =
        account === undefined
          ? null
          : sql<
              string | null
            >`(select ${accountsTable.id} from ${accountsTable} where ${accountsTable.id} = ${account})`;
      const [row] = await tx
        .insert(draftsTable)
        .values({
          projectId,
          ...draft,
          savedBy,
          savedByAccount: author,
          renames: composeRenames(known, renames),
        })
        .onConflictDoUpdate({
          target: [draftsTable.projectId, draftsTable.branch, draftsTable.path],
          set: {
            content: draft.content,
            encoding: draft.encoding,
            base: draft.base,
            baseSha: draft.baseSha,
            savedBy,
            savedByAccount: author,
            renames: composeRenames(known, renames),
            updatedAt: sql`now()`,
          },
        })
        .returning();
      return draftOf(row!);
    });
  }

  /**
   * Saves drafts together, all or none: a new element and the files that list it. A draft that
   * creates its file is refused when the branch has the file at its head, or a draft has it: the
   * last save would win, over a file someone else made. One that says the draft it was written
   * over (`previous`) writes that draft again, refused when it was saved since: a module that only
   * a draft adds lists the new element too.
   */
  async saveMany(
    projectId: string,
    body: {
      branch: string;
      /** A null content deletes its file. */
      drafts: (Omit<z.output<typeof saveDraftsSchema>["drafts"][number], "content"> & {
        content: string | null;
      })[];
      /** Drafts given up with the same save, refused when saved since (`previous`). */
      remove?: readonly { path: string; previous: string | null }[];
    },
  ) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    // A draft written over another one adds no file: its draft has it already.
    const creates = (draft: (typeof body.drafts)[number]) =>
      draft.baseSha === null && (draft.previous ?? null) === null;
    const created = body.drafts.filter(creates).map((draft) => draft.path);
    if (created.length > 0) {
      const status = await this.executor.status(projectId, {
        branch: body.branch,
        paths: created,
      });
      const onBranch = status.files.find((file) => file.sha !== null);
      if (onBranch) {
        throw new ExecutorError(
          409,
          "file_exists",
          `${onBranch.path} is on ${body.branch} already`,
          undefined,
          // The console names it.
          onBranch.path,
        );
      }
    }
    return this.db.transaction(async (tx) => {
      await this.oneSaveAtATime(tx, projectId, body.branch);
      const saved: Draft[] = [];
      for (const { previous, ...draft } of body.drafts) {
        await this.refuseChanged(tx, projectId, body.branch, draft.path, previous);
        const insert = tx.insert(draftsTable).values({ projectId, branch: body.branch, ...draft });
        // A file it creates: none of its drafts may be there, even one saved at the same time.
        const [row] = creates({ ...draft, previous })
          ? await insert.onConflictDoNothing().returning()
          : await insert
              .onConflictDoUpdate({
                target: [draftsTable.projectId, draftsTable.branch, draftsTable.path],
                set: {
                  content: draft.content,
                  encoding: "utf-8",
                  base: draft.base,
                  baseSha: draft.baseSha,
                  savedBy: null,
                  savedByAccount: null,
                  updatedAt: sql`now()`,
                },
              })
              .returning();
        if (!row) {
          // Thrown in the transaction: the drafts saved before it go too.
          throw new ExecutorError(
            409,
            "file_exists",
            `${draft.path} has a draft on ${body.branch} already`,
            undefined,
            draft.path,
          );
        }
        saved.push(draftOf(row));
      }
      for (const { path, previous } of body.remove ?? []) {
        await this.refuseChanged(tx, projectId, body.branch, path, previous);
        await tx.delete(draftsTable).where(this.where(projectId, body.branch, path));
      }
      return { drafts: saved };
    });
  }

  /**
   * A file of the branch as a draft holds it: its text, or its bytes in base64 (a binary file, or
   * a text git does not read as UTF-8). Null content past the 2 MB a draft holds.
   */
  private async asDraft(projectId: string, branch: string, path: string) {
    let file;
    try {
      file = await this.executor.file(projectId, branch, path);
    } catch (error) {
      // The executor reads no file past 2 MB, text or bytes: too large for a draft.
      if (error instanceof ExecutorError && error.statusCode === 413) {
        return { content: null, encoding: "base64" as const };
      }
      throw error;
    }
    if (file.content !== null) return { content: file.content, encoding: "utf-8" as const };
    if (file.size > MAX_DRAFT_LENGTH) return { content: null, encoding: "base64" as const };
    const raw = await this.executor.raw(projectId, branch, path);
    return { content: raw.content, encoding: "base64" as const };
  }

  /**
   * Moves a file as drafts (F-deplacer), all or none. `to` gets the text the editor shows at
   * `from` (its draft's, or the branch's), or the bytes of a binary file; `from` is deleted from
   * the head, or its draft given up when only a draft added it. `to` must be free: no file of the branch, no draft, unless a draft
   * deletes the branch's file there; the move then puts it back with the text moved, as the
   * branch's when it is the same text. So the same move the other way undoes it.
   *
   * With it, the imports it breaks (F-deplacer), as the editor named them again: the text `to`
   * gets instead, and the files that import it, saved as they are typed, the last save winning.
   * One that the same move the other way puts back as the head has it has its draft given up.
   */
  async move(projectId: string, body: z.output<typeof moveDraftSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const { branch, from, to, rewrites } = body;
    const rewritten = rewrites.map((rewrite) => rewrite.path);
    const status = await this.executor.status(projectId, {
      branch,
      paths: [from, to, ...rewritten],
    });
    const shaOf = (path: string) => status.files.find((file) => file.path === path)?.sha ?? null;
    const [fromSha, toSha] = [shaOf(from), shaOf(to)];
    // Read before the transaction, which holds no lock while the executor answers.
    const onBranch = fromSha === null ? undefined : await this.asDraft(projectId, branch, from);
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(draftsTable)
        .where(
          and(
            eq(draftsTable.projectId, projectId),
            eq(draftsTable.branch, branch),
            inArray(draftsTable.path, [from, to, ...rewritten]),
          ),
        )
        .for("update");
      const fromRow = rows.find((row) => row.path === from);
      const toRow = rows.find((row) => row.path === to);

      let content: string;
      let encoding: Row["encoding"];
      if (fromRow) {
        if (fromRow.content === null) {
          throw new ExecutorError(404, "not_found", `${from} is deleted by a draft on ${branch}`);
        }
        ({ content, encoding } = fromRow);
      } else if (onBranch) {
        if (onBranch.content === null) {
          throw new ExecutorError(
            413,
            "too_large",
            `${from} is too large for a draft: more than 2 MB`,
          );
        }
        ({ content, encoding } = onBranch);
      } else {
        throw new ExecutorError(404, "not_found", `No file ${from} on ${branch}`);
      }
      if (body.content !== undefined) {
        if (encoding === "base64") {
          throw new ExecutorError(
            400,
            "invalid",
            `${from} is no text: it has no imports to rewrite`,
          );
        }
        content = body.content;
      }
      const taken = (by: string) =>
        new ExecutorError(409, "file_exists", `${to} ${by} on ${branch} already`);
      if (toRow && toRow.content !== null) throw taken("has a draft");
      if (!toRow && toSha !== null) throw taken("is");

      // `to`: new, or the branch's file a draft deleted, put back.
      let moved: Draft | null = null;
      const renames = fromRow?.renames ?? [];
      if (toRow && toSha !== null && blobOf(bytesOf(content, encoding)) === toSha) {
        await tx.delete(draftsTable).where(this.where(projectId, branch, to));
      } else if (toRow) {
        const [row] = await tx
          .update(draftsTable)
          .set({
            content,
            encoding,
            base: status.head,
            baseSha: toSha,
            savedBy: null,
            savedByAccount: null,
            renames,
            updatedAt: sql`now()`,
          })
          .where(this.where(projectId, branch, to))
          .returning();
        moved = draftOf(row!);
      } else {
        // No row to lock: a draft saved there meanwhile is not written over.
        const [row] = await tx
          .insert(draftsTable)
          .values({
            projectId,
            branch,
            path: to,
            content,
            encoding,
            base: status.head,
            baseSha: null,
            renames,
          })
          .onConflictDoNothing()
          .returning();
        if (!row) throw taken("has a draft");
        moved = draftOf(row);
      }

      // `from`: deleted from the head, or, not on the branch, its draft given up.
      const left = await this.deleteIn(tx, projectId, branch, from, status.head, fromSha);
      // The files whose imports name it at its new place.
      const saved = await this.rewriteIn(tx, projectId, branch, rewrites, shaOf);
      return { from: left, to: moved, rewritten: saved };
    });
  }

  /**
   * Deletes a file as a draft (F-deplacer), all or none: from the head, or, not on the branch, its
   * draft given up; a draft that changed it gives way to the deletion. With it, the files that
   * listed it, as the editor wrote them again without it, saved as {@link move} saves the files it
   * rewrote. A file that is not there, or that a draft deletes already, is not found.
   */
  async deleteFile(projectId: string, body: z.output<typeof deleteFileSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const { branch, path, rewrites, deletes } = body;
    const status = await this.executor.status(projectId, {
      branch,
      paths: [path, ...deletes, ...rewrites.map((rewrite) => rewrite.path)],
    });
    const shaOf = (file: string) => status.files.find((one) => one.path === file)?.sha ?? null;
    return this.db.transaction(async (tx) => {
      // Each there, from the branch or a draft, before any is deleted: all or none.
      for (const file of [path, ...deletes]) {
        await this.refuseGone(tx, projectId, branch, file, shaOf(file));
      }
      const file = await this.deleteIn(tx, projectId, branch, path, status.head, shaOf(path));
      const deleted: { path: string; draft: Draft | null }[] = [];
      for (const other of deletes) {
        const draft = await this.deleteIn(tx, projectId, branch, other, status.head, shaOf(other));
        deleted.push({ path: other, draft });
      }
      const rewritten = await this.rewriteIn(tx, projectId, branch, rewrites, shaOf);
      return { file, rewritten, deleted };
    });
  }

  /**
   * A 404 for a file a deletion cannot take: one a draft deletes already, or one neither the
   * branch (`sha` null) nor a draft has. Its draft is locked until the transaction ends.
   */
  private async refuseGone(
    tx: Tx,
    projectId: string,
    branch: string,
    path: string,
    sha: string | null,
  ) {
    const [row] = await tx
      .select()
      .from(draftsTable)
      .where(this.where(projectId, branch, path))
      .for("update");
    if (row?.content === null) {
      throw new ExecutorError(404, "not_found", `${path} is deleted by a draft on ${branch}`);
    }
    if (!row && sha === null) {
      throw new ExecutorError(404, "not_found", `No file ${path} on ${branch}`);
    }
  }

  /**
   * A file deleted as a draft, in a transaction: from the head (`sha`, its blob there), or, not on
   * the branch (`sha` null), its draft given up. Its draft then, none for one given up.
   */
  private async deleteIn(
    tx: Tx,
    projectId: string,
    branch: string,
    path: string,
    head: string,
    sha: string | null,
  ): Promise<Draft | null> {
    if (sha === null) {
      await tx.delete(draftsTable).where(this.where(projectId, branch, path));
      return null;
    }
    const values = {
      content: null,
      encoding: "utf-8" as const,
      base: head,
      baseSha: sha,
      savedBy: null,
      savedByAccount: null,
      renames: [],
      updatedAt: sql`now()`,
    };
    const [row] = await tx
      .insert(draftsTable)
      .values({ projectId, branch, path, ...values })
      .onConflictDoUpdate({
        target: [draftsTable.projectId, draftsTable.branch, draftsTable.path],
        set: values,
      })
      .returning();
    return draftOf(row!);
  }

  /**
   * Files whose imports the editor wrote again, saved in a transaction as they are typed, the last
   * save winning; one that comes back to the text of the head (`shaOf` its blob there) has its
   * draft given up. Their drafts, in the order given, null for one given up.
   */
  private async rewriteIn(
    tx: Tx,
    projectId: string,
    branch: string,
    rewrites: readonly Rewrite[],
    shaOf: (path: string) => string | null,
  ) {
    const saved: { path: string; draft: Draft | null }[] = [];
    for (const rewrite of rewrites) {
      const headSha = shaOf(rewrite.path);
      if (headSha !== null && blobOf(bytesOf(rewrite.content, "utf-8")) === headSha) {
        await tx.delete(draftsTable).where(this.where(projectId, branch, rewrite.path));
        saved.push({ path: rewrite.path, draft: null });
        continue;
      }
      const values = {
        content: rewrite.content,
        encoding: "utf-8" as const,
        base: rewrite.base,
        baseSha: rewrite.baseSha,
        savedBy: null,
        savedByAccount: null,
        updatedAt: sql`now()`,
      };
      const [row] = await tx
        .insert(draftsTable)
        .values({ projectId, branch, path: rewrite.path, ...values })
        .onConflictDoUpdate({
          target: [draftsTable.projectId, draftsTable.branch, draftsTable.path],
          set: values,
        })
        .returning();
      saved.push({ path: rewrite.path, draft: draftOf(row!) });
    }
    return saved;
  }

  /**
   * The branches drafts are kept on that the repository no longer has: deleted, or renamed, in git
   * or in the tool (ADR 0019). Their drafts would be found nowhere else.
   */
  async gone(projectId: string) {
    await this.repositories.existing(projectId);
    const kept = await this.db
      .select({
        branch: draftsTable.branch,
        files: sql<number>`count(*)::int`,
        updatedAt: sql<Date>`max(${draftsTable.updatedAt})`.mapWith(draftsTable.updatedAt),
      })
      .from(draftsTable)
      .where(eq(draftsTable.projectId, projectId))
      .groupBy(draftsTable.branch);
    if (kept.length === 0) return { branches: [] };
    const workspace = await this.executor.describeWorkspace(projectId);
    const branches = new Set(workspace.branches.map((branch) => branch.name));
    return {
      branches: kept
        .filter((row) => !branches.has(row.branch))
        .map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() }))
        // By code point, as git sorts names.
        .toSorted((a, b) => (a.branch < b.branch ? -1 : a.branch > b.branch ? 1 : 0)),
    };
  }

  /**
   * Moves every draft of a branch to another one the repository has, with the commit each was
   * started from: those the branch changed since are merged there, as any draft behind its branch.
   * None moves if the other branch has a draft of one of their files.
   */
  async rebranch(projectId: string, from: string, to: string) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, to);
    const workspace = await this.executor.describeWorkspace(projectId);
    if (!workspace.branches.some((branch) => branch.name === to)) {
      throw new ExecutorError(404, "not_found", `No branch ${to}`);
    }
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ branch: draftsTable.branch, path: draftsTable.path })
        .from(draftsTable)
        .where(and(eq(draftsTable.projectId, projectId), inArray(draftsTable.branch, [from, to])))
        .for("update");
      const there = new Set(rows.filter((row) => row.branch === to).map((row) => row.path));
      const both = rows.filter((row) => row.branch === from && there.has(row.path));
      if (both.length > 0) {
        throw new ExecutorError(
          409,
          "file_exists",
          `${to} has a draft of ${both.map((row) => row.path).join(", ")} already`,
        );
      }
      const moved = await tx
        .update(draftsTable)
        .set({ branch: to })
        .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, from)))
        .returning({ path: draftsTable.path });
      return { moved: moved.length };
    });
  }

  /** Gives up every draft of a branch: what « Abandonner » does for a branch that is gone. */
  async discardBranch(projectId: string, branch: string) {
    await this.repositories.existing(projectId);
    await this.db
      .delete(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch)));
  }

  /** The texts of the drafts of the manifests, the workspace file and the lockfile of a branch. */
  async packageDrafts(projectId: string, branch: string) {
    const rows = await this.db
      .select({
        path: draftsTable.path,
        content: draftsTable.content,
        encoding: draftsTable.encoding,
        updatedAt: draftsTable.updatedAt,
      })
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch)));
    return rows.flatMap((row) =>
      PACKAGE_FILE.test(row.path) && row.content !== null && row.encoding === "utf-8"
        ? [{ path: row.path, content: row.content, updatedAt: row.updatedAt }]
        : [],
    );
  }

  /** Gives up the drafts of the manifests, the workspace file and the lockfile of a branch. */
  async discardPackageDrafts(projectId: string, branch: string) {
    await this.db
      .delete(draftsTable)
      .where(
        and(
          eq(draftsTable.projectId, projectId),
          eq(draftsTable.branch, branch),
          sql`${draftsTable.path} ~ ${PACKAGE_FILE_SQL}`,
        ),
      );
  }

  /**
   * Saves the files a package change wrote as drafts, all or none and with one date: they are one
   * change, which giving up one of them gives up with the others.
   */
  async savePackageFiles(
    projectId: string,
    branch: string,
    files: readonly { path: string; content: string }[],
    /** The drafts the change was worked out over: one saved since refuses the save (draft_changed). */
    over: readonly { path: string; updatedAt: Date }[],
  ) {
    const held = new Map(over.map((draft) => [draft.path, draft.updatedAt]));
    const status = await this.executor.status(projectId, {
      branch,
      paths: files.map((file) => file.path),
    });
    const onBranch = new Map(status.files.map((file) => [file.path, file.sha]));
    const saved = await this.saveMany(projectId, {
      branch,
      drafts: files.map((file) => ({
        path: file.path,
        content: file.content,
        base: status.head,
        baseSha: onBranch.get(file.path) ?? null,
        // Written over the draft it was worked out from: not a new file, whatever the branch has.
        previous: held.get(file.path)?.toISOString() ?? null,
      })),
    });
    return saved.drafts;
  }

  /**
   * A package change is committed whole (ADR 0089): when the branch holds a draft of the lockfile,
   * the commit takes every draft of the manifests, of the workspace file and of that lockfile, and
   * the lockfile must be the one the manifests ask, or the branch would refuse every install.
   * True when it did the check, so that the tool does not write the lockfile again after it.
   */
  private async checkPackageCommit(projectId: string, branch: string, paths: readonly string[]) {
    if (!paths.some((path) => PACKAGE_FILE.test(path))) return false;
    const held = await this.packageDrafts(projectId, branch);
    if (!held.some((draft) => draft.path === LOCKFILE)) return false;
    const apart = held.filter((draft) => !paths.includes(draft.path));
    if (apart.length > 0) {
      throw new ExecutorError(
        400,
        "invalid",
        `A package change is committed whole: also take ${apart.map((draft) => draft.path).join(", ")}`,
      );
    }
    const checked = await this.executor.verifyPackages(
      projectId,
      branch,
      held.map(({ path, content }) => ({ path, content })),
    );
    if (!checked.consistent) {
      throw new ExecutorError(
        400,
        "invalid",
        "The lockfile does not hold what the manifests ask: change the package again, or give up its drafts",
      );
    }
    return true;
  }

  /**
   * A new version of an extension is committed whole (#1711): the lock file alone would say the
   * project has it, and adding it again would find nothing to change. Its `data/` folder is the
   * person's, committed when they like.
   */
  private async checkExtensionCommit(
    projectId: string,
    branch: string,
    paths: readonly string[],
    rows: readonly { path: string; content: string | null }[],
  ) {
    const next = rows.find((row) => row.path === LOCK_FILE);
    if (next === undefined) return;
    const head = await this.textOnBranch(projectId, branch, LOCK_FILE);
    let before, after;
    try {
      before = readLock(head).extensions;
      after = readLock(next.content ?? undefined).extensions;
    } catch {
      // A lock file the tool cannot read says nothing of what goes with it.
      return;
    }
    const changed = Object.keys({ ...before, ...after }).filter(
      (slug) => before[slug]?.version !== after[slug]?.version,
    );
    if (changed.length === 0) return;
    const apps = new Set(
      changed.flatMap((slug) => [...(before[slug]?.apps ?? []), ...(after[slug]?.apps ?? [])]),
    );
    const prefixes = [
      ...changed.flatMap((slug) => [`packages/${slug}/`, `packages/db/src/kept/${slug}/`]),
      // The runtime the extensions run on is written with them.
      `${SDK_FOLDER}/`,
    ];
    const shared = new Set([
      "pnpm-workspace.yaml",
      "pnpm-lock.yaml",
      "packages/db/package.json",
      "packages/db/src/extensions.ts",
      "packages/db/src/schema.ts",
      ...[...apps].flatMap((app) =>
        [
          "package.json",
          ".env.example",
          "src/app.module.ts",
          "src/database.ts",
          "src/extensions.ts",
        ].map((file) => `apps/${app}/${file}`),
      ),
    ]);
    const held = await this.db
      .select({ path: draftsTable.path })
      .from(draftsTable)
      .where(and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch)));
    const apart = held.filter(
      ({ path }) =>
        !paths.includes(path) &&
        (shared.has(path) ||
          (prefixes.some((prefix) => path.startsWith(prefix)) &&
            !changed.some((slug) => path.startsWith(`packages/${slug}/data/`)))),
    );
    if (apart.length > 0) {
      throw new ExecutorError(
        400,
        "invalid",
        `An extension change is committed whole: also take ${apart
          .map((draft) => draft.path)
          .toSorted()
          .join(", ")}`,
      );
    }
  }

  /**
   * Only an admin allows the install script of a package (ADR 0089): the screen of the packages says
   * so, and a commit of `pnpm-workspace.yaml` that allows one it did not must say the same, or the
   * rule would hold only for the screen.
   */
  private async refuseScriptAllowance(
    projectId: string,
    branch: string,
    rows: readonly { path: string; content: string | null; encoding: string }[],
    admin: boolean,
  ) {
    const row = rows.find((one) => one.path === "pnpm-workspace.yaml");
    if (admin || row === undefined || row.content === null || row.encoding !== "utf-8") return;
    const reason = scriptRuleRefusal(
      await this.textOnBranch(projectId, branch, "pnpm-workspace.yaml"),
      row.content,
    );
    if (reason !== undefined) {
      throw refuse.forbidden(
        "admin_only",
        `Only an admin allows the install script of a package, and pnpm-workspace.yaml cannot be checked otherwise (${reason}): change it back, or ask an admin`,
      );
    }
  }

  /**
   * Gives up a draft: the file is as the branch has it. A deletion that is given up takes with it
   * the rewrites it was saved with (the export of a deleted table, an import): « Keep the file »
   * would leave them, and the next commit would drop the table (G1). When other files of the same
   * call stay deleted, the rewrites are made again for those only, so that the file kept is
   * exported and the others are not.
   */
  async discard(projectId: string, branch: string, path: string) {
    await this.repositories.existing(projectId);
    const relock =
      PACKAGE_FILE.test(path) &&
      (await this.packageDrafts(projectId, branch)).some((draft) => draft.path === LOCKFILE);
    await this.discardDraft(projectId, branch, path);
    if (relock) await this.relockPackages(projectId, branch);
  }

  /**
   * A package change given up while another is pending leaves the lockfile of both: it is worked out
   * again over the drafts that are left (ADR 0089). With no manifest left there is no change, and
   * the lockfile and the decisions are given up too. A decision an admin took for a change that
   * stays is taken again by the admin, the scripts being blocked until then.
   */
  private async relockPackages(projectId: string, branch: string) {
    const held = await this.packageDrafts(projectId, branch);
    if (!held.some((draft) => /(?:^|\/)package\.json$/.test(draft.path))) {
      await this.db
        .delete(draftsTable)
        .where(
          and(
            eq(draftsTable.projectId, projectId),
            eq(draftsTable.branch, branch),
            sql`${draftsTable.path} ~ ${PACKAGE_FILE_SQL}`,
          ),
        );
      return;
    }
    const relocked = await this.executor.relockPackages(
      projectId,
      branch,
      held.map(({ path, content }) => ({ path, content })),
    );
    if (relocked.files.length > 0) {
      await this.savePackageFiles(projectId, branch, relocked.files, held);
    }
  }

  private async discardDraft(projectId: string, branch: string, path: string) {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ content: draftsTable.content })
        .from(draftsTable)
        .where(this.where(projectId, branch, path))
        .for("update");
      // The drafts of one call share the transaction's `now()`: the timestamp is compared in SQL,
      // JavaScript would round it to the millisecond. A text typed since has a later one and stays.
      const sameCall = sql`${draftsTable.updatedAt} = (select d.updated_at from drafts d where d.project_id = ${projectId} and d.branch = ${branch} and d.path = ${path})`;
      const siblings = (
        row?.content === null
          ? await tx
              .select({
                path: draftsTable.path,
                content: draftsTable.content,
                baseSha: draftsTable.baseSha,
              })
              .from(draftsTable)
              .where(
                and(eq(draftsTable.projectId, projectId), eq(draftsTable.branch, branch), sameCall),
              )
          : []
      ).filter((sibling) => sibling.path !== path);
      // The files of one package change (same call, same date) are given up together, the
      // authorization of a script with them.
      if (row !== undefined && PACKAGE_FILE.test(path)) {
        await tx
          .delete(draftsTable)
          .where(
            and(
              eq(draftsTable.projectId, projectId),
              eq(draftsTable.branch, branch),
              sameCall,
              sql`${draftsTable.path} ~ ${PACKAGE_FILE_SQL}`,
            ),
          );
      }
      await tx.delete(draftsTable).where(this.where(projectId, branch, path));
      // Alone, it asks nothing of the executor: it is given up even while it does not answer.
      if (siblings.length === 0) return;
      const deleted = siblings.filter((sibling) => sibling.content === null);
      // A file the deletion emptied (a controller it took the last route from) was deleted with
      // it: it comes back with the file kept, with the route.
      const [kept] = await this.stillDeleted(projectId, branch, [path]);
      const emptied: string[] = [];
      for (const sibling of deleted) {
        const text = await this.textOnBranch(projectId, branch, sibling.path);
        if (text !== undefined && afterDeletion(sibling.path, text, kept!).emptied) {
          emptied.push(sibling.path);
        }
      }
      if (emptied.length > 0) {
        await tx
          .delete(draftsTable)
          .where(
            and(
              eq(draftsTable.projectId, projectId),
              eq(draftsTable.branch, branch),
              inArray(draftsTable.path, emptied),
            ),
          );
      }
      // The rewrites are files of the branch (a base blob), as a move's new file (none) is not.
      const rewrites = siblings.filter((s) => s.content !== null && s.baseSha !== null);
      if (rewrites.length === 0) return;
      const stillDeleted = await this.stillDeleted(
        projectId,
        branch,
        deleted.map((sibling) => sibling.path).filter((other) => !emptied.includes(other)),
      );
      for (const rewrite of rewrites) {
        const next = await this.withoutDeleted(projectId, branch, rewrite.path, stillDeleted);
        const where = this.where(projectId, branch, rewrite.path);
        if (next === undefined) await tx.delete(draftsTable).where(where);
        // Its date stays: the call's other deletions are still told by it.
        else
          await tx
            .update(draftsTable)
            .set({ content: next, updatedAt: sql`${draftsTable.updatedAt}` })
            .where(where);
      }
    });
  }

  /** The text of a file at the head of the branch; undefined when it has none to read. */
  private async textOnBranch(projectId: string, branch: string, path: string) {
    const file = await this.executor.file(projectId, branch, path).catch(ifUnreadable);
    return file?.content ?? undefined;
  }

  /** The files of the branch that stay deleted, as `afterDeletion` reads them. */
  private async stillDeleted(projectId: string, branch: string, paths: readonly string[]) {
    return Promise.all(
      paths.map(async (path) =>
        deletedFile(path, (await this.textOnBranch(projectId, branch, path)) ?? ""),
      ),
    );
  }

  /**
   * The text of `path` on the branch with what creating each of `deleted` wrote in it taken out:
   * what a rewrite saved with the deletions that remain says. Undefined when nothing is left to
   * take out (or the file cannot be read): its draft is given up.
   */
  private async withoutDeleted(
    projectId: string,
    branch: string,
    path: string,
    deleted: readonly DeletedFile[],
  ) {
    const before = await this.textOnBranch(projectId, branch, path);
    if (before === undefined) return undefined;
    let text = before;
    for (const file of deleted) text = afterDeletion(path, text, file).text;
    return text === before ? undefined : text;
  }

  /**
   * Merges a draft with the file at the head of its branch: its base moves to the head. A
   * deletion keeps deleting the file as it is now; a file the branch deleted is created again.
   * The bytes of a binary file are not merged line by line: as a deletion, the draft keeps
   * replacing the file, whatever the branch made of it.
   */
  async merge(projectId: string, branch: string, path: string) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, branch);
    const row = await this.row(projectId, branch, path);
    let content = row.content;
    let conflicts = 0;
    let deleted = false;
    let head: string;
    let sha: string | null;
    if (row.content === null || row.encoding === "base64") {
      const status = await this.executor.status(projectId, { branch, paths: [path] });
      head = status.head;
      sha = status.files[0]?.sha ?? null;
      deleted = sha === null;
      if (sha === null && row.content === null) {
        // The branch deleted it too: nothing left to draft.
        await this.db.delete(draftsTable).where(this.where(projectId, branch, path));
        return {
          conflicts: 0,
          deleted: true,
          draft: { ...draftOf(row), base: head, baseSha: null },
        };
      }
    } else {
      const merged = await this.executor.merge(projectId, {
        branch,
        path,
        base: row.base,
        content: row.content,
      });
      ({ head, sha, conflicts, deleted } = merged);
      content = merged.content;
    }
    const [updated] = await this.db
      .update(draftsTable)
      .set({
        content,
        base: head,
        baseSha: sha,
        savedBy: null,
        savedByAccount: null,
        updatedAt: sql`now()`,
      })
      .where(this.unchanged(row))
      .returning();
    if (!updated) {
      throw new ExecutorError(
        409,
        "branch_moved",
        "The draft changed during the merge: merge it again",
      );
    }
    return { conflicts, deleted, draft: draftOf(updated) };
  }

  /**
   * Refuses a commit of a file the `.gitignore` of the project leaves out and the branch does not
   * track yet: the draft writes it whatever git would say, and `.env` went in this way. A file
   * already tracked is committed, as git itself does. The draft of `.gitignore` counts, as the
   * next commit would hold it. Only the root `.gitignore` is read: a nested one is not (a known
   * limit, left to the next time a project needs it).
   */
  private async refuseIgnored(
    projectId: string,
    branch: string,
    rows: { path: string }[],
    tracked: ReadonlyMap<string, string | null>,
  ) {
    const [draft] = await this.db
      .select({ content: draftsTable.content })
      .from(draftsTable)
      .where(
        and(
          eq(draftsTable.projectId, projectId),
          eq(draftsTable.branch, branch),
          eq(draftsTable.path, ".gitignore"),
        ),
      );
    let text: string | null | undefined = draft?.content;
    if (text === undefined) {
      try {
        text = (await this.executor.file(projectId, branch, ".gitignore")).content;
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    const patterns = (text ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    const left = rows.filter(
      (row) => (tracked.get(row.path) ?? null) === null && isIgnored(row.path, patterns),
    );
    if (left.length > 0) {
      throw new ExecutorError(
        409,
        "draft_ignored",
        `${left.map((row) => row.path).join(", ")} ${left.length === 1 ? "is" : "are"} left out by the .gitignore of the project, so ${left.length === 1 ? "it is" : "they are"} not committed. Discard the draft${left.length === 1 ? "" : "s"}, or remove the line of the .gitignore that takes ${left.length === 1 ? "it" : "them"} if it should be in the repository.`,
        left.map((row) => row.path),
      );
    }
  }

  /**
   * Commits drafts of a branch on its head, if none is behind the branch nor holds conflict
   * markers; then they go, unless one was saved again meanwhile.
   */
  async commit(
    projectId: string,
    body: z.output<typeof commitDraftsSchema>,
    author: CommitAuthor,
    /** An admin may allow an install script; whoever else commits may not (ADR 0089). */
    admin: boolean,
  ) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const convention = await this.repositories.commitConvention(projectId);
    const problem = commitTitleProblem(body.message, convention);
    if (problem !== undefined) {
      const said = convention.kind === "pattern" ? convention.pattern : undefined;
      throw new ExecutorError(400, "commit_convention", problem, undefined, said);
    }
    const paths = [...new Set(body.paths)];
    const rows = await this.db
      .select()
      .from(draftsTable)
      .where(
        and(
          eq(draftsTable.projectId, projectId),
          eq(draftsTable.branch, body.branch),
          inArray(draftsTable.path, paths),
        ),
      );
    if (rows.length !== paths.length) {
      const known = new Set(rows.map((row) => row.path));
      throw new ExecutorError(
        404,
        "not_found",
        `No draft of ${paths.filter((path) => !known.has(path)).join(", ")}`,
      );
    }
    const conflicted = rows.filter(
      (row) => row.encoding === "utf-8" && draftConflicts(row.content ?? ""),
    );
    if (conflicted.length > 0) {
      throw new ExecutorError(
        409,
        "draft_conflicts",
        `Conflicts to settle in ${conflicted.map((row) => row.path).join(", ")}`,
      );
    }
    const status = await this.executor.status(projectId, { branch: body.branch, paths });
    const current = new Map(status.files.map((file) => [file.path, file.sha]));
    const stale = rows.filter((row) => (current.get(row.path) ?? null) !== row.baseSha);
    if (stale.length > 0) {
      throw new ExecutorError(
        409,
        "draft_stale",
        `The branch changed ${stale.map((row) => row.path).join(", ")} since: merge first`,
      );
    }
    await this.refuseIgnored(projectId, body.branch, rows, current);
    await this.refuseScriptAllowance(projectId, body.branch, rows, admin);
    await this.checkExtensionCommit(projectId, body.branch, paths, rows);
    const lockfileChecked = await this.checkPackageCommit(projectId, body.branch, paths);
    const found = findSecrets(
      rows.flatMap((row) =>
        row.encoding === "utf-8" && row.content !== null
          ? [{ path: row.path, text: row.content }]
          : [],
      ),
    );
    if (found.length > 0 && body.acceptSecrets !== true) {
      throw new ExecutorError(
        409,
        "secrets_found",
        `May hold a secret, which a commit keeps in the history for good: ${found.map((finding) => `${finding.path} line ${finding.line} (${finding.kind})`).join(", ")}. Untick or discard the file and use a variable of the environment; to commit anyway, send acceptSecrets`,
        undefined,
        undefined,
        found,
      );
    }
    // The empty `.gitkeep` that « Nouveau dossier » writes holds a folder git would not keep: once
    // the commit adds another file under that folder, it holds nothing, and it went in all the
    // same (test of 2026-12-13, J41). Left out, its draft is given up with the others.
    const kept = rows.filter((row) => !holdsOnlyAFolder(row, rows));
    const keepers = await this.gitkeepChanges(projectId, body.branch, kept);
    const result = await this.repositories.commit(projectId, {
      branch: body.branch,
      parent: status.head,
      message: body.message,
      author,
      // A text goes as the project formats it; the executor reads a text when nothing says
      // otherwise.
      changes: [
        ...(await this.repositories.formatChanges(
          projectId,
          body.branch,
          kept.map((row) => ({
            path: row.path,
            content: row.content,
            ...(row.encoding === "base64" && { encoding: "base64" as const }),
          })),
        )),
        ...keepers,
      ],
    });
    // What was saved again during the commit stays a draft, behind the branch now.
    await this.db.transaction(async (tx) => {
      for (const row of rows) {
        await tx.delete(draftsTable).where(this.unchanged(row));
      }
    });
    await this.branchCommits.follow(projectId, {
      branch: body.branch,
      commit: result.commit,
      paths: rows.map((row) => row.path),
      renames: rows.flatMap((row) => row.renames),
      lockfileChecked,
    });
    return { ...result, committed: kept.map((row) => row.path).toSorted() };
  }

  /**
   * Writes the migration of a branch again, with the answers to what drizzle-kit asked: whether a
   * new table or column is one gone renamed, or a new one. Committed by the tool, then the checks
   * and Dev, which the executor runs after it, as after a commit that changed the tables. Not on a
   * protected branch, which the tool commits nothing on. `repair` puts the migrations of two
   * branches in a row first (test of 2026-12-15, L1); `remove` takes out those that block Dev,
   * which no environment has applied (L6).
   */
  async migrate(projectId: string, body: z.output<typeof startMigrationsSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    if (body.remove) {
      const heldBy = await this.migrationsElsewhere(projectId, body.branch, body.remove);
      if (heldBy !== null) {
        throw new ExecutorError(
          409,
          "migrations_elsewhere",
          `${heldBy} may have applied one of these migrations`,
        );
      }
    }
    if (body.fix) {
      // Fixed only what no other environment may have applied: it would not run there again.
      const { pending } = await this.executor.tryMigrations(projectId, body.branch);
      const heldBy = await this.migrationsElsewhere(projectId, body.branch, pending);
      if (heldBy !== null) {
        throw new ExecutorError(
          409,
          "migrations_elsewhere",
          `${heldBy} may have applied one of these migrations`,
        );
      }
    }
    const job = await this.repositories.startMigrations(
      projectId,
      body.branch,
      migrationMessage(body.hints),
      {
        hints: body.hints,
        ...(body.fix
          ? {
              fix: {
                message: fixMessage(body.fix.fixes, body.fix.undoAll),
                fixes: body.fix.fixes,
                undoAll: body.fix.undoAll,
              },
            }
          : {}),
        ...(body.repair ? { repair: { message: "chore: put the migrations in a row" } } : {}),
        ...(body.remove
          ? { remove: { message: removalMessage(body.remove), migrations: body.remove } }
          : {}),
      },
    );
    this.checkAndDeploy(projectId, body.branch);
    return job;
  }

  /**
   * What Dev would refuse of the migrations of a branch it has not applied (ADR 0087), tried on its
   * rows. Nothing to try for a project with no Dev, or a branch that is not there.
   */
  async tryMigrations(projectId: string, branch: string): Promise<MigrationTrial> {
    await this.repositories.existing(projectId);
    try {
      const found = await this.executor.tryMigrations(projectId, branch);
      return {
        ...found,
        heldBy: await this.migrationsElsewhere(projectId, branch, found.pending),
      };
    } catch (error) {
      if (!isMissing(error)) throw error;
      return { pending: [], heldBy: null, trial: { state: "none" } };
    }
  }

  /**
   * The migration of a branch that does not apply in its Dev, and those to remove for the next to
   * go. None for a project with no Dev, or a branch that is not there.
   */
  async blockingMigrations(projectId: string, branch: string): Promise<BlockingMigrations> {
    await this.repositories.existing(projectId);
    try {
      const blocking = await this.executor.blockingMigrations(projectId, branch);
      return {
        ...blocking,
        heldBy: await this.migrationsElsewhere(projectId, branch, blocking.migrations),
      };
    } catch (error) {
      if (!isMissing(error)) throw error;
      return { failed: null, migrations: [], heldBy: null };
    }
  }

  /**
   * The environment that may have applied one of these migrations, if any: one the tool does not
   * deploy, whose branch has it. Dev says what it applied; Local is the machine of the person, who
   * is told.
   */
  private async migrationsElsewhere(projectId: string, branch: string, names: string[]) {
    if (names.length === 0) return null;
    const environments = await this.db
      .select({ name: environmentsTable.name, branch: environmentsTable.branch })
      .from(environmentsTable)
      .where(
        and(
          eq(environmentsTable.projectId, projectId),
          eq(environmentsTable.deployedByTool, false),
          eq(environmentsTable.readByBrowser, false),
        ),
      )
      .orderBy(environmentsTable.createdAt);
    const paths = names.map((name) => `packages/db/migrations/${name}/migration.sql`);
    for (const environment of environments) {
      if (environment.branch === null) continue;
      if (environment.branch === branch) return environment.name;
      try {
        const { files } = await this.executor.status(projectId, {
          branch: environment.branch,
          paths,
        });
        if (files.some((file) => file.sha !== null)) return environment.name;
      } catch (error) {
        // Its branch is not there yet: it runs nothing of this repository.
        if (!isMissing(error)) throw error;
      }
    }
    return null;
  }

  /**
   * Writes the lockfile of a branch again, after a registry that did not answer, then its checks and
   * Dev, as after the commit that asked for it. Not on a protected branch either.
   */
  async lock(projectId: string, { branch }: z.output<typeof startLockfileSchema>) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, branch);
    const job = await this.repositories.startLockfile(projectId, branch, "chore: package versions");
    this.checkAndDeploy(projectId, branch);
    return job;
  }

  /** The checks of a branch and Dev, after a job that commits on it: the executor runs them next. */
  private checkAndDeploy(projectId: string, branch: string) {
    inBackground(this.logger, `Checks of ${projectId} on ${branch} not started`, () =>
      this.executor.startChecks(projectId, branch),
    );
    this.dev.inBackground(projectId, () => this.dev.redeploy(projectId, { branch }));
  }
}

/** A thing of the schema as a sentence names it: its table and its name, the schema if not public. */
const schemaName = (entity: string[]) => entity.join(".").replace(/^public\./, "");

/** The message of a migration written with answers: what was renamed, what is new. */
function migrationMessage(hints: MigrationHint[]) {
  const renamed = hints.flatMap((hint) =>
    hint.type === "rename" ? [`${schemaName(hint.from)} → ${schemaName(hint.to)}`] : [],
  );
  const created = hints.flatMap((hint) =>
    hint.type === "create" ? [schemaName(hint.entity)] : [],
  );
  return [
    "chore: database migration",
    ...(hints.length > 0 ? [""] : []),
    ...(renamed.length > 0 ? [`Renamed: ${renamed.join(", ")}`] : []),
    ...(created.length > 0 ? [`Added: ${created.join(", ")}`] : []),
  ].join("\n");
}

/** The message of the commit that corrects the columns Dev refuses: what each fix does. */
const fixMessage = (fixes: MigrationFix[], undoAll: boolean | undefined) =>
  undoAll
    ? "fix: undo the changes of the tables that Dev refuses"
    : [
        "fix: correct the columns that Dev refuses",
        "",
        ...fixes.map((fix) =>
          fix.action === "value"
            ? `- ${fix.table}.${fix.column}: rows there take a value`
            : fix.action === "optional"
              ? `- ${fix.table}.${fix.column}: made optional`
              : `- ${fix.table}.${fix.column}: put back as it was`,
        ),
      ].join("\n");

/** The message of the commit that removes migrations: which ones. */
const removalMessage = (names: string[]) =>
  [
    "chore: remove the migrations that block Dev",
    "",
    "No environment applied them:",
    ...names.map((name) => `- ${name}`),
  ].join("\n");

/**
 * Whether `row` adds the empty `.gitkeep` of a folder that another file added by the same commit
 * holds already: a `.gitkeep` written by hand, with a text, is the project's own and goes.
 */
function holdsOnlyAFolder(row: Row, rows: readonly Row[]) {
  if (row.baseSha !== null || row.content !== "" || !row.path.endsWith("/.gitkeep")) return false;
  const folder = row.path.slice(0, -".gitkeep".length);
  return rows.some(
    (other) =>
      other !== row &&
      other.baseSha === null &&
      other.content !== null &&
      other.path.startsWith(folder),
  );
}
