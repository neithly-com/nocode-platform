// A column wrapped in `privateColumn(…)`: the index reads it as the column it wraps, marks it
// private, and an edit of the column reaches the builder inside the call.
import { describe, expect, it } from "vitest";

import { applyChanges, editWorkflow } from "./edit";
import { readFile } from "./read-file";
import type { IndexedTable } from "./types";

const PATH = "packages/db/src/tables/people.table.ts";

const people = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

import { privateColumn } from "../private-column";

export const peopleTable = snakeCase.table("people", {
  id: uuid().primaryKey(),
  email: text().notNull(),
  password_hash: privateColumn(text().notNull()),
  token: privateColumn(text()),
});
`;

const columns = (text: string) => (readFile(PATH, text).elements as IndexedTable[])[0]!.columns;

describe("a private column of a table", () => {
  it("is read as the column it wraps, and marked private", () => {
    expect(
      columns(people).map(({ name, type, notNull, private: hidden }) => [
        name,
        type,
        notNull ?? false,
        hidden ?? false,
      ]),
    ).toEqual([
      ["id", "uuid", false, false],
      ["email", "text", true, false],
      ["password_hash", "text", true, true],
      ["token", "text", false, true],
    ]);
    expect(readFile(PATH, people).problems).toEqual([]);
  });

  it("is edited inside its call: the chain it wraps, not a second .notNull() outside", () => {
    const at = columns(people).find((column) => column.name === "token")!.at.from;
    const result = editWorkflow(PATH, people, { kind: "column-optional", at, optional: false });
    if ("refused" in result) throw new Error(result.refused);
    const after = applyChanges(people, result.changes);

    expect(after).toContain("  token: privateColumn(text().notNull()),\n");
    expect(columns(after).find((column) => column.name === "token")).toMatchObject({
      notNull: true,
      private: true,
    });
  });
});

describe("a secret column of an extension in short functions", () => {
  const path = "packages/ada--auth/src/users.table.ts";
  const users = `import { secret, table } from "@repo/extension-sdk/table";
import { text, uuid } from "drizzle-orm/pg-core";

export const users = table("auth_users", {
  id: uuid().primaryKey(),
  passwordHash: secret(text().notNull()),
});
`;
  const read = (text: string) => (readFile(path, text).elements as IndexedTable[])[0]!;

  it("is read as the column it wraps, and marked private", () => {
    expect(read(users).name).toBe("auth_users");
    expect(read(users).columns[1]).toMatchObject({
      name: "passwordHash",
      type: "text",
      notNull: true,
      private: true,
    });
  });

  it("is not one when `secret` is a function of the project", () => {
    const own = users
      .replace("secret, table", "table")
      .replace("import { text", 'import { secret } from "./secret";\nimport { text');

    expect(read(own).columns[1]).not.toHaveProperty("private");
  });

  it("is shown again by taking the call off, with its import", () => {
    const result = editWorkflow(path, users, {
      kind: "column-private",
      table: 0,
      column: "passwordHash",
      private: false,
    });
    if ("refused" in result) throw new Error(result.refused);
    const after = applyChanges(users, result.changes);

    expect(after).toContain("  passwordHash: text().notNull(),\n");
    expect(after).toContain('import { table } from "@repo/extension-sdk/table";');
  });
});
