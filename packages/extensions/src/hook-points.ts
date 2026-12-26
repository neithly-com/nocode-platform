import { APP_KINDS, type HookPoint, hookPoint, PROJECT_HOOK_POINTS } from "./index";
import type { Lock } from "./lock";
import type { Plan, PlanOperation } from "./plan";

/**
 * The operations that link nothing: they copy files, or fill a list of the project, or are run
 * by the executor with the checks of the project, never by an application (a check).
 */
const UNLINKED = ["files", "dependency", "env", "check"] as const;
type Linked = Exclude<PlanOperation, { op: (typeof UNLINKED)[number] }>;

const isLinked = (operation: PlanOperation): operation is Linked =>
  !(UNLINKED as readonly string[]).includes(operation.op);

const takes = (point: HookPoint, operation: Linked) =>
  point.operation === operation.op &&
  (operation.op !== "provider" || point.provider === operation.kind) &&
  (operation.op !== "hook" || point.id === operation.at);

/** An operation as its author knows it. */
function named(operation: Linked) {
  if (operation.op === "hook") return `the hook ${operation.at}`;
  if (operation.op === "provider") return `a provider of the kind ${operation.kind}`;
  if (operation.op === "call") return `the call of the workflow ${operation.workflow}`;
  return `the ${operation.op} ${operation.file}`;
}

/**
 * What a plan would plug where an application of `kind` has no hook point (ADR 0076), one line each:
 * an operation is applied or refused, never ignored. `where` names the application in the message.
 */
export function missingHookPoints(plan: Plan, kind: string, where: string): string[] {
  const points = [
    ...PROJECT_HOOK_POINTS,
    ...(APP_KINDS.find((each) => each.id === kind)?.hookPoints ?? []),
  ];
  const problems = plan.operations.flatMap((operation) => {
    if (!isLinked(operation) || points.some((point) => takes(point, operation))) return [];
    // The preview and the permissions need what that operation says, as the path of a route.
    const own =
      operation.op === "hook" ? points.find((point) => point.id === operation.at) : undefined;
    return [
      own
        ? `${own.id} takes a ${own.operation}, not a hook`
        : `${where} has no hook point for ${named(operation)}`,
    ];
  });
  return [...new Set(problems)];
}

/** A hook point an extension plugs into, and the extensions there before and after it, by key. */
export type PluggedHook = { at: string; before: string[]; after: string[] };

const RANK = { first: 0, last: 2 };

/**
 * The hook points the extension `key` plugs into, once each, with the other extensions of its
 * applications at the same point: those that run before it, then after it. The order is that of
 * the runtime (`hooksAt` of the SDK): what each hook asks, then the keys.
 */
export function pluggedHooks(lock: Lock, key: string): PluggedHook[] {
  const own = lock.extensions[key];
  const hooks = Object.entries(lock.extensions)
    .filter(([, locked]) => locked.apps.some((app) => own?.apps.includes(app)))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([of, locked]) => (locked.hooks ?? []).map((hook) => ({ of, ...hook })));
  const points = new Set((own?.hooks ?? []).map((hook) => hook.at));
  return [...points].map((at) => {
    const there = hooks
      .filter((hook) => hook.at === at)
      .sort((a, b) => (a.order ? RANK[a.order] : 1) - (b.order ? RANK[b.order] : 1))
      .map((hook) => hook.of);
    const others = (keys: string[]) => [...new Set(keys.filter((of) => of !== key))];
    const place = there.indexOf(key);
    return { at, before: others(there.slice(0, place)), after: others(there.slice(place)) };
  });
}

/** What the files of a plan that hook into the framework need of the project to be built. */
export function hookNeeds(plan: Plan) {
  const points = plan.operations.flatMap((each) =>
    each.op === "hook" ? (hookPoint(each.at) ?? []) : [],
  );
  return {
    dependencies: [...new Set(points.flatMap((point) => point.dependencies ?? []))],
    tsconfig: points.find((point) => point.tsconfig !== undefined)?.tsconfig,
  };
}
