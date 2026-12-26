import { serial, snakeCase, text } from "drizzle-orm/pg-core";
import { afterEach, describe, expect, it } from "vitest";

import { column, table, tableType, users } from "./index";
import { testTables } from "./testing";

// As an author writes them: no key, which the tool writes as it installs.
const people = users.with({
  email: column("E-mail", text(), { unique: true }),
  phone: column("Phone", text(), { optional: true }),
});
const groups = tableType("Groups", { unique: true, columns: { label: column("Name", text()) } });
const tagged = tableType("Tagged", { unique: false, columns: { tag: column("Tag", text()) } });

const clients = snakeCase.table("clients", { id: serial().primaryKey(), courriel: text() });
const teams = snakeCase.table("teams", { id: serial().primaryKey(), title: text() });

afterEach(() => testTables({}));

describe("the tables an author tests with", () => {
  it("answer by the names the extension asks with, each type apart", () => {
    testTables({
      users: { table: clients, id: "id", columns: { email: "courriel" } },
      Groups: { table: teams, id: "id", columns: { label: "title" } },
      Tagged: [
        { table: clients, id: "id", columns: { tag: "courriel" } },
        { table: teams, id: "id", columns: { tag: "title" } },
      ],
    });

    expect(people.columns.email).toBe(clients.courriel);
    expect(people.has("phone")).toBe(false);
    expect(groups.columns.label).toBe(teams.title);
    expect(tagged.tables().map((each) => each.tableName)).toEqual(["clients", "teams"]);
    expect(table("notes", { person: people.link() }).person.getSQLType()).toBe("integer");
  });

  it("take the place of those given before", () => {
    testTables({ users: { table: clients, id: "id" } });
    testTables({ Groups: { table: teams, id: "id" } });

    expect(() => people.table).toThrow("No table of the project has the type Users");
  });

  it("refuse two tables of people, and a column the table does not have", () => {
    const one = { table: clients, id: "id" };
    expect(() => testTables({ users: [one, one] })).toThrow("One table of a project");
    expect(() => testTables({ users: { ...one, columns: { email: "mail" } } })).toThrow(
      "The table has no column mail",
    );
  });
});
