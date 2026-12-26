import { camel, safe } from "./node-names";
import { databaseNames, namesPrefixed, tablePrefix } from "./short-writing";

/**
 * The names `packages/db` gives what the table files of an extension export: two extensions may both
 * write `export const users`. The file of the extension keeps its own names, which its code imports.
 */

/** The name of an extension in its key: `neithly-com--basic-auth` is `basic-auth`. */
export const nameInKey = (key: string) => key.replace(/^.*?--/, "");

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What a table file exports: its name there, `default` included, and whether it is only a type. */
export type TableExport = { name: string; type: boolean; as: string };

const COMMENT = /\/\*[^]*?\*\/|^\s*\/\/.*$/gm;
const DECLARED =
  /^export\s+(?:declare\s+)?(const|let|var|(?:async\s+)?function\*?|(?:abstract\s+)?class|enum|type|interface)\s+([A-Za-z_$][\w$]*)/gm;
const LISTED = /^export\s+(type\s+)?\{([^}]*)\}/gm;
const DEFAULT = /^export\s+default\s+(?:([A-Za-z_$][\w$]*)\s*;?\s*$)?/m;

/** Whether a table file gives all that another file exports, whose names cannot be read in it. */
export const exportsAll = (content: string) =>
  /^export\s+\*/m.test(content.replaceAll(COMMENT, ""));

/** The name `packages/db` gives an export of the extension `slug`: `users` is `basicAuthUsers`. */
function nameInProject(name: string, slug: string) {
  const own = camel(slug);
  const isType = /^[A-Z][a-z]/.test(name);
  const prefix = isType ? upperFirst(own) : own;
  const rest = name.slice(prefix.length);
  // An author may have written the whole name.
  if (name.startsWith(prefix) && !/^[a-z]/.test(rest)) return name;
  return safe(`${prefix}${upperFirst(name)}`);
}

/** What a table file of the extension `slug` exports, each under its name in the project. */
export function tableExports(file: string, content: string, slug: string): TableExport[] {
  const text = content.replaceAll(COMMENT, "");
  // One name may be a value and a type: exporting the value gives both.
  const types = new Map<string, boolean>();
  const add = (name: string, type: boolean) => types.set(name, type && (types.get(name) ?? true));
  for (const [, kind, name] of text.matchAll(DECLARED)) {
    add(name!, kind === "type" || kind === "interface");
  }
  for (const [, type, list] of text.matchAll(LISTED)) {
    for (const each of list!.split(",")) {
      const said = /^\s*(type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(each);
      if (said) add(said[3] ?? said[2]!, type !== undefined || said[1] !== undefined);
    }
  }
  const exported = [...types].map(([name, type]) => ({
    name,
    type,
    as: nameInProject(name, slug),
  }));
  const given = DEFAULT.exec(text);
  const isDefault = given !== null || types.has("default");
  // The same table under two names would be made twice by the migration.
  if (!isDefault || (given?.[1] !== undefined && types.has(given[1]))) return exported;
  const stem = camel(
    file
      .split("/")
      .at(-1)!
      .replace(/(\.table)?\.ts$/, ""),
  );
  return [
    ...exported.filter(({ name }) => name !== "default"),
    { name: "default", type: false, as: nameInProject(given?.[1] ?? stem, slug) },
  ];
}

/** The line of `packages/db` that exports the tables of a file, none when it exports nothing. */
export function exportLine(from: string, exports: readonly TableExport[]) {
  if (exports.length === 0) return undefined;
  const names = exports.map(
    ({ name, type, as }) => `${type ? "type " : ""}${name === as ? name : `${name} as ${as}`}`,
  );
  const line = `export { ${names.join(", ")} } from "${from}";`;
  if (line.length <= 100) return line;
  return `export {\n${names.map((name) => `  ${name},\n`).join("")}} from "${from}";`;
}

/** The exports of `packages/db/src/extensions.ts` as it is, by the module each comes from. */
export function writtenExports(registry: string) {
  return new Map(
    [...registry.matchAll(/^export\s+(?:\*|\{[^}]*\})\s+from\s+["']([^"']+)["'];?/gm)].map(
      ([line, from]) => [from!, line] as const,
    ),
  );
}

/** An enum of the database, and the constant it is written in when it is not exported there. */
const ENUM = /(?:^(?:const|let|var)\s+(\w+)[^=\n]*=\s*)?\bpgEnum\s*\(/gm;

/** What is wrong with the names of the files of the extension `slug`, one line each. */
export function nameProblems(files: Readonly<Record<string, string>>, slug: string) {
  const problems: string[] = [];
  const taken = new Map<string, string>();
  for (const [file, content] of Object.entries(files)) {
    if (!file.endsWith(".ts")) continue;
    const text = content.replaceAll(COMMENT, "");
    const enums = [...text.matchAll(ENUM)];
    if (!file.endsWith(".table.ts")) {
      if (enums.length > 0) {
        problems.push(
          `${file}: a pgEnum goes in a *.table.ts, or the migration makes no type for it`,
        );
      }
      continue;
    }
    const exports = tableExports(file, text, slug);
    for (const [, name] of enums) {
      if (name === undefined || exports.some((each) => each.name === name)) continue;
      problems.push(`${file}: export ${name}, or the migration makes no type for this pgEnum`);
    }
    if (exports.length === 0 && !exportsAll(text)) {
      problems.push(`${file}: export its table, or the migration does not make it`);
    }
    if (exportsAll(text)) problems.push(`${file}: name each export: export * hides them`);
    if (!namesPrefixed(text)) {
      for (const name of databaseNames(text)) {
        if (name.startsWith(tablePrefix(slug))) continue;
        problems.push(`${file}: the enum or index ${name} has to start with ${tablePrefix(slug)}`);
      }
    }
    for (const { as, name } of exports) {
      const other = taken.get(as);
      if (other === undefined) taken.set(as, `${name} of ${file}`);
      else problems.push(`${name} of ${file} and ${other} would both be ${as} in a project`);
    }
  }
  return problems;
}
