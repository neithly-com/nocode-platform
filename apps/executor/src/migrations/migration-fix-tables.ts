import {
  applyChanges,
  editWorkflow,
  type IndexedTable,
  readFile,
  snakeCased,
} from "@repo/element-index";

import { type Fix, FixRefused } from "#src/migrations/migration-fix";
import type { Blocker } from "#src/migrations/migration-trial";

/** A blocker that is a uniqueness rows break: its undo takes the uniqueness off, not a column back. */
export type Duplicate = Extract<Blocker, { kind: "duplicate" }>;

// The table files a fix changes (ADR 0087): a column made optional, a column put back as the last
// version Dev ran had it. What else the file says, and its other columns, stays as it is.

const tablesOf = (path: string, text: string) =>
  readFile(path, text).elements.filter(
    (element): element is IndexedTable => element.kind === "table",
  );

/** A column by the name the database gives it: its key, or that key in snake case. */
function find(tables: IndexedTable[], table: string, column: string) {
  const owner = tables.findIndex((one) => one.name === table);
  const found = tables[owner]?.columns.find(
    (one) => one.name === column || snakeCased(one.name) === column,
  );
  return { owner, found };
}

function edited(path: string, text: string, edit: Parameters<typeof editWorkflow>[2]) {
  const result = editWorkflow(path, text, edit);
  if ("refused" in result) throw new FixRefused(result.refused);
  return applyChanges(text, result.changes);
}

/** A named import of one module, as drizzle-kit and the tool write it: `import { a, b } from "m";`. */
const NAMED_IMPORT = /^import \{([^}]*)\} from ("[^"]+");\n/gm;

const namesOf = (list: string) =>
  list
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");

/** The file without its imports: what is left reads the names they bring. */
const bodyOf = (text: string) => text.replace(NAMED_IMPORT, "");

/**
 * Puts the imports of the table file in step with what its code reads after a fix: a name a column
 * put back needs, which the file had dropped (Dev's version imported it), is imported again, and a
 * name only the column undone used goes, or the lint of the project fails on it. A name the file
 * left unused before the fix stays, and so does a module it does not import from by name.
 */
function syncTableImports(before: string, text: string, previous: string | null): string {
  const reads = (code: string, name: string) =>
    new RegExp(String.raw`(?<![\w$.])${name}\b`).test(bodyOf(code));
  const earlier = new Map<string, string[]>();
  for (const [, list, module] of (previous ?? "").matchAll(new RegExp(NAMED_IMPORT.source, "gm"))) {
    earlier.set(module!, namesOf(list!));
  }
  return text.replace(NAMED_IMPORT, (whole, list: string, module: string) => {
    const listed = namesOf(list);
    const names = new Set(listed);
    for (const name of earlier.get(module) ?? []) if (reads(text, name)) names.add(name);
    for (const name of listed) if (reads(before, name) && !reads(text, name)) names.delete(name);
    if (names.size === listed.length && listed.every((name) => names.has(name))) return whole;
    if (names.size === 0) return "";
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    const line = `import { ${sorted.join(", ")} } from ${module};\n`;
    if (line.length <= 101) return line;
    return `import {\n${sorted.map((name) => `  ${name},`).join("\n")}\n} from ${module};\n`;
  });
}

/**
 * Takes off the uniqueness a duplicate names: its index of the table, or the `.unique()` of its
 * column. A column that Dev had unique, case-sensitively, goes back to that. Which row stays is
 * never decided here: the rows are corrected by a person, where the uniqueness comes back later.
 */
function undoDuplicate(path: string, text: string, previous: string | null, one: Duplicate) {
  const tables = tablesOf(path, text);
  const owner = tables.findIndex((table) => table.name === one.table);
  const table = tables[owner];
  if (!table) return text;
  const same = (names: string[]) =>
    names.length === one.columns.length &&
    names.every((name) => one.columns.includes(snakeCased(name)) || one.columns.includes(name));
  let result = text;
  // Every uniqueness over these columns, with or without case: they may be refused as one choice.
  for (let again = true; again;) {
    const current = tablesOf(path, result)[owner];
    const index = current?.indexes?.find((each) => each.kind === "unique" && same(each.columns));
    again = index !== undefined;
    if (index) {
      result = edited(path, result, { kind: "index-remove", table: owner, at: index.at.from });
    }
  }
  const [name] = one.columns;
  const column = find(tablesOf(path, result), one.table, name!).found;
  if (one.columns.length === 1 && column) {
    const before =
      previous === null ? undefined : find(tablesOf(path, previous), one.table, name!).found;
    if (column.unique) {
      // Its own `.unique()`: off, or back to the case-sensitive one Dev had.
      result = edited(path, result, {
        kind: "column-unique",
        table: owner,
        column: column.name,
        unique: before?.unique === true && !one.ignoreCase,
      });
    } else if (before?.unique === true && one.ignoreCase) {
      result = edited(path, result, {
        kind: "column-unique",
        table: owner,
        column: column.name,
        unique: true,
      });
    }
  }
  return result;
}

/**
 * The text of a table file once the fixes of its tables are made. `previous` is the file as the
 * last version Dev ran had it, none when the file was not there: a column cannot be put back then.
 */
export function fixTableFile(
  path: string,
  current: string,
  previous: string | null,
  fixes: Fix[],
  duplicates: Duplicate[] = [],
): string {
  let text = current;
  for (const one of duplicates) text = undoDuplicate(path, text, previous, one);
  const named = new Set(duplicates.map((one) => `${one.table}.${one.column}`));
  for (const fix of fixes) {
    if (fix.action === "value" || named.has(`${fix.table}.${fix.column}`)) continue;
    const { found } = find(tablesOf(path, text), fix.table, fix.column);
    if (!found) continue;
    if (fix.action === "optional") {
      text = edited(path, text, { kind: "column-optional", at: found.at.from, optional: true });
      continue;
    }
    const before =
      previous === null ? undefined : find(tablesOf(path, previous), fix.table, fix.column);
    if (!before?.found) {
      // New since Dev ran: it goes.
      text = edited(path, text, { kind: "column-remove", at: found.at.from });
      continue;
    }
    const old = previous!.slice(before.found.at.from, before.found.at.to);
    text = `${text.slice(0, found.at.from)}${old}${text.slice(found.at.to)}`;
  }
  text = syncTableImports(current, text, previous);
  // A column or an import taken off can leave two blank lines in a row, which the formatter of
  // the project refuses (its `format:check` fails the checks): the executor has no formatter, so
  // the run is closed here, only where the file had none before.
  if (!/\n{3,}/.test(current)) text = text.replace(/\n{3,}/g, "\n\n");
  for (const fix of fixes) {
    if (fix.action !== "undo" || named.has(`${fix.table}.${fix.column}`)) continue;
    // The type it had may need an import that is not by name from a module the file knows: the
    // index says so.
    if (readFile(path, text).problems.length > readFile(path, current).problems.length) {
      throw new FixRefused(
        `${fix.table}.${fix.column} cannot be put back: its old type is not imported`,
      );
    }
  }
  return text;
}
