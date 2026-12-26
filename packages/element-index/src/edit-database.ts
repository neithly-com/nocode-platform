import type { SyntaxNode } from "@lezer/common";

import {
  connectiveOf,
  DB_OPERATORS,
  type DbSyntax,
  dbQueryOf,
  dbSyntaxOf,
  DRIZZLE_MODULE,
  isAggregate,
  likeEscaped,
  NO_VALUE,
  tableCall,
} from "./database";
import type { DatabaseEdit, DbConditionInput, ValueEdit, WhereLayout } from "./edit";
import {
  dropUnusedImports,
  ensureImport,
  LINE_WIDTH,
  swapImport,
  syncImports,
} from "./edit-imports";
import { setProperty, writeFailure } from "./edit-options";
import { type Values, valuesAt } from "./edit-pass";
import { renamePart } from "./edit-rename";
import {
  checkExpression,
  checkStatus,
  IDENTIFIER,
  indentOf,
  linesOf,
  quoted,
  Refusal,
  refuse,
  removeLines,
  same,
  statementOf,
  type Writer,
} from "./edit-writer";
import { importsOf, type WorkflowIn } from "./read-file";
import { say } from "./say";
import { scopeAt } from "./scope";
import { readableColumnsOf, secretColumnsOf } from "./step-secrets";
import { argumentsOf, children, findAll, readsName } from "./syntax";
import {
  type OutlineNode,
  type DbCondition,
  type DbConditionGroup,
  type DbOperation,
  type DbWhere,
  flatConditions,
  MAX_GROUP_DEPTH,
} from "./types";
import { fieldsOf } from "./values";
import { virtualSql } from "./virtual-column";
import { calleeOf, ENGINE_MODULE } from "./workflow";

// The steps that read or write the database, in the forms the reader knows (database.ts): the
// conditions of their `where`, the columns they write, and what they do when no row comes back.
// Each change is made where the code has it; the operators of Drizzle a `where` uses are
// imported, and those it no longer uses taken out.

/** Makes an edit of a database step. */
export function editDatabase(writer: Writer, edit: DatabaseEdit) {
  switch (edit.kind) {
    case "where":
      setCondition(writer, edit);
      break;
    case "connective":
      setConnective(writer, edit);
      break;
    case "arrange":
      setArrangement(writer, edit);
      break;
    case "no-row":
      setNoRow(writer, edit);
      break;
    case "conflict":
    case "conflict-form":
      setConflict(writer, edit);
      break;
    case "table":
      setTable(writer, edit);
      break;
    case "kept":
      setKept(writer, edit);
      break;
    case "virtual-add":
    case "virtual-remove":
      setVirtual(writer, edit);
      break;
    case "limit":
      setLimit(writer, edit);
      break;
    case "summed":
      setSummed(writer, edit);
      break;
    case "aggregate":
      setAggregate(writer, edit);
      break;
    case "offset":
      setOffset(writer, edit);
      break;
  }
}

const KEPT_BY_A_READ = () => say("database.keptOf");
const LIMIT_OF_A_LIST = () => say("database.limitOf");
const SUMMED_BY_A_TOTAL = () => say("database.summedOf");

/** The column a total adds up, inside its `select`: `sum(ordersTable.quantity)`. */
function setSummed(writer: Writer, edit: Extract<DatabaseEdit, { kind: "summed" }>) {
  const { syntax } = databaseStep(writer, edit.at, edit.undo, SUMMED_BY_A_TOTAL());
  if (syntax.operation !== "sum") refuse(SUMMED_BY_A_TOTAL());
  const { column } = edit;
  if (!IDENTIFIER.test(column)) refuse(say("database.notColumn", { name: column }));
  // The reader read it so (aggregateOf): `{ total: sum(t.c).mapWith(Number) }`.
  const select = syntax.calls.get("select") as SyntaxNode;
  const property = argumentsOf(select)[0]?.getChild("Property");
  const value = property ? writer.source.entry(property)?.value : undefined;
  const summed = value ? calleeOf(value)?.firstChild : undefined;
  const name = summed ? argumentsOf(summed)[0]?.lastChild : undefined;
  if (name?.name !== "PropertyName") refuse(SUMMED_BY_A_TOTAL());
  writer.change(name.from, name.to, column);
}

/**
 * How a calculation goes: the Drizzle function its `select` calls (`sum`, `avg`, `min`, `max`),
 * with its import, the old one going when nothing else reads it.
 */
function setAggregate(writer: Writer, edit: Extract<DatabaseEdit, { kind: "aggregate" }>) {
  const { syntax } = databaseStep(writer, edit.at, edit.undo, SUMMED_BY_A_TOTAL());
  if (syntax.operation !== "sum") refuse(SUMMED_BY_A_TOTAL());
  const select = syntax.calls.get("select") as SyntaxNode;
  const property = argumentsOf(select)[0]?.getChild("Property");
  const value = property ? writer.source.entry(property)?.value : undefined;
  const summed = value ? calleeOf(value)?.firstChild : undefined;
  const name = summed ? calleeOf(summed) : undefined;
  if (name?.name !== "VariableName") refuse(SUMMED_BY_A_TOTAL());
  const old = writer.source.of(name);
  if (old === edit.function) return;
  writer.change(name.from, name.to, edit.function);
  swapImport(writer, old, edit.function, DRIZZLE_MODULE, [{ from: name.from, to: name.to }]);
}

/**
 * How many rows a read of rows gives at most: `limit(20)`, changed where it is or added at the end
 * of its chain; taken off for all of them.
 */
function setLimit(writer: Writer, edit: Extract<DatabaseEdit, { kind: "limit" }>) {
  const { syntax } = databaseStep(writer, edit.at, edit.undo, LIMIT_OF_A_LIST());
  if (syntax.operation !== "list") refuse(LIMIT_OF_A_LIST());
  const { limit } = edit;
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) {
    refuse(say("database.limit"));
  }
  const call = syntax.calls.get("limit");
  if (limit === undefined) {
    if (!call) return;
    // `limit` goes, from the end of the call before it: its line with it, in a chain.
    const before = calleeOf(call)?.firstChild as SyntaxNode;
    writer.change(before.to, call.to, "");
    return;
  }
  if (call) {
    const list = call.getChild("ArgList") as SyntaxNode;
    writer.change(list.from, list.to, `(${limit})`);
  } else {
    writer.change(syntax.query.to, syntax.query.to, `.limit(${limit})`);
  }
}

/**
 * How many rows a read of rows skips (#522): `offset(20)`, changed where it is or added at the end
 * of its chain, after its `limit`; taken off for none.
 */
function setOffset(writer: Writer, edit: Extract<DatabaseEdit, { kind: "offset" }>) {
  const { syntax } = databaseStep(writer, edit.at, edit.undo, LIMIT_OF_A_LIST());
  if (syntax.operation !== "list") refuse(LIMIT_OF_A_LIST());
  const { offset } = edit;
  if (offset !== undefined && !(Number.isInteger(offset) && offset >= 1)) {
    refuse(say("database.offset"));
  }
  const call = syntax.calls.get("offset");
  if (offset === undefined) {
    if (!call) return;
    const before = calleeOf(call)?.firstChild as SyntaxNode;
    writer.change(before.to, call.to, "");
    return;
  }
  if (call) {
    const list = call.getChild("ArgList") as SyntaxNode;
    writer.change(list.from, list.to, `(${offset})`);
  } else {
    writer.change(syntax.query.to, syntax.query.to, `.offset(${offset})`);
  }
}

/**
 * The columns a read keeps, in its `select`: `select({ id: ordersTable.id })`, each under its own
 * name, or `select()` for all of them. On one line when it fits there, a column a line else, as
 * the formatter writes them.
 */
function setKept(writer: Writer, edit: Extract<DatabaseEdit, { kind: "kept" }>) {
  const step = databaseStep(writer, edit.at, edit.undo, KEPT_BY_A_READ());
  const { database, syntax } = step;
  const read = syntax.operation === "read" || syntax.operation === "list";
  const write = ["insert", "update", "delete"].includes(syntax.operation);
  if (!read && !write) refuse(KEPT_BY_A_READ());
  // A read keeps them in its `select`, a write gives them back in its `returning` (ADR 0019).
  if (write) {
    if (edit.columns?.length === 0) return stopReturning(writer, step);
    startReturning(writer, step, edit.columns);
  }
  const list = syntax.calls.get(read ? "select" : "returning")?.getChild("ArgList");
  // A write without `returning` has just been given one, columns included.
  if (write && !list) return;
  if (!list) refuse(KEPT_BY_A_READ());
  // The columns it computes stay as written, after the others.
  const virtual = read ? (database.virtual ?? []) : [];
  const secret = secretColumnsOf(writer, database.table.local);
  if (edit.columns) {
    const columns = [...new Set(edit.columns)];
    if (columns.length === 0 && virtual.length === 0) {
      refuse(say("database.keepsOne"));
    }
    checkColumns(columns);
    const kept = columns.find((column) => secret.includes(column));
    if (kept !== undefined) refuse(say("database.secretKept", { name: kept }));
    writeSelect(writer, list, database.table.local, columns, virtual);
  } else if (secret.length > 0) {
    // All of them but the secret ones (#1622): `select()` would give the password hash too.
    const readable = readableColumnsOf(writer, database.table.local) ?? [];
    if (readable.length === 0) refuse(say("database.noReadable", { name: database.table.local }));
    writeSelect(writer, list, database.table.local, readable, virtual);
  } else if (virtual.length > 0) {
    // All of them, and the computed ones: `select()` would drop them.
    refuse(say("database.virtualAll"));
  } else {
    writer.change(list.from + 1, list.to - 1, "");
  }
}

function checkColumns(columns: readonly string[]) {
  for (const column of columns) {
    if (!IDENTIFIER.test(column)) refuse(say("database.notColumn", { name: column }));
  }
}

type Step = ReturnType<typeof databaseStep>;

/** The calls `run` makes to the method of a step, each with the statement that holds it. */
function stepCalls(writer: Writer, { workflow, name }: Step) {
  return findAll(writer.runOf(workflow), (node) => node.name === "CallExpression")
    .filter((call) => writer.source.of(calleeOf(call) as SyntaxNode) === `this.${name}`)
    .map((call) => {
      // Without its `await`, the call stands for itself: what holds it reads it.
      const awaiting = call.parent?.name === "AwaitExpression" ? call.parent : call;
      return { awaiting, statement: awaiting.parent as SyntaxNode };
    });
}

/** `candidate`, or the first of `candidate2`, `candidate3`… the block of `at` has not, nor `given`. */
function freeIn(
  writer: Writer,
  block: SyntaxNode,
  at: number,
  candidate: string,
  given: ReadonlySet<string> = new Set(),
) {
  const taken = new Set([...scopeAt(writer.source, at).map((known) => known.name), ...given]);
  for (const node of findAll(block, (node) => node.name === "VariableDefinition")) {
    taken.add(writer.source.of(node));
  }
  let name = candidate;
  for (let count = 2; taken.has(name); count += 1) name = `${candidate}${count}`;
  return name;
}

/**
 * A write made to give its rows: `returning` on its query, what it gives bound and returned by its
 * step, and kept under the name of the step where `run` calls it, for the steps after. A step that
 * returns something already is left as it is.
 */
function startReturning(writer: Writer, step: Step, columns: readonly string[] | undefined) {
  if (step.inline) refuse(say("database.inRoute"));
  const { database, syntax, body } = step;
  const { binding, statement } = syntax;
  const returns = findAll(body, (node) => node.name === "ReturnStatement");
  if (!syntax.calls.has("returning")) {
    // A step that returns something of its own would keep the rows to itself.
    if (returns.length > 0) refuse(say("database.ownReturn"));
    const at = syntax.query.to;
    if (columns) {
      checkColumns(columns);
      const properties = columns.map((column) => `${column}: ${database.table.local}.${column}`);
      writer.change(at, at, `.returning({ ${properties.join(", ")} })`);
    } else writer.change(at, at, ".returning()");
  }
  if (returns.length > 0) return;
  const one = syntax.operation === "insert";
  const name = binding?.name ?? freeIn(writer, body, statement.from, one ? "row" : "rows");
  if (!binding) {
    writer.change(statement.from, statement.from, `const ${one ? `[${name}]` : name} = `);
  }
  // `?? null`: the journal keeps what a step gives, and keeps no undefined.
  const given = (binding ? binding.first : one) ? `${name} ?? null` : name;
  const last = children(body).at(-1) as SyntaxNode;
  const indent = indentOf(writer.lineAt(statement.from).text);
  writer.change(last.to, last.to, `\n${indent}return ${given};`);
  const run = writer.runOf(step.workflow);
  // The names given here are not in the tree yet: a step called twice takes two.
  const named = new Set<string>();
  for (const call of stepCalls(writer, step)) {
    if (call.statement.name !== "ExpressionStatement") continue;
    const kept = freeIn(writer, run, call.statement.from, step.name, named);
    named.add(kept);
    writer.change(call.statement.from, call.statement.from, `const ${kept} = `);
  }
}

/**
 * The other way round, for « None »: the step gives nothing again. Refused when something else
 * reads the rows: a failure when there is none, or a step after this one.
 */
function stopReturning(writer: Writer, step: Step) {
  const { syntax, body } = step;
  const returning = syntax.calls.get("returning");
  if (!returning) return;
  const { binding, statement, guard } = syntax;
  const refusal = () => refuse(say("database.returnedRead"));
  if (syntax.returned) refusal();
  if (guard) refusal();
  const returns = findAll(body, (node) => node.name === "ReturnStatement");
  if (binding) {
    const [only, ...others] = returns;
    const value = only ? writer.source.of(only) : "";
    const given = new RegExp(`^return ${binding.name}( \\?\\? null)?;?$`);
    if (others.length > 0 || (only && !given.test(value))) refusal();
    const awaited = statement.getChild("AwaitExpression") as SyntaxNode;
    const ignored = [{ from: statement.from, to: awaited.from }, ...returns];
    if (reads(writer, body, binding.name, ignored)) refusal();
    const run = writer.runOf(step.workflow);
    for (const call of stepCalls(writer, step)) {
      // Awaited alone, its rows go nowhere; anywhere but under a name, they are read.
      if (call.statement.name === "ExpressionStatement") continue;
      if (call.statement.name !== "VariableDeclaration") refusal();
      const named = call.statement.getChild("VariableDefinition");
      if (!named || reads(writer, run, writer.source.of(named), [])) refusal();
      writer.change(call.statement.from, call.awaiting.from, "");
    }
    writer.change(statement.from, awaited.from, "");
    if (only) {
      const lines = linesOf(writer, only) ?? refuse(say("database.returnedRead"));
      removeLines(writer, lines.from, lines.to);
    }
  }
  const before = calleeOf(returning)?.firstChild as SyntaxNode;
  writer.change(before.to, returning.to, "");
}

/** The object of a `select`: the columns by their names, then the columns it computes. */
function writeSelect(
  writer: Writer,
  list: SyntaxNode,
  table: string,
  columns: readonly string[],
  virtual: readonly { name: string; code: string }[],
) {
  const properties = [
    ...columns.map((column) => `${column}: ${table}.${column}`),
    ...virtual.map((each) => `${each.name}: ${each.code}`),
  ];
  const single = `{ ${properties.join(", ")} }`;
  const line = writer.lineAt(list.from);
  const indent = indentOf(line.text);
  const width = line.text.length - (list.to - list.from - 2) + single.length;
  const written =
    width <= LINE_WIDTH
      ? single
      : `{\n${properties.map((property) => `${indent}${writer.unit}${property},`).join("\n")}\n${indent}}`;
  writer.change(list.from + 1, list.to - 1, written);
}

/**
 * A column a read computes, added to its `select` or taken off it (#519). Added to a read of all
 * the columns, the select lists them first, as it must to say one more.
 */
function setVirtual(
  writer: Writer,
  edit: Extract<DatabaseEdit, { kind: "virtual-add" | "virtual-remove" }>,
) {
  const { database, syntax } = databaseStep(writer, edit.at, edit.undo, KEPT_BY_A_READ());
  const list = syntax.calls.get("select")?.getChild("ArgList");
  const read = syntax.operation === "read" || syntax.operation === "list";
  if (!read || !list) refuse(KEPT_BY_A_READ());
  if (database.kept && "code" in database.kept) refuse(KEPT_BY_A_READ());
  const own = database.kept ?? [];
  const virtual = [...(database.virtual ?? [])];
  const table = database.table.local;
  if (edit.kind === "virtual-remove") {
    const rest = virtual.filter((each) => each.name !== edit.name);
    if (rest.length === virtual.length) refuse(say("database.virtualGone", { name: edit.name }));
    if (own.length === 0 && rest.length === 0) {
      writer.change(list.from + 1, list.to - 1, "");
      return;
    }
    writeSelect(writer, list, table, own, rest);
    return;
  }
  if (!IDENTIFIER.test(edit.name)) refuse(say("database.notColumn", { name: edit.name }));
  if (
    own.includes(edit.name) ||
    edit.columns.includes(edit.name) ||
    virtual.some((each) => each.name === edit.name)
  ) {
    refuse(say("database.virtualTaken", { name: edit.name }));
  }
  const made = virtualSql(edit.expression, edit.columns, table);
  if ("refused" in made) refuse(say("database.virtualExpression", { text: made.refused }));
  const code = `sql<${made.type}>\`${made.sql}\``;
  ensureImport(writer, "sql", "drizzle-orm");
  const readable = readableColumnsOf(writer, table);
  const asked = database.kept === undefined ? edit.columns : own;
  // A read of all the columns lists them to add one: not the secret ones (#1622).
  const columns = readable === undefined ? asked : asked.filter((name) => readable.includes(name));
  writeSelect(writer, list, table, columns, [
    ...virtual,
    { name: edit.name, expression: edit.expression, code },
  ]);
}

/**
 * The table of a query changed where the query reads it, and only there: the code after it reads
 * what comes back, whatever its table. The columns the query reads (`ordersTable.id`) and writes
 * (the keys of its values) are checked against those of the new table when they are given.
 */
function setTable(writer: Writer, edit: Extract<DatabaseEdit, { kind: "table" }>) {
  const { database, syntax } = databaseStep(writer, edit.at, edit.undo, say("database.tableOf"));
  const { local, from } = edit.table;
  if (!IDENTIFIER.test(local)) refuse(say("database.notTable", { name: local }));
  const old = database.table.local;
  if (local === old) return;
  const { source } = writer;
  const reads = findAll(syntax.query, (node) => readsName(node) && source.of(node) === old);
  if (edit.columns) {
    const used = new Set<string>();
    for (const read of reads) {
      const member = read.parent;
      const column = member?.lastChild;
      // Lezer gives a new node at each visit: the old table is the object by its place.
      if (member?.name === "MemberExpression" && member.from === read.from) {
        if (column?.name === "PropertyName") used.add(source.of(column));
      }
    }
    if (database.values && "fields" in database.values) {
      for (const field of database.values.fields) used.add(field.name);
    }
    const missing = [...used].find((column) => !edit.columns?.includes(column));
    if (missing !== undefined) {
      refuse(say("database.tableLacks", { table: edit.name ?? local, column: missing }));
    }
  }
  for (const read of reads) writer.change(read.from, read.to, local);
  swapImport(writer, old, local, from, reads);
  if (edit.rename !== undefined) renameWithTable(writer, edit);
}

/**
 * The step named after its table takes the name of the new one. A name the step cannot take (one
 * of its block has it, or a variable) leaves it as it was: the table is what was asked, and the
 * old name still reads the code right.
 */
function renameWithTable(writer: Writer, edit: Extract<DatabaseEdit, { kind: "table" }>) {
  const kept = writer.changes.length;
  try {
    renamePart(writer, edit.at, edit.undo, edit.rename as string);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    writer.changes.length = kept;
  }
}

/** The database step at `at`: what the reader read of it, its syntax, the names its query reads. */
function databaseStep(writer: Writer, at: number, undo: boolean | undefined, refusal: string) {
  const { node, workflow } = writer.partOfKind(at, undo, "step", refusal);
  if (!node.database) refuse(refusal);
  if (!node.method) return inlineStep(writer, node, workflow, refusal);
  const method = writer.stepAt(workflow, node.method);
  const syntax = dbSyntaxOf(method.body, writer.source, workflow.klass, importsOf(writer.source));
  if (!syntax) refuse(say("database.gone"));
  return {
    database: node.database,
    workflow,
    inline: false,
    /** The name of the step's method. */
    name: writer.source.of(method.node.getChild("PropertyDefinition") as SyntaxNode),
    syntax,
    body: method.body as SyntaxNode,
    // The query is in the step's method: what run has where it calls the step can be passed.
    values: valuesAt(writer, node.database.at.from, undo ? undefined : at),
  };
}

/**
 * A query written in the method of a route (a controller has no step methods): its statement is
 * read as the body of a step is, and what it is given is any name its place can read. What needs
 * `run` to call a step (what a write gives back, what a read does when no row comes) is refused
 * by the edits that need it.
 */
function inlineStep(
  writer: Writer,
  node: Extract<OutlineNode, { kind: "step" }>,
  workflow: WorkflowIn,
  refusal: string,
) {
  if (!node.database || workflow.body) refuse(refusal);
  const statement = statementOf(writer, node.at.from, node);
  const block = statement.parent;
  if (!block) refuse(refusal);
  const siblings = children(block);
  const next = siblings[siblings.findIndex((each) => same(each, statement)) + 1];
  const syntax = dbQueryOf(
    statement,
    next,
    writer.source,
    workflow.klass,
    importsOf(writer.source),
    statement.name === "ReturnStatement",
  );
  if (!syntax) refuse(say("database.gone"));
  return {
    database: node.database,
    workflow,
    inline: true,
    name: "",
    syntax,
    body: block,
    values: valuesAt(writer, node.database.at.from),
  };
}

/**
 * `eq(ordersTable.id, orderId)`, checked: a column by its name, a comparison, a value. « Contient »
 * looks for its text between `%`, its own `%` and `_` escaped (`ilike(t.name, "%50\\%%")`), or for
 * a name or an expression between them in a template, as it is. « Est vide » and « n'est pas
 * vide » have no value.
 */
function conditionCode(condition: DbConditionInput, table: string, values: Values) {
  const { column, operator, value } = condition;
  if (!IDENTIFIER.test(column)) refuse(say("database.notColumn", { name: column }));
  if (!DB_OPERATORS.has(operator)) refuse(say("database.operator", { operator }));
  const compared = `${table}.${column}`;
  if (NO_VALUE.has(operator)) {
    if (value !== undefined) refuse(say("database.emptyNoValue"));
    return `${operator}(${compared})`;
  }
  if (value === undefined) refuse(say("database.conditionValue", { column }));
  const what = say("valueName.ofColumn", { column });
  if (operator === "ilike") {
    if ("fixed" in value) {
      if (typeof value.fixed !== "string") {
        refuse(say("database.containsText"));
      }
      return `ilike(${compared}, ${quoted(`%${likeEscaped(value.fixed)}%`)})`;
    }
    return `ilike(${compared}, \`%\${${values.code(value, what)}}%\`)`;
  }
  if (operator === "inArray" && "fixed" in value) {
    refuse(say("database.inList"));
  }
  return `${operator}(${compared}, ${values.code(value, what)})`;
}

const LAST_OF_AN_UPDATE = () => say("database.updateKeepsOne");
const LAST_OF_A_DELETE = () => say("database.deleteKeepsOne");
const NOT_THERE = () => say("database.noCondition");

/** Takes `nodes[index]` out of the arguments it is among, with the comma that joins it. */
function removeArgument(writer: Writer, nodes: readonly SyntaxNode[], index: number) {
  const node = nodes[index] as SyntaxNode;
  const next = nodes[index + 1];
  const previous = nodes[index - 1];
  if (next) writer.change(node.from, next.from, "");
  else if (previous) writer.change(previous.to, node.to, "");
}

/**
 * The conditions of the `where` of a read or an update, as written: one alone is the argument of
 * `where`, several those of the `and(…)` or `or(…)` it is (`top`), and a group those of an
 * `and(…)` or `or(…)` among them, in groups to `MAX_GROUP_DEPTH`. Refused when the reader gave
 * them as code.
 */
function whereOf(writer: Writer, edit: { at: number; undo?: boolean | undefined }) {
  const step = databaseStep(writer, edit.at, edit.undo, say("database.conditionOf"));
  const { database, syntax } = step;
  if (syntax.operation === "insert") refuse(say("database.insertNoCondition"));
  const { where } = database;
  if (!where || "code" in where) {
    refuse(say("database.conditionsInCode"));
  }
  const call = syntax.calls.get("where");
  const given = call ? argumentsOf(call)[0] : undefined;
  const top =
    given && connectiveOf(given, writer.source, importsOf(writer.source)) ? given : undefined;
  const items = top ? argumentsOf(top) : given ? [given] : [];
  return { ...step, where, call, given, top, items };
}

/** A level of the conditions, in the model the reader gives and in the code that writes it. */
interface Level {
  model: DbWhere | DbConditionGroup;
  /** The `and(…)` or `or(…)` of the level; none for the one condition that is the `where`. */
  node: SyntaxNode | undefined;
  items: SyntaxNode[];
}

/** The level at `path` among the groups, from the `where` down; refused when it is not there. */
function levelAt(
  where: DbWhere,
  top: SyntaxNode | undefined,
  items: SyntaxNode[],
  path: readonly number[],
): Level {
  let level: Level = { model: where, node: top, items };
  for (const place of path) {
    const held = level.model.conditions[place];
    const node = level.items[place];
    if (!held || !("connective" in held) || !node) return refuse(say("database.noGroup"));
    level = { model: held, node, items: argumentsOf(node) };
  }
  return level;
}

/**
 * A condition of the `where` of a read or an update, or of one of its groups, at any depth. A new
 * one is added after the last; a first one alone is the argument of `where`, a second makes
 * `and(…)` of both. A group goes with its last condition; the `and(…)` or `or(…)` of the `where`
 * with its next-to-last. The names of Drizzle the change writes are imported; those it takes out
 * go when nothing else reads them.
 */
function setCondition(writer: Writer, edit: Extract<DatabaseEdit, { kind: "where" }>) {
  const { syntax, values, where, call, given, top, items } = whereOf(writer, edit);
  const { source } = writer;
  const table = source.of(syntax.table);
  const { index, condition, newGroup } = edit;
  const path = edit.path ?? [];
  const valid = (place: number, of: number, adding: boolean) =>
    Number.isInteger(place) && place >= 0 && (place < of || (place === of && adding));
  const level = levelAt(where, top, items, path);
  const count = level.model.conditions.length;

  /** A new condition or group after the others, the first of the `where` or the second. */
  const add = (code: string, needed: string[]) => {
    if (path.length > 0) {
      const last = level.items.at(-1) as SyntaxNode;
      writer.change(last.to, last.to, `, ${code}`);
      syncImports(writer, [], needed, DRIZZLE_MODULE);
    } else if (!given) {
      // The first: after the call before `where` in the chain (`from(…)`, `set(…)`, `delete(…)`).
      const before = syntax.calls.get(
        syntax.operation === "update" ? "set" : tableCall(syntax.operation),
      ) as SyntaxNode;
      writer.change(before.to, before.to, `.where(${code})`);
      syncImports(writer, [], needed, DRIZZLE_MODULE);
    } else if (!top) {
      writer.change(given.from, given.to, `${where.connective}(${source.of(given)}, ${code})`);
      syncImports(writer, [], [...needed, where.connective], DRIZZLE_MODULE);
    } else {
      const last = items.at(-1) as SyntaxNode;
      writer.change(last.to, last.to, `, ${code}`);
      syncImports(writer, [], needed, DRIZZLE_MODULE);
    }
  };

  /** The condition or group at `at` of the level at `of`, taken off; an empty group goes too. */
  const remove = (of: readonly number[], at: number): void => {
    const here = levelAt(where, top, items, of);
    const node = here.items[at];
    if (!node) return refuse(NOT_THERE());
    const size = here.model.conditions.length;
    if (of.length > 0) {
      if (size === 1) return remove(of.slice(0, -1), of.at(-1) as number);
      removeArgument(writer, here.items, at);
      syncImports(writer, [node], [], DRIZZLE_MODULE);
      return;
    }
    if (!given || !call) return refuse(NOT_THERE());
    if (size === 1) {
      if (syntax.operation === "update") refuse(LAST_OF_AN_UPDATE());
      if (syntax.operation === "delete") refuse(LAST_OF_A_DELETE());
      // `where` goes, from the end of the call before it: its line with it, in a chain.
      const before = calleeOf(call)?.firstChild as SyntaxNode;
      writer.change(before.to, call.to, "");
      syncImports(writer, [given], [], DRIZZLE_MODULE);
    } else if (size === 2) {
      // `and(a, b)` without `a` is `b`.
      const other = items[1 - at] as SyntaxNode;
      writer.change(given.from, given.to, source.of(other));
      syncImports(writer, [node, calleeOf(given) as SyntaxNode], [], DRIZZLE_MODULE);
    } else {
      removeArgument(writer, items, at);
      syncImports(writer, [node], [], DRIZZLE_MODULE);
    }
  };

  if (newGroup) {
    // A new group, with its first condition: the other way from those around it.
    if (!condition || index !== 0) refuse(NOT_THERE());
    if (path.length + 1 > MAX_GROUP_DEPTH)
      refuse(say("database.groupTooDeep", { depth: MAX_GROUP_DEPTH }));
    if (count === 0) refuse(say("database.groupAmongOthers"));
    const connective = level.model.connective === "and" ? "or" : "and";
    const code = `${connective}(${conditionCode(condition, table, values)})`;
    return add(code, [condition.operator, connective]);
  }
  if (!valid(index, count, condition !== undefined)) refuse(NOT_THERE());
  if (!condition) return remove(path, index);
  const code = conditionCode(condition, table, values);
  const node = level.items[index];
  if (!node) return add(code, [condition.operator]);
  if ("connective" in (level.model.conditions[index] as object)) {
    refuse(say("database.groupOneByOne"));
  }
  writer.change(node.from, node.to, code);
  syncImports(writer, [node], [condition.operator], DRIZZLE_MODULE);
}

/** How the conditions of the `where`, or of one of its groups, hold together: `and`, `or`. */
function setConnective(writer: Writer, edit: Extract<DatabaseEdit, { kind: "connective" }>) {
  const { where, top, items } = whereOf(writer, edit);
  const { connective } = edit;
  if (connective !== "and" && connective !== "or") {
    refuse(say("database.connective", { connective: String(connective) }));
  }
  const path = edit.path ?? [];
  const { node } = levelAt(where, top, items, path);
  if (!node) refuse(say("database.aloneNotJoined"));
  const callee = calleeOf(node) as SyntaxNode;
  if (writer.source.of(callee) === connective) return;
  writer.change(callee.from, callee.to, connective);
  syncImports(writer, [callee], [connective], DRIZZLE_MODULE);
}

/**
 * The conditions put in another order or other groups: the `where` is written again from the
 * layout, each condition as it stands in the code (its value and its names, as written; a comment
 * between two conditions is not kept) and each level `and(…)` or `or(…)` of its own. Every
 * condition must be given once, and a group may not nest deeper than `MAX_GROUP_DEPTH`.
 */
function setArrangement(writer: Writer, edit: Extract<DatabaseEdit, { kind: "arrange" }>) {
  const { where, call, given, top, items } = whereOf(writer, edit);
  const { source } = writer;
  if (!given || !call) refuse(NOT_THERE());
  const taken = new Set<string>();
  const total = flatConditions(where.conditions).length;
  const connectives = new Set<string>();

  /** The code of the condition at `from` among the conditions as they are. */
  const conditionAt = (from: readonly number[]) => {
    const last = from.at(-1);
    if (last === undefined || from.length === 0) return refuse(say("database.arrangement"));
    const level = levelAt(where, top, items, from.slice(0, -1));
    const held = level.model.conditions[last];
    const node = level.items[last];
    if (!held || "connective" in held || !node) return refuse(say("database.arrangement"));
    const key = from.join(".");
    if (taken.has(key)) refuse(say("database.arrangement"));
    taken.add(key);
    return source.of(node);
  };

  /** One level in code; none when nothing is left in it. */
  const levelCode = (layout: WhereLayout, depth: number): string | undefined => {
    if (layout.connective !== "and" && layout.connective !== "or") {
      refuse(say("database.connective", { connective: String(layout.connective) }));
    }
    if (depth > MAX_GROUP_DEPTH) refuse(say("database.groupTooDeep", { depth: MAX_GROUP_DEPTH }));
    const codes = layout.items.flatMap((item) => {
      const code = "from" in item ? conditionAt(item.from) : levelCode(item, depth + 1);
      return code === undefined ? [] : [code];
    });
    if (codes.length === 0) return undefined;
    connectives.add(layout.connective);
    // The `where` with one condition is that condition, with no `and(…)` or `or(…)` around it.
    if (depth === 0 && codes.length === 1 && layout.items.every((item) => "from" in item)) {
      return codes[0];
    }
    return `${layout.connective}(${codes.join(", ")})`;
  };

  // The `where` itself holds a group alone as its own level: `and(or(a, b))` is `or(a, b)`.
  const root = edit.layout;
  const live = root.items.filter((item) => "from" in item || hasConditions(item));
  const alone = live.length === 1 ? live[0] : undefined;
  const written =
    alone && !("from" in alone) ? levelCode(alone, 1) : levelCode({ ...root, items: live }, 0);
  if (taken.size !== total) refuse(say("database.arrangement"));
  if (written === undefined) refuse(say("database.arrangement"));
  const old = [top, ...allGroups(where.conditions, items)].flatMap((node) =>
    node ? [calleeOf(node) as SyntaxNode] : [],
  );
  writer.change(given.from, given.to, written);
  syncImports(writer, old, [...connectives], DRIZZLE_MODULE);
}

const hasConditions = (layout: WhereLayout): boolean =>
  layout.items.some((item) => "from" in item || hasConditions(item));

/** The `and(…)` and `or(…)` nodes among the conditions, groups in groups included. */
function allGroups(
  conditions: readonly (DbCondition | DbConditionGroup)[],
  items: readonly SyntaxNode[],
): SyntaxNode[] {
  return conditions.flatMap((held, at) => {
    const node = items[at];
    if (!node || !("connective" in held)) return [];
    return [node, ...allGroups(held.conditions, argumentsOf(node))];
  });
}

export function setColumn(writer: Writer, edit: Extract<ValueEdit, { kind: "field" }>) {
  const { syntax, values, database } = databaseStep(
    writer,
    edit.at,
    edit.undo,
    say("database.writtenOf"),
  );
  if (syntax.operation === "read" || syntax.operation === "list") {
    refuse(say("database.readWritesNone"));
  }
  if (syntax.operation === "delete") refuse(say("database.deleteWritesNone"));
  if (isAggregate(syntax.operation)) refuse(say("database.countWritesNone"));
  const call = syntax.calls.get(syntax.operation === "insert" ? "values" : "set") as SyntaxNode;
  const object = argumentsOf(call)[0];
  if (!object || !fieldsOf(object, writer.source)) {
    refuse(say("database.valuesInCode"));
  }
  const { name } = edit;
  if (!IDENTIFIER.test(name)) refuse(say("database.notColumn", { name }));
  const code =
    edit.value === undefined
      ? undefined
      : values.code(edit.value, say("valueName.column", { name }));
  setProperty(
    writer,
    object,
    name,
    code,
    () => {
      if (syntax.operation === "update") refuse(say("database.updateChangesOne"));
      // An insert of none: each column takes its default.
      writer.change(object.from, object.to, "{}");
    },
    { fields: true },
  );
  keepConflictInStep(writer, syntax, database, name, code);
}

/**
 * An insert whose `onConflictDoUpdate` is in the form's shape updates a column to what `values`
 * gives it: when that value changes or goes, the clause follows, or it would say another thing
 * than the insert and the drawer would show it as code.
 */
function keepConflictInStep(
  writer: Writer,
  syntax: DbSyntax,
  database: DbOperation,
  name: string,
  code: string | undefined,
) {
  const { conflict } = database;
  const call = syntax.calls.get("onConflictDoUpdate");
  const argument = call && argumentsOf(call)[0];
  if (syntax.operation !== "insert" || !argument || conflict?.key === undefined) return;
  if (!conflict.columns?.includes(name)) return;
  const given = database.values && "fields" in database.values ? database.values.fields : [];
  const entries = conflict.columns.flatMap((column) => {
    if (column === name) return code === undefined ? [] : [`${column}: ${code}`];
    const field = given.find((one) => one.name === column);
    return field ? [`${column}: ${field.value.code}`] : [];
  });
  writer.change(
    argument.from,
    argument.to,
    conflictCode(database.table.local, conflict.key, entries),
  );
}

/** `{ target: t.key, set: { … } }`; the key mapped to itself when no column is updated. */
function conflictCode(table: string, key: string, entries: readonly string[]) {
  const set = entries.length > 0 ? entries.join(", ") : `${key}: ${table}.${key}`;
  return `{ target: ${table}.${key}, set: { ${set} } }`;
}

/** Whether the body reads a name other than in `but` (where it is bound, or the check that goes). */
function reads(
  writer: Writer,
  body: SyntaxNode,
  name: string,
  but: readonly { from: number; to: number }[],
) {
  return findAll(body, readsName).some(
    (node) =>
      writer.source.of(node) === name &&
      !but.some((range) => node.from >= range.from && node.to <= range.to),
  );
}

/** A name the method has nowhere for the rows an update gives: `rows`, or another. */
function freeName(writer: Writer, syntax: DbSyntax, body: SyntaxNode) {
  const taken = new Set(scopeAt(writer.source, syntax.statement.from).map((known) => known.name));
  for (const node of findAll(body, (node) => node.name === "VariableDefinition")) {
    taken.add(writer.source.of(node));
  }
  const free = ["rows", "updated", "changed"].find((candidate) => !taken.has(candidate));
  if (free) return free;
  let count = 2;
  while (taken.has(`rows${count}`)) count += 1;
  return `rows${count}`;
}

/**
 * The argument of the `onConflictDoUpdate` of an insert: as typed, or made from the key and the
 * columns of the form, each column given what the insert's `values` gives it.
 */
function setConflict(
  writer: Writer,
  edit: Extract<DatabaseEdit, { kind: "conflict" | "conflict-form" }>,
) {
  const { database, syntax } = databaseStep(writer, edit.at, edit.undo, say("database.noConflict"));
  const call = syntax.calls.get("onConflictDoUpdate");
  const argument = call && argumentsOf(call)[0];
  if (syntax.operation !== "insert" || !argument) refuse(say("database.noConflict"));
  if (edit.kind === "conflict") {
    const code = edit.code.trim();
    checkExpression(code, say("valueName.conflict"));
    writer.change(argument.from, argument.to, code);
    return;
  }
  const table = database.table.local;
  if (!IDENTIFIER.test(edit.key)) refuse(say("database.notColumn", { name: edit.key }));
  if (edit.known && !edit.known.includes(edit.key)) {
    refuse(say("database.notColumn", { name: edit.key }));
  }
  const given = database.values && "fields" in database.values ? database.values.fields : [];
  const set = edit.columns.map((column) => {
    const field = given.find((one) => one.name === column);
    if (!field) refuse(say("database.conflictColumn", { name: column }));
    return `${column}: ${field.value.code}`;
  });
  // Nothing to update: the key mapped to itself, which Drizzle takes where it refuses an empty set.
  writer.change(argument.from, argument.to, conflictCode(table, edit.key, set));
}

/**
 * What a read or an update does when no row comes back: `if (!row) { throw new WorkflowError(…) }`
 * after its query, written as the generator writes it. An update that gives nothing back is made
 * to give its rows first; taken off, they go again when nothing else reads them.
 */
function setNoRow(writer: Writer, edit: Extract<DatabaseEdit, { kind: "no-row" }>) {
  const { database, syntax, body } = databaseStep(
    writer,
    edit.at,
    edit.undo,
    say("database.missingOf"),
  );
  // A route throws the same `WorkflowError`: the API turns it into its status, as for a workflow
  // started by a request (`WorkflowErrorFilter`).
  if (syntax.operation === "insert") {
    refuse(say("database.insertReturnsRow"));
  }
  if (isAggregate(syntax.operation)) {
    refuse(say("database.countReturnsNumber"));
  }
  const { fail } = edit;
  const { guard, binding, statement } = syntax;
  if (syntax.returned && fail) refuse(say("database.returns"));
  if (!fail) {
    if (!guard) return;
    const lines = linesOf(writer, guard);
    if (!lines) refuse(say("database.missingShared"));
    removeLines(writer, lines.from, lines.to);
    // The rows of a write nothing else reads: `const rows = await …` is `await …` again.
    const value = statement.getChild("AwaitExpression");
    if ((syntax.operation === "update" || syntax.operation === "delete") && binding && value) {
      if (!reads(writer, body, binding.name, [guard, { from: statement.from, to: value.from }])) {
        writer.change(statement.from, value.from, "");
      }
    }
    dropUnusedImports(writer, [guard]);
    return;
  }
  if (fail.status !== undefined) checkStatus(fail.status);
  if (guard) {
    if (fail.status === undefined && fail.message === undefined) {
      refuse(say("fail.codeOrMessage"));
    }
    if (!syntax.thrown || database.noRow === undefined) {
      refuse(say("fail.inCode"));
    }
    writeFailure(writer, syntax.thrown, fail.status, fail.message);
    return;
  }
  if (fail.status === undefined) refuse(say("database.missingCode"));
  const rows = binding ?? { name: freeName(writer, syntax, body), first: false };
  if (!binding) {
    writer.change(statement.from, statement.from, `const ${rows.name} = `);
    if (!syntax.calls.has("returning")) {
      writer.change(syntax.query.to, syntax.query.to, ".returning()");
    }
  }
  const indent = indentOf(writer.lineAt(statement.from).text);
  const test = rows.first ? `!${rows.name}` : `${rows.name}.length === 0`;
  const thrown = `throw new WorkflowError(${[
    String(fail.status),
    ...(fail.message === undefined ? [] : [quoted(fail.message)]),
  ].join(", ")});`;
  writer.change(
    statement.to,
    statement.to,
    `\n${indent}if (${test}) {\n${indent}${writer.unit}${thrown}\n${indent}}`,
  );
  ensureImport(writer, "WorkflowError", ENGINE_MODULE);
}
