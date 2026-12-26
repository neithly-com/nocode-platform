import { describe, expect, it } from "vitest";

import { fixTableFile } from "#src/migrations/migration-fix-tables";

const PATH = "packages/db/src/tables/clients.table.ts";

const dev = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const clientsTable = snakeCase.table("clients", {
  id: uuid().primaryKey(),
  name: text().notNull(),
  price: text(),
});
`;

const branch = `import { integer, snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const clientsTable = snakeCase.table("clients", {
  id: uuid().primaryKey(),
  name: text().notNull(),
  price: integer().notNull(),
  phoneNumber: text().notNull(),
  city: text().notNull(),
});
`;

describe("the table files a fix changes", () => {
  it("makes a required column optional, and nothing else", () => {
    const text = fixTableFile(PATH, branch, dev, [
      { table: "clients", column: "phone_number", action: "optional" },
    ]);
    expect(text).toContain("phoneNumber: text(),");
    expect(text).toContain("city: text().notNull(),");
  });

  it("takes off a column that Dev never had", () => {
    const text = fixTableFile(PATH, branch, dev, [
      { table: "clients", column: "city", action: "undo" },
    ]);
    expect(text).not.toContain("city");
    expect(text).toContain("phoneNumber: text().notNull(),");
  });

  it("puts a column back as Dev had it, keeping the other changes of the file", () => {
    const text = fixTableFile(PATH, branch, dev, [
      { table: "clients", column: "price", action: "undo" },
    ]);
    expect(text).toContain("price: text(),");
    expect(text).toContain("city: text().notNull(),");
    // The only column that read `integer` is gone: its import goes, or the lint fails (#1433).
    expect(text).toContain('import { snakeCase, text, uuid } from "drizzle-orm/pg-core";');
  });

  it("imports again the type a column put back needs, which the file had dropped", () => {
    const handEdited = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const clientsTable = snakeCase.table("clients", {
  id: uuid().primaryKey(),
  price: text().notNull(),
});
`;
    const devWithInteger = `import { integer, snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const clientsTable = snakeCase.table("clients", {
  id: uuid().primaryKey(),
  price: integer(),
});
`;
    const text = fixTableFile(PATH, handEdited, devWithInteger, [
      { table: "clients", column: "price", action: "undo" },
    ]);
    expect(text).toContain("price: integer(),");
    expect(text).toContain('import { integer, snakeCase, uuid } from "drizzle-orm/pg-core";');
  });

  it("keeps an import the file left unused before the fix", () => {
    const unused = branch.replace("snakeCase, text", "snakeCase, text, boolean");
    const text = fixTableFile(PATH, unused, dev, [
      { table: "clients", column: "city", action: "undo" },
    ]);
    expect(text).toContain("boolean");
  });

  it("leaves a file alone when a fix names no column of it", () => {
    expect(
      fixTableFile(PATH, branch, dev, [{ table: "orders", column: "x", action: "undo" }]),
    ).toBe(branch);
  });

  // oxfmt refuses two blank lines in a row, so the checks of the project failed after the undo
  // of a foreign key (replay of 2026-12-23).
  it("leaves no double blank line when the undone column took its import with it", () => {
    const withReference = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

import { customersTable } from "#src/tables/customers.table";

export const ordersTable = snakeCase.table("orders", {
  id: uuid().primaryKey(),
  note: text(),
  customerId: uuid()
    .notNull()
    .references(() => customersTable.id),
});
`;
    const before = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const ordersTable = snakeCase.table("orders", {
  id: uuid().primaryKey(),
  note: text(),
});
`;
    const text = fixTableFile("packages/db/src/tables/orders.table.ts", withReference, before, [
      { table: "orders", column: "customer_id", action: "undo" },
    ]);
    expect(text).toBe(before);
  });
});

describe("the uniqueness that rows break, undone", () => {
  const people = (
    columns: string,
    extras = "",
  ) => `import { snakeCase, text, uniqueIndex, unique, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const peopleTable = snakeCase.table("people", {
  id: uuid().primaryKey(),
  ${columns}
}${extras});
`;
  const duplicate = (columns: string[], ignoreCase?: true) => ({
    kind: "duplicate" as const,
    migration: "packages/db/migrations/20261201_x/migration.sql",
    table: "people",
    column: columns.join(", "),
    columns,
    ...(ignoreCase ? { ignoreCase } : {}),
    tableRows: 10,
    rows: 4,
  });
  const undo = (columns: string[]) => ({
    table: "people",
    column: columns.join(", "),
    action: "undo" as const,
  });
  const path = "packages/db/src/tables/people.table.ts";

  it("takes the .unique() off a column Dev had without it", () => {
    const text = fixTableFile(
      path,
      people("email: text().unique(),\n  city: text(),"),
      people("email: text(),\n  city: text(),"),
      [undo(["email"])],
      [duplicate(["email"])],
    );
    expect(text).toContain("email: text(),");
    expect(text).toContain("city: text(),");
  });

  it("takes off the unique group over several columns, and no other index", () => {
    const text = fixTableFile(
      path,
      people(
        "city: text(),\n  code: text(),",
        ', (table) => [unique("people_city_code_unique").on(table.city, table.code)]',
      ),
      people("city: text(),\n  code: text(),"),
      [undo(["city", "code"])],
      [duplicate(["city", "code"])],
    );
    expect(text).not.toContain("people_city_code_unique");
    expect(text).toContain("code: text(),");
  });

  it("takes off both a .unique() and a lower() index over one column, refused as one choice", () => {
    const both = people(
      "email: text().unique(),",
      ', (table) => [uniqueIndex("people_email_lower_unique").on(sql`lower(${table.email})`)]',
    );
    const text = fixTableFile(
      path,
      both,
      people("email: text(),"),
      [undo(["email"])],
      [duplicate(["email"], true)],
    );
    expect(text).not.toContain("lower");
    expect(text).toContain("email: text(),");
  });

  it("takes off an index that ignores letter case, or puts back the case-sensitive one Dev had", () => {
    const lowered = people(
      "email: text(),",
      ', (table) => [uniqueIndex("people_email_lower_unique").on(sql`lower(${table.email})`)]',
    );
    const off = fixTableFile(
      path,
      lowered,
      people("email: text(),"),
      [undo(["email"])],
      [duplicate(["email"], true)],
    );
    expect(off).not.toContain("lower");
    const back = fixTableFile(
      path,
      lowered,
      people("email: text().unique(),"),
      [undo(["email"])],
      [duplicate(["email"], true)],
    );
    expect(back).not.toContain("lower");
    expect(back).toContain("email: text().unique(),");
  });
});
