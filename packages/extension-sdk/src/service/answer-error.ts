import { RouteError } from "../route/error";

/** Every text of an input, at any depth: what a message may quote. */
function textsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  // Bytes are no text, and a file has too many to look at one by one.
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return [];
  return Object.values(value).flatMap(textsOf);
}

/** Shorter, a text is found in any sentence: redacting it would only make the message unreadable. */
const SHORTEST = 3;

/**
 * The error of who answers a service, as it goes up to who called and from there to the log: what
 * went wrong, never what was sent. The error of an HTTP client carries its whole request (the text
 * of a message, the key of a provider), so only its name, its message, its code and its stack are
 * kept, and what the message quotes of the input is redacted. An error the answerer worded for
 * whoever calls (`error(429, …)`) is given as it is.
 */
export function answerError(thrown: unknown, input: unknown): unknown {
  if (thrown instanceof RouteError) return thrown;
  // The longest first: a text may hold another.
  const texts = textsOf(input)
    // As it is, and as the JSON of a request quotes it.
    .flatMap((text) => [text, JSON.stringify(text).slice(1, -1)])
    .filter((text) => text.length >= SHORTEST)
    .sort((a, b) => b.length - a.length);
  const said = thrown instanceof Error ? thrown.message : String(thrown);
  const message = texts.reduce((left, text) => left.replaceAll(text, "[redacted]"), said);
  const copy = new Error(message);
  if (!(thrown instanceof Error)) return copy;
  copy.name = thrown.name;
  const frames = (thrown.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line));
  copy.stack = [`${copy.name}: ${message}`, ...frames].join("\n");
  const { code } = thrown as { code?: unknown };
  return typeof code === "string" ? Object.assign(copy, { code }) : copy;
}
