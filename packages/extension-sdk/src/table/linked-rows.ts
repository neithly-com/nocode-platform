import { and, eq, getTableName, type SQL, sql } from "drizzle-orm";
import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type {
  AnyPgColumn,
  AnyPgTable,
  PgAsyncDatabase,
  PgColumnBuilder,
  UpdateDeleteAction,
} from "drizzle-orm/pg-core";

import { type ColumnOptions, isPointer, linkTo, type Need, type ValueOf } from "./column";
import { identifierKind } from "./identifier";
import type { LinkedTable } from "./table-types";

/** The database of the application, or a transaction on it: what is given is what is used. */
export type Db = PgAsyncDatabase<NodePgQueryResultHKT>;

export type Needs = Readonly<Record<string, Need<PgColumnBuilder, ColumnOptions>>>;
type Having<N extends Needs, O extends ColumnOptions> = {
  [Name in keyof N]: N[Name]["options"] extends O ? Name : never;
}[keyof N];
type Optional<N extends Needs> = Having<N, { optional: true }>;
type Unique<N extends Needs> = Having<N, { unique: true }>;

/** A row by the names of the extension: `undefined` for an optional column linked to nothing. */
export type Row<N extends Needs, Own = object> = { id: string } & Own & {
    [Name in Exclude<keyof N, Optional<N>>]: ValueOf<N[Name]>;
  } & { [Name in Optional<N>]: ValueOf<N[Name]> | undefined };

type Values<N extends Needs> = { [Name in keyof N]?: ValueOf<N[Name]> };

/** One key of `T` and no other. */
type One<T> = {
  [Name in keyof T]: { [Key in Name]: T[Key] } & { [Key in Exclude<keyof T, Name>]?: never };
}[keyof T];
type By<N extends Needs> = One<
  { id: string } & { [Name in Unique<N>]: NonNullable<ValueOf<N[Name]>> }
>;

export type Rows<N extends Needs, Own = object> = {
  /**
   * A row by its id or by one unique column, `undefined` for none. An id of the wrong form is that
   * of nobody. Throws `AmbiguousRow` rather than pick one of two.
   */
  find(db: Db, by: By<N>): Promise<Row<N, Own> | undefined>;
  /** Rows by the values of their columns, those of every row without `where`, by their id. */
  list(db: Db, options: { where?: Values<N>; limit: number }): Promise<Row<N, Own>[]>;
  /** Writes some columns of a row and gives it back, `undefined` when no row has that id. */
  update(db: Db, id: string, values: Values<N>): Promise<Row<N, Own> | undefined>;
  /** Whether the project linked an optional column. */
  has(name: Optional<N>): boolean;
  /** The columns of the project, for a query of your own. */
  readonly columns: { id: AnyPgColumn } & {
    [Name in Exclude<keyof N, Optional<N>>]: AnyPgColumn;
  } & { [Name in Optional<N>]: AnyPgColumn | undefined } & (Own extends { name: unknown }
      ? { name: SQL<string | null> }
      : object);
  /** The table of the project, for a query of your own. */
  readonly table: AnyPgTable;
  /** A column of a table of yours that points at a row, and goes with it unless said otherwise. */
  link(options?: { onDelete?: UpdateDeleteAction }): ReturnType<typeof linkTo>;
};

/** A column or a table the extension asked for, that the project linked to nothing. */
export class NotLinked extends Error {
  override name = "NotLinked";
}
/** Two rows for a value that has to name one: those a table had before it was asked to be unique. */
export class AmbiguousRow extends Error {
  override name = "AmbiguousRow";
}

/** Where the rows are, and who asks for each need: its columns are written under the key of that one. */
export type Source = {
  /** What the type is called, to say that no table has it. */
  label: string;
  find: () => LinkedTable | undefined;
  needs: Needs;
  keyOf: (need: string) => string;
  /** Whether a row has a display name. */
  named: boolean;
};

/** The columns of a display name, put together: those that are empty leave no space. */
const nameOf = ({ name }: LinkedTable) =>
  name.length === 0
    ? sql<string | null>`null::text`
    : sql<string | null>`nullif(concat_ws(' ', ${sql.join(
        name.map((part) => sql`nullif(trim(${part}::text), '')`),
        sql`, `,
      )}), '')`;

/** The rows of a table of the project, by the names the extension gave its columns. */
export function rowsOf<N extends Needs, Own>(source: Source): Rows<N, Own>;
export function rowsOf({ label, find, needs, keyOf, named }: Source): Rows<Needs, unknown> {
  const linked = () => {
    const found = find();
    if (!found) throw new NotLinked(`No table of the project has the type ${label}`);
    return found;
  };
  const columnOf = (need: string) => linked().columns[keyOf(need)]?.[need];
  const neededColumn = (need: string) => {
    const asked = needs[need];
    if (!asked) throw new TypeError(`The extension did not ask for a column ${need}`);
    const found = columnOf(need);
    if (found) return { asked, column: found };
    throw new NotLinked(`${asked.label} is linked to no column of ${getTableName(linked().table)}`);
  };

  /** A column to read: the project may leave out only those that are optional. */
  const readColumn = (need: string) =>
    needs[need]?.options.optional ? columnOf(need) : neededColumn(need).column;

  const selected = () => {
    const fields: Record<string, AnyPgColumn | SQL> = { id: sql`${linked().id}::text` };
    if (named) fields.name = nameOf(linked());
    for (const [need, { builder }] of Object.entries(needs)) {
      const found = readColumn(need);
      if (found) fields[need] = isPointer(builder) ? sql`${found}::text` : found;
    }
    return fields;
  };
  const hasId = (id: string) => sql`${linked().id} = ${id}`;
  const pointsAt = (column: AnyPgColumn, id: unknown) =>
    typeof id === "string" && identifierKind(column).accepts(id);
  const holds = (need: string, value: unknown) => {
    // Left out of the query, it would be « any value »: the whole table for a mistake.
    if (value === undefined) throw new TypeError(`${need} is undefined`);
    const { asked, column } = neededColumn(need);
    if (value === null) return sql`${column} is null`;
    if (isPointer(asked.builder)) {
      // One of the wrong form is that of no row: PostgreSQL would fail the query, and its transaction.
      return pointsAt(column, value) ? sql`${column} = ${value}` : sql`false`;
    }
    return asked.options.ignoreCase ? sql`lower(${column}) = lower(${value})` : eq(column, value);
  };
  // The types of `Rows` say what each query gives: Drizzle does not know the table before it runs.
  const given = (rows: unknown) => rows as Row<Needs, unknown>[];

  return {
    async find(db, by) {
      const [first, ...others] = Object.entries<unknown>(by);
      if (!first || others.length > 0) {
        throw new TypeError("A row is found by its id or by one unique column");
      }
      const [need, value] = first;
      if (value === undefined || value === null) throw new TypeError(`${need} has no value`);
      if (need !== "id" && !needs[need]?.options.unique) {
        throw new TypeError(`${need} is not asked to be unique: use list`);
      }
      let where: SQL;
      if (need === "id") {
        if (typeof value !== "string" || !identifierKind(linked().id).accepts(value)) return;
        where = hasId(value);
      } else {
        where = holds(need, value);
      }
      const rows = given(await db.select(selected()).from(linked().table).where(where).limit(2));
      if (rows.length > 1) {
        throw new AmbiguousRow(`Two rows of ${getTableName(linked().table)} have the same ${need}`);
      }
      return rows[0];
    },
    async list(db, { where = {}, limit }) {
      const conditions = Object.entries(where).map(([need, value]) => holds(need, value));
      const { table, id } = linked();
      return given(
        await db
          .select(selected())
          .from(table)
          .where(and(...conditions))
          .orderBy(id)
          .limit(limit),
      );
    },
    async update(db, id, values) {
      const { table, id: key } = linked();
      const written = Object.entries(values).map(([need, value]) => {
        if (value === undefined) throw new TypeError(`${need} is undefined`);
        const { asked, column } = neededColumn(need);
        if (value !== null && isPointer(asked.builder) && !pointsAt(column, value)) {
          throw new RangeError(`${need} is not an identifier`);
        }
        // Drizzle writes a column by its name in the code of the table, not in the database.
        return [Object.entries(table).find(([, each]) => each === column)![0], value] as const;
      });
      if (written.length === 0) throw new TypeError("An update needs a value to write");
      if (!identifierKind(key).accepts(id)) return undefined;
      const rows = await db
        .update(table)
        .set(Object.fromEntries(written))
        .where(hasId(id))
        .returning(selected());
      return given(rows)[0];
    },
    has: (need) => columnOf(String(need)) !== undefined,
    get columns() {
      const found = Object.fromEntries(Object.keys(needs).map((need) => [need, readColumn(need)]));
      return { ...found, id: linked().id, ...(named ? { name: nameOf(linked()) } : {}) } as never;
    },
    get table() {
      return linked().table;
    },
    link: ({ onDelete = "cascade" } = {}) => linkTo(find, onDelete),
  };
}
