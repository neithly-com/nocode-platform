import { readFile } from "./read-file";
import type { IndexedTable } from "./types";

// The columns renamed in the file of a table, as the database names them: what answers drizzle-kit,
// which cannot tell a rename from a column gone and another come (gardening test of 2026-12-15, L4).

/** A column under its new name, its values kept: names of the database. */
export interface ColumnRename {
  table: string;
  from: string;
  to: string;
}

/** The name a column has in the database when its table gives it none: `prixUnitaire`. */
export const snakeCased = (name: string) =>
  (name.match(/[\da-z]+|[A-Z]+(?![a-z])|[A-Z][\da-z]+/g) ?? [name])
    .map((word) => word.toLowerCase())
    .join("_");

/** A name an answer to drizzle-kit may hold. */
const SQL_NAME = /^[A-Za-z0-9_]{1,63}$/;

const tablesOf = (path: string, text: string) =>
  readFile(path, text).elements.filter(
    (element): element is IndexedTable => element.kind === "table",
  );

/**
 * The columns whose key a rename changed between two texts of a file, each at its place: a rename
 * adds and moves none. One that says its name in the database, `text("stock")`, keeps it there.
 */
export function columnRenames(path: string, before: string, after: string): ColumnRename[] {
  const tables = tablesOf(path, after);
  return tablesOf(path, before).flatMap((table, place) => {
    const now = tables[place];
    const { name } = table;
    if (name === undefined || now?.name !== name) return [];
    if (now.columns.length !== table.columns.length) return [];
    // `snakeCase.table` and the `table` of the SDK write the names themselves, `pgTable` takes them as they are.
    const snake = /\bsnakeCase\b|(?<![.\w$])table\(/.test(
      before.slice(table.at.from, table.at.to).split("{")[0]!,
    );
    const named = (key: string) => (snake ? snakeCased(key) : key);
    return table.columns.flatMap((column, index) => {
      const next = now.columns[index]!;
      const own = /^[\w.]+\(\s*["'`]/.test(before.slice(column.at.from));
      const rename = { table: name, from: named(column.name), to: named(next.name) };
      return own ||
        rename.from === rename.to ||
        !Object.values(rename).every((part) => SQL_NAME.test(part))
        ? []
        : [rename];
    });
  });
}

/**
 * The tables before a commit, each column renamed under its name after it: what changes besides.
 * A rename undone by hand since, its old name back or its new one gone, says nothing.
 */
export function underNewNames(
  before: readonly IndexedTable[],
  after: readonly IndexedTable[],
  renames: readonly ColumnRename[],
): IndexedTable[] {
  const named = (table: IndexedTable | undefined, name: string) =>
    table?.columns.find((column) => column.name === name || snakeCased(column.name) === name);
  return before.map((table) => {
    const now = after.find(({ name }) => name === table.name);
    const next = new Map(
      renames.flatMap(({ table: name, from, to }) => {
        const [was, is] = [named(table, from), named(now, to)];
        return name === table.name && was && is && !named(now, from) ? [[was, is.name]] : [];
      }),
    );
    return {
      ...table,
      columns: table.columns.map((column) => ({
        ...column,
        name: next.get(column) ?? column.name,
      })),
    };
  });
}
