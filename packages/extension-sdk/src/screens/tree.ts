import type { Icon } from "./fields";
import { made, type Part } from "./json";
import type { Generated, NewRow } from "./list";
import { type MenuItem, menuItems } from "./overlay";
import { DOCUMENT, dotted, type ListRef, type Place, type Ref, rowOf } from "./refs";

type StringKey<I> = { [K in keyof I]: I[K] extends string ? K : never }[keyof I] & string;
type BooleanKey<I> = { [K in keyof I]: I[K] extends boolean ? K : never }[keyof I] & string;

export type TreeOptions<I> = {
  /** The fields of a row that name it, and its parent (empty: the card is at the top). */
  id?: StringKey<I>;
  parent?: StringKey<I>;
  title: StringKey<I>;
  subtitle?: StringKey<I>;
  /** A badge on the cards whose yes-or-no field is true. */
  badges?: readonly { when: BooleanKey<I>; text: string }[];
  /** "3 people": the rows of a table of the code that hold the id of the card in `column`. */
  count?: { table: string; column: string };
  /** The card named by a place of the document (the default role), or the rows flagged by `when`. */
  apart?: { label: string; badge?: string } & ({ when: BooleanKey<I> } | { id: Place });
  /** Rows whose yes-or-no field is true are neither removed nor moved. */
  lock?: BooleanKey<I>;
  /** Places removed with a card, in the same document: `every` stands for any key, `{id}` the card. */
  removeAlso?: readonly Place[];
  actions?: readonly ("rename" | "add" | "remove")[];
  add?: { label: string; default: NewRow<I>; position?: "top" | "bottom" };
  menu?: readonly MenuItem[];
  movable?: boolean;
  views?: boolean;
  maxItems?: number;
  /** The fields of the card chosen, written as paths inside it: `node.name`. */
  detail?: (node: Ref<I>) => readonly Part[];
};

export type { Generated, Icon };

/** Cards nested by a `parent` field of the rows of a list (roles, profiles…). */
export function tree<I>(source: ListRef<I>, options: TreeOptions<I>): Part {
  const fields = options.detail?.(rowOf(source, ["{node}"])) ?? [];
  const { apart } = options;
  return made(
    {
      type: "tree",
      document: source[DOCUMENT].file,
      path: dotted(source),
      id: options.id ?? "id",
      parent: options.parent ?? "parent",
      card: {
        title: options.title,
        ...(options.subtitle === undefined ? {} : { subtitle: options.subtitle }),
        ...(options.badges === undefined ? {} : { badges: options.badges }),
        ...(options.count === undefined ? {} : { count: options.count }),
      },
      ...(apart === undefined
        ? {}
        : {
            apart: {
              ...("when" in apart ? { when: apart.when } : { id: dotted(apart.id) }),
              label: apart.label,
              ...(apart.badge === undefined ? {} : { badge: apart.badge }),
            },
          }),
      ...(options.lock === undefined ? {} : { lock: options.lock }),
      ...(options.removeAlso === undefined ? {} : { removeAlso: options.removeAlso.map(dotted) }),
      actions: options.actions ?? [],
      ...(options.add === undefined ? {} : { add: options.add }),
      ...(options.menu === undefined ? {} : { menu: menuItems(options.menu) }),
      movable: options.movable ?? false,
      views: options.views ?? false,
      ...(fields.length === 0 ? {} : { detail: fields }),
      maxItems: options.maxItems ?? 100,
    },
    [source[DOCUMENT]],
    fields,
  );
}
