import type { DataDocument } from "./data";

/**
 * A reference to a place in a document of an extension, written as a path in the object that
 * `data()` gives back: `permissions.rules[row][column].read`. The path is only recorded, nothing
 * is read; the console reads the document, and `row` and `column` stand for the cell it draws.
 */
export const PATH = Symbol("path");
export const DOCUMENT = Symbol("document");
export const ITEM = Symbol("item");

/** What is put in a path for the row and the column of a cell, once the console knows which. */
export type Row = "{row}";
export type Column = "{column}";
export type Field = "{field}";
/** The card chosen in a tree: `{node}.name` is its name. `{id}` is its id, `*` any key at all. */
export type Node = "{node}";
export type Id = "{id}";
export type Every = "*";
export const byRow: Row = "{row}";
export const byColumn: Column = "{column}";
export const byField: Field = "{field}";
export const every: Every = "*";
export const byId: Id = "{id}";

export type Place = {
  readonly [PATH]: readonly string[];
  readonly [DOCUMENT]: DataDocument;
};

/** The rows of an array of a document; `I` is the shape of one row, for the names it may use. */
// `ITEM` only exists in the type, to tell a list from other places: nothing ever reads it.
export type ListRef<I> = Place & { readonly [ITEM]: I };

type Primitive = string | number | boolean;

/** What `data()` offers for a value: its own place, and what is inside it. */
export type Ref<V> = V extends readonly (infer I)[]
  ? ListRef<I>
  : V extends Primitive
    ? Place
    : Place & { readonly [K in keyof V]: Ref<V[K]> };

// Overloads, not a cast: the signature that callers see says what the proxy answers to.
export function refAt<V>(document: DataDocument, path: readonly string[]): Ref<V>;
export function refAt(document: DataDocument, path: readonly string[]): object {
  return new Proxy(Object.create(null), {
    get(_target, key) {
      if (key === PATH) return path;
      if (key === DOCUMENT) return document;
      if (typeof key === "symbol") return undefined;
      return refAt(document, [...path, key]);
    },
  });
}

/** One row of a list, for a field written inside a row (`{node}.name` of a tree, `name` of a list). */
export function rowOf<I>(list: ListRef<I>, at: readonly string[]): Ref<I>;
export function rowOf(list: Place, at: readonly string[]): object {
  return refAt(list[DOCUMENT], at);
}

export function dotted(place: Place): string {
  return place[PATH].join(".");
}

/** The rows of a grid that are the tables of the project, as the tool knows its code. */
export const project = {
  tables: { tool: "tables", extensionTables: false },
  /** Those an extension brings (auth, permissions…) too. */
  allTables: { tool: "tables", extensionTables: true },
} as const;
export type ProjectTables = typeof project.tables | typeof project.allTables;
