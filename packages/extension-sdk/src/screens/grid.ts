import type { SlotId, Tone, Icon } from "./fields";
import { made, type Part } from "./json";
import { DOCUMENT, dotted, type ListRef, type Place, type ProjectTables } from "./refs";

/** The names of a row that hold text, or a yes or no: the only ones a title or a badge may read. */
type KeysHolding<I, T> = {
  [K in keyof I]: I[K] extends T ? K : never;
}[keyof I] &
  string;

export type ColumnOptions<I> = {
  /** Another extension's folder, when the roles are its document: read only, to name columns. */
  from?: string;
  /** A badge beside the title of the column, for the rows whose yes-or-no field is true. */
  badges?: { [K in KeysHolding<I, boolean>]?: string };
  /** A badge for the row that a place of the document names (the default role). */
  badgesAt?: readonly { at: Place; text: string }[];
  /** A badge beside the title of every column made by this list (profiles, say). */
  badge?: string;
  /**
   * The cells give way to a sentence for the rows whose yes-or-no field is true, and, with `with`,
   * only while that yes-or-no field of the document (not of the row) is true too.
   */
  bypass?: { when: KeysHolding<I, boolean>; text: string; with?: Place };
  /** A line between this column and the one before it. */
  startsGroup?: boolean;
  /** A slot opened once per cell, before its fields, for other extensions to add a choice to. */
  extend?: SlotId;
};

type Named = { readonly id: string; readonly name: string };
type Columns<I> = ColumnOptions<I> & {
  key: KeysHolding<I, string>;
  title: KeysHolding<I, string>;
};

/**
 * One column for each row of a list of a document (a role, say), each cell made of the given
 * fields. Their paths hold `row` and `column`, which the console fills for each cell.
 */
export function column<I extends Named>(
  source: ListRef<I>,
  options: ColumnOptions<I>,
  cells: readonly Part[],
): Part;
export function column<I>(source: ListRef<I>, options: Columns<I>, cells: readonly Part[]): Part;
export function column(
  source: ListRef<unknown>,
  options: {
    from?: string;
    badges?: Record<string, string | undefined>;
    badge?: string;
    badgesAt?: readonly { at: Place; text: string }[];
    bypass?: { when: string; text: string; with?: Place };
    startsGroup?: boolean;
    extend?: SlotId;
    key?: string;
    title?: string;
  },
  cells: readonly Part[],
): Part {
  const badges = [
    ...Object.entries(options.badges ?? {}).flatMap(([when, text]) =>
      text === undefined ? [] : [{ when, text }],
    ),
    ...(options.badgesAt ?? []).map((one) => ({ keyAt: dotted(one.at), text: one.text })),
  ];
  return made(
    {
      type: "column",
      each: {
        ...(options.from === undefined ? {} : { extension: options.from }),
        document: source[DOCUMENT].file,
        path: dotted(source),
        key: options.key ?? "id",
        title: options.title ?? "name",
        ...(badges.length === 0 ? {} : { badges }),
        ...(options.bypass === undefined
          ? {}
          : {
              bypass: {
                when: options.bypass.when,
                text: options.bypass.text,
                ...(options.bypass.with === undefined ? {} : { with: dotted(options.bypass.with) }),
              },
            }),
      },
      ...(options.badge === undefined ? {} : { badge: options.badge }),
      startsGroup: options.startsGroup ?? false,
      cells,
      ...(options.extend === undefined ? {} : { extend: { at: options.extend } }),
    },
    [source[DOCUMENT]],
    cells,
  );
}

/** The rows of a grid: the tables of the project, or the rows of a list with an `id` and a `name`. */
export type GridRows = ProjectTables | ListRef<Named>;

function rowsOf(rows: GridRows) {
  if ("tool" in rows) return { tool: rows.tool, extensionTables: rows.extensionTables };
  return {
    document: rows[DOCUMENT].file,
    path: dotted(rows),
    key: "id",
    title: "name",
  };
}

function table(rows: GridRows, columns: readonly Part[], more: object): Part {
  const documents = "tool" in rows ? [] : [rows[DOCUMENT]];
  return made(
    { type: "table", rows: rowsOf(rows), search: false, columns, ...more },
    documents,
    columns,
  );
}

export type GridOptions = {
  /** What the first column is called. */
  rowTitle?: string;
  search?: boolean;
  legend?: readonly { text: string; tone?: Tone }[];
  /** Under a row, where the code of the app checks it. Waits for the format to know it (#1878). */
  usedBy?: { title: string; tool: "permissions" };
};

/** A grid of fields: a row for each table (or each row of a list), the given columns across. */
export function grid(rows: GridRows, options: GridOptions, columns: readonly Part[]): Part {
  return table(rows, columns, {
    search: options.search ?? false,
    ...(options.rowTitle === undefined ? {} : { rowTitle: options.rowTitle }),
    ...(options.legend === undefined ? {} : { legend: options.legend }),
    ...(options.usedBy === undefined ? {} : { usedBy: options.usedBy }),
  });
}

export type HeatStep = { max: number; tone: Tone; label: string; icon?: Icon };

/**
 * The same grid as a heat map: each cell is one tinted block, by the strongest `weight` of the
 * options its fields have chosen. The first step whose `max` is not below it gives the tone.
 */
export function heatmap(
  rows: GridRows,
  columns: readonly Part[],
  options: GridOptions & { scale: readonly HeatStep[] },
): Part {
  return table(rows, columns, {
    search: options.search ?? false,
    heat: { scale: options.scale },
    ...(options.rowTitle === undefined ? {} : { rowTitle: options.rowTitle }),
    ...(options.legend === undefined ? {} : { legend: options.legend }),
  });
}
