// The columns of a table as its form view changes them (gardening test of 2026-12-14, J3): one
// added as « Nouvelle table » writes it, before the date of the table, its imports with it; made
// optional or required; taken off, with the imports nothing else reads. The key stays to the code.
import { describe, expect, it } from "vitest";

import type { NewColumnType, TableReference } from "./create-elements";
import { createTable, SCHEMA_PATH } from "./create-elements";
import { applyChanges, type Edit, editWorkflow } from "./edit";
import { readFile } from "./read-file";
import type { IndexedTable } from "./types";

const PATH = "packages/db/src/tables/chantiers.table.ts";

// As « Nouvelle table » writes it.
const chantiers = `import { sql } from "drizzle-orm";
import { snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
  adresse: text(),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`;

const clients: TableReference = {
  name: "clients",
  declaredAs: "clientsTable",
  path: "packages/db/src/tables/clients.table.ts",
  key: "uuid",
};

/** The text once the edit is made; refused, why. */
function edited(text: string, edit: Edit) {
  const result = editWorkflow(PATH, text, edit);
  if ("refused" in result) throw new Error(result.refused);
  const after = applyChanges(text, result.changes);
  expect(readFile(PATH, after).problems).toEqual([]);
  return after;
}

const refusal = (text: string, edit: Edit) => {
  const result = editWorkflow(PATH, text, edit);
  return "refused" in result ? result.refused : undefined;
};

/** Where the definition of a column starts, as the index gives it. */
function at(text: string, name: string) {
  const [table] = readFile(PATH, text).elements as IndexedTable[];
  const column = table?.columns.find((each) => each.name === name);
  if (!column) throw new Error(`No column ${name}`);
  return column.at.from;
}

describe("a column added", () => {
  it("goes before the date of the table, the functions it calls imported in their order", () => {
    expect(
      edited(chantiers, {
        kind: "column-add",
        table: 0,
        column: { name: "montant", type: "decimal" },
      }),
    ).toBe(`import { sql } from "drizzle-orm";
import { numeric, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
  adresse: text(),
  montant: numeric({ precision: 12, scale: 2 }).notNull(),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`);
  });

  it("writes a list of choices after the imports, and a relation with the import of its table", () => {
    const withList = edited(chantiers, {
      kind: "column-add",
      table: 0,
      column: { name: "statut", type: "enum", values: ["prévu", "fait"], default: "prévu" },
    });
    const both = edited(withList, {
      kind: "column-add",
      table: 0,
      column: { name: "client_id", type: "relation", optional: true, references: clients },
    });
    expect(both).toBe(`import { sql } from "drizzle-orm";
import { pgEnum, snakeCase, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { clientsTable } from "./clients.table";

export const chantiersStatutEnum = pgEnum("chantiers_statut", ["prévu", "fait"]);

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  nom: text().notNull(),
  adresse: text(),
  statut: chantiersStatutEnum().notNull().default("prévu"),
  client_id: uuid().references(() => clientsTable.id),
  created_at: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
`);
    // The index reads them back: the list, the relation.
    const [table] = readFile(PATH, both).elements as IndexedTable[];
    expect(table?.columns.find((column) => column.name === "statut")?.values).toEqual([
      "prévu",
      "fait",
    ]);
    expect(table?.columns.find((column) => column.name === "client_id")?.references).toEqual({
      table: "clientsTable",
      column: "id",
    });
  });

  it("goes last in a table with no date, on its line when it is written on one", () => {
    const oneLine = `import { integer, snakeCase, text } from "drizzle-orm/pg-core";

export const tagsTable = snakeCase.table("tags", { id: integer().primaryKey(), nom: text() });
`;
    expect(
      edited(oneLine, {
        kind: "column-add",
        table: 0,
        column: { name: "actif", type: "boolean", default: true },
      }),
    ).toContain(
      'snakeCase.table("tags", { id: integer().primaryKey(), nom: text(), actif: boolean().notNull().default(true) });',
    );
    const noComma = `import { integer, snakeCase } from "drizzle-orm/pg-core";

export const tagsTable = snakeCase.table("tags", {
  id: integer().primaryKey()
});
`;
    expect(
      edited(noComma, { kind: "column-add", table: 0, column: { name: "nom", type: "string" } }),
    ).toContain(`{
  id: integer().primaryKey(),
  nom: text().notNull(),
});`);
  });

  it("says what stops it, and writes nothing", () => {
    const add = (column: Extract<Edit, { kind: "column-add" }>["column"], table = 0) =>
      refusal(chantiers, { kind: "column-add", table, column });
    expect(add({ name: "nom", type: "string" })).toBe("The table already has its column nom.");
    expect(add({ name: "Nom", type: "string" })).toBe(
      "The name of the column Nom is written in lowercase letters, digits and _, without a digit at the start.",
    );
    expect(add({ name: "statut", type: "enum", values: [] })).toBe(
      "The list of choices statut has no value.",
    );
    expect(add({ name: "client_id", type: "relation" })).toBe(
      "The relation client_id does not say to which table.",
    );
    expect(add({ name: "nom2", type: "string" }, 1)).toBe(
      "This table is no longer in the file: read it again.",
    );
    const declared = `${chantiers}\nexport const chantiersStatutEnum = 1;\n`;
    expect(
      refusal(declared, {
        kind: "column-add",
        table: 0,
        column: { name: "statut", type: "enum", values: ["a"] },
      }),
    ).toBe("The file already declares chantiersStatutEnum.");
  });

  it("numbers the tables of a file as the index does, one not written as a literal too", () => {
    const two = chantiers.replace(
      "export const chantiersTable",
      "export const archivesTable = snakeCase.table(ARCHIVES, archiveColumns);\n\nexport const chantiersTable",
    );
    const tables = readFile(PATH, two).elements as IndexedTable[];
    expect(tables.map((table) => table.declaredAs)).toEqual(["archivesTable", "chantiersTable"]);
    expect(
      refusal(two, { kind: "column-add", table: 0, column: { name: "note", type: "string" } }),
    ).toBe("This table is not written as the form writes it: add the column in the Code view.");
    expect(
      edited(two, { kind: "column-add", table: 1, column: { name: "note", type: "string" } }),
    ).toContain("  note: text().notNull(),\n  created_at");
  });
});

describe("a column made optional or required", () => {
  it("loses its .notNull(), on its line or on another, or gets one at the end of its chain", () => {
    const optional = edited(chantiers, {
      kind: "column-optional",
      at: at(chantiers, "nom"),
      optional: true,
    });
    expect(optional).toContain("  nom: text(),\n");
    const required = edited(optional, {
      kind: "column-optional",
      at: at(optional, "adresse"),
      optional: false,
    });
    expect(required).toContain("  adresse: text().notNull(),\n");

    const lines = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const sitesTable = snakeCase.table("sites", {
  id: uuid().primaryKey(),
  nom: text()
    .notNull()
    .default("x"),
});
`;
    expect(
      edited(lines, { kind: "column-optional", at: at(lines, "nom"), optional: true }),
    ).toContain(
      `  nom: text()
    .default("x"),`,
    );
    // Already as asked: nothing to write.
    expect(
      editWorkflow(PATH, chantiers, {
        kind: "column-optional",
        at: at(chantiers, "nom"),
        optional: false,
      }),
    ).toEqual({ changes: [] });
  });

  it("leaves the key to the code", () => {
    expect(
      refusal(chantiers, { kind: "column-optional", at: at(chantiers, "id"), optional: true }),
    ).toBe("The key of the table is changed in the Code view.");
    expect(refusal(chantiers, { kind: "column-remove", at: at(chantiers, "id") })).toBe(
      "The key of the table is changed in the Code view.",
    );
    expect(refusal(chantiers, { kind: "column-optional", at: 1, optional: true })).toBe(
      "This column is no longer where the index read it: read the file again.",
    );
  });
});

// Read only in the form: « Par défaut » was changed in the code (gardening test of 2026-12-15, K9).
describe("the default of a column", () => {
  const table = `import { boolean, date, integer, numeric, pgEnum, snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const statutEnum = pgEnum("statut", ["prévu", "fait"]);

export const reservationsTable = snakeCase.table("reservations", {
  id: uuid().primaryKey(),
  note: text(),
  quantite: integer()
    .default(2)
    .notNull(),
  montant: numeric().notNull(),
  prix: numeric({ mode: "number" }).default(1.5),
  statut: statutEnum().notNull().default("prévu"),
  actif: boolean().notNull(),
  jour: date().defaultNow(),
  code: text().$defaultFn(() => "x"),
  rang: integer().default(sql\`1 + 1\`),
  chantier_id: uuid().references(() => chantiersTable.id),
});
`;
  const columnDefault = (column: string, value?: string | boolean) =>
    ({
      kind: "column-default",
      table: 0,
      column,
      ...(value === undefined ? {} : { default: value }),
    }) as const;
  const lineOf = (text: string, name: string) =>
    text.split("\n").find((line) => line.startsWith(`  ${name}:`));

  it("is written at the end of its chain, replaced where it is, or taken off (K9)", () => {
    expect(lineOf(edited(table, columnDefault("note", "à voir")), "note")).toBe(
      '  note: text().default("à voir"),',
    );
    expect(lineOf(edited(table, columnDefault("montant", "12,5")), "montant")).toBe(
      '  montant: numeric().notNull().default("12.5"),',
    );
    expect(lineOf(edited(table, columnDefault("prix", "2,5")), "prix")).toBe(
      '  prix: numeric({ mode: "number" }).default(2.5),',
    );
    expect(lineOf(edited(table, columnDefault("statut", "fait")), "statut")).toBe(
      '  statut: statutEnum().notNull().default("fait"),',
    );
    expect(lineOf(edited(table, columnDefault("actif", false)), "actif")).toBe(
      "  actif: boolean().notNull().default(false),",
    );
    expect(lineOf(edited(table, columnDefault("jour")), "jour")).toBe("  jour: date(),");
    expect(edited(table, columnDefault("quantite", "3"))).toContain(
      "  quantite: integer()\n    .default(3)\n    .notNull(),",
    );
    expect(edited(table, columnDefault("quantite"))).toContain(
      "  quantite: integer()\n    .notNull(),",
    );
    // Already as asked: nothing to write.
    expect(editWorkflow(PATH, table, columnDefault("note"))).toEqual({ changes: [] });
  });

  it("is refused when the column would not hold it, and left to the code when it is code (K9)", () => {
    expect(refusal(table, columnDefault("quantite", "beaucoup"))).toBe(
      "The default value of quantite, beaucoup, is not a whole number.",
    );
    expect(refusal(table, columnDefault("statut", "perdu"))).toBe(
      "The default value of statut, perdu, is not one of its values.",
    );
    for (const name of ["id", "code", "rang", "chantier_id"]) {
      expect(refusal(table, columnDefault(name, "1"))).toBe(
        `The default value of ${name} is changed in the Code view.`,
      );
    }
    expect(refusal(table, columnDefault("absente", "1"))).toBe(
      "The column absente is no longer in this table: read the file again.",
    );
  });
});

// Changing the type of a column in the form did nothing: there was no way to (#455).
describe("the type of a column", () => {
  const table = `import { sql } from "drizzle-orm";
import { date, integer, snakeCase, text, uuid } from "drizzle-orm/pg-core";

import { clientsTable } from "./clients.table";

export const reservationsTable = snakeCase.table("reservations", {
  id: uuid().primaryKey().default(sql\`uuidv7()\`),
  note: text().default("à voir"),
  quantite: integer()
    .default(3)
    .notNull(),
  jour: date().notNull().defaultNow(),
  client_id: uuid().notNull().references(() => clientsTable.id),
});
`;
  const typed = (column: string, type: NewColumnType, more: object = {}) =>
    ({ kind: "column-type", table: 0, column, type, ...more }) as const;
  const lineOf = (text: string, name: string) =>
    text.split("\n").find((line) => line.startsWith(`  ${name}:`));

  it("rewrites the values of a list of choices where its pgEnum is declared, the column kept", () => {
    const listed = `import { pgEnum, snakeCase, uuid } from "drizzle-orm/pg-core";

export const statutEnum = pgEnum("statut", ["prévu", "fait"]);

export const chantiersTable = snakeCase.table("chantiers", {
  id: uuid().primaryKey(),
  statut: statutEnum().notNull().default("prévu"),
});
`;
    const after = edited(listed, typed("statut", "enum", { values: ["prévu", "fait", "annulé"] }));
    expect(after).toContain(
      'export const statutEnum = pgEnum("statut", ["prévu", "fait", "annulé"]);',
    );
    expect(lineOf(after, "statut")).toBe('  statut: statutEnum().notNull().default("prévu"),');
    expect(after.match(/pgEnum\(/g)).toHaveLength(1);
  });

  it("starts its chain from the new function, its imports following, the rest kept", () => {
    const after = edited(table, typed("note", "int"));
    // « à voir » is no whole number: the default goes with the old type.
    expect(lineOf(after, "note")).toBe("  note: integer(),");
    expect(after).toContain(
      'import { date, integer, snakeCase, uuid } from "drizzle-orm/pg-core";',
    );

    const decimal = edited(table, typed("quantite", "decimal"));
    expect(decimal).toContain(
      '  quantite: numeric({ precision: 12, scale: 2 })\n    .default("3")\n    .notNull(),',
    );
    expect(decimal).toContain("{ date, numeric, snakeCase, text, uuid }");
    expect(lineOf(edited(table, typed("jour", "datetime")), "jour")).toBe(
      "  jour: timestamp({ withTimezone: true }).notNull().defaultNow(),",
    );
    // « Now » means nothing to a text: its default goes.
    expect(lineOf(edited(table, typed("jour", "string")), "jour")).toBe(
      "  jour: text().notNull(),",
    );
    // Read again, the index says the new type.
    const [read] = readFile(PATH, decimal).elements as IndexedTable[];
    expect(read?.columns.find((column) => column.name === "quantite")?.type).toBe("numeric");
  });

  it("declares a list of choices, and points at a table or no longer does", () => {
    const listed = edited(table, typed("note", "enum", { values: ["court", "long"] }));
    expect(listed).toContain(
      'export const reservationsNoteEnum = pgEnum("reservations_note", ["court", "long"]);',
    );
    expect(lineOf(listed, "note")).toBe("  note: reservationsNoteEnum(),");

    const unlinked = edited(table, typed("client_id", "string"));
    expect(lineOf(unlinked, "client_id")).toBe("  client_id: text().notNull(),");
    expect(unlinked).not.toContain("clientsTable");

    const linked = edited(table, typed("note", "relation", { references: clients }));
    expect(lineOf(linked, "note")).toBe("  note: uuid().references(() => clientsTable.id),");
  });

  it("is refused for the key, and for a list without values", () => {
    expect(refusal(table, typed("id", "int"))).toBe(
      refusal(table, { kind: "column-optional", at: at(table, "id"), optional: true }),
    );
    expect(refusal(table, typed("note", "enum", { values: [] }))).toBeDefined();
    expect(refusal(table, typed("absente", "int"))).toBe(
      "The column absente is no longer in this table: read the file again.",
    );
  });
});

describe("a column taken off", () => {
  it("goes with its line, and the imports nothing else reads", () => {
    const withAmount = edited(chantiers, {
      kind: "column-add",
      table: 0,
      column: { name: "montant", type: "decimal" },
    });
    expect(edited(withAmount, { kind: "column-remove", at: at(withAmount, "montant") })).toBe(
      chantiers,
    );
    // `text` is still read by `nom`.
    expect(edited(chantiers, { kind: "column-remove", at: at(chantiers, "adresse") })).toBe(
      chantiers.replace("  adresse: text(),\n", ""),
    );
  });

  it("goes from a table written on one line, the last one with the comma before it", () => {
    const oneLine = `import { integer, snakeCase, text } from "drizzle-orm/pg-core";

export const tagsTable = snakeCase.table("tags", { id: integer().primaryKey(), nom: text(), code: text() });
`;
    expect(edited(oneLine, { kind: "column-remove", at: at(oneLine, "nom") })).toContain(
      "{ id: integer().primaryKey(), code: text() }",
    );
    expect(edited(oneLine, { kind: "column-remove", at: at(oneLine, "code") })).toContain(
      "{ id: integer().primaryKey(), nom: text() }",
    );
  });

  it("leaves a list of the file, which other files may read", () => {
    const withList = edited(chantiers, {
      kind: "column-add",
      table: 0,
      column: { name: "statut", type: "enum", values: ["prévu"] },
    });
    const without = edited(withList, { kind: "column-remove", at: at(withList, "statut") });
    expect(without).toContain(
      'export const chantiersStatutEnum = pgEnum("chantiers_statut", ["prévu"]);',
    );
    expect(without).toContain("import { pgEnum, snakeCase, text, timestamp, uuid }");
  });
});

describe("a private column (#953, R52)", () => {
  const privateEdit = (text: string, privateColumn: boolean) =>
    edited(text, { kind: "column-private", table: 0, column: "adresse", private: privateColumn });

  it("wraps the column in privateColumn(…) and imports it beside the tables", () => {
    const text = privateEdit(chantiers, true);

    expect(text).toContain("  adresse: privateColumn(text()),");
    expect(text).toContain('import { privateColumn } from "../private-column";');
    const column = (readFile(PATH, text).elements[0] as IndexedTable).columns.find(
      (each) => each.name === "adresse",
    );
    expect(column?.private).toBe(true);
  });

  it("takes it off, and its import with it", () => {
    const text = privateEdit(privateEdit(chantiers, true), false);

    expect(text).not.toContain("privateColumn");
    expect(text).toContain("  adresse: text(),");
  });

  it("keeps the other edits of the column working under it", () => {
    const wrapped = privateEdit(chantiers, true);
    const text = edited(wrapped, {
      kind: "column-optional",
      at: at(wrapped, "adresse"),
      optional: false,
    });

    expect(text).toContain("adresse: privateColumn(text().notNull()),");
  });

  it("asks nothing of a column already as wanted", () => {
    expect(privateEdit(chantiers, false)).toBe(chantiers);
  });

  it("imports it from the SDK in the table of a module", () => {
    const path = "packages/neithly-com--basic-auth/src/users.table.ts";
    const result = editWorkflow(path, chantiers, {
      kind: "column-private",
      table: 0,
      column: "adresse",
      private: true,
    });
    if ("refused" in result) throw new Error(result.refused);

    expect(applyChanges(chantiers, result.changes)).toContain(
      'import { privateColumn } from "@repo/extension-sdk";',
    );
  });
});

// A column renamed where TypeScript does not answer (not installed, not responding): the key of
// its property alone, which is all a column added a moment ago has to rename.
describe("a column renamed in its file only", () => {
  it("changes the key of its property and nothing else", () => {
    const withNew = edited(chantiers, {
      kind: "column-add",
      table: 0,
      column: { name: "column_1", type: "string" },
    });
    expect(
      edited(withNew, { kind: "column-name", at: at(withNew, "column_1"), name: "location" }),
    ).toBe(withNew.replace("column_1:", "location:"));
  });

  it("refuses a name another column has, a name SQL cannot take, and the key", () => {
    expect(
      refusal(chantiers, { kind: "column-name", at: at(chantiers, "adresse"), name: "nom" }),
    ).toBe("The table already has its column nom.");
    expect(
      refusal(chantiers, { kind: "column-name", at: at(chantiers, "adresse"), name: "a b" }),
    ).toContain("a b");
    expect(refusal(chantiers, { kind: "column-name", at: at(chantiers, "id"), name: "uid" })).toBe(
      "The key of the table is changed in the Code view.",
    );
  });
});

describe("a relation and what a delete does", () => {
  const added = (more: object) =>
    edited(chantiers, {
      kind: "column-add",
      table: 0,
      column: { name: "client_id", type: "relation", references: clients, ...more },
    });

  it.each([
    [
      { onDelete: "cascade" as const },
      '.references(() => clientsTable.id, { onDelete: "cascade" })',
    ],
    [{ onDelete: "set null" as const, optional: true }, '{ onDelete: "set null" }'],
    [{ unique: true }, "uuid().notNull().unique().references(() => clientsTable.id),"],
  ])("writes %o in the column", (more, code) => {
    expect(added(more)).toContain(code);
  });

  it("points at its own table, typed, without importing it from itself", () => {
    const own = {
      name: "chantiers",
      declaredAs: "chantiersTable",
      path: PATH,
      key: "uuid" as const,
    };
    const text = added({ name: "parent_id", optional: true, references: own });
    expect(text).toContain("parent_id: uuid().references((): AnyPgColumn => chantiersTable.id),");
    expect(text).toContain("{ type AnyPgColumn, snakeCase,");
    expect(text).not.toContain("import { chantiersTable }");
  });

  it("changes what a delete does, the table it points at unchanged, and reads it back", () => {
    const text = added({ onDelete: "cascade" });
    const change = { kind: "column-type" as const, table: 0, column: "client_id" };
    const after = edited(text, { ...change, type: "relation", references: clients });
    expect(after).toContain("client_id: uuid().notNull().references(() => clientsTable.id),");
    const [table] = readFile(PATH, text).elements as IndexedTable[];
    expect(table!.columns.find((column) => column.name === "client_id")!.references).toEqual({
      table: "clientsTable",
      column: "id",
      onDelete: "cascade",
    });
  });

  it("keeps an optional column that a delete empties from being required", () => {
    const text = added({ onDelete: "set null", optional: true });
    expect(
      refusal(text, { kind: "column-optional", at: at(text, "client_id"), optional: false }),
    ).toContain("it stays optional");
  });

  it("keeps what the code says of a relation beside what a delete does", () => {
    const text = added({}).replace(
      "clientsTable.id)",
      'clientsTable.id, { onUpdate: "cascade", onDelete: "restrict" })',
    );
    const change = { kind: "column-type" as const, table: 0, column: "client_id" };
    const relation = { ...change, type: "relation" as const, references: clients };
    expect(edited(text, relation)).toContain('{ onUpdate: "cascade", onDelete: "restrict" })');
    expect(edited(text, { ...relation, onDelete: "cascade" })).toContain(
      '{ onDelete: "cascade", onUpdate: "cascade" })',
    );
  });

  it("refuses to empty a column that is required, when it is added or changed", () => {
    const column = { name: "client_id", type: "relation" as const, references: clients };
    expect(
      refusal(chantiers, {
        kind: "column-add",
        table: 0,
        column: { ...column, onDelete: "set null" },
      }),
    ).toContain("is required");
    expect(
      refusal(added({}), {
        kind: "column-type",
        table: 0,
        column: "client_id",
        type: "relation",
        references: clients,
        onDelete: "set null",
      }),
    ).toContain("is required");
  });
});

describe("a uniqueness that ignores letter case (#1173)", () => {
  const unique = (text: string, column: string, more: { unique?: boolean; ignoreCase?: boolean }) =>
    edited(text, {
      kind: "column-unique",
      table: 0,
      column,
      unique: true,
      ignoreCase: true,
      ...more,
    });
  const read = (text: string) => (readFile(PATH, text).elements as IndexedTable[])[0]!;
  const column = (text: string, name: string) =>
    read(text).columns.find((each) => each.name === name)!;
  const index = 'uniqueIndex("chantiers_nom_lower_unique").on(sql`lower(${table.nom})`),';

  it("writes an index on lower() of the column, and reads it back on the column", () => {
    const after = unique(chantiers, "nom", {});
    expect(after).toContain(index);
    expect(after).toContain("nom: text().notNull(),");
    expect(after).toMatch(/import \{[^}]*uniqueIndex[^}]*\} from "drizzle-orm\/pg-core";/);
    expect(column(after, "nom")).toMatchObject({ unique: true, ignoreCase: true });
    expect(read(after).indexes).toEqual([
      expect.objectContaining({ kind: "unique", ignoreCase: true, columns: ["nom"] }),
    ]);
    expect(unique(after, "nom", {})).toBe(after);
  });

  it("goes back to .unique() without it, and takes both off with the uniqueness", () => {
    const exact = unique(unique(chantiers, "nom", {}), "nom", { ignoreCase: false });
    expect(exact).toContain("nom: text().notNull().unique(),");
    expect(exact).not.toContain("uniqueIndex");
    expect(unique(unique(chantiers, "nom", {}), "nom", { unique: false })).toBe(chantiers);
    // From `.unique()`, it takes its place.
    expect(unique(exact, "nom", {})).toBe(unique(chantiers, "nom", {}));
  });

  it("refuses a column that is not a text, and a change of type while it holds", () => {
    expect(
      refusal(chantiers, {
        kind: "column-unique",
        table: 0,
        column: "created_at",
        unique: true,
        ignoreCase: true,
      }),
    ).toContain("is not one");
    expect(
      refusal(unique(chantiers, "nom", {}), {
        kind: "column-type",
        table: 0,
        column: "nom",
        type: "int",
      }),
    ).toContain("ignores letter case");
  });

  it("goes with its column when the column is removed", () => {
    const after = unique(chantiers, "nom", {});
    const removed = edited(after, { kind: "column-remove", at: at(after, "nom") });
    expect(removed).not.toContain("lower(");
    expect(removed).not.toContain("uniqueIndex");
    expect(removed).not.toContain("nom:");
  });

  it("is written over several columns, lower() on the texts only, then listed", () => {
    const after = edited(chantiers, {
      kind: "index-add",
      table: 0,
      index: { kind: "unique", columns: ["nom", "created_at"], ignoreCase: true },
    });
    expect(after).toContain(
      'uniqueIndex("chantiers_nom_created_at_lower_unique").on(sql`lower(${table.nom})`, table.created_at),',
    );
    expect(read(after).indexes).toEqual([
      expect.objectContaining({
        kind: "unique",
        ignoreCase: true,
        columns: ["nom", "created_at"],
      }),
    ]);
    expect(
      edited(after, { kind: "index-remove", table: 0, at: read(after).indexes![0]!.at.from }),
    ).toBe(chantiers);
    expect(
      refusal(chantiers, {
        kind: "index-add",
        table: 0,
        index: { kind: "unique", columns: ["created_at"], ignoreCase: true },
      }),
    ).toContain("at least one text column");
  });

  it("is not added twice over the same columns", () => {
    const index = { kind: "unique" as const, columns: ["nom"], ignoreCase: true };
    const after = edited(chantiers, { kind: "index-add", table: 0, index });
    expect(refusal(after, { kind: "index-add", table: 0, index })).toBe(
      "The table already has chantiers_nom_lower_unique.",
    );
  });

  it("is written in a new table", () => {
    const created = createTable(
      {
        name: "contacts",
        columns: [{ name: "email", type: "string", unique: true, ignoreCase: true }],
      },
      { path: SCHEMA_PATH, text: "" },
    );
    const source = "files" in created ? created.files[0]!.text : "";
    expect(source).toContain(
      'uniqueIndex("contacts_email_lower_unique").on(sql`lower(${table.email})`),',
    );
    expect(source).toContain("email: text().notNull(),");
    expect(column(source, "email")).toMatchObject({ unique: true, ignoreCase: true });
  });

  it("is written with a column added to a table, and refused on another type", () => {
    const column = { name: "courriel", type: "string" as const, unique: true, ignoreCase: true };
    const after = edited(chantiers, { kind: "column-add", table: 0, column });
    expect(after).toContain("courriel: text().notNull(),");
    expect(after).toContain(
      'uniqueIndex("chantiers_courriel_lower_unique").on(sql`lower(${table.courriel})`),',
    );
    expect(after).toMatch(/import \{[^}]*uniqueIndex[^}]*\} from "drizzle-orm\/pg-core";/);
    expect(
      refusal(chantiers, { kind: "column-add", table: 0, column: { ...column, type: "int" } }),
    ).toContain("is not one");
  });
});
