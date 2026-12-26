/**
 * The events of an extension (`*.event.ts`, ADR 0097), read from their text without running it: the
 * text shown, and whether a release changes what an event carries. A run reads the content of the
 * event that started it again each time it resumes, so an event only ever gains optional fields.
 */

import { fieldsOf, importsOf, partsIn, tokensOf } from "./source-tokens";

/** The point of an application that takes the events of an extension. */
export const EVENTS_POINT = "workflow.events@1";

/** The folder of a package where the tool keeps what a release dropped and the project still uses. */
export const KEPT_IN_PACKAGE = "kept/";

/** The name of an event, that of its file: `payment-received`. */
export const eventName = (file: string) =>
  file.slice(file.lastIndexOf("/") + 1).replace(/\.event\.ts$/, "");

/** An event says a few fields: past this, its file is refused rather than read. */
export const MAX_EVENT_KB = 50;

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
