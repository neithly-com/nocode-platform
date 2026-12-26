import { made, type Part } from "./json";
import { type Column, type Place, DOCUMENT, dotted, type Row } from "./refs";

/** The slot of another extension's screen, like `permissions#matrix.column@1`. */
export type SlotId = `${string}.${string}@${number}`;

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type Icon = "eye" | "plus" | "pencil" | "trash" | "check" | "circle" | "minus";

/** The cell a field is drawn in: what `{row}` and `{column}` stand for in the paths it holds. */
export type Cell = { readonly row: Row; readonly column: Column };
export const CELL: Cell = { row: "{row}", column: "{column}" };

export type ChoiceOption = {
  /** What is said of the option; the key of the object that holds it is what is written down. */
  name: string;
  tone?: Tone;
  /** Strength in a heat map: the strongest option of a cell tints it. */
  weight?: number;
  hint?: string;
  state?: "none" | "denied";
  mark?: "dot" | "triangle" | "square";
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
  const listed = Object.entries<ChoiceOption>(options).map(([value, one]) => ({
    value,
    label: one.name,
    ...(one.weight === undefined ? {} : { weight: one.weight }),
    ...(one.tone === undefined ? {} : { tone: one.tone }),
    ...(one.hint === undefined ? {} : { hint: one.hint }),
    ...(one.state === undefined ? {} : { state: one.state }),
    ...(one.mark === undefined ? {} : { mark: one.mark }),
  }));
  return field(label, where.value(CELL), "choice", {
    ...(where.icon === undefined ? {} : { icon: where.icon }),
    ...(where.key === undefined ? {} : { key: where.key }),
    ...(where.extend === undefined ? {} : { extend: { at: where.extend } }),
    options: listed,
  });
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
  const listed = Object.entries<string>(options).map(([value, name]) => ({
    value,
    label: name,
  }));
  return field(label, place, "select", { options: listed });
}
