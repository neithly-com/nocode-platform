import { defineCheck, type ExtensionCheck, type CheckProblem } from "./define-check";

/** What a check is given: what it reads of the project, and the way to say what is wrong. */
export type CheckContext = {
  /** The text of a file by its path from the root of the project, `undefined` when there is none. */
  read: (path: string) => Promise<string | undefined>;
  /** The paths of the files whose path starts with `prefix`, in order. */
  list: (prefix: string) => Promise<string[]>;
  /** Says what is wrong in `file`, and where in it (`path`) when it can. */
  problem: (file: string, message: string, path?: string) => void;
};

/**
 * A check of the rules the extension keeps in the project (`*.check.ts`):
 * `check("Rules point to existing roles", async ({ read, problem }) => { … })`. It reads, never
 * writes, and says each fault with `problem`. It makes what `defineCheck` makes; the executor runs it.
 */
export function check(
  name: string,
  handler: (context: CheckContext) => Promise<void> | void,
): ExtensionCheck {
  return defineCheck({
    name,
    run: async (project) => {
      const problems: CheckProblem[] = [];
      await handler({
        read: (path) => project.read(path),
        list: (prefix) => project.list(prefix),
        problem: (file, message, path) =>
          problems.push({ file, message, ...(path === undefined ? {} : { path }) }),
      });
      return problems;
    },
  });
}
