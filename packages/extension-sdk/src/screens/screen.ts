import { declarationOf, type DataDocument } from "./data";
import type { SlotId } from "./fields";
import { documentsUsedBy, type Part, slugOf } from "./json";

const PLACES = {
  project: "ui.project-page@1",
  "element-tab": "ui.element-tab@1",
  "block-panel": "ui.block-panel@1",
  settings: "ui.settings@1",
} as const;

export type Where = keyof typeof PLACES;

export type ScreenOptions = {
  /** Where it is plugged in: a page of the project, a tab of an element, a panel, a setting. */
  at: Where | SlotId;
  /** Kept in the address of the page; the words of the title, by default. */
  id?: string;
  /** Lower first. */
  rank?: number;
  /** `wide`: all the width of the content, for a grid with many columns. */
  width?: "form" | "wide";
};

/** What `screen()` writes: the JSON of a `*.screen.json`. */
export type ScreenJson = {
  readonly ui: 1;
  readonly id: string;
  readonly title: string;
  readonly at: string;
  readonly rank: number;
  readonly width: "form" | "wide";
  readonly body: readonly Part[];
};

/** A screen: the JSON the console reads, and the documents its fields use. */
export type ScreenDefinition = {
  readonly screen: ScreenJson;
  readonly documents: readonly DataDocument[];
};

function isWhere(at: string): at is Where {
  return at in PLACES;
}

function placeOf(at: Where | SlotId): string {
  return isWhere(at) ? PLACES[at] : at;
}

/** The default export of a `*.screen.ts`. */
export function screen(
  title: string,
  options: ScreenOptions,
  body: readonly Part[],
): ScreenDefinition {
  const json: ScreenJson = {
    ui: 1,
    id: options.id ?? slugOf(title),
    title,
    at: placeOf(options.at),
    rank: options.rank ?? 50,
    width: options.width ?? "form",
    body,
  };
  return { screen: json, documents: documentsUsedBy(body) };
}

/**
 * A screen that completes the slot another extension opened in its own (`permissions#matrix.column@1`):
 * what goes there, written like any screen.
 */
export function extend(
  at: SlotId,
  options: { title: string; id?: string; rank?: number },
  body: readonly Part[],
): ScreenDefinition {
  return screen(options.title, { ...options, at }, body);
}

/** The files the tool reads: `screens/<name>.screen.json` and one `<id>.document.json` a document. */
export function screenFiles(name: string, definition: ScreenDefinition): Record<string, string> {
  const files: Record<string, string> = {
    [`screens/${name}.screen.json`]: `${JSON.stringify(definition.screen, null, 2)}\n`,
  };
  for (const one of definition.documents)
    files[`${one.id}.document.json`] = `${JSON.stringify(declarationOf(one), null, 2)}\n`;
  return files;
}
