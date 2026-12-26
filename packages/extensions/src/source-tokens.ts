/**
 * The code of an extension as the tool reads it without running it: its tokens, the same whatever its
 * formatter, and what is between two brackets.
 */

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

/** The tokens of a code, the same whatever its formatter: no comment, no comma nor `;` at an end. */
export function tokensOf(text: string) {
  const tokens = [...text.matchAll(TOKEN)]
    .map(([token]) => sameQuotes(token))
    .filter((token) => !SILENT.test(token) && token !== ";");
  return tokens.filter(
    (token, index) => token !== "," || !/^[)\]}]$/.test(tokens[index + 1] ?? ""),
  );
}

/** What is between the bracket at `open` and its own closing one, cut at its commas. */
export function partsIn(tokens: readonly string[], open: number) {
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

/** Where the bracket at `open` closes, and the commas that cut what is in it. */
export type Bracket = { end: number; commas: number[] };

/** Every bracket that closes, by the index it opens at: one pass, however deep they nest. */
export function bracketsOf(tokens: readonly string[]) {
  const found = new Map<number, Bracket>();
  const open: { at: number; commas: number[] }[] = [];
  for (const [index, token] of tokens.entries()) {
    if (/^[([{]$/.test(token)) open.push({ at: index, commas: [] });
    else if (token === ",") open.at(-1)?.commas.push(index);
    else if (/^[)\]}]$/.test(token)) {
      const last = open.pop();
      if (last) found.set(last.at, { end: index, commas: last.commas });
    }
  }
  return found;
}

/** What is wrong with the size of a file, `what` it is the file of: past `maxKb`, it is not read. */
export const sizeProblem = (file: string, text: string, maxKb: number, what: string) =>
  new TextEncoder().encode(text).length > maxKb * 1024
    ? `${file}: it is larger than ${maxKb} KB, the most the file of ${what} may be`
    : undefined;

/**
 * The names a file imports, each with where it comes from: `z` is `zod#z`. An `import "./file"`, an
 * `import(…)` and an `import.meta` bring no name: they stay in the rest.
 */
export function importsOf(tokens: readonly string[]) {
  const names = new Map<string, string>();
  const rest: string[] = [];
  let from = -1;
  for (let index = 0; index < tokens.length; index += 1) {
    // Looked for once per `from`, not once per token: an event may have none.
    if (from < index) from = tokens.indexOf("from", index);
    if (from < 0) return { names, rest: [...rest, ...tokens.slice(index)] };
    if (tokens[index] !== "import" || /^["'`(.]/.test(tokens[index + 1] ?? "")) {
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

/** The fields of an object written as `{ orderId: z.string() }`; none when it is written otherwise. */
export function fieldsOf(content: readonly string[]) {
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
