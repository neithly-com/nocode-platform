/**
 * An extension written in short functions (ADR 0096), as the tool reads its text: what tells it
 * from the older writing, and what changes in its files as they enter a project.
 */

import { withOwnServices } from "./services";

/** The first version of the tool that installs the short writing. */
export const SHORT_WRITING_SINCE = "2026.12.26";

const FROM_SDK = String.raw`from\s*["'](?:@neithly-com/sdk|@repo/extension-sdk)`;
const PUBLIC_NAME = /from\s*["']@neithly-com\/sdk["'/]/;
const FROM_TABLE = new RegExp(`${FROM_SDK}/table["']`);
const FROM_ROOT = new RegExp(`\\bimport\\s*\\{([^{}]*)\\}\\s*${FROM_SDK}["']`, "g");
const SHORT_NAME =
  /\b(?:route|node|event|field|reply|error|signIn|roles|hook|check|email|files|notify|ai)\b/;

/** Whether a file needs the short functions: an older tool has none to give it. */
export const isShortWriting = (text: string) =>
  PUBLIC_NAME.test(text) ||
  FROM_TABLE.test(text) ||
  [...text.matchAll(FROM_ROOT)].some(([, names]) => SHORT_NAME.test(names!));

/** `table("users", …)`, not `snakeCase.table("basic_auth_users", …)`, which says its whole name. */
const SHORT_TABLE = /(?<![.\w$])(table\s*\(\s*)(["'`])([a-z][a-z0-9_]*)\2/g;

/** What starts the name of each table of the extension `slug`: `basic_auth_`. */
export const tablePrefix = (slug: string) => `${slug.replaceAll("-", "_")}_`;

/** The file with the whole name of its tables: `table("users", …)` is `basic_auth_users`. */
export function withTablePrefix(text: string, slug: string) {
  if (!FROM_TABLE.test(text)) return text;
  const prefix = tablePrefix(slug);
  return text.replace(SHORT_TABLE, (_, call: string, quote: string, name: string) => {
    const whole = name.startsWith(prefix) ? name : `${prefix}${name}`;
    return `${call}${quote}${whole}${quote}`;
  });
}

/**
 * The names a table file gives in the database beside its tables, which every table of a schema
 * shares: its enums, and its indexes, those of a named unique or primary key included.
 */
const NAMED = new RegExp(
  [
    String.raw`\bpgEnum\s*\(\s*`,
    String.raw`(?<![.\w$])(?:index|uniqueIndex|unique)\s*\(\s*`,
    String.raw`\.unique\s*\(\s*`,
    String.raw`(?<![.\w$])primaryKey\s*\(\s*\{[^}]*?\bname\s*:\s*`,
  ].join("|"),
  "g",
);
const STRING = /^(["'`])([A-Za-z_][\w]*)\1/;

function eachName(text: string, change: (name: string) => string) {
  let next = "";
  let from = 0;
  for (const call of text.matchAll(NAMED)) {
    const at = call.index + call[0].length;
    const named = STRING.exec(text.slice(at));
    if (named === null) continue;
    next += `${text.slice(from, at)}${named[1]}${change(named[2]!)}${named[1]}`;
    from = at + named[0].length;
  }
  return next + text.slice(from);
}

/** The names of the enums and the indexes of a table file. */
export function databaseNames(text: string) {
  const names: string[] = [];
  eachName(text, (name) => {
    names.push(name);
    return name;
  });
  return names;
}

/** Whether the tool puts the name of the extension before those a file gives in the database. */
export const namesPrefixed = (text: string) => FROM_TABLE.test(text);

/** The file with the name of the extension before those of its enums and indexes, but for `kept`. */
function withNamesPrefix(text: string, slug: string, kept: ReadonlySet<string>) {
  const prefix = tablePrefix(slug);
  return eachName(text, (name) =>
    name.startsWith(prefix) || kept.has(name) ? name : `${prefix}${name}`,
  );
}

const PUBLIC_IMPORT = /(\bfrom\s*|\bimport\s*(?:\(\s*)?)(["'])@neithly-com\/sdk(?=["'/])/g;

/**
 * A file of the extension `key` as a project holds it: its tables under their whole name, what it
 * asks of the project under its key, and the SDK imported from the copy of the project, which its applications bundle, rather than under the
 * name an author installs it by. The same for the version before, so that a merge compares alike.
 * `kept`: the enums and indexes the database of the project has under the name the author wrote,
 * put there by a tool that did not add to them; another name would have the migration make them again.
 */
export function asInstalled(
  path: string,
  text: string,
  { slug, key }: { slug: string; key: string },
  kept: ReadonlySet<string> = new Set(),
) {
  if (!/\.tsx?$/.test(path)) return text;
  const imported = text.replace(PUBLIC_IMPORT, "$1$2@repo/extension-sdk");
  if (!path.endsWith(".table.ts")) return withOwnServices(imported, key);
  if (!namesPrefixed(text)) return imported;
  return withNamesPrefix(withTablePrefix(imported, slug), slug, kept);
}

/** What the plan names a sign-in by: its text in lower case, the words joined by dashes (the SDK says the same). */
export const providerName = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
