import type { SyntaxNode } from "@lezer/common";

import { syncImports } from "./edit-imports";
import { edited } from "./edit-module";
import { quoted, type Writer } from "./edit-writer";
import { relativeTo, SCRIPT } from "./move-imports";
import { constants, importsOf } from "./read-file";
import { argumentsOf, children, nextCode, type Source, sourceOf } from "./syntax";
import { calleeOf } from "./workflow";

// The file of a project that says what its tables are for (ADR 0100): which of them has a type, and
// which of its columns answers each thing an extension asks. Read without running it, and changed in
// place, so that what a developer wrote in it by hand stays.

export const TABLE_TYPES_PATH = "packages/db/src/table-types.ts";
const FOLDER = "packages/db/src";
const SDK = "@repo/extension-sdk/table-types";
/** The type the tool brings: the table of the people, the only one of its type. */
export const USERS_TYPE = "users";

/** A table that has a type, its columns by their names in the code. */
export interface TypedTable {
  /** `users`, or that of an extension by its key and its name: `acme--teams:groups`. */
  type: string;
  /** The variable the code reads the table by, and the file it is imported from. */
  table: string;
  from: string | undefined;
  id: string | undefined;
  /** The columns of the display name, in order. */
  name: string[];
  /** By the key of the extension that asks, then by the name it gave what it asks. */
  columns: Record<string, Record<string, string>>;
}

/** The object given to `tableTypes({ … })`; none when the file is written otherwise. */
function typesObject(source: Source) {
  const call = constants(source)
    .map(({ value }) => value)
    .find((value) => value.name === "CallExpression" && callee(source, value) === "tableTypes");
  const object = call && argumentsOf(call)[0];
  return object?.name === "ObjectExpression" ? object : undefined;
}

const callee = (source: Source, call: SyntaxNode) => source.path(calleeOf(call))?.join(".");

/** The calls `linked(table, { … })` of a type: one alone, or a list of them. */
function linkedCalls(source: Source, value: SyntaxNode | null) {
  const listed = value?.name === "ArrayExpression" ? children(value) : value ? [value] : [];
  return listed.flatMap((call) => {
    if (call.name !== "CallExpression" || callee(source, call) !== "linked") return [];
    const [table, options] = argumentsOf(call);
    return table && options?.name === "ObjectExpression" ? [{ call, table, options }] : [];
  });
}

const entriesOf = (source: Source, object: SyntaxNode | undefined) =>
  (object?.name === "ObjectExpression" ? object.getChildren("Property") : []).flatMap(
    (property) => {
      const entry = source.entry(property);
      return entry?.value ? [{ property, key: entry.key, value: entry.value }] : [];
    },
  );

const propertyOf = (source: Source, object: SyntaxNode | undefined, key: string) =>
  entriesOf(source, object).find((entry) => entry.key === key);

/** Every table with a type, in the order of the file; none when it is not written the way the tool does. */
export function readTableTypes(text: string): TypedTable[] | undefined {
  const source = sourceOf(text);
  const object = typesObject(source);
  if (!object) return undefined;
  const imports = importsOf(source);
  return entriesOf(source, object).flatMap(({ key, value }) =>
    linkedCalls(source, value).map(({ table, options }): TypedTable => {
      const variable = source.of(table);
      const named = propertyOf(source, options, "name")?.value;
      return {
        type: key,
        table: variable,
        from: imports[variable],
        id: source.string(propertyOf(source, options, "id")?.value),
        name: named?.name === "ArrayExpression" ? source.strings(named) : [],
        columns: Object.fromEntries(
          entriesOf(source, propertyOf(source, options, "columns")?.value).map((extension) => [
            extension.key,
            Object.fromEntries(
              entriesOf(source, extension.value).flatMap(({ key: need, value: column }) => {
                const name = source.string(column);
                return name === undefined ? [] : [[need, name] as const];
              }),
            ),
          ]),
        ),
      };
    }),
  );
}

/** A key of an object, between quotes only where it needs them, as the formatter writes it. */
const keyCode = (key: string) => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : quoted(key));

/** `code` as the value of `key` in an object: in place of the one it has, else after the others. */
function setProperty(writer: Writer, object: SyntaxNode, key: string, code: string) {
  const entries = entriesOf(writer.source, object);
  const existing = entries.find((entry) => entry.key === key);
  if (existing) {
    if (writer.source.of(existing.value) !== code) {
      writer.change(existing.value.from, existing.value.to, code);
    }
    return;
  }
  const last = object.getChildren("Property").at(-1);
  const entry = `${keyCode(key)}: ${code}`;
  if (!last) {
    writer.change(object.from + 1, object.from + 1, ` ${entry} `);
    return;
  }
  const after = nextCode(last);
  if (after?.name === ",") writer.change(after.to, after.to, ` ${entry},`);
  else writer.change(last.to, last.to, `, ${entry}`);
}

/** Takes a property, or an element of a list, off with the comma that goes with it. */
function removeItem(writer: Writer, item: SyntaxNode) {
  const after = nextCode(item);
  let before = item.prevSibling;
  while (before && before.name.endsWith("Comment")) before = before.prevSibling;
  const range =
    after?.name === ","
      ? { from: item.from, to: after.to }
      : { from: before?.name === "," ? before.from : item.from, to: item.to };
  writer.change(range.from, range.to, "");
  return range;
}

const columnsCode = (columns: Readonly<Record<string, string>>) =>
  `{ ${Object.entries(columns)
    .map(([need, column]) => `${keyCode(need)}: ${quoted(column)}`)
    .join(", ")} }`;

/** The object of options as the tool writes it for a table that had no type. */
const optionsCode = (typed: TypedTable) =>
  [
    `{ id: ${quoted(typed.id ?? "id")}`,
    ...(typed.name.length > 0 ? [`name: [${typed.name.map(quoted).join(", ")}]`] : []),
    `columns: { ${Object.entries(typed.columns)
      .map(([extension, columns]) => `${keyCode(extension)}: ${columnsCode(columns)}`)
      .join(", ")} } }`,
  ].join(", ");

/** The file of a project where no table has a type yet. */
export const NO_TABLE_TYPES = `import { tableTypes } from ${quoted(SDK)};

// Which tables of the project the extensions work on, and which columns answer what they ask
// (ADR 0100). The console writes here; a change by hand is kept.
export const types = tableTypes({});
`;

/** The `from` of a table of `packages/db`, as this file imports it. */
export const tableImport = (path: string) => relativeTo(FOLDER, path.replace(SCRIPT, ""));

/**
 * The file with a table given its type: its identifier, its display name and the columns that answer
 * each extension named. What it says of the other extensions stays. Not formatted: the API formats what
 * it saves. None when it is not written the way the tool does.
 */
export function withTypedTable(text: string | undefined, typed: TypedTable): string | undefined {
  let next = text ?? NO_TABLE_TYPES;
  const write = (edit: (writer: Writer, object: SyntaxNode) => void) => {
    [next] = edited(TABLE_TYPES_PATH, next, (writer) => {
      const object = typesObject(writer.source);
      if (object) edit(writer, object);
    });
  };
  if (!typesObject(sourceOf(next))) return undefined;
  const code = `linked(${typed.table}, ${optionsCode(typed)})`;
  const find = (source: Source, object: SyntaxNode) =>
    linkedCalls(source, propertyOf(source, object, typed.type)?.value ?? null).find(
      ({ table }) => source.of(table) === typed.table,
    );

  const source = sourceOf(next);
  if (find(source, typesObject(source)!)) {
    const inOptions = (key: string, value: string) =>
      write((writer, object) => {
        const call = find(writer.source, object);
        if (call) setProperty(writer, call.options, key, value);
      });
    if (typed.id !== undefined) inOptions("id", quoted(typed.id));
    if (typed.name.length > 0) inOptions("name", `[${typed.name.map(quoted).join(", ")}]`);
    for (const [extension, columns] of Object.entries(typed.columns)) {
      write((writer, object) => {
        const call = find(writer.source, object);
        const all = call && propertyOf(writer.source, call.options, "columns")?.value;
        if (all?.name === "ObjectExpression") {
          setProperty(writer, all, extension, columnsCode(columns));
        } else if (call) {
          const own = `{ ${keyCode(extension)}: ${columnsCode(columns)} }`;
          setProperty(writer, call.options, "columns", own);
        }
      });
    }
    return next;
  }
  write((writer, object) => {
    const list = propertyOf(writer.source, object, typed.type)?.value;
    const last = list?.name === "ArrayExpression" ? children(list).at(-1) : undefined;
    if (last) {
      writer.change(last.to, last.to, `, ${code}`);
    } else setProperty(writer, object, typed.type, typed.type === USERS_TYPE ? code : `[${code}]`);
  });
  if (typed.from !== undefined) {
    const from = typed.from;
    [next] = edited(TABLE_TYPES_PATH, next, (writer) =>
      syncImports(writer, [], [typed.table], from),
    );
  }
  [next] = edited(TABLE_TYPES_PATH, next, (writer) => syncImports(writer, [], ["linked"], SDK));
  return next;
}

/**
 * The file without what an extension asked: its matches, and the types it brought. The table of the
 * people keeps its type, which is the project's.
 */
export function withoutExtension(text: string, extension: string): string {
  const [next] = edited(TABLE_TYPES_PATH, text, (writer) => {
    const { source } = writer;
    const ranges = entriesOf(source, typesObject(source)).flatMap(({ property, key, value }) => {
      if (key.startsWith(`${extension}:`)) return [removeItem(writer, property)];
      return linkedCalls(source, value).flatMap(({ options }) => {
        const all = propertyOf(source, options, "columns");
        const own = all && propertyOf(source, all.value, extension);
        if (!own) return [];
        const alone = entriesOf(source, all.value).length === 1;
        return [removeItem(writer, alone ? all.property : own.property)];
      });
    });
    syncImports(writer, ranges, [], SDK);
  });
  return next;
}
