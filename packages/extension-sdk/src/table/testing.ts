import type { AnyPgTable } from "drizzle-orm/pg-core";

import { types } from "./project";
import { linked, type TableTypes } from "./table-types";

/** A table that stands for one of a project: its columns by the names the extension asked for. */
export type TestTable = {
  table: AnyPgTable;
  id: string;
  /** The display name of a person: one or several columns, in order. */
  name?: readonly string[];
  columns?: Readonly<Record<string, string>>;
};

/**
 * Gives tables the types an extension works on, as the project it is installed in does: `users`, and
 * the types it brings by their label. It takes the place of what the call before gave.
 *
 * ```ts
 * testTables({ users: { table: clients, id: "id", columns: { email: "courriel" } } });
 * ```
 */
export function testTables(tables: Readonly<Record<string, TestTable | readonly TestTable[]>>) {
  const given: TableTypes = types;
  for (const type of Object.keys(given)) delete given[type as "users"];
  // Outside of a project the tool wrote no key: what is asked goes by the empty one.
  const link = ({ table, columns = {}, ...by }: TestTable) =>
    linked(table, { ...by, columns: { "": columns } });
  for (const [label, each] of Object.entries(tables)) {
    const all = [each].flat();
    if (label !== "users") given[`:${label}`] = all.map(link);
    else if (all.length === 1) given.users = link(all[0]!);
    else throw new Error("One table of a project holds its people");
  }
}
