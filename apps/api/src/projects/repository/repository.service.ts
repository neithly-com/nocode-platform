import { existsSync } from "node:fs";
import { join } from "node:path";

import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Db, environmentsTable, projectsTable, repositoriesTable } from "@repo/db";
import { ExtensionStore } from "@repo/extensions/store";
import {
  applicationFiles,
  DefinitionError,
  guestApplicationFiles,
  CI_FILES,
  ciFile,
  type Piece,
  pieceFiles,
  formatOptionsOf,
  projectName,
  projectFiles,
  starterFiles,
  toolFiles,
} from "@repo/generator";
import type {
  CommitConvention,
  createRepositorySchema,
  formatFileSchema,
  MigrationFix,
  MigrationHint,
  deleteBranchSchema,
  newBranchSchema,
  recoverHistorySchema,
  Repository,
  RepositoryConnection,
  RepositoryRemoteState,
  RepositoryHost,
  repositoryHostChoiceSchema,
  remoteSchema,
} from "@repo/schemas";
import { FAILED_DEPENDENCY, FIXED_ENVIRONMENTS } from "@repo/schemas";
import { and, eq, ne } from "drizzle-orm";
import type { FormatConfig } from "oxfmt";
import type { z } from "zod";

import { DB } from "#src/database";
import { isForeignKeyViolation, isUniqueViolation } from "#src/postgres-errors";
import { bestEffort, messageOf } from "#src/projects/background";
import type { ReadShown } from "#src/projects/branches/shown-files";
import { OneAtATime } from "#src/projects/one-at-a-time";
import { apisOf } from "#src/projects/project-rows";
import {
  ExecutorClient,
  type ExecutorCommit,
  ExecutorError,
  type ExecutorMergeInput,
  type ExecutorResolution,
  type ExecutorToolCodeUpdate,
  type ExecutorWorkspace,
  ifMissing,
  isMissing,
} from "#src/projects/repository/executor-client";
import { Formatter } from "#src/projects/repository/formatter";
import { ignorePatternsOf, isIgnored } from "#src/projects/repository/ignored-paths";
import { KeyVault, repositoryBinding } from "#src/projects/repository/key-vault";
import { HostClient, recognizeHost } from "#src/projects/repository/repository-hosts";
import { conventionOf, hostOf, type Row } from "#src/projects/repository/repository-row";
import { refuse } from "#src/refusals";

/**
 * The base of the generator, which the bundled API ships next to itself (rspack.config.ts). From
 * the sources, as in the tests, the generator finds its own.
 */
const BUNDLED_BASE = join(import.meta.dirname, "generator-base");

/**
 * The branches the other environments follow, made with the repository so that the editor has a
 * branch to work on at once: protected `main` is read only there (J7, L7). `dev` is also made by
 * the deploy of Dev if it is missing; `staging`, protected, is only reached by a merge.
 */
const WORKING_BRANCHES = [
  ...new Set(FIXED_ENVIRONMENTS.filter(({ slug }) => slug !== "production").map((e) => e.branch)),
];

/** The branch Production follows as the project is made, before its repository says its own. */
/** How long what the remote has ahead is kept before it is asked again. */
const REMOTE_STATE_MS = 60_000;

const PRODUCTION_BRANCH = FIXED_ENVIRONMENTS.find(
  (environment) => environment.slug === "production",
)!.branch;

/** Who commits what the platform writes itself, such as the monorepo a project starts from. */
export const PLATFORM_AUTHOR = { name: "Neithly Studio", email: "neithly-studio@localhost" };
export const STARTER_MESSAGE = "chore: starter monorepo";
const CI_MESSAGE = "ci: check the code of the project";
/** The commit of what the tool writes: the next update is known by it in the history. */
export const TOOL_MESSAGE = "chore: code of the tool";

/**
 * The subjects that tell the code of the tool in the history of a project: the French ones are
 * those of the projects made before the tool spoke English.
 */
export const TOOL_SUBJECTS = [
  TOOL_MESSAGE,
  STARTER_MESSAGE,
  "chore: code de l'outil",
  "chore: monorepo de départ",
];
const MIGRATION_MESSAGE = "chore: first database migration";
const LOCKFILE_MESSAGE = "chore: package versions";

/** What a commit of the tool formats: what `oxfmt --check` reads of a generated project. */
const isFormatted = (path: string) =>
  /\.([cm]?[tj]sx?|json[c5]?|s?css|less|html|vue|md|ya?ml|toml|graphql|gql)$/.test(path) &&
  !path.startsWith("packages/db/migrations/") &&
  !/(^|\/)pnpm-lock\.yaml$/.test(path);

type FormatSettings = { options: FormatConfig; ignored: string[] };

export const PIECE_MARKS: readonly (readonly [Piece, string])[] = [
  ["api", "tooling/rspack-config/package.json"],
  ["database", "packages/db/package.json"],
  ["engine", "packages/workflow/package.json"],
  ["users", "packages/db/src/roles.ts"],
  ["github", CI_FILES.github],
  ["gitlab", CI_FILES.gitlab],
];

/**
 * The repository of each project: the executor holds it, the platform keeps its address and its
 * token, sealed. Every action goes through the executor's closed list; the token goes with the
 * one request that needs it.
 */
/** A file a new application writes, as a draft holds it: on the head unless said otherwise. */
interface ApplicationFile {
  path: string;
  content: string;
  base?: string;
  baseSha: string | null;
  previous?: string | null;
}

const created = ({ path, content }: { path: string; content: string }): ApplicationFile => ({
  path,
  content,
  baseSha: null,
});

async function piecesShown(read: ReadShown) {
  const found: Piece[] = [];
  for (const [piece, path] of PIECE_MARKS) {
    if (await read(path)) found.push(piece);
  }
  return found;
}

@Injectable()
export class RepositoryService {
  private readonly logger = new Logger(RepositoryService.name);
  private readonly base = existsSync(BUNDLED_BASE) ? BUNDLED_BASE : undefined;
  /** One creation at a time per project, from its check of the row to its insert. */
  private readonly creations = new OneAtATime();
  /** What the remote of a project had ahead, when it was last asked (`remoteState`). */
  private readonly remoteStates = new Map<string, { at: number; state: RepositoryRemoteState }>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(KeyVault) private readonly vault: KeyVault,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(Formatter) private readonly formatter: Formatter,
    @Inject(HostClient) private readonly hosts: HostClient,
    @Inject(ExtensionStore) private readonly extensions: ExtensionStore,
  ) {}

  private async project(projectId: string) {
    const [project] = await this.db
      .select({ id: projectsTable.id, name: projectsTable.name, slug: projectsTable.slug })
      .from(projectsTable)
      .where(eq(projectsTable.id, projectId));
    if (!project) throw refuse.notFound("no_such_project", "No such project");
    return project;
  }

  private async row(projectId: string) {
    const [row] = await this.db
      .select()
      .from(repositoriesTable)
      .where(eq(repositoriesTable.projectId, projectId));
    return row;
  }

  /** The repository of a project that has one: 404 for a project without. */
  async existing(projectId: string) {
    await this.project(projectId);
    const row = await this.row(projectId);
    if (!row) throw new ExecutorError(404, "not_found", "The project has no repository yet");
    return row;
  }

  private withRemote(row: Row) {
    if (row.remoteUrl === null) {
      throw new ExecutorError(409, "no_remote", "The project has no remote repository");
    }
    return { ...row, remoteUrl: row.remoteUrl };
  }

  /** Takes back a workspace made for a request that failed; one left behind is logged. */
  private async forgetWorkspace(projectId: string) {
    await this.executor.deleteWorkspace(projectId).catch((error: unknown) => {
      this.logger.warn(`The workspace of ${projectId} was not deleted: ${messageOf(error)}`);
    });
  }

  /** The token of the remote, opened for the one request that needs it. */
  private token(row: Row) {
    if (row.token === null || row.remoteUrl === null) return undefined;
    try {
      return this.vault.open(row.token, repositoryBinding(row.projectId, row.remoteUrl));
    } catch (error) {
      this.logger.warn(`The token of ${row.projectId} does not open: ${messageOf(error)}`);
      throw new ExecutorError(
        FAILED_DEPENDENCY,
        "remote_auth",
        "The token kept for this repository no longer opens (another ENVIRONMENT_KEYS_SECRET?): replace it",
      );
    }
  }

  private sealed(projectId: string, url: string, token: string | undefined) {
    return token === undefined
      ? { token: null, tokenHint: null, tokenSetAt: null }
      : {
          token: this.vault.seal(token, repositoryBinding(projectId, url)),
          tokenHint: token.slice(-4),
          tokenSetAt: new Date(),
        };
  }

  private view(row: Row | undefined, workspace: ExecutorWorkspace | null): Repository {
    if (!row) {
      return {
        createdAt: null,
        remote: null,
        fetchedAt: null,
        commitConvention: { kind: "none" },
        workspace: null,
      };
    }
    return {
      createdAt: row.createdAt.toISOString(),
      remote:
        row.remoteUrl === null
          ? null
          : {
              url: row.remoteUrl,
              tokenHint: row.tokenHint,
              tokenSetAt: row.tokenSetAt?.toISOString() ?? null,
              host: hostOf(row),
            },
      fetchedAt: row.fetchedAt?.toISOString() ?? null,
      commitConvention: conventionOf(row),
      workspace:
        workspace === null
          ? null
          : { defaultBranch: workspace.defaultBranch, branches: workspace.branches },
    };
  }

  /** What the executor holds, or null when it does not answer: the page still shows the rest. */
  private async workspaceOf(projectId: string) {
    try {
      return await this.executor.describeWorkspace(projectId);
    } catch (error) {
      if (
        error instanceof ExecutorError &&
        (error.problem === "executor_unavailable" || error.problem === "not_found")
      ) {
        return null;
      }
      throw error;
    }
  }

  async get(projectId: string) {
    await this.project(projectId);
    const row = await this.row(projectId);
    return this.view(row, row ? await this.workspaceOf(projectId) : null);
  }

  /** The applications of the starter: the APIs the project declares, the first one first. */
  private async starterApps(projectId: string) {
    const apps = await apisOf(this.db, projectId);
    return apps.map((app) => app.slug);
  }

  /** A workspace for the project, after one a crash left without its row. */
  private async newWorkspace(
    projectId: string,
    input: Parameters<ExecutorClient["createWorkspace"]>[1],
  ) {
    try {
      return await this.executor.createWorkspace(projectId, input);
    } catch (error) {
      if (!(error instanceof ExecutorError && error.problem === "workspace_exists")) throw error;
      // No row: the platform never finished making it, and nothing else knows it.
      await this.executor.deleteWorkspace(projectId);
      return this.executor.createWorkspace(projectId, input);
    }
  }

  /**
   * The files of a new application of the type `api` (F-application-nouvelle), in its folder
   * `apps/<id>`, from the model of its kind. A NestJS one runs its tests after those of `others`,
   * the applications its branch has, as they share the database of the tests; a guest's model is
   * its folder as it is (ADR 0032).
   */
  async applicationFiles(
    projectId: string,
    app: { id: string; port: number; kind: string },
    others: readonly string[],
    on?: { branch: string; read: ReadShown },
  ) {
    try {
      // As the starter names the monorepo: the project's name, or its identifier when that gives none.
      const project = await this.project(projectId);
      const title = projectName(project.name) === "" ? project.slug : project.name;
      if (app.kind !== "nestjs") {
        const model = this.extensions.findKind(app.kind)?.model;
        if (model === undefined) {
          throw new ExecutorError(400, "invalid", `No kind ${app.kind} to make an application of`);
        }
        return guestApplicationFiles(title, model, app).map((file) => created(file));
      }
      // As the branch is shown: a piece still in drafts is there.
      const pieces = on === undefined ? undefined : await piecesShown(on.read);
      if (on !== undefined && pieces !== undefined && !pieces.includes("api")) {
        return await this.apiPieceFiles(projectId, on, title, app, pieces);
      }
      const files = await applicationFiles(title, app, others, { base: this.base }, pieces);
      if (on !== undefined) {
        // As an update writes them: without the order of the tests, which is the project's.
        const own = await this.toolFiles(title, [app], pieces);
        const folder = `apps/${app.id}/`;
        await this.recordToolAdditions(
          projectId,
          on.branch,
          own.filter((file) => file.path.startsWith(folder)),
        );
      }
      return files.map((file) => created(file));
    } catch (error) {
      if (error instanceof DefinitionError) {
        throw new ExecutorError(400, "invalid", error.message);
      }
      throw error;
    }
  }

  /**
   * Keeps what the tool adds to a branch, as it wrote it, for the next update of its code (ADR
   * 0030). Without it the update only asks about more files, so its failure stops nothing.
   */
  async recordToolAdditions(
    projectId: string,
    branch: string,
    files: readonly { path: string; content: string; before?: string | undefined }[],
  ) {
    if (files.length === 0) return;
    await bestEffort(this.logger, `Code added to ${projectId} not recorded`, () =>
      this.executor.recordToolAdditions(projectId, {
        branch,
        email: PLATFORM_AUTHOR.email,
        subjects: TOOL_SUBJECTS,
        author: PLATFORM_AUTHOR,
        files: files.map(({ path, content, before }) => ({
          path,
          content,
          ...(before === undefined ? {} : { before }),
        })),
      }),
    );
  }

  /** The pieces a branch has (ADR 0025), each known by a file it always brings. */
  async piecesOn(projectId: string, branch: string): Promise<Piece[]> {
    const found = await Promise.all(
      PIECE_MARKS.map(async ([piece, path]) => {
        try {
          await this.executor.file(projectId, branch, path);
          return [piece];
        } catch (error) {
          if (isMissing(error)) return [];
          throw error;
        }
      }),
    );
    return found.flat();
  }

  /**
   * The first application of a project whose branch has no API piece (a core alone, ADR 0025) also
   * brings the files of that piece: those the project lacks, and the shared ones it has not
   * changed. One changed by hand is not merged yet: a 409 names it.
   */
  private async apiPieceFiles(
    projectId: string,
    { branch, read }: { branch: string; read: ReadShown },
    title: string,
    app: { id: string; port: number },
    pieces: readonly Piece[],
  ): Promise<ApplicationFile[]> {
    const files = await pieceFiles(title, "api", { pieces }, [app], { base: this.base });
    const written: ApplicationFile[] = [];
    for (const { path, content, before } of files) {
      if (before === undefined) {
        written.push(created({ path, content }));
        continue;
      }
      const now = await read(path);
      if (now?.content !== before) {
        throw new ExecutorError(
          409,
          "file_exists",
          `${path} was changed since the project was made: the API piece cannot be added to it`,
          undefined,
          path,
        );
      }
      written.push({ ...now, path, content });
    }
    await this.recordToolAdditions(projectId, branch, files);
    return written;
  }

  /**
   * The files of a monorepo with these applications and these pieces, by path: each application
   * as `applicationFiles` writes it, its tests after those of the ones before.
   */
  async filesOf(
    title: string,
    apps: readonly { id: string; port: number }[],
    pieces: readonly Piece[],
  ) {
    const options = { base: this.base };
    const [first, ...others] = apps;
    const files = await toolFiles(title, first ? [first] : [], options, pieces);
    const all = new Map(files.map((file) => [file.path, file.content]));
    const before = first ? [first.id] : [];
    for (const app of others) {
      for (const file of await applicationFiles(title, app, before, options, pieces)) {
        all.set(file.path, file.content);
      }
      before.push(app.id);
    }
    return all;
  }

  /**
   * What the tool writes today for a monorepo it named `title`, with these applications and these
   * pieces (K2).
   */
  toolFiles(
    title: string,
    apps: readonly { id: string; port: number }[],
    pieces?: readonly Piece[],
  ) {
    return toolFiles(title, apps, { base: this.base }, pieces);
  }

  /**
   * Gives a project its repository: a new monorepo, committed on `defaultBranch` and pushed to an
   * empty remote if one is given, or a remote as it is. A failure leaves no workspace behind; a
   * second request meanwhile waits, then finds the repository made (409).
   */
  create(projectId: string, body: z.output<typeof createRepositorySchema>) {
    return this.creations.run(projectId, () => this.make(projectId, body));
  }

  private async make(projectId: string, body: z.output<typeof createRepositorySchema>) {
    const project = await this.project(projectId);
    if (await this.row(projectId)) {
      throw new ExecutorError(409, "workspace_exists", "The project has a repository already");
    }
    let workspace: ExecutorWorkspace;
    // A core with no database has no migration to write.
    let coreOnly = false;
    if (body.start === "remote") {
      workspace = await this.newWorkspace(projectId, {
        defaultBranch: body.defaultBranch,
        remote: body.remote!,
      });
    } else {
      await this.newWorkspace(projectId, { defaultBranch: body.defaultBranch });
      try {
        const title = projectName(project.name) === "" ? project.slug : project.name;
        let files;
        try {
          // With no application row, the project starts from its core alone (ADR 0025): the first
          // application brings the API piece with it.
          const [app, ...more] = await this.starterApps(projectId);
          coreOnly = app === undefined;
          const ci = body.remote?.ci ? [body.remote.ci] : [];
          files =
            app === undefined
              ? await projectFiles(title, { pieces: ci }, { base: this.base })
              : await starterFiles(title, app, { base: this.base }, ci);
          // A project made with several APIs gets the code of each, not of the first only: the
          // definition of the starter holds one application, so the others come as the console
          // adds one, each after those before it (their tests run in that order).
          for (const [index, id] of more.entries()) {
            const others = [app!, ...more.slice(0, index)];
            files.push(
              ...(await this.applicationFiles(
                projectId,
                { id, port: 3001 + index, kind: "nestjs" },
                others,
              )),
            );
          }
        } catch (error) {
          if (error instanceof DefinitionError) {
            throw new ExecutorError(400, "invalid", error.message);
          }
          throw error;
        }
        await this.executor.commit(projectId, {
          branch: body.defaultBranch,
          parent: null,
          message: STARTER_MESSAGE,
          author: PLATFORM_AUTHOR,
          changes: files.map(({ path, content }) => ({ path, content })),
        });
        // Before the remote is linked, which publishes every branch it finds.
        for (const name of WORKING_BRANCHES) {
          await bestEffort(this.logger, `Branch ${name} of ${projectId} not made`, () =>
            this.executor.createBranch(projectId, { name, from: body.defaultBranch }),
          );
        }
        workspace = body.remote
          ? await this.executor.linkRemote(projectId, body.remote)
          : await this.executor.describeWorkspace(projectId);
      } catch (error) {
        await this.forgetWorkspace(projectId);
        throw error;
      }
    }
    const url = body.remote?.url ?? null;
    try {
      const row = await this.db.transaction(async (tx) => {
        const [made] = await tx
          .insert(repositoriesTable)
          .values({
            projectId,
            remoteUrl: url,
            ...(url === null ? {} : this.sealed(projectId, url, body.remote?.token)),
            fetchedAt: url === null ? null : new Date(),
          })
          .returning();
        // Production follows the main branch the repository starts on, the one typed or the
        // remote's own, not `main` whatever it is (J7). A branch set in its form before stays.
        // Not a remote's own that another environment follows, such as `dev`: protected,
        // Production would make the branch of the work read only (L7).
        const others = await tx
          .select({ branch: environmentsTable.branch })
          .from(environmentsTable)
          .where(
            and(
              eq(environmentsTable.projectId, projectId),
              ne(environmentsTable.slug, "production"),
            ),
          );
        if (!others.some((other) => other.branch === workspace.defaultBranch)) {
          await tx
            .update(environmentsTable)
            .set({ branch: workspace.defaultBranch })
            .where(
              and(
                eq(environmentsTable.projectId, projectId),
                eq(environmentsTable.slug, "production"),
                eq(environmentsTable.branch, PRODUCTION_BRANCH),
              ),
            );
        }
        return made!;
      });
      if (body.start === "empty") {
        // Its lockfile, which the Dockerfile of its applications and its CI need (ADR 0072):
        // written first, so that the migration below is committed on top of it.
        await bestEffort(this.logger, `Lockfile of ${projectId} not started`, () =>
          this.executor.startLockfile(projectId, {
            branch: body.defaultBranch,
            message: LOCKFILE_MESSAGE,
            author: PLATFORM_AUTHOR,
            token: body.remote?.token,
          }),
        );
      }
      if (body.start === "empty" && !coreOnly) {
        // The first migration of its tables, as pnpm bootstrap writes it on a developer's
        // machine: the executor writes it with the project's own drizzle-kit, and commits it
        // after the starter, in the background. Dev needs it to build. Answered once the job
        // is started, not done: the page that made the project follows its install at once.
        await bestEffort(this.logger, `First migration of ${projectId} not started`, () =>
          this.startFirstMigration(projectId, body.defaultBranch, body.remote?.token),
        );
      }
      return this.view(await this.recognizeQuietly(row), workspace);
    } catch (error) {
      // Another process of the API made its repository first: the workspace is the one its row
      // names now, and stays.
      if (isUniqueViolation(error)) {
        throw new ExecutorError(409, "workspace_exists", "The project has a repository already");
      }
      await this.forgetWorkspace(projectId);
      // The project went meanwhile, and its workspace with it.
      if (isForeignKeyViolation(error)) throw refuse.notFound("no_such_project", "No such project");
      throw error;
    }
  }

  /** Links an empty remote to a project whose code lives in the executor only, and pushes it. */
  async linkRemote(projectId: string, remote: z.output<typeof remoteSchema>) {
    const row = await this.existing(projectId);
    if (row.remoteUrl !== null) {
      throw new ExecutorError(409, "has_remote", "The project has a remote repository already");
    }
    const { ci, ...address } = remote;
    const workspace = await this.executor.linkRemote(projectId, {
      ...address,
      ...(ci && (await this.ciCommit(projectId, ci))),
    });
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({
        remoteUrl: remote.url,
        ...this.sealed(projectId, remote.url, remote.token),
        fetchedAt: new Date(),
      })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(await this.recognizeQuietly(updated!), workspace);
  }

  /**
   * The commit that gives the main branch the CI asked for, none if it has one. The executor makes
   * it with the push of the link, and drops it if the remote turns that push down.
   */
  private async ciCommit(projectId: string, ci: keyof typeof CI_FILES) {
    const { defaultBranch } = await this.executor.describeWorkspace(projectId);
    const pieces = await this.piecesOn(projectId, defaultBranch);
    if (pieces.includes(ci)) return undefined;
    const { path, content } = ciFile(ci, pieces, { base: this.base });
    return {
      commit: { message: CI_MESSAGE, author: PLATFORM_AUTHOR, changes: [{ path, content }] },
    };
  }

  /** Forgets the remote of a project: its address, its token and its host. The code stays. */
  async unlinkRemote(projectId: string) {
    this.withRemote(await this.existing(projectId));
    const workspace = await this.executor.unlinkRemote(projectId);
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({
        remoteUrl: null,
        ...this.sealed(projectId, "", undefined),
        fetchedAt: null,
        host: null,
        hostChosen: false,
      })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(updated!, workspace);
  }

  /**
   * Replaces the token, once a fetch with it went through: a wrong token is never kept. A host
   * not chosen by hand is recognized again: GitLab tells what it is to a token only.
   */
  async replaceToken(projectId: string, token: string) {
    const row = this.withRemote(await this.existing(projectId));
    this.remoteStates.delete(projectId);
    const workspace = await this.executor.fetch(projectId, token);
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({ ...this.sealed(projectId, row.remoteUrl, token), fetchedAt: new Date() })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(
      updated!.hostChosen ? updated : await this.recognizeQuietly(updated!),
      workspace,
    );
  }

  /**
   * What serves the remote (ADR 0029), recognized and kept. Unless asked from the settings, a
   * host chosen by hand meanwhile stays: a choice is not replaced by a recognition it did not ask.
   */
  private async recognize(row: Row, overChoice = false) {
    const remote = this.withRemote(row);
    const host = await recognizeHost(this.hosts, remote.remoteUrl, this.token(remote));
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({ host, hostChosen: false })
      .where(
        and(
          eq(repositoriesTable.projectId, row.projectId),
          eq(repositoriesTable.remoteUrl, remote.remoteUrl),
          ...(overChoice ? [] : [eq(repositoriesTable.hostChosen, false)]),
        ),
      )
      .returning();
    return updated ?? (await this.existing(row.projectId));
  }

  /**
   * The host recognized as a remote is linked: a host that cannot be asked takes nothing from
   * the link, and stays not recognized until it is asked again from the settings.
   */
  private async recognizeQuietly(row: Row) {
    if (row.remoteUrl === null) return row;
    try {
      return await this.recognize(row);
    } catch (error) {
      this.logger.warn(`Host of ${row.projectId} not recognized: ${messageOf(error)}`);
      return row;
    }
  }

  /**
   * What serves the remote of a project, null without one: recognized first when it is not yet,
   * 424 `remote_unreachable` when it cannot be asked.
   */
  async hostOf(projectId: string): Promise<RepositoryHost | null> {
    const row = await this.existing(projectId);
    if (row.remoteUrl === null) return null;
    const known = hostOf(row);
    if (known) return known.kind;
    // Kept by the recognition, or chosen meanwhile: either way, the row has one now.
    return hostOf(await this.recognize(row))!.kind;
  }

  /** The address of the remote and its token, for the calls to its host (ADR 0029). */
  async remoteAccess(projectId: string) {
    const row = this.withRemote(await this.existing(projectId));
    return { remoteUrl: row.remoteUrl, token: this.token(row) };
  }

  /** Merges a branch into another (ADR 0029), and pushes the target with the token kept. */
  async mergeBranches(projectId: string, input: ExecutorMergeInput) {
    const row = await this.existing(projectId);
    return this.executor.mergeBranches(projectId, { ...input, token: this.token(row) });
  }

  /** Settles the conflicts of a merge on its source (K27), and pushes it with the token kept. */
  async resolveConflicts(projectId: string, input: ExecutorResolution) {
    const row = await this.existing(projectId);
    return this.executor.resolveConflicts(projectId, { ...input, token: this.token(row) });
  }

  /** Makes the branch of an update of the tool's code (K2), and pushes it with the token kept. */
  async updateToolCode(projectId: string, input: ExecutorToolCodeUpdate) {
    const row = await this.existing(projectId);
    return this.executor.updateToolCode(projectId, { ...input, token: this.token(row) });
  }

  /** The host of the remote chosen by hand, or recognized again (`auto`). */
  async setHost(projectId: string, choice: z.output<typeof repositoryHostChoiceSchema>) {
    const row = this.withRemote(await this.existing(projectId));
    let updated: Row;
    if (choice.host === "auto") {
      // A host that cannot be asked leaves the one there, chosen or not: 424.
      updated = await this.recognize(row, true);
    } else {
      [updated] = (await this.db
        .update(repositoriesTable)
        .set({ host: choice.host, hostChosen: true })
        .where(eq(repositoriesTable.projectId, projectId))
        .returning()) as [Row];
    }
    return this.view(updated, await this.workspaceOf(projectId));
  }

  /** The convention the titles of its commits follow from now on (ADR 0020). */
  async setCommitConvention(projectId: string, convention: CommitConvention) {
    await this.existing(projectId);
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({
        commitConvention: convention.kind === "none" ? null : convention.kind,
        commitPattern: convention.kind === "pattern" ? convention.pattern : null,
      })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(updated, await this.workspaceOf(projectId));
  }

  /** The convention the titles of the commits of a project follow; none without a repository. */
  async commitConvention(projectId: string): Promise<CommitConvention> {
    const row = await this.row(projectId);
    return row ? conventionOf(row) : { kind: "none" };
  }

  /** The token of the remote, to push a branch: none without a remote. */
  async remoteToken(projectId: string) {
    const row = await this.row(projectId);
    return row ? this.token(row) : undefined;
  }

  /** Takes the branches of the remote as they are. */
  async fetch(projectId: string) {
    const row = this.withRemote(await this.existing(projectId));
    this.remoteStates.delete(projectId);
    const workspace = await this.executor.fetch(projectId, this.token(row));
    const [updated] = await this.db
      .update(repositoriesTable)
      .set({ fetchedAt: new Date() })
      .where(eq(repositoriesTable.projectId, projectId))
      .returning();
    return this.view(updated, workspace);
  }

  /**
   * Whether the remote answers with the token kept, asked now: a refusal of the remote is a state
   * to show, not a failure of the request. The executor down still fails it.
   */
  async connection(projectId: string): Promise<RepositoryConnection> {
    const row = this.withRemote(await this.existing(projectId));
    const checkedAt = new Date().toISOString();
    try {
      await this.executor.checkRemote(projectId, this.token(row));
      return { state: "connected", checkedAt };
    } catch (error) {
      if (!(error instanceof ExecutorError)) throw error;
      // A token that no longer opens is one to replace, as one the remote refuses.
      if (error.problem === "remote_auth") return { state: "auth", checkedAt };
      if (error.problem === "remote_unreachable") return { state: "unreachable", checkedAt };
      if (error.problem === "remote_failed" || error.problem === "remote_refused") {
        return { state: "failed", checkedAt };
      }
      throw error;
    }
  }

  /**
   * What the remote has that the project does not, by branch: the commits pushed from outside the
   * tool. Kept for a minute so that an editor open in several tabs does not ask the remote at each
   * reading; a fetch forgets it. A remote that does not answer, or none, is a state, never an error:
   * the badge it feeds is a hint that must not slow the editor nor fail.
   */
  async remoteState(projectId: string): Promise<RepositoryRemoteState> {
    const row = await this.existing(projectId);
    const checkedAt = new Date().toISOString();
    if (row.remoteUrl === null) return { state: "none", checkedAt, branches: [], kept: [] };
    const kept = this.remoteStates.get(projectId);
    if (kept && Date.now() - kept.at < REMOTE_STATE_MS) return kept.state;
    let state: RepositoryRemoteState;
    try {
      const { branches, kept } = await this.executor.remoteAhead(projectId, this.token(row));
      state = { state: "connected", checkedAt, branches, kept };
    } catch (error) {
      if (!(error instanceof ExecutorError)) throw error;
      state = { state: "unreachable", checkedAt, branches: [], kept: [] };
    }
    this.remoteStates.set(projectId, { at: Date.now(), state });
    return state;
  }

  /** Commits changes on a branch, and pushes them with the token kept. */
  async commit(projectId: string, input: ExecutorCommit) {
    const row = await this.existing(projectId);
    return this.executor.commit(projectId, { ...input, token: this.token(row) });
  }

  /**
   * Writes the migrations of a branch with the project's own drizzle-kit, and commits them by the
   * tool, in the background: after a commit that changed its tables. drizzle-kit asks nothing
   * there: a change it cannot tell a rename from (a column gone, another come) fails the job, which
   * holds what it asked; the answers given, it runs again.
   */
  async startMigrations(
    projectId: string,
    branch: string,
    message: string,
    {
      hints = [],
      repair,
      remove,
      fix,
    }: {
      hints?: MigrationHint[];
      repair?: { message: string };
      remove?: { message: string; migrations: string[] };
      fix?: { message: string; fixes: MigrationFix[]; undoAll?: boolean };
    } = {},
  ) {
    const row = await this.existing(projectId);
    return this.executor.startMigrations(projectId, {
      branch,
      message,
      author: PLATFORM_AUTHOR,
      token: this.token(row),
      ...(hints.length > 0 ? { hints } : {}),
      ...(repair ? { repair } : {}),
      ...(remove ? { remove } : {}),
      ...(fix ? { fix } : {}),
    });
  }

  /**
   * Writes the first migration of a project again before Dev deploys `devBranch`: its build needs
   * one, and no commit of a table may come to write it (#1154). Nothing while a job runs, once one
   * passed, or once the branch has a migration. With no job kept, as after a restart of the
   * executor (#1192), only for a database in a repository the tool made.
   */
  async retryFirstMigration(projectId: string, devBranch: string) {
    const { branches, defaultBranch } = await this.executor.describeWorkspace(projectId);
    // Dev's own branch is made from the default one by its first deploy, built or not.
    const branch = branches.some((known) => known.name === devBranch) ? devBranch : defaultBranch;
    const { jobs } = await this.executor.jobs(projectId, undefined, "migrations");
    const tried = jobs.filter((job) => job.branch === branch || job.branch === defaultBranch);
    if (tried.some((job) => job.status !== "failed")) return;
    if (await this.has(projectId, branch, "packages/db/migrations")) return;
    if (tried.length === 0 && !(await this.toolMadeDatabase(projectId, branch))) return;
    await this.startFirstMigration(projectId, branch, this.token(await this.existing(projectId)));
  }

  /** Whether the branch has the database of the tool, in a repository the tool wrote. */
  private async toolMadeDatabase(projectId: string, branch: string) {
    if (!(await this.piecesOn(projectId, branch)).includes("database")) return false;
    const { commit } = await this.executor.toolCode(projectId, {
      branch,
      email: PLATFORM_AUTHOR.email,
      subjects: TOOL_SUBJECTS,
    });
    return commit !== null;
  }

  /** Whether a folder is on a branch. */
  private async has(projectId: string, branch: string, folder: string) {
    const tree = await this.executor.tree(projectId, branch, folder).catch(ifMissing);
    return tree !== undefined;
  }

  private startFirstMigration(projectId: string, branch: string, token: string | undefined) {
    return this.executor.startMigrations(projectId, {
      branch,
      name: "init",
      message: MIGRATION_MESSAGE,
      author: PLATFORM_AUTHOR,
      token,
    });
  }

  /**
   * Writes the lockfile of a branch from its manifests, and commits it by the tool, in the
   * background: every install of the executor refuses a branch whose lockfile is behind.
   */
  async startLockfile(projectId: string, branch: string, message: string) {
    const row = await this.existing(projectId);
    return this.executor.startLockfile(projectId, {
      branch,
      message,
      author: PLATFORM_AUTHOR,
      token: this.token(row),
    });
  }

  async createBranch(projectId: string, body: z.output<typeof newBranchSchema>) {
    const row = await this.existing(projectId);
    return this.executor.createBranch(projectId, { ...body, token: this.token(row) });
  }

  /** Brings a history a fetch kept back as a branch, on the remote too. */
  async recoverHistory(projectId: string, body: z.output<typeof recoverHistorySchema>) {
    const row = await this.existing(projectId);
    const branch = await this.executor.recoverRewritten(projectId, {
      head: body.head,
      token: this.token(row),
    });
    this.remoteStates.delete(projectId);
    return branch;
  }

  /** Deletes a branch (K32), on the remote with the token kept. */
  async deleteBranch(projectId: string, body: z.output<typeof deleteBranchSchema>) {
    const row = await this.existing(projectId);
    return this.executor.deleteBranch(projectId, { ...body, token: this.token(row) });
  }

  async tree(projectId: string, branch: string, path: string) {
    await this.existing(projectId);
    return this.executor.tree(projectId, branch, path);
  }

  async fileList(projectId: string, branch: string) {
    await this.existing(projectId);
    return this.executor.fileList(projectId, branch);
  }

  async file(projectId: string, branch: string, path: string, commit?: string) {
    await this.existing(projectId);
    return this.executor.file(projectId, branch, path, commit);
  }

  /** The bytes of a file of a branch, and its blob: an image to show, a file to download. */
  async raw(projectId: string, branch: string, path: string) {
    await this.existing(projectId);
    const raw = await this.executor.raw(projectId, branch, path);
    return { path: raw.path, sha: raw.sha, bytes: Buffer.from(raw.content, "base64") };
  }

  /**
   * The committed files of a branch as a zip, and its name: the project and the branch, whose
   * slashes would be folders in the name of a file. Its files are in a folder of that name.
   */
  async archive(projectId: string, branch: string) {
    const project = await this.project(projectId);
    await this.existing(projectId);
    const name = `${project.slug}-${branch.replaceAll("/", "-")}`;
    const archive = await this.executor.archive(projectId, branch, name);
    return { name, bytes: Buffer.from(archive.content, "base64") };
  }

  async index(projectId: string, branch: string) {
    await this.existing(projectId);
    return this.executor.index(projectId, branch);
  }

  async commitDates(projectId: string, shas: string[]) {
    await this.existing(projectId);
    return this.executor.commitDates(projectId, shas);
  }

  async versionHistory(projectId: string, branch: string, slug: string) {
    await this.existing(projectId);
    return this.executor.versionHistory(projectId, branch, slug);
  }

  async versionSource(projectId: string, branch: string, slug: string, version: number) {
    await this.existing(projectId);
    return this.executor.versionSource(projectId, branch, slug, version);
  }

  /**
   * A file of the editor as the project's formatter leaves it (ADR 0019): oxfmt, the version the
   * generated projects have, with the `.oxfmtrc.json` of the branch; its defaults without one.
   * oxfmt runs in a process apart (`Formatter`), which code nested too deep for it stops.
   */
  async format(projectId: string, body: z.output<typeof formatFileSchema>) {
    await this.existing(projectId);
    const { options } = await this.formatSettings(projectId, body.branch);
    let { code, errors } = await this.formatter.format(body.path, body.content, options);
    if (errors[0]?.startsWith("Failed to parse configuration")) {
      // Settings the formatter refuses: its own, as for settings that are not JSON.
      ({ code, errors } = await this.formatter.format(body.path, body.content, {}));
    }
    const [first] = errors;
    if (first) {
      throw new ExecutorError(
        400,
        "unformatted",
        `The code cannot be formatted: ${first}`,
        undefined,
        first,
      );
    }
    return { content: code };
  }

  /**
   * The changes as the project's formatter leaves them, so that the branch passes the
   * `format:check` of its CI, whoever wrote them: the editor, the API or the tool. A file that
   * cannot be formatted is committed as it is, and so is what the formatter does not read: bytes,
   * the lockfile and the migrations, which the project's settings leave out.
   */
  async formatChanges<Change extends { path: string; content: string | null; encoding?: string }>(
    projectId: string,
    branch: string,
    changes: Change[],
  ): Promise<Change[]> {
    let settings: Promise<FormatSettings> | undefined;
    return Promise.all(
      changes.map(async (change) => {
        const { path, content, encoding } = change;
        if (content === null || encoding === "base64" || !isFormatted(path)) return change;
        try {
          settings ??= this.formatSettings(projectId, branch);
          const { options, ignored } = await settings;
          if (isIgnored(path, ignored)) return change;
          const { code, errors } = await this.formatter.format(path, content, options);
          return errors.length > 0 ? change : { ...change, content: code };
        } catch (error) {
          this.logger.warn(`${path} of ${projectId} not formatted: ${messageOf(error)}`);
          return change;
        }
      }),
    );
  }

  /**
   * The settings of the formatter on a branch: those that say how to write a file, and the paths
   * it leaves out.
   */
  private async formatSettings(projectId: string, branch: string): Promise<FormatSettings> {
    let text: string | null;
    try {
      text = (await this.executor.file(projectId, branch, ".oxfmtrc.json")).content;
    } catch (error) {
      if (isMissing(error)) {
        return { options: {}, ignored: [] };
      }
      throw error;
    }
    const ignored = ignorePatternsOf(text ?? undefined);
    try {
      return { options: formatOptionsOf(text ?? undefined), ignored };
    } catch {
      // Settings that do not read: the formatter's own, rather than no formatting at all.
      return { options: {}, ignored };
    }
  }

  /**
   * Deletes the workspace of a project about to be deleted: first, so that an executor that does
   * not answer keeps the project, and the code it alone may hold.
   */
  async forget(projectId: string) {
    if (!(await this.row(projectId))) return;
    try {
      await this.executor.deleteWorkspace(projectId);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
}
