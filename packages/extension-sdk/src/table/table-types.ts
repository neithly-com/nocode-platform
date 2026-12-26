import type { AnyPgColumn, AnyPgTable } from "drizzle-orm/pg-core";

// What a project writes in `packages/db/src/table-types.ts` (ADR 0100): which of its tables has a
// type, and which of its columns answers each need. Apart from what extensions import, which reads
// that file in turn: one entry for both would import itself.

/** A table of the project that has a type, with the columns that answer the needs. */
export type LinkedTable = {
  table: AnyPgTable;
  id: AnyPgColumn;
  /** The display name of a person: one or several columns, in order. */
  name: readonly AnyPgColumn[];
  /** By the key of the extension that asks, then by the name it gave the need. */
  columns: Readonly<Record<string, Readonly<Record<string, AnyPgColumn>>>>;
};

/** `users`, the type the tool brings, for one table; those of extensions by `<key>:<name>`. */
export type TableTypes = {
  users?: LinkedTable;
  [type: `${string}:${string}`]: readonly LinkedTable[];
};

type ColumnName<T extends AnyPgTable> = keyof T["_"]["columns"] & string;

/**
 * Says which columns of a table answer the needs, by their names in the code: one the table does
 * not have does not compile.
 */
export function linked<T extends AnyPgTable>(
  table: T,
  by: {
    id: ColumnName<T>;
    name?: readonly ColumnName<T>[];
    columns?: Readonly<Record<string, Readonly<Record<string, ColumnName<T>>>>>;
  },
): LinkedTable {
  const column = (name: string) => {
    const found = Object.entries(table).find(([key]) => key === name)?.[1];
    if (found === undefined) throw new Error(`The table has no column ${name}`);
    return found as AnyPgColumn;
  };
  return {
    table,
    id: column(by.id),
    name: (by.name ?? []).map(column),
    columns: Object.fromEntries(
      Object.entries(by.columns ?? {}).map(([extension, needs]) => [
        extension,
        Object.fromEntries(Object.entries(needs).map(([need, name]) => [need, column(name)])),
      ]),
    ),
  };
}

/** The types of the tables of a project, in one object: a second `users` does not compile. */
export const tableTypes = (types: TableTypes): TableTypes => types;
