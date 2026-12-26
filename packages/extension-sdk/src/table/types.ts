import { getTableName } from "drizzle-orm";

import { type Needs, type Row, type Rows, rowsOf } from "./linked-rows";
import { types } from "./project";
import type { LinkedTable } from "./table-types";

/** The names a type keeps for itself. */
type Free<N, Taken extends string> = N & { [Name in Taken]?: never };

export type Person<N extends Needs> = Row<N, { name: string | null }>;

/**
 * The table of the people of the project, whatever it is called there:
 *
 * ```ts
 * export const people = users.with({ email: column("E-mail", text(), { unique: true }) });
 * ```
 *
 * A person always has an `id` and a `name`. `key` is that of the extension: the tool writes it as it
 * installs, as it does the start of the name of a table.
 */
export const users = {
  with: <const N extends Needs>(needs: Free<N, "id" | "name">, key = "") =>
    rowsOf<N, { name: string | null }>({
      label: "Users",
      find: () => types.users,
      needs,
      keyOf: () => key,
      named: true,
    }),
};

export type OneTable<N extends Needs> = Rows<N> & {
  /** The same table, with columns another extension asks for beside those of the type. */
  with<const M extends Needs>(needs: Free<M, "id" | (keyof N & string)>, key?: string): Rows<N & M>;
};
export type ManyTables<N extends Needs> = {
  /** Every table the project gave the type, each with its rows. */
  tables(): (Rows<N> & { tableName: string })[];
};

/**
 * A type an extension brings, in a file `*.type.ts`: for one table of the project (`unique: true`,
 * its groups) or for as many as it wants (`unique: false`, all that belongs to a person). `key` is
 * written by the tool as it installs: `<extension>:<type>`. Without it, in the tests of an author, the
 * type goes by its label (`testTables`).
 */
export function tableType<const N extends Needs>(
  label: string,
  options: { unique: true; columns: Free<N, "id"> },
  key?: `${string}:${string}`,
): OneTable<N>;
export function tableType<const N extends Needs>(
  label: string,
  options: { unique: false; columns: Free<N, "id"> },
  key?: `${string}:${string}`,
): ManyTables<N>;
export function tableType(
  label: string,
  { unique, columns }: { unique: boolean; columns: Needs },
  key: `${string}:${string}` = `:${label}`,
): object {
  const [owner = ""] = key.split(":");
  const found = () => types[key] ?? [];
  const over = (
    find: () => LinkedTable | undefined,
    needs: Needs,
    keyOf: (need: string) => string,
  ) => rowsOf<Needs, object>({ label, find, needs, keyOf, named: false });

  if (!unique) {
    return {
      tables: () =>
        found().map((each) =>
          // Set on the object: a copy would read its getters once.
          Object.assign(
            over(
              () => each,
              columns,
              () => owner,
            ),
            { tableName: getTableName(each.table) },
          ),
        ),
    };
  }
  const only = () => {
    const [first, ...others] = found();
    if (others.length > 0) throw new Error(`${label} is a type for one table of the project`);
    return first;
  };
  return Object.assign(
    over(only, columns, () => owner),
    {
      with: (needs: Needs, asker = "") =>
        over(only, { ...columns, ...needs }, (need) => (need in needs ? asker : owner)),
    },
  );
}
