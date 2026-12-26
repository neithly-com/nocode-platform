import type { SyntaxNode } from "@lezer/common";

import { appAddressOf, shownAddress } from "./app-address";
import { dbOperationOf, dbQueryOf, dbSyntaxOf, plainReturn, transactionOf } from "./database";
import { markMissingRows } from "./missing-rows";
import {
  argumentsOf,
  awaited,
  BINDS,
  children,
  findAll,
  ifBranches,
  initializerOf,
  returnedValue,
  type Source,
  switchCases,
} from "./syntax";
import type {
  CodeOption,
  HttpRequest,
  KeyedNode,
  Location,
  NodeCall,
  OutlineNode,
  Reference,
  StepAction,
  StepInput,
  StepInputs,
  StepParameter,
  SwitchCase,
  Trigger,
} from "./types";
import { fieldsOrCode, valueOf } from "./values";

/**
 * What a workflow imports from the engine (ADR 0023). Its code is plain code: the reader knows no
 * other way of writing it, and a call to the engine's own context is code to it.
 */
export const ENGINE_MODULE = "@repo/workflow";
/** The nodes of the extensions of an application, as the tool lists them in it (ADR 0051). */
export const EXTENSIONS_MODULE = "#src/extensions";
const PRIMITIVES = new Set([
  "step",
  "sleep",
  "waitFor",
  "emit",
  "launch",
  "lock",
  "rollback",
  "group",
  "transaction",
]);

/**
 * Where the code is, as keys go: under a group or a transaction, with what numbers a key that comes back. Static
 * numbering follows the engine's along one path of the code; a loop counts one turn.
 */
interface Place {
  prefix: string;
  counts: Map<string, number>;
  /** The key of the group or transaction whose function this is: a return in it leaves it. */
  group?: string;
  /** Whether that is a transaction. */
  transaction?: boolean;
}

const rootPlace = (): Place => ({ prefix: "", counts: new Map() });

const withScope = (prefix: string, key: string) => (prefix ? `${prefix}.${key}` : key);

/** A key met again in the same place gets a number, as the engine gives it: `log`, `log#2`. */
function numbered(place: Place, base: string) {
  const count = (place.counts.get(base) ?? 0) + 1;
  place.counts.set(base, count);
  return count === 1 ? base : `${base}#${count}`;
}

/** Two paths of the code meet again: a key goes on from the furthest either went. */
function joinCounts(place: Place, ...paths: Map<string, number>[]) {
  for (const counts of paths) {
    for (const [key, count] of counts) {
      place.counts.set(key, Math.max(count, place.counts.get(key) ?? 0));
    }
  }
}

/** A step written as a method: its decorator's settings and its body. */
export interface StepMethod {
  name: string;
  node: SyntaxNode;
  /** The call of its decorator: `Step({ … })`. */
  decorator: SyntaxNode;
  settings: Map<string, SyntaxNode>;
  body: SyntaxNode | null;
}

/** What the reader knows of the class whose `run` it reads (ADR 0023). */
export interface ClassInfo {
  /** Its methods decorated `@Step`, by name. */
  steps: Map<string, StepMethod>;
  /** Its constructor parameters with a type: `invoices` is an `Invoices`, imported from there. */
  fields: Map<string, Reference>;
  /** All its methods but the constructor: a method that undoes may be an ordinary one. */
  methods: Map<string, SyntaxNode>;
}

/** A function given as an argument: its parameters and its body. */
export function functionParts(node: SyntaxNode | undefined, source: Source) {
  if (!node || (node.name !== "ArrowFunction" && node.name !== "FunctionExpression")) {
    return undefined;
  }
  const parameters = node.getChild("ParamList");
  const names = parameters
    ? children(parameters)
        .filter((child) => child.name === "VariableDefinition")
        .map((child) => source.of(child))
    : [];
  const body = node.lastChild;
  return body ? { names, body } : undefined;
}

/**
 * The parameters of a method, in order: each as written (`orderId`, `{ id, total }`) with its type
 * when it has one; undefined when one is a rest parameter, which takes any number of arguments.
 */
export function parametersOf(method: SyntaxNode, source: Source) {
  const list = method.getChild("ParamList");
  const found: StepParameter[] = [];
  let current: StepParameter | undefined;
  // After `=`, the default value: no type of the parameter.
  let defaulted = false;
  for (let child = list?.firstChild; child; child = child.nextSibling) {
    if (child.name === ",") {
      current = undefined;
      defaulted = false;
    } else if (child.name === "Spread") {
      return undefined;
    } else if (child.name === "Equals") {
      defaulted = true;
    } else if (!defaulted && !current && BINDS.has(child.name)) {
      current = { name: source.of(child) };
      found.push(current);
    } else if (!defaulted && current && child.name === "TypeAnnotation") {
      current.type = source.of(child).replace(/^:\s*/, "");
    }
  }
  return found;
}

/**
 * What a call gives a step written as a method, argument by argument, under the parameters of its
 * method when the class has it (a function's is in its own file). Its arguments as written when
 * one is spread or the method takes a rest parameter; none when it takes nothing.
 */
function inputsOf(
  call: SyntaxNode,
  method: SyntaxNode | undefined,
  source: Source,
): StepInputs | undefined {
  const args = argumentsOf(call);
  const parameters = method ? parametersOf(method, source) : [];
  if (parameters === undefined || args.some((arg) => arg.name === "Spread")) {
    return { code: source.of(call.getChild("ArgList") ?? call) };
  }
  const count = Math.max(args.length, parameters.length);
  if (count === 0) return undefined;
  const values = Array.from({ length: count }, (_, index): StepInput => {
    const arg = args[index];
    return { ...parameters[index], ...(arg ? { value: valueOf(arg, source) } : {}) };
  });
  return { values };
}

/** What a call calls: `waitFor` in `waitFor<T>(…)` too. */
export function calleeOf(call: SyntaxNode) {
  const callee = call.firstChild;
  return callee?.name === "InstantiationExpression" ? callee.firstChild : callee;
}

/** `this.a.b` as `["this", "a", "b"]`; a plain name or path as `Source.path` gives it. */
export function pathOf(node: SyntaxNode | null | undefined, source: Source): string[] | undefined {
  if (!node) return undefined;
  if (node.name === "this") return ["this"];
  if (node.name === "VariableName") return [source.of(node)];
  if (node.name !== "MemberExpression") return undefined;
  const head = pathOf(node.firstChild, source);
  const property = node.lastChild;
  if (!head || property?.name !== "PropertyName") return undefined;
  return [...head, source.of(property)];
}

/** `x` for `this.x`; undefined for anything else. */
export function thisMember(node: SyntaxNode | null | undefined, source: Source) {
  const path = pathOf(node, source);
  return path?.length === 2 && path[0] === "this" ? path[1] : undefined;
}

/** `sleep(…)`, a primitive of the engine the file imports. */
export function primitiveCall(
  node: SyntaxNode | null | undefined,
  source: Source,
  imports: Record<string, string>,
) {
  if (node?.name !== "CallExpression") return undefined;
  const callee = calleeOf(node);
  if (callee?.name !== "VariableName") return undefined;
  const name = source.of(callee);
  return PRIMITIVES.has(name) && imports[name] === ENGINE_MODULE ? name : undefined;
}

/** A field of the class is a function when its type comes from a `.function.ts` file (ADR 0020). */
export const isFunctionField = (reference: Reference | undefined) =>
  reference?.from?.endsWith(".function") === true;

/**
 * `this.charge(…)`, a step of the class; or `this.invoices.send(…)`, a step of a function it
 * injects. A call to anything else of `this` is code.
 */
export function stepCall(
  node: SyntaxNode | null | undefined,
  source: Source,
  klass: ClassInfo,
): { method: string } | { field: string; method: string; reference: Reference } | undefined {
  if (node?.name !== "CallExpression") return undefined;
  const path = pathOf(calleeOf(node), source);
  if (path?.[0] !== "this") return undefined;
  if (path.length === 2 && klass.steps.has(path[1] as string)) {
    return { method: path[1] as string };
  }
  const reference = path.length === 3 ? klass.fields.get(path[1] as string) : undefined;
  if (reference && isFunctionField(reference)) {
    return { field: path[1] as string, method: path[2] as string, reference };
  }
  return undefined;
}

/**
 * The call a statement makes as a whole: `await f(…);`, `return f(…);`, `return await f(…);`,
 * `const x = await f(…);`. None when the call is inside something else.
 */
function calledIn(statement: SyntaxNode): SyntaxNode | undefined {
  const value =
    statement.name === "ExpressionStatement"
      ? statement.firstChild
      : statement.name === "ReturnStatement"
        ? returnedValue(statement)
        : statement.name === "VariableDeclaration"
          ? initializerOf(statement)
          : undefined;
  const call = awaited(value);
  return call?.name === "CallExpression" ? call : undefined;
}

/**
 * What a call to a node of an extension runs: `BasicAuth.hashPassword({ … })`, or
 * `runExtensionNode("neithly-com--basic-auth", "hash-password", { … })`; none for another call.
 */
export function nodeCallOf(
  call: SyntaxNode,
  source: Source,
  imports: Record<string, string>,
): NodeCall | undefined {
  const callee = source.path(calleeOf(call));
  const [object, name] = callee ?? [];
  if (object === undefined || imports[object] !== EXTENSIONS_MODULE) return undefined;
  const args = argumentsOf(call);
  if (callee?.length === 2 && name !== undefined && !NOT_NODES.has(object)) {
    return {
      at: source.at(call),
      calls: { object, function: name },
      ...(args[0] ? { input: fieldsOrCode(args[0], source) } : {}),
    };
  }
  if (callee?.length !== 1 || object !== "runExtensionNode") return undefined;
  const [extension, node] = [source.string(args[0]), source.string(args[1])];
  return {
    at: source.at(call),
    ...(extension === undefined ? {} : { extension }),
    ...(node === undefined ? {} : { node }),
    ...(args[2] ? { input: fieldsOrCode(args[2], source) } : {}),
  };
}

/** What `src/extensions.ts` exports that is no extension: its lists. */
const NOT_NODES = new Set(["EXTENSIONS", "EXTENSION_SERVICES"]);

/**
 * Whether a body only gives or runs one expression: a form of the node it calls would hide any
 * other statement, a check of what the node gave or a second call.
 */
function saysOneThing(body: SyntaxNode) {
  if (body.name !== "Block") return true;
  const [statement, ...rest] = children(body);
  return (
    rest.length === 0 &&
    (statement?.name === "ReturnStatement" || statement?.name === "ExpressionStatement")
  );
}

/** What a body does, read from its calls: an HTTP call, a function, or code, a node's among it. */
function workOf(
  body: SyntaxNode | undefined | null,
  source: Source,
  imports: Record<string, string>,
) {
  if (!body) return { does: "code" as const };
  const calls = findAll(body, (node) => node.name === "CallExpression");
  for (const call of calls) {
    const callee = source.path(calleeOf(call));
    if (callee?.length === 1 && callee[0] === "httpRequest") {
      const given = argumentsOf(call)[0];
      const options = source.options(given);
      const method = source.string(options.get("method"));
      const address = options.get("url");
      const url = shownAddress(address && source.of(address)) ?? source.pattern(address);
      return {
        does: "http" as const,
        detail: [method, url].filter(Boolean).join(" ") || undefined,
        request: requestOf(source.at(call), given, options, source),
      };
    }
    const node = nodeCallOf(call, source, imports);
    if (node) {
      const others = calls.filter((each) => nodeCallOf(each, source, imports)).length > 1;
      return { does: "code" as const, ...(others || !saysOneThing(body) ? {} : { node }) };
    }
    // A block the generator calls: `sendInvoiceBlock.run(…)`.
    if (callee?.length === 2 && callee[1] === "run") {
      return { does: "function" as const, detail: callee[0] };
    }
  }
  return { does: "code" as const };
}

/**
 * What `httpRequest({ method: "POST", url, headers: { … }, body: { … } })` sends, each value as
 * the editor shows it: a shorthand `url` reads that name, shorthand `headers` or `body` are
 * code. Options that are not an object of properties (`httpRequest(options)`) are code.
 */
function requestOf(
  at: Location,
  given: SyntaxNode | undefined,
  options: Map<string, SyntaxNode>,
  source: Source,
): HttpRequest {
  if (given && given.name !== "ObjectExpression") return { at, code: source.of(given).trim() };
  const method = options.get("method");
  const methodName = source.string(method);
  const url = options.get("url");
  const app = url && appAddressOf(source.of(url));
  const headers = options.get("headers");
  const body = options.get("body");
  return {
    at,
    ...(methodName === undefined ? {} : { method: methodName }),
    ...(method && methodName === undefined ? { methodCode: source.of(method).trim() } : {}),
    ...(url ? { url: valueOf(url, source) } : {}),
    ...(app ? { application: app } : {}),
    ...(headers ? { headers: fieldsOrCode(headers, source) } : {}),
    ...(body
      ? {
          body:
            body.name === "ObjectExpression" || body.name === "PropertyDefinition"
              ? fieldsOrCode(body, source)
              : { value: valueOf(body, source) },
        }
      : {}),
  };
}

/** What a step's function does, read from the calls in its body. */
function stepWork(fn: SyntaxNode | undefined, source: Source, imports: Record<string, string>) {
  return workOf(functionParts(fn, source)?.body, source, imports);
}

/** `onFailure: { action: "skip", value }`: the value the run goes on with, as written. */
function skipOf(failure: Map<string, SyntaxNode>, source: Source) {
  const value = failure.get("value");
  return source.string(failure.get("action")) === "skip" && value
    ? { skipWith: source.of(value) }
    : {};
}

/**
 * The options given in another form than the literal the reader reads: their text, as written.
 * Each option is given here only when the reader could not read it. Those of a part
 * ({@link CodeOption}), or the settings of a workflow.
 */
export function asCodeOf<Option extends string = CodeOption>(
  source: Source,
  options: Partial<Record<Option, SyntaxNode | null | undefined>>,
): { asCode?: Partial<Record<Option, string>> } {
  const asCode: Partial<Record<Option, string>> = {};
  for (const [option, node] of Object.entries(options) as [Option, SyntaxNode | undefined][]) {
    if (node) asCode[option] = source.of(node);
  }
  return Object.keys(asCode).length > 0 ? { asCode } : {};
}

/** The attempts and the backoff of a step, when its options give them otherwise. */
function stepAsCode(settings: Map<string, SyntaxNode>, source: Source) {
  const attempts = settings.get("attempts");
  const backoff = settings.get("backoff");
  return asCodeOf(source, {
    attempts: typeof source.literal(attempts) === "number" ? undefined : attempts,
    backoff: source.string(backoff) === undefined ? backoff : undefined,
  });
}

/** Whether some parts are all code: some code, and nothing else. */
function onlyCode(...lists: OutlineNode[][]): boolean {
  const nodes = lists.flat();
  return nodes.length > 0 && nodes.every((node) => node.kind === "code");
}

/**
 * An `if`, a `for` or an ordinary `try` whose parts are all code is one block of code. One with
 * nothing in it at all stays what it is: the editor has just added it, to be filled.
 */
function plainOrNot(node: OutlineNode, at: Location): OutlineNode {
  if (node.kind === "if" && node.checks.length === 0 && onlyCode(node.whenTrue, node.whenFalse)) {
    return { kind: "code", at };
  }
  if (node.kind === "for" && onlyCode(node.body)) return { kind: "code", at };
  if (node.kind === "switch" && onlyCode(...node.cases.map((one) => one.body))) {
    return { kind: "code", at };
  }
  if (node.kind === "try" && onlyCode(node.try, node.catch, node.finally)) {
    return { kind: "code", at };
  }
  return node;
}

/** What `x = await f()` assigns: the call is read as a declaration's would be. */
function assigned(node: SyntaxNode | null | undefined) {
  return node?.name === "AssignmentExpression" && node.getChild("Equals") ? node.lastChild : node;
}

/**
 * The condition of a `for` with its three parts: the expression before its last `;`, none when it
 * has none (`for (;;)`, `for (let i = 0; ; i++)`). A declaration holds its own `;`.
 */
export function forCondition(spec: SyntaxNode | null) {
  const parts: SyntaxNode[] = [];
  for (let part = spec?.firstChild; part; part = part.nextSibling) {
    if (!part.name.endsWith("Comment")) parts.push(part);
  }
  const last = parts.findLastIndex((part) => part.name === ";");
  const before = last > 0 ? parts[last - 1] : undefined;
  return before && !["(", ";", "VariableDeclaration"].includes(before.name) ? before : undefined;
}

/** The condition of a `while` or a `do … while`: what its parentheses hold. */
export function parenthesized(node: SyntaxNode) {
  const inner = node.getChild("ParenthesizedExpression")?.firstChild?.nextSibling;
  return inner && inner.name !== ")" ? inner : undefined;
}

/** The text of a key a function of the arguments gives: `pick[*]` for `` (sku) => `pick[${sku}]` ``. */
function keyPattern(fn: SyntaxNode | undefined, source: Source) {
  const body = functionParts(fn, source)?.body;
  const pattern = body ? source.pattern(body) : undefined;
  return pattern?.replaceAll(/\$\{[^}]*\}/g, "*");
}

/** What ends a case of a switch: nothing after it runs, or the switch is left. */
export const ENDS_A_CASE = new Set([
  "BreakStatement",
  "ReturnStatement",
  "ThrowStatement",
  "ContinueStatement",
]);

/** Reads the body of `run` (or of a block of it) into its outline. */
class OutlineReader {
  constructor(
    private readonly source: Source,
    private readonly klass: ClassInfo,
    private readonly imports: Record<string, string>,
    /**
     * A query written in the method itself is a block of its own, as in a route of a controller:
     * there is no step to hold it. Left off in a workflow, whose queries are steps.
     */
    private readonly inline = false,
  ) {}

  block(node: SyntaxNode | null | undefined, place: Place): OutlineNode[] {
    if (!node) return [];
    return this.statements(node.name === "Block" ? children(node) : [node], place);
  }

  private statements(statements: SyntaxNode[], place: Place): OutlineNode[] {
    const outline: OutlineNode[] = [];
    for (let index = 0; index < statements.length; index += 1) {
      const statement = statements[index] as SyntaxNode;
      // The check of a query after it (`if (!row) throw …`) is part of its block, as for a step.
      this.following = statements[index + 1];
      this.guarded = false;
      const shown = this.statement(statement, place);
      if (this.guarded) index += 1;
      for (const item of shown) {
        const last = outline.at(-1);
        if (item.kind === "code" && last?.kind === "code") {
          outline[outline.length - 1] = { kind: "code", at: this.span(last.at, item.at) };
        } else {
          outline.push(item);
        }
      }
    }
    return outline;
  }

  /** The statement after the one read, and whether the query read took it as its check. */
  private following: SyntaxNode | undefined;
  private guarded = false;

  private span(first: Location, last: Location): Location {
    return { from: first.from, to: last.to, line: first.line, endLine: last.endLine };
  }

  /** A query of the subset written in the method, as the step that reads or writes its table. */
  private inlineQuery(node: SyntaxNode, place: Place): OutlineNode[] | undefined {
    const query = dbQueryOf(node, this.following, this.source, this.klass, this.imports, true);
    if (!query) return undefined;
    this.guarded = query.guard !== undefined;
    const database = dbOperationOf(query, this.source, this.imports);
    const table = database.tableName ?? database.table.local.replace(/Table$/, "");
    return [
      {
        ...this.keyed(
          place,
          query.binding?.name ?? table,
          this.source.at(query.guard ?? node, node),
        ),
        kind: "step",
        does: "code",
        database,
        undo: [],
      },
    ];
  }

  /**
   * `await this.workflows.run(Name, input)` in a route of a controller, the call the generator
   * writes: a run of that workflow, started by the route. With its `return`, the answer follows.
   */
  private inlineLaunch(node: SyntaxNode): OutlineNode[] | undefined {
    if (node.name !== "ExpressionStatement" && node.name !== "ReturnStatement") return undefined;
    const call = findAll(node, (each) => {
      if (each.name !== "CallExpression") return false;
      const path = pathOf(calleeOf(each), this.source);
      return path?.length === 3 && path[0] === "this" && path[2] === "run";
    })[0];
    const [named, input] = call ? argumentsOf(call) : [];
    if (!call || named?.name !== "VariableName") return undefined;
    const at = this.source.at(call);
    const launch: OutlineNode = {
      kind: "launch",
      at,
      workflow: this.source.of(named),
      ...(input ? { payload: fieldsOrCode(input, this.source) } : {}),
    };
    if (node.name !== "ReturnStatement") return [launch];
    const given = returnedValue(node);
    // `return await this.workflows.run(…)`: the run's result is the answer, the block says it all.
    const answer = given ? awaited(given) : undefined;
    if (answer?.from === call.from && answer.to === call.to) return [launch];
    return [
      launch,
      {
        kind: "return",
        at: this.source.at(node),
        value: given ? this.source.of(given) : "",
      },
    ];
  }

  /**
   * `await this.db.transaction(async (tx) => { … })` in a route: a transaction block holding the
   * parts of its function, the queries of which go through `tx` (#1666).
   */
  private inlineTransaction(node: SyntaxNode, place: Place): OutlineNode[] | undefined {
    const found = transactionOf(node, this.source, this.klass);
    if (!found) return undefined;
    // Placed at its call, as the transaction of a workflow is: the writers look for it there.
    const keyed = this.keyed(place, "transaction", this.source.at(found.call));
    return [
      {
        ...keyed,
        kind: "transaction",
        body: this.block(found.fn.body, {
          prefix: keyed.fullKey,
          counts: new Map(),
          group: keyed.fullKey,
          transaction: true,
        }),
      },
    ];
  }

  private statement(node: SyntaxNode, place: Place): OutlineNode[] {
    const at = this.source.at(node);
    if (this.inline) {
      const shown =
        this.inlineQuery(node, place) ??
        this.inlineLaunch(node) ??
        this.inlineTransaction(node, place);
      if (shown) return shown;
    }
    switch (node.name) {
      // A condition or a loop with nothing but code in it is code: it says nothing to the tool.
      case "IfStatement":
        return [plainOrNot(this.condition(node, place), at)];
      case "ForStatement":
      case "WhileStatement":
      case "DoStatement":
        return [plainOrNot(this.loop(node, place), at)];
      case "TryStatement":
        return [plainOrNot(this.ordinaryTry(node, place), at)];
      case "SwitchStatement":
        return [plainOrNot(this.switching(node, place), at)];
      case "ThrowStatement":
        return [this.failure(node)];
      case "ReturnStatement": {
        const given = returnedValue(node);
        // `return this.charge(order)`: the step, then the answer.
        const called = given ? this.call(awaited(given), place) : undefined;
        return [
          ...(called ?? []).filter((item) => item.kind !== "code"),
          {
            kind: "return",
            at,
            value: given ? this.source.of(given) : "",
            // What it gives back, field by field when it is written as an object.
            ...(given ? { payload: fieldsOrCode(given, this.source) } : {}),
            // In the function of a group, what the group gives: the run goes on after it.
            ...(place.group === undefined ? {} : { leaves: place.group }),
            ...(place.transaction ? { leavesTransaction: true as const } : {}),
          },
        ];
      }
      case "VariableDeclaration": {
        return this.call(awaited(initializerOf(node)), place) ?? [{ kind: "code", at }];
      }
      case "ExpressionStatement":
        return this.call(awaited(assigned(node.firstChild)), place) ?? [{ kind: "code", at }];
      default:
        // An arrow function whose body is an expression: `group("x", () => this.ask(round))`.
        return this.call(awaited(node), place) ?? [{ kind: "code", at }];
    }
  }

  private call(node: SyntaxNode | null | undefined, place: Place): OutlineNode[] | undefined {
    return this.primitive(node, place) ?? this.methodCall(node, place);
  }

  /** An event given by its name, or by its definition, which the project names. */
  private eventOf(node: SyntaxNode | undefined): { event?: string; reference?: Reference } {
    const name = this.source.string(node);
    if (name !== undefined) return { event: name };
    const path = this.source.path(node);
    if (path?.length === 1) {
      const local = path[0] as string;
      return {
        reference: {
          local,
          ...(this.imports[local] === undefined ? {} : { from: this.imports[local] }),
        },
      };
    }
    return {};
  }

  /** A key in a place: its base, then numbered when it comes back there. */
  private keyed(place: Place, base: string, at: Location, numberIt = true) {
    return {
      key: base,
      fullKey: withScope(place.prefix, numberIt ? numbered(place, base) : base),
      at,
    };
  }

  /** What the engine gives a workflow to call ({@link PRIMITIVES}), imported (ADR 0023). */
  private primitive(node: SyntaxNode | null | undefined, place: Place): OutlineNode[] | undefined {
    const name = primitiveCall(node, this.source, this.imports);
    if (!name || !node) return undefined;
    const at = this.source.at(node);
    const [first, second, third] = argumentsOf(node);
    switch (name) {
      case "emit":
        return [
          {
            kind: "emit",
            at,
            ...this.eventOf(first),
            ...(second ? { payload: fieldsOrCode(second, this.source) } : {}),
          },
        ];
      case "launch": {
        const workflow = this.source.string(first);
        return [
          {
            kind: "launch",
            at,
            ...(workflow === undefined ? {} : { workflow }),
            ...(second ? { payload: fieldsOrCode(second, this.source) } : {}),
          },
        ];
      }
      case "lock": {
        const scope = this.source.string(first);
        return [
          {
            kind: "lock",
            at,
            ...(scope === undefined ? {} : { scope }),
            ...(second ? { value: valueOf(second, this.source) } : {}),
          },
        ];
      }
      case "rollback": {
        const scope = this.source.string(this.source.properties(first).get("scope"));
        return [{ kind: "rollback", at, scope: scope === "run" ? "run" : "block" }];
      }
      case "sleep": {
        const key = this.source.string(this.source.properties(second).get("key")) ?? "sleep";
        const duration = this.source.string(first);
        return [
          {
            ...this.keyed(place, key, at),
            kind: "sleep",
            duration,
            ...asCodeOf(this.source, { duration: duration === undefined ? first : undefined }),
          },
        ];
      }
      case "waitFor": {
        const options = this.source.properties(second);
        const event = this.eventOf(first);
        const key =
          this.source.string(options.get("key")) ??
          waitKey(event.event ?? event.reference?.local ?? "?");
        const timeout = this.source.string(options.get("timeout"));
        // A shorthand `{ match }`, or options that are not an object, are code.
        const match =
          second && second.name !== "ObjectExpression"
            ? second
            : this.source.options(second).get("match");
        return [
          {
            ...this.keyed(place, key, at),
            kind: "wait",
            ...event,
            timeout,
            ...(match ? { match: fieldsOrCode(match, this.source) } : {}),
            ...asCodeOf(this.source, {
              timeout: timeout === undefined ? options.get("timeout") : undefined,
            }),
          },
        ];
      }
      case "group":
      case "transaction": {
        const groupName = this.source.pattern(first)?.replaceAll(/\$\{[^}]*\}/g, "*");
        const fn = functionParts(second, this.source);
        if (groupName === undefined || !fn) return [{ kind: "code", at }];
        const keyed = this.keyed(place, groupName, at);
        return [
          {
            ...keyed,
            kind: name,
            body: this.block(fn.body, {
              prefix: keyed.fullKey,
              counts: new Map(),
              group: keyed.fullKey,
              transaction: name === "transaction",
            }),
          },
        ];
      }
      default: {
        const key = this.source.string(first);
        if (key === undefined) return [{ kind: "code", at }];
        return [this.step(this.keyed(place, key, at), second, third)];
      }
    }
  }

  /** `this.charge(…)` or `this.invoices.send(…)`: a step written as a method. */
  private methodCall(node: SyntaxNode | null | undefined, place: Place): OutlineNode[] | undefined {
    const call = stepCall(node, this.source, this.klass);
    if (!call || !node) return undefined;
    const at = this.source.at(node);
    if ("field" in call) {
      // Its slug, which prefixes its key, is in its own file: the project puts it in.
      const inputs = inputsOf(node, undefined, this.source);
      return [
        {
          ...this.keyed(place, `${call.field}.${call.method}`, at),
          key: call.method,
          kind: "step",
          does: "function",
          detail: call.field,
          calls: call,
          ...(inputs ? { inputs } : {}),
          undo: [],
        },
      ];
    }
    const method = this.klass.steps.get(call.method);
    return [this.methodStep(call.method, at, place, inputsOf(node, method?.node, this.source))];
  }

  /** `inputs`: what its call gives it; none for a step that undoes, which the engine calls. */
  private methodStep(name: string, at: Location, place: Place, inputs?: StepInputs): KeyedNode {
    const method = this.klass.steps.get(name) as StepMethod;
    const { settings } = method;
    const keyFunction = keyPattern(settings.get("key"), this.source);
    const keyed =
      keyFunction === undefined
        ? this.keyed(place, this.source.string(settings.get("key")) ?? name, at)
        : // A key a function gives is the step's own: never numbered.
          this.keyed(place, keyFunction, at, false);
    const work =
      this.source.literal(settings.get("transactional")) === true
        ? { does: "transaction" as const }
        : workOf(method.body, this.source, this.imports);
    const query = dbSyntaxOf(method.body, this.source, this.klass, this.imports);
    const database = query ? dbOperationOf(query, this.source, this.imports) : undefined;
    const actions = this.actions(method.body);
    const attempts = this.source.literal(settings.get("attempts"));
    const backoff = this.source.string(settings.get("backoff"));
    const undoName = this.source.string(settings.get("undo"));
    // The method that undoes it: a step, or an ordinary method whose steps undo (ADR 0023).
    const undoPlace = { prefix: `undo:${keyed.fullKey}`, counts: new Map<string, number>() };
    const undoMethod = undoName === undefined ? undefined : this.klass.methods.get(undoName);
    const undo =
      undoName === undefined
        ? []
        : this.klass.steps.has(undoName)
          ? [this.methodStep(undoName, at, undoPlace)]
          : undoMethod
            ? this.block(undoMethod.getChild("Block"), undoPlace)
            : [];
    return {
      ...keyed,
      kind: "step",
      ...work,
      method: this.source.at(method.node),
      ...(typeof attempts === "number" ? { attempts } : {}),
      ...(backoff === undefined ? {} : { backoff }),
      ...skipOf(this.source.properties(settings.get("onFailure")), this.source),
      ...this.emissions(method.body),
      ...stepAsCode(settings, this.source),
      ...(inputs ? { inputs } : {}),
      ...(database ? { database } : {}),
      ...(actions ? { actions } : {}),
      undo,
    };
  }

  /**
   * The actions of a step's method, statement by statement (P11); none when it does one thing
   * only, which its row says already (one call, one query, code). A query's check counts: « Si
   * absent » is a row of its own.
   */
  private actions(body: SyntaxNode | null | undefined): StepAction[] | undefined {
    const statements = body?.name === "Block" ? children(body) : [];
    const actions: StepAction[] = [];
    // Statements the reader does not know, one after the other: one action of code.
    let code: SyntaxNode[] = [];
    const flush = () => {
      const [first] = code;
      const last = code.at(-1);
      if (first && last) actions.push({ kind: "code", at: this.source.at(last, first) });
      code = [];
    };
    for (let index = 0; index < statements.length; index += 1) {
      const statement = statements[index] as SyntaxNode;
      const query = dbQueryOf(
        statement,
        statements[index + 1],
        this.source,
        this.klass,
        this.imports,
        true,
      );
      const action = query ? undefined : (this.guard(statement) ?? this.action(statement));
      if (!query && !action) {
        code.push(statement);
        continue;
      }
      flush();
      if (query) {
        actions.push({
          kind: "database",
          // The query and its check after it.
          at: this.source.at(query.guard ?? statement, statement),
          database: dbOperationOf(query, this.source, this.imports),
        });
        if (query.guard) index += 1;
      } else if (action) {
        actions.push(action);
      }
    }
    flush();
    const rows = actions.reduce(
      (count, action) => count + (action.kind === "database" && action.database.noRow ? 2 : 1),
      0,
    );
    return rows > 1 ? actions : undefined;
  }

  /** `if (…) throw new X(status, message)` or a bare `throw`, as a refusal. */
  private guard(statement: SyntaxNode): StepAction | undefined {
    const at = this.source.at(statement);
    let thrown: SyntaxNode | undefined;
    let when: string | undefined;
    if (statement.name === "ThrowStatement") thrown = statement;
    else if (statement.name === "IfStatement") {
      const { test, thenBranch, elseBranch } = ifBranches(statement);
      if (elseBranch || !thenBranch) return undefined;
      const only =
        thenBranch.name === "Block" && children(thenBranch).length === 1
          ? children(thenBranch)[0]
          : thenBranch;
      if (only?.name !== "ThrowStatement") return undefined;
      thrown = only;
      const inner = test?.name === "ParenthesizedExpression" ? children(test)[0] : undefined;
      when = inner ? this.source.of(inner) : undefined;
    }
    const made = thrown?.getChild("NewExpression");
    const name = made?.getChild("VariableName");
    if (!thrown || !made || !name) return undefined;
    const known = NEST_STATUS[this.source.of(name)];
    const [first, second] = argumentsOf(made);
    const isWorkflow = this.source.of(name) === "WorkflowError";
    const status = isWorkflow ? this.source.literal(first) : known;
    const message = this.source.string(isWorkflow ? second : first);
    if (known === undefined && !isWorkflow) return undefined;
    return {
      kind: "fail",
      at,
      ...(typeof status === "number" ? { status } : {}),
      ...(message === undefined ? {} : { message }),
      ...(when === undefined ? {} : { when }),
    };
  }

  /** A statement the reader knows as an action, but a query: a call, an emission, a return. */
  private action(statement: SyntaxNode): StepAction | undefined {
    const at = this.source.at(statement);
    const call = calledIn(statement);
    if (primitiveCall(call, this.source, this.imports) === "emit") {
      return { kind: "emit", at, ...this.eventOf(argumentsOf(call as SyntaxNode)[0]) };
    }
    if (call && this.source.path(calleeOf(call))?.join(".") === "httpRequest") {
      const given = argumentsOf(call)[0];
      const options = this.source.options(given);
      const url = options.get("url");
      const detail = [
        this.source.string(options.get("method")),
        shownAddress(url && this.source.of(url)) ?? this.source.pattern(url),
      ]
        .filter(Boolean)
        .join(" ");
      return {
        kind: "http",
        at,
        ...(detail ? { detail } : {}),
        request: requestOf(this.source.at(call), given, options, this.source),
      };
    }
    if (plainReturn(statement)) {
      const value = returnedValue(statement);
      return { kind: "return", at, value: value ? this.source.of(value) : "" };
    }
    return undefined;
  }

  private step(
    keyed: { key: string; fullKey: string; at: Location },
    fn: SyntaxNode | undefined,
    options: SyntaxNode | undefined,
  ): KeyedNode {
    const settings = this.source.properties(options);
    const work =
      this.source.literal(settings.get("transactional")) === true
        ? { does: "transaction" as const }
        : stepWork(fn, this.source, this.imports);
    const attempts = this.source.literal(settings.get("attempts"));
    return {
      ...keyed,
      kind: "step",
      ...work,
      ...(typeof attempts === "number" ? { attempts } : {}),
      ...(this.source.string(settings.get("backoff")) === undefined
        ? {}
        : { backoff: this.source.string(settings.get("backoff")) }),
      ...skipOf(this.source.properties(settings.get("onFailure")), this.source),
      // A transaction emits from inside its function: its emissions leave with its writes.
      ...this.emissions(functionParts(fn, this.source)?.body),
      ...stepAsCode(settings, this.source),
      // What undoes a step is a method: a step written in place has none.
      undo: [],
    };
  }

  /** What a step's code emits: an event by its name, or by its definition, which the project names. */
  private emissions(body: SyntaxNode | null | undefined) {
    const emitted = body
      ? findAll(body, (candidate) => candidate.name === "CallExpression").flatMap((call) =>
          primitiveCall(call, this.source, this.imports) === "emit"
            ? [this.eventOf(argumentsOf(call)[0])]
            : [],
        )
      : [];
    const emits = emitted.flatMap((event) => (event.event === undefined ? [] : [event.event]));
    const emitReferences = emitted.flatMap((event) => (event.reference ? [event.reference] : []));
    return {
      ...(emits.length > 0 ? { emits } : {}),
      ...(emitReferences.length > 0 ? { emitReferences } : {}),
    };
  }

  /** An ordinary `try`, written as plain code: its steps keep the keys of their place. */
  private ordinaryTry(node: SyntaxNode, place: Place): OutlineNode {
    const before = new Map(place.counts);
    const tried = this.block(node.getChild("Block"), place);
    // The catch follows a failure, somewhere along the try: it counts from before it.
    const catching = { ...place, counts: new Map(before) };
    const caught = this.block(node.getChild("CatchClause")?.getChild("Block"), catching);
    joinCounts(place, catching.counts);
    return {
      kind: "try",
      at: this.source.at(node),
      try: tried,
      catch: caught,
      finally: this.block(node.getChild("FinallyClause")?.getChild("Block"), place),
    };
  }

  private condition(node: SyntaxNode, place: Place): OutlineNode {
    const { test, thenBranch: then, elseBranch: otherwise } = ifBranches(node);
    // The test is `(…)`: the value is what the parentheses hold.
    const inner = test?.name === "ParenthesizedExpression" ? children(test)[0] : undefined;
    const calls = test ? findAll(test, (candidate) => candidate.name === "CallExpression") : [];
    const checks = calls.flatMap((call) => this.call(call, place) ?? []);
    // A call of the engine or of a step, even one read as code (a step with a dynamic key): the
    // writer leaves such a condition to the code view, so the editor shows it read only.
    const callsAPart = calls.some(
      (call) =>
        primitiveCall(call, this.source, this.imports) !== undefined ||
        stepCall(call, this.source, this.klass) !== undefined,
    );
    // Each branch counts from where the condition is; after it, from the furthest either went.
    const whenTrue = { ...place, counts: new Map(place.counts) };
    const whenFalse = { ...place, counts: new Map(place.counts) };
    const outline: OutlineNode = {
      kind: "if",
      at: this.source.at(node),
      condition: test ? this.source.of(test).slice(1, -1).trim() : "",
      ...(inner ? { test: valueOf(inner, this.source) } : {}),
      ...(callsAPart ? { calls: true as const } : {}),
      checks: checks.filter((check) => check.kind !== "code"),
      whenTrue: this.block(then, whenTrue),
      whenFalse: otherwise ? this.block(otherwise, whenFalse) : [],
    };
    joinCounts(place, whenTrue.counts, whenFalse.counts);
    return outline;
  }

  private switching(node: SyntaxNode, place: Place): OutlineNode {
    const subject = node.getChild("ParenthesizedExpression");
    const inner = subject ? children(subject)[0] : undefined;
    const callsAPart = inner
      ? findAll(inner, (candidate) => candidate.name === "CallExpression").some(
          (call) =>
            primitiveCall(call, this.source, this.imports) !== undefined ||
            stepCall(call, this.source, this.klass) !== undefined,
        )
      : false;
    const groups = switchCases(node);
    // A case that does not end by itself goes on into the next: the cases are not branches, so
    // the editor leaves such a switch to the code view.
    const fallsThrough = groups.slice(0, -1).some(({ statements }) => {
      const last = statements.at(-1);
      const tail = last?.name === "Block" ? children(last).at(-1) : last;
      return tail !== undefined && !ENDS_A_CASE.has(tail.name);
    });
    if (fallsThrough) return { kind: "code", at: this.source.at(node) };
    // Each case counts from where the switch is; after it, from the furthest any went.
    const before = place.counts;
    const paths: Map<string, number>[] = [];
    const cases = groups.map(({ labels, statements }): SwitchCase => {
      const path = { ...place, counts: new Map(before) };
      paths.push(path.counts);
      // `case "a": { … break; }`: what the braces hold is the case.
      const only = statements.length === 1 ? statements[0] : undefined;
      const flat = only?.name === "Block" ? children(only) : statements;
      const last = flat.at(-1);
      const written = last?.name === "BreakStatement" ? flat.slice(0, -1) : flat;
      const first = this.source.at(labels[0] as SyntaxNode);
      const end = this.source.at((statements.at(-1) ?? labels.at(-1)) as SyntaxNode);
      return {
        labels: labels
          .filter((label) => label.name === "CaseLabel")
          .map((label) => {
            const expression = children(label).find((part) => part.name !== "case");
            return expression ? this.source.of(expression) : "";
          }),
        isDefault: labels.some((label) => label.name === "DefaultLabel"),
        at: this.span(first, end),
        body: this.statements(written, path),
      };
    });
    joinCounts(place, ...paths);
    return {
      kind: "switch",
      at: this.source.at(node),
      subject: inner ? this.source.of(inner) : "",
      ...(inner ? { test: valueOf(inner, this.source) } : {}),
      ...(callsAPart ? { calls: true as const } : {}),
      cases,
    };
  }

  /** Whether an expression calls a step or the engine: written over, the call would go with it. */
  private callsAPart(node: SyntaxNode) {
    const calls = node.name === "CallExpression" ? [node] : [];
    calls.push(...findAll(node, (candidate) => candidate.name === "CallExpression"));
    return calls.some(
      (call) =>
        primitiveCall(call, this.source, this.imports) !== undefined ||
        stepCall(call, this.source, this.klass) !== undefined,
    );
  }

  private loop(node: SyntaxNode, place: Place): OutlineNode {
    const at = this.source.at(node);
    const body = this.block(node.getChild("Block"), place);
    const each = node.getChild("ForOfSpec") ?? node.getChild("ForInSpec");
    if (each) {
      const over = children(each)
        .filter((child) => child.name !== "const" && child.name !== "let")
        .at(-1);
      // The keys of a `for…in` are no list to choose.
      const list = over && node.getChild("ForOfSpec") ? valueOf(over, this.source) : undefined;
      const calls = over ? this.callsAPart(over) : false;
      return {
        kind: "for",
        at,
        over: over ? this.source.of(over) : "",
        ...(list ? { list } : {}),
        ...(calls ? { calls: true as const } : {}),
        body,
      };
    }
    // `for (let i = 0; i < n; i++)`, `while (…)`, `do … while (…)`: a loop that repeats while its
    // condition holds, said by it. A `for` with no condition repeats until it is left: `true`.
    const condition =
      node.name === "ForStatement" ? forCondition(node.getChild("ForSpec")) : parenthesized(node);
    // The editor writes only the condition of a `while`, whose parentheses hold it whole.
    const written = node.name === "WhileStatement" && condition ? condition : undefined;
    const calls = written ? this.callsAPart(written) : false;
    return {
      kind: "for",
      at,
      over: "",
      while: condition ? this.source.of(condition) : "true",
      ...(written ? { test: valueOf(written, this.source) } : {}),
      ...(calls ? { calls: true as const } : {}),
      body,
    };
  }

  private failure(node: SyntaxNode): OutlineNode {
    const thrown = node.getChild("NewExpression");
    const callee = thrown?.getChild("VariableName");
    const named = callee ? this.source.of(callee) : undefined;
    if (!thrown || !named || (named !== "WorkflowError" && NEST_STATUS[named] === undefined)) {
      return { kind: "code", at: this.source.at(node) };
    }
    // `new ConflictException("…")` has the message first, its status in its name.
    const [status, message] =
      named === "WorkflowError" ? argumentsOf(thrown) : [undefined, argumentsOf(thrown)[0]];
    const code = named === "WorkflowError" ? this.source.literal(status) : NEST_STATUS[named];
    const text = this.source.string(message);
    return {
      kind: "fail",
      at: this.source.at(node),
      ...(typeof code === "number" ? { status: code } : {}),
      ...(text === undefined ? {} : { message: text }),
      ...asCodeOf(this.source, {
        status: typeof code === "number" ? undefined : status,
        message: text === undefined ? message : undefined,
      }),
    };
  }
}

/**
 * The exceptions of Nest that answer with a status, as a workflow written in plain code throws them
 * (ADR 0023): shown as a failure with that status, as `WorkflowError(status, message)` is.
 */
const NEST_STATUS: Record<string, number> = {
  BadRequestException: 400,
  UnauthorizedException: 401,
  ForbiddenException: 403,
  NotFoundException: 404,
  ConflictException: 409,
  UnprocessableEntityException: 422,
};

/** The keyed calls and the emissions of an outline, at any depth. */
export function walkOutline(outline: OutlineNode[], visit: (node: OutlineNode) => void) {
  for (const node of outline) {
    visit(node);
    switch (node.kind) {
      case "step":
        walkOutline(node.undo, visit);
        break;
      case "try":
        walkOutline(node.try, visit);
        walkOutline(node.catch, visit);
        walkOutline(node.finally, visit);
        break;
      case "if":
        walkOutline(node.checks, visit);
        walkOutline(node.whenTrue, visit);
        walkOutline(node.whenFalse, visit);
        break;
      case "for":
        walkOutline(node.body, visit);
        break;
      case "switch":
        for (const one of node.cases) walkOutline(one.body, visit);
        break;
      case "group":
      case "transaction":
        walkOutline(node.body, visit);
        break;
      default:
        break;
    }
  }
}

const NO_CLASS: ClassInfo = { steps: new Map(), fields: new Map(), methods: new Map() };

/** The outline of a `run` method, or of the `run` of `defineWorkflow`. */
export function outlineOf(
  method: SyntaxNode,
  source: Source,
  klass: ClassInfo = NO_CLASS,
  imports: Record<string, string> = {},
  /** Queries written in the method are blocks of their own: the method of a controller's route. */
  inline = false,
) {
  // Its parameters say nothing to the reader: `run(input)`, or `run(_ctx, input)` in defineWorkflow.
  const body = method.getChild("Block");
  if (!body) return [];
  const outline = new OutlineReader(source, klass, imports, inline).block(body, rootPlace());
  markMissingRows(outline, source.of(body));
  return outline;
}

/**
 * The event a setting names: by its name, or by that of its definition (`orderCreatedEvent.name`),
 * found with the project. Empty for anything else.
 */
export function eventNamed(
  node: SyntaxNode | undefined,
  source: Source,
  imports: Record<string, string>,
): { event?: string; reference?: Reference } {
  const literal = source.string(node);
  if (literal !== undefined) return { event: literal };
  const path = source.path(node);
  const local = path?.[0];
  if (path?.length !== 2 || path[1] !== "name" || !local) return {};
  return {
    reference: { local, ...(imports[local] === undefined ? {} : { from: imports[local] }) },
  };
}

/** What `trigger` says, and the route of an HTTP workflow. */
export function triggerOf(
  settings: Map<string, SyntaxNode>,
  source: Source,
  imports: Record<string, string>,
): Trigger {
  const trigger = source.properties(settings.get("trigger"));
  const type = source.string(trigger.get("type"));
  if (type === "http") {
    const route = source.properties(settings.get("route"));
    return {
      type: "http",
      ...(source.string(route.get("method")) ? { method: source.string(route.get("method")) } : {}),
      ...(source.string(route.get("path")) ? { path: source.string(route.get("path")) } : {}),
    };
  }
  if (type === "event") {
    return { type: "event", ...eventNamed(trigger.get("event"), source, imports) };
  }
  if (type === "manual") return { type: "manual" };
  if (type === "cron") {
    const schedule = source.string(trigger.get("schedule"));
    const timezone = source.string(trigger.get("timezone"));
    return { type: "cron", ...(schedule ? { schedule } : {}), ...(timezone ? { timezone } : {}) };
  }
  return type === undefined ? { type: "unknown" } : { type: "unknown", kind: type };
}

/**
 * The key a wait has when none is written: `wait:<event>`, the dots of the event name as `_`.
 * Keys take no dot (the engine joins a group's keys with one), so the key a wait gets by itself
 * must pass the same rule as one typed in the drawer.
 */
export function waitKey(event: string) {
  return `wait:${event.replaceAll(".", "_")}`;
}
