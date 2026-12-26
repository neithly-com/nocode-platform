import { type DefaultKind, defaultCall } from "./column-default";
import { type Creation, isSlug, type WrittenFile } from "./create-workflow";
import { syncImports } from "./edit-imports";
import { addToModule, aliasOf, APP_SOURCE, append, edited, moduleIn, pascal } from "./edit-module";
import { indentOf, quoted, Refusal, refuse, type Writer } from "./edit-writer";
import { relativeTo, SCRIPT } from "./move-imports";
import { importsOf } from "./read-file";
import { say } from "./say";
import { argumentsOf, children } from "./syntax";
import { ignoreCaseCode } from "./table-checks";
import type { IndexedTable } from "./types";
import { calleeOf } from "./workflow";

// A new event, function or table, written where the project's conventions want them (board
// V3-nouvel-element, lot 8 of the big test; ADR 0020, revision of 22 November): an event or a
// function in the folder of its kind, `events/` or `functions/`, of the folder chosen; an event
// declared to the engine by its module (`WorkflowsModule.forFeature({ events })`), a function in
// its providers. A function is a class of steps (ADR 0023): it starts with one, empty, as a new
// workflow does. A table goes where the generator writes them, exported for drizzle-kit.

const WORKFLOWS = "#src/workflows/workflows.module";
const ENGINE = "@repo/workflow";

/**
 * The types a field of a new event's payload takes, in the order of the one list of types, each
 * with the zod that writes it: those of an input, a list of choices with its values (test of
 * 2026-12-13, J15).
 */
export const NEW_FIELD_TYPES = {
  string: "z.string()",
  int: "z.int()",
  number: "z.number()",
  boolean: "z.boolean()",
  uuid: "z.uuid()",
  date: "z.iso.date()",
  datetime: "z.iso.datetime({ offset: true })",
  enum: "z.enum([])",
  object: "z.object({})",
} as const;
export type NewFieldType = keyof typeof NEW_FIELD_TYPES;

export interface NewEvent {
  /** The folder chosen: the file goes in its `events/`. */
  folder: string;
  /** Its name, as workflows wait for it: `order.shipped`. */
  name: string;
  /** What the console shows of it, written when given: « Commande expédiée ». */
  description?: string;
  /** Its fields; a list of choices with its values, in their order. */
  fields: { name: string; type: NewFieldType; values?: string[] }[];
}

export interface NewFunction {
  /** The folder chosen: the file goes in its `functions/`. */
  folder: string;
  /** Its slug, which prefixes the keys of its steps: `send-reminders.run`. */
  slug: string;
}

/**
 * The kinds of a column of a new table: those of a field, and a decimal for amounts, a day, a list
 * of choices, a relation to another table (gardening test of 2026-12-14, J1 and J4).
 */
export const NEW_COLUMN_TYPES = [
  "string",
  "int",
  "decimal",
  "number",
  "boolean",
  "uuid",
  "date",
  "datetime",
  "enum",
  "relation",
] as const;
export type NewColumnType = (typeof NEW_COLUMN_TYPES)[number];

/**
 * The table a relation points at, by its key `id`, and the type that key has, which the column
 * that points at it takes.
 */
export interface TableReference {
  /** Its name in the database. */
  name: string;
  /** The variable the code reads it by, which the new file imports. */
  declaredAs: string;
  path: string;
  key: "uuid" | "integer" | "text";
  /** It leads back to the table that points at it: TypeScript cannot work out either type alone. */
  loops?: true;
}

/** `cascade`: those rows are deleted too. `set null`: their column is emptied. */
export const ON_DELETE = ["cascade", "set null"] as const;
export type OnDelete = (typeof ON_DELETE)[number];

export interface NewColumn {
  name: string;
  type: NewColumnType;
  /** A row may leave it empty: no `.notNull()`. Required unless said (J2). */
  optional?: boolean;
  /**
   * What a row takes when it gives none: Oui or Non for a boolean, one of the values of a list, a
   * text or a number as typed, `now` for a day or a moment (K9).
   */
  default?: boolean | string;
  /** The values of a list of choices, in their order. */
  values?: string[];
  /** The table a relation points at. */
  references?: TableReference;
  /** What deleting the row a relation points at does to the rows that do: refused without it. */
  onDelete?: OnDelete;
  /** No two rows hold the same value. */
  unique?: boolean;
  /** With `unique`, on a text: `Ann` and `ann` are the same value. */
  ignoreCase?: boolean;
  /** A list of values of its type (`.array()` of Postgres), not a relation, with no default. */
  array?: boolean;
}

export interface NewTable {
  /** Its name in the database: `shipments`. */
  name: string;
  /** Its columns, besides `id`, its key, and `created_at`, which it starts with. */
  columns: NewColumn[];
}

/** Where the tables of a project are, and the file that exports them to drizzle-kit. */
export const TABLES_FOLDER = "packages/db/src/tables";
export const SCHEMA_PATH = "packages/db/src/schema.ts";

/** The columns every new table has, as the generator writes them: its key, and when it was made. */
export const TABLE_OWN_COLUMNS = ["id", "created_at"] as const;

/**
 * The column of each plain type, as the generator writes it (`fields.ts` of the generator). A
 * decimal holds an amount exactly, two digits after the point, as money is counted: a
 * doublePrecision would add 0.1 and 0.2 into 0.30000000000000004 (J4).
 */
const COLUMN_TYPES: Record<
  Exclude<NewColumnType, "enum" | "relation">,
  { pg: string; call: string }
> = {
  string: { pg: "text", call: "text()" },
  int: { pg: "integer", call: "integer()" },
  decimal: { pg: "numeric", call: "numeric({ precision: 12, scale: 2 })" },
  number: { pg: "doublePrecision", call: "doublePrecision()" },
  boolean: { pg: "boolean", call: "boolean()" },
  uuid: { pg: "uuid", call: "uuid()" },
  date: { pg: "date", call: "date()" },
  datetime: { pg: "timestamp", call: "timestamp({ withTimezone: true })" },
};

/** The column that points at a key of each type. */
const KEY_COLUMNS: Record<TableReference["key"], { pg: string; call: string }> = {
  uuid: COLUMN_TYPES.uuid,
  integer: COLUMN_TYPES.int,
  text: COLUMN_TYPES.string,
};

/**
 * The key a relation points at: the column `id` of a table, which the generator gives every table,
 * when a column of uuid, integer or text holds its values as they are. A key of `bigint` or of
 * another type is left to the code.
 */
const KEY_TYPES: Record<string, TableReference["key"]> = {
  uuid: "uuid",
  integer: "integer",
  serial: "integer",
  smallint: "integer",
  smallserial: "integer",
  text: "text",
  varchar: "text",
};

/** The table a relation can point at, by its key `id`; none when it has no such key. */
export function tableReferenceOf(
  table: Pick<IndexedTable, "name" | "declaredAs" | "path"> & {
    columns: readonly { name: string; type: string; array?: boolean }[];
  },
): TableReference | undefined {
  const key = table.columns.find((column) => column.name === "id");
  const type = key && !key.array ? KEY_TYPES[key.type] : undefined;
  if (type === undefined || table.name === undefined || table.declaredAs === undefined) {
    return undefined;
  }
  return { name: table.name, declaredAs: table.declaredAs, path: table.path, key: type };
}

/** The variable of the list of a column: `chantiers` and `statut` give `chantiersStatutEnum`. */
const enumVariableOf = (table: string, column: string) =>
  `${tableVariableOf(`${table}_${column}`).slice(0, -"Table".length)}Enum`;

/** Postgres refuses a value of an enum longer than this (`NAMEDATALEN` - 1). */
const ENUM_VALUE_BYTES = 63;

/** As the definition format wrote event names: words separated by dots. */
const EVENT_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A name in the database, as the definition format wrote those of tables. */
const SQL_NAME = /^[a-z][a-z0-9_]*$/;

/** The folder of a kind under the one chosen: `orders` gives `orders/events`; `orders/events` stays. */
const folderOfKind = (folder: string, kind: "events" | "functions") =>
  folder.slice(folder.lastIndexOf("/") + 1) === kind ? folder : `${folder}/${kind}`;

/** The variable of an event, as the generator names it: `order.shipped` gives `orderShippedEvent`. */
export const eventVariableOf = (name: string) =>
  `${name.replace(/[-_.]+(.)/g, (_match, letter: string) => letter.toUpperCase())}Event`;

/** The file of a new event: `order.shipped` goes in `events/order-shipped.event.ts`. */
/**
 * The name of an event from its label, as the slug of a workflow comes from its name: « Commande
 * créée » gives `commande.creee`. Its words go between points; a word that starts with a digit
 * joins the one before (`lot_2`), and none starts the name.
 */
export function eventNameOf(label: string) {
  const words = label
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    // No mark to take off: two letters in one.
    .replaceAll("œ", "oe")
    .replaceAll("æ", "ae")
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
  const parts: string[] = [];
  for (const word of words) {
    if (!/^[0-9]/.test(word)) parts.push(word);
    else if (parts.length > 0) parts[parts.length - 1] += `_${word}`;
  }
  return parts.join(".");
}

export const eventPathOf = (event: Pick<NewEvent, "folder" | "name">) =>
  `${folderOfKind(event.folder, "events")}/${event.name.replaceAll(".", "-")}.event.ts`;

/** The variable of a table, as the generator names it: `order_items` gives `orderItemsTable`. */
export const tableVariableOf = (name: string) =>
  `${name.replace(/[-_.]+(.)/g, (_match, letter: string) => letter.toUpperCase())}Table`;

/** The file of a new table: `packages/db/src/tables/shipments.table.ts`. */
export const tablePathOf = (name: string) => `${TABLES_FOLDER}/${name}.table.ts`;

/** The class of a new function: `send-reminders` gives `SendReminders`. */
export const functionClassOf = (slug: string) => pascal(slug);

/** The file of a new function: `functions/send-reminders.function.ts`. */
export const functionPathOf = (fn: NewFunction) =>
  `${folderOfKind(fn.folder, "functions")}/${fn.slug}.function.ts`;

/** Why a new event cannot be written as given, or nothing. */
/** Whether a name is one an event can have: words in lowercase between points, `order.shipped`. */
export const isEventName = (name: string) => EVENT_NAME.test(name);

export function checkNewEvent(event: NewEvent): string | undefined {
  if (!APP_SOURCE.test(`${event.folder}/`)) {
    return say("create.eventPlace");
  }
  if (event.name.trim() === "") return say("create.noName");
  if (!EVENT_NAME.test(event.name)) {
    return say("create.eventName");
  }
  const seen = new Set<string>();
  for (const [at, field] of event.fields.entries()) {
    if (field.name.trim() === "") return say("create.fieldNoName", { position: at + 1 });
    if (!FIELD_NAME.test(field.name)) {
      return say("create.fieldName", { name: field.name });
    }
    if (seen.has(field.name)) return say("create.fieldTwice", { name: field.name });
    seen.add(field.name);
    if (!Object.hasOwn(NEW_FIELD_TYPES, field.type)) {
      return say("create.type", {
        type: field.type,
        types: Object.keys(NEW_FIELD_TYPES).join(", "),
      });
    }
    if (field.type === "enum") {
      const refused = checkValues(field.name, field.values);
      if (refused) return refused;
    }
  }
  return undefined;
}

/** Why the values of a list of choices cannot be written, or nothing: one at least, each once. */
function checkValues(name: string, given: readonly string[] | undefined) {
  const values = given ?? [];
  if (values.length === 0) return say("create.choicesNone", { name });
  const seen = new Set<string>();
  for (const value of values) {
    if (value.trim() === "") return say("create.choicesEmpty", { name });
    if (seen.has(value)) return say("create.choicesTwice", { name, value });
    seen.add(value);
  }
  return undefined;
}

/** Why a new function cannot be written as given, or nothing. */
export function checkNewFunction(fn: NewFunction): string | undefined {
  if (!APP_SOURCE.test(`${fn.folder}/`)) {
    return say("create.functionPlace");
  }
  if (!isSlug(fn.slug)) {
    return say("create.functionName");
  }
  return undefined;
}

/** Why a new table cannot be written as given, or nothing. */
export function checkNewTable(table: NewTable): string | undefined {
  if (table.name.trim() === "") return say("create.noName");
  if (!SQL_NAME.test(table.name)) {
    return say("create.tableName");
  }
  const own: readonly string[] = TABLE_OWN_COLUMNS;
  const seen = new Set<string>();
  for (const [at, column] of table.columns.entries()) {
    if (column.name.trim() === "") return say("create.columnNoName", { position: at + 1 });
    if (!SQL_NAME.test(column.name)) {
      return say("create.columnName", { name: column.name });
    }
    if (own.includes(column.name)) return say("create.columnExists", { name: column.name });
    if (seen.has(column.name)) return say("create.columnTwice", { name: column.name });
    seen.add(column.name);
    const refused = checkNewColumn(column);
    if (refused !== undefined) return refused;
  }
  return undefined;
}

/** Whether a name is one of a table or a column: lowercase, digits and _, no digit first. */
export const isSqlName = (name: string) => SQL_NAME.test(name);

/** Why a column of a table cannot be written as given, besides its name, or nothing. */
export function checkNewColumn(column: NewColumn): string | undefined {
  const { name, type } = column;
  if (!NEW_COLUMN_TYPES.includes(type)) {
    return say("create.type", { type, types: NEW_COLUMN_TYPES.join(", ") });
  }
  if (column.ignoreCase && (type !== "string" || column.array)) {
    return say("table.ignoreCaseColumn", { name });
  }
  if (type === "enum") {
    const values = column.values ?? [];
    if (values.length === 0) return say("create.choicesNone", { name });
    const seen = new Set<string>();
    for (const value of values) {
      if (value.trim() === "") return say("create.choicesEmpty", { name });
      if (seen.has(value)) return say("create.choicesTwice", { name, value });
      if (new TextEncoder().encode(value).length > ENUM_VALUE_BYTES) {
        return say("create.choiceTooLong", { value, name, bytes: ENUM_VALUE_BYTES });
      }
      seen.add(value);
    }
  }
  if (type === "relation" && column.references === undefined) {
    return say("create.relationNoTable", { name });
  }
  if (type === "relation" && column.onDelete === "set null" && !column.optional) {
    return say("create.onDeleteNull", { name });
  }
  if (column.array && type === "relation") return say("create.arrayOfRelation", { name });
  if (column.array && column.default !== undefined) return say("create.arrayDefault", { name });
  if (column.default === undefined) return undefined;
  const written = newDefault(column, column.default);
  if (!written) {
    return say("create.noDefault", { name });
  }
  return "refused" in written ? written.refused : undefined;
}

/** What the default of a new column is, by its type; none for a uuid, nor for a relation. */
export const NEW_DEFAULTS: Partial<Record<NewColumnType, DefaultKind>> = {
  string: "text",
  int: "int",
  decimal: "decimal",
  number: "number",
  boolean: "boolean",
  date: "day",
  datetime: "moment",
  enum: "choice",
};

/** The call of a new column's default, or why it is refused; nothing for a type that takes none. */
export function newDefault({ name, type, values }: NewColumn, value: string | boolean) {
  const kind = NEW_DEFAULTS[type];
  return kind && defaultCall({ name, kind, values, amount: type === "decimal" }, value);
}

/** The text of a new event: its name and the schema of its payload. */
function eventSource(event: NewEvent) {
  const fields = event.fields.map(
    (field) =>
      `${field.name}: ${
        field.type === "enum"
          ? `z.enum([${(field.values ?? []).map(quoted).join(", ")}])`
          : NEW_FIELD_TYPES[field.type]
      }`,
  );
  const shape = fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
  const description = event.description?.trim();
  const options = description ? `, { description: ${quoted(description)} }` : "";
  return [
    `import { defineEvent } from ${quoted(ENGINE)};`,
    'import { z } from "zod";',
    "",
    `export const ${eventVariableOf(event.name)} = defineEvent(${quoted(event.name)}, z.object(${shape})${options});`,
    "",
  ].join("\n");
}

/** The text of a new function: its slug, and a first step with nothing in it yet. */
function functionSource(fn: NewFunction) {
  return [
    `import { Step, WorkflowFunction } from ${quoted(ENGINE)};`,
    "",
    `@WorkflowFunction({ slug: ${quoted(fn.slug)} })`,
    `export class ${functionClassOf(fn.slug)} {`,
    "  @Step()",
    "  async run() {}",
    "}",
    "",
  ].join("\n");
}

/** What a column writes: its definition, the functions of pg-core it calls, its list, its import. */
export interface ColumnCode {
  /** `uuid().notNull().references(() => clientsTable.id)`. */
  call: string;
  pg: string[];
  /** Its list of choices, a `pgEnum` of the file. */
  enum?: { variable: string; declaration: string };
  /** The table a relation points at, which the file imports. */
  references?: TableReference;
}

/** `.references(() => clientsTable.id, { onDelete: "cascade" })`. */
export function referenceCall(
  { declaredAs, loops }: TableReference,
  onDelete?: OnDelete,
  options: readonly string[] = onDelete ? [`onDelete: ${quoted(onDelete)}`] : [],
) {
  const written = options.length > 0 ? `, { ${options.join(", ")} }` : "";
  return `.references(()${loops ? ": AnyPgColumn" : ""} => ${declaredAs}.id${written})`;
}

/**
 * The code of a column of a table, as « Nouvelle table » writes it: required unless it is said
 * optional, a list of choices a `pgEnum` of the file, which Postgres checks and the index reads, a
 * relation the key of the table it points at.
 */
export function columnCode(column: NewColumn, table: string): ColumnCode {
  const pg: string[] = [];
  const code: Omit<ColumnCode, "call" | "pg"> = {};
  let call: string;
  if (column.type === "enum") {
    const variable = enumVariableOf(table, column.name);
    pg.push("pgEnum");
    const values = (column.values ?? []).map(quoted).join(", ");
    code.enum = {
      variable,
      declaration: `export const ${variable} = pgEnum(${quoted(`${table}_${column.name}`)}, [${values}]);`,
    };
    call = `${variable}()`;
  } else if (column.type === "relation") {
    const target = column.references!;
    pg.push(KEY_COLUMNS[target.key].pg);
    if (target.loops) pg.push("type AnyPgColumn");
    code.references = target;
    call = KEY_COLUMNS[target.key].call;
  } else {
    pg.push(COLUMN_TYPES[column.type].pg);
    call = COLUMN_TYPES[column.type].call;
  }
  if (column.array) call += ".array()";
  if (!column.optional) call += ".notNull()";
  const written = column.default === undefined ? undefined : newDefault(column, column.default);
  if (written && "call" in written) call += `.${written.call}`;
  // Ignoring case, its uniqueness is an index of the table instead.
  if (column.unique && !column.ignoreCase) call += ".unique()";
  if (code.references) call += referenceCall(code.references, column.onDelete);
  return { call, pg, ...code };
}

/**
 * The text of a new table, as the generator writes one: its key made by the database, its columns,
 * and when each row was made. A relation imports the table it points at, as the generator does,
 * by a path from the file.
 */
function tableSource(table: NewTable) {
  const pg = new Set(["snakeCase", "timestamp", "uuid"]);
  const imports = new Map<string, string>();
  const enums: string[] = [];
  const columns = table.columns.map((column) => {
    const code = columnCode(column, table.name);
    for (const name of code.pg) pg.add(name);
    if (code.enum) enums.push(code.enum.declaration);
    if (code.references) {
      const { declaredAs, path } = code.references;
      imports.set(declaredAs, relativeTo(TABLES_FOLDER, path.replace(SCRIPT, "")));
    }
    return `  ${column.name}: ${code.call},`;
  });
  const lowered = table.columns.filter((column) => column.unique && column.ignoreCase);
  const indexes = lowered.map((column) => {
    const name = `${table.name}_${column.name}_lower_unique`;
    return `    ${ignoreCaseCode(name, "table", [{ name: column.name, lowered: true }])},`;
  });
  if (indexes.length > 0) pg.add("uniqueIndex");
  const own = [...imports]
    .toSorted(([, a], [, b]) => a.localeCompare(b))
    .map(([variable, from]) => `import { ${variable} } from ${quoted(from)};`);
  return [
    'import { sql } from "drizzle-orm";',
    `import { ${[...pg].toSorted().join(", ")} } from "drizzle-orm/pg-core";`,
    ...(own.length > 0 ? ["", ...own] : []),
    ...(enums.length > 0 ? ["", ...enums] : []),
    "",
    `export const ${tableVariableOf(table.name)} = snakeCase.table(${quoted(table.name)}, {`,
    "  id: uuid().primaryKey().default(sql`uuidv7()`),",
    ...columns,
    "  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),",
    ...(indexes.length > 0 ? ["}, (table) => [", ...indexes, "]);"] : ["});"]),
    "",
  ].join("\n");
}

/** Refuses a name the module imports already, from another file than the new one. */
function checkFree(writer: Writer, name: string, from: string) {
  const imported = importsOf(writer.source)[name];
  if (imported !== undefined && imported !== from) {
    refuse(say("module.importsElsewhere", { name }));
  }
}

/**
 * `variable` in the events the module declares to the engine: in its call of
 * `WorkflowsModule.forFeature`, or in one added to its imports, made when it has none. Whether
 * `WorkflowsModule` is now read, which the caller imports.
 */
export function declareEvent(writer: Writer, variable: string): boolean {
  const read = moduleIn(writer);
  const feature = `WorkflowsModule.forFeature({ events: [${variable}] })`;
  const list = read.settings.get("imports");
  if (list === undefined) {
    // First in the module, as Nest's examples write it.
    const properties = read.object.getChildren("Property");
    const first = properties[0];
    if (!first) {
      append(writer, read.object, properties, `imports: [${feature}]`);
      return true;
    }
    const line = writer.lineAt(first.from);
    const ownLine = writer.text.slice(line.from, first.from).trim() === "";
    writer.change(
      first.from,
      first.from,
      `imports: [${feature}],${ownLine ? `\n${indentOf(line.text)}` : " "}`,
    );
    return true;
  }
  if (list.name !== "ArrayExpression") {
    refuse(say("module.eventImports"));
  }
  const items = children(list);
  const call = items.find(
    (item) =>
      item.name === "CallExpression" &&
      writer.source.path(calleeOf(item))?.join(".") === "WorkflowsModule.forFeature",
  );
  if (!call) {
    append(writer, list, items, feature);
    return true;
  }
  const [options] = argumentsOf(call);
  const events =
    options?.name === "ObjectExpression"
      ? writer.source.properties(options).get("events")
      : undefined;
  if (events?.name !== "ArrayExpression") {
    refuse(say("module.eventList"));
  }
  const declared = children(events);
  if (declared.some((item) => writer.source.of(item) === variable)) {
    refuse(say("module.declares", { name: variable }));
  }
  append(writer, events, declared, variable);
  return false;
}

/**
 * `export * from "./tables/<name>.table"` in the schema, after those of the other tables. With
 * none, before the first export, and the comment line just above it, which is that export's.
 */
function exportTable(writer: Writer, name: string) {
  const own = `./tables/${name}.table`;
  const { source } = writer;
  const exports = source.top.getChildren("ExportDeclaration");
  const fromOf = (node: (typeof exports)[number]) => source.string(node.getChild("String"));
  if (exports.some((node) => fromOf(node) === own))
    refuse(say("create.schemaExports", { file: own }));
  const line = `export * from ${quoted(own)};`;
  // What the schema of a database with no table holds to stay a module: the table takes its place,
  // and the lint refuses it beside an export.
  const empty = exports.find((node) => /^export\s*\{\s*\};?$/.test(source.of(node)));
  if (empty) {
    writer.change(empty.from, empty.to, line);
    return;
  }
  const last = exports.filter((node) => fromOf(node)?.startsWith("./tables/")).at(-1);
  if (last) {
    const end = writer.lineAt(last.to).to;
    writer.change(end, end, `\n${line}`);
    return;
  }
  const first = exports[0];
  if (!first) {
    const end = writer.text.length;
    const before = writer.text === "" || writer.text.endsWith("\n") ? "" : "\n";
    writer.change(end, end, `${before}${line}\n`);
    return;
  }
  let at = writer.lineAt(first.from).from;
  if (at > 0) {
    const above = writer.lineAt(at - 1);
    if (above.text.trim().startsWith("//")) at = above.from;
  }
  writer.change(at, at, `${line}\n`);
}

/** Runs `write`, a refusal given back as one. */
function creation(write: () => WrittenFile[]): Creation {
  try {
    return { files: write() };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/**
 * Writes a new event: its file, and its declaration in `module`. The files are not formatted: the
 * API formats what it saves.
 */
export function createEvent(event: NewEvent, module: { path: string; text: string }): Creation {
  const refusal = checkNewEvent(event);
  if (refusal) return { refused: refusal };
  return creation(() => {
    const path = eventPathOf(event);
    const own = aliasOf(path)!;
    const variable = eventVariableOf(event.name);
    let [text] = edited(module.path, module.text, (writer) => {
      checkFree(writer, variable, own);
      syncImports(writer, [], [variable], own);
    });
    let engine: boolean;
    [text, engine] = edited(module.path, text, (writer) => declareEvent(writer, variable));
    if (engine) {
      [text] = edited(module.path, text, (writer) =>
        syncImports(writer, [], ["WorkflowsModule"], WORKFLOWS),
      );
    }
    return [
      { path, text: eventSource(event), added: true },
      { path: module.path, text, added: false },
    ];
  });
}

/**
 * Writes a new function: its file, and its class in the providers of `module`. The files are not
 * formatted: the API formats what it saves.
 */
export function createFunction(fn: NewFunction, module: { path: string; text: string }): Creation {
  const refusal = checkNewFunction(fn);
  if (refusal) return { refused: refusal };
  return creation(() => {
    const path = functionPathOf(fn);
    const own = aliasOf(path)!;
    const className = functionClassOf(fn.slug);
    let [text] = edited(module.path, module.text, (writer) => {
      moduleIn(writer);
      checkFree(writer, className, own);
      syncImports(writer, [], [className], own);
    });
    [text] = edited(module.path, text, (writer) =>
      addToModule(writer, moduleIn(writer), "providers", className),
    );
    return [
      { path, text: functionSource(fn), added: true },
      { path: module.path, text, added: false },
    ];
  });
}

/**
 * Writes a new table: its file, and its export in `schema`, which drizzle-kit reads. The migration
 * is not written: drizzle-kit writes it from the schema. The files are not formatted: the API
 * formats what it saves.
 */
export function createTable(table: NewTable, schema: { path: string; text: string }): Creation {
  const refusal = checkNewTable(table);
  if (refusal) return { refused: refusal };
  return creation(() => {
    const [text] = edited(schema.path, schema.text, (writer) => exportTable(writer, table.name));
    return [
      { path: tablePathOf(table.name), text: tableSource(table), added: true },
      { path: schema.path, text, added: false },
    ];
  });
}
