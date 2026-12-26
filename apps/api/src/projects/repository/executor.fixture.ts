import { createHash, randomBytes, randomUUID } from "node:crypto";

import { indexProject, oldVersionUses, isIndexSource, readFile } from "@repo/element-index";
import {
  type BranchComparison,
  type ChangePackage,
  CONFLICT_MARKER,
  FAILED_DEPENDENCY,
  type Job,
  MAX_DRAFT_LENGTH,
  type MergeConflict,
  type MergeConflicts,
  type MigrationCheck,
  type MigrationFix,
  type MigrationHint,
  type MigrationTrial,
  type PackageDetails,
  type PackageHit,
  type PopularPackageHit,
  type RepositorySearch,
  type VersionHistory,
} from "@repo/schemas";

import { messageOf } from "#src/projects/background";
import {
  type ChecksDrafts,
  type ExecutorClient,
  type ExecutorCommit,
  type ExecutorDev,
  ExecutorError,
  type ExecutorMergeInput,
  type ExecutorResolution,
  type ExecutorToolAdditions,
  type ExecutorToolCode,
  type ExecutorToolCodeUpdate,
  type ExecutorWorkspace,
  type ToolCodeMarks,
} from "#src/projects/repository/executor-client";

/** A remote repository as the fake executor sees it: its branches, and the token it asks for. */
interface FakeRemote {
  defaultBranch: string;
  branches: Map<string, string>;
  /** Undefined: anyone reads and pushes it. */
  token?: string;
  /** The branches whose pushes it refuses, as a hook or a protected branch does. */
  refuses?: string[];
}

interface FakeWorkspace {
  defaultBranch: string;
  remote: string | null;
  branches: Map<string, string>;
  /** The files at each commit: a text, or the bytes of a binary file. */
  trees: Map<string, Map<string, FakeFile>>;
}

/** A file of the fake: a text, or bytes, which it reads as the executor reads a binary file. */
type FakeFile = string | Buffer;

type Public<T> = { [K in keyof T]: T[K] };

const sha = () => randomBytes(20).toString("hex");

/** The steps of each kind of job, as the real one runs them (apps/executor/src/jobs.ts). */
const STEPS = {
  checks: ["checkout", "install", "checks"],
  tests: ["checkout", "install", "tests"],
  dev: ["checkout", "install", "build", "database", "migrate", "start"],
  migrations: ["checkout", "install", "generate", "commit"],
  lockfile: ["checkout", "lock", "commit"],
  install: ["checkout", "install"],
} satisfies Record<Job["kind"], Job["steps"][number]["name"][]>;

/**
 * The executor of the tests, in memory: what the platform asks of it, and the refusals of the
 * real one (apps/executor, tested there with git), with their codes.
 */
export class FakeExecutor implements Public<ExecutorClient> {
  readonly workspaces = new Map<string, FakeWorkspace>();
  readonly remotes = new Map<string, FakeRemote>();
  /** Every request, with the token it carried. */
  readonly calls: { action: string; projectId: string; token?: string | undefined }[] = [];
  readonly commits: (ExecutorCommit & { projectId: string })[] = [];
  readonly configured = true;
  /** The executor does not answer. */
  down = false;
  /** The Dev of each project, as deployed: its branch, and each API with its key and port. */
  readonly devs = new Map<
    string,
    {
      branch: string;
      commit: string | null;
      apps: { id: string; adminKey: string; port: number }[];
      variables: Record<string, string>;
    }
  >();
  /** The executor has no Postgres or Valkey for Dev. */
  devUnavailable = false;
  /** The branches whose tables changed without their migration, by name, whatever the project. */
  readonly unwritten = new Map<string, NonNullable<BranchComparison["unwritten"]>>();
  /** What its answer to a deploy of Dev waits for: an executor that takes its time. */
  devAnswers: Promise<unknown> = Promise.resolve();

  reset() {
    this.workspaces.clear();
    this.remotes.clear();
    this.calls.length = 0;
    this.commits.length = 0;
    this.jobsOf.clear();
    this.devs.clear();
    this.deploysAnyway.length = 0;
    this.migrations.length = 0;
    this.checks.length = 0;
    this.down = false;
    this.devUnavailable = false;
    this.unwritten.clear();
    this.devAnswers = Promise.resolve();
    this.history.clear();
    this.merges.length = 0;
    this.migrationCheck = { state: "passed" };
    this.replayed.length = 0;
    this.prunes = 0;
  }

  private record(action: string, projectId: string, token?: string) {
    this.calls.push({ action, projectId, token });
    if (this.down) {
      throw new ExecutorError(503, "executor_unavailable", "The executor does not answer");
    }
  }

  private workspace(projectId: string) {
    const workspace = this.workspaces.get(projectId);
    if (!workspace) throw new ExecutorError(404, "not_found", "This project has no workspace");
    return workspace;
  }

  private remote(url: string, token: string | undefined) {
    const remote = this.remotes.get(url);
    if (!remote) {
      throw new ExecutorError(
        FAILED_DEPENDENCY,
        "remote_unreachable",
        "The remote repository could not be reached",
      );
    }
    if (remote.token !== undefined && remote.token !== token) {
      throw new ExecutorError(
        FAILED_DEPENDENCY,
        "remote_auth",
        "The remote repository refused the token",
      );
    }
    return remote;
  }

  private describe(workspace: FakeWorkspace): ExecutorWorkspace {
    return {
      defaultBranch: workspace.defaultBranch,
      remote: workspace.remote === null ? null : { url: workspace.remote },
      branches: [...workspace.branches]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([name, head]) => ({ name, head })),
    };
  }

  async createWorkspace(
    projectId: string,
    input: { defaultBranch: string; remote?: { url: string; token?: string | undefined } },
  ) {
    this.record("createWorkspace", projectId, input.remote?.token);
    if (this.workspaces.has(projectId)) {
      throw new ExecutorError(409, "workspace_exists", "This project already has a workspace");
    }
    const workspace: FakeWorkspace = {
      defaultBranch: input.defaultBranch,
      remote: null,
      branches: new Map(),
      trees: new Map(),
    };
    if (input.remote) {
      const remote = this.remote(input.remote.url, input.remote.token);
      workspace.remote = input.remote.url;
      workspace.branches = new Map(remote.branches);
      if (remote.branches.size > 0) workspace.defaultBranch = remote.defaultBranch;
    }
    this.workspaces.set(projectId, workspace);
    return this.describe(workspace);
  }

  async describeWorkspace(projectId: string) {
    this.record("describeWorkspace", projectId);
    return this.describe(this.workspace(projectId));
  }

  async deleteWorkspace(projectId: string) {
    this.record("deleteWorkspace", projectId);
    this.workspaces.delete(projectId);
    // Its Dev goes with it, as in the real one.
    this.devs.delete(projectId);
  }

  async createBranch(
    projectId: string,
    input: { name: string; from: string; token?: string | undefined },
  ) {
    this.record("createBranch", projectId, input.token);
    const workspace = this.workspace(projectId);
    const head = workspace.branches.get(input.from);
    if (head === undefined) throw new ExecutorError(404, "not_found", `No branch ${input.from}`);
    if (workspace.branches.has(input.name)) {
      throw new ExecutorError(409, "branch_exists", `The branch ${input.name} already exists`);
    }
    if (workspace.remote !== null) {
      this.remote(workspace.remote, input.token).branches.set(input.name, head);
    }
    workspace.branches.set(input.name, head);
    return { name: input.name, head, pushed: workspace.remote !== null };
  }

  /** The fake keeps no history: it makes the branch at the head, as a fetch would have kept. */
  async recoverRewritten(projectId: string, input: { head: string; token?: string | undefined }) {
    this.record("recoverRewritten", projectId, input.token);
    const workspace = this.workspace(projectId);
    const name = `recovered/kept-${input.head.slice(0, 7)}`;
    if (workspace.branches.has(name)) {
      throw new ExecutorError(409, "branch_exists", `The branch ${name} already exists`);
    }
    if (workspace.remote !== null) {
      this.remote(workspace.remote, input.token).branches.set(name, input.head);
    }
    workspace.branches.set(name, input.head);
    return { name, head: input.head, pushed: workspace.remote !== null };
  }

  /** The commits a branch has and no other does, the newest first. */
  private own(workspace: FakeWorkspace, name: string) {
    const others = new Set(
      [...workspace.branches]
        .filter(([other]) => other !== name)
        .flatMap(([, head]) => this.ancestors(head)),
    );
    return this.ancestors(workspace.branches.get(name)!).filter((commit) => !others.has(commit));
  }

  async ownCommits(projectId: string, branch: string) {
    this.record("ownCommits", projectId);
    const workspace = this.workspace(projectId);
    const head = workspace.branches.get(branch);
    if (head === undefined) throw new ExecutorError(404, "not_found", `No branch ${branch}`);
    const items = this.own(workspace, branch).map((commit) => this.described(commit));
    return { branch, head, total: items.length, items };
  }

  async deleteBranch(
    projectId: string,
    input: { name: string; expected: string; unmerged: boolean; token?: string | undefined },
  ) {
    this.record("deleteBranch", projectId, input.token);
    const workspace = this.workspace(projectId);
    const head = workspace.branches.get(input.name);
    if (head === undefined) throw new ExecutorError(404, "not_found", `No branch ${input.name}`);
    if (input.name === workspace.defaultBranch) {
      throw new ExecutorError(409, "default_branch", `${input.name} is the default branch`);
    }
    if (head !== input.expected) {
      throw new ExecutorError(409, "branch_moved", `The branch ${input.name} moved`);
    }
    if (!input.unmerged && this.own(workspace, input.name).length > 0) {
      throw new ExecutorError(409, "branch_not_merged", `${input.name} has commits of its own`);
    }
    if (workspace.remote !== null) {
      const remote = this.remote(workspace.remote, input.token);
      if (remote.refuses?.includes(input.name)) {
        throw new ExecutorError(
          FAILED_DEPENDENCY,
          "remote_refused",
          "The remote repository refused the push",
        );
      }
      if (remote.branches.get(input.name) !== head) {
        throw new ExecutorError(409, "remote_moved", `The remote's ${input.name} moved`);
      }
      remote.branches.delete(input.name);
    }
    workspace.branches.delete(input.name);
    return { name: input.name, head, pushed: workspace.remote !== null };
  }

  async tree(projectId: string, branch: string, path: string) {
    this.record("tree", projectId);
    const files = this.files(projectId, branch);
    const prefix = path === "" ? "" : `${path}/`;
    const names = new Map<string, "folder" | "file">();
    for (const file of files.keys()) {
      if (!file.startsWith(prefix)) continue;
      const [name, ...rest] = file.slice(prefix.length).split("/");
      names.set(name!, rest.length > 0 ? "folder" : "file");
    }
    if (names.size === 0) throw new ExecutorError(404, "not_found", `No folder ${path}`);
    return {
      branch,
      path,
      entries: [...names]
        .toSorted(
          ([a, x], [b, y]) => Number(y === "folder") - Number(x === "folder") || a.localeCompare(b),
        )
        .map(([name, type]) => ({
          name,
          path: `${prefix}${name}`,
          type,
          size: type === "file" ? Buffer.byteLength(files.get(`${prefix}${name}`)!) : null,
        })),
    };
  }

  async file(projectId: string, branch: string, path: string, commit?: string) {
    this.record("file", projectId);
    // At a commit given, as the executor reads it: the tree of that commit.
    const files =
      commit === undefined
        ? this.files(projectId, branch)
        : this.workspace(projectId).trees.get(commit);
    if (files === undefined) throw new ExecutorError(404, "not_found", `No commit ${commit}`);
    const content = files.get(path);
    if (content === undefined) throw new ExecutorError(404, "not_found", `No file ${path}`);
    // As the executor: a file past what it reads is refused, text or bytes.
    const size = Buffer.byteLength(content);
    if (size > MAX_DRAFT_LENGTH) {
      throw new ExecutorError(
        413,
        "too_large",
        `${path} is ${size} bytes, over ${MAX_DRAFT_LENGTH}`,
      );
    }
    const read = {
      branch,
      path,
      sha: FakeExecutor.blob(content),
      size: Buffer.byteLength(content),
      commit: commit ?? this.workspace(projectId).branches.get(branch)!,
    };
    return typeof content === "string"
      ? { ...read, encoding: "utf-8" as const, content }
      : { ...read, encoding: "binary" as const, content: null };
  }

  /** The bytes of a file: those of its text, or its bytes. */
  async raw(projectId: string, branch: string, path: string) {
    this.record("raw", projectId);
    const content = this.files(projectId, branch).get(path);
    if (content === undefined) throw new ExecutorError(404, "not_found", `No file ${path}`);
    return {
      branch,
      path,
      sha: FakeExecutor.blob(content),
      size: Buffer.byteLength(content),
      commit: this.workspace(projectId).branches.get(branch)!,
      content: Buffer.from(content).toString("base64"),
    };
  }

  /** A zip that says which branch it is of and the folder of its files: the API only relays it. */
  async archive(projectId: string, branch: string, prefix: string) {
    this.record("archive", projectId);
    const commit = this.workspace(projectId).branches.get(branch);
    if (commit === undefined) throw new ExecutorError(404, "not_found", `No branch ${branch}`);
    const content = Buffer.from(`zip of ${branch} under ${prefix}/`);
    return { branch, commit, size: content.length, content: content.toString("base64") };
  }

  /** The index as the executor gives it: read from the files of the branch, without outlines. */
  /**
   * When each version of a workflow started: answered from `versionHistories`, set by a test,
   * after the branch has the workflow.
   */
  readonly versionHistories = new Map<string, VersionHistory>();
  /** When the commits were made, by full sha, for `commitDates`. */
  readonly commitTimes = new Map<string, string>();

  /** When the commits a test names were made: those it set in `commitTimes`, by full sha. */
  async commitDates(projectId: string, shas: string[]) {
    this.record("commitDates", projectId);
    this.workspace(projectId);
    const dates: Record<string, string> = {};
    for (const [full, date] of this.commitTimes) {
      if (shas.some((sha) => full.startsWith(sha))) dates[full] = date;
    }
    return { dates };
  }

  async versionHistory(projectId: string, branch: string, slug: string) {
    this.record("versionHistory", projectId);
    const history = this.versionHistories.get(`${projectId} ${branch} ${slug}`);
    if (!history) throw new ExecutorError(404, "not_found", `No workflow ${slug} in ${branch}`);
    return history;
  }

  /**
   * Where the code of a version is: the branch, else the newest commit the fake made that has it
   * (its commits in the order they were made).
   */
  async versionSource(projectId: string, branch: string, slug: string, version: number) {
    this.record("versionSource", projectId);
    const declares = (path: string, text: FakeFile) =>
      typeof text === "string" &&
      path.endsWith(".workflow.ts") &&
      readFile(path, text).elements.some(
        (element) =>
          element.kind === "workflow" && element.slug === slug && element.version === version,
      );
    const workspace = this.workspace(projectId);
    const head = workspace.branches.get(branch);
    if (head === undefined) throw new ExecutorError(404, "not_found", `No branch ${branch}`);
    const here = [...this.files(projectId, branch)].find(([path, text]) => declares(path, text));
    if (here) return { branch, inHead: true, path: here[0], commit: head, content: null };
    for (const [commit, files] of [...workspace.trees].toReversed()) {
      const found = [...files].find(([path, text]) => declares(path, text));
      if (found) {
        return { branch, inHead: false, path: found[0], commit, content: found[1] as string };
      }
    }
    throw new ExecutorError(404, "not_found", `No commit has version ${version} of ${slug}`);
  }

  async fileList(projectId: string, branch: string) {
    this.record("fileList", projectId);
    const paths = [...this.files(projectId, branch).keys()]
      .filter((path) => !path.includes("node_modules/"))
      .toSorted();
    return { branch, paths, truncated: false };
  }

  async index(projectId: string, branch: string) {
    this.record("index", projectId);
    const files = this.files(projectId, branch);
    const read = [...files]
      .filter(([path, text]) => isIndexSource(path) && typeof text === "string")
      .map(([path, text]) => ({ path, text: text as string }));
    const { elements, problems, permissionUses } = indexProject(read);
    return {
      branch,
      head: this.workspace(projectId).branches.get(branch)!,
      elements: elements.map((element) => {
        if (element.kind !== "workflow") return element;
        const { outline: _outline, declared: _declared, ...summary } = element;
        return summary;
      }),
      problems,
      oldVersionColumns: [
        ...new Map(
          oldVersionUses(elements).map(({ at: _at, ...use }) => [JSON.stringify(use), use]),
        ).values(),
      ],
      permissionUses,
      truncated: false,
    };
  }

  private files(projectId: string, branch: string) {
    const workspace = this.workspace(projectId);
    const head = workspace.branches.get(branch);
    if (head === undefined) throw new ExecutorError(404, "not_found", `No branch ${branch}`);
    return workspace.trees.get(head) ?? new Map<string, FakeFile>();
  }

  async commit(projectId: string, input: ExecutorCommit & { token?: string | undefined }) {
    this.record("commit", projectId, input.token);
    const workspace = this.workspace(projectId);
    const current = workspace.branches.get(input.branch) ?? null;
    if (current !== input.parent) {
      throw new ExecutorError(409, "branch_moved", `The branch ${input.branch} moved`);
    }
    const files = new Map(current === null ? [] : workspace.trees.get(current));
    for (const change of input.changes) {
      if (change.content === null) files.delete(change.path);
      else if (change.encoding === "base64") {
        files.set(change.path, Buffer.from(change.content, "base64"));
      } else files.set(change.path, change.content);
    }
    const commit = sha();
    workspace.trees.set(commit, files);
    this.history.set(commit, {
      parents: current === null ? [] : [current],
      subject: input.message.split("\n")[0]!,
      author: input.author,
      date: new Date().toISOString(),
    });
    if (workspace.remote !== null) {
      this.remote(workspace.remote, input.token).branches.set(input.branch, commit);
    }
    workspace.branches.set(input.branch, commit);
    this.commits.push({ ...input, projectId });
    return {
      branch: input.branch,
      commit,
      parent: input.parent,
      pushed: workspace.remote !== null,
    };
  }

  /** The merges asked, with their message and author, as the executor got them. */
  readonly merges: (ExecutorMergeInput & { projectId: string })[] = [];

  /** The parents of the commits the fake made, and what they say: what a comparison reads. */
  readonly history = new Map<
    string,
    { parents: string[]; subject: string; author: { name: string; email: string }; date: string }
  >();

  /** The commits a head reaches, the nearest first: itself, its parents, theirs. */
  private ancestors(head: string) {
    const reached: string[] = [];
    const seen = new Set<string>();
    const queue = [head];
    while (queue.length > 0) {
      const commit = queue.shift()!;
      if (seen.has(commit)) continue;
      seen.add(commit);
      reached.push(commit);
      queue.push(...(this.history.get(commit)?.parents ?? []));
    }
    return reached;
  }

  /**
   * What merging `sourceHead` into `targetHead` would do, as the executor says it: from their
   * last commit in common, a file both changed differently is a conflict.
   */
  private mergeOf(workspace: FakeWorkspace, sourceHead: string, targetHead: string | null) {
    const none = { base: null, conflicts: [] as string[], tree: new Map<string, FakeFile>() };
    if (targetHead === null) return { ...none, state: "absent" as const };
    const inSource = new Set(this.ancestors(sourceHead));
    const base = this.ancestors(targetHead).find((commit) => inSource.has(commit)) ?? null;
    if (base === null) return { ...none, state: "unrelated" as const };
    if (base === sourceHead) return { ...none, base, state: "up_to_date" as const };
    if (base === targetHead) return { ...none, base, state: "fast_forward" as const };
    return this.mergeFrom(workspace, base, sourceHead, targetHead);
  }

  /** Three commits merged file by file: the source over the target, from `base`. */
  private mergeFrom(
    workspace: FakeWorkspace,
    base: string,
    sourceHead: string,
    targetHead: string,
  ) {
    const of = (commit: string) => workspace.trees.get(commit) ?? new Map<string, FakeFile>();
    const [from, ours, theirs] = [of(base), of(targetHead), of(sourceHead)];
    const tree = new Map(ours);
    const conflicts: string[] = [];
    for (const path of new Set([...from.keys(), ...theirs.keys()])) {
      if (theirs.get(path) === from.get(path)) continue;
      if (ours.get(path) !== from.get(path) && ours.get(path) !== theirs.get(path)) {
        conflicts.push(path);
      } else if (theirs.has(path)) tree.set(path, theirs.get(path)!);
      else tree.delete(path);
    }
    return {
      base,
      conflicts: conflicts.toSorted(),
      tree,
      state: conflicts.length > 0 ? ("conflicts" as const) : ("merge" as const),
    };
  }

  /** A commit as the lists of the executor show it. */
  private described(commit: string) {
    const known = this.history.get(commit);
    return {
      sha: commit,
      parents: known?.parents ?? [],
      author: known?.author ?? { name: "?", email: "?" },
      date: known?.date ?? new Date(0).toISOString(),
      subject: known?.subject ?? "",
    };
  }

  async compare(
    projectId: string,
    source: string,
    target: string,
    at?: { source: string; target: string | null },
  ): Promise<BranchComparison> {
    this.record("compare", projectId);
    const workspace = this.workspace(projectId);
    if (source === target) {
      throw new ExecutorError(400, "invalid", "A branch cannot be compared with itself");
    }
    const sourceHead = at?.source ?? workspace.branches.get(source);
    if (sourceHead === undefined) throw new ExecutorError(404, "not_found", `No branch ${source}`);
    const targetHead = at ? at.target : (workspace.branches.get(target) ?? null);
    const merge = this.mergeOf(workspace, sourceHead, targetHead);
    const inTarget = new Set(targetHead === null ? [] : this.ancestors(targetHead));
    const commits = this.ancestors(sourceHead)
      .filter((commit) => !inTarget.has(commit))
      .map((commit) => this.described(commit));
    const before =
      workspace.trees.get(merge.base ?? targetHead ?? "") ?? new Map<string, FakeFile>();
    const after = workspace.trees.get(sourceHead) ?? new Map<string, FakeFile>();
    const files = [...new Set([...before.keys(), ...after.keys()])].toSorted().flatMap((path) =>
      before.get(path) === after.get(path)
        ? []
        : [
            {
              path,
              status: !before.has(path)
                ? ("added" as const)
                : !after.has(path)
                  ? ("deleted" as const)
                  : ("modified" as const),
            },
          ],
    );
    const inTargetTree = workspace.trees.get(targetHead ?? "") ?? new Map<string, FakeFile>();
    const unwritten = at ? undefined : this.unwritten.get(source);
    const migrations = [...after.keys()]
      .filter((path) => /^packages\/db\/migrations\/[^/]+\/migration\.sql$/.test(path))
      .filter((path) => !inTargetTree.has(path))
      .toSorted()
      .map((path) => ({
        path,
        warnings: [] as BranchComparison["migrations"][number]["warnings"],
      }));
    // As the executor reports them: a migration of the base that the source changed.
    const inBase = workspace.trees.get(merge.base ?? "") ?? new Map<string, FakeFile>();
    const rewritten = [...inBase.keys()]
      .filter((path) => /^packages\/db\/migrations\/[^/]+\/migration\.sql$/.test(path))
      .filter((path) => after.has(path) && after.get(path) !== inBase.get(path))
      .toSorted()
      .map((path) => ({
        path,
        warnings: [{ kind: "migration_rewritten" as const, path, table: path.split("/").at(-2)! }],
      }));
    migrations.push(...rewritten);
    return {
      source: { name: source, head: sourceHead },
      target: { name: target, head: targetHead },
      base: merge.base,
      state: merge.state,
      conflicts: merge.conflicts,
      commits: { total: commits.length, items: commits },
      files: { total: files.length, items: files },
      migrations,
      // As the executor lists them: the files the source changed with both ends of a git mark.
      marked: [...after.keys()]
        .filter(
          (path) => typeof after.get(path) === "string" && before.get(path) !== after.get(path),
        )
        .filter((path) => /^<<<<<<< /m.test(after.get(path) as string))
        .filter((path) => /^>>>>>>> /m.test(after.get(path) as string))
        .toSorted(),
      ...(unwritten && { unwritten }),
    };
  }

  /** The files in conflict between two branches, as the fake merges them, and their heads. */
  private conflictsOf(projectId: string, source: string, target: string) {
    const workspace = this.workspace(projectId);
    const heads = [source, target].map((name) => {
      const head = workspace.branches.get(name);
      if (head === undefined) throw new ExecutorError(404, "not_found", `No branch ${name}`);
      return head;
    });
    const [sourceHead, targetHead] = heads as [string, string];
    const { base, conflicts } = this.mergeOf(workspace, sourceHead, targetHead);
    const files = this.filesIn(workspace, conflicts, { base, sourceHead, targetHead });
    return { workspace, sourceHead, targetHead, files };
  }

  /** The files of a conflict in each of the three commits. */
  private filesIn(
    workspace: FakeWorkspace,
    conflicts: string[],
    {
      base,
      sourceHead,
      targetHead,
    }: { base: string | null; sourceHead: string; targetHead: string },
  ) {
    const of = (commit: string | null) =>
      workspace.trees.get(commit ?? "") ?? new Map<string, FakeFile>();
    return conflicts.map((path) => ({
      path,
      base: of(base).get(path),
      source: of(sourceHead).get(path),
      target: of(targetHead).get(path),
    }));
  }

  /** What each side made of the files of a conflict, as the executor lists them. */
  private listed(files: ReturnType<FakeExecutor["filesIn"]>): MergeConflicts["files"] {
    const side = (file: FakeFile | undefined) =>
      file === undefined ? "absent" : typeof file === "string" ? "text" : "binary";
    return files.map((file) => ({
      path: file.path,
      base: side(file.base),
      source: side(file.source),
      target: side(file.target),
      settles: true,
      revision: createHash("sha1")
        .update(JSON.stringify([file.base, file.source, file.target]))
        .digest("hex"),
    }));
  }

  /** The texts of one of them, and both put together. */
  private textsOf(
    files: ReturnType<FakeExecutor["filesIn"]>,
    path: string,
    { source, target }: { source: string; target: string },
  ): MergeConflict {
    const file = files.find((one) => one.path === path);
    if (!file) throw new ExecutorError(404, "not_found", `No conflict in ${path}`);
    const text = (side: FakeFile | undefined) => (typeof side === "string" ? side : null);
    const [ours, theirs] = [text(file.source), text(file.target)];
    return {
      path,
      base: text(file.base),
      source: ours,
      target: theirs,
      merged:
        ours === null || theirs === null
          ? null
          : `<<<<<<< ${source}\n${ours}=======\n${theirs}>>>>>>> ${target}\n`,
    };
  }

  /** The tree of a merge with each file in conflict as chosen: refused while one is left. */
  private settled(
    tree: Map<string, FakeFile>,
    files: ReturnType<FakeExecutor["filesIn"]>,
    choices: ExecutorResolution["files"],
  ) {
    const chosen = new Map(choices.map((file) => [file.path, file]));
    const left = files.filter((file) => !chosen.has(file.path)).map((file) => file.path);
    if (left.length > 0) throw new ExecutorError(409, "merge_conflict", "Files are left", left);
    const result = new Map(tree);
    for (const file of files) {
      const choice = chosen.get(file.path)!;
      const content = "content" in choice ? choice.content : file[choice.keep];
      if (content === undefined) result.delete(file.path);
      else result.set(file.path, content);
    }
    return result;
  }

  /** A commit of a tree, which no branch has yet. */
  private written(
    workspace: FakeWorkspace,
    tree: Map<string, FakeFile>,
    parents: string[],
    { message, author }: { message: string; author: { name: string; email: string } },
  ) {
    const commit = sha();
    workspace.trees.set(commit, tree);
    this.history.set(commit, {
      parents,
      subject: message.split("\n")[0]!,
      author,
      date: new Date().toISOString(),
    });
    return commit;
  }

  /** The files a commit has otherwise than another. */
  private changedFiles(workspace: FakeWorkspace, from: string, tree: Map<string, FakeFile>) {
    const before = workspace.trees.get(from) ?? new Map<string, FakeFile>();
    return [...new Set([...before.keys(), ...tree.keys()])]
      .filter((path) => before.get(path) !== tree.get(path))
      .toSorted()
      .map((path) => ({
        path,
        status: !before.has(path)
          ? ("added" as const)
          : tree.has(path)
            ? ("modified" as const)
            : ("deleted" as const),
      }));
  }

  async toolCode(projectId: string, { branch, email, subjects }: ToolCodeMarks) {
    this.record("toolCode", projectId);
    const workspace = this.workspace(projectId);
    const head = workspace.branches.get(branch);
    if (head === undefined) throw new ExecutorError(404, "not_found", `No branch ${branch}`);
    const commit =
      this.ancestors(head).find((one) => {
        const known = this.history.get(one);
        return known?.author.email === email && subjects.includes(known.subject);
      }) ?? null;
    const since = commit === null ? null : (this.history.get(commit)?.date ?? null);
    return { head, commit, since, apps: commit === null ? [] : this.appsIn(workspace, commit) };
  }

  private appsIn(workspace: FakeWorkspace, commit: string) {
    const paths = [...(workspace.trees.get(commit) ?? new Map<string, FakeFile>()).keys()];
    return [
      ...new Set(paths.flatMap((path) => /^apps\/([^/]+)\//.exec(path)?.[1] ?? [])),
    ].toSorted();
  }

  /** What the tool added since its last commit of code, by that commit: the last text of each. */
  private readonly additions = new Map<string, Map<string, string>>();

  async recordToolAdditions(projectId: string, input: ExecutorToolAdditions) {
    this.record("recordToolAdditions", projectId);
    const { commit } = await this.toolCode(projectId, input);
    if (commit === null) return;
    const added = this.additions.get(commit) ?? new Map<string, string>();
    for (const file of input.files) {
      // As the executor keeps the first text of a file the tool brought.
      if (file.before !== undefined || !added.has(file.path)) added.set(file.path, file.content);
    }
    this.additions.set(commit, added);
  }

  async prepareToolCode(projectId: string, input: ExecutorToolCode) {
    this.record("prepareToolCode", projectId);
    const workspace = this.workspace(projectId);
    const head = workspace.branches.get(input.branch);
    if (head === undefined) throw new ExecutorError(404, "not_found", `No branch ${input.branch}`);
    const had = this.appsIn(workspace, input.commit);
    const last = new Map(workspace.trees.get(input.commit));
    const model = new Map(input.model?.files.map((file) => [file.path, file.content]));
    for (const file of input.files) {
      const [, app, rest] = /^apps\/([^/]+)\/(.+)$/.exec(file.path) ?? [];
      if (app === undefined || had.includes(app) || !input.model) continue;
      // What names the application, or what it was given with it: no finer than a whole file.
      const path = `apps/${input.model.app}/${rest}`;
      const then = last.get(path);
      if (then === undefined) continue;
      last.set(file.path, then === model.get(path) ? file.content : then);
    }
    for (const file of input.files) {
      const added = this.additions.get(input.commit)?.get(file.path);
      if (added !== undefined) last.set(file.path, added);
    }
    for (const path of last.keys()) {
      const app = /^apps\/([^/]+)\//.exec(path)?.[1];
      if (app !== undefined && !input.apps.includes(app)) last.delete(path);
    }
    const base = this.written(workspace, last, [input.commit], {
      message: input.baseMessage,
      author: input.author,
    });
    const files = new Map<string, FakeFile>(input.files.map((file) => [file.path, file.content]));
    const update = this.written(workspace, files, [base], input);
    const merge = this.mergeFrom(workspace, base, head, update);
    const changed = this.changedFiles(workspace, head, merge.tree).filter(
      (file) => !merge.conflicts.includes(file.path),
    );
    return {
      head,
      base,
      update,
      files: { total: changed.length, items: changed },
      conflicts: this.listed(
        this.filesIn(workspace, merge.conflicts, { base, sourceHead: head, targetHead: update }),
      ),
    };
  }

  async toolCodeConflict(
    projectId: string,
    query: Record<"head" | "base" | "update" | "path" | "source" | "target", string>,
  ) {
    this.record("toolCodeConflict", projectId);
    const workspace = this.workspace(projectId);
    const { head, base, update } = query;
    const { conflicts } = this.mergeFrom(workspace, base, head, update);
    const files = this.filesIn(workspace, conflicts, {
      base,
      sourceHead: head,
      targetHead: update,
    });
    return this.textsOf(files, query.path, query);
  }

  async updateToolCode(
    projectId: string,
    input: ExecutorToolCodeUpdate & { token?: string | undefined },
  ) {
    this.record("updateToolCode", projectId, input.token);
    const workspace = this.workspace(projectId);
    const { head, base, update } = input;
    if (workspace.branches.get(input.branch) !== head) {
      throw new ExecutorError(409, "branch_moved", `The branch ${input.branch} moved`);
    }
    if (workspace.branches.has(input.name)) {
      throw new ExecutorError(409, "branch_exists", `The branch ${input.name} already exists`);
    }
    const merge = this.mergeFrom(workspace, base, head, update);
    const files = this.filesIn(workspace, merge.conflicts, {
      base,
      sourceHead: head,
      targetHead: update,
    });
    const tree = this.settled(merge.tree, files, input.files);
    const paths = this.changedFiles(workspace, head, tree).map((file) => file.path);
    if (paths.length === 0) throw new ExecutorError(409, "up_to_date", "It has it already");
    const remote = workspace.remote === null ? null : this.remote(workspace.remote, input.token);
    if (remote?.refuses?.includes(input.name)) {
      throw new ExecutorError(
        FAILED_DEPENDENCY,
        "remote_refused",
        "The remote repository refused the push",
      );
    }
    const commit = this.written(workspace, tree, [head, update], input);
    workspace.branches.set(input.name, commit);
    remote?.branches.set(input.name, commit);
    return { name: input.name, commit, paths, pushed: remote !== null };
  }

  async conflicts(projectId: string, source: string, target: string): Promise<MergeConflicts> {
    this.record("conflicts", projectId);
    const { sourceHead, targetHead, files } = this.conflictsOf(projectId, source, target);
    return {
      source: { name: source, head: sourceHead },
      target: { name: target, head: targetHead },
      files: this.listed(files),
    };
  }

  async conflict(
    projectId: string,
    source: string,
    target: string,
    path: string,
  ): Promise<MergeConflict> {
    this.record("conflict", projectId);
    const { files } = this.conflictsOf(projectId, source, target);
    return this.textsOf(files, path, { source, target });
  }

  async resolveConflicts(
    projectId: string,
    input: ExecutorResolution & { token?: string | undefined },
  ) {
    this.record("resolveConflicts", projectId, input.token);
    const { workspace, sourceHead, targetHead, files } = this.conflictsOf(
      projectId,
      input.source,
      input.target,
    );
    if (input.expected.source !== sourceHead || input.expected.target !== targetHead) {
      throw new ExecutorError(409, "branch_moved", "A branch moved since it was read");
    }
    if (files.length === 0) throw new ExecutorError(409, "up_to_date", "Nothing conflicts");
    const merged = this.mergeOf(workspace, sourceHead, targetHead).tree;
    const tree = this.settled(merged, files, input.files);
    const remote = workspace.remote === null ? null : this.remote(workspace.remote, input.token);
    if (remote && remote.branches.get(input.source) !== sourceHead) {
      throw new ExecutorError(409, "remote_moved", `The remote's ${input.source} moved`);
    }
    const commit = this.written(workspace, tree, [sourceHead, targetHead], input);
    workspace.branches.set(input.source, commit);
    remote?.branches.set(input.source, commit);
    return { branch: input.source, commit, previous: sourceHead, pushed: remote !== null };
  }

  /** What its replay of migrations answers, and the branches it was asked for. */
  migrationCheck: MigrationCheck = { state: "passed" };
  readonly replayed: { source: string; target: string }[] = [];

  async checkMigrations(projectId: string, source: string, target: string) {
    this.record("checkMigrations", projectId);
    if (this.devUnavailable) {
      throw new ExecutorError(503, "dev_unavailable", "This needs DEV_DATABASE_URL");
    }
    if (!this.workspace(projectId).branches.has(source)) {
      throw new ExecutorError(404, "not_found", `No branch ${source}`);
    }
    this.replayed.push({ source, target });
    return this.migrationCheck;
  }

  async mergeBranches(
    projectId: string,
    input: ExecutorMergeInput & { token?: string | undefined },
  ) {
    this.record("mergeBranches", projectId, input.token);
    const workspace = this.workspace(projectId);
    if (input.source === input.target) {
      throw new ExecutorError(400, "invalid", "A branch cannot be merged into itself");
    }
    const sourceHead = workspace.branches.get(input.source);
    if (sourceHead === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${input.source}`);
    }
    const targetHead = workspace.branches.get(input.target) ?? null;
    if (input.expected.source !== sourceHead || input.expected.target !== targetHead) {
      throw new ExecutorError(409, "branch_moved", "A branch moved since it was read");
    }
    const merge = this.mergeOf(workspace, sourceHead, targetHead);
    if (merge.state === "unrelated") {
      throw new ExecutorError(409, "unrelated_histories", "The branches have no commit in common");
    }
    if (merge.state === "up_to_date") {
      throw new ExecutorError(409, "up_to_date", `The branch ${input.target} has it all`);
    }
    if (merge.state === "conflicts") {
      throw new ExecutorError(
        409,
        "merge_conflict",
        `Merging ${input.source} into ${input.target} conflicts`,
        merge.conflicts,
      );
    }
    let commit = sourceHead;
    const method =
      merge.state === "absent"
        ? ("created" as const)
        : merge.state === "fast_forward"
          ? ("fast_forward" as const)
          : ("merge_commit" as const);
    if (method === "merge_commit") {
      commit = sha();
      workspace.trees.set(commit, merge.tree);
      this.history.set(commit, {
        parents: [targetHead!, sourceHead],
        subject: input.message.split("\n")[0]!,
        author: input.author,
        date: new Date().toISOString(),
      });
    }
    if (workspace.remote !== null) {
      const remote = this.remote(workspace.remote, input.token);
      if (remote.refuses?.includes(input.target)) {
        throw new ExecutorError(
          FAILED_DEPENDENCY,
          "remote_refused",
          `The remote repository refused the push (pre-receive hook declined)`,
        );
      }
      if ((remote.branches.get(input.target) ?? null) !== targetHead) {
        throw new ExecutorError(409, "remote_moved", `The remote's ${input.target} moved`);
      }
      remote.branches.set(input.target, commit);
    }
    workspace.branches.set(input.target, commit);
    this.merges.push({ ...input, projectId });
    return {
      target: input.target,
      commit,
      previous: targetHead,
      method,
      pushed: workspace.remote !== null,
    };
  }

  /**
   * A merge commit the host of `url` makes (ADR 0029: GitHub's « Merge pull request »), as the
   * tool's own: on the remote's target alone, which a fetch then takes.
   */
  hostMergeCommit(projectId: string, url: string, source: string, target: string, subject: string) {
    const workspace = this.workspace(projectId);
    const remote = this.remotes.get(url)!;
    const sourceHead = remote.branches.get(source)!;
    const targetHead = remote.branches.get(target)!;
    const merge = this.mergeOf(workspace, sourceHead, targetHead);
    if (merge.state !== "merge" && merge.state !== "fast_forward") {
      throw new Error(`No merge commit of branches in state ${merge.state}`);
    }
    const commit = sha();
    workspace.trees.set(
      commit,
      merge.state === "merge" ? merge.tree : (workspace.trees.get(sourceHead) ?? new Map()),
    );
    this.history.set(commit, {
      parents: [targetHead, sourceHead],
      subject,
      author: { name: "GitHub", email: "noreply@github.com" },
      date: new Date().toISOString(),
    });
    remote.branches.set(target, commit);
    return commit;
  }

  /** Whether `commit` reaches `ancestor`: what a host reads to see a request merged. */
  reaches(commit: string, ancestor: string) {
    return this.ancestors(commit).includes(ancestor);
  }

  /** The jobs started, by project, the latest first: queued, as the real one returns them. */
  readonly jobsOf = new Map<string, Job[]>();

  /** A job of a kind on a branch, queued with its steps pending, as the real one starts it. */
  private queue(projectId: string, kind: Job["kind"], branch: string) {
    const job: Job = {
      id: randomUUID(),
      kind,
      branch,
      commit: null,
      status: "queued",
      createdAt: new Date().toISOString(),
      startedAt: null,
      endedAt: null,
      steps: STEPS[kind].map((name) => ({
        name,
        status: "pending",
        startedAt: null,
        endedAt: null,
        exitCode: null,
        output: "",
      })),
    };
    this.jobsOf.set(projectId, [job, ...(this.jobsOf.get(projectId) ?? [])]);
    return job;
  }

  /** The checks asked, in order, with the drafts given. */
  readonly checks: { projectId: string; branch: string; drafts?: ChecksDrafts }[] = [];

  async startChecks(projectId: string, branch: string, drafts?: ChecksDrafts) {
    this.record("startChecks", projectId);
    if (this.workspace(projectId).branches.get(branch) === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${branch}`);
    }
    this.checks.push({ projectId, branch, ...(drafts ? { drafts } : {}) });
    const job = this.queue(projectId, "checks", branch);
    if (drafts) job.drafts = { count: drafts.changes.length, savedAt: drafts.savedAt };
    return job;
  }

  async startTests(projectId: string, branch: string) {
    this.record("startTests", projectId);
    if (this.workspace(projectId).branches.get(branch) === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${branch}`);
    }
    return this.queue(projectId, "tests", branch);
  }

  async jobs(projectId: string, branch: string | undefined, kind: Job["kind"] = "checks") {
    this.record("jobs", projectId);
    const jobs = (this.jobsOf.get(projectId) ?? []).filter((job) => job.kind === kind);
    return { jobs: branch === undefined ? jobs : jobs.filter((job) => job.branch === branch) };
  }

  /** Whether each deploy of Dev was asked even without the migration of its branch. */
  readonly deploysAnyway: boolean[] = [];

  /** Ports from 4100, each application keeping its own, as the real one gives them. */
  async deployDev(
    projectId: string,
    input: {
      branch: string;
      apps: { id: string; adminKey: string }[];
      variables: Record<string, string>;
      token?: string | undefined;
      anyway: boolean;
    },
  ) {
    this.record("deployDev", projectId, input.token);
    this.deploysAnyway.push(input.anyway);
    if (this.devUnavailable) {
      throw new ExecutorError(
        503,
        "dev_unavailable",
        "Dev needs DEV_DATABASE_URL and DEV_VALKEY_URL",
      );
    }
    // A branch the repository lacks is made from its default branch, as the real one does.
    const workspace = this.workspace(projectId);
    if (!workspace.branches.has(input.branch)) {
      workspace.branches.set(input.branch, workspace.branches.get(workspace.defaultBranch)!);
    }
    const head = workspace.branches.get(input.branch);
    const taken = new Set(
      [...this.devs.entries()]
        .filter(([id]) => id !== projectId)
        .flatMap(([, dev]) => dev.apps.map((app) => app.port)),
    );
    const current = this.devs.get(projectId)?.apps ?? [];
    const apps = input.apps.map((app) => {
      let port = current.find((known) => known.id === app.id)?.port;
      if (port === undefined) {
        port = 4100;
        while (taken.has(port) || current.some((known) => known.port === port)) port += 1;
      }
      taken.add(port);
      return { ...app, port };
    });
    this.devs.set(projectId, {
      branch: input.branch,
      commit: head ?? null,
      apps,
      variables: input.variables,
    });
    const job = this.queue(projectId, "dev", input.branch);
    // Taken already, as the real one does: only its answer is late.
    await this.devAnswers;
    return { apps: apps.map(({ id, port }) => ({ id, port })), job };
  }

  /** The migrations asked, by project: queued, as the real one returns them. */
  readonly migrations: {
    projectId: string;
    branch: string;
    name?: string;
    token?: string;
    hints?: MigrationHint[];
    repair?: { message: string };
    remove?: { message: string; migrations: string[] };
    fix?: { message: string; fixes: MigrationFix[]; undoAll?: boolean };
  }[] = [];

  /** What blocks the Dev of each project, as the real one reads it: nothing by default. */
  readonly blocking = new Map<string, { failed: string | null; migrations: string[] }>();

  async blockingMigrations(projectId: string, branch: string) {
    this.record("blockingMigrations", projectId);
    if (this.workspace(projectId).branches.get(branch) === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${branch}`);
    }
    return this.blocking.get(projectId) ?? { failed: null, migrations: [] };
  }

  /** What `tryMigrations` answers for a project; nothing pending by default. */
  readonly trials = new Map<string, Omit<MigrationTrial, "heldBy">>();

  async tryMigrations(projectId: string, branch: string) {
    this.record("tryMigrations", projectId);
    if (this.workspace(projectId).branches.get(branch) === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${branch}`);
    }
    return this.trials.get(projectId) ?? { pending: [], trial: { state: "none" as const } };
  }

  async startMigrations(
    projectId: string,
    input: {
      branch: string;
      name?: string;
      message: string;
      author: { name: string; email: string };
      token?: string | undefined;
      hints?: MigrationHint[];
      repair?: { message: string };
      remove?: { message: string; migrations: string[] };
      fix?: { message: string; fixes: MigrationFix[]; undoAll?: boolean };
    },
  ) {
    this.record("startMigrations", projectId, input.token);
    if (this.workspace(projectId).branches.get(input.branch) === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${input.branch}`);
    }
    this.migrations.push({
      projectId,
      branch: input.branch,
      ...(input.name ? { name: input.name } : {}),
      ...(input.token ? { token: input.token } : {}),
      ...(input.hints ? { hints: input.hints } : {}),
      ...(input.repair ? { repair: input.repair } : {}),
      ...(input.remove ? { remove: input.remove } : {}),
      ...(input.fix ? { fix: input.fix } : {}),
    });
    const job = this.queue(projectId, "migrations", input.branch);
    // As the real one: the answers it runs drizzle-kit with, on the job.
    if (input.hints) job.hints = input.hints;
    return job;
  }

  async startLockfile(
    projectId: string,
    input: {
      branch: string;
      message: string;
      author: { name: string; email: string };
      token?: string | undefined;
    },
  ) {
    this.record("startLockfile", projectId, input.token);
    if (this.workspace(projectId).branches.get(input.branch) === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${input.branch}`);
    }
    return this.queue(projectId, "lockfile", input.branch);
  }

  /** What the registry answers the tests, set by one. */
  readonly packagesOfRegistry: { hits: PackageHit[]; details: Record<string, PackageDetails> } = {
    hits: [],
    details: {},
  };

  /** The popular packages npm answers the tests, and the frameworks it was asked for. */
  readonly popularOfRegistry: PopularPackageHit[] = [];
  readonly popularAsked: (readonly string[])[] = [];

  async popularPackages(frameworks: readonly string[]) {
    this.popularAsked.push(frameworks);
    return this.popularOfRegistry;
  }

  /** The logos the tests have, by package name; a package not here has none. */
  readonly logos = new Map<string, string>();

  /** The pictures of the collaborators the tests have, by `package/name`; one not here has none. */
  readonly avatars = new Map<string, string>();

  async packageAvatar(name: string, maintainer: string) {
    return { avatar: this.avatars.get(`${name}/${maintainer}`) ?? null };
  }

  async packageLogo(name: string) {
    return { logo: this.logos.get(name) ?? null };
  }

  /** The package changes asked, in order, with the drafts they were worked out over. */
  readonly packageChanges: (ChangePackage & {
    projectId: string;
    drafts: { path: string; content: string }[];
  })[] = [];

  /** What a package change writes in the tests: the files of its preview. */
  packageFiles: { path: string; content: string }[] = [
    { path: "package.json", content: '{"dependencies":{"necord":"7.1.2"}}\n' },
    { path: "pnpm-lock.yaml", content: "lockfileVersion: '9.0'\n" },
  ];

  /** Whether a package change brings the files back to the branch's (an added package removed). */
  packageFilesRestored = false;

  /** What `verifyPackages` answers the tests. */
  lockfileConsistent = true;

  readonly verified: { projectId: string; branch: string; paths: string[] }[] = [];

  async searchPackages(text: string) {
    return this.packagesOfRegistry.hits.filter((hit) => hit.name.includes(text));
  }

  /** What `packageDownloads` answers the tests, by package name. */
  readonly downloadsOfRegistry: Record<string, { from: string; to: string; downloads: number }[]> =
    {};

  async packageDownloads(name: string) {
    return { weeks: this.downloadsOfRegistry[name] ?? null };
  }

  async packageDetails(name: string) {
    const found = this.packagesOfRegistry.details[name];
    if (found === undefined)
      throw new ExecutorError(404, "not_found", "This package does not exist");
    return found;
  }

  async previewPackages(
    projectId: string,
    input: ChangePackage & { drafts: { path: string; content: string }[] },
  ) {
    this.record("previewPackages", projectId);
    if (this.workspace(projectId).branches.get(input.branch) === undefined) {
      throw new ExecutorError(404, "not_found", `No branch ${input.branch}`);
    }
    this.packageChanges.push({ ...input, projectId });
    return { files: this.packageFiles, installed: true, restored: this.packageFilesRestored };
  }

  /** What `relockPackages` answers the tests, and the drafts it was given. */
  relocked: { path: string; content: string }[] = [
    { path: "pnpm-lock.yaml", content: "lockfileVersion: '9.0'\n# relocked\n" },
  ];

  readonly relockedOver: { projectId: string; paths: string[] }[] = [];

  async relockPackages(
    projectId: string,
    _branch: string,
    drafts: { path: string; content: string }[],
  ) {
    this.record("relockPackages", projectId);
    this.relockedOver.push({ projectId, paths: drafts.map((draft) => draft.path) });
    return { files: this.relocked, installed: true };
  }

  async verifyPackages(
    projectId: string,
    branch: string,
    drafts: { path: string; content: string }[],
  ) {
    this.record("verifyPackages", projectId);
    this.verified.push({ projectId, branch, paths: drafts.map((draft) => draft.path) });
    return {
      consistent: this.lockfileConsistent,
      output: this.lockfileConsistent ? "" : "outdated",
    };
  }

  async describeDev(projectId: string): Promise<ExecutorDev> {
    this.record("describeDev", projectId);
    const dev = this.devs.get(projectId);
    if (!dev) throw new ExecutorError(404, "not_found", "This project has no Dev");
    return {
      branch: dev.branch,
      commit: dev.commit,
      deployedAt: dev.commit === null ? null : "2026-11-15T12:00:00.000Z",
      apps: dev.apps.map(({ id, port }) => ({
        id,
        port,
        status: "running",
        restarts: 0,
        startedAt: "2026-11-15T12:00:00.000Z",
        output: `${id} écoute sur le port ${port}\n`,
      })),
    };
  }

  /** The tools the executor was asked to remove, once for each ask. */
  prunes = 0;

  async pruneToolchains() {
    if (this.down) {
      throw new ExecutorError(503, "executor_unavailable", "The executor does not answer");
    }
    this.prunes += 1;
    return { removed: [] as string[] };
  }

  async deleteDev(projectId: string) {
    this.record("deleteDev", projectId);
    this.devs.delete(projectId);
  }

  async job(projectId: string, jobId: string) {
    this.record("job", projectId);
    const job = this.jobsOf.get(projectId)?.find((known) => known.id === jobId);
    if (!job) throw new ExecutorError(404, "not_found", "No such job");
    return job;
  }

  /** The text of a file at a commit, its bytes if it is binary, or undefined where there is none. */
  textAt(projectId: string, commit: string, path: string) {
    return this.workspace(projectId).trees.get(commit)?.get(path);
  }

  /** A blob id for a text or bytes: equal files, equal ids, as git's. */
  static blob(file: FakeFile) {
    return createHash("sha1")
      .update(`blob ${Buffer.byteLength(file)}\0`)
      .update(file)
      .digest("hex");
  }

  async status(projectId: string, input: { branch: string; paths: string[] }) {
    this.record("status", projectId);
    const workspace = this.workspace(projectId);
    const head = workspace.branches.get(input.branch);
    if (head === undefined) throw new ExecutorError(404, "not_found", `No branch ${input.branch}`);
    return {
      head,
      files: input.paths.map((path) => {
        const text = this.textAt(projectId, head, path);
        return { path, sha: text === undefined ? null : FakeExecutor.blob(text) };
      }),
    };
  }

  /**
   * A search as the executor makes it, without its limits nor its process apart: the files of the
   * branch, each draft in place of its file, by path.
   */
  async search(
    projectId: string,
    input: RepositorySearch & { drafts: { path: string; content: string | null }[] },
  ) {
    this.record("search", projectId);
    const files = new Map(
      [...this.files(projectId, input.branch)]
        // A binary file is never searched, as the executor's NUL rule leaves it out.
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .map(([path, text]) => [path, { text, draft: false }]),
    );
    for (const draft of input.drafts) {
      if (draft.content === null) files.delete(draft.path);
      else files.set(draft.path, { text: draft.content, draft: true });
    }
    const word = String.raw`[\p{L}\p{N}_$]`;
    const source = input.regex
      ? input.query
      : input.query.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    let pattern: RegExp;
    try {
      pattern = new RegExp(
        input.wholeWord ? `(?<!${word})(?:${source})(?!${word})` : source,
        input.caseSensitive ? "gu" : "giu",
      );
    } catch (error) {
      throw new ExecutorError(400, "invalid", `The pattern does not read: ${messageOf(error)}`);
    }
    const found = [...files]
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .flatMap(([path, { text, draft }]) => {
        const lines = text.split("\n").flatMap((line, index) => {
          const ranges = [...line.matchAll(pattern)]
            .filter((match) => match[0] !== "")
            .map((match) => ({ from: match.index, to: match.index + match[0].length }));
          return ranges.length > 0 ? [{ line: index + 1, text: line, offset: 0, ranges }] : [];
        });
        return lines.length > 0 ? [{ path, draft, lines }] : [];
      });
    return {
      branch: input.branch,
      head: this.workspace(projectId).branches.get(input.branch)!,
      files: found,
      total: found.reduce((sum, file) => sum + file.lines.length, 0),
      truncated: false,
      partial: false,
      timedOut: false,
    };
  }

  /** A merge of whole files: one side's change, or the two in conflict markers. */
  async merge(
    projectId: string,
    input: { branch: string; path: string; base: string; content: string },
  ) {
    this.record("merge", projectId);
    const head = this.workspace(projectId).branches.get(input.branch)!;
    const found = this.textAt(projectId, head, input.path);
    const theirs = typeof found === "string" ? found : found?.toString("latin1");
    if (theirs === undefined) {
      return { head, sha: null, content: input.content, conflicts: 0, deleted: true };
    }
    const base = this.textAt(projectId, input.base, input.path) ?? "";
    const sha = FakeExecutor.blob(theirs);
    if (theirs === base || theirs === input.content) {
      return { head, sha, content: input.content, conflicts: 0, deleted: false };
    }
    if (input.content === base) return { head, sha, content: theirs, conflicts: 0, deleted: false };
    return {
      head,
      sha,
      content: `${CONFLICT_MARKER}\n${input.content}=======\n${theirs}>>>>>>> The repository\n`,
      conflicts: 1,
      deleted: false,
    };
  }

  /** A merge of whole texts: one side's change, or the two in conflict markers. */
  async mergeTexts(
    projectId: string,
    input: {
      ours: string;
      ancestor: string;
      theirs: string;
      labels?: { ours: string; theirs: string } | undefined;
    },
  ) {
    this.record("mergeTexts", projectId);
    if (input.theirs === input.ancestor || input.theirs === input.ours) {
      return { content: input.ours, conflicts: 0 };
    }
    if (input.ours === input.ancestor) return { content: input.theirs, conflicts: 0 };
    return {
      content: `<<<<<<< ${input.labels?.ours ?? "Your draft"}\n${input.ours}=======\n${input.theirs}>>>>>>> ${input.labels?.theirs ?? "Saved by someone else"}\n`,
      conflicts: 1,
    };
  }

  async fetch(projectId: string, token: string | undefined) {
    this.record("fetch", projectId, token);
    const workspace = this.workspace(projectId);
    if (workspace.remote === null) {
      throw new ExecutorError(409, "no_remote", "This project has no remote repository");
    }
    workspace.branches = new Map(this.remote(workspace.remote, token).branches);
    return this.describe(workspace);
  }

  async checkRemote(projectId: string, token: string | undefined) {
    this.record("checkRemote", projectId, token);
    const workspace = this.workspace(projectId);
    if (workspace.remote === null) {
      throw new ExecutorError(409, "no_remote", "This project has no remote repository");
    }
    this.remote(workspace.remote, token);
  }

  /** One commit ahead for each branch both sides have, whose heads differ: the fake has no history. */
  async remoteAhead(projectId: string, token: string | undefined) {
    this.record("remoteAhead", projectId, token);
    const workspace = this.workspace(projectId);
    if (workspace.remote === null) {
      throw new ExecutorError(409, "no_remote", "This project has no remote repository");
    }
    const remote = this.remote(workspace.remote, token);
    return {
      branches: [...remote.branches]
        .filter(
          ([name, head]) => workspace.branches.has(name) && workspace.branches.get(name) !== head,
        )
        .map(([name]) => ({ name, ahead: 1, lost: 0 })),
      kept: [],
    };
  }

  async unlinkRemote(projectId: string) {
    this.record("unlinkRemote", projectId, undefined);
    const workspace = this.workspace(projectId);
    workspace.remote = null;
    return this.describe(workspace);
  }

  readonly linked: { commit?: { changes: { path: string }[] } }[] = [];

  async linkRemote(
    projectId: string,
    input: {
      url: string;
      token?: string | undefined;
      commit?: { changes: { path: string }[] };
    },
  ) {
    this.linked.push(input);
    this.record("linkRemote", projectId, input.token);
    const workspace = this.workspace(projectId);
    if (workspace.remote !== null) {
      throw new ExecutorError(409, "has_remote", "This project already has a remote repository");
    }
    const remote = this.remote(input.url, input.token);
    if (remote.branches.size > 0) {
      throw new ExecutorError(409, "remote_not_empty", "The remote repository is not empty");
    }
    for (const [name, head] of workspace.branches) remote.branches.set(name, head);
    remote.defaultBranch = workspace.defaultBranch;
    workspace.remote = input.url;
    return this.describe(workspace);
  }
}
