/** What a check says is wrong: the file, where in it, and a sentence. */
export type CheckProblem = { file: string; path?: string; message: string };

/** The project a check reads, from its root: it reads, it never writes. */
export type CheckProject = {
  /** The text of a file by its path from the root of the project, `undefined` when there is none. */
  read(path: string): Promise<string | undefined>;
  /** The paths of the files whose path starts with `prefix`, in order. */
  list(prefix: string): Promise<string[]>;
};

export type CheckDefinition = {
  /** Says what it checks, for the log of the executor. */
  name: string;
  run(project: CheckProject): CheckProblem[] | Promise<CheckProblem[]>;
};
export type ExtensionCheck = CheckDefinition & { kind: "check" };

/**
 * A check of the rules the extension keeps in the project (`*.check.ts`). The tool never runs it:
 * the executor does, with the code of the project and a time limit, and the problems it returns are
 * shown with the others of the project (ADR 0092).
 */
export function defineCheck(definition: CheckDefinition): ExtensionCheck {
  return { kind: "check", ...definition };
}
