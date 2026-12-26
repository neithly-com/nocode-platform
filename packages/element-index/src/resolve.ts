import { placeOf, placesOf, withoutExtension } from "./places";
import type {
  IndexedWorkflow,
  NodeCall,
  OutlineNode,
  Reference,
  StepAction,
  StepInputs,
  StepParameter,
} from "./types";
import { waitKey, walkOutline } from "./workflow";

/** What resolving needs of an element: the index of a branch, or what the API gives of it. */
export interface KnownElement {
  kind: string;
  path: string;
  declaredAs?: string;
  name?: string;
  slug?: string;
  /** A function's steps: the parameters of each name what a call gives it. */
  steps?: readonly { method: string; parameters?: readonly StepParameter[] }[];
  /** A table's columns, the secret ones marked: a route uses none of them. */
  columns?: readonly { name: string; private?: true | undefined }[];
  /** A node's: its extension, and the function each application calls it by. */
  extension?: string;
  calledAs?: readonly { app: string; object: string; function: string }[];
  /** An event of an extension: the constant each application has for it. */
  constants?: readonly { app: string; name: string }[];
}

/** The node a typed call runs in the application of the file at `path`; the others say it. */
function namedNode(path: string, call: NodeCall, elements: readonly KnownElement[]): NodeCall {
  const { calls } = call;
  if (!calls) return call;
  const app = /^apps\/([^/]+)\//.exec(path)?.[1];
  const node = elements.find((element) =>
    element.calledAs?.some(
      (each) =>
        each.app === app && each.object === calls.object && each.function === calls.function,
    ),
  );
  if (node?.extension === undefined || node.slug === undefined) return call;
  return { ...call, extension: node.extension, node: node.slug };
}

/**
 * What a call gives a step of a function, under the parameters of its method, which is in the
 * function's own file: each argument named, and a parameter the call leaves out shown empty.
 * As it is when they are written as code, or when the method takes a rest parameter.
 */
function namedInputs(
  inputs: StepInputs | undefined,
  parameters: readonly StepParameter[] | undefined,
): StepInputs | undefined {
  if (!parameters || (inputs && "code" in inputs)) return inputs;
  const values = inputs?.values ?? [];
  const count = Math.max(values.length, parameters.length);
  if (count === 0) return inputs;
  return {
    values: Array.from({ length: count }, (_, index) => ({
      ...parameters[index],
      ...values[index],
    })),
  };
}

/**
 * The table a file names (`ordersTable`, imported from `@repo/db`): the one at the place its
 * import resolves to, or, imported from a whole package, the only one of that package that
 * exports that name.
 */
export function tableOf<Element extends KnownElement>(
  path: string,
  reference: Reference,
  elements: readonly Element[],
): Element | undefined {
  const tables = elements.filter(
    (element) => element.kind === "table" && element.declaredAs === reference.local,
  );
  const place = placeOf(path, reference);
  const exact = tables.find(
    (table) => `${withoutExtension(table.path)}#${reference.local}` === place,
  );
  if (exact) return exact;
  const whole = reference.from === undefined ? null : /^@repo\/([^/]+)$/.exec(reference.from);
  const inPackage = whole
    ? tables.filter((table) => table.path.startsWith(`packages/${whole[1]}/`))
    : [];
  return inPackage.length === 1 ? inPackage[0] : undefined;
}

/** The elements of a kind, by where their class or their constant stands (`placeOf`). */
const byPlace = (elements: readonly KnownElement[], kind: string) =>
  new Map<string, KnownElement>(
    elements.flatMap((element) =>
      element.kind === kind ? placesOf(element).map((place) => [place, element] as const) : [],
    ),
  );

/** What gives the name of an event the file at `path` reads by its definition. */
export function eventNamer(path: string, elements: readonly KnownElement[]) {
  const events = byPlace(elements, "event");
  return (reference: Reference | undefined) =>
    reference ? events.get(placeOf(path, reference))?.name : undefined;
}

/**
 * Names in the outline of a workflow what only the project knows (ADR 0023): the events given by
 * their definition (`waitFor(orderDelivered, …)`, or in its decorator), the slug of a function
 * whose step it calls (`this.invoices.send(…)` is under `invoices.send`), the table of a database
 * step, and the node a step runs (`BasicAuth.hashPassword(…)`). The workflow given is left as it is.
 */
export function resolveWorkflow<Workflow extends IndexedWorkflow>(
  workflow: Workflow,
  elements: readonly KnownElement[],
): Workflow {
  const functions = byPlace(elements, "function");
  const eventOf = eventNamer(workflow.path, elements);

  const resolve = (nodes: OutlineNode[]): OutlineNode[] =>
    nodes.map((node): OutlineNode => {
      switch (node.kind) {
        case "emit": {
          const event = node.event ?? eventOf(node.reference);
          return event === undefined ? node : { ...node, event };
        }
        case "wait": {
          const event = node.event ?? eventOf(node.reference);
          if (event === undefined || node.reference === undefined) return node;
          // Its key was the name of the variable until now: `wait:orderDelivered`.
          const guessed = waitKey(node.reference.local);
          return {
            ...node,
            event,
            key: node.key.replace(guessed, waitKey(event)),
            fullKey: node.fullKey.replace(guessed, waitKey(event)),
          };
        }
        case "step": {
          const named = (node.emitReferences ?? []).flatMap((reference) => {
            const event = eventOf(reference);
            return event === undefined ? [] : [event];
          });
          const emits = [...new Set([...(node.emits ?? []), ...named])];
          const called = node.calls
            ? functions.get(placeOf(workflow.path, node.calls.reference))
            : undefined;
          const slug = called?.slug;
          const inputs = node.calls
            ? namedInputs(
                node.inputs,
                called?.steps?.find((step) => step.method === node.calls?.method)?.parameters,
              )
            : node.inputs;
          const asWritten = node.calls ? `${node.calls.field}.${node.calls.method}` : undefined;
          const tableName = node.database
            ? tableOf(workflow.path, node.database.table, elements)?.name
            : undefined;
          // Its actions say their tables and events as its row does (P11).
          const actions = node.actions?.map((action): StepAction => {
            if (action.kind === "emit") {
              const event = action.event ?? eventOf(action.reference);
              return event === undefined ? action : { ...action, event };
            }
            if (action.kind !== "database") return action;
            const name = tableOf(workflow.path, action.database.table, elements)?.name;
            return name === undefined
              ? action
              : { ...action, database: { ...action.database, tableName: name } };
          });
          return {
            ...node,
            ...(emits.length > 0 ? { emits } : {}),
            ...(node.database && tableName !== undefined
              ? { database: { ...node.database, tableName } }
              : {}),
            ...(actions ? { actions } : {}),
            ...(node.node ? { node: namedNode(workflow.path, node.node, elements) } : {}),
            ...(inputs ? { inputs } : {}),
            ...(slug !== undefined && asWritten !== undefined
              ? {
                  fullKey: node.fullKey.replace(asWritten, `${slug}.${node.calls?.method}`),
                  detail: slug,
                }
              : {}),
            undo: resolve(node.undo),
          };
        }
        case "try":
          return {
            ...node,
            try: resolve(node.try),
            catch: resolve(node.catch),
            finally: resolve(node.finally),
          };
        case "if":
          return {
            ...node,
            checks: resolve(node.checks),
            whenTrue: resolve(node.whenTrue),
            whenFalse: resolve(node.whenFalse),
          };
        case "for":
          return { ...node, body: resolve(node.body) };
        case "switch":
          return { ...node, cases: node.cases.map((one) => ({ ...one, body: resolve(one.body) })) };
        case "group":
        case "transaction":
          return { ...node, body: resolve(node.body) };
        default:
          return node;
      }
    });

  const outline = resolve(workflow.outline);
  // `orderPaidEvent.name`: a draft the branch does not know yet is named all the same.
  const { trigger } = workflow;
  const triggered =
    trigger.type === "event" && trigger.event === undefined
      ? eventOf(trigger.reference)
      : undefined;
  const emits = new Set(workflow.emits);
  const waits = new Set(workflow.waits);
  walkOutline(outline, (node) => {
    if (node.kind === "emit" && node.event) emits.add(node.event);
    if (node.kind === "step") for (const event of node.emits ?? []) emits.add(event);
    if (node.kind === "wait" && node.event) waits.add(node.event);
  });
  return {
    ...workflow,
    ...(triggered === undefined ? {} : { trigger: { ...trigger, event: triggered } }),
    outline,
    declared: declaredNamed(workflow.declared, eventOf),
    emits: [...emits],
    waits: [...waits],
  };
}

/** What a decorator declares, its references named; a list with one it cannot name is not all known. */
function declaredNamed(
  declared: IndexedWorkflow["declared"],
  eventOf: (reference: Reference) => string | undefined,
): IndexedWorkflow["declared"] {
  const { emitReferences = [], waitReferences = [] } = declared;
  if (emitReferences.length + waitReferences.length === 0) return declared;
  const named = (names: readonly string[], references: readonly Reference[]) => {
    const found = references.map(eventOf);
    return {
      names: [...new Set([...names, ...found.filter((name) => name !== undefined)])],
      whole: !found.includes(undefined),
    };
  };
  const emits = named(declared.emits, emitReferences);
  const waits = named(declared.waits, waitReferences);
  const inCode = new Set(declared.inCode);
  if (!emits.whole) inCode.add("emits");
  if (!waits.whole) inCode.add("waits");
  return {
    ...declared,
    emits: emits.names,
    waits: waits.names,
    ...(inCode.size > 0 ? { inCode: [...inCode] } : {}),
  };
}
