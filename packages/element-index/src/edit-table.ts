import type { SyntaxNode } from "@lezer/common";

import { columnDefaultOf, defaultCall, type DefaultKind } from "./column-default";
import {
  checkNewColumn,
  columnCode,
  type ColumnCode,
  isSqlName,
  NEW_DEFAULTS,
  ON_DELETE,
  type OnDelete,
  referenceCall,
  newDefault,
  type NewColumn,
  type NewColumnType,
  TABLE_OWN_COLUMNS,
  type TableReference,
} from "./create-elements";
import { ensureImport, syncImports } from "./edit-imports";
import { rebased } from "./edit-schema";
import { indentOf, quoted, refuse, type Writer } from "./edit-writer";
import { relativeTo, SCRIPT } from "./move-imports";
import { constants, PRIVATE_COLUMN, readFile, SECRET_COLUMN, unwrapPrivate } from "./read-file";
import { rowCheckSql } from "./row-check";
import { say } from "./say";
import { argumentsOf, children, nextCode } from "./syntax";
import {
  checkCode,
  type ColumnConstraints,
  constraintKindOf,
  constraintsRefusal,
  extrasOf,
  canIgnoreCase,
  ignoreCaseCode,
  readIndexes,
  readChecks,
  rulesOf,
} from "./table-checks";
import { docAbove, docLines } from "./table-doc";
import type { IndexedTable } from "./types";
import { calleeOf } from "./workflow";

// The columns of a table as its form view changes them (gardening test of 2026-12-14, J3): one
// added, written as « Nouvelle table » writes it, made optional or required, or taken off; its
// constraints written as checks of the table, whether its values are unique (J23), what it
// takes by default (K9), and its type (#455). The rest
// of the file stays as written. Renaming one is left to TypeScript's own rename, which renames
// the code that reads it too: a column is a property of the table for the code.

export type TableEdit =
  /** A column added to a table of the file, by its place among them, from 0. */
  | { kind: "column-add"; table: number; column: NewColumn }
  /** Whether a row may leave it empty: `.notNull()` written or taken off. */
  | { kind: "column-optional"; at: number; optional: boolean }
  | { kind: "column-remove"; at: number }
  /**
   * The display name and the documentation of a column (`column` named) or of the table itself
   * (none named), the `//` lines above it (#531); both empty takes them off.
   */
  | { kind: "documentation"; table: number; column?: string; label?: string; doc?: string }
  /**
   * The constraints of a column, all of them: those the form wrote before are replaced, a check
   * of the code stays as it is. The column by its table's place in the file and its name, not by
   * where it is: the import of `check` an edit before it adds may move it.
   */
  | {
      kind: "column-constraints";
      table: number;
      column: string;
      constraints: ColumnConstraints;
      /**
       * The constraints `constraints` was composed from, as the column said them then: only what
       * changes from them is written over what it says now. Two bounds typed in a row, the
       * second composed before the first was written (J24).
       */
      from?: ColumnConstraints;
    }
  /** A uniqueness or an index over columns of the table, added to its third argument (#532). */
  | {
      kind: "index-add";
      table: number;
      index: { kind: "unique" | "index"; columns: string[]; name?: string; ignoreCase?: boolean };
    }
  /** One of them taken off, by where it is. */
  | { kind: "index-remove"; table: number; at: number }
  /** A constraint over the whole row, typed over `value` and named, as a `check` of the table (#535). */
  | { kind: "check-add"; table: number; name: string; expression: string }
  /** One of the checks of the table the form does not read for a column, taken off by where it is. */
  | { kind: "check-remove"; table: number; at: number }
  /**
   * Its name, in this file only: the key of its property. What reads the column elsewhere is not
   * followed: TypeScript renames it where it is ready (the console asks it first).
   */
  | { kind: "column-name"; at: number; name: string }
  /** Whether no two rows may hold the same value: `.unique()` written or taken off. */
  | {
      kind: "column-unique";
      table: number;
      column: string;
      unique: boolean;
      /** With `unique`, on a text: `Ann` and `ann` are the same value. */
      ignoreCase?: boolean;
    }
  /** Whether the console hides it by default: `privateColumn(…)` written around it or taken off. */
  | { kind: "column-private"; table: number; column: string; private: boolean }
  /** What a row takes when it gives none (K9), as typed; left out, none any more. */
  | { kind: "column-default"; table: number; column: string; default?: string | boolean }
  /**
   * Its type, as « Nouvelle table » writes one: the function its chain starts from, the list of
   * its choices or the table it points at. The rest of its chain stays; its default is kept when
   * the new type takes it, and dropped otherwise.
   */
  | {
      kind: "column-type";
      table: number;
      column: string;
      type: NewColumnType;
      values?: string[];
      references?: TableReference;
      onDelete?: OnDelete;
    };

const PG_CORE = "drizzle-orm/pg-core";

/**
 * The tables of the file, in the order the index reads them, which numbers them: the name of each,
 * the object of its columns, either missing when it is not written as a literal.
 */
function tablesIn(writer: Writer) {
  const { source } = writer;
  return constants(source).flatMap(({ value, node }) => {
    if (value.name !== "CallExpression") return [];
    const callee = source.path(calleeOf(value));
    if (!callee || (callee.at(-1) !== "table" && callee.join(".") !== "pgTable")) return [];
    const [id, shape, extras] = argumentsOf(value);
    return [
      {
        statement: node,
        name: source.string(id),
        shape: shape?.name === "ObjectExpression" ? shape : undefined,
        extras,
        call: value,
      },
    ];
  });
}

type Table = ReturnType<typeof tablesIn>[number];

/** The columns of a table: the property of each, its name, its definition. */
function columnsOf(writer: Writer, table: Table) {
  return (table.shape?.getChildren("Property") ?? []).flatMap((property) => {
    const entry = writer.source.entry(property);
    // Under `privateColumn(…)` the edits work on the builder it wraps, `at` stays that of the column.
    return entry?.value
      ? [
          {
            property,
            name: entry.key,
            at: entry.value.from,
            definition: unwrapPrivate(entry.value, writer.source).node,
          },
        ]
      : [];
  });
}

/** The column whose definition starts at `at`, and its table. */
function columnAt(writer: Writer, at: number) {
  for (const table of tablesIn(writer)) {
    const column = columnsOf(writer, table).find((each) => each.at === at);
    if (column) return { table, ...column };
  }
  return refuse(say("table.columnMoved"));
}

/**
 * The calls of a column's chain from its end: `.notNull()`, `.default(…)`, down to the function it
 * starts from (`text()`), each with the member it calls, none for that function.
 */
function chainOf(definition: SyntaxNode) {
  const calls: { call: SyntaxNode; member?: SyntaxNode }[] = [];
  let head: SyntaxNode | null = definition;
  while (head?.name === "CallExpression") {
    const callee: SyntaxNode | null = head.firstChild;
    if (callee?.name === "MemberExpression") {
      calls.push({ call: head, member: callee });
      head = callee.firstChild;
    } else {
      calls.push({ call: head });
      head = null;
    }
  }
  return calls;
}

/** The calls of a method in a column's chain: `.notNull()`, `.primaryKey()`. */
const callsOf = (writer: Writer, definition: SyntaxNode, method: string) =>
  chainOf(definition).filter(
    ({ member }) =>
      member?.lastChild?.name === "PropertyName" && writer.source.of(member.lastChild) === method,
  );

/** Whether a column is the key of its table: `.primaryKey()` on it. */
const isKey = (writer: Writer, definition: SyntaxNode) =>
  callsOf(writer, definition, "primaryKey").length > 0;

const KEY = () => say("table.keyInCode");

/** The options a relation is written with, as code: `onDelete: "cascade"`; none without one. */
function referenceOptions(writer: Writer, definition: SyntaxNode) {
  const [reference] = callsOf(writer, definition, "references");
  const object = reference && argumentsOf(reference.call)[1];
  if (object?.name !== "ObjectExpression") return [];
  return object.getChildren("Property").map((property) => ({
    key: writer.source.entry(property)?.key,
    code: writer.source.of(property),
    value: writer.source.string(writer.source.entry(property)?.value),
  }));
}

function setOptional(writer: Writer, at: number, optional: boolean) {
  const { definition } = columnAt(writer, at);
  if (isKey(writer, definition)) refuse(KEY());
  const notNull = callsOf(writer, definition, "notNull");
  if (optional) {
    // Each `.notNull()` with what is between it and what it follows: a line break, a comment.
    for (const { call, member } of notNull) {
      const object = member!.firstChild!;
      writer.change(object.to, call.to, "");
    }
    return;
  }
  // Required, it could not be emptied: every delete of the row it points at would fail.
  if (referenceOptions(writer, definition).some((option) => option.value === "set null")) {
    refuse(say("table.emptiedOnDelete", { name: columnAt(writer, at).name }));
  }
  // At the end of its chain: wherever it is, Drizzle reads it the same.
  if (notNull.length === 0) writer.change(definition.to, definition.to, ".notNull()");
}

function setName(writer: Writer, at: number, given: string) {
  const { table, property, definition, name: was } = columnAt(writer, at);
  if (isKey(writer, definition)) refuse(KEY());
  const name = given.trim();
  if (name === was) return;
  if (!isSqlName(name)) refuse(say("create.columnName", { name }));
  if (columnsOf(writer, table).some((each) => each.name === name)) {
    refuse(say("create.columnExists", { name }));
  }
  // A key between quotes is not read as an identifier: left to the Code view.
  const key = property.getChild("PropertyDefinition");
  if (!key) refuse(say("table.inCode"));
  writer.change(key.from, key.to, name);
}

function removeColumn(writer: Writer, at: number) {
  const { table, property, definition, name: column } = columnAt(writer, at);
  if (isKey(writer, definition)) refuse(KEY());
  // A uniqueness that ignores case goes with its column, as `.unique()` does.
  const lowered = readIndexes(table.extras, writer.source).filter(
    (index) => index.ignoreCase && index.columns.includes(column),
  );
  const { text } = writer;
  // With the comma after it, and the line it leaves blank.
  const after = nextCode(property);
  const end = after?.name === "," ? after.to : property.to;
  const line = writer.lineAt(property.from);
  const ownLine =
    text.slice(line.from, property.from).trim() === "" &&
    text.slice(end, writer.lineAt(end).to).trim() === "";
  let range: { from: number; to: number };
  if (ownLine) {
    const last = writer.lineAt(end);
    range = { from: line.from, to: Math.min(last.to + 1, text.length) };
  } else {
    // On one line with others: up to the next, or from the comma before it when it is the last.
    const next = after?.name === "," ? nextCode(after) : null;
    range =
      next && next.name !== "}"
        ? { from: property.from, to: next.from }
        : { from: previousComma(writer, table, property) ?? property.from, to: end };
  }
  writer.change(range.from, range.to, "");
  // Its function, its enum or the table it points at: no longer imported when nothing else reads
  // them; an enum of the file stays, which other files may read.
  if (lowered.length === 0) syncImports(writer, [range], [], PG_CORE);
  // Read once with what the third argument loses, so that the imports are written once.
  else {
    const gone = lowered.map((index) => index.at.from);
    rewriteExtras(writer, table, gone, { removed: [range] });
  }
}

/** A column of the file as the index reads it: its type, what it holds. */
/** A column by its table's place in the file and its name: where it is now. */
function columnNamed(writer: Writer, place: number, name: string) {
  const table = tablesIn(writer)[place];
  const column = table && columnsOf(writer, table).find((each) => each.name === name);
  if (!table || !column) refuse(say("table.columnGone", { name }));
  return { table, ...column };
}

/** That column as the index reads it, its table with it: its type, its constraints now. */
function indexedColumn(writer: Writer, place: number, name: string) {
  const tables = readFile(writer.path, writer.text).elements.filter(
    (element): element is IndexedTable => element.kind === "table",
  );
  const table = tables[place];
  const column = table?.columns.find((each) => each.name === name);
  if (!table || !column) refuse(say("table.columnGone", { name }));
  return { table, column };
}

const OTHER_EXTRAS = () => say("table.rulesInCode");

function setConstraints(writer: Writer, edit: Extract<TableEdit, { kind: "column-constraints" }>) {
  const { table, name } = columnNamed(writer, edit.table, edit.column);
  const { table: indexed, column } = indexedColumn(writer, edit.table, edit.column);
  const constraints = edit.from
    ? rebased(edit.from, edit.constraints, column.constraints ?? {})
    : edit.constraints;
  const refused = constraintsRefusal(column, constraints);
  if (refused !== undefined) refuse(refused);
  const { source } = writer;
  const { shape, extras } = table;
  if (!shape) refuse(OTHER_EXTRAS());
  const form = extrasOf(extras, source);
  if (extras && !form) refuse(OTHER_EXTRAS());
  const parameter = form?.parameter ?? "table";
  const kind = constraintKindOf(column);
  const entries = kind
    ? rulesOf(kind, constraints).map((rule) => checkCode(rule, name, parameter))
    : [];
  // The checks the form wrote for this column, replaced; any other stays as written.
  const mine = readChecks(extras, source, indexed.columns).read.filter(
    (check) => check.column === name,
  );
  const kept = form
    ? children(form.list).filter(
        (element) => !mine.some((check) => check.call.from === element.from),
      )
    : [];
  if (!form && entries.length === 0) return;
  const indent = indentOf(writer.lineAt(table.call.from).text);
  const list = [...kept.map((element) => source.of(element)), ...entries];
  const written = `[\n${list.map((element) => `${indent}  ${element},\n`).join("")}${indent}]`;
  if (!form) {
    writer.change(shape.to, shape.to, `, (${parameter}) => ${written}`);
  } else if (list.length === 0) {
    // Nothing left in it: the argument goes, with the comma before it.
    writer.change(shape.to, extras!.to, "");
  } else {
    writer.change(form.list.from, form.list.to, written);
  }
  if (entries.length > 0) {
    syncImports(writer, [], ["check"], PG_CORE);
    ensureImport(writer, "sql", "drizzle-orm");
  } else {
    // `check` and `sql` no longer imported when nothing else reads them.
    syncImports(
      writer,
      mine.map(({ call }) => ({ from: call.from, to: call.to })),
      [],
      PG_CORE,
    );
  }
}

function setUnique(
  writer: Writer,
  place: number,
  name: string,
  unique: boolean,
  ignoreCase: boolean,
) {
  const { table, definition } = columnNamed(writer, place, name);
  if (isKey(writer, definition)) refuse(KEY());
  const lowered = unique && ignoreCase;
  if (lowered && !canIgnoreCase(indexedColumn(writer, place, name).column)) {
    refuse(say("table.ignoreCaseColumn", { name }));
  }
  const calls = callsOf(writer, definition, "unique");
  if (!unique || lowered) {
    for (const { call, member } of calls) writer.change(member!.firstChild!.to, call.to, "");
  } else if (calls.length === 0) {
    writer.change(definition.to, definition.to, ".unique()");
  }
  // Its uniqueness that ignores case, over it alone: added, or taken off.
  const own = readIndexes(table.extras, writer.source).filter(
    (index) => index.ignoreCase && index.columns.length === 1 && index.columns[0] === name,
  );
  if (lowered && own.length === 0) {
    const index = `${table.name ?? "table"}_${name}_lower_unique`;
    rewriteExtras(writer, table, [], {
      added: (parameter) => ignoreCaseCode(index, parameter, [{ name, lowered: true }]),
    });
  } else if (!lowered && own.length > 0) {
    rewriteExtras(
      writer,
      table,
      own.map((index) => index.at.from),
    );
  }
}

/**
 * The third argument of a table with elements of its list taken off, by where they start, and one
 * added: what was taken off and what was written, for the imports.
 */
function writeExtras(
  writer: Writer,
  table: ReturnType<typeof tablesIn>[number],
  gone: readonly number[],
  added?: (parameter: string) => string,
) {
  const { source } = writer;
  const { shape, extras } = table;
  const form = extrasOf(extras, source);
  if (!shape || (extras && !form)) refuse(OTHER_EXTRAS());
  const parameter = form?.parameter ?? "table";
  const elements = form ? children(form.list) : [];
  const dropped = elements.filter((element) => gone.includes(element.from));
  if (dropped.length !== gone.length) refuse(say("table.columnMoved"));
  const code = added?.(parameter);
  const list = [
    ...elements.filter((element) => !dropped.includes(element)).map((each) => source.of(each)),
    ...(code === undefined ? [] : [code]),
  ];
  const indent = indentOf(writer.lineAt(table.call.from).text);
  const written = `[\n${list.map((element) => `${indent}  ${element},\n`).join("")}${indent}]`;
  if (!form) writer.change(shape.to, shape.to, `, (${parameter}) => ${written}`);
  else if (list.length === 0) writer.change(shape.to, extras!.to, "");
  else writer.change(form.list.from, form.list.to, written);
  return { dropped: dropped.map(({ from, to }) => ({ from, to })), code };
}

/** `writeExtras`, with the imports that go with it. */
function rewriteExtras(
  writer: Writer,
  table: ReturnType<typeof tablesIn>[number],
  gone: readonly number[],
  {
    added,
    addedName = "uniqueIndex",
    removed = [],
  }: {
    added?: (parameter: string) => string;
    addedName?: string;
    /** What else of the file is taken off, whose imports may go. */
    removed?: readonly { from: number; to: number }[];
  } = {},
) {
  const { dropped, code } = writeExtras(writer, table, gone, added);
  syncImports(writer, [...removed, ...dropped], code === undefined ? [] : [addedName], PG_CORE);
  if (code?.includes("sql`")) ensureImport(writer, "sql", "drizzle-orm");
}

/**
 * Where `privateColumn` is imported from, by the file that uses it: the tables of `@repo/db` read
 * it beside them, those of a module (`packages/<owner>--<name>/`, ADR 0051) take it from the SDK.
 */
function privateColumnModule(path: string) {
  if (path.startsWith("packages/db/src/")) {
    return relativeTo(path.slice(0, path.lastIndexOf("/")), "packages/db/src/private-column");
  }
  return /^packages\/[^/]+--[^/]+\//.test(path) ? "@repo/extension-sdk" : "@repo/db";
}

function setPrivate(writer: Writer, place: number, name: string, wanted: boolean) {
  const { property } = columnNamed(writer, place, name);
  const value = writer.source.entry(property)?.value;
  if (!value) refuse(say("table.columnGone", { name }));
  const wrapped = unwrapPrivate(value, writer.source);
  if (wrapped.private === wanted) return;
  const module = privateColumnModule(writer.path);
  if (wanted) {
    writer.change(value.from, value.from, `${PRIVATE_COLUMN}(`);
    writer.change(value.to, value.to, ")");
    ensureImport(writer, PRIVATE_COLUMN, module);
    return;
  }
  // The call and its parenthesis go; its import too, when nothing else reads it.
  const secret = writer.source.path(calleeOf(value))?.join(".") === SECRET_COLUMN;
  const opening = { from: value.from, to: wrapped.node.from };
  writer.change(opening.from, opening.to, "");
  writer.change(wrapped.node.to, value.to, "");
  syncImports(writer, [opening], [], secret ? "@repo/extension-sdk/table" : module);
}

function setDefault(writer: Writer, edit: Extract<TableEdit, { kind: "column-default" }>) {
  const { definition, name } = columnNamed(writer, edit.table, edit.column);
  const { column } = indexedColumn(writer, edit.table, edit.column);
  const now = columnDefaultOf(column);
  if (!now) refuse(say("table.defaultInCode", { name }));
  const calls = ["default", "defaultNow"].flatMap((method) => callsOf(writer, definition, method));
  if (edit.default === undefined) {
    for (const { call, member } of calls) writer.change(member!.firstChild!.to, call.to, "");
    return;
  }
  const { type, values } = column;
  const written = defaultCall({ name, kind: now.kind, type, values }, edit.default);
  if ("refused" in written) refuse(written.refused);
  // In place of the one it had, on its line: the rest of the chain stays as written.
  const [last] = calls;
  if (last) writer.change(last.member!.lastChild!.from, last.call.to, written.call);
  else writer.change(definition.to, definition.to, `.${written.call}`);
}

/** Where the comma before a property is, when there is one. */
function previousComma(writer: Writer, table: Table, property: SyntaxNode) {
  let node = property.prevSibling;
  while (node && node.name !== "," && node.name !== "{") node = node.prevSibling;
  return node?.name === "," && node.from > (table.shape?.from ?? 0) ? node.from : undefined;
}

function addColumn(writer: Writer, place: number, column: NewColumn) {
  const table = tablesIn(writer)[place];
  if (!table) refuse(say("table.gone"));
  const { name: tableName, shape } = table;
  if (tableName === undefined || !shape) {
    refuse(say("table.inCode"));
  }
  const name = column.name.trim();
  if (name === "") refuse(say("table.columnNoName"));
  if (!isSqlName(name)) {
    refuse(say("create.columnName", { name }));
  }
  const columns = columnsOf(writer, table);
  if (columns.some((each) => each.name === name)) refuse(say("create.columnExists", { name }));
  const refused = checkNewColumn({ ...column, name });
  if (refused !== undefined) refuse(refused);
  const code = columnCode(pointing(writer, { ...column, name }), tableName);
  const { source, text } = writer;
  enumFree(writer, code);

  // Before its date when it has one, as « Nouvelle table » writes them, else after the last.
  const own: readonly string[] = TABLE_OWN_COLUMNS;
  const date = columns.find((each) => each.name === own[1]);
  const multiline = source.line(shape.from) !== source.line(shape.to);
  const entry = `${name}: ${code.call}`;
  if (date) {
    const line = writer.lineAt(date.property.from);
    if (multiline && text.slice(line.from, date.property.from).trim() === "") {
      writer.change(line.from, line.from, `${indentOf(line.text)}${entry},\n`);
    } else {
      writer.change(date.property.from, date.property.from, `${entry}, `);
    }
  } else {
    const last = columns.at(-1);
    if (!last) {
      writer.change(shape.from + 1, shape.from + 1, ` ${entry} `);
    } else {
      const after = nextCode(last.property);
      const comma = after?.name === ",";
      const at = comma ? after.to : last.property.to;
      const indent = indentOf(writer.lineAt(last.property.from).text);
      writer.change(
        at,
        at,
        `${comma ? "" : ","}${multiline ? `\n${indent}` : " "}${entry}${multiline ? "," : ""}`,
      );
    }
  }

  // Ignoring letter case, its uniqueness is an index of the table.
  if (column.unique && column.ignoreCase) {
    const index = `${tableName}_${name}_lower_unique`;
    writeExtras(writer, table, [], (parameter) =>
      ignoreCaseCode(index, parameter, [{ name, lowered: true }]),
    );
    code.pg.push("uniqueIndex");
    ensureImport(writer, "sql", "drizzle-orm");
  }
  writeAround(writer, code, []);
}

/**
 * What the code of a column needs besides its own: the list of its choices, declared after the
 * imports where « Nouvelle table » writes them; the functions of `drizzle-orm/pg-core` it calls,
 * imported, and those that the code in `replaced` called and nothing else does, no longer; the
 * table it points at, imported.
 */
function writeAround(
  writer: Writer,
  code: ColumnCode,
  replaced: readonly { from: number; to: number }[],
) {
  if (code.enum) {
    const imports = writer.source.top.getChildren("ImportDeclaration");
    const last = imports.at(-1);
    const at = last ? writer.lineAt(last.to).to : 0;
    writer.change(at, at, last ? `\n\n${code.enum.declaration}` : `${code.enum.declaration}\n\n`);
  }
  syncImports(writer, replaced, code.pg, PG_CORE);
  if (code.references && code.references.path !== writer.path) {
    const folder = writer.path.slice(0, Math.max(0, writer.path.lastIndexOf("/")));
    ensureImport(
      writer,
      code.references.declaredAs,
      relativeTo(folder, code.references.path.replace(SCRIPT, "")),
    );
  }
}

/** A column that points at its own table (a parent), said so. */
const pointing = (writer: Writer, column: NewColumn): NewColumn =>
  column.references?.path === writer.path
    ? { ...column, references: { ...column.references, loops: true } }
    : column;

/** The code of a column whose list of choices it declares: none when the file has it already. */
function enumFree(writer: Writer, code: ColumnCode) {
  if (code.enum && constants(writer.source).some((each) => each.name === code.enum!.variable)) {
    refuse(say("table.enumExists", { name: code.enum.variable }));
  }
}

/** Defaults of these kinds mean the same thing: a number, a time. */
const familyOf = (kind: DefaultKind) =>
  kind === "int" || kind === "decimal" || kind === "number"
    ? "number"
    : kind === "day" || kind === "moment"
      ? "time"
      : kind;

/**
 * The values of the `pgEnum` that a column's chain starts from, written over its list; false when
 * the column is not one of a `pgEnum` declared in this file.
 */
function rewriteEnum(writer: Writer, definition: SyntaxNode, values: string[]) {
  const start = chainOf(definition).at(-1)!.call;
  const name = writer.source.text.slice(start.from, start.to).replace(/\(.*$/s, "");
  for (const { name: declared, value } of constants(writer.source)) {
    if (declared !== name || value.name !== "CallExpression") continue;
    if (writer.source.path(calleeOf(value))?.join(".") !== "pgEnum") continue;
    const list = argumentsOf(value)[1];
    if (list?.name !== "ArrayExpression") return false;
    writer.change(list.from, list.to, `[${values.map(quoted).join(", ")}]`);
    return true;
  }
  return false;
}

function setType(writer: Writer, edit: Extract<TableEdit, { kind: "column-type" }>) {
  const { table, definition, name } = columnNamed(writer, edit.table, edit.column);
  const { column } = indexedColumn(writer, edit.table, edit.column);
  if (isKey(writer, definition)) refuse(KEY());
  if (table.name === undefined) refuse(say("table.inCode"));
  // `lower()` is of a text: the migration would fail on another type.
  const lowered = readIndexes(table.extras, writer.source).some(
    (index) => index.ignoreCase && index.columns.includes(name),
  );
  if (lowered && edit.type !== "string") refuse(say("table.ignoreCaseKept", { name }));
  // A list of choices that stays one: its values are those of its `pgEnum`, rewritten where it is
  // declared. Other columns that name the same type take them too, as Postgres holds them to it.
  if (
    edit.type === "enum" &&
    edit.values &&
    column.values &&
    rewriteEnum(writer, definition, edit.values)
  ) {
    return;
  }
  const wanted: NewColumn = {
    name,
    type: edit.type,
    optional: true,
    ...(edit.values ? { values: edit.values } : {}),
    ...(edit.references ? { references: edit.references } : {}),
    ...(edit.onDelete ? { onDelete: edit.onDelete } : {}),
  };
  const refused = checkNewColumn(wanted);
  if (refused !== undefined) refuse(refused);
  // Checked apart: `wanted` is optional whatever the column is, which keeps its `notNull()`.
  if (edit.onDelete === "set null" && column.notNull) {
    refuse(say("create.onDeleteNull", { name }));
  }
  const code = columnCode(pointing(writer, wanted), table.name);
  enumFree(writer, code);
  const chain = chainOf(definition);
  const start = chain.at(-1)!.call;
  // What its chain starts from, without what columnCode writes after it for a relation.
  // What the code says of the relation and the form does not offer stays: `onUpdate`, and an
  // `onDelete` of another kind unless one is picked.
  const others = referenceOptions(writer, definition).filter(
    ({ key, value }) =>
      key !== "onDelete" ||
      (edit.onDelete === undefined &&
        !(ON_DELETE as readonly (string | undefined)[]).includes(value)),
  );
  const options = [
    ...(edit.onDelete ? [`onDelete: ${quoted(edit.onDelete)}`] : []),
    ...others.map((option) => option.code),
  ];
  const wantedReference = code.references ? referenceCall(code.references, edit.onDelete) : "";
  const reference =
    code.references && options.length > 0
      ? referenceCall(code.references, edit.onDelete, options)
      : wantedReference;
  const call = code.call.slice(0, code.call.length - wantedReference.length);
  const replaced = [{ from: start.from, to: start.to }];
  writer.change(start.from, start.to, call);

  // Its default, when the new type means the same by it: a day's « now » for a moment, 3 for 3.0;
  // not `false` made a text.
  const now = columnDefaultOf(column);
  const next = NEW_DEFAULTS[edit.type];
  const kept =
    now?.value === undefined || next === undefined || familyOf(now.kind) !== familyOf(next)
      ? undefined
      : newDefault(wanted, now.kind === "boolean" ? now.value === "true" : now.value);
  const defaults = ["default", "defaultNow"].flatMap((method) =>
    callsOf(writer, definition, method),
  );
  const written = kept && "call" in kept ? kept.call : undefined;
  const dropped = [...defaults, ...callsOf(writer, definition, "references")];
  if (written !== undefined) {
    // In place of the first, on its line.
    const [{ call: first, member }] = dropped.splice(0, 1) as [(typeof dropped)[number]];
    writer.change(member!.lastChild!.from, first.to, written);
  }
  for (const { call: each, member } of dropped) {
    const range = { from: member!.firstChild!.to, to: each.to };
    replaced.push(range);
    writer.change(range.from, range.to, "");
  }
  if (reference) writer.change(definition.to, definition.to, reference);
  writeAround(writer, code, replaced);
}

/** A uniqueness or an index over columns, added to the list of the table or taken off it. */
function setIndexes(
  writer: Writer,
  edit: Extract<TableEdit, { kind: "index-add" | "index-remove" }>,
) {
  const table = tablesIn(writer)[edit.table];
  if (!table?.shape) refuse(OTHER_EXTRAS());
  if (edit.kind === "index-remove") {
    rewriteExtras(writer, table, [edit.at]);
    return;
  }
  const { index } = edit;
  const names = columnsOf(writer, table).map((column) => column.name);
  if (index.columns.length === 0) refuse(say("table.indexNoColumn"));
  for (const column of index.columns) {
    if (!names.includes(column)) refuse(say("table.indexColumn", { name: column }));
  }
  if (index.name !== undefined && !/^[a-z_][a-z0-9_]*$/i.test(index.name)) {
    refuse(say("table.indexName", { name: index.name }));
  }
  const prefix = `${table.name ?? "table"}_${index.columns.join("_")}`;
  if (index.kind === "unique" && index.ignoreCase) {
    const over = index.columns.map((name) => ({
      name,
      lowered: canIgnoreCase(indexedColumn(writer, edit.table, name).column),
    }));
    if (!over.some((column) => column.lowered)) refuse(say("table.ignoreCaseNoText"));
    const name = index.name ?? `${prefix}_lower_unique`;
    // Twice under one name, the migration would fail.
    if (readIndexes(table.extras, writer.source).some((each) => each.name === name)) {
      refuse(say("table.indexExists", { name }));
    }
    rewriteExtras(writer, table, [], {
      added: (parameter) => ignoreCaseCode(name, parameter, over),
    });
    return;
  }
  const name = index.name ?? (index.kind === "index" ? `${prefix}_idx` : undefined);
  rewriteExtras(writer, table, [], {
    added: (parameter) => {
      const on = index.columns.map((column) => `${parameter}.${column}`).join(", ");
      return `${index.kind}(${name === undefined ? "" : quoted(name)}).on(${on})`;
    },
    addedName: index.kind,
  });
}

/** The comment lines above a table or a column replaced by its name and documentation. */
function setDocumentation(writer: Writer, edit: Extract<TableEdit, { kind: "documentation" }>) {
  const table = tablesIn(writer)[edit.table];
  if (!table) refuse(say("table.columnMoved"));
  let start: number;
  if (edit.column === undefined) {
    start = table.statement.from;
  } else {
    const column = columnsOf(writer, table).find((each) => each.name === edit.column);
    if (!column) refuse(say("table.columnMoved"));
    start = column.property.from;
  }
  const above = docAbove(writer.text, start);
  const own = writer.lineAt(start);
  const written = docLines(indentOf(own.text), edit.label, edit.doc);
  if (writer.text.slice(above.from, above.to) === written) return;
  writer.change(above.from, above.to, written);
}

/** A check over the whole row, added to the list of the table or taken off it (#535). */
function setRowChecks(
  writer: Writer,
  edit: Extract<TableEdit, { kind: "check-add" | "check-remove" }>,
) {
  const table = tablesIn(writer)[edit.table];
  if (!table?.shape) refuse(OTHER_EXTRAS());
  const { source } = writer;
  const { shape, extras } = table;
  const form = extrasOf(extras, source);
  if (extras && !form) refuse(OTHER_EXTRAS());
  const parameter = form?.parameter ?? "table";
  const elements = form ? children(form.list) : [];
  let gone: SyntaxNode | undefined;
  let added: string | undefined;
  if (edit.kind === "check-remove") {
    gone = elements.find((element) => element.from === edit.at);
    if (!gone) refuse(say("table.columnMoved"));
  } else {
    if (!/^[a-z_][a-z0-9_]*$/i.test(edit.name)) refuse(say("table.checkName", { name: edit.name }));
    const names = columnsOf(writer, table).map((column) => column.name);
    const made = rowCheckSql(edit.expression, parameter);
    if ("refused" in made) refuse(say("table.checkExpression", { text: made.refused }));
    for (const column of made.columns) {
      if (!names.includes(column)) refuse(say("table.indexColumn", { name: column }));
    }
    added = `check(${quoted(edit.name)}, sql\`${made.sql}\`)`;
  }
  const kept = elements.filter((element) => element !== gone).map((element) => source.of(element));
  const list = [...kept, ...(added ? [added] : [])];
  const indent = indentOf(writer.lineAt(table.call.from).text);
  const written = `[\n${list.map((element) => `${indent}  ${element},\n`).join("")}${indent}]`;
  if (!form) writer.change(shape!.to, shape!.to, `, (${parameter}) => ${written}`);
  else if (list.length === 0) writer.change(shape!.to, extras!.to, "");
  else writer.change(form.list.from, form.list.to, written);
  if (added) {
    syncImports(writer, [], ["check"], PG_CORE);
    ensureImport(writer, "sql", "drizzle-orm");
  } else if (gone) {
    syncImports(writer, [{ from: gone.from, to: gone.to }], [], PG_CORE);
  }
}

/** Makes an edit of the columns of a table, or refuses it, in French. */
export function editTable(writer: Writer, edit: TableEdit) {
  switch (edit.kind) {
    case "column-add":
      addColumn(writer, edit.table, edit.column);
      break;
    case "column-optional":
      setOptional(writer, edit.at, edit.optional);
      break;
    case "column-remove":
      removeColumn(writer, edit.at);
      break;
    case "column-name":
      setName(writer, edit.at, edit.name);
      break;
    case "documentation":
      setDocumentation(writer, edit);
      break;
    case "column-constraints":
      setConstraints(writer, edit);
      break;
    case "column-unique":
      setUnique(writer, edit.table, edit.column, edit.unique, edit.ignoreCase === true);
      break;
    case "column-private":
      setPrivate(writer, edit.table, edit.column, edit.private);
      break;
    case "column-default":
      setDefault(writer, edit);
      break;
    case "column-type":
      setType(writer, edit);
      break;
    case "index-add":
    case "index-remove":
      setIndexes(writer, edit);
      break;
    case "check-add":
    case "check-remove":
      setRowChecks(writer, edit);
      break;
  }
}
