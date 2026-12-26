import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** How far back the version before is looked for: a manifest changes a few times by version. */
const MAX_COMMITS = 100;

/**
 * The version of an extension before the one in `folder`, read from the git history of its
 * manifest: its plans, and the tables they name. Undefined with no git, or no other version there.
 */
export async function previousVersion(folder: string, version: unknown) {
  const git = async (...args: string[]) =>
    (await run("git", args, { cwd: folder, maxBuffer: 32 * 1024 * 1024 })).stdout;
  try {
    const log = await git(
      "log",
      `--max-count=${MAX_COMMITS}`,
      "--format=%H",
      "--",
      "extension.json",
    );
    for (const commit of log.split("\n").filter((line) => line !== "")) {
      const show = (path: string) => git("show", `${commit}:./${path}`);
      let before: unknown;
      try {
        before = (JSON.parse(await show("extension.json")) as { version?: unknown }).version;
      } catch {
        // Deleted there, or not JSON: an older one may be.
        continue;
      }
      if (typeof before !== "string" || before === version) continue;
      const listed = await git("ls-tree", "-r", "-z", "--name-only", commit, "--", ".");
      const read = listed
        .split("\0")
        .filter((path) => /^plans\/[^/]+\.json$/.test(path) || path.endsWith(".table.ts"));
      const files = await Promise.all(read.map(async (path) => [path, await show(path)] as const));
      return { version: before, files: Object.fromEntries(files) };
    }
  } catch {
    // No git on this machine, or a folder it does not follow: there is no version to compare with.
  }
  return undefined;
}

/** Whether git holds a part of the history only: the version before may be in the rest. */
export async function isShallow(folder: string) {
  try {
    const { stdout } = await run("git", ["rev-parse", "--is-shallow-repository"], { cwd: folder });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}
