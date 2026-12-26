/**
 * An extension written in short functions (ADR 0096), as the tool reads its text: what tells it
 * from the older writing, and what changes in its files as they enter a project.
 */

import { withTypeKeys } from "./table-needs";

/** The first version of the tool that installs the short writing. */
export const SHORT_WRITING_SINCE = "2026.12.26";

const FROM_SDK = String.raw`from\s*["'](?:@neithly-com/sdk|@repo/extension-sdk)`;
const PUBLIC_NAME = /from\s*["']@neithly-com\/sdk["'/]/;
const FROM_TABLE = new RegExp(`${FROM_SDK}/table["']`);
const FROM_ROOT = new RegExp(`\\bimport\\s*\\{([^{}]*)\\}\\s*${FROM_SDK}["']`, "g");
const SHORT_NAME = /\b(?:route|node|event|workflow|field|reply|error|signIn|roles|hook|check)\b/;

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

const PUBLIC_IMPORT = /(\bfrom\s*|\bimport\s*(?:\(\s*)?)(["'])@neithly-com\/sdk(?=["'/])/g;

/**
 * A file of an extension as a project holds it: its tables under their whole name, its key in what
 * it asks of the tables of the project, and the
 * SDK imported from the copy of the project, which its applications bundle, rather than under the
 * name an author installs it by. The same for the version before, so that a merge compares alike.
 */
export function asInstalled(
  path: string,
  text: string,
  { slug, key }: { slug: string; key: string },
) {
  if (!/\.tsx?$/.test(path)) return text;
  const imported = text.replace(PUBLIC_IMPORT, "$1$2@repo/extension-sdk");
  const keyed = withTypeKeys(path, imported, key);
  return path.endsWith(".table.ts") ? withTablePrefix(keyed, slug) : keyed;
}

/** What the plan names a sign-in by: its text in lower case, the words joined by dashes (the SDK says the same). */
export const providerName = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
