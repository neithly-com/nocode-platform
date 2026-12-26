import {
  createTable,
  isSqlName,
  type NewColumn,
  type NewColumnType,
  SCHEMA_PATH,
  tablePathOf,
  tableReferenceOf,
} from "./create-elements";
import type { Creation, WrittenFile } from "./create-workflow";
import { ensureImport, syncImports } from "./edit-imports";
import { edited } from "./edit-module";
import { editTable, type TableEdit } from "./edit-table";
import { quoted, Refusal } from "./edit-writer";
import { relativeTo, SCRIPT } from "./move-imports";
import { readFile } from "./read-file";
import { argumentsOf, findAll } from "./syntax";
import {
  NO_TABLE_TYPES,
  readTableTypes,
  TABLE_TYPES_PATH,
  tableImport,
  type TypedTable,
  USERS_TYPE,
  withTypedTable,
} from "./table-types";
import type { IndexedTable, TableColumn } from "./types";
import { calleeOf } from "./workflow";

// The tables of a project matched to what an extension asks (ADR 0100): each column asked for is one
// the table has, or a new one written in it. What is written is worked out here, from the files
// given; the API writes it.

/** A column an extension asks for, as its plan says it (`TableNeed` of `@repo/extensions`). */
export interface AskedColumn {
  name: string;
  label: string;
  kind: string;
  to?: string | undefined;
  optional?: true | undefined;
  unique?: true | undefined;
  ignoreCase?: true | undefined;
}

/** What answers it: a column of the table by its name, a new one, or nothing for an optional one. */
export type ColumnAnswer = { column: string } | { create: string } | null;

/** The table given a type, and what answers each extension that asks something of it. */
export interface TypeMatch {
  type: string;
  /** What the type is called, for the messages. */
  label: string;
  /** For one table of the project only. */
  unique: boolean;
  /** Its name in the database, or that of a table to create. */
  table: { name: string } | { create: string };
  /** The column of its identifier: its primary key when none is said. */
  id?: string | undefined;
  /** The columns of the display name of a person, in order; left out, those it has stay. */
  name?: readonly string[] | undefined;
  asked: readonly {
    extension: string;
    columns: readonly AskedColumn[];
    /** By the name of what is asked; one left out keeps the column it has. */
    answers: Readonly<Record<string, ColumnAnswer>>;
  }[];
}

/** Why a table cannot answer: a code and its values, which the caller words. */
export type MatchProblem = { [value: string]: string } & {
  code:
    | "typesUnread"
    | "typeTaken"
    | "tableGone"
    | "tableIdentifier"
    | "columnGone"
    | "columnKind"
    | "columnUnmatched"
    | "columnNotAdded"
    | "tableNotCreated";
};

class Unmatched extends Error {
  readonly problem: MatchProblem;
  constructor(problem: MatchProblem) {
    super(problem.code);
    this.problem = problem;
  }
}

/** The kinds of data an answer may have, by the function of Drizzle, and how a new column is written. */
const KINDS: Record<string, { type: NewColumnType; accepts: readonly string[] }> = {
  text: { type: "string", accepts: ["text", "varchar", "char"] },
  varchar: { type: "string", accepts: ["text", "varchar", "char"] },
  integer: { type: "int", accepts: ["integer", "smallint", "serial", "smallserial"] },
  numeric: { type: "decimal", accepts: ["numeric"] },
  doublePrecision: { type: "number", accepts: ["doublePrecision", "real"] },
  boolean: { type: "boolean", accepts: ["boolean"] },
  uuid: { type: "uuid", accepts: ["uuid"] },
  date: { type: "date", accepts: ["date"] },
  timestamp: { type: "datetime", accepts: ["timestamp"] },
};

/** The type of a column that holds the identifiers of another: a serial fills itself, what points at it does not. */
const POINTED: Record<string, string> = {
  serial: "integer",
  smallserial: "smallint",
  bigserial: "bigint",
};
const pointed = (type: string) => POINTED[type] ?? type;
/** The texts hold each other's values whatever their length. */
const family = (type: string) => (KINDS.text!.accepts.includes(type) ? "text" : pointed(type));

/** The files of a project as the matches so far leave them, and its tables read from them. */
class Project {
  private readonly texts: Map<string, string>;
  readonly touched = new Set<string>();

  constructor(files: Iterable<readonly [string, string]>) {
    this.texts = new Map(files);
  }

  text(path: string) {
    return this.texts.get(path);
  }

  write(path: string, text: string) {
    if (this.texts.get(path) === text) return;
    this.texts.set(path, text);
    this.touched.add(path);
  }

  /** The tables it can match, those of `packages/db`: an extension keeps its own to itself. */
  tables(): (IndexedTable & { place: number; name: string; declaredAs: string })[] {
    return [...this.texts].flatMap(([path, text]) =>
      /^packages\/db\/src\/(?!kept\/).+\.table\.ts$/.test(path)
        ? readFile(path, text)
            .elements.filter((element): element is IndexedTable => element.kind === "table")
            .flatMap((table, place) =>
              table.name === undefined || table.declaredAs === undefined
                ? []
                : [{ ...table, place, name: table.name, declaredAs: table.declaredAs }],
            )
        : [],
    );
  }

  byName(name: string) {
    return this.tables().find((table) => table.name === name);
  }

  types() {
    const text = this.texts.get(TABLE_TYPES_PATH);
    return text === undefined ? [] : readTableTypes(text);
  }

  edit(path: string, edit: TableEdit) {
    const [text] = edited(path, this.texts.get(path)!, (writer) => editTable(writer, edit));
    this.write(path, text);
  }
}

/** The table a type has in the project, by what `table-types.ts` imports. */
const typedTableIn = (project: Project, typed: TypedTable) =>
  project
    .tables()
    .find((table) => table.declaredAs === typed.table && tableImport(table.path) === typed.from);

/** The table given the type, made when that is asked. */
function tableFor(project: Project, match: TypeMatch) {
  if ("create" in match.table) {
    const name = match.table.create;
    const schema = { path: SCHEMA_PATH, text: project.text(SCHEMA_PATH) ?? "" };
    const taken = project.byName(name) ?? project.text(tablePathOf(name));
    const made: Creation =
      taken === undefined
        ? createTable({ name, columns: [] }, schema)
        : { refused: `The project has a table ${name}` };
    if ("refused" in made) {
      throw new Unmatched({ code: "tableNotCreated", table: name, reason: made.refused });
    }
    for (const { path, text } of made.files) project.write(path, text);
    return project.byName(name)!;
  }
  const { name } = match.table;
  const found = project.byName(name);
  if (!found) throw new Unmatched({ code: "tableGone", table: name });
  return found;
}

/** The identifier of the table: the column said, else its key; a foreign key needs one value a row. */
function identifierOf(table: IndexedTable & { name: string }, asked: string | undefined) {
  const column = table.columns.find((each) =>
    asked === undefined ? each.primaryKey : each.name === asked,
  );
  if (!column || !(column.primaryKey || (column.unique && !column.ignoreCase))) {
    throw new Unmatched({ code: "tableIdentifier", table: table.name });
  }
  return column;
}

/** The tables given a type by this change, by their type: the links of one may point at another. */
type Given = Map<string, { table: string; id: string }>;

/** The table a link points at, with the column of its identifier. */
function targetOf(project: Project, type: string, given: Given) {
  const now = given.get(type);
  if (now) {
    const table = project.byName(now.table);
    const id = table?.columns.find((column) => column.name === now.id);
    return table && id ? { table, id } : undefined;
  }
  const typed = project.types()?.find((each) => each.type === type);
  const table = typed && typedTableIn(project, typed);
  const id = table?.columns.find((column) => column.name === typed?.id);
  return table && id ? { table, id } : undefined;
}

/** Whether the foreign keys of `from` lead to `to`, by however many tables. */
function leadsTo(project: Project, from: string, to: string) {
  const tables = project.tables();
  const seen = new Set<string>();
  const next = [from];
  for (let name = next.pop(); name !== undefined; name = next.pop()) {
    if (name === to) return true;
    if (seen.has(name)) continue;
    seen.add(name);
    const table = tables.find((each) => each.declaredAs === name);
    next.push(...(table?.columns ?? []).flatMap(({ references }) => references?.table ?? []));
  }
  return false;
}

/** Whether a column of the project holds what is asked. */
function holds(column: TableColumn, asked: AskedColumn, id: TableColumn | undefined) {
  if (column.array) return false;
  if (asked.kind === "link") return id !== undefined && family(column.type) === family(id.type);
  // `mode` changes what the code reads: a text for a date, a number for an amount.
  return KINDS[asked.kind]?.accepts.includes(column.type) === true && column.mode === undefined;
}

function newColumn(
  project: Project,
  table: IndexedTable & { place: number; name: string; declaredAs: string },
  name: string,
  asked: AskedColumn,
  target: ReturnType<typeof targetOf>,
) {
  const refused = (reason: string) =>
    new Unmatched({ code: "columnNotAdded", column: name, table: table.name, reason });
  // Optional whatever is asked: the rows the table has already would refuse the migration.
  const column: NewColumn = { name, type: "string", optional: true };
  if (asked.kind === "link") {
    const references =
      target && target.id.name === "id" ? tableReferenceOf(target.table) : undefined;
    if (!references) throw refused("write it in the code, with its foreign key");
    const loops = leadsTo(project, references.declaredAs, table.declaredAs);
    column.type = "relation";
    column.references = loops ? { ...references, loops } : references;
    column.onDelete = "set null";
  } else column.type = KINDS[asked.kind]!.type;
  if (asked.unique) column.unique = true;
  if (asked.ignoreCase) column.ignoreCase = true;
  if (!isSqlName(name)) throw refused("a name is made of lowercase letters, digits and _");
  try {
    project.edit(table.path, { kind: "column-add", table: table.place, column });
  } catch (error) {
    if (error instanceof Refusal) throw refused(error.message);
    throw error;
  }
}

/** Makes a column that names one row unique, as the extension asks to find it by. */
function makeUnique(
  project: Project,
  table: IndexedTable & { place: number },
  column: TableColumn,
  asked: AskedColumn,
) {
  if (!asked.unique || column.primaryKey) return;
  if (asked.ignoreCase) {
    if (column.unique && column.ignoreCase) return;
    // Beside the uniqueness it may have, which the code of the project may rely on (`onConflict`).
    const index = { kind: "unique" as const, columns: [column.name], ignoreCase: true };
    const has = (table.indexes ?? []).some(
      (each) => each.ignoreCase && each.columns.join() === column.name && each.kind === "unique",
    );
    if (!has) project.edit(table.path, { kind: "index-add", table: table.place, index });
  } else if (!column.unique || column.ignoreCase) {
    const edit = { table: table.place, column: column.name, unique: true };
    if (column.ignoreCase) {
      project.edit(table.path, {
        kind: "index-add",
        table: table.place,
        index: { kind: "unique", columns: [column.name] },
      });
    } else project.edit(table.path, { kind: "column-unique", ...edit });
  }
}

/** The table of a match and its identifier, once it is known to take the type. */
function tableOf(project: Project, asked: TypeMatch) {
  const types = project.types();
  if (!types) throw new Unmatched({ code: "typesUnread", path: TABLE_TYPES_PATH });
  const table = tableFor(project, asked);
  const same = (typed: TypedTable) => typed.type === asked.type && typed.table === table.declaredAs;
  const before = types.find(same);
  const other = types.find((typed) => typed.type === asked.type && !same(typed));
  if (asked.unique && other) {
    const taken = typedTableIn(project, other)?.name ?? other.table;
    throw new Unmatched({ code: "typeTaken", type: asked.label, table: taken });
  }
  const id = identifierOf(table, asked.id ?? before?.id);
  for (const name of asked.name ?? []) {
    if (!table.columns.some((column) => column.name === name)) {
      throw new Unmatched({ code: "columnGone", column: name, table: table.name });
    }
  }
  return { asked, table, before, id };
}

function match(
  project: Project,
  { asked, table, before, id }: ReturnType<typeof tableOf>,
  given: Given,
) {
  const columns: TypedTable["columns"] = {};
  for (const { extension, columns: needs, answers } of asked.asked) {
    const own: Record<string, string> = {};
    for (const need of needs) {
      const now = project.byName(table.name)!;
      const kept = before?.columns[extension]?.[need.name];
      const answer = need.name in answers ? answers[need.name] : kept && { column: kept };
      if (!answer) {
        if (need.optional) continue;
        throw new Unmatched({ code: "columnUnmatched", asked: need.label, table: table.name });
      }
      const type = need.to === USERS_TYPE ? USERS_TYPE : `${extension}:${need.to}`;
      const target =
        need.kind !== "link"
          ? undefined
          : need.to === "self"
            ? { table: now, id }
            : targetOf(project, type, given);
      if ("create" in answer) {
        newColumn(project, now, answer.create, need, target);
        own[need.name] = answer.create;
        continue;
      }
      const column = now.columns.find((each) => each.name === answer.column);
      if (!column) {
        throw new Unmatched({ code: "columnGone", column: answer.column, table: table.name });
      }
      if (!holds(column, need, target?.id)) {
        const kind = need.kind === "link" ? (target?.id.type ?? "link") : need.kind;
        throw new Unmatched({
          code: "columnKind",
          column: column.name,
          type: column.type,
          asked: need.label,
          kind: pointed(kind),
        });
      }
      makeUnique(project, now, column, need);
      own[need.name] = column.name;
    }
    columns[extension] = own;
  }
  const text = withTypedTable(project.text(TABLE_TYPES_PATH), {
    type: asked.type,
    table: table.declaredAs,
    from: tableImport(table.path),
    id: id.name,
    name: [...(asked.name ?? [])],
    columns,
  });
  if (text === undefined) throw new Unmatched({ code: "typesUnread", path: TABLE_TYPES_PATH });
  project.write(TABLE_TYPES_PATH, text);
}

/**
 * What matching tables writes, from the files of `packages/db/src` given by their path: the types, the
 * columns and the tables that are missing. All or nothing: every reason it cannot is given.
 */
export function matchTables(
  files: Iterable<readonly [string, string]>,
  matches: readonly TypeMatch[],
): { files: WrittenFile[]; problems: MatchProblem[] } {
  const before = new Map(files);
  const project = new Project(before);
  const problems: MatchProblem[] = [];
  const attempt = <T>(run: () => T) => {
    try {
      return run();
    } catch (error) {
      if (!(error instanceof Unmatched)) throw error;
      problems.push(error.problem);
      return undefined;
    }
  };
  // Every table first: the links of each may point at another, in both directions.
  const placed = matches.flatMap((each) => attempt(() => tableOf(project, each)) ?? []);
  if (problems.length > 0) return { files: [], problems };
  const given: Given = new Map(
    placed.map(({ asked, table, id }) => [asked.type, { table: table.name, id: id.name }]),
  );
  for (const each of placed) attempt(() => match(project, each, given));
  if (problems.length > 0) return { files: [], problems };
  // The runtime of the extensions reads it, even with no table in it.
  if (project.text(TABLE_TYPES_PATH) === undefined) project.write(TABLE_TYPES_PATH, NO_TABLE_TYPES);
  return {
    files: [...project.touched].map((path) => ({
      path,
      text: project.text(path)!,
      added: !before.has(path),
    })),
    problems,
  };
}

/** A table that has a type, by its name in the database. */
export type TypedTableIn = TypedTable & { tableName: string; id: string };

/** The tables that have a type, from the files given; undefined when the types cannot be read. */
export function typedTablesIn(
  files: Iterable<readonly [string, string]>,
): TypedTableIn[] | undefined {
  const project = new Project(files);
  return project.types()?.flatMap((typed) => {
    const table = typedTableIn(project, typed);
    return table && typed.id !== undefined
      ? [{ ...typed, id: typed.id, tableName: table.name }]
      : [];
  });
}

const PG_CORE = "drizzle-orm/pg-core";
/** The column that points at an identifier of each type, as the code of a project writes it. */
const POINTERS: Record<string, { pg: string; call: string }> = {
  uuid: { pg: "uuid", call: "uuid()" },
  smallint: { pg: "smallint", call: "smallint()" },
  integer: { pg: "integer", call: "integer()" },
  bigint: { pg: "bigint", call: 'bigint({ mode: "bigint" })' },
  text: { pg: "text", call: "text()" },
};

/**
 * A table of an extension kept after it goes, with the real foreign key in place of each
 * `people.link()`: the file it came from is gone. `types` says the type each name of the file is that
 * of (`people` is `users`). `path` is where it is kept. Undefined when a table it points at cannot be read.
 */
export function withRealLinks(
  path: string,
  text: string,
  types: Readonly<Record<string, string>>,
  files: Iterable<readonly [string, string]>,
): string | undefined {
  const project = new Project(files);
  let unread = false;
  const needed: { name: string; from: string }[] = [];
  const pg = new Set<string>();
  let ranges: { from: number; to: number }[] = [];
  const written = edited(path, text, (writer) => {
    const { source } = writer;
    const calls = findAll(source.top, (node) => node.name === "CallExpression");
    ranges = calls.flatMap((call) => {
      const [local = "", method, ...more] = source.path(calleeOf(call)) ?? [];
      const type = types[local];
      if (type === undefined || method !== "link" || more.length > 0) return [];
      const typed = project.types()?.find((each) => each.type === type);
      const table = typed && typedTableIn(project, typed);
      const id = table?.columns.find((column) => column.name === typed?.id);
      const written = id && (pointerOf(id) ?? undefined);
      if (!table || !id || !written) {
        unread = true;
        return [];
      }
      const said = source.string(source.properties(argumentsOf(call)[0]).get("onDelete"));
      const onDelete = said === "set null" ? said : "cascade";
      pg.add(written.pg);
      const folder = path.slice(0, path.lastIndexOf("/"));
      needed.push({
        name: table.declaredAs,
        from: relativeTo(folder, table.path.replace(SCRIPT, "")),
      });
      writer.change(
        call.from,
        call.to,
        `${written.call}.references(() => ${table.declaredAs}.${id.name}, { onDelete: ${quoted(onDelete)} })`,
      );
      return [{ from: call.from, to: call.to }];
    });
    syncImports(writer, ranges, [...pg], PG_CORE);
  });
  if (unread) return undefined;
  let [next] = written;
  for (const { name, from } of needed) {
    [next] = edited(path, next, (writer) => ensureImport(writer, name, from));
  }
  return next;
}

function pointerOf(id: TableColumn) {
  const { length } = id.size ?? {};
  if ((id.type === "varchar" || id.type === "char") && length !== undefined) {
    return { pg: id.type, call: `${id.type}({ length: ${length} })` };
  }
  return POINTERS[id.type === "varchar" ? "text" : pointed(id.type)];
}
