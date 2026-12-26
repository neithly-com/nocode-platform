import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { type AskedColumn, matchTables, type TypeMatch, withRealLinks } from "./match-tables";
import { readTableTypes, TABLE_TYPES_PATH } from "./table-types";

const SCHEMA = "packages/db/src/schema.ts";
const CLIENTS = "packages/db/src/tables/clients.table.ts";
const TEAMS = "packages/db/src/tables/teams.table.ts";

const files = (): [string, string][] => [
  [SCHEMA, `export * from "./tables/clients.table";\nexport * from "./tables/teams.table";\n`],
  [
    CLIENTS,
    `import { boolean, integer, snakeCase, text, timestamp, uuid, varchar } from "drizzle-orm/pg-core";

export const clientsTable = snakeCase.table("clients", {
  id: uuid().primaryKey().defaultRandom(),
  // The address of the invoices.
  courriel: varchar({ length: 200 }).notNull(),
  pseudo: text().unique(),
  bloque: boolean().notNull().default(false),
  points: integer(),
  noms: text().array(),
  vu: timestamp({ mode: "string" }),
  equipe: integer(),
});
`,
  ],
  [
    TEAMS,
    `import { serial, snakeCase, text } from "drizzle-orm/pg-core";

export const teamsTable = snakeCase.table("teams", {
  id: serial().primaryKey(),
  libelle: text().notNull(),
});
`,
  ],
];

const ask = (name: string, kind: string, more: Partial<AskedColumn> = {}): AskedColumn => ({
  name,
  label: name,
  kind,
  ...more,
});
const people = (
  columns: AskedColumn[],
  answers: TypeMatch["asked"][number]["answers"],
  more: Partial<TypeMatch> = {},
): TypeMatch => ({
  type: "users",
  label: "Users",
  unique: true,
  table: { name: "clients" },
  asked: [{ extension: "acme--login", columns, answers }],
  ...more,
});
const written = (result: ReturnType<typeof matchTables>, path: string) =>
  result.files.find((file) => file.path === path)?.text;

describe("tables matched to what an extension asks", () => {
  it("writes the types alone when the columns are there", () => {
    const result = matchTables(files(), [
      people([ask("blocked", "boolean")], { blocked: { column: "bloque" } }, { name: ["pseudo"] }),
    ]);
    expect(result.problems).toEqual([]);
    expect(result.files.map(({ path, added }) => [path, added])).toEqual([
      [TABLE_TYPES_PATH, true],
    ]);
    expect(readTableTypes(result.files[0]!.text)).toEqual([
      {
        type: "users",
        table: "clientsTable",
        from: "./tables/clients.table",
        id: "id",
        name: ["pseudo"],
        columns: { "acme--login": { blocked: "bloque" } },
      },
    ]);
  });

  it("adds a missing column, optional even when the extension requires it", () => {
    const result = matchTables(files(), [
      people([ask("phone", "text")], { phone: { create: "telephone" } }),
    ]);
    const table = written(result, CLIENTS)!;
    expect(table).toMatch(/telephone: text\(\)/);
    expect(table).not.toMatch(/telephone:.*notNull/);
    expect(table).toContain("// The address of the invoices.");
  });

  it("makes a column found by unique, whatever its case when that is asked", () => {
    const plain = matchTables(files(), [
      people([ask("email", "text", { unique: true })], { email: { column: "courriel" } }),
    ]);
    expect(written(plain, CLIENTS)).toMatch(/courriel: varchar\(\{ length: 200 \}\).*\.unique\(\)/);

    const any = matchTables(files(), [
      people([ask("login", "text", { unique: true, ignoreCase: true })], {
        login: { column: "pseudo" },
      }),
    ]);
    // The uniqueness it had stays: an `onConflict` of the project may rely on it.
    expect(written(any, CLIENTS)).toContain("pseudo: text().unique()");
    expect(written(any, CLIENTS)).toMatch(/uniqueIndex\(.*lower/s);
    const again = matchTables(
      files().map(([path, text]) => [path, written(any, path) ?? text] as const),
      [
        people([ask("login", "text", { unique: true, ignoreCase: true })], {
          login: { column: "pseudo" },
        }),
      ],
    );
    expect(written(again, CLIENTS)).toBeUndefined();
  });

  it("creates the table of a type, and links the people to it", () => {
    const result = matchTables(files(), [
      people([ask("group", "link", { to: "groups", optional: true })], {}),
      {
        type: "acme--login:groups",
        label: "Groups",
        unique: false,
        table: { create: "groups" },
        asked: [
          {
            extension: "acme--login",
            columns: [ask("name", "text"), ask("parent", "link", { to: "self", optional: true })],
            answers: { name: { create: "name" }, parent: { create: "parent_id" } },
          },
        ],
      },
    ]);
    expect(result.problems).toEqual([]);
    const path = "packages/db/src/tables/groups.table.ts";
    expect(written(result, path)).toMatch(/onDelete: "set null"/);
    expect(written(result, path)).not.toContain('from "./groups.table"');
    expect(written(result, path)).toContain("(): AnyPgColumn => groupsTable.id");
    expect(written(result, path)).toContain("type AnyPgColumn");
    expect(written(result, SCHEMA)).toContain("groups.table");

    const linked = matchTables(
      [
        ...files().filter(([path]) => !result.files.some((file) => file.path === path)),
        ...result.files.map(({ path, text }) => [path, text] as const),
      ],
      [
        people([ask("group", "link", { to: "groups", optional: true })], {
          group: { create: "group_id" },
        }),
      ],
    );
    expect(linked.problems).toEqual([]);
    expect(written(linked, CLIENTS)).toContain("groupsTable.id");
  });

  it("links the people to a type matched in the same change", () => {
    const result = matchTables(files(), [
      people([ask("group", "link", { to: "groups" })], { group: { column: "equipe" } }),
      {
        type: "acme--login:groups",
        label: "Groups",
        unique: false,
        table: { name: "teams" },
        asked: [
          {
            extension: "acme--login",
            columns: [ask("name", "text")],
            answers: { name: { column: "libelle" } },
          },
        ],
      },
    ]);
    expect(result.problems).toEqual([]);
    expect(readTableTypes(written(result, TABLE_TYPES_PATH)!)![0]!.columns).toEqual({
      "acme--login": { group: "equipe" },
    });
  });

  it("types the links of two tables that point at each other", () => {
    const result = matchTables(files(), [
      people([ask("group", "link", { to: "groups" })], { group: { create: "group_id" } }),
      {
        type: "acme--login:groups",
        label: "Groups",
        unique: false,
        table: { create: "groups" },
        asked: [
          {
            extension: "acme--login",
            columns: [ask("owner", "link", { to: "users" })],
            answers: { owner: { create: "owner_id" } },
          },
        ],
      },
    ]);
    expect(result.problems).toEqual([]);
    expect(written(result, CLIENTS)).toContain("=> groupsTable.id");
    // One of the two is enough for TypeScript to know both.
    expect(written(result, "packages/db/src/tables/groups.table.ts")).toContain(
      "(): AnyPgColumn => clientsTable.id",
    );
  });

  it("keeps what is matched already without it being said again", () => {
    const first = matchTables(files(), [
      people([ask("blocked", "boolean")], { blocked: { column: "bloque" } }, { name: ["pseudo"] }),
    ]);
    const then = matchTables(
      [...files(), [TABLE_TYPES_PATH, first.files[0]!.text]],
      [
        people([ask("blocked", "boolean"), ask("points", "integer")], {
          points: { column: "points" },
        }),
      ],
    );
    expect(readTableTypes(then.files[0]!.text)![0]).toMatchObject({
      name: ["pseudo"],
      columns: { "acme--login": { blocked: "bloque", points: "points" } },
    });
  });

  it("writes nothing and says each reason when a column does not fit", () => {
    const refused = (asked: AskedColumn, answers: TypeMatch["asked"][number]["answers"]) => {
      const result = matchTables(files(), [people([asked], answers)]);
      expect(result.files).toEqual([]);
      return result.problems.map(({ code }) => code);
    };
    expect(refused(ask("phone", "text"), {})).toEqual(["columnUnmatched"]);
    expect(refused(ask("phone", "text"), { phone: null })).toEqual(["columnUnmatched"]);
    expect(refused(ask("phone", "text"), { phone: { column: "gone" } })).toEqual(["columnGone"]);
    expect(refused(ask("phone", "text"), { phone: { column: "points" } })).toEqual(["columnKind"]);
    expect(refused(ask("phone", "text"), { phone: { column: "noms" } })).toEqual(["columnKind"]);
    expect(refused(ask("seen", "timestamp"), { seen: { column: "vu" } })).toEqual(["columnKind"]);
    expect(refused(ask("phone", "text"), { phone: { create: "pseudo" } })).toEqual([
      "columnNotAdded",
    ]);
    expect(refused(ask("phone", "text"), { phone: { create: "a b" } })).toEqual(["columnNotAdded"]);
  });

  it("refuses a table that cannot take the type", () => {
    const codes = (match: Partial<TypeMatch>, more: [string, string][] = []) =>
      matchTables([...files(), ...more], [people([], {}, match)]).problems.map(({ code }) => code);
    expect(codes({ table: { name: "gone" } })).toEqual(["tableGone"]);
    expect(codes({ table: { create: "clients" } })).toEqual(["tableNotCreated"]);
    expect(codes({ id: "courriel" })).toEqual(["tableIdentifier"]);
    expect(codes({ name: ["gone"] })).toEqual(["columnGone"]);
    expect(codes({}, [[TABLE_TYPES_PATH, "export const types = make();"]])).toEqual([
      "typesUnread",
    ]);
    const first = matchTables(files(), [people([], {})]).files[0]!.text;
    expect(codes({ table: { name: "teams" } }, [[TABLE_TYPES_PATH, first]])).toEqual(["typeTaken"]);
  });
});

describe("the project check-project runs", () => {
  const written = (name: string) =>
    readFileSync(
      new URL(`../../generator/fixtures/witness-tables/project/${name}`, import.meta.url),
      "utf8",
    );
  /** As the formatter of a project leaves it or not: on one line, with no comma before a bracket. */
  const flat = (text: string | undefined) =>
    text?.replaceAll(/\s+/g, "").replaceAll(/,(?=[)}\]])/g, "");

  it("has its tables matched as the tool writes it", () => {
    const before = written("clients.table.ts")
      .replace(/,\s*\(table\) => \[.*?\],\s*\)/s, ")")
      .replace('import { sql } from "drizzle-orm";\n', "")
      .replace(", uniqueIndex", "");
    const result = matchTables(
      [
        [SCHEMA, ""],
        [CLIENTS, before],
        [TEAMS, written("teams.table.ts")],
      ],
      [
        {
          type: "users",
          label: "Users",
          unique: true,
          table: { name: "clients" },
          name: ["prenom", "nom"],
          asked: [
            {
              extension: "nocode--teams",
              columns: [
                ask("email", "text", { unique: true, ignoreCase: true }),
                ask("blocked", "boolean", { optional: true }),
              ],
              answers: { email: { column: "courriel" } },
            },
          ],
        },
        {
          type: "nocode--teams:groups",
          label: "Groups",
          unique: true,
          table: { name: "teams" },
          asked: [
            {
              extension: "nocode--teams",
              columns: [ask("label", "text")],
              answers: { label: { column: "libelle" } },
            },
          ],
        },
      ],
    );
    expect(result.problems).toEqual([]);
    const of = (path: string) => result.files.find((file) => file.path === path)?.text;
    expect(flat(of(TABLE_TYPES_PATH))).toBe(flat(written("table-types.ts")));
    expect(flat(of(CLIENTS))).toBe(flat(written("clients.table.ts")));
  });
});

describe("a table kept after its extension", () => {
  const PATH = "packages/db/src/kept/acme--login/sessions.table.ts";
  const text = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

import { people } from "./people.people";

export const sessionsTable = snakeCase.table("acme_sessions", {
  id: uuid().primaryKey(),
  person: people.link({ onDelete: "cascade" }).notNull(),
  token: text().notNull(),
});
`;

  it("points at the table of the project with a real foreign key", () => {
    const types = matchTables(files(), [people([], {})]).files[0]!.text;
    const kept = withRealLinks(PATH, text, { people: "users" }, [
      ...files(),
      [TABLE_TYPES_PATH, types],
    ])!;
    expect(kept).toContain(
      'person: uuid().references(() => clientsTable.id, { onDelete: "cascade" }).notNull()',
    );
    expect(kept).toContain('import { clientsTable } from "../../tables/clients.table";');
    expect(kept).not.toContain("people");
  });

  it("is not written when the table it points at has no type any more", () => {
    expect(withRealLinks(PATH, text, { people: "users" }, files())).toBeUndefined();
  });
});
