import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Inject,
  Injectable,
} from "@nestjs/common";
import {
  type BlockingMigrations,
  type MigrationFix,
  type MigrationTrial,
  type BranchComparison,
  type BranchDeletion,
  type ChangePackage,
  type PackageDetails,
  type PackageHit,
  type PopularPackageHit,
  type ElementIndex,
  FAILED_DEPENDENCY,
  type Job,
  type MergeConflict,
  type MergeConflicts,
  type MigrationCheck,
  type MigrationHint,
  type RepositoryFile,
  type RepositoryProblem,
  type SecretFinding,
  type RepositorySearch,
  type RepositorySearchResult,
  type RepositoryFiles,
  type RepositoryTree,
  type VersionHistory,
  type VersionSource,
} from "@repo/schemas";

import { type ApiEnv, ENV } from "#src/env";
import { messageOf } from "#src/projects/background";

/**
 * The longest an action of the executor may take: a fetch or a push over the network, made of
 * several git commands of a minute at most each.
 */
const TIMEOUT_MS = 150_000;

/** What failed with the executor or the repository it holds, with the status the API answers. */
export class ExecutorError extends Error {
  constructor(
    readonly statusCode: number,
    readonly problem: RepositoryProblem,
    message: string,
    /** The files a merge conflicts in. */
    readonly paths?: string[],
    /** What a host said when it refused, in its own words: the console shows them as they are. */
    readonly said?: string,
    /** Where a commit looks like it holds a secret. */
    readonly findings?: SecretFinding[],
  ) {
    super(message);
    this.name = "ExecutorError";
  }
}

/** The executor has no such file, folder or branch. */
export const isMissing = (error: unknown) =>
  error instanceof ExecutorError && error.problem === "not_found";

/** For a `.catch`: nothing when the executor does not have what was asked, else the error. */
export function ifMissing(error: unknown) {
  if (isMissing(error)) return undefined;
  throw error;
}

/**
 * For a `.catch` on the read of a file that may have no text to give: nothing when the branch does
 * not have it, or when it is past what the executor reads, else the error. An executor that does
 * not answer never passes for an absent file.
 */
export function ifUnreadable(error: unknown) {
  if (error instanceof ExecutorError && error.problem === "too_large") return undefined;
  return ifMissing(error);
}

/**
 * The text of a file of a branch, null when the branch does not have it. Bytes that are not text
 * read as "".
 */
export async function textIfAny(
  executor: Pick<ExecutorClient, "file">,
  projectId: string,
  branch: string,
  path: string,
) {
  const file = await executor.file(projectId, branch, path).catch(ifMissing);
  return file ? (file.content ?? "") : null;
}

/** An executor error is the API's answer: its status, its problem, its message. */
@Catch(ExecutorError)
export class ExecutorErrorFilter implements ExceptionFilter {
  catch(error: ExecutorError, host: ArgumentsHost) {
    const response = host
      .switchToHttp()
      .getResponse<{ err?: unknown; status(code: number): { json(body: unknown): void } }>();
    // Logged by pino-http with the answer. The message never holds the token.
    response.err = error;
    response.status(error.statusCode).json({
      statusCode: error.statusCode,
      problem: error.problem,
      message: error.message,
      ...(error.paths ? { paths: error.paths } : {}),
      ...(error.said ? { said: error.said } : {}),
      ...(error.findings ? { findings: error.findings } : {}),
    });
  }
}

/** What the executor answers when it refuses: a problem, with a code or a reason sometimes. */
interface ExecutorProblem {
  title?: string;
  code?: string;
  reason?: "auth" | "unreachable" | "refused" | "workflows" | "other";
  /** What the remote said when it refused a push, in its own words. */
  said?: string;
  /** The files a merge conflicts in. */
  paths?: string[];
}

/** The codes of a conflict the executor gives, which the API passes on as they are. */
const CODES = new Set<RepositoryProblem>([
  "remote_moved",
  "remote_not_empty",
  "has_remote",
  "no_remote",
  "workspace_exists",
  "branch_exists",
  "branch_moved",
  "merge_conflict",
  "unrelated_histories",
  "up_to_date",
  "default_branch",
  "branch_not_merged",
  "migrations_unreadable",
  "migrations_changed",
  "fix_refused",
]);

/** The problem the API reports for an answer of the executor other than 2xx. */
function problemOf(status: number, body: ExecutorProblem): [number, RepositoryProblem] {
  if (status === 409) {
    return [409, [...CODES].find((code) => code === body.code) ?? "branch_moved"];
  }
  if (status === 502 && body.code === "registry_unavailable") {
    return [FAILED_DEPENDENCY, "registry_unavailable"];
  }
  if (status === 502) {
    return [
      FAILED_DEPENDENCY,
      body.reason === "auth"
        ? "remote_auth"
        : body.reason === "unreachable"
          ? "remote_unreachable"
          : body.reason === "refused"
            ? "remote_refused"
            : body.reason === "workflows"
              ? "remote_workflows"
              : "remote_failed",
    ];
  }
  if (status === 504) return [FAILED_DEPENDENCY, "remote_unreachable"];
  if (status === 400) return [400, "invalid"];
  if (status === 404) return [404, "not_found"];
  if (status === 413) return [413, "too_large"];
  if (status === 503 && body.code === "dev_unavailable") return [503, "dev_unavailable"];
  // 401, 503: the executor refuses the platform, which is how it is set up, not the user's doing.
  return [503, "executor_unavailable"];
}

interface ExecutorBranch {
  name: string;
  head: string;
}

/** A branch merged into another (ADR 0029), on the heads the page showed. */
export interface ExecutorMergeInput {
  source: string;
  target: string;
  /** Null: the target is absent, and the merge makes it. */
  expected: { source: string; target: string | null };
  message: string;
  author: { name: string; email: string };
}

/** The conflicts of a merge settled, each as a branch has the file or as a text (K27). */
export interface ExecutorResolution extends Omit<ExecutorMergeInput, "expected"> {
  expected: { source: string; target: string };
  files: ({ path: string; keep: "source" | "target" } | { path: string; content: string })[];
}

/** How the commits of the tool's code are known in the history of a branch (K2). */
export interface ToolCodeMarks {
  branch: string;
  email: string;
  subjects: string[];
}

/** What the tool adds to a branch, as it wrote it; `before`: what it was without, if it was. */
export interface ExecutorToolAdditions extends ToolCodeMarks {
  files: { path: string; content: string; before?: string }[];
  author: { name: string; email: string };
}

/** What the tool writes today for a project, over the last commit of its code the branch has. */
export interface ExecutorToolCode {
  branch: string;
  commit: string;
  apps: string[];
  files: { path: string; content: string }[];
  /** An application of that commit as the tool writes it today: what one added since is worked out from. */
  model?: { app: string; files: { path: string; content: string }[] };
  message: string;
  baseMessage: string;
  author: { name: string; email: string };
}

/** The branch of an update of the tool's code, with its conflicts settled. */
export interface ExecutorToolCodeUpdate {
  branch: string;
  name: string;
  label: string;
  head: string;
  base: string;
  update: string;
  files: ExecutorResolution["files"];
  message: string;
  author: { name: string; email: string };
}

/** How a merge moved its target, and whether the remote has it. */
export interface ExecutorMerge {
  target: string;
  commit: string;
  previous: string | null;
  method: "fast_forward" | "merge_commit" | "created";
  pushed: boolean;
}

export interface ExecutorWorkspace {
  defaultBranch: string;
  remote: { url: string } | null;
  branches: ExecutorBranch[];
}

/** An application of Dev as the executor runs it: never its key. */
interface ExecutorDevApp {
  id: string;
  port: number;
  status: "running" | "restarting" | "stopped";
  restarts: number;
  stoppedFor?: "memory";
  startedAt: string | null;
  /** The end of what it wrote. */
  output: string;
}

export interface ExecutorDev {
  branch: string;
  /** The commit Dev runs, and since when; null before its first deploy. */
  commit: string | null;
  deployedAt: string | null;
  apps: ExecutorDevApp[];
}

/** The bytes of a file, whatever they hold, in base64, with its blob and the head's commit. */
export interface ExecutorRaw {
  branch: string;
  path: string;
  sha: string;
  size: number;
  commit: string;
  content: string;
}

/** The committed files of a branch as a zip, in base64, with the commit they are of. */
export interface ExecutorArchive {
  branch: string;
  commit: string;
  size: number;
  content: string;
}

/** The drafts of a branch its checks put over its head: when the latest was saved, and each. */
export interface ChecksDrafts {
  savedAt: string;
  changes: { path: string; content: string | null; encoding: "utf-8" | "base64" }[];
}

export interface ExecutorCommit {
  branch: string;
  parent: string | null;
  message: string;
  author: { name: string; email: string };
  /** A text, or with `encoding` `base64` the bytes of a binary file; null deletes the file. */
  changes: { path: string; content: string | null; encoding?: "utf-8" | "base64" }[];
}

/**
 * The executor's closed list of actions on the repository of a project (apps/executor). A token
 * goes with the one request that needs it, and nowhere else.
 */
@Injectable()
export class ExecutorClient {
  private readonly url: string;
  private readonly secret: string | undefined;

  constructor(@Inject(ENV) env: ApiEnv) {
    this.url = env.EXECUTOR_URL.replace(/\/+$/, "");
    this.secret = env.EXECUTOR_SECRET;
  }

  /** Whether this tool has an executor at all: without one it holds no repository to read. */
  get configured() {
    return this.secret !== undefined;
  }

  private call<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    projectId: string,
    path: string,
    options: { body?: object; query?: Record<string, string> } = {},
  ) {
    return this.request<T>(method, `projects/${projectId}/${path}`, options);
  }

  /** `path` after `/v1/`: what the executor serves for a project, or for all of them. */
  private async request<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    { body, query }: { body?: object; query?: Record<string, string> } = {},
  ): Promise<T> {
    if (this.secret === undefined) {
      throw new ExecutorError(
        503,
        "executor_unavailable",
        "EXECUTOR_SECRET is not set: run pnpm bootstrap",
      );
    }
    const search = query ? `?${new URLSearchParams(query).toString()}` : "";
    let response: Response;
    try {
      response = await fetch(`${this.url}/v1/${path}${search}`, {
        method,
        headers: {
          authorization: `Bearer ${this.secret}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new ExecutorError(
        503,
        "executor_unavailable",
        `The executor does not answer at ${this.url}: ${messageOf(error)}`,
      );
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const problem = (parsed ?? {}) as ExecutorProblem;
      const [status, code] = problemOf(response.status, problem);
      throw new ExecutorError(
        status,
        code,
        problem.title ?? `The executor answered ${response.status}`,
        Array.isArray(problem.paths) ? problem.paths : undefined,
        problem.reason === "refused" && problem.said ? problem.said : undefined,
      );
    }
    return parsed as T;
  }

  /**
   * Has the executor remove the tools that no extension installed names any more (ADR 0036): after
   * an extension is installed or removed. The names of those removed.
   */
  pruneToolchains() {
    return this.request<{ removed: string[] }>("POST", "toolchains/prune");
  }

  createWorkspace(
    projectId: string,
    input: { defaultBranch: string; remote?: { url: string; token?: string | undefined } },
  ) {
    return this.call<ExecutorWorkspace>("PUT", projectId, "workspace", { body: input });
  }

  describeWorkspace(projectId: string) {
    return this.call<ExecutorWorkspace>("GET", projectId, "workspace");
  }

  /**
   * What merging `source` into `target` would do and bring (ADR 0029); `at` these commits, what
   * their merge brought (a null target: it was absent).
   */
  compare(
    projectId: string,
    source: string,
    target: string,
    at?: { source: string; target: string | null },
  ) {
    return this.call<BranchComparison>("GET", projectId, "comparison", {
      query: {
        source,
        target,
        ...(at && { sourceCommit: at.source }),
        ...(at?.target && { targetCommit: at.target }),
      },
    });
  }

  /** Whether the migrations apply once a branch is merged into another (K29). */
  checkMigrations(projectId: string, source: string, target: string) {
    return this.call<MigrationCheck>("GET", projectId, "migration-check", {
      query: { source, target },
    });
  }

  /** The files that conflict when a branch is merged into another (K27). */
  conflicts(projectId: string, source: string, target: string) {
    return this.call<MergeConflicts>("GET", projectId, "conflicts", { query: { source, target } });
  }

  /** One of them, with the texts of both branches. */
  conflict(projectId: string, source: string, target: string, path: string) {
    return this.call<MergeConflict>("GET", projectId, "conflicts/file", {
      query: { source, target, path },
    });
  }

  /** Settles them by a commit on the source, then pushed when the project has a remote. */
  resolveConflicts(projectId: string, input: ExecutorResolution & { token?: string | undefined }) {
    return this.call<{ branch: string; commit: string; previous: string; pushed: boolean }>(
      "POST",
      projectId,
      "conflict-resolutions",
      { body: input },
    );
  }

  /** The last commit of the tool's code a branch has, and the applications it had there (K2). */
  toolCode(projectId: string, { branch, email, subjects }: ToolCodeMarks) {
    return this.call<{ head: string; commit: string | null; since: string | null; apps: string[] }>(
      "POST",
      projectId,
      "tool-code/search",
      { body: { branch, email, subjects } },
    );
  }

  /** What the tool adds to a branch, kept for the next update of its code. */
  recordToolAdditions(projectId: string, input: ExecutorToolAdditions) {
    return this.call<void>("POST", projectId, "tool-code/additions", { body: input });
  }

  /** What bringing it up to date would change, and the files in conflict: no branch moves. */
  prepareToolCode(projectId: string, input: ExecutorToolCode) {
    return this.call<{
      head: string;
      base: string;
      update: string;
      files: BranchComparison["files"];
      conflicts: MergeConflicts["files"];
    }>("POST", projectId, "tool-code", { body: input });
  }

  /** A file in conflict there; `source` and `target` name the two sides in git's marks. */
  toolCodeConflict(
    projectId: string,
    query: Record<"head" | "base" | "update" | "path" | "source" | "target", string>,
  ) {
    return this.call<MergeConflict>("GET", projectId, "tool-code/conflict", { query });
  }

  /** Makes the branch that brings it up to date, pushed when the project has a remote. */
  updateToolCode(
    projectId: string,
    input: ExecutorToolCodeUpdate & { token?: string | undefined },
  ) {
    return this.call<{ name: string; commit: string; paths: string[]; pushed: boolean }>(
      "POST",
      projectId,
      "tool-code/branches",
      { body: input },
    );
  }

  /** Merges a branch into another, then pushes the target when the project has a remote. */
  mergeBranches(projectId: string, input: ExecutorMergeInput & { token?: string | undefined }) {
    return this.call<ExecutorMerge>("POST", projectId, "branch-merges", { body: input });
  }

  deleteWorkspace(projectId: string) {
    return this.call<void>("DELETE", projectId, "workspace");
  }

  createBranch(
    projectId: string,
    input: { name: string; from: string; token?: string | undefined },
  ) {
    return this.call<ExecutorBranch & { pushed: boolean }>("POST", projectId, "branches", {
      body: input,
    });
  }

  /** Brings a kept history back as a branch, pushed when the project has a remote. */
  recoverRewritten(projectId: string, input: { head: string; token?: string | undefined }) {
    return this.call<ExecutorBranch & { pushed: boolean }>("POST", projectId, "rewritten/recover", {
      body: input,
    });
  }

  /** The commits a branch has and no other does: what its deletion would lose (K32). */
  ownCommits(projectId: string, branch: string) {
    return this.call<{ branch: string; head: string } & BranchDeletion["commits"]>(
      "GET",
      projectId,
      "own-commits",
      { query: { branch } },
    );
  }

  /** Deletes a branch, on the remote first when the project has one. */
  deleteBranch(
    projectId: string,
    input: { name: string; expected: string; unmerged: boolean; token?: string | undefined },
  ) {
    return this.call<ExecutorBranch & { pushed: boolean }>("POST", projectId, "branch-deletions", {
      body: input,
    });
  }

  tree(projectId: string, branch: string, path: string) {
    return this.call<RepositoryTree>("GET", projectId, "tree", { query: { branch, path } });
  }

  /** The paths of every file of a branch, for the palette. */
  fileList(projectId: string, branch: string) {
    return this.call<RepositoryFiles>("GET", projectId, "files", { query: { branch } });
  }

  file(projectId: string, branch: string, path: string, commit?: string) {
    return this.call<RepositoryFile>("GET", projectId, "file", {
      query: { branch, path, ...(commit === undefined ? {} : { commit }) },
    });
  }

  /** The bytes of a file, whatever they hold: an image to show, a file to download. */
  raw(projectId: string, branch: string, path: string) {
    return this.call<ExecutorRaw>("GET", projectId, "raw", { query: { branch, path } });
  }

  /** The committed files of a branch as a zip, each under `prefix/`. */
  archive(projectId: string, branch: string, prefix: string) {
    return this.call<ExecutorArchive>("GET", projectId, "archive", { query: { branch, prefix } });
  }

  /** The element index of a branch (ADR 0020): its workflows, functions, events, tables, problems. */
  index(projectId: string, branch: string) {
    return this.call<ElementIndex>("GET", projectId, "index", { query: { branch } });
  }

  /** When the commits were made, by full sha: those the repository lacks left out. */
  commitDates(projectId: string, shas: string[]) {
    return this.call<{ dates: Record<string, string> }>("GET", projectId, "commit-dates", {
      query: { shas: shas.join(",") },
    });
  }

  /** When each version of a workflow started on the branch, and why. */
  versionHistory(projectId: string, branch: string, slug: string) {
    return this.call<VersionHistory>("GET", projectId, "version-history", {
      query: { branch, slug },
    });
  }

  /** Where the code of a version of a workflow is: the branch, or a commit of its history. */
  versionSource(projectId: string, branch: string, slug: string, version: number) {
    return this.call<VersionSource>("GET", projectId, "version-source", {
      query: { branch, slug, version: String(version) },
    });
  }

  commit(projectId: string, input: ExecutorCommit & { token?: string | undefined }) {
    return this.call<{ branch: string; commit: string; parent: string | null; pushed: boolean }>(
      "POST",
      projectId,
      "commits",
      { body: input },
    );
  }

  /**
   * The lines of the text files of a branch that match a search, each draft sent in place of its
   * file (`content` null: a draft that deletes it).
   */
  search(
    projectId: string,
    input: RepositorySearch & { drafts: { path: string; content: string | null }[] },
  ) {
    return this.call<RepositorySearchResult>("POST", projectId, "search", { body: input });
  }

  /** The blob of each path at the head of a branch, and the head. */
  status(projectId: string, input: { branch: string; paths: string[] }) {
    return this.call<{ head: string; files: { path: string; sha: string | null }[] }>(
      "POST",
      projectId,
      "status",
      { body: input },
    );
  }

  /** Starts the checks of a branch in the background, of its drafts over its head if given. */
  startChecks(projectId: string, branch: string, drafts?: ChecksDrafts) {
    return this.call<Job>("POST", projectId, "jobs", {
      body: { kind: "checks", branch, ...(drafts ? { drafts } : {}) },
    });
  }

  /** Starts the tests of a branch in the background, as they are committed. */
  startTests(projectId: string, branch: string) {
    return this.call<Job>("POST", projectId, "jobs", { body: { kind: "tests", branch } });
  }

  /**
   * Writes the migrations of a project with its own drizzle-kit, and commits them on the branch,
   * in the background: the first one after the starter monorepo, then after a commit that changes
   * the tables, and again with the answers to what drizzle-kit asked.
   */
  startMigrations(
    projectId: string,
    input: {
      branch: string;
      name?: string;
      message: string;
      author: { name: string; email: string };
      token?: string | undefined;
      hints?: MigrationHint[];
      /** Puts migrations in conflict in a row first, in a commit of its own. */
      repair?: { message: string };
      /** Removes the migrations that block Dev first, in a commit of its own. */
      remove?: { message: string; migrations: string[] };
      /** Corrects the columns Dev would refuse first, in a commit of its own (ADR 0087). */
      fix?: { message: string; fixes: MigrationFix[]; undoAll?: boolean };
    },
  ) {
    return this.call<Job>("POST", projectId, "jobs", { body: { kind: "migrations", ...input } });
  }

  /** What Dev would refuse of the migrations of a branch it has not applied, tried on its rows. */
  tryMigrations(projectId: string, branch: string) {
    return this.call<Omit<MigrationTrial, "heldBy">>("GET", projectId, "migrations/trial", {
      query: { branch },
    });
  }

  /** The migration that does not apply in Dev, and those to remove for the next ones to go. */
  blockingMigrations(projectId: string, branch: string) {
    return this.call<Omit<BlockingMigrations, "heldBy">>("GET", projectId, "migrations/blocking", {
      query: { branch },
    });
  }

  /**
   * Writes `pnpm-lock.yaml` from the manifests of a branch, and commits it there, in the
   * background: after a commit that changes one of them.
   */
  startLockfile(
    projectId: string,
    input: {
      branch: string;
      message: string;
      author: { name: string; email: string };
      token?: string | undefined;
    },
  ) {
    return this.call<Job>("POST", projectId, "jobs", { body: { kind: "lockfile", ...input } });
  }

  /** The packages of the installation's registry that match a text (ADR 0089). */
  searchPackages(text: string) {
    return this.request<PackageHit[]>("GET", "packages/search", { query: { text } });
  }

  /** The popular packages of some frameworks, in npm's order (cached an hour by the executor). */
  popularPackages(frameworks: readonly string[]) {
    return this.request<PopularPackageHit[]>("GET", "packages/popular", {
      query: { frameworks: frameworks.join(",") },
    });
  }

  /** The logo of a package as a `data:` URL, or null: the executor never fails on it. */
  packageLogo(name: string) {
    return this.request<{ logo: string | null }>("GET", "packages/logo", { query: { name } });
  }

  /** The picture of a collaborator of a package as a `data:` URL, or null: never an error. */
  packageAvatar(name: string, maintainer: string) {
    return this.request<{ avatar: string | null }>("GET", "packages/avatar", {
      query: { name, maintainer },
    });
  }

  /** The downloads of each of the last 52 weeks of a package; `weeks` is null when npm gave none. */
  packageDownloads(name: string) {
    return this.request<{ weeks: { from: string; to: string; downloads: number }[] | null }>(
      "GET",
      "packages/downloads",
      { query: { name } },
    );
  }

  /** The page of a package: its manifest, readme and flags. */
  packageDetails(name: string, version?: string) {
    return this.request<PackageDetails>("GET", "packages/details", {
      query: { name, ...(version === undefined ? {} : { version }) },
    });
  }

  /**
   * The files a package change writes, worked out over the drafts given and committed by no one
   * (ADR 0089): the manifest, the lockfile and the decisions on install scripts, as texts.
   */
  previewPackages(
    projectId: string,
    input: ChangePackage & { drafts: { path: string; content: string }[] },
  ) {
    return this.call<{
      files: { path: string; content: string }[];
      installed: boolean;
      /** The files are those of the branch: the change left nothing to commit. */
      restored: boolean;
    }>("POST", projectId, "packages/preview", { body: input });
  }

  /** The lockfile and the script decisions again, over the drafts that are left of a change. */
  relockPackages(projectId: string, branch: string, drafts: { path: string; content: string }[]) {
    return this.call<{ files: { path: string; content: string }[]; installed: boolean }>(
      "POST",
      projectId,
      "packages/relock",
      { body: { branch, drafts } },
    );
  }

  /** Whether the lockfile among these drafts is the one their manifests ask. */
  verifyPackages(projectId: string, branch: string, drafts: { path: string; content: string }[]) {
    return this.call<{ consistent: boolean; output: string }>(
      "POST",
      projectId,
      "packages/verify",
      {
        body: { branch, drafts },
      },
    );
  }

  /** The jobs of a kind, the checks by default, of a branch if asked: the latest first. */
  jobs(projectId: string, branch: string | undefined, kind: Job["kind"] = "checks") {
    return this.call<{ jobs: Job[] }>("GET", projectId, "jobs", {
      query: { kind, ...(branch === undefined ? {} : { branch }) },
    });
  }

  /**
   * Deploys the Dev of a project: its branch and the key of each API, given again each time.
   * Answers at once with the port of each application, and the job of the deploy.
   */
  deployDev(
    projectId: string,
    input: {
      branch: string;
      apps: { id: string; adminKey: string }[];
      /** What a person gave Dev (ADR 0084): those the tool sets win over them. */
      variables: Record<string, string>;
      token?: string | undefined;
      /** Even though the migration of the branch could not be written. */
      anyway: boolean;
    },
  ) {
    return this.call<{ apps: { id: string; port: number }[]; job: Job }>("PUT", projectId, "dev", {
      body: input,
    });
  }

  describeDev(projectId: string) {
    return this.call<ExecutorDev>("GET", projectId, "dev");
  }

  /** Stops the Dev of a project, and removes its folders, its database and its Valkey user. */
  deleteDev(projectId: string) {
    return this.call<void>("DELETE", projectId, "dev");
  }

  job(projectId: string, jobId: string) {
    return this.call<Job>("GET", projectId, `jobs/${encodeURIComponent(jobId)}`);
  }

  /** A draft merged with the file at the head of its branch. */
  merge(projectId: string, input: { branch: string; path: string; base: string; content: string }) {
    return this.call<{
      head: string;
      sha: string | null;
      content: string;
      conflicts: number;
      deleted: boolean;
    }>("POST", projectId, "merges", { body: input });
  }

  /** Two texts typed over the same one, merged as git does (ADR 0034). */
  mergeTexts(
    projectId: string,
    input: {
      ours: string;
      ancestor: string;
      theirs: string;
      labels?: { ours: string; theirs: string } | undefined;
    },
  ) {
    return this.call<{ content: string; conflicts: number }>("POST", projectId, "merges/texts", {
      body: input,
    });
  }

  fetch(projectId: string, token: string | undefined) {
    return this.call<ExecutorWorkspace>("POST", projectId, "fetch", {
      body: token === undefined ? {} : { token },
    });
  }

  /** Resolves when the remote answers with the token; a remote failure otherwise. */
  async checkRemote(projectId: string, token: string | undefined) {
    await this.call<undefined>("POST", projectId, "remote/check", {
      body: token === undefined ? {} : { token },
    });
  }

  /** The commits the remote has that the project does not, by branch. */
  remoteAhead(projectId: string, token: string | undefined) {
    return this.call<{
      branches: { name: string; ahead: number; lost: number }[];
      kept: { branch: string; head: string; commits: number; keptAt: string }[];
    }>("POST", projectId, "remote/ahead", { body: token === undefined ? {} : { token } });
  }

  linkRemote(
    projectId: string,
    remote: { url: string; token?: string | undefined } & {
      commit?: Pick<ExecutorCommit, "message" | "author" | "changes">;
    },
  ) {
    return this.call<ExecutorWorkspace>("PUT", projectId, "remote", { body: remote });
  }

  unlinkRemote(projectId: string) {
    return this.call<ExecutorWorkspace>("DELETE", projectId, "remote");
  }
}
