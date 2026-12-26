import { getTableName, type InferSelectModel } from "drizzle-orm";
import { customType, type PgColumnBuilder, type snakeCase } from "drizzle-orm/pg-core";

import { identifierKind } from "./identifier";
import type { LinkedTable } from "./table-types";

export type ColumnOptions = {
  /** The project may link it to nothing. */
  optional?: true;
  /** One value names one row: `find` takes it. */
  unique?: true;
  /** `Lea@x.fr` and `lea@x.fr` are the same: an address typed otherwise finds its row. */
  ignoreCase?: true;
};

/** A column an extension asks of a table of the project. */
export type Need<B extends PgColumnBuilder, O extends ColumnOptions> = {
  label: string;
  builder: B;
  options: O;
};

/**
 * What an extension asks of a table: `column("E-mail", text(), { unique: true })`. The label is what
 * the person who installs it reads, and the column of Drizzle says the kind of its values; which
 * column of the project it is, they choose.
 */
export function column<B extends PgColumnBuilder>(label: string, builder: B): Need<B, object>;
export function column<B extends PgColumnBuilder, const O extends ColumnOptions>(
  label: string,
  builder: B,
  options: O,
): Need<B, O>;
export function column(
  label: string,
  builder: PgColumnBuilder,
  options: ColumnOptions = {},
): Need<PgColumnBuilder, ColumnOptions> {
  return { label, builder, options };
}

/**
 * The value of such a column. Always `null` too: a table that had rows before the extension has
 * some with nothing in it.
 */
export type ValueOf<N> =
  N extends Need<infer B, ColumnOptions>
    ? InferSelectModel<ReturnType<typeof snakeCase.table<"any", { value: B }>>>["value"] | null
    : never;

/** The columns that hold the identifier of a row: read as text, whatever their type is. */
const POINTERS = new WeakSet<PgColumnBuilder>();
export const isPointer = (builder: PgColumnBuilder) => POINTERS.has(builder);

const pointer = <B extends PgColumnBuilder>(builder: B) => {
  POINTERS.add(builder);
  return builder;
};

/** A row of the same table, in what a type asks for: the parent of a group. */
export const self = () => pointer(customType<{ data: string }>({ dataType: () => "text" })());

/**
 * What becomes of the row that points when the other is deleted: it goes too, or it stays and points
 * at nothing. Any other action would let an extension stop the project from deleting its own rows.
 */
export type OnDelete = "cascade" | "set null";

/**
 * A column that points at a row of the table `find` gives, of the type of its identifier. The table
 * is asked for once the column is in a table: a need of a type linked to nothing breaks no import.
 */
export function linkTo(find: () => LinkedTable | undefined, onDelete: OnDelete) {
  const target = () => {
    const found = find();
    if (!found) throw new Error("No table of the project has the type this column points at");
    return found;
  };
  return pointer(
    customType<{ data: string; driverData: unknown }>({
      // Outside of a project no table has a type: an extension is still read and tested there.
      dataType: () => {
        const found = find();
        return found ? identifierKind(found.id).sqlType : "uuid";
      },
      fromDriver: String,
      toDriver: (id) => {
        const { id: column, table } = target();
        if (!identifierKind(column).accepts(id)) {
          throw new RangeError(`This is not an identifier of ${getTableName(table)}`);
        }
        return id;
      },
    })().references(() => target().id, { onDelete }),
  );
}
