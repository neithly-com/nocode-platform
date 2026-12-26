import { columnsOf } from "./tables";

/**
 * The names a version of an extension no longer has (#1970). The tool cannot tell a rename from a
 * removal: it says what is gone, the author says why in the changelog, and the person renames.
 */

/** A name in the project, and the one the extension gave it when the person changed it. */
export type OwnedName = { name: string; original: string };

/** The names of a version that hold something of the person: rows, values, choices. */
export type VersionNames = {
  tables: (OwnedName & { columns: OwnedName[] })[];
  env: string[];
  settings: string[];
};

export type GoneName = OwnedName & {
  kind: "table" | "column" | "variable" | "setting";
  /** The table of a column, as the project names it. */
  table?: string;
};

/** How a name is said and told from the others: a column with its table. */
export const goneLabel = ({ table, name }: { table?: string | null | undefined; name: string }) =>
  table == null ? name : `${table}.${name}`;

export function goneNames(before: VersionNames, after: VersionNames): GoneName[] {
  const own = (names: readonly string[], kept: readonly string[], kind: "variable" | "setting") =>
    names
      .filter((name) => !kept.includes(name))
      .map((name): GoneName => ({ kind, name, original: name }));
  return [
    ...before.tables.flatMap(({ name, original, columns }): GoneName[] => {
      const now = after.tables.find((table) => table.name === name);
      // Its columns go with it: said once.
      if (now === undefined) return [{ kind: "table", name, original }];
      return columns
        .filter((column) => !now.columns.some((each) => each.name === column.name))
        .map((column) => ({ kind: "column", table: name, ...column }));
    }),
    ...own(before.env, after.env, "variable"),
    ...own(before.settings, after.settings, "setting"),
  ];
}

/** The columns of a table file as an update leaves them named: by the person where they did. */
export function columnNames(given: string, personal: ReadonlyMap<string, string> = new Map()) {
  return columnsOf(given).map(({ key, name }): OwnedName => ({
    name: personal.get(key) ?? name,
    original: name,
  }));
}

/** The columns the person named otherwise than the version installed, by their key in the code. */
export function personalColumns(given: string, ours: string) {
  const theirs = new Map(columnsOf(given).map(({ key, name }) => [key, name]));
  return new Map(
    columnsOf(ours).flatMap(({ key, name }) =>
      theirs.has(key) && theirs.get(key) !== name ? [[key, name] as const] : [],
    ),
  );
}
