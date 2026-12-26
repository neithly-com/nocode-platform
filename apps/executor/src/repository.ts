import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { isIndexSource } from "@repo/element-index";

import { CommandError, type CommandResult, type Conversation, GIT_DEV_NULL } from "#src/command";
import { branchName, InvalidRequest, objectId, repoPath } from "#src/names";

/** What the API asked for does not exist: a 404, `no_workspace` when the project has none. */
export class NotFound extends Error {
  constructor(
    message: string,
    readonly code?: "no_workspace" | "no_dev" | "no_package" | "no_version",
  ) {
    super(message);
  }
}

/** Why an action clashes with the state of the repository, for the API to tell the user. */
export type ConflictCode =
  | "workspace_exists"
  | "branch_exists"
  | "branch_moved"
  | "remote_moved"
  | "has_remote"
  | "no_remote"
  | "remote_not_empty"
  | "merge_conflict"
  | "unrelated_histories"
  | "up_to_date"
  | "default_branch"
  | "branch_not_merged"
  | "migrations_unreadable"
  | "migrations_changed"
  | "fix_refused";

/**
 * What the API asked for clashes with the state of the repository: a 409, with its code, and the
 * files in conflict of a merge that cannot be made.
 */
export class Conflict extends Error {
  constructor(
    message: string,
    readonly code: ConflictCode,
    readonly paths?: string[],
  ) {
    super(message);
  }
}
/** The file is too large to send to the editor: a 413. */
export class TooLarge extends Error {}
/**
 * The remote repository refused or failed: a 502, with the reason. `refused` is the server
 * turning down a push it received (a protected branch, a hook), its words in the message;
 * `workflows`, a token that may not write the workflow files of GitHub Actions.
 */
export class RemoteFailure extends Error {
  constructor(
    readonly reason: "auth" | "unreachable" | "refused" | "workflows" | "other",
    message: string,
    /** The server's own words, when it refused: the console shows them as they are. */
    readonly said?: string,
  ) {
    super(message);
  }
}

/**
 * What merging a branch into another would do: nothing (`up_to_date`), move the target
 * (`fast_forward`), make a merge commit (`merge`), or nothing it can (`conflicts`, `unrelated`);
 * `absent`: the target is not there, and the merge makes it.
 */
export type MergeState =
  | "up_to_date"
  | "fast_forward"
  | "merge"
  | "conflicts"
  | "absent"
  | "unrelated";

/** A commit a merge brings. */
export type ComparedCommit = {
  sha: string;
  parents: string[];
  author: { name: string; email: string };
  date: string;
  subject: string;
};

/** A file a merge changes, from the commit both branches share. */
export type ComparedFile = {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  /** Where a renamed file was. */
  from?: string;
};

/** How much a comparison reads: the commits and files it lists, the migrations it reads. */
export type CompareLimits = {
  commits: number;
  files: number;
  migrations: { folder: string; files: number; bytes: number };
};

/** A migration file the source has and the target lacks; null where it is not read. */
export type ComparedMigration = { path: string; sql: string | null };

/** How a merge moved its target. */
export type MergeMethod = "fast_forward" | "merge_commit" | "created";

export type MergeInput = {
  source: string;
  target: string;
  /** The heads the merge was asked on, as the page showed them: null for an absent target. */
  expected: { source: string; target: string | null };
  message: string;
  author: { name: string; email: string };
};

/** What a branch made of a file in conflict: `binary` is not text, or too large to show. */
export type ConflictSide = "text" | "binary" | "absent";

/** A file two branches both changed, which git does not merge (K27). */
export type ConflictFile = {
  path: string;
  /** In the commit both branches come from. */
  base: ConflictSide;
  source: ConflictSide;
  target: ConflictSide;
  /** False for what is not the matter of one file (a folder in place of a file, a double rename). */
  settles: boolean;
  /** The same while its three texts are. */
  revision: string;
};

/** The conflicts of a merge settled: each file as a branch has it, or as the text given. */
export type ResolutionInput = Omit<MergeInput, "expected"> & {
  expected: { source: string; target: string };
  files: {
    path: string;
    keep?: "source" | "target" | undefined;
    content?: string | undefined;
  }[];
};

/** A file the tool writes, whole. */
export type ToolFile = { path: string; content: string };

/**
 * A file the tool brought to a project after it last wrote its code, as it wrote it: with a piece
 * or an application. `before`: what the tool would have written of it without, when it had one.
 */
export type ToolAddition = ToolFile & { before?: string | undefined };

/** How the commits of the tool's code are known in a history: their author and their subject. */
export type ToolMarks = { email: string; subjects: string[] };

/**
 * What the tool writes today for a project (ADR 0030, K2), over the last commit of its code the
 * branch has. `model`: the application `app` of that commit as the tool writes it today, from
 * which what it wrote for an application added since is worked out.
 */
export type ToolCodeInput = {
  branch: string;
  commit: string;
  /** The applications the branch has: one deleted since is not brought back. */
  apps: string[];
  files: ToolFile[];
  model?: { app: string; files: ToolFile[] } | undefined;
  message: string;
  baseMessage: string;
  author: { name: string; email: string };
};

/** The tool's code merged into a branch: what it wrote last, and what it writes now, as commits. */
export type ToolCodeMerge = { head: string; base: string; update: string };

/** The merge of the tool's code, its conflicts settled, as the first commit of a branch `name`. */
export type ToolCodeUpdate = ToolCodeMerge & {
  branch: string;
  name: string;
  files: ResolutionInput["files"];
  message: string;
  author: { name: string; email: string };
};

export type GitOptions = {
  input?: string | Buffer;
  env?: Record<string, string>;
  maxOutput?: number;
  accept?: (exitCode: number) => boolean;
  converse?: (command: Conversation) => Promise<void>;
};

/** Runs git on the repository: the arguments go after `git --git-dir=<repo>`. */
export type Git = (args: string[], options?: GitOptions) => Promise<CommandResult>;

/**
 * A file a commit writes, or deletes (null): its text, or with `encoding` `base64` its bytes, those
 * of a binary file the editor replaced.
 */
export type Change = { path: string; content: string | null; encoding?: "utf-8" | "base64" };

export type CommitInput = {
  branch: string;
  /** The head the change was made on; null for the first commit of a branch. */
  parent: string | null;
  message: string;
  author: { name: string; email: string };
  changes: Change[];
};

export type TreeEntry = {
  name: string;
  path: string;
  type: "folder" | "file" | "symlink" | "submodule";
  size: number | null;
};

/**
 * What has to take a commit before a branch moves to it: the remote, by a push. It fails when the
 * remote does not, and the branch stays where it is: nobody has read there a commit that is gone.
 */
export type Publish = (branch: string, commit: string) => Promise<void>;

const ZERO = "0".repeat(40);

/**
 * The address the tool committed under before the rename to Neithly Studio. A project's history
 * keeps it: without it, the tool takes a project it made for one it did not, and no longer
 * updates its code.
 */
const OLD_TOOL_EMAIL = "nocode@localhost";

/** Where the additions to the code the tool wrote in `commit` are kept. */
const additionsRef = (commit: string) => `refs/neithly-studio/additions/${commit}`;
/** Where they were before the rename: read when the commit has none under the new name. */
const OLD_additionsRef = (commit: string) => `refs/nocode/additions/${commit}`;

/** The paths of changes, each checked: none twice. */
export function changedPaths(changes: Change[]) {
  const paths = changes.map((change) => repoPath(change.path));
  if (new Set(paths).size !== paths.length) throw new InvalidRequest("A path appears twice");
  return paths;
}

/** The credentials of a remote operation: the token, which only the git command sees. */
export type RemoteAuth = { askpass: string; token: string | undefined };

function authEnv(auth: RemoteAuth): Record<string, string> {
  return auth.token ? { GIT_ASKPASS: auth.askpass, NEITHLY_STUDIO_GIT_TOKEN: auth.token } : {};
}

/**
 * GitHub, to a token without the right on workflows: `refusing to allow a Personal Access Token to
 * create or update workflow …`.
 */
export function refusesWorkflows(reason: string) {
  return /to create or update workflow/.test(reason);
}

function remoteFailure(error: unknown): never {
  if (error instanceof CommandError) {
    const text = error.stderr.toLowerCase();
    if (
      /authentication failed|could not read username|terminal prompts disabled|403|401/.test(text)
    ) {
      throw new RemoteFailure("auth", "The remote repository refused the token");
    }
    if (
      /could not resolve host|unable to access|connection|timed out|does not appear to be a git repository|not found/.test(
        text,
      )
    ) {
      throw new RemoteFailure("unreachable", "The remote repository could not be reached");
    }
    if (error.reason === "timeout") {
      throw new RemoteFailure("unreachable", "The remote repository took too long to answer");
    }
    throw new RemoteFailure("other", error.message);
  }
  throw error;
}

/**
 * The git repository of a project: bare, so that every branch is read and committed without a
 * checkout, and two actions on two branches never step on each other's files.
 */
export class Repository {
  constructor(
    readonly dir: string,
    private readonly git: Git,
    /** Git for what only reads the repository and writes a folder of the project. */
    private readonly checkoutGit: Git = git,
  ) {}

  async defaultBranch() {
    return (await this.git(["symbolic-ref", "--short", "HEAD"])).stdout.toString().trim();
  }

  async setDefaultBranch(name: string) {
    await this.git(["symbolic-ref", "HEAD", `refs/heads/${branchName(name)}`]);
  }

  async branches() {
    const { stdout } = await this.git([
      "for-each-ref",
      "--format=%(refname:short)%00%(objectname)",
      "refs/heads",
    ]);
    return stdout
      .toString()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name, head] = line.split("\0");
        return { name: name!, head: head! };
      });
  }

  /** The commit a branch points to, or null when the branch does not exist. */
  async head(branch: string) {
    try {
      const { stdout } = await this.git([
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${branchName(branch)}^{commit}`,
      ]);
      return stdout.toString().trim();
    } catch (error) {
      if (error instanceof CommandError && error.reason === "exit") return null;
      throw error;
    }
  }

  async requireHead(branch: string) {
    const head = await this.head(branch);
    if (!head) throw new NotFound(`No branch ${branch}`);
    return head;
  }

  /** A commit the repository still has: a history rewritten at the remote may have lost it. */
  private async requireCommit(id: string) {
    const commit = objectId(id);
    const type = await this.git(["cat-file", "-t", commit], { accept: () => true });
    if (type.stdout.toString().trim() !== "commit") throw new NotFound(`No commit ${commit}`);
    return commit;
  }

  /**
   * Moves a branch to a commit, from the one it was read at (null: it was not there). One that
   * moved meanwhile, or a name git has no place for (`a/b` beside `a`), is a CommandError. To be
   * published first, the move is tried and dropped before: what git refuses never leaves.
   */
  private async move(branch: string, commit: string, from: string | null, publish?: Publish) {
    const ref = `refs/heads/${branchName(branch)}`;
    const old = from ?? ZERO;
    if (publish) {
      await this.git(["update-ref", "--stdin"], {
        input: `start\nupdate ${ref} ${commit} ${old}\nprepare\nabort\n`,
      });
      await publish(branch, commit);
    }
    await this.git(["update-ref", ref, commit, old]);
  }

  /**
   * Brings a branch that never left the first commit up to `to`, a later commit of the default
   * branch: `dev` and `staging` are made with the repository, before the jobs that write its
   * lockfile and its first migration have committed on `main`, and Dev must find both. A branch
   * with a commit of its own stays where it is. Whether it moved.
   */
  async catchUpUntouched(name: string, to: string, publish?: Publish) {
    const head = await this.requireHead(name);
    if (head === to) return false;
    const line = (await this.git(["rev-list", "--parents", "-n", "1", head])).stdout
      .toString()
      .trim();
    // `<commit> <parent>…`: a root commit has no parent.
    if (line.includes(" ") || !(await this.isAncestor(head, to))) return false;
    try {
      await this.move(name, to, head, publish);
    } catch (error) {
      // Moved meanwhile by someone else: it is not untouched any more.
      if (error instanceof CommandError) return false;
      throw error;
    }
    return true;
  }

  async createBranch(name: string, from: string, publish?: Publish) {
    const head = await this.requireHead(from);
    try {
      await this.move(name, head, null, publish);
    } catch (error) {
      if (error instanceof CommandError)
        throw new Conflict(`The branch ${name} already exists`, "branch_exists");
      throw error;
    }
    return { name, head };
  }

  /**
   * The commits a branch has and no other does, the newest first: what its deletion would lose. The
   * first `limit`, and how many.
   */
  async ownCommits(name: string, limit: number) {
    const branch = branchName(name);
    const head = await this.requireHead(branch);
    return { branch, head, ...(await this.commitsOf([head, ...notIn(branch)], limit)) };
  }

  /**
   * Deletes a branch, at the head the page showed: one that moved since is a conflict. The default
   * branch stays, which the repository starts from; so does one with commits no other branch has,
   * unless `unmerged` says they may go. `unpublish` runs before: a remote that keeps the branch
   * would bring it back at the next fetch.
   */
  async deleteBranch(
    input: { name: string; expected: string; unmerged: boolean },
    unpublish?: Publish,
  ) {
    const name = branchName(input.name);
    const expected = objectId(input.expected);
    const head = await this.requireHead(name);
    if (name === (await this.defaultBranch())) {
      throw new Conflict(`${name} is the default branch`, "default_branch");
    }
    if (head !== expected) {
      throw new Conflict(`The branch ${name} moved: it is at ${head}`, "branch_moved");
    }
    if (!input.unmerged) {
      const { total } = await this.commitsOf([head, ...notIn(name)], 1);
      if (total > 0) {
        throw new Conflict(
          `The branch ${name} has ${total} commits no other branch has`,
          "branch_not_merged",
        );
      }
    }
    await unpublish?.(name, head);
    try {
      await this.git(["update-ref", "-d", `refs/heads/${name}`, head]);
    } catch (error) {
      if (error instanceof CommandError) {
        throw new Conflict(`The branch ${name} moved`, "branch_moved");
      }
      throw error;
    }
    return { name, head };
  }

  /** The type of what a path names in a commit: tree, blob, commit (a submodule), or null. */
  private async typeOf(commit: string, path: string) {
    try {
      const spec = path === "" ? `${commit}^{tree}` : `${commit}:${path}`;
      return (await this.git(["cat-file", "-t", spec])).stdout.toString().trim();
    } catch (error) {
      if (error instanceof CommandError && error.reason === "exit") return null;
      throw error;
    }
  }

  /** The entries of a folder on a branch: folders first, then files, by name. */
  async tree(branch: string, path: string) {
    const folder = repoPath(path, { allowRoot: true });
    const head = await this.requireHead(branch);
    const type = await this.typeOf(head, folder);
    if (type === null) throw new NotFound(`No folder ${folder} on ${branch}`);
    if (type !== "tree") throw new InvalidRequest(`${folder} is not a folder`);
    const spec = folder === "" ? head : `${head}:${folder}`;
    const { stdout } = await this.git(["ls-tree", "-z", "--long", spec]);
    const entries: TreeEntry[] = recordsOf(stdout).map((record) => {
      const {
        fields: [mode, kind, , size],
        path: name,
      } = entryOf(record);
      const entryType: TreeEntry["type"] =
        kind === "tree"
          ? "folder"
          : kind === "commit"
            ? "submodule"
            : mode === "120000"
              ? "symlink"
              : "file";
      return {
        name,
        path: folder === "" ? name : `${folder}/${name}`,
        type: entryType,
        size: entryType === "file" ? Number(size) : null,
      };
    });
    return entries.toSorted(
      (a, b) =>
        Number(b.type === "folder") - Number(a.type === "folder") || a.name.localeCompare(b.name),
    );
  }

  /**
   * The paths of every file of a branch, links included, never under `node_modules`: what the
   * palette of the console finds a file by (ADR 0020). At most `limit`, by path.
   */
  async files(branch: string, limit: number) {
    const head = await this.requireHead(branch);
    const { stdout } = await this.git(["ls-tree", "-r", "-z", head], {
      maxOutput: 64 * 1024 * 1024,
    });
    const paths = recordsOf(stdout).flatMap((record) => {
      const {
        fields: [, kind],
        path,
      } = entryOf(record);
      return kind === "blob" && !path.includes("node_modules/") ? [path] : [];
    });
    return { head, paths: paths.slice(0, limit), truncated: paths.length > limit };
  }

  /**
   * The element files of a commit, known by their suffix (`.workflow.ts`…), and its NestJS modules,
   * as text: what the element index reads.
   */
  elementSources(commit: string, limits: { files: number; bytes: number }) {
    return this.textFiles(commit, isIndexSource, limits);
  }

  /**
   * The files of a commit that `keep` keeps, as text, never under `node_modules`. Read in one
   * `git cat-file --batch`; a file over `limits.bytes`, one that is not UTF-8, and those past
   * `limits.files`, or past `limits.total` bytes in all, are left out.
   */
  async textFiles(
    commit: string,
    keep: (path: string) => boolean,
    limits: { files: number; bytes: number; total?: number },
  ) {
    const { stdout } = await this.git(["ls-tree", "-r", "-z", "--long", objectId(commit)], {
      maxOutput: 64 * 1024 * 1024,
    });
    const listed = recordsOf(stdout).flatMap((record) => {
      const {
        fields: [mode, kind, sha, size],
        path,
      } = entryOf(record);
      if (kind !== "blob" || mode === "120000" || path.includes("node_modules/") || !keep(path))
        return [];
      return [{ path, sha: objectId(sha!), size: Number(size) }];
    });
    const kept: typeof listed = [];
    let bytes = 0;
    for (const file of listed) {
      if (file.size > limits.bytes) continue;
      if (kept.length === limits.files || bytes + file.size > (limits.total ?? Infinity)) break;
      kept.push(file);
      bytes += file.size;
    }
    const truncated = kept.length < listed.length;
    const files: { path: string; text: string }[] = [];
    if (kept.length > 0) {
      const total = kept.reduce((sum, file) => sum + file.size + 64, 0);
      const batch = await this.git(["cat-file", "--batch"], {
        input: `${kept.map((file) => file.sha).join("\n")}\n`,
        maxOutput: total + 1024,
      });
      let offset = 0;
      const output = batch.stdout;
      for (const file of kept) {
        const end = output.indexOf(10, offset);
        if (end === -1) break;
        const size = Number(output.subarray(offset, end).toString().split(" ")[2]);
        const content = output.subarray(end + 1, end + 1 + size);
        offset = end + 1 + size + 1;
        try {
          files.push({
            path: file.path,
            text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content),
          });
        } catch {
          // Not text, which is all this reads: left out.
        }
      }
    }
    return { files, truncated: truncated || files.length < kept.length };
  }

  /**
   * The newest workflow file, from `head` back along its first parents, whose text `matches`:
   * its path, its text and the commit that has it. A file a commit deleted is read in that
   * commit's parent. One `git log` over the last `limits.commits` commits, then the files read
   * a batch at a time until one matches; a text over `limits.bytes` or not UTF-8 is passed over.
   */
  async findWorkflowFile(
    head: string,
    matches: (path: string, text: string) => boolean,
    limits: { commits: number; bytes: number; batch: number },
  ) {
    const { stdout } = await this.git(
      [
        "log",
        "--first-parent",
        "--no-renames",
        "--format=%x01%H %P",
        "--name-only",
        "-z",
        `--max-count=${limits.commits}`,
        objectId(head),
      ],
      { maxOutput: 64 * 1024 * 1024 },
    );
    const candidates: { path: string; commit: string; parent: string | undefined }[] = [];
    for (const record of stdout.toString().split("\x01").filter(Boolean)) {
      const [ids, ...names] = record.split(/[\n\0]/).filter(Boolean);
      const [commit, parent] = ids!.split(" ");
      for (const path of names) {
        // One `<commit>:<path>` a line for cat-file.
        if (!path.endsWith(".workflow.ts") || path.includes("\n")) continue;
        candidates.push({ path, commit: objectId(commit!), parent: parent && objectId(parent) });
      }
    }
    for (let at = 0; at < candidates.length; at += limits.batch) {
      const batch = candidates.slice(at, at + limits.batch);
      const read = await this.readTexts(
        batch.map((candidate) => `${candidate.commit}:${candidate.path}`),
        limits.bytes,
      );
      // Deleted by its commit: as its parent had it.
      const gone = batch.filter((candidate, index) => read[index] === null && candidate.parent);
      const before = await this.readTexts(
        gone.map((candidate) => `${candidate.parent}:${candidate.path}`),
        limits.bytes,
      );
      for (const [index, candidate] of batch.entries()) {
        const text = read[index];
        const found =
          typeof text === "string"
            ? { path: candidate.path, commit: candidate.commit, text }
            : text === null && gone.includes(candidate)
              ? {
                  path: candidate.path,
                  commit: candidate.parent!,
                  text: before[gone.indexOf(candidate)],
                }
              : undefined;
        if (typeof found?.text === "string" && matches(found.path, found.text)) {
          return { path: found.path, commit: found.commit, text: found.text };
        }
      }
    }
    return null;
  }

  /**
   * The texts `<commit>:<path>` names, in one `git cat-file --batch`: null where nothing is
   * there, undefined where it is over `maxBytes` or not UTF-8.
   */
  private async readTexts(names: readonly string[], maxBytes: number) {
    const texts: (string | null | undefined)[] = [];
    if (names.length === 0) return texts;
    const { stdout: output } = await this.git(["cat-file", "--batch"], {
      input: `${names.join("\n")}\n`,
      maxOutput: names.length * (maxBytes + 256) + 1024 * 1024,
    });
    let offset = 0;
    for (let index = 0; index < names.length; index++) {
      const end = output.indexOf(10, offset);
      if (end === -1) break;
      const header = output.subarray(offset, end).toString();
      offset = end + 1;
      if (hasNoObject(header)) {
        texts.push(null);
        continue;
      }
      const size = Number(header.split(" ")[2]);
      const content = output.subarray(offset, offset + size);
      offset += size + 1;
      let text: string | undefined;
      if (size <= maxBytes) {
        try {
          text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content);
        } catch {
          // Not text: passed over.
        }
      }
      texts.push(text);
    }
    return texts;
  }

  /**
   * Each workflow file of `paths` at the commits that changed it, the newest first, from `head`
   * along its first parents: its text, or null where the commit deleted it. One `git log` over
   * the last `limits.commits` commits that touched a workflow file, then one `git cat-file
   * --batch`; a text over `limits.bytes` or not UTF-8 ends the file's history there.
   */
  async workflowHistory(
    head: string,
    paths: readonly string[],
    limits: { commits: number; perFile: number; bytes: number },
  ) {
    const histories = new Map<string, { commit: string; at: string; text: string | null }[]>();
    // One `<commit>:<path>` a line for cat-file: a path with a line feed has no history read.
    const wanted = new Set(paths.filter((path) => !path.includes("\n")));
    const asked: { path: string; commit: string; at: string }[] = [];
    const counts = new Map<string, number>();
    if (wanted.size === 0) return histories;
    // Paths are literal here (GIT_LITERAL_PATHSPECS): given by name, a few thousand characters
    // of them a command, which a Windows command line takes.
    for (const group of groupsOf([...wanted], 6000)) {
      const { stdout } = await this.git(
        [
          "log",
          "--first-parent",
          "--no-renames",
          // The committer's date, strict ISO 8601: when the commit landed on the branch.
          "--format=%x01%H %cI",
          "--name-only",
          "-z",
          `--max-count=${limits.commits}`,
          objectId(head),
          "--",
          ...group,
        ],
        { maxOutput: 16 * 1024 * 1024 },
      );
      for (const record of stdout.toString().split("\x01").filter(Boolean)) {
        const [header, ...names] = record.split(/[\n\0]/).filter(Boolean);
        const [commit, at] = header!.split(" ");
        for (const path of names) {
          const kept = counts.get(path) ?? 0;
          if (!wanted.has(path) || kept >= limits.perFile) continue;
          counts.set(path, kept + 1);
          asked.push({ path, commit: objectId(commit!), at: new Date(at!).toISOString() });
        }
      }
    }
    if (asked.length === 0) return histories;
    // `<commit>:<path>` names the file in that commit, or nothing where the commit deleted it.
    const batch = await this.git(["cat-file", "--batch"], {
      input: `${asked.map((entry) => `${entry.commit}:${entry.path}`).join("\n")}\n`,
      maxOutput: asked.length * (limits.bytes + 256),
    });
    const output = batch.stdout;
    let offset = 0;
    const ended = new Set<string>();
    for (const entry of asked) {
      const end = output.indexOf(10, offset);
      if (end === -1) break;
      const header = output.subarray(offset, end).toString();
      offset = end + 1;
      const history = histories.get(entry.path) ?? [];
      histories.set(entry.path, history);
      if (hasNoObject(header)) {
        if (!ended.has(entry.path))
          history.push({ commit: entry.commit, at: entry.at, text: null });
        continue;
      }
      const size = Number(header.split(" ")[2]);
      const content = output.subarray(offset, offset + size);
      offset += size + 1;
      if (ended.has(entry.path)) continue;
      let text: string | undefined;
      if (size <= limits.bytes) {
        try {
          text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content);
        } catch {
          // Not text: its history ends here.
        }
      }
      if (text === undefined) ended.add(entry.path);
      else history.push({ commit: entry.commit, at: entry.at, text });
    }
    return histories;
  }

  /**
   * A file on a branch, as text when it is UTF-8 without a NUL byte in its first 8,000 bytes.
   *
   * One git process, which a file open and each format of the editor wait for: on Windows a
   * process costs ~30 ms to an executor started from a terminal, and five made ~165 ms. It is
   * `git cat-file --batch-command`, asked one question at a time: the head of the branch; what
   * the path names in that commit, and its size; then the bytes of a blob no larger than
   * `maxBytes`, so a larger one is never read. Each question names what the one before
   * answered, so the three answers come from one commit even if the branch moves meanwhile: a
   * read waits for no commit nor fetch of the executor (`Locks`), and the project's own code
   * could move it too, its user owning the repository in the image.
   */
  async readFile(branch: string, path: string, maxBytes: number, commit?: string) {
    const { bytes, ...blob } = await this.readBlob(branch, path, maxBytes, commit);
    let content: string | null = null;
    if (!bytes.subarray(0, 8000).includes(0)) {
      try {
        // The BOM kept, as U+FEFF: a text saved back, or moved, is then the bytes it was.
        content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        content = null;
      }
    }
    return {
      ...blob,
      encoding: content === null ? ("binary" as const) : ("utf-8" as const),
      content,
    };
  }

  /**
   * The bytes of a file on a branch, whatever they hold, with its blob, its size and the head's
   * commit: read as `readFile` reads them, in one git process, never past `maxBytes`.
   */
  async readBlob(branch: string, path: string, maxBytes: number, commit?: string) {
    const file = repoPath(path);
    const name = branchName(branch);
    // At a commit given, as it was there: the branch only names whose file it is.
    const ref =
      commit === undefined ? `refs/heads/${name}^{commit}` : `${objectId(commit)}^{commit}`;
    let read: { head: string; sha: string; size: number; bytes: Buffer } | undefined;
    // The bytes of the file, and three lines of an object id, a type and a size around them.
    await this.git(["cat-file", "--batch-command"], {
      maxOutput: maxBytes + 1024,
      converse: async (git) => {
        const head = await objectInfo(git, ref);
        if (head === null)
          throw new NotFound(commit ? `No commit ${commit}` : `No branch ${branch}`);
        const entry = await objectInfo(git, `${head.sha}:${file}`);
        // A path that names nothing, or a submodule's commit, which the repository lacks.
        if (entry === null) throw new NotFound(`No file ${file} on ${branch}`);
        if (entry.type !== "blob") throw new InvalidRequest(`${file} is not a file`);
        if (entry.size > maxBytes) {
          throw new TooLarge(`${file} is ${entry.size} bytes, over ${maxBytes}`);
        }
        git.write(`contents ${entry.sha}\n`);
        const header = await git.line();
        if (header !== `${entry.sha} blob ${entry.size}`) {
          throw new Error(`git cat-file answered ${JSON.stringify(header)} for ${entry.sha}`);
        }
        const bytes = await git.bytes(entry.size);
        // The line feed that ends the contents.
        await git.bytes(1);
        read = { head: head.sha, sha: entry.sha, size: entry.size, bytes };
      },
    });
    if (read === undefined) throw new Error(`git cat-file did not read ${file}`);
    const { head, sha, size, bytes } = read;
    return { path: file, sha, size, commit: head, bytes };
  }

  /**
   * The files of the head of a branch as a zip, each under `prefix/`: the code of a project with
   * no remote, which no clone can get. Its commits only: drafts are the API's, not git's.
   */
  async archive(branch: string, prefix: string, maxBytes: number) {
    const commit = await this.requireHead(branch);
    try {
      const { stdout } = await this.git(
        ["archive", "--format=zip", `--prefix=${prefix}/`, commit],
        { maxOutput: maxBytes },
      );
      return { commit, bytes: stdout };
    } catch (error) {
      if (error instanceof CommandError && error.reason === "output") {
        throw new TooLarge(`The archive of ${branch} is over ${maxBytes} bytes`);
      }
      throw error;
    }
  }

  /**
   * Commits changes on a branch without a checkout, from the head they were made on. The branch
   * moves only if it still points to that head: a branch that moved meanwhile is a conflict, and
   * nothing is written.
   */
  async commit(input: CommitInput, publish?: Publish) {
    const branch = branchName(input.branch);
    const parent = input.parent === null ? null : objectId(input.parent);
    if (input.changes.length === 0) throw new InvalidRequest("Nothing to commit");
    const paths = changedPaths(input.changes);
    const current = await this.head(branch);
    if (current !== parent) {
      throw new Conflict(
        current === null
          ? `The branch ${branch} does not exist`
          : `The branch ${branch} moved: it is at ${current}`,
        "branch_moved",
      );
    }

    const tree = await this.treeWith(parent, input.changes, paths);
    const commit = await this.commitOf(tree, parent ? [parent] : [], input);
    try {
      await this.move(branch, commit, parent, publish);
    } catch (error) {
      if (error instanceof CommandError) {
        throw new Conflict(`The branch ${branch} moved`, "branch_moved");
      }
      throw error;
    }
    return { branch, commit, parent };
  }

  /** Undoes a commit nothing has seen: the branch goes back to its parent, if still on it. */
  async takeBack({
    branch,
    commit,
    parent,
  }: {
    branch: string;
    commit: string;
    parent: string | null;
  }) {
    await this.move(branch, parent!, commit);
  }

  /**
   * A commit with changes over it, as a tree to check out: the drafts of a branch over its head,
   * which its checks read. Nothing points to it, nor moves: git forgets it in time.
   */
  async treeOf(commit: string, changes: Change[]) {
    return this.treeWith(objectId(commit), changes, changedPaths(changes));
  }

  /**
   * The tree of `parent` with `changes` in it, written in the repository and checked: what a
   * commit of them would hold. Nothing points to it.
   */
  private async treeWith(parent: string | null, changes: Change[], paths: string[]) {
    const index = join(this.dir, `neithly-studio-index-${randomUUID()}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await this.git(parent ? ["read-tree", parent] : ["read-tree", "--empty"], { env });
      const modes = parent ? await this.modes(parent, paths) : new Map<string, string>();
      const blobs = await this.writeBlobs(changes);
      const lines = changes.map(({ path }) => {
        const blob = blobs.get(path);
        return blob === undefined
          ? `0 ${ZERO}\t${path}`
          : `${modes.get(path) ?? "100644"} ${blob}\t${path}`;
      });
      try {
        await this.git(["update-index", "-z", "--index-info"], {
          env,
          input: `${lines.join("\0")}\0`,
        });
      } catch (error) {
        // A file where a folder is, or the other way round.
        if (error instanceof CommandError && error.reason === "exit") {
          throw new InvalidRequest(error.message);
        }
        throw error;
      }
      const tree = (await this.git(["write-tree"], { env })).stdout.toString().trim();
      await this.checkChanges(parent ? `${parent}^{tree}` : await this.emptyTree(), tree, changes);
      return tree;
    } finally {
      await rm(index, { force: true });
    }
  }

  /**
   * Writes the files of changes in the repository, and gives the blob of each by its path: none
   * for a deleted one. One `git fast-import` for all: `git hash-object` reads one content a
   * process from its input, and several only from files, which the account of the project would
   * have to be let read. Each content goes after its length: nothing in it is read as a command.
   */
  private async writeBlobs(changes: Change[]) {
    const written = changes.flatMap(({ path, content, encoding = "utf-8" }) =>
      content === null ? [] : [{ path, bytes: Buffer.from(content, encoding) }],
    );
    if (written.length === 0) return new Map<string, string>();
    const input = written.flatMap(({ bytes }, at) => [
      Buffer.from(`blob\nmark :${at + 1}\ndata ${bytes.length}\n`),
      bytes,
      Buffer.from(`\nget-mark :${at + 1}\n`),
    ]);
    const { stdout } = await this.git(["fast-import", "--quiet", "--done"], {
      input: Buffer.concat([...input, Buffer.from("done\n")]),
    });
    const blobs = stdout.toString().trim().split("\n").map(objectId);
    if (blobs.length !== written.length) throw new Error(`git wrote ${blobs.length} files`);
    return new Map(written.map(({ path }, at) => [path, blobs[at]!]));
  }

  /** The id of the empty tree, which git always knows: nothing is written for it. */
  private async emptyTree() {
    return (await this.git(["hash-object", "-t", "tree", "--stdin"], { input: "" })).stdout
      .toString()
      .trim();
  }

  /**
   * Checks that a commit changes the files it names and no other: in an index, a file put where
   * a folder is replaces the whole folder, and a folder put where a file is replaces the file.
   */
  private async checkChanges(base: string, tree: string, changes: Change[]) {
    const named = new Set(changes.map((change) => change.path));
    const { stdout } = await this.git([
      "diff-tree",
      "-r",
      "-z",
      "--name-only",
      "--no-renames",
      base,
      tree,
    ]);
    const touched = recordsOf(stdout);
    if (touched.length === 0) throw new InvalidRequest("Nothing to commit: no file changes");
    const lost = touched.find((path) => !named.has(path));
    if (lost !== undefined) {
      throw new InvalidRequest(`A file cannot take the place of a folder: ${lost} would be lost`);
    }
    const written = changes
      .filter((change) => change.content !== null)
      .map((change) => change.path);
    if (written.length === 0) return;
    const listed = await this.git(["ls-tree", "-z", tree, "--", ...written]);
    const files = new Set(
      recordsOf(listed.stdout)
        .map(entryOf)
        .flatMap(({ fields: [, kind], path }) => (kind === "blob" ? [path] : [])),
    );
    const missing = written.find((path) => !files.has(path));
    if (missing !== undefined) {
      throw new InvalidRequest(`${missing} cannot be both a file and a folder`);
    }
  }

  /** The modes of paths in a commit, to keep an executable file executable. */
  private async modes(commit: string, paths: string[]) {
    const { stdout } = await this.git(["ls-tree", "-z", commit, "--", ...paths]);
    const modes = new Map<string, string>();
    for (const record of recordsOf(stdout)) {
      const {
        fields: [mode],
        path,
      } = entryOf(record);
      if (mode === "100755" || mode === "100644") modes.set(path, mode);
    }
    return modes;
  }

  /**
   * When each of these commits was made (its committer date), by its full sha: one it does not
   * have is left out, as a commit an environment runs may never have reached this repository.
   */
  async commitDates(shas: string[]) {
    const known: string[] = [];
    for (const sha of shas) {
      try {
        await this.git(["cat-file", "-e", `${sha}^{commit}`]);
        known.push(sha);
      } catch {
        // Not here: left out.
      }
    }
    if (known.length === 0) return {};
    const { stdout } = await this.git(["log", "--no-walk=unsorted", "--format=%H %cI", ...known]);
    const dates: Record<string, string> = {};
    for (const line of stdout.toString().trim().split("\n")) {
      const [full, date] = line.split(" ");
      if (full && date) dates[full] = new Date(date).toISOString();
    }
    return dates;
  }

  async remoteUrl() {
    try {
      return (await this.git(["config", "--get", "remote.origin.url"])).stdout.toString().trim();
    } catch (error) {
      if (error instanceof CommandError && error.reason === "exit") return null;
      throw error;
    }
  }

  /** Forgets the remote and the branches read from it; nothing changes at the remote. */
  async removeRemote() {
    await this.git(["remote", "remove", "origin"]);
  }

  async setRemote(url: string) {
    const current = await this.remoteUrl();
    await this.git(
      current === null ? ["remote", "add", "origin", url] : ["remote", "set-url", "origin", url],
    );
  }

  /** Whether the repository at an address has no branch at all. */
  async remoteIsEmpty(url: string, auth: RemoteAuth) {
    try {
      const { stdout } = await this.git(["ls-remote", "--heads", url], { env: authEnv(auth) });
      return stdout.toString().trim() === "";
    } catch (error) {
      remoteFailure(error);
    }
  }

  /**
   * Puts a commit, or a tree, in a folder: what the index of the folder knew and the commit has not
   * goes, the other files stay (what an install made), but for those of `leftovers`: the files a
   * job before may have made there, which would pass for the commit's own.
   */
  async checkout(commit: string, workTree: string, index: string, leftovers: string[] = []) {
    const options = { env: { GIT_INDEX_FILE: index } };
    const tree = `--work-tree=${workTree}`;
    await this.checkoutGit([tree, "read-tree", "-u", "--reset", objectId(commit)], options);
    if (leftovers.length === 0) return;
    // Only what the index, the commit's now, does not have; ignored or not.
    await this.checkoutGit(
      [tree, "clean", "-f", "-x", "-q", "--", ...leftovers.map((path) => repoPath(path))],
      options,
    );
  }

  /**
   * The files under `folder` that a checkout's folder has otherwise than the commit put in it
   * (`index` is the one of that checkout): new or changed, a deleted one left out. Listed,
   * hashed and read by git alone, as the caller's account, never by the executor: a link, or
   * what is not a plain file, fails, and so do more than `limits.files` files or one larger
   * than `limits.bytes`. Null when the folder has no file at all, committed or not, those the
   * project keeps out of git left out.
   */
  async changedFiles(
    workTree: string,
    index: string,
    folder: string | string[],
    limits: { files: number; bytes: number },
  ) {
    const folders = Array.isArray(folder) ? folder : [folder];
    const tree = `--work-tree=${workTree}`;
    const listed = await this.git(
      [
        tree,
        "ls-files",
        "-z",
        "-t",
        "--cached",
        "--others",
        "--exclude-standard",
        "--modified",
        "--deleted",
        "--",
        ...folders.map((entry) => repoPath(entry)),
      ],
      { env: { GIT_INDEX_FILE: index } },
    );
    const tagged = recordsOf(listed.stdout);
    if (tagged.length === 0) return null;
    const deleted = new Set<string>();
    const changed = new Set<string>();
    for (const record of tagged) {
      // A tag, a space, the path: `?` not committed, `C` changed, `R` deleted.
      const [tag, path] = [record.slice(0, 1), record.slice(2)];
      if (tag === "R") deleted.add(path);
      else if (tag === "?" || tag === "C") changed.add(path);
    }
    const paths = [...changed].filter((path) => !deleted.has(path));
    if (paths.length > limits.files) {
      throw new InvalidRequest(`More than ${limits.files} files changed in ${folders.join(", ")}`);
    }
    if (paths.length === 0) return [];
    for (const path of paths) repoPath(path);

    // What each path is, as git would commit it, without reading through a link.
    const probe = join(this.dir, `neithly-studio-index-${randomUUID()}`);
    try {
      await this.git([tree, "update-index", "--add", "--info-only", "-z", "--stdin"], {
        env: { GIT_INDEX_FILE: probe },
        input: `${paths.join("\0")}\0`,
      });
      const staged = await this.git(["ls-files", "-z", "-s"], { env: { GIT_INDEX_FILE: probe } });
      for (const record of recordsOf(staged.stdout)) {
        const {
          fields: [mode],
          path,
        } = entryOf(record);
        if (mode !== "100644" && mode !== "100755") {
          throw new InvalidRequest(
            mode === "120000" ? `${path} is a symbolic link` : `${path} is not a plain file`,
          );
        }
      }
    } finally {
      await rm(probe, { force: true });
    }

    // The bytes as they are, without the conversions of .gitattributes.
    const hashed = await this.git(["hash-object", "-w", "--no-filters", "--stdin-paths"], {
      input: `${paths.map((path) => join(workTree, path)).join("\n")}\n`,
    });
    const shas = hashed.stdout.toString().trim().split("\n");
    if (shas.length !== paths.length) throw new Error(`git hashed ${shas.length} files`);
    const files: { path: string; sha: string; content: Buffer }[] = [];
    for (const [i, path] of paths.entries()) {
      const sha = objectId(shas[i]!);
      const size = Number((await this.git(["cat-file", "-s", sha])).stdout.toString().trim());
      if (size > limits.bytes) throw new TooLarge(`${path} is ${size} bytes, over ${limits.bytes}`);
      const { stdout } = await this.git(["cat-file", "blob", sha], { maxOutput: limits.bytes });
      files.push({ path, sha, content: stdout });
    }
    return files;
  }

  /** The default branch of the remote, or null when it has none (an empty remote). */
  async remoteDefaultBranch(auth: RemoteAuth) {
    try {
      const { stdout } = await this.git(["ls-remote", "--symref", "origin", "HEAD"], {
        env: authEnv(auth),
      });
      const name = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(stdout.toString())?.[1];
      return name === undefined ? null : branchName(name);
    } catch (error) {
      remoteFailure(error);
    }
  }

  /**
   * The blob of each path at the head of a branch, or null where there is none: what a draft
   * compares with the blob it started from.
   */
  async status(branch: string, paths: string[]) {
    const head = await this.requireHead(branch);
    const files = paths.map((path) => repoPath(path));
    const blobs = new Map<string, string>();
    if (files.length > 0) {
      const { stdout } = await this.git(["ls-tree", "-z", head, "--", ...files]);
      for (const record of recordsOf(stdout)) {
        const {
          fields: [, kind, sha],
          path,
        } = entryOf(record);
        if (kind === "blob") blobs.set(path, sha!);
      }
    }
    return { head, files: files.map((path) => ({ path, sha: blobs.get(path) ?? null })) };
  }

  /** The blob of a path at a commit, or null where there is none. */
  private async blobAt(commit: string, path: string) {
    const type = await this.typeOf(commit, path);
    if (type === null) return null;
    if (type !== "blob") throw new InvalidRequest(`${path} is not a file`);
    return (await this.git(["rev-parse", `${commit}:${path}`])).stdout.toString().trim();
  }

  /**
   * Merges a draft started at `base` with the file at the head of the branch, as `git merge-file`
   * does: the changes of both, and conflict markers where both changed the same lines. A file
   * deleted on the branch since is a conflict the page settles: nothing to merge into.
   */
  async merge(input: { branch: string; path: string; base: string; content: string }) {
    const file = repoPath(input.path);
    const base = objectId(input.base);
    const head = await this.requireHead(input.branch);
    const theirs = await this.blobAt(head, file);
    if (theirs === null) {
      return { head, sha: null, content: input.content, conflicts: 0, deleted: true };
    }
    const ours = await this.writeText(input.content);
    const ancestor = (await this.blobAt(base, file)) ?? (await this.writeText(""));
    const { stdout, exitCode } = await this.git(
      [
        "merge-file",
        "-p",
        "--object-id",
        "-L",
        "Your draft",
        "-L",
        "Base",
        "-L",
        "The repository",
        ours,
        ancestor,
        theirs,
      ],
      // Its exit code is the number of conflicts; a negative one, read as 255, is a failure.
      { accept: (code) => code > 0 && code < 128 },
    );
    return { head, sha: theirs, content: stdout.toString(), conflicts: exitCode, deleted: false };
  }

  /**
   * Merges two texts typed over the same one, as `git merge-file` does (ADR 0034): the changes of
   * both, and conflict markers where both changed the same lines.
   */
  async mergeTexts(input: {
    ours: string;
    ancestor: string;
    theirs: string;
    /** Names for the two sides in the marks; by default those the console reads. */
    labels?: { ours: string; theirs: string } | undefined;
  }) {
    const [ours, ancestor, theirs] = await Promise.all([
      this.writeText(input.ours),
      this.writeText(input.ancestor),
      this.writeText(input.theirs),
    ]);
    const { stdout, exitCode } = await this.git(
      [
        "merge-file",
        "-p",
        "--object-id",
        "-L",
        // The label the console reads as a conflict still to settle (`CONFLICT_MARKER`); an update
        // of an extension names its two sides, and the console reads any mark (`draftConflicts`).
        input.labels?.ours ?? "Your draft",
        "-L",
        "Base",
        "-L",
        input.labels?.theirs ?? "Saved by someone else",
        ours,
        ancestor,
        theirs,
      ],
      { accept: (code) => code > 0 && code < 128 },
    );
    return { content: stdout.toString(), conflicts: exitCode };
  }

  /** Takes the branches of the remote as they are: the remote is the reference. */
  /**
   * Asks the remote for its branches and keeps nothing: whether it answers with this token. A read,
   * so a token that may read but not push passes it; a push says the rest.
   */
  async checkRemote(auth: RemoteAuth) {
    try {
      await this.git(["ls-remote", "--heads", "origin"], { env: authEnv(auth) });
    } catch (error) {
      remoteFailure(error);
    }
  }

  /**
   * The commits the remote has that this repository does not, by branch: what someone pushed from
   * outside the tool. The branches of the remote are read into `refs/remote-heads`, a place of their
   * own, so that no branch of the project moves and Dev does not deploy: the fetch of the page does
   * that. Only the branches that are on both sides and behind the remote are listed.
   */
  async remoteAhead(auth: RemoteAuth) {
    try {
      await this.git(
        ["fetch", "--prune", "--no-tags", "origin", "+refs/heads/*:refs/remote-heads/*"],
        { env: authEnv(auth) },
      );
    } catch (error) {
      remoteFailure(error);
    }
    const { stdout } = await this.git([
      "for-each-ref",
      "--format=%(refname:strip=2) %(objectname)",
      "refs/remote-heads",
    ]);
    const ahead: { name: string; ahead: number; lost: number }[] = [];
    for (const line of stdout.toString().split("\n").filter(Boolean)) {
      const [name, remote] = line.split(" ") as [string, string];
      const local = await this.head(name);
      if (!local || local === remote) continue;
      const behind = await this.countCommits(`${local}..${remote}`);
      // What a fetch would take from the project: its commits the remote does not have, because
      // the remote rewrote its history (a reset, a force-push). A push never leaves any.
      const lost = await this.countCommits(`${remote}..${local}`);
      if (behind > 0 || lost > 0) ahead.push({ name, ahead: behind, lost });
    }
    return ahead;
  }

  private async countCommits(...range: string[]) {
    const { stdout } = await this.git(["rev-list", "--count", ...range]);
    return Number(stdout.toString().trim());
  }

  /**
   * The histories a fetch replaced and kept, newest first: the commits of a branch the remote
   * rewrote or deleted, which `refs/rewritten/<branch>/<seconds>` still holds. `commits` are those
   * the branch (or any other) does not have.
   */
  async rewritten() {
    const { stdout } = await this.git([
      "for-each-ref",
      "--format=%(refname:strip=2) %(objectname)",
      "refs/rewritten",
    ]);
    const kept: { branch: string; head: string; commits: number; keptAt: string }[] = [];
    for (const line of stdout.toString().split("\n").filter(Boolean)) {
      const [name, head] = line.split(" ") as [string, string];
      const cut = name.lastIndexOf("/");
      const seconds = Number(name.slice(cut + 1).split("-")[0]);
      const commits = await this.countCommits(head, "--not", "--branches");
      kept.push({
        branch: name.slice(0, cut),
        head,
        commits,
        keptAt: new Date(seconds * 1000).toISOString(),
      });
    }
    // A history brought back as a branch has no commit left that no branch has: nothing to say.
    return kept
      .filter(({ commits }) => commits > 0)
      .sort((a, b) => b.keptAt.localeCompare(a.keptAt));
  }

  /**
   * Brings a kept history back as the branch `recovered/<branch>-<sha7>`, published when asked: a
   * branch the remote lacks would be dropped by the next fetch, as the history was.
   */
  async recoverRewritten(head: string, publish?: Publish) {
    const commit = objectId(head);
    const { stdout } = await this.git([
      "for-each-ref",
      "--points-at",
      commit,
      "--format=%(refname:strip=2)",
      "refs/rewritten",
    ]);
    const kept = stdout.toString().split("\n").find(Boolean);
    if (kept === undefined) throw new NotFound(`No kept history at ${commit}`);
    const name = `recovered/${kept.slice(0, kept.lastIndexOf("/"))}-${commit.slice(0, 7)}`;
    try {
      await this.move(name, commit, null, publish);
    } catch (error) {
      if (error instanceof CommandError)
        throw new Conflict(`The branch ${name} already exists`, "branch_exists");
      throw error;
    }
    return { name, head: commit };
  }

  /**
   * The remote is the reference, but never at the cost of a commit nobody can find again: a branch
   * the remote rewrote (a reset and a force-push) or deleted would lose the commits it had, those
   * of the tool among them. Before the fetch, each head is noted; after, one the branch no longer
   * has, and no other branch has either, stays under `refs/rewritten/<branch>/<seconds>`, outside
   * `refs/heads` so that the next fetch, which prunes, does not take it.
   */
  async fetch(auth: RemoteAuth) {
    const before = await this.heads();
    try {
      await this.git(["fetch", "--prune", "--no-tags", "origin", "+refs/heads/*:refs/heads/*"], {
        env: authEnv(auth),
      });
    } catch (error) {
      remoteFailure(error);
    }
    const seconds = Math.floor(Date.now() / 1000);
    for (const [name, old] of before) {
      if ((await this.head(name)) === old) continue;
      const { stdout } = await this.git([
        "for-each-ref",
        "--contains",
        old,
        "--count=1",
        "--format=%(refname)",
        "refs/heads",
        "refs/rewritten",
      ]);
      if (stdout.toString().trim() !== "") continue;
      await this.git(["update-ref", `refs/rewritten/${name}/${seconds}-${old.slice(0, 7)}`, old]);
    }
  }

  private async heads() {
    const { stdout } = await this.git([
      "for-each-ref",
      "--format=%(refname:strip=2) %(objectname)",
      "refs/heads",
    ]);
    return new Map(
      stdout
        .toString()
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" ") as [string, string]),
    );
  }

  /**
   * Pushes a branch, never forced. A remote that moved is a conflict, which the caller resolves
   * by a fetch; a server that turns the push down (a protected branch, a hook) is a `refused`
   * failure, with what it said.
   */
  async push(branch: string, commit: string, auth: RemoteAuth) {
    await this.pushed(["origin", `${commit}:refs/heads/${branchName(branch)}`], auth);
  }

  private async pushed(args: string[], auth: RemoteAuth) {
    try {
      await this.git(["push", ...args], { env: authEnv(auth) });
    } catch (error) {
      if (error instanceof CommandError) {
        // `! [remote rejected] main -> main (pre-receive hook declined)`: read before `rejected`,
        // which a branch that moved is (`! [rejected] main -> main (fetch first)`).
        // Of an atomic push, the branches refused only with the others say so: not the reason.
        const rejections = [...error.stderr.matchAll(/\[remote rejected\][^\n]*\(([^)\n]*)\)/g)];
        const refused =
          rejections.find((rejection) => !rejection[1]!.startsWith("atomic ")) ?? rejections[0];
        if (refused && refusesWorkflows(refused[1]!)) {
          throw new RemoteFailure("workflows", "The token may not write the workflow files");
        }
        if (refused) {
          const said = error.stderr
            .split("\n")
            .filter((line) => line.startsWith("remote:"))
            .map((line) => line.slice("remote:".length).trim())
            .filter(Boolean);
          throw new RemoteFailure(
            "refused",
            `The remote repository refused the push (${refused[1]})${said.length > 0 ? `: ${said.join("\n")}` : ""}`.slice(
              0,
              2000,
            ),
            said.length > 0 ? said.join("\n").slice(0, 1000) : undefined,
          );
        }
        if (/rejected|non-fast-forward|fetch first|stale info/.test(error.stderr)) {
          throw new Conflict(
            "The remote repository moved: fetch it, then commit again",
            "remote_moved",
          );
        }
      }
      remoteFailure(error);
    }
  }

  /**
   * Deletes a branch of the remote, only if it is there as it was read: one with a commit more, or
   * gone already, is a conflict, which the caller resolves by a fetch.
   */
  async pushDeletion(branch: string, commit: string, auth: RemoteAuth) {
    const ref = `refs/heads/${branchName(branch)}`;
    await this.pushed([`--force-with-lease=${ref}:${objectId(commit)}`, "origin", `:${ref}`], auth);
  }

  /** Pushes every branch to the empty repository at an address, when a project links it. */
  async pushAll(url: string, auth: RemoteAuth) {
    // All or none: a branch taken while another is refused would leave the remote not empty, and
    // the next try of the link would be refused for it.
    await this.pushed(["--atomic", url, "refs/heads/*:refs/heads/*"], auth);
  }

  /**
   * What merging `sourceName` into `targetName` would do and bring (ADR 0029): the commits of the
   * source the target lacks, the newest first; the files the source changed since the commit both
   * share (or, with none, against the target, or against nothing when the target is absent); the
   * migration files the source has and the target lacks, read. `at`: at these commits, in place of
   * where both are now (what a merge done brought); a null target was absent.
   */
  async compare(
    sourceName: string,
    targetName: string,
    limits: CompareLimits,
    at?: { source: string; target: string | null },
  ) {
    const source = branchName(sourceName);
    const target = branchName(targetName);
    if (source === target) throw new InvalidRequest("A branch cannot be compared with itself");
    const sourceHead = at ? await this.requireCommit(at.source) : await this.requireHead(source);
    const targetHead = at
      ? at.target && (await this.requireCommit(at.target))
      : await this.head(target);
    const base = targetHead === null ? null : await this.mergeBase(targetHead, sourceHead);
    let state: MergeState;
    let conflicts: string[] = [];
    if (targetHead === null) state = "absent";
    else if (base === null) state = "unrelated";
    else if (base === sourceHead) state = "up_to_date";
    else if (base === targetHead) state = "fast_forward";
    else {
      conflicts = (await this.mergeTree(targetHead, sourceHead)).conflicts;
      state = conflicts.length > 0 ? "conflicts" : "merge";
    }
    return {
      source: { name: source, head: sourceHead },
      target: { name: target, head: targetHead },
      base,
      state,
      conflicts,
      marked: await this.markedBetween(base ?? targetHead ?? (await this.emptyTree()), sourceHead),
      commits: await this.commitsBetween(sourceHead, targetHead, limits.commits),
      files: await this.filesBetween(
        base ?? targetHead ?? (await this.emptyTree()),
        sourceHead,
        limits.files,
      ),
      migrations: await this.migrationsBetween(sourceHead, targetHead, limits.migrations),
      rewrittenMigrations:
        base === null ? [] : await this.migrationsRewritten(base, sourceHead, limits.migrations),
    };
  }

  /**
   * The migrations the source changed or deleted since the commit both branches share: the target
   * has them as they were, and may have applied them. A database made new later replays the
   * rewritten text, so the two histories no longer say the same (test of 2026-12-23, D3). Only
   * the fact is reported: the new SQL is not read for what it does to rows.
   */
  private async migrationsRewritten(
    base: string,
    source: string,
    limits: CompareLimits["migrations"],
  ) {
    const { stdout } = await this.git([
      "diff-tree",
      "-r",
      "-z",
      "--name-only",
      "--diff-filter=MD",
      base,
      source,
      "--",
      repoPath(limits.folder),
    ]);
    return recordsOf(stdout)
      .filter((path) => path.endsWith("/migration.sql"))
      .slice(0, limits.files);
  }

  /**
   * The migrations the target has, and those it would have with the source merged into it, each
   * with its text: what is replayed before the merge (K29). Of two branches with no commit in
   * common, which never merge: a conflict.
   */
  async migrationsMerged(
    sourceName: string,
    targetName: string,
    limits: CompareLimits["migrations"],
  ) {
    const source = branchName(sourceName);
    const target = branchName(targetName);
    const sourceHead = await this.requireHead(source);
    const targetHead = await this.head(target);
    const heads = `${targetHead ?? "absent"}..${sourceHead}`;
    if (targetHead === null) {
      return { heads, target: [], merged: await this.migrationsOf(sourceHead, limits) };
    }
    if ((await this.mergeBase(targetHead, sourceHead)) === null) {
      throw new Conflict(
        `The branches ${source} and ${target} have no commit in common`,
        "unrelated_histories",
      );
    }
    const { tree } = await this.mergeTree(targetHead, sourceHead);
    return {
      heads,
      target: await this.migrationsOf(targetHead, limits),
      merged: await this.migrationsOf(tree, limits),
    };
  }

  /**
   * Merges a branch into another, without a checkout (ADR 0029): a fast-forward when the target
   * is an ancestor of the source, else a merge commit by the author, its tree from `git
   * merge-tree`; an absent target is made at the source's commit. Never a squash nor a rebase:
   * both branches keep the same commits. Refused, with nothing written, when either branch moved
   * from the heads expected, when the merge conflicts, or brings nothing.
   */
  async mergeBranches(input: MergeInput, publish?: Publish) {
    const source = branchName(input.source);
    const target = branchName(input.target);
    if (source === target) throw new InvalidRequest("A branch cannot be merged into itself");
    const expected = {
      source: objectId(input.expected.source),
      target: input.expected.target === null ? null : objectId(input.expected.target),
    };
    const sourceHead = await this.requireHead(source);
    const targetHead = await this.head(target);
    if (sourceHead !== expected.source) {
      throw new Conflict(`The branch ${source} moved: it is at ${sourceHead}`, "branch_moved");
    }
    if (targetHead !== expected.target) {
      throw new Conflict(
        targetHead === null
          ? `The branch ${target} is gone`
          : `The branch ${target} moved: it is at ${targetHead}`,
        "branch_moved",
      );
    }

    let commit: string;
    let method: MergeMethod;
    if (targetHead === null) {
      commit = sourceHead;
      method = "created";
    } else {
      const base = await this.mergeBase(targetHead, sourceHead);
      if (base === null) {
        throw new Conflict(
          `The branches ${source} and ${target} have no commit in common`,
          "unrelated_histories",
        );
      }
      if (base === sourceHead) {
        throw new Conflict(`The branch ${target} has every commit of ${source}`, "up_to_date");
      }
      if (base === targetHead) {
        commit = sourceHead;
        method = "fast_forward";
      } else {
        const merged = await this.mergeTree(targetHead, sourceHead);
        if (merged.conflicts.length > 0) {
          throw new Conflict(
            `Merging ${source} into ${target} conflicts`,
            "merge_conflict",
            merged.conflicts,
          );
        }
        commit = await this.commitOf(merged.tree, [targetHead, sourceHead], input);
        method = "merge_commit";
      }
    }
    // Moved only from the head it was read at: a concurrent change of the target wins.
    try {
      await this.move(target, commit, targetHead, publish);
    } catch (error) {
      if (error instanceof CommandError) {
        throw new Conflict(`The branch ${target} moved`, "branch_moved");
      }
      throw error;
    }
    return { target, commit, previous: targetHead, method };
  }

  /**
   * The files that conflict when `source` is merged into `target` (K27): what each branch made of
   * them, and whether the tool settles them, one file at a time. None: the merge has no conflict.
   */
  async conflicts(sourceName: string, targetName: string, maxBytes: number) {
    const pair = await this.conflictsOf(sourceName, targetName);
    return {
      source: { name: pair.source, head: pair.sourceHead },
      target: { name: pair.target, head: pair.targetHead },
      files: await this.conflictFiles(pair.files, maxBytes),
    };
  }

  /** The files a merge leaves in conflict, with what each side made of them. */
  private async conflictFiles(unmerged: readonly Unmerged[], maxBytes: number) {
    const files: ConflictFile[] = [];
    for (let at = 0; at < unmerged.length; at += CONFLICT_BATCH) {
      const batch = unmerged.slice(at, at + CONFLICT_BATCH);
      const texts = await this.readTexts(
        batch.flatMap((file) =>
          [file.base, file.source, file.target].map((side) => side?.blob ?? ZERO),
        ),
        maxBytes,
      );
      for (const [index, file] of batch.entries()) {
        const { path, settles } = file;
        const [base, source, target] = texts
          .slice(index * 3, index * 3 + 3)
          .map((text) => (text === null ? "absent" : isText(text) ? "text" : "binary"));
        const revision = [file.base, file.source, file.target]
          .map((side) => side?.blob.slice(0, 12) ?? "-")
          .join(".");
        files.push({ path, base: base!, source: source!, target: target!, settles, revision });
      }
    }
    return files;
  }

  /**
   * One file in conflict: its text in the commit both branches come from and in each of them, null
   * where it is not there or is not text; and both put together, git's marks around what differs,
   * when the two have one.
   */
  async conflict(sourceName: string, targetName: string, path: string, maxBytes: number) {
    return this.conflictTexts(await this.conflictsOf(sourceName, targetName), path, maxBytes);
  }

  /** The texts of a file a merge leaves in conflict. `source` and `target` name git's marks. */
  private async conflictTexts(
    pair: { source: string; target: string; files: readonly Unmerged[] },
    path: string,
    maxBytes: number,
  ) {
    const file = pair.files.find((one) => one.path === repoPath(path));
    if (!file) throw new NotFound(`No conflict in ${path}`);
    const [base, source, target] = (
      await this.readTexts(
        [file.base, file.source, file.target].map((side) => side?.blob ?? ZERO),
        maxBytes,
      )
    ).map((text) => (isText(text) ? text : null));
    let merged: string | null = null;
    if (typeof source === "string" && typeof target === "string") {
      const ancestor = file.base?.blob ?? (await this.writeText(""));
      const { stdout } = await this.git(
        [
          "merge-file",
          "-p",
          "--object-id",
          "-L",
          pair.source,
          "-L",
          "base",
          "-L",
          pair.target,
          file.source!.blob,
          ancestor,
          file.target!.blob,
        ],
        // Its exit code is the number of conflicts; a negative one, read as 255, is a failure.
        { accept: (code) => code > 0 && code < 128 },
      );
      merged = stdout.toString();
    }
    return { path: file.path, base: base!, source: source!, target: target!, merged };
  }

  /**
   * Settles the conflicts of a merge (K27): a merge commit of the target on the **source**, by the
   * author, each file in conflict as chosen and all the others as git merged them. The merge the
   * request asks for is then a fast-forward, and its target changed by nothing but it. Refused, with
   * nothing written, when either branch moved, or while a file is left in conflict.
   */
  async resolveConflicts(input: ResolutionInput, publish?: Publish) {
    const pair = await this.conflictsOf(input.source, input.target);
    for (const [name, head, expected] of [
      [pair.source, pair.sourceHead, input.expected.source],
      [pair.target, pair.targetHead, input.expected.target],
    ] as const) {
      if (head !== objectId(expected)) {
        throw new Conflict(`The branch ${name} moved: it is at ${head}`, "branch_moved");
      }
    }
    if (pair.files.length === 0) {
      throw new Conflict(
        `Merging ${pair.source} into ${pair.target} has no conflict`,
        "up_to_date",
      );
    }
    const tree = await this.settledTree(pair, input.files);
    const commit = await this.commitOf(tree, [pair.sourceHead, pair.targetHead], input);
    try {
      await this.move(pair.source, commit, pair.sourceHead, publish);
    } catch (error) {
      if (error instanceof CommandError) {
        throw new Conflict(`The branch ${pair.source} moved`, "branch_moved");
      }
      throw error;
    }
    return { branch: pair.source, commit, previous: pair.sourceHead };
  }

  /** The tree of a merge with its conflicts settled as chosen: a conflict while a file is left. */
  private async settledTree(
    pair: { source: string; target: string; tree: string; files: readonly Unmerged[] },
    choices: ResolutionInput["files"],
  ) {
    const chosen = new Map(choices.map((file) => [repoPath(file.path), file]));
    if (chosen.size < choices.length) throw new InvalidRequest("A file is settled twice");
    const known = new Set(pair.files.map((file) => file.path));
    const unknown = [...chosen.keys()].filter((path) => !known.has(path));
    if (unknown.length > 0) throw new InvalidRequest(`No conflict in ${unknown.join(", ")}`);
    const left = pair.files.filter((file) => !file.settles || !chosen.has(file.path));
    if (left.length > 0) {
      throw new Conflict(
        `Merging ${pair.source} into ${pair.target} conflicts`,
        "merge_conflict",
        left.map((file) => file.path),
      );
    }
    if (pair.files.length === 0) return pair.tree;
    const blobs = await this.writeBlobs(
      [...chosen].flatMap(([path, { content }]) =>
        content === undefined ? [] : [{ path, content }],
      ),
    );
    const lines = pair.files.map((file) => {
      const blob = blobs.get(file.path);
      const side = chosen.get(file.path)!.keep === "target" ? file.target : file.source;
      if (blob !== undefined) {
        return `${(file.source ?? file.target)!.mode} ${blob}\t${file.path}`;
      }
      return side === undefined
        ? `0 ${ZERO}\t${file.path}`
        : `${side.mode} ${side.blob}\t${file.path}`;
    });
    const index = join(this.dir, `neithly-studio-index-${randomUUID()}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await this.git(["read-tree", pair.tree], { env });
      await this.git(["update-index", "-z", "--index-info"], {
        env,
        input: `${lines.join("\0")}\0`,
      });
      return (await this.git(["write-tree"], { env })).stdout.toString().trim();
    } finally {
      await rm(index, { force: true });
    }
  }

  /**
   * Where the tool last wrote its code in the history of a branch (K2): its starter, or the update
   * merged since; null in a repository the tool did not make. With the applications it had there.
   */
  async toolCode(branch: string, marks: ToolMarks) {
    const head = await this.requireHead(branch);
    const emails = [marks.email, OLD_TOOL_EMAIL];
    const { stdout } = await this.git([
      "log",
      "-z",
      // Children before their parents: an update comes before the one it was made on.
      "--date-order",
      "--fixed-strings",
      ...emails.map((address) => `--author=<${address}>`),
      "--format=%H%x00%ae%x00%s%x00%cI",
      head,
      "--",
    ]);
    const fields = stdout.toString().split("\0");
    const subjects = new Set(marks.subjects);
    let commit: string | null = null;
    let since: string | null = null;
    // `-z` ends each record with a NUL that the next one's first field follows (git's own
    // separator), so a record is four fields.
    for (let at = 0; commit === null && at + 3 < fields.length; at += 4) {
      const [sha, email, subject, date] = fields.slice(at, at + 4) as [
        string,
        string,
        string,
        string,
      ];
      if (emails.includes(email) && subjects.has(subject)) {
        commit = objectId(sha);
        since = date.trim();
      }
    }
    return { head, commit, since, apps: commit === null ? [] : await this.appsOf(commit) };
  }

  /**
   * Keeps what the tool adds to a branch, which its last commit of code there does not hold: without
   * it, an update would take these files for the person's, and conflict on each one they changed
   * since (ADR 0030). The additions are commits over that one, held by a ref no branch reaches.
   */
  async recordToolAdditions(
    input: ToolMarks & {
      branch: string;
      files: ToolAddition[];
      author: { name: string; email: string };
    },
    maxBytes: number,
  ) {
    const { commit: last } = await this.toolCode(input.branch, input);
    if (last === null) return;
    const ref = additionsRef(last);
    const tip = await this.refCommit(ref);
    const from = tip ?? (await this.refCommit(OLD_additionsRef(last))) ?? last;
    const texts = await this.readTexts(
      input.files.map((file) => `${from}:${file.path}`),
      maxBytes,
    );
    const changes: Change[] = [];
    for (const [index, { path, before, content }] of input.files.entries()) {
      const then = texts[index];
      if (typeof then !== "string") {
        changes.push({ path, content });
      } else if (before !== undefined) {
        // A file that several pieces share keeps what each brought.
        changes.push({ path, content: await this.withChanges(then, before, content) });
      }
      // Written already, on another branch: the older text is kept. A newer one as the base would
      // hide from an older branch what the tool changed in between.
    }
    if (changes.length === 0) return;
    const commit = await this.commitOf(await this.treeOf(from, changes), [from], {
      author: input.author,
      message: "chore: what the tool added",
    });
    await this.git(["update-ref", ref, commit, tip ?? ZERO]);
  }

  /** The commit a ref names; null when there is no such ref. */
  private async refCommit(ref: string) {
    const { stdout } = await this.git(["for-each-ref", "--format=%(objectname)", ref]);
    return stdout.toString().trim() || null;
  }

  /**
   * The files the tool added since `last`, among those it writes today for the branch: those of a
   * piece or an application the branch no longer has are left out.
   */
  private async addedSince(last: string, files: ToolFile[], maxBytes: number) {
    const tip =
      (await this.refCommit(additionsRef(last))) ?? (await this.refCommit(OLD_additionsRef(last)));
    if (tip === null) return [];
    const { stdout } = await this.git(["diff-tree", "-r", "-z", "--name-only", last, tip]);
    const written = new Set(files.map((file) => file.path));
    const paths = recordsOf(stdout).filter((path) => written.has(path));
    const texts = await this.readTexts(
      paths.map((path) => `${tip}:${path}`),
      maxBytes,
    );
    return paths.flatMap((path, index) => {
      const content = texts[index];
      return typeof content === "string" ? [{ path, content }] : [];
    });
  }

  /** The folders of `apps/` in a commit. */
  private async appsOf(commit: string) {
    const { stdout } = await this.git(["ls-tree", "-d", "-z", "--name-only", commit, "apps/"]);
    return recordsOf(stdout).map((path) => path.slice("apps/".length));
  }

  /**
   * What bringing the code of the tool up to date would do to a branch (K2): the three-way merge
   * of what it wrote last, what it writes now and what the project made of it. Both first ones are
   * written as commits, the second over the first and the first in the history of the branch: once
   * merged, the next update starts from there. Nothing points to them until then.
   */
  async prepareToolCode(input: ToolCodeInput, limits: { files: number; bytes: number }) {
    const head = await this.requireHead(input.branch);
    const last = await this.requireCommit(input.commit);
    if ((await this.mergeBase(head, last)) !== last) {
      throw new Conflict(`The branch ${input.branch} does not have ${last}`, "branch_moved");
    }
    // What was recorded as the tool added it says more than what is worked out from a model.
    const changes = [
      ...new Map(
        [
          ...(await this.lastToolCode(last, input, limits.bytes)),
          ...(await this.addedSince(last, input.files, limits.bytes)),
        ].map((change) => [change.path, change]),
      ).values(),
    ];
    const base =
      changes.length === 0
        ? last
        : await this.commitOf(await this.treeOf(last, changes), [last], {
            author: input.author,
            message: input.baseMessage,
          });
    const tree = await this.treeWith(null, input.files, changedPaths(input.files));
    if (tree === (await this.treeIn(base))) {
      // The tool writes today what it wrote then.
      return { head, base, update: base, files: { total: 0, items: [] }, conflicts: [] };
    }
    const update = await this.commitOf(tree, [base], input);
    const { tree: result, files: unmerged } = await this.merged(update, head, base);
    const conflicts = await this.conflictFiles(unmerged, limits.bytes);
    const listed = new Set(conflicts.map((file) => file.path));
    const changed = await this.filesBetween(head, result, Infinity);
    const items = changed.items.filter((file) => !listed.has(file.path));
    return {
      head,
      base,
      update,
      files: { total: items.length, items: items.slice(0, limits.files) },
      conflicts,
    };
  }

  /**
   * What to change in the tree of the last commit of the tool's code for it to hold what the tool
   * would have written then for the applications the branch has now: those deleted since are taken
   * out; those added since take the files of one that was there, with what names them in place.
   */
  private async lastToolCode(last: string, input: ToolCodeInput, maxBytes: number) {
    const had = await this.appsOf(last);
    const gone = had.filter((app) => !input.apps.includes(app));
    const added = input.apps.filter((app) => !had.includes(app));
    const changes: Change[] = [];
    for (const app of gone) {
      for (const path of await this.pathsUnder(last, `apps/${app}`)) {
        changes.push({ path, content: null });
      }
    }
    const { model } = input;
    if (added.length === 0 || model === undefined || !had.includes(model.app)) return changes;
    const folder = `apps/${model.app}/`;
    const paths = await this.pathsUnder(last, `apps/${model.app}`);
    const texts = await this.readTexts(
      paths.map((path) => `${last}:${path}`),
      maxBytes,
    );
    const today = new Map(model.files.map((file) => [file.path, file.content]));
    const written = new Map(input.files.map((file) => [file.path, file.content]));
    for (const app of added) {
      for (const [index, path] of paths.entries()) {
        const then = texts[index];
        if (typeof then !== "string") continue;
        const own = `apps/${app}/${path.slice(folder.length)}`;
        const asModel = today.get(path);
        const asOwn = written.get(own);
        changes.push({
          path: own,
          content:
            asModel === undefined || asOwn === undefined || asModel === asOwn
              ? then
              : await this.withChanges(then, asModel, asOwn),
        });
      }
    }
    return changes;
  }

  /** `text` with what changes from `before` to `after`; a line they changed too stays as it is. */
  private async withChanges(text: string, before: string, after: string) {
    const blobs = await this.writeBlobs([
      { path: "text", content: text },
      { path: "before", content: before },
      { path: "after", content: after },
    ]);
    const { stdout } = await this.git([
      "merge-file",
      "-p",
      "--ours",
      "--object-id",
      blobs.get("text")!,
      blobs.get("before")!,
      blobs.get("after")!,
    ]);
    return stdout.toString();
  }

  /** The files under a folder of a commit. */
  private async pathsUnder(commit: string, folder: string) {
    const { stdout } = await this.git([
      "ls-tree",
      "-r",
      "-z",
      "--name-only",
      commit,
      "--",
      `${repoPath(folder)}/`,
    ]);
    return recordsOf(stdout);
  }

  /** The tree of a commit. */
  private async treeIn(commit: string) {
    return objectId(
      (await this.git(["rev-parse", "--verify", `${commit}^{tree}`])).stdout.toString().trim(),
    );
  }

  /** A file both the project and the tool changed: its text in each, `names` in git's marks. */
  async toolCodeConflict(
    input: ToolCodeMerge & { path: string },
    names: { source: string; target: string },
    maxBytes: number,
  ) {
    const { files } = await this.mergedToolCode(input);
    return this.conflictTexts({ ...names, files }, input.path, maxBytes);
  }

  /**
   * Makes the branch that brings the code of the tool up to date: one merge commit, of the branch
   * it was read on and of what the tool writes now, every file in conflict as chosen.
   */
  async updateToolCode(input: ToolCodeUpdate, target: string, publish?: Publish) {
    const source = branchName(input.branch);
    const head = await this.requireHead(source);
    if (head !== objectId(input.head)) {
      throw new Conflict(`The branch ${source} moved: it is at ${head}`, "branch_moved");
    }
    const merged = await this.mergedToolCode(input);
    const tree = await this.settledTree({ source, target, ...merged }, input.files);
    if (tree === (await this.treeIn(head))) {
      throw new Conflict(`${source} has the code of the tool already`, "up_to_date");
    }
    const commit = await this.commitOf(tree, [head, input.update], input);
    const name = branchName(input.name);
    try {
      await this.move(name, commit, null, publish);
    } catch (error) {
      if (error instanceof CommandError) {
        throw new Conflict(`The branch ${name} already exists`, "branch_exists");
      }
      throw error;
    }
    const { items } = await this.filesBetween(head, commit, Infinity);
    return { name, commit, paths: items.map((file) => file.path) };
  }

  private async mergedToolCode(input: ToolCodeMerge) {
    const head = await this.requireCommit(input.head);
    const base = await this.requireCommit(input.base);
    const update = await this.requireCommit(input.update);
    return this.merged(update, head, base);
  }

  /** A commit of a tree, signed by the one who makes it. */
  private async commitOf(
    tree: string,
    parents: string[],
    { author, message }: Pick<MergeInput, "author" | "message">,
  ) {
    const { stdout } = await this.git(
      ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-F", "-"],
      {
        env: {
          GIT_AUTHOR_NAME: author.name,
          GIT_AUTHOR_EMAIL: author.email,
          GIT_COMMITTER_NAME: author.name,
          GIT_COMMITTER_EMAIL: author.email,
        },
        input: message,
      },
    );
    return stdout.toString().trim();
  }

  /** A text written in the repository: its blob, which nothing points to. */
  private async writeText(text: string) {
    return (await this.git(["hash-object", "-w", "--stdin"], { input: text })).stdout
      .toString()
      .trim();
  }

  /** The conflicts of `source` merged into `target`, at the heads both are at. */
  private async conflictsOf(sourceName: string, targetName: string) {
    const source = branchName(sourceName);
    const target = branchName(targetName);
    const sourceHead = await this.requireHead(source);
    const targetHead = await this.requireHead(target);
    if ((await this.mergeBase(targetHead, sourceHead)) === null) {
      throw new Conflict(
        `The branches ${source} and ${target} have no commit in common`,
        "unrelated_histories",
      );
    }
    return {
      source,
      target,
      sourceHead,
      targetHead,
      ...(await this.merged(targetHead, sourceHead)),
    };
  }

  /**
   * The merge of two commits as `git merge-tree` tells it: its tree; the entries of the index left
   * unmerged (stage 1 the common ancestor, 2 the target, 3 the source), then why, in words of its
   * own for each file. From the commit git finds they share, or from `base`.
   */
  private async merged(target: string, source: string, base?: string) {
    const { stdout } = await this.git(
      [
        "merge-tree",
        "--write-tree",
        "-z",
        "--messages",
        ...(base === undefined ? [] : [`--merge-base=${base}`]),
        target,
        source,
      ],
      { accept: (code) => code === 1 },
    );
    return unmergedOf(stdout.toString());
  }

  /** Whether a commit comes before another in its history, or is the same. */
  async isAncestor(commit: string, of: string) {
    const { exitCode } = await this.git(
      ["merge-base", "--is-ancestor", objectId(commit), objectId(of)],
      { accept: (code) => code === 1 },
    );
    return exitCode === 0;
  }

  /** Whether anything under a folder differs from a commit to another. */
  async changedBetween(from: string, to: string, folder: string) {
    const { exitCode } = await this.git(
      ["diff", "--quiet", "--no-ext-diff", objectId(from), objectId(to), "--", repoPath(folder)],
      { accept: (code) => code === 1 },
    );
    return exitCode === 1;
  }

  /** The files that differ from a commit to another, whatever the change. */
  async changedNames(from: string, to: string) {
    const { stdout } = await this.git([
      "diff",
      "--name-only",
      "--no-ext-diff",
      "-z",
      objectId(from),
      objectId(to),
    ]);
    return recordsOf(stdout);
  }

  /** The files a folder has in a commit and had not in another, those only moved left out. */
  async addedFiles(from: string, to: string, folder: string) {
    const { stdout } = await this.git([
      "diff",
      "--name-only",
      "--no-ext-diff",
      "--find-renames",
      "--diff-filter=A",
      "-z",
      objectId(from),
      objectId(to),
      "--",
      repoPath(folder),
    ]);
    return recordsOf(stdout);
  }

  /** The best commit two commits share, or null when their histories have none. */
  private async mergeBase(a: string, b: string) {
    const { stdout, exitCode } = await this.git(["merge-base", a, b], {
      accept: (code) => code === 1,
    });
    return exitCode === 1 ? null : objectId(stdout.toString().trim());
  }

  /**
   * The tree `source` merged into `target` would have, written in the repository, and the files in
   * conflict: `git merge-tree --write-tree` (git 2.38), which needs no checkout. Nothing points to
   * the tree: git forgets it in time.
   */
  private async mergeTree(target: string, source: string) {
    const { stdout, exitCode } = await this.git(
      ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", target, source],
      // 1: the merge has conflicts, the tree holds them marked.
      { accept: (code) => code === 1 },
    );
    const [tree, ...paths] = stdout.toString().split("\0");
    return {
      tree: objectId(tree!),
      conflicts: exitCode === 1 ? paths.filter(Boolean) : [],
    };
  }

  /** The commits of `source` that `target` lacks, the newest first: the first `limit`, and all. */
  private commitsBetween(source: string, target: string | null, limit: number) {
    return this.commitsOf(target === null ? [source] : [source, `^${target}`], limit);
  }

  /** The commits `range` selects, as `git log` takes it: the first `limit`, and all. */
  private async commitsOf(range: string[], limit: number) {
    const total = Number(
      (await this.git(["rev-list", "--count", ...range, "--"])).stdout.toString().trim(),
    );
    const { stdout } = await this.git([
      "log",
      "-z",
      `--max-count=${limit}`,
      "--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s",
      ...range,
      "--",
    ]);
    // Six fields a commit, each commit ended by a NUL too; a subject may be empty.
    const fields = stdout.toString().split("\0");
    if (fields.at(-1) === "") fields.pop();
    const items: ComparedCommit[] = [];
    for (let i = 0; i + 5 < fields.length; i += 6) {
      const [sha, parents, name, email, date, subject] = fields.slice(i, i + 6) as [
        string,
        string,
        string,
        string,
        string,
        string,
      ];
      items.push({
        sha,
        parents: parents === "" ? [] : parents.split(" "),
        author: { name, email },
        date: new Date(date).toISOString(),
        subject,
      });
    }
    return { total, items };
  }

  /**
   * The files the source changed or added that still hold the marks git puts where two changes
   * touch the same lines (an update of an extension that met a hand edit): both ends of a mark must
   * be there, so a line of a document that only looks like one does not count. Merged into the
   * target they would break its code (#1462). Binary files are skipped.
   */
  private async markedBetween(from: string, to: string) {
    const changed = await this.git([
      "diff-tree",
      "-r",
      "-z",
      "--name-only",
      "--diff-filter=AMRC",
      "--no-commit-id",
      from,
      to,
      "--",
    ]);
    const paths = new Set(changed.stdout.toString().split("\0").filter(Boolean));
    if (paths.size === 0) return [];
    // Exit 1 is "nothing found".
    const found = await this.git(
      ["grep", "-I", "-l", "-z", "--all-match", "-e", "^<<<<<<< ", "-e", "^>>>>>>> ", to, "--"],
      { accept: (code) => code === 1 },
    );
    const prefix = `${to}:`;
    return found.stdout
      .toString()
      .split("\0")
      .filter((entry) => entry.startsWith(prefix))
      .map((entry) => entry.slice(prefix.length))
      .filter((path) => paths.has(path))
      .sort();
  }

  /** The files `to` changed from `from`, renames found: the first `limit`, and how many. */
  private async filesBetween(from: string, to: string, limit: number) {
    const { stdout } = await this.git([
      "diff-tree",
      "-r",
      "-z",
      "-M",
      "--name-status",
      "--no-commit-id",
      from,
      to,
      "--",
    ]);
    const fields = stdout.toString().split("\0");
    const items: ComparedFile[] = [];
    let total = 0;
    for (let i = 0; i < fields.length && fields[i] !== "";) {
      const letter = fields[i++]!.slice(0, 1);
      // A rename (R100) or a copy (C) names where it was, then where it is.
      const from = letter === "R" || letter === "C" ? fields[i++]! : undefined;
      const path = fields[i++]!;
      total += 1;
      if (items.length >= limit) continue;
      if (letter === "R") items.push({ path, status: "renamed", from: from! });
      else if (letter === "A" || letter === "C") items.push({ path, status: "added" });
      else if (letter === "D") items.push({ path, status: "deleted" });
      else items.push({ path, status: "modified" });
    }
    return { total, items };
  }

  /**
   * The `migration.sql` files under `limits.folder` that `source` has and `target` lacks, with
   * their text: the first `limits.files`, by path, each read up to `limits.bytes` (null beyond,
   * or when not UTF-8).
   */
  private async migrationsBetween(
    source: string,
    target: string | null,
    limits: CompareLimits["migrations"],
  ): Promise<ComparedMigration[]> {
    if (target === null) return this.migrationsOf(source, limits);
    const folder = repoPath(limits.folder);
    const { stdout } = await this.git([
      "diff-tree",
      "-r",
      "-z",
      "--name-only",
      "--diff-filter=A",
      target,
      source,
      "--",
      folder,
    ]);
    return this.readMigrations(source, recordsOf(stdout), limits);
  }

  /**
   * The head of a branch, the paths of its migrations there, and their history: each
   * `snapshot.json`.
   */
  async snapshots(branch: string, limits: CompareLimits["migrations"]) {
    const head = await this.requireHead(branch);
    const paths = await this.pathsUnder(head, limits.folder);
    const files = await this.readMigrationFiles(head, paths, "snapshot.json", limits);
    return { head, paths, files };
  }

  /** The head of a branch and the `migration.sql` of every migration it has. */
  async migrationsOfBranch(branch: string, limits: CompareLimits["migrations"]) {
    const head = await this.requireHead(branch);
    return { head, migrations: await this.migrationsOf(head, limits) };
  }

  /** The `migration.sql` files a commit or a tree has, read as `migrationsBetween` reads them. */
  private async migrationsOf(tree: string, limits: CompareLimits["migrations"]) {
    return this.readMigrations(tree, await this.pathsUnder(tree, limits.folder), limits);
  }

  /** The text of the migrations among the paths git listed, in a commit or a tree. */
  private async readMigrations(
    tree: string,
    listed: string[],
    limits: CompareLimits["migrations"],
  ): Promise<ComparedMigration[]> {
    const files = await this.readMigrationFiles(tree, listed, "migration.sql", limits);
    return files.map(({ path, text }) => ({ path, sql: text }));
  }

  /** The text of one file of each migration, `name`, among the paths git listed. */
  private async readMigrationFiles(
    tree: string,
    listed: string[],
    name: "migration.sql" | "snapshot.json",
    limits: CompareLimits["migrations"],
  ) {
    const folder = repoPath(limits.folder);
    const paths = listed
      .filter((path) => {
        if (!path.startsWith(`${folder}/`)) return false;
        const [migration, file, ...deeper] = path.slice(folder.length + 1).split("/");
        return migration !== "" && file === name && deeper.length === 0;
      })
      .sort()
      .slice(0, limits.files);
    const texts = await this.readTexts(
      paths.map((path) => `${tree}:${path}`),
      limits.bytes,
    );
    return paths.map((path, index) => ({ path, text: texts[index] ?? null }));
  }
}

/** The records git lists, each ended by a NUL. */
const recordsOf = (output: Buffer) => output.toString().split("\0").filter(Boolean);

/** A record of `ls-tree` or `ls-files -s`: what git says of an entry, a tab, its path. */
function entryOf(record: string) {
  const tab = record.indexOf("\t");
  return { fields: record.slice(0, tab).split(/\s+/), path: record.slice(tab + 1) };
}

/** How many files in conflict have their texts read at a time. */
const CONFLICT_BATCH = 20;

/** A text a person reads: git calls binary what has a NUL. */
const isText = (text: string | null | undefined) =>
  typeof text === "string" && !text.includes("\0");

/**
 * The conflicts one choice settles: one path, as either branch has it or as a text. Of the others
 * (a folder in place of a file, a file renamed twice), git makes several paths of one conflict.
 */
const SETTLED = new Set([
  "CONFLICT (contents)",
  "CONFLICT (binary)",
  "CONFLICT (modify/delete)",
  "CONFLICT (rename/delete)",
]);

/** A file, and not a link nor a submodule. */
const FILE_MODES = new Set(["100644", "100755"]);

type Side = { mode: string; blob: string };
type Unmerged = {
  path: string;
  base: Side | undefined;
  source: Side | undefined;
  target: Side | undefined;
  settles: boolean;
};

/**
 * What `git merge-tree -z --messages` says: the tree, with the conflicts marked in it; the entries
 * left unmerged, `<mode> <blob> <stage>\t<path>`; an empty field; then the messages, each the number
 * of its paths, the paths, its kind and its text.
 */
function unmergedOf(output: string) {
  const fields = output.split("\0");
  const tree = objectId(fields[0]!);
  const files = new Map<string, Unmerged>();
  let at = 1;
  for (; at < fields.length && fields[at] !== ""; at++) {
    const [, mode, blob, stage, path] = /^(\d+) ([0-9a-f]+) ([123])\t([\s\S]+)$/.exec(fields[at]!)!;
    const file = files.get(path!) ?? {
      path: path!,
      base: undefined,
      source: undefined,
      target: undefined,
      settles: true,
    };
    const side = { mode: mode!, blob: blob! };
    if (stage === "1") file.base = side;
    else if (stage === "2") file.target = side;
    else file.source = side;
    if (!FILE_MODES.has(mode!)) file.settles = false;
    files.set(path!, file);
  }
  for (at += 1; at < fields.length && fields[at] !== "";) {
    const count = Number(fields[at]);
    const paths = fields.slice(at + 1, at + 1 + count);
    const kind = fields[at + 1 + count]!;
    if (kind.startsWith("CONFLICT") && !SETTLED.has(kind)) {
      for (const path of paths) {
        const file = files.get(path);
        if (file) file.settles = false;
      }
    }
    at += count + 3;
  }
  return { tree, files: [...files.values()] };
}

/** The arguments of `git log` that leave out what any branch but `name` has. */
function notIn(name: string) {
  return ["--not", `--exclude=${name}`, "--branches", "--not"];
}

/** What `git cat-file --batch-command` says of an object: `info <object>` and its answer. */
const OBJECT_INFO = /^([0-9a-f]{40}) (\S+) (\d+)$/;

/**
 * Whether `git cat-file` answers that the repository has no object there: nothing has that name,
 * or it is a submodule, whose commit is in another repository. A recent git (2.56) tells the
 * second from the first, with `<commit> submodule`; an older one calls both missing.
 */
const hasNoObject = (answer: string) => / (?:missing|submodule)$/.test(answer);

/**
 * Asks `git cat-file --batch-command` the id, type and size of an object; null when the repository
 * has none by that name. The name holds no line break: `repoPath` and `branchName` refuse them.
 */
async function objectInfo(git: Conversation, name: string) {
  git.write(`info ${name}\n`);
  const answer = await git.line();
  const match = OBJECT_INFO.exec(answer);
  if (match) return { sha: match[1]!, type: match[2]!, size: Number(match[3]) };
  if (hasNoObject(answer)) return null;
  throw new Error(`git cat-file answered ${JSON.stringify(answer)} for ${name}`);
}

/** The options every git command of a repository gets: no hook, ever. */
export function gitPrefix(dir: string) {
  // Maintenance detached from its command would be stopped at the end of the job, its locks left.
  return [
    `--git-dir=${dir}`,
    "-c",
    `core.hooksPath=${GIT_DEV_NULL}`,
    "-c",
    "gc.autoDetach=false",
    "-c",
    "maintenance.autoDetach=false",
    // What the project's user reads, by its group, and no one else.
    "-c",
    "core.sharedRepository=0640",
  ];
}

/** `items` in groups of at most `length` characters in all, one item at least each. */
function groupsOf(items: readonly string[], length: number) {
  const groups: string[][] = [];
  let size = Infinity;
  for (const item of items) {
    if (size + item.length + 1 > length) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(item);
    size += item.length + 1;
  }
  return groups;
}
