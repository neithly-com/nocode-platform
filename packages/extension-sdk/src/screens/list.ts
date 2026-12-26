import type { KeyOf } from "./fields";
import { made, type Part } from "./json";
import { DOCUMENT, dotted, type ListRef, type Ref, rowOf } from "./refs";

/** Written in the default of a new row: the tool makes an id there, with the prefix if any. */
export type Generated = { readonly $generate: "id"; readonly prefix?: string };
export const generated = (prefix?: string): Generated =>
  prefix === undefined ? { $generate: "id" } : { $generate: "id", prefix };

/** What a new row starts with; a field may hold the id the tool makes. */
export type NewRow<I> = { readonly [K in keyof I]?: I[K] | Generated };

/** Rows of an array of a document: each row shows its fields, and may be added or removed. */
export function rowList<I>(
  source: ListRef<I>,
  options: {
    /** The fields of one row, written as paths inside it: `row.name`. */
    item: (row: Ref<I>) => readonly Part[];
    add?: { label: string; default: NewRow<I>; position?: "top" | "bottom" };
    removable?: boolean;
    maxItems?: number;
    /** `table`: one header for each field instead of one label for each cell. */
    layout?: "stack" | "table";
  },
): Part {
  const fields = options.item(rowOf(source, []));
  return made(
    {
      type: "list",
      document: source[DOCUMENT].file,
      path: dotted(source),
      item: fields,
      ...(options.add === undefined ? {} : { add: options.add }),
      removable: options.removable ?? false,
      maxItems: options.maxItems ?? 50,
      layout: options.layout ?? "stack",
    },
    [source[DOCUMENT]],
    fields,
  );
}

export type { KeyOf };
