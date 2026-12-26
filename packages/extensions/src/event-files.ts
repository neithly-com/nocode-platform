/**
 * The events of an extension (`*.event.ts`, ADR 0097), read from their text without running it: the
 * text shown, and whether a release changes what an event carries. A run reads the content of the
 * event that started it again each time it resumes, so an event only ever gains optional fields.
 */

/** The point of an application that takes the events of an extension. */
export const EVENTS_POINT = "workflow.events@1";

/** The folder of a package where the tool keeps what a release dropped and the project still uses. */
export const KEPT_IN_PACKAGE = "kept/";

/** The name of an event, that of its file: `payment-received`. */
export const eventName = (file: string) =>
  file.slice(file.lastIndexOf("/") + 1).replace(/\.event\.ts$/, "");

/** An event says a few fields: past this, its file is refused rather than read. */
export const MAX_EVENT_KB = 50;

/**
 * What code is made of; spaces and comments, matched first, are left out. No part is ever tried
 * twice: a comment, a string or a pattern left open goes to the end of its line or of the file,
 * rather than have each of its characters look for that end again.
 */
const TOKEN =
  /\s+|\/\/.*|\/\*(?:[^]*?\*\/|[^]*)|"(?:\\[^]|[^"\\\n])*"?|'(?:\\[^]|[^'\\\n])*'?|`(?:\\[^]|[^`\\])*`?|(?<=(?:[(,=>:[!&|?{};]|\breturn)\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]?|[^/\\\n[])+(?:\/[a-z]*)?|[\w$]+|=>|[^]/g;

/** What says nothing: spaces and comments. A comment left open hides the code after it: it stays. */
const SILENT = /^(?:\s|\/\/|\/\*[^]*\*\/$)/;

/** A string between double quotes, whatever the quotes the formatter of a project prefers. */
function sameQuotes(token: string) {
  if (!/^'[^]*'$/.test(token)) return token;
  return JSON.stringify(token.slice(1, -1).replace(/\\'/g, "'"));
}

/** The tokens of a code as they are written, each with where it is; neither space nor comment. */
export const placedTokens = (text: string) =>
  [...text.matchAll(TOKEN)]
    .filter(([token]) => !SILENT.test(token))
    .map((found) => ({ token: sameQuotes(found[0]), at: found.index, length: found[0].length }));

/** The tokens of a code, the same whatever its formatter: no comment, no comma nor `;` at an end. */
export function tokensOf(text: string) {
  const tokens = placedTokens(text)
    .map(({ token }) => token)
    .filter((token) => token !== ";");
  return tokens.filter(
    (token, index) => token !== "," || !/^[)\]}]$/.test(tokens[index + 1] ?? ""),
  );
}

/** What is between the bracket at `open` and its own closing one, cut at its commas. */
function partsIn(tokens: readonly string[], open: number) {
  const parts: string[][] = [[]];
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (/^[)\]}]$/.test(token)) depth -= 1;
    if (depth === 0 && index > open) {
      return { parts: parts[0]!.length === 0 ? [] : parts, end: index };
    }
    if (token === "," && depth === 1) parts.push([]);
    else if (depth > 0) parts.at(-1)!.push(token);
    if (/^[([{]$/.test(token)) depth += 1;
  }
  return undefined;
}

/** A documentation says nothing of a value: `.describe("The order")` is left out. */
function withoutDocs(tokens: readonly string[]) {
  const left: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const documented =
      tokens[index] === "." &&
      tokens[index + 1] === "describe" &&
      tokens[index + 2] === "(" &&
      /^["`]/.test(tokens[index + 3] ?? "") &&
      tokens[index + 4] === ")";
    if (documented) index += 4;
    else left.push(tokens[index]!);
  }
  return left;
}

/** The names a file imports, each with where it comes from: `z` is `zod#z`. */
export function importsOf(tokens: readonly string[]) {
  const names = new Map<string, string>();
  const rest: string[] = [];
  // Looked for again once passed, and never again when there is none: read once, whatever the length.
  let from = tokens.indexOf("from");
  for (let index = 0; index < tokens.length; index += 1) {
    if (from >= 0 && from < index) from = tokens.indexOf("from", index);
    // Neither `import "./types"` nor `import("./types")` gives a name.
    if (tokens[index] !== "import" || from < 0 || /^["(]/.test(tokens[index + 1] ?? "")) {
      rest.push(tokens[index]!);
      continue;
    }
    const source = tokens[from + 1]!;
    const words = tokens.slice(index + 1, from).filter((token) => !/^[{}]$/.test(token));
    for (const said of words.join(" ").split(",")) {
      const [name = "", local = name] = said
        .replace(/\btype /, "")
        .trim()
        .split(" as ");
      if (name !== "") names.set(local, `${source}#${name}`);
    }
    index = from + 1;
  }
  return { names, rest };
}

/** What a `*.event.ts` says, as far as its text tells: none when it exports no `event(…)`. */
function readEvent(text: string) {
  const { names, rest } = importsOf(tokensOf(text));
  const at = rest.findIndex(
    (token, index) =>
      token === "export" &&
      rest[index + 1] === "default" &&
      rest[index + 2] === "event" &&
      rest[index + 3] === "(",
  );
  const call = at < 0 ? undefined : partsIn(rest, at + 3);
  if (call?.parts.length !== 2) return undefined;
  const [label, content] = call.parts as [string[], string[]];
  return {
    label: label.length === 1 && label[0]!.startsWith('"') ? label[0] : undefined,
    content: withoutDocs(content),
    imports: names,
    /** Everything but its call and its imports. */
    outside: [...rest.slice(0, at), ...rest.slice(call.end + 1)].join(" "),
  };
}

/** The text an event is shown by; none when it is not written there as a string. */
export function eventLabel(text: string): string | undefined {
  const label = readEvent(text)?.label;
  if (label === undefined) return undefined;
  try {
    return JSON.parse(label) as string;
  } catch {
    return undefined;
  }
}

/**
 * What is wrong with the file of an event, if anything: it says its whole content itself, so that
 * what a release changes of it is all in that file, and that the file can be kept alone.
 */
export function eventFileProblem(file: string, text: string): string | undefined {
  if (new TextEncoder().encode(text).length > MAX_EVENT_KB * 1024) {
    return `${file}: it is larger than ${MAX_EVENT_KB} KB, the most the file of an event may be`;
  }
  // By a path, or by the name of a package of the project: that of the extension is one.
  const own = [...text.matchAll(/\b(?:from|import)\s*(?:\(\s*)?["']([^"']*)["']/g)]
    .map(([, from]) => from!)
    .find((from) => /^(?:[.#]|@repo\/(?!extension-sdk(?:\/|$)))/.test(from));
  return own === undefined
    ? undefined
    : `${file}: it imports ${own}, and an event says its whole content in its own file`;
}

/** The fields of a content written as `{ orderId: z.string() }`; none when it is written otherwise. */
function fieldsOf(content: readonly string[]) {
  if (content[0] !== "{") return undefined;
  const object = partsIn(content, 0);
  if (!object || object.end !== content.length - 1) return undefined;
  const fields = new Map<string, readonly string[]>();
  for (const part of object.parts) {
    const [key = "", colon, ...value] = part;
    if (colon !== ":" || value.length === 0 || !/^["\w$]/.test(key)) return undefined;
    fields.set(key.replace(/^"(.*)"$/, "$1"), value);
  }
  return fields;
}

/** What `z.object({ … })` is given, when that is the whole content. */
function shapeOf(content: readonly string[]) {
  if (content.slice(0, 4).join("") !== "z.object(") return undefined;
  const call = partsIn(content, 3);
  return call?.parts.length === 1 && call.end === content.length - 1 ? call.parts[0] : undefined;
}

const LEAVES_OUT = new Set(["optional", "nullish", "default"]);

/** Whether a field may be left out: `.optional()`, `.nullish()` or `.default(…)` ends its schema. */
function mayBeLeftOut(tokens: readonly string[]) {
  const calls: string[] = [];
  let depth = 0;
  for (const [index, token] of tokens.entries()) {
    if (depth === 0 && token === "." && tokens[index + 2] === "(") calls.push(tokens[index + 1]!);
    if (/^[([{]$/.test(token)) depth += 1;
    if (/^[)\]}]$/.test(token)) depth -= 1;
  }
  const last = calls.findLast((call) => call !== "nullable");
  return last !== undefined && LEAVES_OUT.has(last);
}

/**
 * What a new text of an event breaks for the runs and the workflows that read it as it was: a field
 * by its name, or `content` for the whole; nothing when it only gains optional fields. In doubt, it
 * breaks: what this cannot follow is never said to be the same.
 */
export function brokenEvent(before: string, after: string): string | undefined {
  const was = readEvent(before);
  const now = readEvent(after);
  if (!was || !now)
    return tokensOf(before).join(" ") === tokensOf(after).join(" ") ? undefined : "content";
  // What its content is made with: the same names, from the same places, and the same constants.
  if (was.outside !== now.outside) return "content";
  for (const [name, source] of now.imports) {
    if ((was.imports.get(name) ?? source) !== source) return "content";
  }
  // Written as a schema in both, the fields of that schema are compared.
  const shape = shapeOf(was.content);
  const nextShape = shapeOf(now.content);
  const whole = shape !== undefined && nextShape !== undefined;
  const fields = fieldsOf(whole ? shape : was.content);
  const next = fieldsOf(whole ? nextShape : now.content);
  if (!fields || !next) {
    return was.content.join(" ") === now.content.join(" ") ? undefined : "content";
  }
  for (const [name, value] of fields) {
    if (next.get(name)?.join(" ") !== value.join(" ")) return name;
  }
  for (const [name, value] of next) {
    if (!fields.has(name) && !mayBeLeftOut(value)) return name;
  }
  return undefined;
}
