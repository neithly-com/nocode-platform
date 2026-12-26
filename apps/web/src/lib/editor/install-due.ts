import type { LanguageServerStatus } from "#src/lib/editor/language-server";

/**
 * The files whose drafts change what an install brings: a package added to a `package.json`, a
 * new workspace. Nothing installs a draft, only a commit does (the checks start with the install),
 * so until then the packages they name are not in the folder TypeScript reads (H1).
 */
const INSTALL_FILES = /(?:^|\/)(?:package\.json|pnpm-workspace\.yaml|pnpm-lock\.yaml)$/;

/**
 * TypeScript 2307 for a package: a bare name (`drizzle-orm`, `@repo/workflow`), which is what a
 * missing install looks like. A relative path (`./tables/x`) or a `#src/…` import is a file of the
 * project, no install brings it: a typo in one stays counted.
 */
export const isMissingModule = (message: string) => {
  const name = /^Cannot find module '([^']+)'/.exec(message)?.[1];
  return name !== undefined && !/^[./#]/.test(name);
};

/**
 * Whether an install is still due for what TypeScript reads: the server says its packages are not
 * installed (or being, or that the install failed), or a draft changes the packages of the branch.
 * Meanwhile « Cannot find module » says only that: it is no mistake of the code, and counting it
 * showed 90 to 209 errors on a project the checks pass (H1). Any other error stays counted, and
 * so does this one once nothing is due: a real unknown module is still shown.
 */
export function installDue(
  status: LanguageServerStatus,
  drafts: readonly { path: string; kind: string }[],
  /**
   * A job of the branch is installing it: the server running was started before, and keeps
   * answering « Cannot find module » for what the install brings until the page connects again.
   */
  installRunning = false,
) {
  return (
    installRunning ||
    status === "not-installed" ||
    status === "installing" ||
    status === "install-failed" ||
    drafts.some((draft) => draft.kind !== "deleted" && INSTALL_FILES.test(draft.path))
  );
}

/**
 * What is counted of the errors of a file: all of them, or all but the unresolved modules, and an
 * error said twice at one line (a mistake TypeScript finds at two columns, or that the linter says
 * again) once. The list of the problems of the branch folds those the same way, so the top bar,
 * the bottom bar and the explorer give one count for the same faults.
 */
export function countable<T extends { message: string; line?: number }>(
  errors: readonly T[],
  due: boolean,
): T[] {
  const seen = new Set<string>();
  return errors.filter((error) => {
    if (due && isMissingModule(error.message)) return false;
    const key = `${error.line ?? ""}\u0000${error.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * A `tsconfig*.json`: what TypeScript reads to know how a folder is made. Not `package.json`: one
 * drafted alone (a package added to an application that exists) leaves the rest as it was read.
 */
const CONFIG_FILES = /(?:^|\/)tsconfig[^/]*\.json$/;

/**
 * Whether TypeScript reads a file without the configuration of its folder (H1). Nothing sends a
 * draft of `tsconfig` to it, it reads the committed ones: a file under a configuration that is
 * still a new draft (a new project, a new application) is checked with none, so « #src » paths,
 * Node types and decorators all fail, with errors no code has. Only `added` counts: a draft is
 * `added`, `modified` or `deleted` (no rename), and a modified one has a committed one to read.
 */
export function unreadConfig(path: string, drafts: readonly { path: string; kind: string }[]) {
  return drafts.some((draft) => {
    if (draft.kind !== "added" || !CONFIG_FILES.test(draft.path)) return false;
    const folder = draft.path.slice(0, Math.max(0, draft.path.lastIndexOf("/")));
    return folder === "" || path.startsWith(`${folder}/`);
  });
}

/**
 * Whether the errors of a file are left out entirely: the packages are not installed (or are being
 * installed), or its configuration is a draft TypeScript does not read. Whatever it says then is
 * what the missing install or configuration causes, not the code. Once both are there, every error
 * is counted, and drawn.
 */
export function silenced(
  path: string,
  status: LanguageServerStatus,
  drafts: readonly { path: string; kind: string }[],
  installRunning = false,
) {
  return (
    installRunning ||
    status === "not-installed" ||
    status === "installing" ||
    status === "install-failed" ||
    unreadConfig(path, drafts)
  );
}
