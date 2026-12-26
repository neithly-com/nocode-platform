import { z } from "zod";

import { lineOf } from "./json-lines";
import { removalListSchema } from "./removal-list";

/**
 * The screens of an extension (ADR 0090): data the console reads and draws with a closed vocabulary,
 * `ui@1`. Nothing here runs code of an extension. Browser-safe.
 */

/** Slot ids look like `permissions#matrix.column@1`, or `ui.settings@1` for those of the tool. */
const SLOT = /^([a-z][a-z0-9-]*#)?[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+@[1-9][0-9]*$/;

export const UI_VERSION = 1;

/**
 * Words the screen shows, never markup. Three ways to write them (ADR 0090):
 * - a key into the language files of the extension, `{ "key": "rights.title" }`: the way to write
 *   them, since adding a language is then one more file in `locales/`;
 * - a plain string, in one language (English by preference), for a text written on the spot;
 * - `{ "en": "…", "fr": "…" }`, still read where it exists.
 * The console takes its own language, then English, and never shows a raw key.
 */
const words = z.string().min(1).max(200);
const KEY = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/;
const text = z.union([
  words,
  z.strictObject({ key: z.string().max(100).regex(KEY) }),
  z.record(z.string().regex(/^[a-z]{2}$/), words),
]);
/**
 * The message an extension says when it is removed (ADR 0091): words as above, longer, since it
 * says what closes or stops working. Read once at install, into the lock.
 */
const longWords = z.union([
  z.string().min(1).max(600),
  z.strictObject({ key: z.string().max(100).regex(KEY) }),
  z.record(z.string().regex(/^[a-z]{2}$/), z.string().min(1).max(600)),
]);
export const removalMessageSchema = z.strictObject({
  title: text,
  text: longWords,
  /** The table of what closes, read from a document of the extension (mockup 9a). */
  list: removalListSchema.optional(),
});

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type ColumnComponent = {
  type: "column";
  key?: string | undefined;
  each?:
    | {
        extension?: string | undefined;
        document: string;
        path: string;
        key: string;
        title: string;
        badge?: string | undefined;
        badges?:
          | { when?: string | undefined; keyAt?: string | undefined; text: Words }[]
          | undefined;
        bypass?: { when: string; text: Words; with?: string | undefined } | undefined;
      }
    | undefined;
  title?: Words | undefined;
  badge?: Words | undefined;
  startsGroup: boolean;
  cells: z.infer<typeof fieldComponent>[];
  extend?: { at: string } | undefined;
};
export type MenuItem = { label: Words; tone: "neutral" | "danger"; opens: string };
export type Words = string | { key: string } | Record<string, string>;

/** The texts of an extension by language, then by key: its `locales/<language>.json` files. */
export type Messages = Record<string, Record<string, string>>;

function keyOf(said: Words): string | undefined {
  if (typeof said === "string") return undefined;
  const key = (said as { key?: unknown }).key;
  return typeof key === "string" ? key : undefined;
}

/**
 * The text in the language of the console, else English. A key with no text in either gives an
 * empty text, never the key; `textProblems` tells the author before.
 */
export function sayIn(language: string, said: Words, messages: Messages = {}): string {
  if (typeof said === "string") return said;
  const key = keyOf(said);
  if (key !== undefined) return messages[language]?.[key] ?? messages.en?.[key] ?? "";
  const byLanguage = said as Record<string, string>;
  return byLanguage[language] ?? byLanguage.en ?? Object.values(byLanguage)[0] ?? "";
}

/**
 * What `neithly-studio extension check` says of the screens and language files of an extension,
 * one line each, naming the file and what to write. Errors only: a key missing from a language
 * other than English falls back to English, and is a warning of `screenWarnings`.
 */
export function screenProblems(files: Record<string, string>): string[] {
  const screens = readScreens(files);
  const locales = readLocales(files);
  const declared = readDocuments(files);
  const hasKeys = screens.screens.length > 0;
  const lines = [...screens.problems, ...locales.problems, ...declared.problems].map(
    (problem) => `${problem.file}: ${problem.message}`,
  );
  if (hasKeys)
    lines.push(
      ...textProblems(screens.screens, locales.messages).errors.map(
        (message) => `locales/en.json: ${message}; add it to locales/en.json`,
      ),
    );
  return lines;
}

/** Keys of another language that fall back to English: worth fixing, never blocking. */
export function screenWarnings(files: Record<string, string>): string[] {
  const screens = readScreens(files);
  const locales = readLocales(files);
  return textProblems(screens.screens, locales.messages).warnings;
}

/**
 * The languages an extension has files for, each with the keys its screens use that it lacks:
 * what the preview of an author lists. English is the reference, a language with none missing is
 * complete.
 */
export function languageStatus(
  files: Record<string, string>,
): { code: string; missing: string[] }[] {
  const screens = readScreens(files).screens;
  const messages = readLocales(files).messages;
  const used = new Set<string>();
  for (const one of screens)
    for (const key of keysOf(one.body as Component[], one.title)) used.add(key);
  return Object.keys(messages)
    .toSorted((a, b) => (a === "en" ? -1 : b === "en" ? 1 : a < b ? -1 : 1))
    .map((code) => ({
      code,
      missing: [...used].filter((key) => messages[code]?.[key] === undefined).toSorted(),
    }));
}

/** The JSON Schema of a `*.screen.json`, for the completion and the red lines of an editor. */
export function screenJsonSchema(): unknown {
  return z.toJSONSchema(screen, { unrepresentable: "any" });
}

const LOCALE_FILE = /^locales\/([a-z]{2})\.json$/;

/** Reads `locales/<language>.json`: flat or nested, only plain text; a bad file is a problem. */
export function readLocales(files: Record<string, string>): {
  messages: Messages;
  problems: ScreenProblem[];
} {
  const messages: Messages = {};
  const problems: ScreenProblem[] = [];
  for (const [file, source] of Object.entries(files)) {
    const language = LOCALE_FILE.exec(file)?.[1];
    if (!language) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      problems.push({ file, message: "Not valid JSON" });
      continue;
    }
    const flat: Record<string, string> = {};
    const bad = flatten(parsed, "", flat, 0);
    if (bad) problems.push({ file, message: bad });
    else messages[language] = flat;
  }
  return { messages, problems };
}

function flatten(
  value: unknown,
  prefix: string,
  out: Record<string, string>,
  depth: number,
): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value) || depth > 4)
    return "A language file is an object of texts, at most four levels deep";
  for (const [name, item] of Object.entries(value)) {
    const key = prefix ? `${prefix}.${name}` : name;
    if (typeof item === "string") {
      if (item.length === 0 || item.length > 200)
        return `The text of "${key}" must hold 1 to 200 characters`;
      out[key] = item;
    } else {
      const bad = flatten(item, key, out, depth + 1);
      if (bad) return bad;
    }
  }
  return undefined;
}

type ChoicesSource = z.output<typeof choicesSource>;

function keysOf(components: readonly Component[], title: Words, found = new Set<string>()) {
  const take = (said: Words | undefined) => {
    if (said === undefined) return;
    const key = keyOf(said);
    if (key !== undefined) found.add(key);
  };
  take(title);
  for (const component of components) {
    if (component.type === "text" || component.type === "heading") take(component.text);
    if (component.type === "badge" || component.type === "callout") take(component.text);
    if (component.type === "field") {
      take(component.label);
      for (const option of component.options ?? []) {
        take(option.label);
        take(option.hint);
      }
    }
    if (component.type === "choice-group") {
      take(component.label);
      for (const one of component.options) {
        take(one.label);
        take(one.hint);
      }
    }
    if (component.type === "section") {
      take(component.title);
      take(component.description);
    }
    if (component.type === "stack" || component.type === "if" || component.type === "section")
      keysOf(component.children, title, found);
    if (component.type === "list") {
      keysOf(component.item, title, found);
      if (component.add) take(component.add.label);
    }
    if (component.type === "tabs") {
      for (const tab of component.tabs) {
        take(tab.label);
        keysOf(tab.body, title, found);
      }
      take(component.label);
    }
    if (component.type === "button") take(component.label);
    if (component.type === "simulate") {
      take(component.title);
      take(component.choose?.person.label);
      take(component.choose?.group?.label);
    }
    if (component.type === "picker") {
      take(component.label);
      take(component.placeholder);
    }
    if (component.type === "menu") {
      take(component.label);
      for (const item of component.items) take(item.label);
    }
    if (component.type === "dialog" || component.type === "drawer") {
      take(component.title);
      keysOf(component.body, title, found);
      if (component.type === "dialog") take(component.confirm?.label);
    }
    if (component.type === "tree") {
      for (const item of component.menu ?? []) take(item.label);
      for (const each of component.card.badges ?? []) take(each.text);
      take(component.apart?.label);
      take(component.apart?.badge);
      take(component.add?.label);
      keysOf(component.detail ?? [], title, found);
    }
    if (component.type === "column") {
      take(component.title);
      take(component.badge);
      for (const each of component.each?.badges ?? []) take(each.text);
      take(component.each?.bypass?.text);
      keysOf(component.cells, title, found);
    }
    if (component.type === "table") {
      take(component.rowTitle);
      if ("document" in component.rows)
        for (const each of component.rows.subtitle ?? []) take(each.text);
      for (const step of component.heat?.scale ?? []) take(step.label);
      for (const each of component.legend ?? []) take(each.text);
      keysOf(
        component.columns.filter((one): one is ColumnComponent => one.type === "column"),
        title,
        found,
      );
    }
  }
  return found;
}

/**
 * What `check` reports about the keys a screen uses: absent from English is an error (the console
 * falls back to English), absent from another language only a warning.
 */
export function textProblems(
  screens: readonly Screen[],
  messages: Messages,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const used = new Set<string>();
  for (const one of screens)
    for (const key of keysOf(one.body as Component[], one.title)) used.add(key);
  for (const key of [...used].sort()) {
    if (messages.en?.[key] === undefined) errors.push(`The key "${key}" has no text in en`);
    for (const language of Object.keys(messages).sort())
      if (language !== "en" && messages[language]?.[key] === undefined)
        warnings.push(`The key "${key}" has no text in ${language}`);
  }
  return { errors, warnings };
}

/** The folder of an extension in `packages/`: its key, like `neithly-com--permissions`. */
const EXTENSION_FOLDER = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Shown only where the extension named (its folder) is installed: a choice that needs another
 * extension, say. Without it the option or the component is left out, and a value already saved
 * that is no longer offered is still shown, with a warning.
 */
const when = z.object({ extension: z.string().regex(EXTENSION_FOLDER) }).optional();
type When = { extension: string } | undefined;

const tone = () => z.enum(["neutral", "info", "success", "warning", "danger"]);

/** The icons a `choice` field or a step of a heat map may wear: a closed set, drawn by the console. */
export const FIELD_ICONS = ["eye", "plus", "pencil", "trash", "check", "circle", "minus"] as const;

const option = z.object({
  when,
  value: z.string(),
  /** How strong this option is, for the cells of a heat map: the strongest one of a cell counts. */
  weight: z.int().min(0).max(100).optional(),
  label: text,
  /** How the icon of a `choice` looks when this option is the value. */
  tone: tone().optional(),
  hint: text.optional(),
  /** A corner mark on the icon of a `choice`: the scope of a right, say. */
  mark: z.enum(["dot", "triangle", "square"]).optional(),
  /** `none`: dotted, nothing said; `denied`: the icon in a muted red. */
  state: z.enum(["none", "denied"]).optional(),
});

/** Where a list of choices is read: an array of a document, possibly another extension's. */
const choicesSource = z.object({
  extension: z.string().regex(EXTENSION_FOLDER).optional(),
  document: z.string().min(1),
  path: z.string().min(1).max(200),
  key: z.string().min(1).max(100),
  title: z.string().min(1).max(100),
});

/** Rows of a table of the app that tell what a person has: their role, their profiles. */
const personRows = z.object({
  table: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/),
  user: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/),
  value: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/),
});

/** What names a picker in the address of the page, and what names a table or a column of the app. */
const pickerName = z.string().regex(/^[a-z][a-z0-9_]{0,29}$/);
const columnName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/);

/** The rows a picker lists (and the simulation chooses among): a table, its label column and its value. */
const pickedRows = z.object({
  table: columnName,
  /** The column that names a row: it is searched, and it may not be secret or private. */
  label: columnName,
  /** The column whose value is what is chosen. */
  value: columnName.default("id"),
});

const fieldComponent = z.object({
  when,
  type: z.literal("field"),
  document: z.string().min(1),
  path: z.string().min(1).max(200),
  label: text,
  control: z.enum(["text", "toggle", "select", "number", "choice", "multiselect", "cards"]),
  icon: z.enum(FIELD_ICONS).optional(),
  options: z.array(option).max(100).optional(),
  /**
   * For `multiselect`: the choices come from an array of a document, possibly another extension's
   * (shared, read only), and the value is the array of the chosen keys, in this field's document.
   */
  choices: choicesSource.optional(),
  /**
   * For `select`: options read from the database of the project, as the tool knows its code: its
   * tables, or the columns of the table another field of the same document holds (`table` is the
   * path of that field).
   */
  from: z
    .union([
      z.object({ tool: z.literal("tables"), extensionTables: z.boolean().default(false) }),
      z.object({ tool: z.literal("columns"), table: z.string().min(1).max(200) }),
    ])
    .optional(),
  /** Names this field for `{field}` in the paths of the groups other extensions add to it. */
  key: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  /** A slot where other extensions add a second choice to the menu of this icon (`choice-group`). */
  extend: z.object({ at: z.string().regex(SLOT) }).optional(),
});

/**
 * A choice another extension adds to the menu of an icon: it writes in its own document, at a path
 * that may hold `{row}`, `{column}` and `{field}`, and its chosen option marks the icon.
 */
const choiceGroup = z.object({
  when,
  type: z.literal("choice-group"),
  document: z.string().min(1),
  path: z.string().min(1).max(200),
  label: text,
  options: z.array(option).min(1).max(20),
});

const column = z.object({
  type: z.literal("column"),
  /** One column named here, or one per element of an array of a document (`each`). */
  key: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  each: z
    .object({
      /** Another extension's folder: its document is only read, to name the columns. */
      extension: z.string().regex(EXTENSION_FOLDER).optional(),
      document: z.string().min(1),
      path: z.string().min(1).max(200),
      key: z.string().min(1).max(100),
      title: z.string().min(1).max(100),
      badge: z.string().min(1).max(100).optional(),
      /** Badges beside the title, each shown where the element holds `true` at its `when` field. */
      badges: z
        .array(
          z
            .object({
              when: z.string().min(1).max(100).optional(),
              /** Shown where the key of the element is the value at this path of the root (the default role). */
              keyAt: z.string().min(1).max(100).optional(),
              text,
            })
            .refine((one) => (one.when === undefined) !== (one.keyAt === undefined), {
              message: "a badge has one of when and keyAt",
            }),
        )
        .max(5)
        .optional(),
      /**
       * Where the element holds `true` at `when`, its cells give way to this text (« bypasses »). With
       * `with`, only while the root of the same document also holds `true` there: an option that can
       * be switched off (`adminBypass`) must not leave the text saying a role still passes.
       */
      bypass: z
        .object({
          when: z.string().min(1).max(100),
          text,
          with: z.string().min(1).max(100).optional(),
        })
        .optional(),
    })
    .optional(),
  title: text.optional(),
  badge: text.optional(),
  /** A line between this column (the first of its kind) and the one before: roles, then profiles. */
  startsGroup: z.boolean().default(false),
  /** Fields of one cell, whose paths hold `{row}` and `{column}` for the keys of the cell. */
  cells: z.array(fieldComponent).min(1).max(8),
  /**
   * A slot opened once per cell, before its fields: another extension adds a `choice` or a
   * `choice-group` there, written in its own document (the scope of a whole row of icons).
   */
  extend: z.object({ at: z.string().regex(SLOT) }).optional(),
});

const menuItem = z.object({
  label: text,
  tone: z.enum(["neutral", "danger"]).default("neutral"),
  opens: z.string().regex(/^[a-z][a-z0-9-]*$/),
});

/** Components of `ui@1`. Add one only with a new version of the vocabulary or a compatible field. */
const component: z.ZodType<Component> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z.object({ when, type: z.literal("text"), text }),
    z.object({ type: z.literal("heading"), text, level: z.int().min(1).max(3).default(2) }),
    z
      .object({
        type: z.literal("stack"),
        direction: z.enum(["row", "column"]).default("column"),
        /** Side by side in this many equal columns (a grid), instead of one after the other. */
        columns: z.int().min(1).max(3).default(1),
        /** Relative widths of those columns (`[2, 1]`: the first twice as wide); one per column. */
        widths: z.array(z.int().min(1).max(12)).min(2).max(3).optional(),
        /** Drawn as a card of its own: a bordered panel. */
        panel: z.boolean().default(false),
        children: z.array(component).max(50),
      })
      // A share missing or left over would be dropped without a word by the console.
      .refine((one) => one.widths === undefined || one.widths.length === one.columns, {
        message: "`widths` needs one share for each column",
        path: ["widths"],
      }),
    z.object({
      // A titled block, with a line of explanation and a tone for its edge.
      type: z.literal("section"),
      title: text,
      description: text.optional(),
      tone: tone().default("neutral"),
      children: z.array(component).max(50),
    }),
    z.object({
      // Its children only where a value of a document is the one asked: a setting that opens another.
      type: z.literal("if"),
      document: z.string().min(1),
      path: z.string().min(1).max(200),
      equals: z.json(),
      children: z.array(component).max(50),
    }),
    fieldComponent,
    column,
    choiceGroup,
    z.object({
      // Rows and columns of a grid of fields, one cell per row and column.
      when,
      type: z.literal("table"),
      rows: z.union([
        z.object({
          tool: z.literal("tables"),
          /** Tables an extension brings (auth, permissions…) are left out unless asked for. */
          extensionTables: z.boolean().default(false),
        }),
        z.object({
          extension: z.string().regex(EXTENSION_FOLDER).optional(),
          document: z.string().min(1),
          path: z.string().min(1).max(200),
          key: z.string().min(1).max(100),
          title: z.string().min(1).max(100),
          /**
           * Under the title of each row, one muted line: the non-empty texts at these paths of the row,
           * joined by « · ». A `text` with `{value}` says the word before a value (`table {value}`).
           */
          subtitle: z
            .array(z.object({ path: z.string().min(1).max(100), text: text.optional() }))
            .min(1)
            .max(4)
            .optional(),
        }),
      ]),
      rowTitle: text.optional(),
      /** A search over the titles of the rows. */
      search: z.boolean().default(false),
      /**
       * A heat map: each cell is one tinted block, by the strongest `weight` among the options its
       * fields have chosen; the first step of `scale` whose `max` is not below it gives the tone.
       */
      heat: z
        .object({
          scale: z
            .array(
              z.object({
                max: z.int().min(0).max(100),
                tone: tone(),
                label: text,
                /** Said in the cell and the legend too, so that the tint is not alone. */
                icon: z.enum(FIELD_ICONS).optional(),
              }),
            )
            .min(1)
            .max(6),
        })
        .optional(),
      columns: z
        .array(
          z.union([
            column,
            z.object({
              type: z.literal("slot"),
              at: z.string().regex(SLOT),
              mode: z.enum(["multiple", "single"]).default("multiple"),
            }),
          ]),
        )
        .min(1)
        .max(50),
      legend: z
        .array(z.object({ text, tone: tone().optional() }))
        .max(10)
        .optional(),
    }),
    z.object({ when, type: z.literal("badge"), text, tone: tone().default("neutral") }),
    z.object({ when, type: z.literal("callout"), text, tone: tone().default("info") }),
    z.object({
      // Rows of an array of a document: each row shows `item`, whose paths are inside the row.
      type: z.literal("list"),
      document: z.string().min(1),
      path: z.string().min(1).max(200),
      item: z.array(fieldComponent).min(1).max(10),
      add: z
        .object({
          label: text,
          default: z.json(),
          /** Where the add button stands: under the rows (the default), or above them at the right. */
          position: z.enum(["top", "bottom"]).default("bottom"),
        })
        .optional(),
      removable: z.boolean().default(false),
      maxItems: z.int().min(1).max(200).default(50),
      /**
       * `table`: the fields of an item side by side in one row, their labels drawn once as the
       * headers of the columns (and kept as the name of each field), as a grid reads. `stack`
       * (the default): each item shows its labelled fields in a line.
       */
      layout: z.enum(["stack", "table"]).default("stack"),
    }),
    z
      .object({
        // What a role and some profiles could do on Dev (ADR 0090): counted by the extension's own
        // code in the app, read only, numbers only. The lists come from documents, as `choices` do.
        type: z.literal("simulate"),
        title: text,
        roles: choicesSource,
        profiles: choicesSource.optional(),
        /** Whether one person (their id in the app) may be given too: their own rows depend on them. */
        person: z.boolean().default(false),
        /** The `picker` of the screen that gives the person, so that none is typed here. */
        personFrom: pickerName.optional(),
        /**
         * With `personFrom`: where the role (the first row) and the profiles of the person are read on
         * Dev, as rows `table` whose `user` column is the person and whose `value` column is the id.
         * The selectors are then not shown: the simulation is that of the person.
         */
        roleFrom: personRows.optional(),
        profilesFrom: personRows.optional(),
        /**
         * Whom the counts are for, chosen in the panel itself: a user, and where an extension that
         * brings groups is installed (`group.when`), a group, with a switch between the two. A user
         * counts the rows that person reaches; a group, the rows of its members. Nothing chosen,
         * the totals and the scope that narrows each action.
         */
        choose: z
          .object({
            person: z.object({ label: text, rows: pickedRows }),
            group: z.object({ when, label: text, rows: pickedRows }).optional(),
          })
          .optional(),
        /**
         * Answers the author kept to replay: an array of a document of the extension, one scenario per
         * element (`{ id, name, role, profiles, person?, expect }`, see `docs/dev/extension-screens.md`).
         * Only the id of a person is kept, never their name or e-mail.
         */
        scenarios: z
          .object({ document: z.string().min(1), path: z.string().min(1).max(200) })
          .optional(),
      })
      // Without a picker to name the person, the screen would wait for one forever.
      .refine(
        (one) =>
          (one.roleFrom === undefined && one.profilesFrom === undefined) ||
          one.personFrom !== undefined,
        { message: "roleFrom and profilesFrom need personFrom", path: ["personFrom"] },
      ),
    z.object({
      // A row of a table of the app, chosen with a search (ADR 0090): a person among its users, for
      // example. What is chosen is written in no document, a person looked at is not a setting: it
      // is kept in the address of the page, under `name`, for the components that name it.
      type: z.literal("picker"),
      name: pickerName,
      label: text,
      placeholder: text.optional(),
      rows: pickedRows,
    }),
    z.object({
      type: z.literal("tabs"),
      label: text,
      /** A slot whose screens each add a tab, after these ones: titled by the screen's own title. */
      extend: z.object({ at: z.string().regex(SLOT) }).optional(),
      tabs: z
        .array(
          z.object({
            id: z.string().regex(/^[a-z][a-z0-9-]*$/),
            label: text,
            body: z.array(component).max(50),
          }),
        )
        .min(1)
        .max(8),
    }),
    z.object({
      // A button that opens a dialog or a drawer of the same screen, by its `id`.
      type: z.literal("button"),
      label: text,
      tone: z.enum(["neutral", "danger"]).default("neutral"),
      opens: z.string().regex(/^[a-z][a-z0-9-]*$/),
    }),
    z.object({
      type: z.literal("menu"),
      label: text,
      items: z.array(menuItem).min(1).max(12),
    }),
    z.object({
      type: z.literal("dialog"),
      id: z.string().regex(/^[a-z][a-z0-9-]*$/),
      title: text,
      body: z.array(component).max(50),
      /** The tool's own actions: close, or remove the tree card the dialog was opened from. */
      confirm: z
        .object({
          label: text,
          tone: z.enum(["neutral", "danger"]).default("neutral"),
          does: z.enum(["close", "remove-node"]),
        })
        .optional(),
    }),
    z.object({
      type: z.literal("drawer"),
      id: z.string().regex(/^[a-z][a-z0-9-]*$/),
      title: text,
      body: z.array(component).max(50),
    }),
    z.object({
      // Cards nested by a `parent` field of the rows of an array of a document (roles, profiles…).
      type: z.literal("tree"),
      document: z.string().min(1),
      path: z.string().min(1).max(200),
      /** The field of a row that names it, and the one that names its parent (empty: top). */
      id: z.string().min(1).max(100).default("id"),
      parent: z.string().min(1).max(100).default("parent"),
      card: z.object({
        title: z.string().min(1).max(100),
        subtitle: z.string().min(1).max(100).optional(),
        badges: z
          .array(z.object({ when: z.string().min(1).max(100), text }))
          .max(5)
          .optional(),
        /**
         * How many rows of a table of the project's code have the id of the card in `column`
         * ("3 people on Dev": the people whose role it is). Counted on Dev, read only; a card
         * says nothing when Dev cannot answer, never a zero it does not know.
         */
        count: z
          .object({
            table: z.string().min(1).max(63),
            column: z.string().min(1).max(63),
          })
          .optional(),
      }),
      /** Rows whose field `when` is true leave the tree: a card of their own, below it. */
      apart: z
        .object({
          /** A field of the row that is `true`, or... */
          when: z.string().min(1).max(100).optional(),
          /** ...a field of the root of the document that names the id of the card kept apart. */
          id: z.string().min(1).max(200).optional(),
          label: text,
          /** A badge on the card kept apart ("default"). */
          badge: text.optional(),
        })
        .refine((apart) => (apart.when === undefined) !== (apart.id === undefined), {
          message: "Name exactly one of `when` and `id`",
        })
        .optional(),
      /** Rows whose field is `true` are neither removed nor moved; the card kept apart is never removed. */
      lock: z.string().min(1).max(100).optional(),
      /** Paths removed with a card, in the same document: `*` stands for any key, `{id}` for the card. */
      removeAlso: z.array(z.string().min(1).max(200)).max(8).optional(),
      /** What the menu of a card offers; the tool does each one, the extension never runs code. */
      actions: z
        .array(z.enum(["rename", "add", "remove"]))
        .max(3)
        .default([]),
      add: z.object({ label: text, default: z.json() }).optional(),
      /** More entries of the menu of a card: each opens a dialog or a drawer of the screen. */
      menu: z.array(menuItem).max(8).optional(),
      /** Drag a card under another, or «Place under…» from the keyboard. */
      movable: z.boolean().default(false),
      /** Offers a switch between the tree and a flat list of the same cards. */
      views: z.boolean().default(false),
      /** Fields of the card chosen, shown beside the tree; their paths hold `{node}`. */
      detail: z.array(fieldComponent).max(10).optional(),
      maxItems: z.int().min(1).max(200).default(100),
    }),
    z.object({
      type: z.literal("slot"),
      at: z.string().regex(SLOT),
      mode: z.enum(["multiple", "single"]).default("multiple"),
    }),
  ]),
);

export type Component =
  | { type: "text"; text: Words; when?: When }
  | { type: "heading"; text: Words; level: number }
  | {
      type: "stack";
      direction: "row" | "column";
      columns: number;
      widths?: number[] | undefined;
      panel: boolean;
      children: Component[];
    }
  | {
      type: "section";
      title: Words;
      description?: Words | undefined;
      tone: Tone;
      children: Component[];
    }
  | { type: "if"; document: string; path: string; equals: unknown; children: Component[] }
  | {
      type: "field";
      when?: When;
      document: string;
      path: string;
      label: Words;
      control: "text" | "toggle" | "select" | "number" | "choice" | "multiselect" | "cards";
      choices?: ChoicesSource | undefined;
      from?:
        | { tool: "tables"; extensionTables: boolean }
        | { tool: "columns"; table: string }
        | undefined;
      icon?: (typeof FIELD_ICONS)[number] | undefined;
      key?: string | undefined;
      extend?: { at: string } | undefined;
      options?: z.infer<typeof option>[] | undefined;
    }
  | ColumnComponent
  | z.infer<typeof choiceGroup>
  | {
      type: "table";
      when?: When;
      rows:
        | { tool: "tables"; extensionTables: boolean }
        | {
            extension?: string | undefined;
            document: string;
            path: string;
            key: string;
            title: string;
            subtitle?: { path: string; text?: Words | undefined }[] | undefined;
          };
      rowTitle?: Words | undefined;
      search: boolean;
      heat?:
        | {
            scale: { max: number; tone: Tone; label: Words; icon?: (typeof FIELD_ICONS)[number] }[];
          }
        | undefined;
      columns: (ColumnComponent | { type: "slot"; at: string; mode: "multiple" | "single" })[];
      legend?: { text: Words; tone?: Tone | undefined }[] | undefined;
    }
  | { type: "badge"; text: Words; tone: Tone; when?: When }
  | { type: "callout"; text: Words; tone: Tone; when?: When }
  | {
      type: "list";
      document: string;
      path: string;
      item: Extract<Component, { type: "field" }>[];
      add?: { label: Words; default: unknown; position: "top" | "bottom" } | undefined;
      removable: boolean;
      maxItems: number;
      layout: "stack" | "table";
    }
  | {
      type: "simulate";
      title: Words;
      roles: ChoicesSource;
      profiles?: ChoicesSource | undefined;
      person: boolean;
      personFrom?: string | undefined;
      choose?:
        | {
            person: { label: Words; rows: { table: string; label: string; value: string } };
            group?:
              | { when?: When; label: Words; rows: { table: string; label: string; value: string } }
              | undefined;
          }
        | undefined;
      roleFrom?: { table: string; user: string; value: string } | undefined;
      profilesFrom?: { table: string; user: string; value: string } | undefined;
      scenarios?: { document: string; path: string } | undefined;
    }
  | {
      type: "picker";
      name: string;
      label: Words;
      placeholder?: Words | undefined;
      rows: { table: string; label: string; value: string };
    }
  | {
      type: "tabs";
      label: Words;
      extend?: { at: string } | undefined;
      tabs: { id: string; label: Words; body: Component[] }[];
    }
  | { type: "button"; label: Words; tone: "neutral" | "danger"; opens: string }
  | { type: "menu"; label: Words; items: MenuItem[] }
  | {
      type: "dialog";
      id: string;
      title: Words;
      body: Component[];
      confirm?:
        | { label: Words; tone: "neutral" | "danger"; does: "close" | "remove-node" }
        | undefined;
    }
  | { type: "drawer"; id: string; title: Words; body: Component[] }
  | {
      type: "tree";
      menu?: MenuItem[] | undefined;
      document: string;
      path: string;
      id: string;
      parent: string;
      card: {
        title: string;
        subtitle?: string | undefined;
        badges?: { when: string; text: Words }[] | undefined;
        count?: { table: string; column: string } | undefined;
      };
      apart?:
        | {
            when?: string | undefined;
            id?: string | undefined;
            label: Words;
            badge?: Words | undefined;
          }
        | undefined;
      lock?: string | undefined;
      removeAlso?: string[] | undefined;
      actions: ("rename" | "add" | "remove")[];
      add?: { label: Words; default: unknown } | undefined;
      movable: boolean;
      views: boolean;
      detail?: Extract<Component, { type: "field" }>[] | undefined;
      maxItems: number;
    }
  | { type: "slot"; at: string; mode: "multiple" | "single" };

/** What a screen is plugged in: a page of the project, a tab of an element, a panel, a setting. */
export const SCREEN_SLOTS = [
  "ui.project-page@1",
  "ui.element-tab@1",
  "ui.block-panel@1",
  "ui.settings@1",
] as const;

export const screen = z.object({
  /** Names the JSON Schema of the format, so that an editor completes and checks the file. */
  $schema: z.string().max(300).optional(),
  ui: z.literal(UI_VERSION),
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  title: text,
  at: z.string().regex(SLOT),
  /** Lower first; the same rank is ordered by the name of the extension. */
  rank: z.int().min(0).max(100).default(50),
  /** `wide`: the page takes all the width of the content, for a table with many columns. */
  width: z.enum(["form", "wide"]).default("form"),
  body: z.array(component).max(50),
});
export type Screen = z.infer<typeof screen>;

/** A file of data an extension owns, in `packages/<key>/data/`, with the shape it must keep. */
export const documentDeclaration = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  file: z.string().regex(/^[a-z0-9][a-z0-9-]*\.json$/, "A plain file name in data/, no folder"),
  /** A JSON Schema is not used: the reader checks documents with the extension's own zod schema. */
  default: z.json(),
  maxBytes: z.int().positive().max(1_000_000).default(100_000),
  /** Other extensions' screens may read this document, never write it. */
  shared: z.boolean().default(false),
});
export type DocumentDeclaration = z.infer<typeof documentDeclaration>;

/** Reads the `*.document.json` files: a declaration that is not valid is a problem, never ignored. */
export function readDocuments(files: Record<string, string>): {
  documents: DocumentDeclaration[];
  problems: ScreenProblem[];
} {
  const documents: DocumentDeclaration[] = [];
  const problems: ScreenProblem[] = [];
  for (const [file, source] of Object.entries(files)) {
    if (!file.endsWith(".document.json")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      problems.push({ file, message: "Not valid JSON" });
      continue;
    }
    const result = documentDeclaration.safeParse(parsed);
    if (result.success) documents.push(result.data);
    else
      for (const issue of result.error.issues)
        problems.push({
          file,
          message: `line ${lineOf(source, issue.path as (string | number)[])}: ${issue.path.join(".") || "(root)"}: ${issue.message}`,
        });
  }
  return { documents, problems };
}

/** A slot an extension opens in its own screen, for others to fill. */
export const slotDeclaration = z.object({
  id: z.string().regex(SLOT),
  mode: z.enum(["multiple", "single"]).default("multiple"),
});
export type SlotDeclaration = z.infer<typeof slotDeclaration>;

export type ScreenProblem = { file: string; message: string };

/**
 * Reads the screens of an extension from the text of its files, as they are in the changes. A file
 * that is not valid is a problem to show, never a screen half drawn, and never ignored.
 */
export function readScreens(files: Record<string, string>): {
  screens: Screen[];
  problems: ScreenProblem[];
} {
  const screens: Screen[] = [];
  const problems: ScreenProblem[] = [];
  for (const [file, source] of Object.entries(files)) {
    if (!file.endsWith(".screen.json")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      problems.push({ file, message: "Not valid JSON" });
      continue;
    }
    const result = screen.safeParse(parsed);
    if (result.success) screens.push(result.data);
    else
      for (const issue of result.error.issues)
        problems.push({
          file,
          message: `line ${lineOf(source, issue.path as (string | number)[])}: ${issue.path.join(".") || "(root)"}: ${issue.message}`,
        });
  }
  return { screens, problems };
}

/** Where a path of a document points: no `..`, no empty part, and a limited depth (ADR 0090). */
export function isSafeDocumentPath(path: string): boolean {
  const parts = path.split(".");
  return parts.length <= 8 && parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part));
}

export const MAX_DOCUMENT_BYTES = 100_000;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * What a screen may write into a document of its extension (ADR 0090): plain JSON of limited size
 * and depth, no key that reaches a prototype. It does not decide what the values mean: the
 * extension's own code reads them where they are used.
 */
export function documentProblem(value: unknown, maxBytes = MAX_DOCUMENT_BYTES): string | undefined {
  const text = JSON.stringify(value);
  if (text === undefined) return "Not JSON";
  if (new TextEncoder().encode(text).length > Math.min(maxBytes, MAX_DOCUMENT_BYTES))
    return "Too large";
  const walk = (here: unknown, depth: number): string | undefined => {
    if (depth > 8) return "Too deep";
    if (here === null || typeof here !== "object") return undefined;
    for (const [key, inner] of Object.entries(here)) {
      if (FORBIDDEN_KEYS.has(key)) return `The key ${key} is not allowed`;
      const found = walk(inner, depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  return walk(value, 0);
}

/** The file of a document: one plain `.json` name, inside `data/` of the package, nothing else. */
export const DOCUMENT_FILE = /^[a-z0-9][a-z0-9-]*\.json$/;
