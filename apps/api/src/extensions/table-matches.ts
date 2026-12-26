import {
  type MatchProblem,
  matchTables,
  type TypedTableIn,
  TABLE_TYPES_PATH,
  type TypeMatch,
  typedTablesIn,
  USERS_TYPE,
  withoutExtension,
  withRealLinks,
} from "@repo/element-index";
import { asksTables, type InstallResult, type Lock } from "@repo/extensions/apply";
import { type Message, messageText } from "@repo/extensions/messages";
import { type TableNeed, typeKey, typeName } from "@repo/extensions/table-needs";
import type { ExtensionPreview, TableMatch } from "@repo/schemas";

const SCHEMA_PATH = "packages/db/src/schema.ts";
const TABLE_FILE = /^packages\/db\/src\/.+\.table\.ts$/;

type Files = ReadonlyMap<string, string>;

/** A type that extensions of the project use, and what each asks of its tables. */
interface AskedType {
  type: string;
  label: string;
  /** The key of the extension that brings it; null for that of the tool. */
  from: string | null;
  unique: boolean;
  asked: { extension: string; columns: readonly TableNeed[] }[];
}

/** What the extensions `keys` ask of the tables of the project, as the lock has it. */
function askedTypes(lock: Lock, keys: readonly string[]): AskedType[] {
  const locked = keys.flatMap((key) => {
    const extension = lock.extensions[key];
    return extension ? [{ key, extension }] : [];
  });
  const people = locked.flatMap(({ key, extension }) =>
    extension.people ? [{ extension: key, columns: extension.people }] : [],
  );
  return [
    ...(people.length > 0
      ? [{ type: USERS_TYPE, label: "Users", from: null, unique: true, asked: people }]
      : []),
    ...locked.flatMap(({ key, extension }) =>
      (extension.types ?? []).map(({ file, label, unique, columns }) => ({
        type: typeKey(key, typeName(file)),
        label,
        from: key,
        unique,
        asked: [{ extension: key, columns }],
      })),
    ),
  ];
}

/** Whether installing `keys` needs the tables of the project read. */
export const asksOfProject = (lock: Lock, keys: readonly string[]) =>
  keys.some((key) => {
    const extension = lock.extensions[key];
    return extension !== undefined && asksTables(extension);
  });

/** The files of `packages/db` that say its tables, drafts included: a table is exported by its schema. */
export async function tableFiles(
  committed: readonly string[],
  read: (path: string) => Promise<string | undefined>,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const add = async (path: string) => {
    const text = await read(path);
    if (text !== undefined) files.set(path, text);
  };
  await Promise.all([add(SCHEMA_PATH), add(TABLE_TYPES_PATH)]);
  const exported = [
    ...(files.get(SCHEMA_PATH) ?? "").matchAll(/\bfrom\s+["']\.\/([\w./-]+\.table)["']/g),
  ].map(([, path]) => `packages/db/src/${path}.ts`);
  const paths = new Set([...committed.filter((path) => TABLE_FILE.test(path)), ...exported]);
  await Promise.all([...paths].map(add));
  return files;
}

/** The tables to match: those the person chose, and those that have a type asked for already. */
function matchesOf(
  asked: readonly AskedType[],
  chosen: readonly TableMatch[],
  typed: readonly TypedTableIn[],
  nameOf: (key: string) => string,
) {
  const problems: Message[] = [];
  const matches = asked.flatMap(({ type, label, from, unique, asked: asks }): TypeMatch[] => {
    const own = chosen.filter((each) => each.type === type);
    const names = new Set(own.flatMap(({ table }) => ("name" in table ? [table.name] : [])));
    const already = typed.filter((each) => each.type === type && !names.has(each.tableName));
    if (unique && own.length + already.length === 0) {
      const name = nameOf(from ?? asks[0]!.extension);
      problems.push({ code: "typeUnmatched", name, type: label });
    }
    for (const { columns } of own) {
      for (const [key, answers] of Object.entries(columns)) {
        const needs = asks.find((each) => each.extension === key)?.columns ?? [];
        for (const need of Object.keys(answers)) {
          if (needs.some((each) => each.name === need)) continue;
          problems.push({ code: "needUnknown", key: nameOf(key), asked: need, type: label });
        }
      }
    }
    return [
      ...own.map(({ table, id, name, columns }) => ({
        type,
        label,
        unique,
        table,
        id,
        name,
        asked: asks.map((each) => ({ ...each, answers: columns[each.extension] ?? {} })),
      })),
      // The type is moved to another table only on purpose, which adding an extension is not: said by
      // `matchTables` when the person chose another one.
      ...already.map(({ tableName }) => ({
        type,
        label,
        unique,
        table: { name: tableName },
        asked: asks.map((each) => ({ ...each, answers: {} })),
      })),
    ];
  });
  for (const { type } of chosen) {
    if (asked.some((each) => each.type === type)) continue;
    const name = [...new Set(asked.flatMap((each) => each.asked.map((ask) => ask.extension)))]
      .map(nameOf)
      .join(", ");
    problems.push({ code: "typeUnknown", type, name });
  }
  return { matches, problems };
}

/** The preview of what is asked, with the tables that have each type in `files`. */
function shownTypes(
  asked: readonly AskedType[],
  files: Files,
  nameOf: (key: string) => string,
): ExtensionPreview["tableTypes"] {
  const typed = typedTablesIn(files) ?? [];
  const named = (key: string) => ({ key, name: nameOf(key) });
  return asked.map(({ type, label, from, unique, asked: asks }) => ({
    type,
    label,
    extension: from === null ? null : named(from),
    unique,
    asked: asks.map(({ extension, columns }) => ({
      extension: named(extension),
      columns: columns.map(({ optional, unique: one, ignoreCase, to, ...need }) => ({
        ...need,
        ...(to === undefined
          ? {}
          : { to: to === USERS_TYPE || to === "self" ? to : typeKey(extension, to) }),
        optional: optional === true,
        unique: one === true,
        ignoreCase: ignoreCase === true,
      })),
    })),
    tables: typed
      .filter((each) => each.type === type)
      .map(({ tableName, id, name, columns }) => ({ table: tableName, id, name, columns })),
  }));
}

/**
 * Matches the tables of the project to what the extensions `keys` ask of them, over what their install
 * writes (`result`, completed here): the types, the columns and the tables that are missing.
 */
export function matchInstalled(
  result: InstallResult,
  keys: readonly string[],
  chosen: readonly TableMatch[],
  branch: Files,
  nameOf: (key: string) => string,
): ExtensionPreview["tableTypes"] {
  const asked = askedTypes(result.lock, keys);
  const files = new Map(branch);
  for (const { path, content } of result.changes) {
    if (content !== null && files.has(path)) files.set(path, content);
  }
  const typed = typedTablesIn(files);
  if (!typed) {
    result.problems.push(messageText({ code: "typesUnread", path: TABLE_TYPES_PATH }));
    return shownTypes(asked, branch, nameOf);
  }
  const { matches, problems } = matchesOf(asked, chosen, typed, nameOf);
  const written = matchTables(files, matches);
  result.problems.push(
    ...[...problems, ...written.problems.map(asMessage)].map((problem) => messageText(problem)),
  );
  if (result.problems.length > 0) return shownTypes(asked, branch, nameOf);
  for (const { path, text } of written.files) {
    files.set(path, text);
    const change = result.changes.find((each) => each.path === path);
    if (change) change.content = text;
    else result.changes.push({ path, content: text });
  }
  return shownTypes(asked, files, nameOf);
}

const asMessage = (problem: MatchProblem): Message => problem;

/** The types of the project without what the extensions `keys` asked, once they are gone. */
export function withoutMatches(branch: Files, keys: readonly string[]) {
  const text = branch.get(TABLE_TYPES_PATH);
  if (text === undefined) return [];
  return [{ path: TABLE_TYPES_PATH, content: keys.reduce(withoutExtension, text) }];
}

/** The foreign keys of the project for the tables an extension leaves (`RemoveInput.realLinks`). */
export const realLinksIn =
  (branch: Files) => (path: string, text: string, types: Readonly<Record<string, string>>) =>
    withRealLinks(path, text, types, branch);
