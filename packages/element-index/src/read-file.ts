import type { SyntaxNode } from "@lezer/common";

import {
  inRouteTransactions,
  serviceCallsInRouteTransactions,
  usersWritten,
} from "./caller-checks";
import { takesCaller } from "./caller-type";
import { blockCalls, callsHttp, checkClass, checkDefinedRun, nodeCallsIn } from "./checks";
import { decidedWrites } from "./decided-writes";
import { runFollows } from "./event-schema";
import { readPermissionUses, type PermissionUseKind } from "./permission-uses";
import { withoutExtension } from "./places";
import {
  CONTROLLER_FILE,
  hasUnreadRoute,
  readRouteFlows,
  readRoutes,
  SERVICE_FILE,
} from "./routes";
import { said } from "./say";
import { fieldsOf, shapeOf } from "./schema-fields";
import {
  argumentsOf,
  children,
  findAll,
  importedBy,
  initializerOf,
  type Source,
  sourceOf,
} from "./syntax";
import { constraintsOfColumn, readChecks, readIndexes } from "./table-checks";
import { docAbove, docOf } from "./table-doc";
import type {
  EmptyAnswer,
  CodeFlow,
  ElementKind,
  FunctionStep,
  HttpMethods,
  IndexedElement,
  EventConstant,
  IndexedEvent,
  IndexedFile,
  IndexedModule,
  IndexedNode,
  IndexedTable,
  IndexedWorkflow,
  NodeFunction,
  OutlineNode,
  Problem,
  TableColumn,
  WorkflowCodeSetting,
} from "./types";
import {
  asCodeOf,
  calleeOf,
  type ClassInfo,
  eventNamed,
  outlineOf,
  parametersOf,
  type StepMethod,
  triggerOf,
  walkOutline,
} from "./workflow";

/** What a file's suffix says it holds (ADR 0020). */
export function kindOfPath(path: string): ElementKind | "module" | undefined {
  const match = /\.(workflow|function|event|table|module|node)\.ts$/.exec(path);
  return match?.[1] as ElementKind | "module" | undefined;
}

/** The names a file imports: `{ orderCreatedEvent: "#src/orders/order-created.event" }`. */
export function importsOf(source: Source) {
  const imports: Record<string, string> = {};
  for (const declaration of source.top.getChildren("ImportDeclaration")) {
    const from = source.string(declaration.getChild("String"));
    if (from === undefined) continue;
    for (const name of importedBy(declaration)) imports[source.of(name)] = from;
  }
  return imports;
}

/** A top-level `export const x = …` or `const x = …`: its name and its value. */
export function constants(source: Source) {
  const found: { name: string; value: SyntaxNode; node: SyntaxNode }[] = [];
  for (const node of children(source.top)) {
    const declaration =
      node.name === "ExportDeclaration"
        ? node.getChild("VariableDeclaration")
        : node.name === "VariableDeclaration"
          ? node
          : null;
    const name = declaration?.getChild("VariableDefinition");
    const value = declaration ? initializerOf(declaration) : null;
    if (declaration && name && value) found.push({ name: source.of(name), value, node });
  }
  return found;
}

/**
 * The classes of a file with the decorators before them. A decorator before `export class` is not
 * in the class for the parser: it stands on its own just before, and is joined to the next class.
 */
export function classes(source: Source) {
  const found: {
    name?: string;
    decorators: SyntaxNode[];
    node: SyntaxNode;
    body: SyntaxNode | null;
  }[] = [];
  let pending: SyntaxNode[] = [];
  for (const node of children(source.top)) {
    const declaration =
      node.name === "ExportDeclaration"
        ? node.getChild("ClassDeclaration")
        : node.name === "ClassDeclaration"
          ? node
          : null;
    if (!declaration) {
      pending = [];
      continue;
    }
    const decorators = [...pending, ...declaration.getChildren("Decorator")];
    const name = declaration.getChild("VariableDefinition");
    const body = declaration.getChild("ClassBody");
    if (!name && !body) {
      // Only decorators: they belong to the class that follows.
      pending = decorators;
      continue;
    }
    pending = [];
    found.push({ ...(name ? { name: source.of(name) } : {}), decorators, node: declaration, body });
  }
  return found;
}

/**
 * `@Name({ … })`: the settings of the decorator called `name`, if the class has it, and the
 * object it is given.
 */
export function decoratorSettings(decorators: SyntaxNode[], name: string, source: Source) {
  for (const decorator of decorators) {
    const call = decorator.getChild("CallExpression");
    const callee = call?.firstChild;
    if (call && callee?.name === "VariableName" && source.of(callee) === name) {
      const object = argumentsOf(call)[0];
      return { settings: source.properties(object), object, node: decorator, call };
    }
  }
  return undefined;
}

/**
 * Where an object of settings says one: the value after its `:`; or its whole property when the
 * reader cannot read it there (a shorthand `{ name }`, a method), or the last spread or computed
 * key that may give it (`...defaults`, `[key]: …`): one written after it, or any when the object
 * does not write it. Undefined when the object neither writes it nor has a spread or a computed key.
 */
export function settingOf(source: Source, object: SyntaxNode | null | undefined, key: string) {
  if (object?.name !== "ObjectExpression") return undefined;
  let found: SyntaxNode | undefined;
  for (const property of object.getChildren("Property")) {
    const first = property.firstChild?.name;
    if (first === "Spread" || first === "[") {
      found = property;
      continue;
    }
    const entry = source.entry(property);
    if (entry?.key === key) found = entry.colon && entry.value ? entry.value : property;
  }
  return found;
}

/**
 * Whether a spread or a computed key written before the property of `key` may give it once that
 * property is taken off (`...defaults, rollbackOnFailure: false`).
 */
export function givenBefore(source: Source, object: SyntaxNode, key: string) {
  for (const property of object.getChildren("Property")) {
    const first = property.firstChild?.name;
    if (first === "Spread" || first === "[") return true;
    if (source.entry(property)?.key === key) return false;
  }
  return false;
}

/**
 * The event that starts a workflow, as its settings write it: `trigger.event`, either the name
 * of an event's definition (`old.name`) or a string; and `input`, the local name of the event
 * whose schema its input is (`input: old.schema`), when that is the event of its trigger (a
 * string names it by its schema alone). Undefined when `trigger.event` is written otherwise, or
 * when a spread or a computed key after `trigger` or `event` may give them; its input undefined
 * when one after `input` may give it ({@link settingOf}).
 */
export function startingEvent(source: Source, object: SyntaxNode | null | undefined) {
  const trigger = settingOf(source, object, "trigger");
  const node =
    trigger?.name === "ObjectExpression" ? settingOf(source, trigger, "event") : undefined;
  // A whole property is neither a path nor a string: the event is not read.
  const path = source.path(node);
  const named = path?.length === 2 && path[1] === "name" ? path[0] : undefined;
  if (!node || (named === undefined && source.string(node) === undefined)) return undefined;
  const input = source.path(settingOf(source, object, "input"));
  const schema = input?.length === 2 && input[1] === "schema" ? input[0] : undefined;
  return { node, named, input: named === undefined || named === schema ? schema : undefined };
}

/**
 * The steps written as methods of a class, and the fields its constructor injects with their type
 * (ADR 0023): `private readonly invoices: Invoices`, imported from where it says.
 */
export function classInfoOf(
  body: SyntaxNode | null,
  source: Source,
  imports: Record<string, string>,
): ClassInfo {
  const steps = new Map<string, StepMethod>();
  const methods = new Map<string, SyntaxNode>();
  const fields = new Map<string, { local: string; from?: string }>();
  for (const method of body?.getChildren("MethodDeclaration") ?? []) {
    const nameNode = method.getChild("PropertyDefinition");
    if (!nameNode) continue;
    const name = source.of(nameNode);
    if (name === "constructor") {
      let injected = false;
      for (const parameter of children(method.getChild("ParamList") ?? method)) {
        if (parameter.name === "Privacy" || parameter.name === "readonly") injected = true;
        if (parameter.name !== "VariableDefinition") continue;
        const type =
          parameter.nextSibling?.name === "TypeAnnotation"
            ? parameter.nextSibling.getChild("TypeName")
            : null;
        if (injected && type) {
          const local = source.of(type);
          fields.set(source.of(parameter), {
            local,
            ...(imports[local] === undefined ? {} : { from: imports[local] }),
          });
        }
        injected = false;
      }
      continue;
    }
    methods.set(name, method);
    const step = decoratorSettings(method.getChildren("Decorator"), "Step", source);
    if (step && method.getChild("static") === null) {
      steps.set(name, {
        name,
        node: method,
        decorator: step.call,
        settings: step.settings,
        body: method.getChild("Block"),
      });
    }
  }
  return { steps, fields, methods };
}

/** The method `run` of a class. */
function runMethod(body: SyntaxNode | null, source: Source) {
  return body?.getChildren("MethodDeclaration").find((method) => {
    const name = method.getChild("PropertyDefinition");
    return name !== null && source.of(name) === "run";
  });
}

/** What an HTTP workflow answers when no `return` of `run` gives anything. */
function emptyAnswerOf(run: SyntaxNode, source: Source): EmptyAnswer | undefined {
  const body = run.getChild("Block");
  if (!body || /\breturn\s+[^\s;}]/.test(source.of(body))) return undefined;
  // Nothing is added after a last statement that leaves `run`: a Return there would not be reached.
  let node = body.lastChild?.prevSibling;
  while (node?.name.endsWith("Comment")) node = node.prevSibling;
  const last = source.of(node ?? body);
  if (last.startsWith("throw")) return undefined;
  if (last.startsWith("return")) return {};
  // The last result `run` itself keeps of a step: what it most likely means to give back.
  let give: string | undefined;
  for (let child = body.firstChild; child; child = child.nextSibling) {
    give = /^const (\w+) = await this\./.exec(source.of(child))?.[1] ?? give;
  }
  return give === undefined ? {} : { give };
}

/** A workflow from its settings (a decorator's, or those of `defineWorkflow`) and its `run`. */
function workflowFrom(
  found: {
    form: IndexedWorkflow["form"];
    /** The object of its settings, as written. */
    object: SyntaxNode | undefined;
    at: SyntaxNode;
    settingsAt: SyntaxNode;
    declaredAs?: string;
    run?: SyntaxNode;
    takesCaller?: boolean;
    klass?: ClassInfo;
  },
  path: string,
  source: Source,
  imports: Record<string, string>,
  problems: Problem[],
): IndexedWorkflow {
  const settings = source.properties(found.object);
  const slug = source.string(settings.get("slug"));
  if (slug === undefined) {
    problems.push({
      severity: "error",
      code: "slug-not-literal",
      ...said("problem.slug"),
      path,
      at: source.at(found.settingsAt),
    });
  }
  const version = source.literal(settings.get("version"));
  const outline = found.run ? outlineOf(found.run, source, found.klass, imports) : [];
  const emits = new Set<string>();
  const launches = new Set<string>();
  const waits = new Set<string>();
  problems.push(...readsOfAnyRow(outline).map((problem) => ({ ...problem, path })));
  walkOutline(outline, (node) => {
    if (node.kind === "emit" && node.event) emits.add(node.event);
    if (node.kind === "launch" && node.workflow) launches.add(node.workflow);
    if (node.kind === "step") for (const event of node.emits ?? []) emits.add(event);
    if (node.kind === "wait" && node.event) waits.add(node.event);
  });
  const nodes: Record<WorkflowCodeSetting, SyntaxNode | undefined> = {
    name: settingOf(source, found.object, "name"),
    description: settingOf(source, found.object, "description"),
    rollbackOnFailure: settingOf(source, found.object, "rollbackOnFailure"),
    oneAtATime: settingOf(source, found.object, "oneAtATime"),
  };
  const name = source.cooked(nodes.name);
  const description = source.cooked(nodes.description);
  const rollback = source.literal(nodes.rollbackOnFailure);
  const rollbackOnFailure = typeof rollback === "boolean" ? rollback : undefined;
  const turns = source.literal(nodes.oneAtATime);
  const oneAtATime = typeof turns === "number" ? undefined : turns;
  const writes =
    found.run && found.klass ? decidedWrites(found.run, outline, found.klass, source) : [];
  const blocked =
    found.run && found.klass
      ? blockCalls(found.run, {
          path,
          source,
          imports: importsOf(source),
          klass: found.klass,
        })
      : [];
  // A whole property: neither the reader nor the writer reads it after a colon.
  const inCodeOnly = (Object.keys(nodes) as WorkflowCodeSetting[]).filter(
    (key) => nodes[key]?.name === "Property",
  );
  const trigger = triggerOf(settings, source, imports);
  const emptyAnswer =
    trigger.type === "http" && found.run ? emptyAnswerOf(found.run, source) : undefined;
  // A workflow HTTP runs in the request (design, section 4): a pause there would hold it.
  if (trigger.type === "http") {
    walkOutline(outline, (node) => {
      if (node.kind !== "sleep" && node.kind !== "wait") return;
      problems.push({
        severity: "error",
        code: "wait-in-http",
        ...said(node.kind === "sleep" ? "problem.httpSleep" : "problem.httpWait"),
        path,
        at: node.at,
      });
    });
    // Allowed, with a warning (design, section 4.7): nothing is durable in the request.
    walkOutline(outline, (node) => {
      if (node.kind !== "step" || node.undo.length === 0) return;
      problems.push({
        severity: "warning",
        code: "undo-in-http",
        ...said("problem.httpUndo", { step: node.key }),
        path,
        at: node.at,
      });
    });
  }
  // The writer's test (`setEvent` refuses without it): the input is the schema of the event, and a
  // class's run takes it typed on that schema; `defineWorkflow` types its run on its input itself.
  const input = trigger.type === "event" ? startingEvent(source, found.object)?.input : undefined;
  const inputOf =
    input !== undefined && (found.form === "define" || runFollows(source, found.run, input));
  // A schema of its own, in its settings or in a constant of its file: `input: checkoutInput`.
  const inputNode = settingOf(source, found.object, "input");
  const ownInput = shapeOf(
    inputNode?.name === "VariableName"
      ? constants(source).find(({ name }) => name === source.of(inputNode))?.value
      : inputNode,
    source,
  );
  return {
    kind: "workflow",
    path,
    // From its decorator (or its declaration) to the end of its class.
    at: source.at(found.at, found.settingsAt),
    form: found.form,
    ...(found.declaredAs ? { declaredAs: found.declaredAs } : {}),
    ...(slug === undefined ? {} : { slug }),
    ...(name === undefined ? {} : { name }),
    version: typeof version === "number" ? version : 1,
    trigger,
    ...(emptyAnswer ? { emptyAnswer } : {}),
    ...(found.takesCaller ? { takesCaller: true as const } : {}),
    ...(description === undefined ? {} : { description }),
    ...(rollbackOnFailure === undefined ? {} : { rollbackOnFailure }),
    ...(oneAtATime === undefined ? {} : { oneAtATime }),
    ...(writes.length > 0 ? { decidedWrites: writes } : {}),
    ...(blocked.length > 0 ? { blockCalls: blocked } : {}),
    // What is there, but not as the literal the reader reads.
    ...asCodeOf<WorkflowCodeSetting>(source, {
      name: name === undefined ? nodes.name : undefined,
      description: description === undefined ? nodes.description : undefined,
      rollbackOnFailure: rollbackOnFailure === undefined ? nodes.rollbackOnFailure : undefined,
      oneAtATime: oneAtATime === undefined ? nodes.oneAtATime : undefined,
    }),
    ...(inCodeOnly.length > 0 ? { inCodeOnly } : {}),
    ...(inputOf ? { inputOf: "event" as const } : {}),
    ...(ownInput ? { input: ownInput } : {}),
    declared: declaredIn(settings, source, imports),
    emits: [...emits],
    launches: [...launches],
    waits: [...waits],
    outline,
  };
}

/** What the decorator of a workflow says it emits and waits for. */
function declaredIn(
  settings: Map<string, SyntaxNode>,
  source: Source,
  imports: Record<string, string>,
): IndexedWorkflow["declared"] {
  const read = (field: "emits" | "waits") => {
    const list = settings.get(field);
    const items =
      list?.name === "ArrayExpression"
        ? children(list).map((item) => eventNamed(item, source, imports))
        : [];
    return {
      names: items.flatMap((item) => (item.event === undefined ? [] : [item.event])),
      references: items.flatMap((item) => (item.reference ? [item.reference] : [])),
      inCode:
        (list !== undefined && list.name !== "ArrayExpression") ||
        items.some((item) => item.event === undefined && !item.reference),
    };
  };
  const [emits, waits] = [read("emits"), read("waits")];
  const inCode = [
    ...(emits.inCode ? (["emits"] as const) : []),
    ...(waits.inCode ? (["waits"] as const) : []),
  ];
  return {
    emits: emits.names,
    waits: waits.names,
    ...(emits.references.length > 0 ? { emitReferences: emits.references } : {}),
    ...(waits.references.length > 0 ? { waitReferences: waits.references } : {}),
    ...(inCode.length > 0 ? { inCode } : {}),
  };
}

/**
 * A workflow of a file, with the syntax the reader read it from: what the writer edits. Nodes of
 * the tree it was read in.
 */
export interface WorkflowIn {
  indexed: IndexedWorkflow;
  /** Its function `run`: the method of its class, or the `run` `defineWorkflow` is given. */
  run?: SyntaxNode;
  /** The body of its class; none for `defineWorkflow`. */
  body?: SyntaxNode;
  /** What the reader knows of its class: empty for `defineWorkflow`. */
  klass: ClassInfo;
  /**
   * What its settings are written as: what its decorator is given, or `defineWorkflow`. The
   * writer edits them only when it is an object, the one the reader read.
   */
  object?: SyntaxNode;
}

/** The reads of one row with nothing to say which: no condition, no order (#519, G24). */
function readsOfAnyRow(outline: OutlineNode[]) {
  const found: Omit<Problem, "path">[] = [];
  walkOutline(outline, (node) => {
    if (node.kind !== "step") return;
    const queries = [
      ...(node.database ? [node.database] : []),
      ...(node.actions ?? []).flatMap((action) =>
        action.kind === "database" ? [action.database] : [],
      ),
    ];
    // A step of one query says it twice: as its own, and as its one action.
    const once = new Map(queries.map((query) => [query.at.from, query]));
    for (const { operation, where, order, at } of once.values()) {
      const unfiltered = !where || ("conditions" in where && where.conditions.length === 0);
      if (operation !== "read" || !unfiltered || order) continue;
      found.push({
        severity: "warning",
        code: "read-no-condition",
        ...said("problem.noCondition"),
        at,
      });
    }
  });
  return found;
}

const NO_CLASS = (): ClassInfo => ({ steps: new Map(), fields: new Map(), methods: new Map() });

/**
 * The classes `@Workflow({ … })` of a file, and its `defineWorkflow({ … })`. What is wrong with
 * them is checked only when `checked` is given, and goes in its problems.
 */
export function workflowsIn(
  path: string,
  source: Source,
  checked?: { imports: Record<string, string>; problems: Problem[] },
): WorkflowIn[] {
  const imports = checked?.imports ?? importsOf(source);
  const problems = checked?.problems ?? [];
  const workflows: WorkflowIn[] = [];
  for (const declared of classes(source)) {
    const decorator = decoratorSettings(declared.decorators, "Workflow", source);
    if (!decorator) continue;
    const run = runMethod(declared.body, source);
    const klass = classInfoOf(declared.body, source, imports);
    if (checked) {
      checkClass(declared.name ?? "class", declared.body, run, {
        path,
        source,
        imports,
        klass,
        problems,
      });
    }
    const indexed = workflowFrom(
      {
        form: "decorator",
        object: decorator.object,
        at: declared.node,
        settingsAt: decorator.node,
        ...(declared.name ? { declaredAs: declared.name } : {}),
        ...(run ? { run } : {}),
        klass,
        takesCaller: takesCaller(declared.node, source),
      },
      path,
      source,
      imports,
      problems,
    );
    workflows.push({
      indexed,
      ...(run ? { run } : {}),
      ...(declared.body ? { body: declared.body } : {}),
      klass,
      ...(decorator.object ? { object: decorator.object } : {}),
    });
  }
  for (const { name, value, node } of constants(source)) {
    if (
      value.name !== "CallExpression" ||
      source.path(calleeOf(value))?.join(".") !== "defineWorkflow"
    )
      continue;
    const object = argumentsOf(value)[0];
    const settings = source.properties(object);
    // `run: async (_ctx, input) => { … }`, or the method `async run(_ctx, input) { … }`: the
    // engine gives its context first, which plain code leaves unused.
    const given = settings.get("run");
    const run = (given?.name === "ParamList" ? given.parent : given) ?? undefined;
    if (run && checked) {
      checkDefinedRun(run, { path, source, imports, klass: NO_CLASS(), problems });
    }
    const indexed = workflowFrom(
      {
        form: "define",
        object,
        at: node,
        settingsAt: object ?? value,
        declaredAs: name,
        ...(run ? { run } : {}),
      },
      path,
      source,
      imports,
      problems,
    );
    workflows.push({
      indexed,
      ...(run ? { run } : {}),
      klass: NO_CLASS(),
      ...(object ? { object } : {}),
    });
  }
  return workflows;
}

/** The workflows of a `.workflow.ts` file, checked; a warning when it declares none. */
function readWorkflows(
  path: string,
  source: Source,
  imports: Record<string, string>,
  problems: Problem[],
) {
  const workflows = workflowsIn(path, source, { imports, problems }).map(
    (workflow) => workflow.indexed,
  );
  if (workflows.length === 0) {
    problems.push({
      severity: "warning",
      code: "no-workflow",
      ...said("problem.noWorkflow"),
      path,
    });
  }
  return workflows;
}

/** A file of the package of an extension, `packages/<owner>--<name>/`, and its place there. */
const IN_EXTENSION = /^packages\/([^/]+--[^/]+)\/(.+)$/;

/** The call a file exports by default, with that export: `export default node(…)`. */
function defaultCall(source: Source) {
  const exported = source.top
    .getChildren("ExportDeclaration")
    .find((node) => children(node).some((child) => source.of(child) === "default"));
  const call = exported && children(exported).find((child) => child.name === "CallExpression");
  return call && { call, exported };
}

/**
 * The event of an extension (ADR 0097): `export default event("Payment received", { … })`, whose
 * file names it. None when written otherwise.
 */
function readExtensionEvent(
  path: string,
  extension: string,
  own: string,
  source: Source,
): IndexedEvent[] {
  const found = defaultCall(source);
  if (!found || source.path(calleeOf(found.call))?.join(".") !== "event") return [];
  if (!fromSdk("event", source)) return [];
  const [text, content] = argumentsOf(found.call);
  const label = labelOf(text, source);
  const fields = content?.name === "ObjectExpression" ? fieldsOf(content, source) : undefined;
  const schema = fields ? { fields } : shapeOf(content, source);
  const shape = content?.name === "CallExpression" ? argumentsOf(content)[0] : content;
  return [
    {
      kind: "event",
      path,
      at: source.at(found.exported),
      name: `${extension}.${own.slice(own.lastIndexOf("/") + 1).replace(/\.event\.ts$/, "")}`,
      fields: [...source.properties(shape).keys()],
      ...(schema ? { schema } : {}),
      extension,
      ...(label ? { label } : {}),
      ...(own.startsWith("kept/") ? { kept: true as const } : {}),
    },
  ];
}

/** `defineEvent("order.created", z.object({ … }), { description })`. */
function readEvents(path: string, source: Source, problems: Problem[]) {
  const [, extension, own] = IN_EXTENSION.exec(path) ?? [];
  if (extension !== undefined && own !== undefined) {
    return readExtensionEvent(path, extension, own, source);
  }
  const events: IndexedEvent[] = [];
  for (const { name, value, node } of constants(source)) {
    if (
      value.name !== "CallExpression" ||
      source.path(calleeOf(value))?.join(".") !== "defineEvent"
    )
      continue;
    const [id, schema, options] = argumentsOf(value);
    const eventName = source.string(id);
    if (eventName === undefined) {
      problems.push({
        severity: "error",
        code: "event-name-not-literal",
        ...said("problem.eventName"),
        path,
        at: source.at(value),
      });
    }
    const shape = schema?.name === "CallExpression" ? argumentsOf(schema)[0] : undefined;
    const description = source.string(source.properties(options).get("description"));
    const read = shapeOf(schema, source);
    events.push({
      kind: "event",
      path,
      at: source.at(node),
      declaredAs: name,
      ...(eventName === undefined ? {} : { name: eventName }),
      ...(description === undefined ? {} : { description }),
      fields: [...source.properties(shape).keys()],
      ...(read ? { schema: read } : {}),
    });
  }
  if (events.length === 0) {
    problems.push({
      severity: "warning",
      code: "no-event",
      ...said("problem.noEvent"),
      path,
    });
  }
  return events;
}

/** A text of an extension: one string, or `{ en, fr }`. */
function labelOf(node: SyntaxNode | undefined, source: Source) {
  const text = source.string(node);
  if (text !== undefined) return { en: text, fr: text };
  const both = source.properties(node);
  const en = source.string(both.get("en"));
  const fr = source.string(both.get("fr"));
  return en === undefined || fr === undefined ? undefined : { en, fr };
}

/** What the tool lists of the extensions in an application: how its code calls their nodes. */
export const EXTENSIONS_FILE = /^apps\/([^/]+)\/src\/extensions\.ts$/;

/**
 * The functions of the nodes in a `src/extensions.ts` the tool wrote (ADR 0068):
 * `export const BasicAuth = nodeCalls(EXTENSIONS, "neithly-com--basic-auth", { hashPassword: x })`,
 * `x` the default import of `@repo/neithly-com--basic-auth/src/hash-password.node`.
 */
function readNodeFunctions(path: string, source: Source): NodeFunction[] {
  const app = EXTENSIONS_FILE.exec(path)?.[1];
  if (app === undefined) return [];
  const imports = importsOf(source);
  return constants(source).flatMap(({ name: object, value }) => {
    if (value.name !== "CallExpression") return [];
    if (source.path(calleeOf(value))?.join(".") !== "nodeCalls") return [];
    const [, key, functions] = argumentsOf(value);
    const extension = source.string(key);
    if (extension === undefined) return [];
    return [...source.properties(functions)].flatMap(([name, node]) => {
      const file = /([^/]+)\.node$/.exec(imports[source.of(node)] ?? "")?.[1];
      return file === undefined ? [] : [{ app, object, function: name, extension, node: file }];
    });
  });
}

/**
 * The events of the extensions in a `src/extensions.ts` the tool wrote (ADR 0097):
 * `export const stripePaymentReceivedEvent = engineEvent("acme--stripe.payment-received", x)`.
 */
function readEventConstants(path: string, source: Source): EventConstant[] {
  const app = EXTENSIONS_FILE.exec(path)?.[1];
  if (app === undefined) return [];
  return constants(source).flatMap(({ name: constant, value }) => {
    if (value.name !== "CallExpression") return [];
    if (source.path(calleeOf(value))?.join(".") !== "engineEvent") return [];
    const event = source.string(argumentsOf(value)[0]);
    return event === undefined ? [] : [{ app, constant, event }];
  });
}

/** The name and the options of `node("Hash a password", { … }, …)`, of `defineNode({ … })`. */
function nodeSettings(call: SyntaxNode, source: Source) {
  const [first, second] = argumentsOf(call);
  const callee = source.path(calleeOf(call))?.join(".");
  if (callee === "defineNode") {
    const settings = source.properties(first);
    const fieldLabels = [...source.properties(settings.get("fields"))].map(
      ([name, field]) => [name, labelOf(source.properties(field).get("label"), source)] as const,
    );
    const schema = shapeOf(settings.get("input"), source);
    return { settings, name: settings.get("name"), schema, fieldLabels };
  }
  if (callee !== "node" || !fromSdk("node", source)) return undefined;
  // Each field is `field("Password", z.string())`: its name, then its schema.
  const settings = source.properties(second);
  const named = fromSdk("field", source) !== null;
  const partsOf = (value: SyntaxNode) =>
    named && value.name === "CallExpression" && source.path(calleeOf(value))?.join(".") === "field"
      ? argumentsOf(value)
      : [];
  const fields = fieldsOf(settings.get("input"), source, (value) => partsOf(value)[1] ?? value);
  const fieldLabels = [...source.properties(settings.get("input"))].map(
    ([name, value]) => [name, labelOf(partsOf(value)[0], source)] as const,
  );
  return { settings, name: first, schema: fields && { fields }, fieldLabels, short: true };
}

/** The node of a `*.node.ts`, exported by default: none when written otherwise. */
function readNodes(path: string, source: Source): IndexedNode[] {
  const found = defaultCall(source);
  const read = found && nodeSettings(found.call, source);
  if (!read) return [];
  const { settings, schema } = read;
  const label = labelOf(read.name, source);
  const description = labelOf(settings.get("description"), source);
  const extension = /^packages\/([^/]+)\//.exec(path)?.[1];
  // `node()` may leave it out, for the name of its extension: `basic-auth` of `ada--basic-auth`, as
  // the plan says it.
  const category =
    source.string(settings.get("category")) ??
    ("short" in read ? extension?.replace(/^.*?--/, "") : undefined);
  const icon = source.string(settings.get("icon"));
  const fieldLabels = read.fieldLabels.flatMap(([name, label]) =>
    label ? [[name, label] as const] : [],
  );
  return [
    {
      kind: "node",
      path,
      at: source.at(found.exported),
      ...(extension === undefined ? {} : { extension }),
      slug: path.slice(path.lastIndexOf("/") + 1).replace(/\.node\.ts$/, ""),
      ...(label ? { label } : {}),
      ...(description ? { description } : {}),
      ...(category === undefined ? {} : { category }),
      ...(icon === undefined ? {} : { icon }),
      ...(schema ? { schema } : {}),
      ...(callsHttp(source.top, source) ? { http: true as const } : {}),
      ...(fieldLabels.length === 0 ? {} : { fieldLabels: Object.fromEntries(fieldLabels) }),
    },
  ];
}

/** The values of a list written as strings, each of them; none for another list. */
function stringsOf(node: SyntaxNode | null | undefined, source: Source) {
  const values = source.strings(node);
  return node && values.length > 0 && children(node).length === values.length ? values : undefined;
}

/**
 * What gives a column a value on insert when none is given: the database (a default, a generated
 * value) or Drizzle (`$defaultFn`, and `$onUpdate`, which runs on insert too when there is no
 * default).
 */
const FILLS = new Set([
  "default",
  "defaultNow",
  "defaultRandom",
  "$default",
  "$defaultFn",
  "$onUpdate",
  "$onUpdateFn",
  "generatedAlwaysAs",
  "generatedAlwaysAsIdentity",
  "generatedByDefaultAsIdentity",
]);

/** Column types the database numbers itself. */
const SERIALS = new Set(["serial", "smallserial", "bigserial"]);

/** The helper of the generated `@repo/db` that marks a column private: `privateColumn(text("x"))`. */
export const PRIVATE_COLUMN = "privateColumn";

/** The same in the short writing of an extension: `secret(text())`, of `@repo/extension-sdk/table`. */
export const SECRET_COLUMN = "secret";
const SDK = /^(?:@neithly-com\/sdk|@repo\/extension-sdk)(\/table)?$/;
/** Whether `name` is that of the SDK: a project may have a function of its own by that name. */
const fromSdk = (name: string, source: Source) => SDK.exec(importsOf(source)[name] ?? "");
const fromSdkTable = (source: Source) => fromSdk(SECRET_COLUMN, source)?.[1] !== undefined;

/**
 * What a column is made of, under `privateColumn(…)` when it is private: the builder it wraps, or
 * the node itself. The edits of a column work on that builder.
 */
export function unwrapPrivate(node: SyntaxNode, source: Source) {
  if (node.name !== "CallExpression") return { node, private: false };
  const callee = source.path(calleeOf(node))?.join(".");
  const marks = callee === PRIVATE_COLUMN || (callee === SECRET_COLUMN && fromSdkTable(source));
  if (!marks) return { node, private: false };
  const inner = argumentsOf(node)[0];
  return inner ? { node: inner, private: true } : { node, private: false };
}

/**
 * A column as its definition says it: the function it starts from (`uuid().primaryKey()` is a
 * `uuid`), the values of a text that lists them, of its own or by a `pgEnum` of the file, and its
 * `mode`, its size, and whether it holds a list (`.array()`). The options are the object given to
 * that function, after its name or without it. The methods after it say whether an insert must give
 * it a value (`.notNull()`, `.primaryKey()`) or may leave it to what fills it (`.defaultNow()`…).
 */
function columnOf(
  node: SyntaxNode,
  source: Source,
  enums: ReadonlyMap<string, string[]>,
): Omit<TableColumn, "name" | "at"> {
  const wrapped = unwrapPrivate(node, source);
  let head: SyntaxNode | null = wrapped.node;
  let call: SyntaxNode | null = null;
  let array = false;
  const methods = new Set<string>();
  // What its methods are given: `.default(…)`, `.references(…)`.
  const given = new Map<string, SyntaxNode | undefined>();
  let referenceOptions: SyntaxNode | undefined;
  while (head && (head.name === "CallExpression" || head.name === "MemberExpression")) {
    if (head.name === "CallExpression") call = head;
    else if (head.lastChild?.name === "PropertyName") {
      const method = source.of(head.lastChild);
      if (method === "array") array = true;
      methods.add(method);
      // The call just above calls this method: Lezer gives a new node at each read.
      if (call && call.firstChild?.from === head.from && call.firstChild.to === head.to) {
        given.set(method, argumentsOf(call)[0]);
        if (method === "references") referenceOptions = argumentsOf(call)[1];
      }
    }
    head = head.firstChild;
  }
  if (head?.name !== "VariableName") return { type: "inconnu" };
  const type = source.of(head);
  const options = source.properties(
    (call ? argumentsOf(call) : []).find((argument) => argument.name === "ObjectExpression"),
  );
  const values = enums.get(type) ?? stringsOf(options.get("enum"), source);
  const mode = source.string(options.get("mode"));
  const size = Object.fromEntries(
    (["length", "precision", "scale"] as const).flatMap((name) => {
      const value = source.literal(options.get(name));
      return typeof value === "number" ? [[name, value]] : [];
    }),
  );
  const filled = SERIALS.has(type) || [...methods].some((method) => FILLS.has(method));
  const required = !filled && (methods.has("notNull") || methods.has("primaryKey"));
  const fallback = given.get("default");
  const target = referenceOf(given.get("references"), source);
  const onDelete = source.string(source.properties(referenceOptions).get("onDelete"));
  const references = target && onDelete ? { ...target, onDelete } : target;
  return {
    type,
    ...(wrapped.private ? { private: true as const } : {}),
    ...(values === undefined ? {} : { values }),
    ...(mode === undefined ? {} : { mode }),
    ...(Object.keys(size).length === 0 ? {} : { size }),
    ...(array ? { array: true as const } : {}),
    ...(required ? { required: true as const } : {}),
    ...(filled ? { filled: true as const } : {}),
    ...(methods.has("notNull") ? { notNull: true as const } : {}),
    ...(methods.has("primaryKey") ? { primaryKey: true as const } : {}),
    ...(fallback ? { default: source.of(fallback) } : {}),
    ...(methods.has("defaultNow") ? { defaultNow: true as const } : {}),
    ...(references ? { references } : {}),
    ...(methods.has("unique") ? { unique: true as const } : {}),
  };
}

/** The column a reference points at: `() => clientsTable.id`, with a return type or not. */
function referenceOf(node: SyntaxNode | undefined, source: Source) {
  if (node?.name !== "ArrowFunction") return undefined;
  const path = source.path(node.lastChild);
  return path?.length === 2 ? { table: path[0]!, column: path[1]! } : undefined;
}

/** The `pgEnum`s of a file by their name: `pgEnum("order_status", ["paid", "sent"])`. */
function enumsOf(source: Source) {
  const enums = new Map<string, string[]>();
  for (const { name, value } of constants(source)) {
    if (value.name !== "CallExpression" || source.path(calleeOf(value))?.join(".") !== "pgEnum") {
      continue;
    }
    const values = stringsOf(argumentsOf(value)[1], source);
    if (values) enums.set(name, values);
  }
  return enums;
}

/**
 * The call that declares a table: `snakeCase.table("orders", { … })` or `pgTable("orders", { … })`,
 * alone or wrapped in `defineTable(…)`, which an extension's `*.table.ts` writes (ADR 0051).
 */
function tableCallOf(value: SyntaxNode, source: Source): SyntaxNode | undefined {
  if (value.name !== "CallExpression") return undefined;
  const callee = source.path(calleeOf(value));
  if (!callee) return undefined;
  if (callee.join(".") === "defineTable") {
    const [inner] = argumentsOf(value);
    return inner ? tableCallOf(inner, source) : undefined;
  }
  return callee.at(-1) === "table" || callee.join(".") === "pgTable" ? value : undefined;
}

/** The tables of a file, read with `tableCallOf`. */
function readTables(path: string, source: Source, problems: Problem[]) {
  const tables: IndexedTable[] = [];
  const enums = enumsOf(source);
  for (const { name, value, node } of constants(source)) {
    const call = tableCallOf(value, source);
    if (!call) continue;
    const [id, shape, extras] = argumentsOf(call);
    const tableName = source.string(id);
    const columns: TableColumn[] = [...source.properties(shape)].map(([column, definition]) => ({
      name: column,
      ...columnOf(definition, source, enums),
      ...docOf(docAbove(source.text, definition.from).lines),
      at: source.at(definition),
    }));
    const checks = readChecks(extras, source, columns);
    const indexes = readIndexes(extras, source).filter((index) =>
      index.columns.every((column) => columns.some((each) => each.name === column)),
    );
    for (const column of columns) {
      const constraints = constraintsOfColumn(checks.read, column.name);
      if (Object.keys(constraints).length > 0) column.constraints = constraints;
    }
    // A column unique whatever its letter case says it itself, as `.unique()` does; its index
    // stays listed, where the list says that case is ignored.
    const overOne = indexes.filter((index) => index.ignoreCase && index.columns.length === 1);
    for (const index of overOne) {
      const column = columns.find((each) => each.name === index.columns[0])!;
      column.unique = true;
      column.ignoreCase = true;
    }
    tables.push({
      kind: "table",
      path,
      at: source.at(node),
      declaredAs: name,
      ...(tableName === undefined ? {} : { name: tableName }),
      ...docOf(docAbove(source.text, node.from).lines),
      columns,
      ...(checks.others.length > 0 ? { checks: checks.others } : {}),
      ...(indexes.length > 0 ? { indexes } : {}),
    });
  }
  if (tables.length === 0) {
    problems.push({
      severity: "warning",
      code: "no-table",
      ...said("problem.noTable"),
      path,
    });
  }
  return tables;
}

/** `@WorkflowFunction({ slug, name })` classes: their steps written as methods checked too. */
function readFunctions(
  path: string,
  source: Source,
  imports: Record<string, string>,
  problems: Problem[],
) {
  return classes(source).flatMap((declared) => {
    const decorator = decoratorSettings(declared.decorators, "WorkflowFunction", source);
    if (!decorator) return [];
    const klass = classInfoOf(declared.body, source, imports);
    checkClass(declared.name ?? "class", declared.body, undefined, {
      path,
      source,
      imports,
      klass,
      problems,
    });
    const slug = source.string(decorator.settings.get("slug"));
    const name = source.string(decorator.settings.get("name"));
    const steps = [...klass.steps.values()].map((step): FunctionStep => {
      const parameters = parametersOf(step.node, source);
      const attempts = step.settings.get("attempts");
      const nodes = step.body ? nodeCallsIn(step.body, source, imports) : [];
      return {
        method: step.name,
        at: source.at(step.node),
        ...(parameters ? { parameters } : {}),
        ...(step.body && callsHttp(step.body, source) ? { http: true as const } : {}),
        ...(attempts && source.literal(attempts) !== 1 ? { retried: true as const } : {}),
        ...(nodes.length > 0 ? { nodes } : {}),
      };
    });
    return [
      {
        kind: "function" as const,
        path,
        at: source.at(declared.node),
        ...(declared.name ? { declaredAs: declared.name } : {}),
        ...(slug === undefined ? {} : { slug }),
        ...(name === undefined ? {} : { name }),
        steps,
      },
    ];
  });
}

/** `@Module({ providers: [A, B] })`: the classes it registers. */
function readModules(
  path: string,
  source: Source,
  imports: Record<string, string>,
): IndexedModule[] {
  return classes(source).flatMap((declared) => {
    const decorator = decoratorSettings(declared.decorators, "Module", source);
    if (!decorator) return [];
    const providers = decorator.settings.get("providers");
    const names =
      providers?.name === "ArrayExpression"
        ? children(providers)
            .filter((item) => item.name === "VariableName")
            .map((item) => source.of(item))
        : [];
    return [
      {
        path,
        at: source.at(declared.node),
        ...(declared.name ? { declaredAs: declared.name } : {}),
        providers: names.map((local) => ({
          local,
          ...(imports[local] === undefined ? {} : { from: imports[local] }),
        })),
      },
    ];
  });
}

/** The steps of the functions of a file, each as a flow: what its method does (#510). */
function functionFlows(source: Source, imports: Record<string, string>): CodeFlow[] {
  return classes(source).flatMap((declared) => {
    if (!decoratorSettings(declared.decorators, "WorkflowFunction", source)) return [];
    const klass = classInfoOf(declared.body, source, imports);
    return [...klass.steps.values()].map((step): CodeFlow => ({
      name: declared.name ? `${declared.name}.${step.name}` : step.name,
      at: source.at(step.node),
      trigger: { type: "manual" },
      outline: outlineOf(step.node, source, klass, imports),
    }));
  });
}

/** The methods of each class of a file that call a service over HTTP in their own code. */
function httpMethodsOf(path: string, source: Source): HttpMethods[] {
  return findAll(source.top, (node) => node.name === "ClassDeclaration").flatMap((klass) => {
    const name = klass.getChild("VariableDefinition");
    const methods = (klass.getChild("ClassBody")?.getChildren("MethodDeclaration") ?? []).flatMap(
      (method) => {
        const methodName = method.getChild("PropertyDefinition");
        const body = method.getChild("Block");
        return methodName && body && callsHttp(body, source) ? [source.of(methodName)] : [];
      },
    );
    return name && methods.length > 0
      ? [{ place: `${withoutExtension(path)}#${source.of(name)}`, methods }]
      : [];
  });
}

/** Reads one file: the elements its suffix announces, its NestJS modules, its imports. */
export function readFile(path: string, text: string): IndexedFile {
  const kind = kindOfPath(path);
  const problems: Problem[] = [];
  if (kind === undefined && CONTROLLER_FILE.test(path)) {
    // Its routes only: the order of its methods is what Express matches in (step 9).
    const source = sourceOf(text);
    problems.push(
      ...usersWritten(path, source),
      ...inRouteTransactions(path, source, importsOf(source)),
    );
    const serviceCalls = serviceCallsInRouteTransactions(source, importsOf(source));
    return {
      ...(serviceCalls.length > 0 ? { serviceCalls } : {}),
      path,
      elements: [],
      modules: [],
      imports: importsOf(source),
      problems,
      routes: readRoutes(path, source),
      unreadRoute: hasUnreadRoute(source),
      flows: readRouteFlows(path, source, importsOf(source)),
      ...usesOf(path, source, "route"),
    };
  }
  if (kind === undefined && SERVICE_FILE.test(path)) {
    const source = sourceOf(text);
    return {
      path,
      elements: [],
      modules: [],
      imports: importsOf(source),
      problems,
      httpMethods: httpMethodsOf(path, source),
    };
  }
  if (kind === undefined && EXTENSIONS_FILE.test(path)) {
    const source = sourceOf(text);
    const nodeFunctions = readNodeFunctions(path, source);
    const eventConstants = readEventConstants(path, source);
    return {
      path,
      elements: [],
      modules: [],
      imports: importsOf(source),
      problems,
      nodeFunctions,
      eventConstants,
    };
  }
  if (kind === undefined) return { path, elements: [], modules: [], imports: {}, problems };
  const source = sourceOf(text);
  const imports = importsOf(source);
  problems.push(...usersWritten(path, source));
  let elements: IndexedElement[] = [];
  switch (kind) {
    case "workflow":
      elements = readWorkflows(path, source, imports, problems);
      break;
    case "event":
      elements = readEvents(path, source, problems);
      break;
    case "table":
      elements = readTables(path, source, problems);
      break;
    case "function":
      elements = readFunctions(path, source, imports, problems);
      break;
    case "node":
      elements = readNodes(path, source);
      break;
    default:
      break;
  }
  return {
    path,
    elements,
    modules: readModules(path, source, imports),
    imports,
    problems,
    ...(kind === "function" ? { flows: functionFlows(source, imports) } : {}),
    ...usesOf(path, source, kindOfUse(kind, elements)),
  };
}

/** The kind of place a file is, for the permissions it asks for: a workflow by what starts it. */
function kindOfUse(kind: string, elements: IndexedElement[]): PermissionUseKind {
  if (kind !== "workflow") return "code";
  const trigger = elements.find((element) => element.kind === "workflow")?.trigger.type;
  return trigger === "event" ? "event" : trigger === "cron" ? "schedule" : "workflow";
}

/** `permissionUses` of a file, left out when it asks for none. */
function usesOf(path: string, source: Source, kind: PermissionUseKind) {
  const permissionUses = readPermissionUses(path, source, kind);
  return permissionUses.length > 0 ? { permissionUses } : {};
}
