import { type Db, isPrivateColumn } from "@repo/db";
import { is, type SQL, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

// The data of the project (revision 6 of the admin API): its tables, as its code declares them in
// `@repo/db`, described, read a page at a time, and written, for the page « Base de données » of
// Neithly Studio or any client of the project's own. The tables of the schema `public` only:
// those of the engine (`wf`) are read through the runs, never as rows.
//
// The statements are written here, with the names of the code quoted as identifiers and every
// value a parameter cast to the type of its column: Postgres reads a value as it would in a
// statement of its own (a date, a uuid, a number given as text), and refuses one that is wrong
// with its own words, which the client shows.

/** At most this many rows in a page, and the page when none is asked for. */
export const MAX_ROWS = 100;
export const DEFAULT_ROWS = 50;

/** At most this many rows deleted at once: a page. */
export const MAX_DELETED = MAX_ROWS;

/** Revision 15: at most this many rows added at once, and values in a filter `in`: a page. */
export const MAX_INSERTED = MAX_ROWS;
export const MAX_IN_VALUES = MAX_ROWS;

/** How a filter compares a column with its value. */
export const FILTER_OPS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "contains",
  "null",
  "notNull",
  // Revision 15: one of a list of values, the rows a page of another table points at.
  "in",
  // Revision 29: the rows whose value, or values over several columns, another row holds too.
  "duplicate",
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export interface Filter {
  column: string;
  op: FilterOp;
  /**
   * None for `null` and `notNull`; a list of values for `in`. For `duplicate`, nothing, or
   * `{ with: [other columns of the same uniqueness], ignoreCase: true }`.
   */
  value?: unknown;
}

/**
 * Revision 24: filters grouped. A group keeps the rows that meet all (`all`) or any (`any`) of its
 * items, which are filters or groups in their turn, as the condition of an If is built. The list
 * of a request is an `all`.
 */
export type FilterNode = Filter | { all: readonly FilterNode[] } | { any: readonly FilterNode[] };

/**
 * At most this many levels of groups in a request: the 4 of the conditions of an If, and one more
 * for the group that holds a list the console joins by "or" (`[{ any: [...] }]`).
 */
export const MAX_FILTER_DEPTH = 5;

/** What Postgres does to the rows that point at a row deleted: the `ON DELETE` of their key. */
export const DELETE_ACTIONS = [
  "no action",
  "restrict",
  "cascade",
  "set null",
  "set default",
] as const;
export type DeleteAction = (typeof DELETE_ACTIONS)[number];

export interface RowsQuery {
  limit?: number | undefined;
  offset?: number | undefined;
  /** The column the rows are sorted by; then by their primary key, so that pages hold. */
  sort?: string | undefined;
  order?: "asc" | "desc" | undefined;
  filters?: readonly FilterNode[] | undefined;
}

export interface TableColumn {
  name: string;
  /** Its type in Postgres: `uuid`, `integer`, `timestamp with time zone`… */
  type: string;
  notNull: boolean;
  hasDefault: boolean;
  primaryKey: boolean;
  /**
   * Revision 7: the values it takes, where its code lists them: a `pgEnum`, or a `text` given
   * `{ enum }`, as the generator writes an enum of a definition. Postgres keeps the list only
   * for the first: for the second, the code alone knows it, and does not check it on a write.
   */
  values?: string[];
  /** Revision 23: marked `privateColumn(…)` in its table. */
  private?: true;
}

export interface TableDescription {
  name: string;
  columns: TableColumn[];
  /** The columns of its primary key, in order: none, and its rows are read only. */
  primaryKey: string[];
  /**
   * Each key of its own that points at another table, and (revision 15) what deleting the row it
   * points at does to its rows, as its code declares it: `no action` when the code says nothing.
   */
  foreignKeys: {
    columns: string[];
    table: string;
    foreignColumns: string[];
    onDelete: DeleteAction;
  }[];
}

/** A refusal about the data: its HTTP status, and why, in the words of the API or of Postgres. */
export class DataRefusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404,
    message: string,
  ) {
    super(message);
    this.name = "DataRefusal";
  }
}

/** The tables of `public` among the exports of a module: `import * as schema from "@repo/db"`. */
export function tablesOf(schema: Record<string, unknown>): PgTable[] {
  return Object.values(schema)
    .filter((value): value is PgTable => is(value, PgTable))
    .filter((table) => getTableConfig(table).schema === undefined);
}

/** A table as the code declares it: its columns, its primary key, its foreign keys. */
export function describeTable(table: PgTable): TableDescription {
  const config = getTableConfig(table);
  // A key of several columns is declared beside them; a key of one, on its column.
  const declared = config.primaryKeys[0]?.columns.map((column) => column.name);
  const primaryKey =
    declared ?? config.columns.filter((column) => column.primary).map((column) => column.name);
  return {
    name: config.name,
    columns: config.columns.map((column) => ({
      name: column.name,
      type: column.getSQLType(),
      notNull: column.notNull,
      hasDefault: column.hasDefault,
      primaryKey: primaryKey.includes(column.name),
      ...(column.enumValues !== undefined &&
        column.enumValues.length > 0 && { values: [...column.enumValues] }),
      // Revision 23: `privateColumn(…)` marks the builder, and its column keeps the mark.
      ...(isPrivateColumn(column) && { private: true }),
    })),
    primaryKey,
    foreignKeys: config.foreignKeys.map((key) => {
      const reference = key.reference();
      return {
        columns: reference.columns.map((column) => column.name),
        table: getTableConfig(reference.foreignTable).name,
        foreignColumns: reference.foreignColumns.map((column) => column.name),
        onDelete: key.onDelete ?? "no action",
      };
    }),
  };
}

/** A value of a row as plain JSON: a date as its ISO string, a bigint as its digits, bytes in hex. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (Buffer.isBuffer(value)) return `\\x${value.toString("hex")}`;
  return value;
}

function plainRow(row: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, plain(value)]));
}

/** `%`, `_` and `\` as themselves in a LIKE pattern. */
function escapeLike(text: string) {
  return text.replaceAll(/[\\%_]/g, (match) => `\\${match}`);
}

/** The code Postgres gave an error, which Drizzle wraps. */
function codeOf(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

/** What Postgres said, under what Drizzle wraps it in (the statement and its parameters). */
function reasonOf(error: unknown): string {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (typeof (current as { code?: unknown }).code === "string") return current.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs `statement`, a refusal when Postgres refuses a value (class 22: a uuid that is not one) or
 * a constraint (class 23: a foreign key, a NOT NULL, a unique key): the client's to fix.
 */
async function guarded<T>(statement: () => Promise<T>): Promise<T> {
  try {
    return await statement();
  } catch (error) {
    const code = codeOf(error);
    if (code?.startsWith("22") || code?.startsWith("23")) {
      throw new DataRefusal(400, reasonOf(error));
    }
    throw error;
  }
}

/** A scalar of the client as Postgres reads it written; anything else as its JSON. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return JSON.stringify(value);
}

/** The types Postgres reads from JSON text: a value of the client goes in as it is. */
const JSON_TYPES = new Set(["json", "jsonb"]);

/**
 * A value of the client as a parameter in the type of its column (the type is the code's, never
 * the client's): Postgres reads it as it would read it written in a statement. An object or an
 * array goes to a JSON column as JSON; an array to an array column as one.
 */
function param(column: TableColumn, value: unknown): SQL {
  if (value === null) {
    return sql`null`;
  }
  const given =
    JSON_TYPES.has(column.type) || (typeof value === "object" && !Array.isArray(value))
      ? JSON.stringify(value)
      : Array.isArray(value)
        ? value
        : textOf(value);
  return sql`${given}::${sql.raw(column.type)}`;
}

/** The condition of a filter on its column. */
function condition(column: TableColumn, { op, value }: Filter): SQL {
  const name = sql.identifier(column.name);
  // Read by `conditionOf`, which knows the table: never reaches a single column.
  if (op === "duplicate")
    throw new DataRefusal(400, `The filter duplicate on ${column.name} needs its table`);
  if (op === "null") return sql`${name} is null`;
  if (op === "notNull") return sql`${name} is not null`;
  if (value === undefined || value === null) {
    throw new DataRefusal(400, `The filter ${op} on ${column.name} needs a value`);
  }
  if (op === "contains") {
    // On the text of any column: a part of a uuid, of a date, of a JSON value.
    return sql`${name}::text ilike ${`%${escapeLike(textOf(value))}%`}`;
  }
  if (op === "in") {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_IN_VALUES) {
      throw new DataRefusal(
        400,
        `The filter in on ${column.name} needs a list of 1 to ${MAX_IN_VALUES} values`,
      );
    }
    return sql`${name} in (${sql.join(
      value.map((item) => param(column, item)),
      sql`, `,
    )})`;
  }
  const operator = { eq: "=", ne: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" }[op];
  return sql`${name} ${sql.raw(operator)} ${param(column, value)}`;
}

/** Whether `lower()` applies to a column of this Postgres type. */
const isText = (type: string) => /^(text|character varying|varchar|character|char)\b/i.test(type);

/**
 * Revision 29: the rows that share their value with another row, as a unique index compares: a
 * row with an empty value is shared with none, and `ignoreCase` takes `Ann` and `ann` for one. No
 * value of a row leaves the database: the answer is the rows, never the values.
 */
function duplicateCondition(
  table: TableDescription,
  filter: Filter,
  columnOf: (table: TableDescription, name: string) => TableColumn,
): SQL {
  const given = filter.value;
  if (
    given !== undefined &&
    given !== null &&
    (typeof given !== "object" || Array.isArray(given))
  ) {
    throw new DataRefusal(400, `The filter duplicate on ${filter.column} takes no such value`);
  }
  const { with: others = [], ignoreCase = false } = (given ?? {}) as {
    with?: unknown;
    ignoreCase?: unknown;
  };
  if (
    !Array.isArray(others) ||
    others.length > 15 ||
    others.some((name) => typeof name !== "string") ||
    typeof ignoreCase !== "boolean"
  ) {
    throw new DataRefusal(400, `The filter duplicate on ${filter.column} takes no such value`);
  }
  const columns = [filter.column, ...(others as string[])].map((name) => columnOf(table, name));
  const keys = columns.map((column) => {
    const name = sql.identifier(column.name);
    return ignoreCase && isText(column.type) ? sql`lower(${name})` : name;
  });
  const names = columns.map((column) => sql.identifier(column.name));
  const from = sql.identifier(table.name);
  return sql`(${sql.join(keys, sql`, `)}) in (select ${sql.join(keys, sql`, `)} from ${from} where ${sql.join(
    names.map((name) => sql`${name} is not null`),
    sql` and `,
  )} group by ${sql.join(keys, sql`, `)} having count(*) > 1)`;
}

/** The condition of a filter or of a group, on the columns of `table`. */
function conditionOf(
  table: TableDescription,
  node: FilterNode,
  columnOf: (table: TableDescription, name: string) => TableColumn,
  depth = 1,
): SQL {
  if (!("all" in node) && !("any" in node)) {
    if (node.op === "duplicate") return duplicateCondition(table, node, columnOf);
    return condition(columnOf(table, node.column), node);
  }
  if (depth > MAX_FILTER_DEPTH) {
    throw new DataRefusal(400, `Filters grouped over ${MAX_FILTER_DEPTH} levels deep`);
  }
  const all = "all" in node;
  const items = all ? node.all : node.any;
  if (items.length === 0) throw new DataRefusal(400, "A group of filters needs a filter");
  const parts = items.map((item) => conditionOf(table, item, columnOf, depth + 1));
  return sql`(${sql.join(parts, all ? sql` and ` : sql` or `)})`;
}

/**
 * The data of the project as the admin API serves it: `read` is its pool in read only, `write` a
 * pool that may write, or none where writing is closed (in production, unless opened).
 */
export function createData(tables: PgTable[], { read, write }: { read: Db; write: Db | null }) {
  const described = new Map(
    tables
      .map((table) => describeTable(table))
      .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((table) => [table.name, table]),
  );

  const tableOf = (name: string) => {
    const table = described.get(name);
    if (!table) {
      throw new DataRefusal(404, `No table ${name} in the code of the project`);
    }
    return table;
  };
  const columnOf = (table: TableDescription, name: string) => {
    const column = table.columns.find((item) => item.name === name);
    if (!column) {
      throw new DataRefusal(400, `No column ${name} in the table ${table.name}`);
    }
    return column;
  };
  const writer = () => {
    if (!write) {
      throw new DataRefusal(403, "Writing the data is closed here: ADMIN_DATA_WRITES=on opens it");
    }
    return write;
  };
  /** The columns of the primary key: a table without one is read only. */
  const keyOf = (table: TableDescription) => {
    if (table.primaryKey.length === 0) {
      throw new DataRefusal(400, `The table ${table.name} has no primary key: it is read only`);
    }
    return table.primaryKey.map((name) => columnOf(table, name));
  };
  const listed = (table: TableDescription) =>
    sql.join(
      table.columns.map((column) => sql.identifier(column.name)),
      sql`, `,
    );
  /** The row a key names: every column of the primary key, equal. */
  const named = (table: TableDescription, key: Record<string, unknown>) =>
    sql.join(
      keyOf(table).map((column) => {
        const value = key[column.name];
        if (value === undefined || value === null) {
          throw new DataRefusal(400, `The key gives no ${column.name}`);
        }
        return sql`${sql.identifier(column.name)} = ${param(column, value)}`;
      }),
      sql` and `,
    );
  const valuesOf = (table: TableDescription, values: Record<string, unknown>) =>
    Object.entries(values).map(([name, value]) => ({ column: columnOf(table, name), value }));
  /** The statement that adds a row: the columns not given take their default. */
  const insertion = (table: TableDescription, values: Record<string, unknown>) => {
    const given = valuesOf(table, values);
    const into = sql.identifier(table.name);
    return given.length === 0
      ? sql`insert into ${into} default values returning ${listed(table)}`
      : sql`insert into ${into} (${sql.join(
          given.map(({ column }) => sql.identifier(column.name)),
          sql`, `,
        )}) values (${sql.join(
          given.map(({ column, value }) => param(column, value)),
          sql`, `,
        )}) returning ${listed(table)}`;
  };

  return {
    /** Whether the data may be written here. */
    writes: write !== null,

    /** The tables, by name. */
    tables: () => [...described.values()],

    /** A page of the rows of a table, those the filters keep, and how many they keep in all. */
    async rows(
      name: string,
      { limit = DEFAULT_ROWS, offset = 0, sort, order = "asc", filters = [] }: RowsQuery = {},
    ) {
      const table = tableOf(name);
      const conditions = filters.map((filter) => conditionOf(table, filter, columnOf));
      const where =
        conditions.length === 0 ? sql`` : sql` where ${sql.join(conditions, sql` and `)}`;
      const sorted = sort === undefined ? undefined : columnOf(table, sort).name;
      const by = [
        ...(sorted === undefined
          ? []
          : [sql`${sql.identifier(sorted)} ${sql.raw(order === "desc" ? "desc" : "asc")}`]),
        ...table.primaryKey
          .filter((column) => column !== sorted)
          .map((column) => sql`${sql.identifier(column)}`),
      ];
      const orderBy = by.length === 0 ? sql`` : sql` order by ${sql.join(by, sql`, `)}`;
      const from = sql.identifier(table.name);
      const [page, counted] = await guarded(() =>
        Promise.all([
          read.execute<Record<string, unknown>>(
            sql`select ${listed(table)} from ${from}${where}${orderBy} limit ${limit} offset ${offset}`,
          ),
          read.execute<{ total: number }>(sql`select count(*)::int as total from ${from}${where}`),
        ]),
      );
      return { rows: page.rows.map(plainRow), total: counted.rows[0]?.total ?? 0 };
    },

    /** Adds a row: the columns not given take their default. */
    async insert(name: string, values: Record<string, unknown>) {
      const table = tableOf(name);
      const db = writer();
      const statement = insertion(table, values);
      const { rows } = await guarded(() => db.execute<Record<string, unknown>>(statement));
      return plainRow(rows[0]!);
    },

    /**
     * Revision 15: adds rows, all or none, in one transaction, one statement each, so that a
     * refusal says which row: « Row 3: null value in column … », numbered from 1.
     */
    async insertMany(name: string, rows: readonly Record<string, unknown>[]) {
      const table = tableOf(name);
      const db = writer();
      if (rows.length === 0 || rows.length > MAX_INSERTED) {
        throw new DataRefusal(400, `Give 1 to ${MAX_INSERTED} rows`);
      }
      /** A refusal about a row, said with its number. */
      const ofRow = (error: unknown, index: number) =>
        error instanceof DataRefusal
          ? new DataRefusal(error.status, `Row ${index + 1}: ${error.message}`)
          : error;
      // Every column checked before Postgres is asked anything.
      const statements = rows.map((values, index) => {
        try {
          return insertion(table, values);
        } catch (error) {
          throw ofRow(error, index);
        }
      });
      return db.transaction(async (tx) => {
        const written: Record<string, unknown>[] = [];
        for (const [index, statement] of statements.entries()) {
          try {
            const { rows: added } = await guarded(() =>
              tx.execute<Record<string, unknown>>(statement),
            );
            written.push(plainRow(added[0]!));
          } catch (error) {
            throw ofRow(error, index);
          }
        }
        return written;
      });
    },

    /** Changes the columns given of the row `key` names: none when there is no such row. */
    async update(name: string, key: Record<string, unknown>, values: Record<string, unknown>) {
      const table = tableOf(name);
      const db = writer();
      const where = named(table, key);
      const given = valuesOf(table, values);
      if (given.length === 0) {
        throw new DataRefusal(400, "Nothing to change: give the values of some columns");
      }
      const { rows } = await guarded(() =>
        db.execute<Record<string, unknown>>(
          sql`update ${sql.identifier(table.name)} set ${sql.join(
            given.map(
              ({ column, value }) => sql`${sql.identifier(column.name)} = ${param(column, value)}`,
            ),
            sql`, `,
          )} where ${where} returning ${listed(table)}`,
        ),
      );
      return rows[0] === undefined ? undefined : plainRow(rows[0]);
    },

    /** Deletes the rows the keys name, in one statement: how many there were. */
    async remove(name: string, keys: readonly Record<string, unknown>[]) {
      const table = tableOf(name);
      const db = writer();
      const where = sql.join(
        keys.map((key) => sql`(${named(table, key)})`),
        sql` or `,
      );
      const { rowCount } = await guarded(() =>
        db.execute<Record<string, unknown>>(
          sql`delete from ${sql.identifier(table.name)} where ${where}`,
        ),
      );
      return rowCount ?? 0;
    },
  };
}

export type Data = ReturnType<typeof createData>;
