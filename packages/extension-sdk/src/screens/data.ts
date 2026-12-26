import { type Column, type Every, type Field, type Id, type Ref, refAt, type Row } from "./refs";

/**
 * The file of data an extension owns (`packages/<key>/data/`), edited by its screens. The shape is
 * written once here, and gives both the first content of the file and the names a screen may use.
 */
// `type` only exists in the type, for the names a screen may use; the file starts with `initial`.
export type Shape<V> = { readonly initial: unknown; readonly type?: V };

export const string = (): Shape<string> => ({ initial: "" });
export const boolean = (): Shape<boolean> => ({ initial: false });
export const integer = (): Shape<number> => ({ initial: 0 });
/** One row of a list, or a group of values: its names are those of the object. */
export function shape<V extends object>(parts: {
  [K in keyof V]: Shape<V[K]>;
}): Shape<V>;
// An overload, not a cast: the entries are only known as `unknown` here, the callers see `V`.
export function shape(parts: Record<string, Shape<unknown>>): Shape<object> {
  return {
    initial: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v.initial])),
  };
}
/** A value with named fields and, besides, values by row, column or field: both at once. */
export const both = <A, B>(first: Shape<A>, second: Shape<B>): Shape<A & B> => ({
  initial: Object.assign({}, first.initial, second.initial),
});
/** An array of rows. */
export const list = <I>(_item: Shape<I>): Shape<I[]> => ({ initial: [] });
/**
 * Values by row, column or field of a grid: the rights by table and then by role, say. The key
 * says which (`byRow`, `byColumn`, `byField`), so that a path can name nothing else; `{id}` and
 * `*` are always allowed, for the paths removed with a card (`rules.*.{id}`).
 */
export const record = <K extends Row | Column | Field, V>(
  _key: K,
  _value: Shape<V>,
): Shape<{ readonly [key in K | Id | Every]: V }> => ({ initial: {} });

export type DataDocument = {
  readonly id: string;
  readonly file: string;
  readonly initial: unknown;
  readonly shared: boolean;
  readonly maxBytes?: number;
};

/** `data("permissions", { roles: list(...) })`: the document, and its places to point at. */
export function data<V extends object>(
  id: string,
  parts: { [K in keyof V]: Shape<V[K]> },
  options: {
    shared?: boolean;
    /** The refusal size of the file, in bytes; the tool's own default when left out. */
    maxBytes?: number;
    /** The first content of the file, when it is more than what the shapes give (a default role). */
    initial?: object;
  } = {},
): Ref<V> {
  const document: DataDocument = {
    id,
    file: `${id}.json`,
    initial: Object.assign({}, shape<V>(parts).initial, options.initial),
    shared: options.shared ?? false,
    ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
  };
  return refAt<V>(document, []);
}

/** The `*.document.json` the tool reads for a document. */
export function declarationOf(document: DataDocument) {
  return {
    id: document.id,
    file: document.file,
    default: document.initial,
    shared: document.shared,
    ...(document.maxBytes === undefined ? {} : { maxBytes: document.maxBytes }),
  };
}
