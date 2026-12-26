import { EVENTS_POINT, eventName } from "./event-files";
import { engineVersion, type Extension, toolEngine } from "./extension";
import { hookPoint } from "./index";
import type { Plan } from "./plan";
import { ANSWERS_POINT } from "./services";

/**
 * What a plan does that its manifest did not announce (E7), one line each. The permissions are
 * what the person reads before adding a module: a plan that does more than they say is refused
 * where it is read, at the import and at the add, not only by `extension check`, which an author
 * who means harm does not run.
 */
export function permissionProblems(plan: Plan, extension: Extension, path: string): string[] {
  const { permissions = {}, engines } = extension as {
    permissions?: {
      tables?: string[];
      routes?: string[];
      env?: string[];
      hooks?: string[];
      events?: string[];
      asks?: string[];
      answers?: string[];
    };
    engines?: Parameters<typeof toolEngine>[0];
  };
  const problems: string[] = [];
  for (const operation of plan.operations) {
    const [list, name] =
      operation.op === "table"
        ? (["tables", operation.name] as const)
        : operation.op === "route"
          ? (["routes", `${operation.method} ${operation.path}`] as const)
          : operation.op === "env"
            ? (["env", operation.name] as const)
            : operation.op === "hook"
              ? (["hooks", operation.at] as const)
              : operation.op === "event"
                ? (["events", eventName(operation.file)] as const)
                : operation.op === "ask" || operation.op === "answer"
                  ? ([`${operation.op}s`, operation.service] as const)
                  : [undefined, undefined];
    if (list && !(permissions[list] ?? []).includes(name)) {
      problems.push(`extension.json: permissions.${list} does not name ${name}, which ${path} has`);
    }
    // An older tool has no such point: it must not offer the extension.
    const point =
      operation.op === "hook"
        ? operation.at
        : operation.op === "event"
          ? EVENTS_POINT
          : operation.op === "ask" || operation.op === "answer"
            ? ANSWERS_POINT
            : undefined;
    const since = point === undefined ? undefined : hookPoint(point)?.since;
    const engine = toolEngine(engines);
    if (since !== undefined && (engine === undefined || engineVersion(engine) < since)) {
      problems.push(
        `extension.json: engines["neithly-studio"] has to be >=${since} or later, the first version with ${point}`,
      );
    }
  }
  return [...new Set(problems)];
}
