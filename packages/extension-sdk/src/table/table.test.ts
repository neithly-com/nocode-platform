import { getTableConfig, text, uuid } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { secret, table } from "./index";

describe("a table written by its name", () => {
  it("is a table of Drizzle, its columns in snake case, its secret ones marked", () => {
    const users = table("users", {
      id: uuid().primaryKey(),
      passwordHash: secret(text().notNull()),
    });
    const { name, columns } = getTableConfig(users);

    expect(name).toBe("users");
    expect(columns.map((column) => column.name)).toEqual(["id", "password_hash"]);
    const config = (column: object) => (column as { config: { private?: boolean } }).config;
    expect(columns.map((column) => config(column).private ?? false)).toEqual([false, true]);
  });
});
