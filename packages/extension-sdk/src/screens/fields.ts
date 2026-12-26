import { made, type Part } from "./json";
import {
  type Column,
  DOCUMENT,
  dotted,
  type Field,
  type ListRef,
  type Place,
  type Row,
} from "./refs";

/** The slot of another extension's screen, like `permissions#matrix.column@1`. */
export type SlotId = `${string}.${string}@${number}`;

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Icon = "eye" | "plus" | "pencil" | "trash" | "check" | "circle" | "minus";

/** The cell a field is drawn in: what `{row}`, `{column}` and `{field}` stand for in its paths. */
export type Cell = { readonly row: Row; readonly column: Column; readonly field: Field };
export const CELL: Cell = { row: "{row}", column: "{column}", field: "{field}" };

export type ChoiceOption = {
  /** What is said of the option; the key of the object that holds it is what is written down. */
  name: string;
  tone?: Tone;
  /** Strength in a heat map: the strongest option of a cell tints it. */
  weight?: number;
  hint?: string;
  state?: "none" | "denied";
  mark?: "dot" | "triangle" | "square";
  /** The folder of an extension that must be installed for the option to be offered. */
  when?: string;
};

function field(label: string, place: Place, control: string, more: object = {}): Part {
  return made(
    {
      type: "field",
      document: place[DOCUMENT].file,
      path: dotted(place),
      label,
      control,
      ...more,
    },
    [place[DOCUMENT]],
  );
}

function optionsOf(options: Readonly<Record<string, ChoiceOption>>) {
  return Object.entries(options).map(([value, one]) => ({
    value,
    label: one.name,
    ...(one.weight === undefined ? {} : { weight: one.weight }),
    ...(one.tone === undefined ? {} : { tone: one.tone }),
    ...(one.hint === undefined ? {} : { hint: one.hint }),
    ...(one.state === undefined ? {} : { state: one.state }),
    ...(one.mark === undefined ? {} : { mark: one.mark }),
    ...(one.when === undefined ? {} : { when: { extension: one.when } }),
  }));
}

/**
 * An icon that says one of a few states and opens a menu to change it, in a cell of a grid. The
 * options are the keys of the object: `{ granted: { name: "Allowed" } }` writes `"granted"`.
 */
export function choice(
  label: string,
  where: {
    icon?: Icon;
    value: (cell: Cell) => Place;
    /** Names the field for the `{field}` of the paths other extensions add to its menu. */
    key?: string;
    /** A slot where other extensions add a second choice to the menu of this icon. */
    extend?: SlotId;
  },
  options: Readonly<Record<string, ChoiceOption>>,
): Part {
  return field(label, where.value(CELL), "choice", {
    ...(where.icon === undefined ? {} : { icon: where.icon }),
    ...(where.key === undefined ? {} : { key: where.key }),
    ...(where.extend === undefined ? {} : { extend: { at: where.extend } }),
    options: optionsOf(options),
  });
}

/** A choice another extension adds to the menu of an icon, written in its own document. */
export function choiceGroup(
  label: string,
  value: (cell: Cell) => Place,
  options: Readonly<Record<string, ChoiceOption>>,
): Part {
  const place = value(CELL);
  return made(
    {
      type: "choice-group",
      document: place[DOCUMENT].file,
      path: dotted(place),
      label,
      options: optionsOf(options),
    },
    [place[DOCUMENT]],
  );
}

/** A switch, a number and a line of text, each written at a place of a document. */
export const toggle = (label: string, place: Place): Part => field(label, place, "toggle");
export const numberInput = (label: string, place: Place): Part => field(label, place, "number");
export const textInput = (label: string, place: Place): Part => field(label, place, "text");

/** A list of options, the keys of the object being what is written down. */
export function select(
  label: string,
  place: Place,
  options: Readonly<Record<string, string>>,
): Part {
  const listed = Object.entries(options).map(([value, name]) => ({ value, label: name }));
  return field(label, place, "select", { options: listed });
}

/** Options as cards to choose from, each with a line that says what it means. */
export function cards(
  label: string,
  place: Place,
  options: Readonly<Record<string, { name: string; hint?: string }>>,
): Part {
  const listed = Object.entries(options).map(([value, one]) => ({
    value,
    label: one.name,
    ...(one.hint === undefined ? {} : { hint: one.hint }),
  }));
  return field(label, place, "cards", { options: listed });
}

/** Where a list of choices is read: the rows of a list of a document, possibly another extension's. */
export type ChoicesFrom<I> = {
  list: ListRef<I>;
  /** The field of a row that is written down, and the one that names it. */
  key: KeyOf<I>;
  title: KeyOf<I>;
  /** The folder of the extension whose document it is: read only. */
  from?: string;
};
export type KeyOf<I> = { [K in keyof I]: I[K] extends string ? K : never }[keyof I] & string;

export function choicesOf<I>(source: ChoicesFrom<I>) {
  return {
    ...(source.from === undefined ? {} : { extension: source.from }),
    document: source.list[DOCUMENT].file,
    path: dotted(source.list),
    key: source.key,
    title: source.title,
  };
}

/** Several among the rows of a list; what is written is the array of their keys. */
export function multiselect<I>(label: string, place: Place, choices: ChoicesFrom<I>): Part {
  return made(field(label, place, "multiselect", { choices: choicesOf(choices) }), [
    choices.list[DOCUMENT],
  ]);
}

/** One among the tables of the project, or among the columns of the table another field holds. */
export function selectFrom(
  label: string,
  place: Place,
  from: { tool: "tables"; extensionTables?: boolean } | { tool: "columns"; table: Place },
): Part {
  const source =
    from.tool === "tables"
      ? { tool: "tables", extensionTables: from.extensionTables ?? false }
      : { tool: "columns", table: dotted(from.table) };
  return field(label, place, "select", { from: source });
}
