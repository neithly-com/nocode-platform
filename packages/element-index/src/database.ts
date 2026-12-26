import type { SyntaxNode } from "@lezer/common";

import { argumentsOf, awaited, children, findAll, ifBranches, type Source } from "./syntax";
import {
  type DbCondition,
  type DbConditionGroup,
  type DbConnective,
  type DbOperation,
  type DbOperator,
  type Fields,
  MAX_GROUP_DEPTH,
  type Reference,
  type Value,
  type VirtualColumn,
} from "./types";
import { fieldsOf, fieldsOrCode, valueOf } from "./values";
import { isVirtualExpression, virtualExpression } from "./virtual-column";
import {
  asCodeOf,
  type ClassInfo,
  calleeOf,
  functionParts,
  primitiveCall,
  thisMember,
} from "./workflow";

// The steps that read or write the database (ADR 0023: plain Drizzle). The editor reads a known
// subset of it, the forms the generator writes (owner, 2026-12-06): a method whose body is one
// query on the database the class injects, what it does when no row comes back, and what it
// returns. Anything else is code: a chain the subset does not have, a `where` with parentheses in
// parentheses. A query of the subset among other statements is an action of its step (P11), read
// alone; the writer changes in place only the step that is one query (edit-database.ts).

/** Where the operators of a `where` come from. */
export const DRIZZLE_MODULE = "drizzle-orm";
/** The comparisons the editor reads and writes, as Drizzle names them. */
export const DB_OPERATORS = new Set<string>([
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "ilike",
  "inArray",
  "isNull",
  "isNotNull",
]);
/** The comparisons with no value: `isNull(ordersTable.shipped_at)`. */
export const NO_VALUE = new Set<string>(["isNull", "isNotNull"]);
const CONNECTIVES = new Set<string>(["and", "or"]);
/** The type of the database the generator injects: `private readonly db: Db`. */
const DATABASE_TYPE = "Db";

/**
 * The calls of each operation, in their order: those marked optional may be left out. A read and
 * a read of rows have the same calls: what the statement keeps tells them apart. A count and a
 * total read one row with no `limit`: what their `select` asks tells them apart.
 */
const CHAINS: Record<DbOperation["operation"], [string, "optional"?][]> = {
  read: [["select"], ["from"], ["where", "optional"], ["limit"]],
  list: [
    ["select"],
    ["from"],
    ["where", "optional"],
    ["orderBy", "optional"],
    ["limit", "optional"],
    ["offset", "optional"],
  ],
  count: [["select"], ["from"], ["where", "optional"]],
  sum: [["select"], ["from"], ["where", "optional"]],
  insert: [["insert"], ["values"], ["onConflictDoUpdate", "optional"], ["returning", "optional"]],
  update: [["update"], ["set"], ["where", "optional"], ["returning", "optional"]],
  delete: [["delete"], ["where", "optional"], ["returning", "optional"]],
};

/** The call of a chain that names its table. */
export const tableCall = (operation: DbOperation["operation"]) =>
  operation === "insert" || operation === "update" || operation === "delete" ? operation : "from";

/** Whether an operation gives one number: a count of rows, or a total of a column. */
export const isAggregate = (operation: DbOperation["operation"]) =>
  operation === "count" || operation === "sum";

/** The syntax of a database step: what the reader reads, and what the writer changes. */
export interface DbSyntax {
  operation: DbOperation["operation"];
  /** The statement of the query: `await …;`, or `const [row] = await …;`. */
  statement: SyntaxNode;
  /** The name the statement gives what comes back: `[row]` its first row, `rows` all of them. */
  binding?: { name: string; first: boolean };
  /** The statement is `return query;` or `return await query;`: no name holds the rows. */
  returned?: true;
  /** The query, awaited: `this.db.select()…limit(1)`. */
  query: SyntaxNode;
  /** The table it names, in `from`, `insert` or `update`. */
  table: SyntaxNode;
  /** The calls of its chain by their name (`where`, `values`, `set`, `returning`…). */
  calls: Map<string, SyntaxNode>;
  /** What the step does when no row comes back: `if (!row) throw …;` after the query. */
  guard?: SyntaxNode;
  /** The failure that guard throws: `new WorkflowError(…)`. */
  thrown?: SyntaxNode;
}

/** The statements of a body, as the reader reads it: none for one that is not a block. */
const statementsOf = (body: SyntaxNode | null) => (body?.name === "Block" ? children(body) : []);

/** `this.db.update(t).set(…).where(…)` as its calls in order, from a field typed `Db`. */
function chainOf(query: SyntaxNode, source: Source, klass: ClassInfo) {
  const calls: { name: string; call: SyntaxNode }[] = [];
  let node: SyntaxNode | null = query;
  while (node?.name === "CallExpression") {
    const callee = calleeOf(node);
    const property = callee?.lastChild;
    if (callee?.name !== "MemberExpression" || property?.name !== "PropertyName") return undefined;
    calls.unshift({ name: source.of(property), call: node });
    node = callee.firstChild;
  }
  const field = thisMember(node, source);
  if (field !== undefined && klass.fields.get(field)?.local === DATABASE_TYPE) return calls;
  // Inside `this.db.transaction(async (tx) => …)` of a route, `tx` is the same database.
  const root = node?.name === "VariableName" ? source.of(node) : undefined;
  return root !== undefined && transactionNamesAt(query, source, klass).includes(root)
    ? calls
    : undefined;
}

/** The field of the class that holds the database (`db` in `private readonly db: Db`), if it has one. */
export function databaseFieldOf(fields: ReadonlyMap<string, { local?: string } | undefined>) {
  for (const [name, reference] of fields) if (reference?.local === DATABASE_TYPE) return name;
  return undefined;
}

/**
 * The call `this.db.transaction(fn)` a statement of a route is (`await` allowed), with its
 * function: the container its blocks are in. The function is the first argument, where the
 * engine's `transaction(name, fn)` has it second.
 */
export function transactionOf(
  statement: SyntaxNode,
  source: Source,
  klass: ClassInfo,
): { call: SyntaxNode; fn: NonNullable<ReturnType<typeof functionParts>> } | undefined {
  if (statement.name !== "ExpressionStatement") return undefined;
  const call = awaited(statement.firstChild);
  const callee = call?.name === "CallExpression" ? calleeOf(call) : undefined;
  if (!call || callee?.name !== "MemberExpression") return undefined;
  if (source.of(callee.lastChild as SyntaxNode) !== "transaction") return undefined;
  const field = thisMember(callee.firstChild, source);
  if (field === undefined || klass.fields.get(field)?.local !== DATABASE_TYPE) return undefined;
  const fn = functionParts(argumentsOf(call)[0], source);
  return fn?.body.name === "Block" ? { call, fn } : undefined;
}

/**
 * The names that the transactions around `node` give their connection: `tx` for a statement in
 * `await this.db.transaction(async (tx) => { … })`. Read from the syntax around it, so that every
 * reader and writer of a query sees a query of a transaction as it sees one of the method.
 */
export function transactionNamesAt(node: SyntaxNode, source: Source, klass: ClassInfo): string[] {
  const names: string[] = [];
  for (let up = node.parent; up; up = up.parent) {
    if (up.name !== "ArrowFunction" && up.name !== "FunctionExpression") continue;
    const call = up.parent?.name === "ArgList" ? up.parent.parent : undefined;
    const callee = call?.name === "CallExpression" ? calleeOf(call) : undefined;
    if (callee?.name !== "MemberExpression" || callee.lastChild?.name !== "PropertyName") continue;
    if (source.of(callee.lastChild) !== "transaction") continue;
    const field = thisMember(callee.firstChild, source);
    if (field === undefined || klass.fields.get(field)?.local !== DATABASE_TYPE) continue;
    const [name] = functionParts(up, source)?.names ?? [];
    if (name !== undefined) names.push(name);
  }
  return names;
}

/** Whether calls are those of a chain, in its order, each one at most once. */
function follows(calls: { name: string }[], chain: [string, "optional"?][]) {
  let at = 0;
  for (const [name, optional] of chain) {
    if (calls[at]?.name === name) at += 1;
    else if (!optional) return false;
  }
  return at === calls.length;
}

/** The operations a chain may be, those whose calls it has. */
const operationsOf = (calls: { name: string }[]) =>
  (Object.keys(CHAINS) as DbOperation["operation"][]).filter((operation) =>
    follows(calls, CHAINS[operation]),
  );

/** A whole number above 0, as a read of rows takes it in `limit`. */
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

/**
 * Whether each call takes what the subset writes: one table, one object, `limit(1)` for a read
 * of a row, a whole number above 0 for one of rows.
 */
function argumentsFit(
  calls: Map<string, SyntaxNode>,
  source: Source,
  operation: DbOperation["operation"],
) {
  const count = (name: string) => argumentsOf(calls.get(name) as SyntaxNode).length;
  for (const [name, call] of calls) {
    const args = argumentsOf(call);
    if (args.some((arg) => arg.name === "Spread")) return false;
    switch (name) {
      case "select":
      case "returning":
        if (count(name) > 1) return false;
        break;
      case "limit": {
        const count = args.length === 1 ? source.literal(args[0]) : undefined;
        if (operation === "read" ? count !== 1 : !isCount(count)) return false;
        break;
      }
      case "offset": {
        // Only a read of rows pages: a whole number above 0 (none skips none).
        const skipped = args.length === 1 ? source.literal(args[0]) : undefined;
        if (operation !== "list" || !isCount(skipped)) return false;
        break;
      }
      // Read as code: what the form does not write, kept as it is.
      case "orderBy":
        if (args.length === 0) return false;
        break;
      case "from":
      case "insert":
      case "update":
      case "delete":
        if (args.length !== 1 || args[0]?.name !== "VariableName") return false;
        break;
      default:
        if (args.length !== 1) return false;
    }
  }
  return true;
}

/** What a calculation over a column can be: Drizzle's `sum`, `avg`, `min` and `max`. */
export const AGGREGATES = ["sum", "avg", "min", "max"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

/** `count(…)` or `sum(…)` of Drizzle, as the file imports it. */
function drizzleCall(
  node: SyntaxNode | undefined,
  name: string,
  source: Source,
  imports: Record<string, string>,
) {
  const callee = node?.name === "CallExpression" ? calleeOf(node) : undefined;
  return (
    callee?.name === "VariableName" &&
    source.of(callee) === name &&
    imports[name] === DRIZZLE_MODULE
  );
}

/**
 * What `select({ count: count() })` or `select({ total: sum(t.total_cents).mapWith(Number) })`
 * asks, under any name: the rows counted, or a column of the table added up. Drizzle gives a total
 * as a text, which keeps the digits of a `numeric`: the form writes it as a number, and reads that
 * only, as the steps after it would compare it.
 */
function aggregateOf(
  select: SyntaxNode | undefined,
  table: SyntaxNode | undefined,
  source: Source,
  imports: Record<string, string>,
): { operation: "count" } | { operation: "sum"; column: string; function: Aggregate } | undefined {
  const [object, ...more] = select ? argumentsOf(select) : [];
  const [property, ...others] =
    object?.name === "ObjectExpression" ? object.getChildren("Property") : [];
  if (!property || !table || more.length > 0 || others.length > 0) return undefined;
  const entry = source.entry(property);
  const value = entry?.colon ? entry.value : undefined;
  if (!value) return undefined;
  if (drizzleCall(value, "count", source, imports)) {
    return argumentsOf(value).length === 0 ? { operation: "count" } : undefined;
  }
  const callee = value.name === "CallExpression" ? calleeOf(value) : undefined;
  const summed = callee?.name === "MemberExpression" ? callee.firstChild : null;
  const named = summed?.name === "CallExpression" ? calleeOf(summed) : undefined;
  const asked = named?.name === "VariableName" ? source.of(named) : "";
  const [number, ...rest] = argumentsOf(value);
  if (
    callee?.lastChild?.name !== "PropertyName" ||
    source.of(callee.lastChild) !== "mapWith" ||
    number?.name !== "VariableName" ||
    source.of(number) !== "Number" ||
    rest.length > 0 ||
    !summed ||
    !AGGREGATES.includes(asked as Aggregate) ||
    !drizzleCall(summed, asked, source, imports)
  ) {
    return undefined;
  }
  const [column, ...beyond] = argumentsOf(summed);
  const path = source.path(column);
  return path?.length === 2 && path[0] === source.of(table) && beyond.length === 0
    ? { operation: "sum", column: path[1] as string, function: asked as Aggregate }
    : undefined;
}

/**
 * The statement of a query: `await q;`, `const [row] = await q;` (`const rows = await q;`), or
 * `return q;` (`return await q;`). Undefined for any other: `let`, a type, several names, no `await`.
 */
function queryStatement(
  statement: SyntaxNode,
  source: Source,
  returns: boolean,
):
  | { query: SyntaxNode | null; binding?: { name: string; first: boolean }; returned?: true }
  | undefined {
  // A return gives the rows of the query as they are, no name holds them.
  if (returns && statement.name === "ReturnStatement") {
    // `return q;` hands the promise to the caller, `return await q;` its rows: the same read.
    const [, value, ...rest] = children(statement).filter((part) => part.name !== ";");
    if (!value || rest.length > 0) return undefined;
    return { query: value.name === "AwaitExpression" ? value.lastChild : value, returned: true };
  }
  if (statement.name === "ExpressionStatement") {
    const awaiting = statement.firstChild;
    if (awaiting?.name !== "AwaitExpression") return undefined;
    return { query: awaiting.lastChild, binding: undefined };
  }
  if (statement.name !== "VariableDeclaration") return undefined;
  const [kind, pattern, equals, value, ...rest] = children(statement);
  if (
    kind?.name !== "const" ||
    equals?.name !== "Equals" ||
    value?.name !== "AwaitExpression" ||
    rest.length > 0
  ) {
    return undefined;
  }
  if (pattern?.name === "VariableDefinition") {
    return { query: value.lastChild, binding: { name: source.of(pattern), first: false } };
  }
  const [only, ...others] = pattern?.name === "ArrayPattern" ? children(pattern) : [];
  if (only?.name !== "VariableDefinition" || others.length > 0) return undefined;
  return { query: value.lastChild, binding: { name: source.of(only), first: true } };
}

/**
 * `if (!row) throw …;` for the first row, `if (rows.length === 0) throw …;` for all of them, with
 * or without braces: the thrown value, when the statement is that.
 */
function guardOf(
  statement: SyntaxNode | undefined,
  binding: { name: string; first: boolean },
  source: Source,
) {
  if (statement?.name !== "IfStatement") return undefined;
  const { test, thenBranch, elseBranch } = ifBranches(statement);
  const [inner, ...more] = test ? children(test) : [];
  if (!inner || more.length > 0 || elseBranch) return undefined;
  const tested = binding.first
    ? inner.name === "UnaryExpression" &&
      source.of(inner.firstChild ?? inner) === "!" &&
      inner.lastChild?.name === "VariableName" &&
      source.of(inner.lastChild) === binding.name
    : inner.name === "BinaryExpression" &&
      source.path(inner.firstChild)?.join(".") === `${binding.name}.length` &&
      source.of(inner.firstChild?.nextSibling ?? inner) === "===" &&
      source.literal(inner.lastChild) === 0;
  if (!tested) return undefined;
  const [thrown, ...others] =
    thenBranch?.name === "Block" ? children(thenBranch) : thenBranch ? [thenBranch] : [];
  if (thrown?.name !== "ThrowStatement" || others.length > 0) return undefined;
  return thrown.getChild("NewExpression") ?? thrown;
}

/** Whether what a step returns only reads names: no call, no `await`, nothing it changes. */
const EFFECTS = new Set([
  "CallExpression",
  "NewExpression",
  "AwaitExpression",
  "ArrowFunction",
  "FunctionExpression",
  "ClassExpression",
  "AssignmentExpression",
  "UpdateExpression",
  "TaggedTemplateExpression",
]);
export const plainReturn = (statement: SyntaxNode) =>
  statement.name === "ReturnStatement" &&
  findAll(statement, (node) => EFFECTS.has(node.name)).length === 0;

/** Whether a failure is the engine's: `new WorkflowError(…)`, as a Échouer of `run` is read. */
const isWorkflowError = (thrown: SyntaxNode, source: Source) =>
  thrown.name === "NewExpression" &&
  thrown.getChild("VariableName") !== null &&
  source.of(thrown.getChild("VariableName") as SyntaxNode) === "WorkflowError";

/** `await emit(…);`, which a transaction sends with its writes. */
const emits = (statement: SyntaxNode, source: Source, imports: Record<string, string>) =>
  statement.name === "ExpressionStatement" &&
  statement.firstChild?.name === "AwaitExpression" &&
  primitiveCall(statement.firstChild.lastChild, source, imports) === "emit";

/**
 * The syntax of the database step whose body this is, when it is one of the subset: the query,
 * what it does when no row comes back, the events it emits (its `emits`), what it returns.
 */
export function dbSyntaxOf(
  body: SyntaxNode | null,
  source: Source,
  klass: ClassInfo,
  imports: Record<string, string>,
): DbSyntax | undefined {
  const [statement, ...after] = statementsOf(body);
  if (!statement) return undefined;
  const syntax = dbQueryOf(statement, after[0], source, klass, imports, true);
  if (!syntax) return undefined;
  // Nothing runs after a return.
  if (syntax.returned && after.length > 0) return undefined;
  // After the query and its check: its emissions, then what it returns.
  const tail = syntax.guard ? after.slice(1) : after;
  const sent = tail.findIndex((other) => !emits(other, source, imports));
  const rest = sent === -1 ? [] : tail.slice(sent);
  if (rest.length > 1 || (rest[0] && !plainReturn(rest[0]))) return undefined;
  return syntax;
}

/**
 * The syntax of one query of the subset: the statement it is, and its check when `next` is one.
 * A step's actions are read so, one statement after the other (P11).
 */
export function dbQueryOf(
  statement: SyntaxNode,
  next: SyntaxNode | undefined,
  source: Source,
  klass: ClassInfo,
  imports: Record<string, string>,
  returns = false,
): DbSyntax | undefined {
  const written = queryStatement(statement, source, returns);
  if (!written?.query) return undefined;
  const chain = chainOf(written.query, source, klass);
  if (!chain) return undefined;
  const calls = new Map(chain.map(({ name, call }) => [name, call]));
  const { binding, returned } = written;
  const from = calls.get("from");
  const aggregate = aggregateOf(calls.get("select"), from && argumentsOf(from)[0], source, imports);
  // What comes back: a read takes its first row, a read of rows keeps them all under a name, a
  // count or a total the one row of its number; a write gives rows only with `returning`, an
  // insert its one row.
  const operation = operationsOf(chain).find((candidate) => {
    // A return gives rows, whatever their number: a read of rows, or a write that gives them back.
    if (returned) {
      const gives = calls.has("returning") && candidate !== "insert" && candidate !== "read";
      return candidate === "list" || (gives && !isAggregate(candidate));
    }
    if (candidate === "read") return binding?.first === true;
    if (isAggregate(candidate))
      return binding?.first === true && aggregate?.operation === candidate;
    if (candidate === "list") return binding !== undefined && !binding.first;
    if (!binding) return true;
    return calls.has("returning") && (candidate !== "insert" || binding.first);
  });
  if (!operation || !argumentsFit(calls, source, operation)) return undefined;
  // A count or a total always has its row: a check of it is code.
  const thrown = binding && !isAggregate(operation) ? guardOf(next, binding, source) : undefined;
  // An insert's check that its row came back (the generator writes one) is not a failure of the
  // run: an insert always gives its row. A read or an update fails as the engine's failure only.
  if (thrown && operation !== "insert" && !isWorkflowError(thrown, source)) return undefined;
  const table = argumentsOf(calls.get(tableCall(operation)) as SyntaxNode)[0];
  if (!table) return undefined;
  return {
    operation,
    statement,
    ...(binding ? { binding } : {}),
    ...(returned ? { returned } : {}),
    query: written.query,
    table,
    calls,
    ...(thrown ? { guard: next as SyntaxNode } : {}),
    ...(thrown && operation !== "insert" ? { thrown } : {}),
  };
}

/**
 * `%`, `_` and `\` in a pattern of `ilike`: any text, any one character, and what makes either
 * a character like the others (Postgres's default escape).
 */
export const likeEscaped = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/**
 * The text a pattern `%…%` looks for, its escapes read (`\%` is `%`). Undefined for another
 * pattern: one with a `%` or a `_` inside that matches anything, which « contient » cannot say.
 */
function containedIn(pattern: string) {
  if (pattern.length < 2 || !pattern.startsWith("%") || !pattern.endsWith("%")) return undefined;
  const inner = pattern.slice(1, -1);
  let text = "";
  for (let at = 0; at < inner.length; at += 1) {
    const character = inner[at] as string;
    if (character === "%" || character === "_") return undefined;
    if (character === "\\") {
      at += 1;
      // The last `%` escaped: the pattern ends with a `%` of the text, not with any text.
      if (at === inner.length) return undefined;
    }
    text += inner[at];
  }
  return text;
}

/**
 * What `ilike` looks for as « contient » reads it: a text between `%` (`"%paid%"`), or a name or
 * an expression between them in a template (`` `%${input.name}%` ``), whose `%` and `_` are not
 * escaped. Undefined for any other pattern.
 */
function containedValue(node: SyntaxNode, source: Source): Value | undefined {
  const parts = node.name === "TemplateString" ? node.getChildren("Interpolation") : [];
  if (parts.length > 0) {
    const [part] = parts as [SyntaxNode];
    const expression = part.firstChild?.nextSibling;
    const text = source.of(node);
    const held =
      parts.length === 1 &&
      !node.getChild("Escape") &&
      text.slice(0, part.from - node.from) === "`%" &&
      text.slice(part.to - node.from) === "%`" &&
      expression?.nextSibling?.name === "InterpolationEnd";
    const value = held ? valueOf(expression, source) : undefined;
    return value?.kind === "fixed" ? undefined : value;
  }
  const pattern = source.cooked(node);
  const text = pattern === undefined ? undefined : containedIn(pattern);
  return text === undefined
    ? undefined
    : { kind: "fixed", code: JSON.stringify(text), fixed: text };
}

/**
 * `eq(ordersTable.id, orderId)`: an operator of Drizzle, a column of the table, a value; none for
 * `isNull` and `isNotNull`. `ilike` is read as « contient » only, `inArray` only with a list or a
 * name.
 */
function conditionOf(
  node: SyntaxNode,
  table: string,
  source: Source,
  imports: Record<string, string>,
): DbCondition | undefined {
  if (node.name !== "CallExpression") return undefined;
  const callee = calleeOf(node);
  const operator = callee?.name === "VariableName" ? source.of(callee) : undefined;
  if (
    operator === undefined ||
    !DB_OPERATORS.has(operator) ||
    imports[operator] !== DRIZZLE_MODULE
  ) {
    return undefined;
  }
  const [column, value, ...more] = argumentsOf(node);
  const path = source.path(column);
  if (!column || more.length > 0 || path?.length !== 2 || path[0] !== table) return undefined;
  const condition = { column: path[1] as string, operator: operator as DbOperator };
  if (NO_VALUE.has(operator)) return value ? undefined : condition;
  if (!value || value.name === "Spread") return undefined;
  if (operator === "ilike") {
    const contained = containedValue(value, source);
    return contained && { ...condition, value: contained };
  }
  const read = valueOf(value, source);
  // A list, or a name that holds one: a fixed value is none.
  if (operator === "inArray" && read.kind === "fixed") return undefined;
  return { ...condition, value: read };
}

/** `and(…)` or `or(…)` of Drizzle, as the file imports them: how its arguments hold together. */
export function connectiveOf(
  node: SyntaxNode | undefined,
  source: Source,
  imports: Record<string, string>,
): DbConnective | undefined {
  const callee = node?.name === "CallExpression" ? calleeOf(node) : undefined;
  const name = callee?.name === "VariableName" ? source.of(callee) : undefined;
  return name !== undefined && CONNECTIVES.has(name) && imports[name] === DRIZZLE_MODULE
    ? (name as DbConnective)
    : undefined;
}

/** `or(eq(…), lt(…))`: conditions in parentheses, each a comparison of a column. */
function groupOf(
  node: SyntaxNode,
  table: string,
  source: Source,
  imports: Record<string, string>,
  depth = 1,
): DbConditionGroup | undefined {
  const connective = connectiveOf(node, source, imports);
  if (!connective || depth > MAX_GROUP_DEPTH) return undefined;
  const conditions = argumentsOf(node).map(
    (arg) =>
      conditionOf(arg, table, source, imports) ?? groupOf(arg, table, source, imports, depth + 1),
  );
  return conditions.length > 0 && conditions.every((condition) => condition !== undefined)
    ? { connective, conditions }
    : undefined;
}

/**
 * What a `where` asks, condition by condition: one, or those of the `and(…)` or `or(…)` it is,
 * each a condition or a group of them; its code else.
 */
function whereOf(
  where: SyntaxNode | undefined,
  table: string,
  source: Source,
  imports: Record<string, string>,
): NonNullable<DbOperation["where"]> {
  if (!where) return { connective: "and", conditions: [] };
  const one = conditionOf(where, table, source, imports);
  if (one) return { connective: "and", conditions: [one] };
  const connective = connectiveOf(where, source, imports);
  if (connective) {
    const conditions = argumentsOf(where).map(
      (arg) => conditionOf(arg, table, source, imports) ?? groupOf(arg, table, source, imports),
    );
    if (conditions.length > 0 && conditions.every((condition) => condition !== undefined)) {
      return { connective, conditions };
    }
  }
  return { code: source.of(where).trim() };
}

/**
 * The columns `select({ id: ordersTable.id })` keeps, in its order, each a column of the table
 * under its own name; undefined for any other object (a column renamed, `sql`, a spread, none).
 */
function keptOf(node: SyntaxNode, table: string, source: Source) {
  if (node.name !== "ObjectExpression") return undefined;
  const kept: string[] = [];
  for (const property of node.getChildren("Property")) {
    const entry = source.entry(property);
    const path = entry?.colon && entry.value ? source.path(entry.value) : undefined;
    if (
      !entry ||
      path?.length !== 2 ||
      path[0] !== table ||
      path[1] !== entry.key ||
      kept.includes(entry.key)
    ) {
      return undefined;
    }
    kept.push(entry.key);
  }
  return kept.length > 0 ? kept : undefined;
}

/**
 * What `select({ id: t.id, full: sql<string>\`${t.first} || ' ' || ${t.last}\` })` gives: the
 * columns kept under their own name, and the columns it computes (#519), in each their expression
 * over the columns. Undefined for any other object, where the code view keeps the say.
 */
function selectedOf(node: SyntaxNode, table: string, source: Source) {
  if (node.name !== "ObjectExpression") return undefined;
  const kept: string[] = [];
  const virtual: VirtualColumn[] = [];
  for (const property of node.getChildren("Property")) {
    const entry = source.entry(property);
    if (!entry?.colon || !entry.value) return undefined;
    if (kept.includes(entry.key) || virtual.some((each) => each.name === entry.key)) {
      return undefined;
    }
    if (entry.value.name === "TaggedTemplateExpression") {
      const tag = entry.value.firstChild;
      const template = entry.value.lastChild;
      if (!tag || template?.name !== "TemplateString" || !/^sql\b/.test(source.of(tag))) {
        return undefined;
      }
      const expression = virtualExpression(source.of(template), table);
      if (expression === undefined || !isVirtualExpression(expression)) return undefined;
      virtual.push({ name: entry.key, expression, code: source.of(entry.value) });
      continue;
    }
    const path = source.path(entry.value);
    if (path?.length !== 2 || path[0] !== table || path[1] !== entry.key) return undefined;
    kept.push(entry.key);
  }
  return kept.length + virtual.length > 0 ? { kept, virtual } : undefined;
}

/** The `kept` of a select, and the columns it computes when it has some. */
function keptOfSelect(selected: SyntaxNode, table: string, source: Source) {
  const read = selectedOf(selected, table, source);
  if (!read) return { kept: { code: source.of(selected).trim() } };
  return { kept: read.kept, ...(read.virtual.length > 0 ? { virtual: read.virtual } : {}) };
}

/**
 * The key and the columns of a clause written as the drawer's form writes it: `{ target: t.key,
 * set: { a: <what values gives a>, … } }`, or `set: { key: t.key }` for none. Nothing for another
 * shape, which stays code.
 */
function conflictForm(
  clause: SyntaxNode,
  table: string,
  values: Fields | undefined,
  source: Source,
): { key: string; columns: string[] } | { key?: undefined } {
  const properties = source.properties(clause);
  const path = source.path(properties.get("target"));
  const set = properties.get("set");
  if (properties.size !== 2 || path?.length !== 2 || path[0] !== table || !set) return {};
  const key = path[1] as string;
  const written = fieldsOf(set, source);
  if (!written) return {};
  const given = values && "fields" in values ? values.fields : [];
  const columns: string[] = [];
  for (const field of written) {
    const same = given.find((one) => one.name === field.name)?.value.code === field.value.code;
    if (same) columns.push(field.name);
    else if (!(field.name === key && field.value.code === `${table}.${key}`)) return {};
  }
  // The key alone, mapped to itself, is the form with no column to update.
  return written.length > 0 ? { key, columns } : {};
}

/** What a database step does, read from its syntax. */
export function dbOperationOf(
  syntax: DbSyntax,
  source: Source,
  imports: Record<string, string>,
): DbOperation {
  const { operation, calls, thrown } = syntax;
  const local = source.of(syntax.table);
  const table: Reference = {
    local,
    ...(imports[local] === undefined ? {} : { from: imports[local] }),
  };
  const where = calls.get("where");
  const written = calls.get(operation === "insert" ? "values" : "set");
  const values = written ? argumentsOf(written)[0] : undefined;
  const select = calls.get("select");
  const selected = select ? argumentsOf(select)[0] : undefined;
  const clause = operation === "insert" ? calls.get("onConflictDoUpdate") : undefined;
  const conflict = clause ? argumentsOf(clause)[0] : undefined;
  const returning = calls.get("returning");
  const back = returning ? argumentsOf(returning)[0] : undefined;
  const limit = calls.get("limit");
  const count = operation === "list" && limit ? source.literal(argumentsOf(limit)[0]) : undefined;
  const offset = calls.get("offset");
  const skipped = offset ? source.literal(argumentsOf(offset)[0]) : undefined;
  const order = calls.get("orderBy");
  const aggregate =
    operation === "sum" ? aggregateOf(select, syntax.table, source, imports) : undefined;
  const [status, message] = thrown ? argumentsOf(thrown) : [];
  const code = source.literal(status);
  const text = source.string(message);
  return {
    operation,
    at: source.at(syntax.query),
    table,
    ...(operation === "insert"
      ? {}
      : { where: whereOf(where ? argumentsOf(where)[0] : undefined, local, source, imports) }),
    ...(values ? { values: fieldsOrCode(values, source) } : {}),
    ...(conflict
      ? {
          conflict: {
            code: source.of(conflict).trim(),
            ...conflictForm(
              conflict,
              local,
              values ? fieldsOrCode(values, source) : undefined,
              source,
            ),
          },
        }
      : {}),
    ...(selected && !isAggregate(operation) ? keptOfSelect(selected, local, source) : {}),
    ...(returning
      ? {
          returned: back
            ? (keptOf(back, local, source) ?? { code: source.of(back).trim() })
            : "all",
        }
      : {}),
    ...(aggregate?.operation === "sum"
      ? {
          summed: aggregate.column,
          ...(aggregate.function === "sum" ? {} : { aggregate: aggregate.function }),
        }
      : {}),
    ...(isCount(count) ? { limit: count } : {}),
    ...(isCount(skipped) ? { offset: skipped } : {}),
    ...(order
      ? {
          order: {
            code: argumentsOf(order)
              .map((arg) => source.of(arg).trim())
              .join(", "),
          },
        }
      : {}),
    ...(thrown
      ? {
          noRow: {
            ...(typeof code === "number" ? { status: code } : {}),
            ...(text === undefined ? {} : { message: text }),
            ...asCodeOf(source, {
              status: typeof code === "number" ? undefined : status,
              message: text === undefined ? message : undefined,
            }),
          },
        }
      : {}),
  };
}
