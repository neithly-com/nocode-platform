import type { SlotId, Tone } from "./fields";
import { made, type Part, slugOf } from "./json";
import { DOCUMENT, dotted, type Place } from "./refs";

export const text = (words: string): Part => ({ type: "text", text: words });
export const heading = (words: string, level: 1 | 2 | 3 = 2): Part => ({
  type: "heading",
  text: words,
  level,
});
export const callout = (words: string, tone: Tone = "info"): Part => ({
  type: "callout",
  text: words,
  tone,
});
export const badge = (words: string, tone: Tone = "neutral"): Part => ({
  type: "badge",
  text: words,
  tone,
});

/** A place other extensions fill with their own screens. */
export const slot = (at: SlotId, mode: "multiple" | "single" = "multiple"): Part => ({
  type: "slot",
  at,
  mode,
});

/** A titled block of the page, with a line that says what it is for and a color for its edge. */
export function section(
  title: string,
  options: { description?: string; tone?: Tone },
  children: readonly Part[],
): Part {
  return made(
    {
      type: "section",
      title,
      ...(options.description === undefined ? {} : { description: options.description }),
      tone: options.tone ?? "neutral",
      children,
    },
    [],
    children,
  );
}

/**
 * Side by side, one list of parts per column, from the medium width up. `widths` gives each column
 * its share: `[2, 1]` makes the first twice as wide as the second.
 */
export function columns(
  each: readonly (readonly Part[])[],
  options: { widths?: readonly number[] } = {},
): Part {
  const { widths } = options;
  if (each.length < 2 || each.length > 3) throw new Error("columns() takes two or three columns");
  if (widths !== undefined && widths.length !== each.length)
    throw new Error("columns() takes one width for each column");
  const inside = each.map((children) =>
    made(
      {
        type: "stack",
        direction: "column",
        columns: 1,
        panel: false,
        children,
      },
      [],
      children,
    ),
  );
  return made(
    {
      type: "stack",
      direction: "column",
      columns: each.length,
      ...(widths === undefined ? {} : { widths }),
      panel: false,
      children: inside,
    },
    [],
    inside,
  );
}

/** Parts one after the other or in a row, in equal columns, or drawn as a panel of their own. */
export function stack(
  options: { direction?: "row" | "column"; columns?: 1 | 2 | 3; panel?: boolean },
  children: readonly Part[],
): Part {
  return made(
    {
      type: "stack",
      direction: options.direction ?? "column",
      columns: options.columns ?? 1,
      panel: options.panel ?? false,
      children,
    },
    [],
    children,
  );
}

/** Its parts only where a value of a document is the one asked: a setting that opens another. */
export function iff(
  place: Place,
  equals: string | number | boolean,
  children: readonly Part[],
): Part {
  return made(
    { type: "if", document: place[DOCUMENT].file, path: dotted(place), equals, children },
    [place[DOCUMENT]],
    children,
  );
}

export type Tab = {
  readonly id: string;
  readonly label: string;
  readonly body: readonly Part[];
};

export function tab(label: string, body: readonly Part[]): Tab {
  return { id: slugOf(label), label, body };
}

/** Tabs, named as a whole for the people who read the page with a screen reader. */
export function tabs(label: string, each: readonly Tab[], options: { extend?: SlotId } = {}): Part {
  return made(
    {
      type: "tabs",
      label,
      tabs: each,
      ...(options.extend === undefined ? {} : { extend: { at: options.extend } }),
    },
    [],
    each.flatMap((one) => one.body),
  );
}
