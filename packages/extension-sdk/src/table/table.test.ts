import { join } from "node:path";

import { getTableConfig, text, uuid } from "drizzle-orm/pg-core";
import ts from "typescript";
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

describe("the entry of the tables", { timeout: 30_000 }, () => {
  it("compiles in a package that takes nothing else of the SDK, as @repo/db", () => {
    const config = ts.readConfigFile(join(import.meta.dirname, "../../tsconfig.json"), (path) =>
      ts.sys.readFile(path),
    );
    const { options } = ts.parseJsonConfigFileContent(
      config.config,
      ts.sys,
      join(import.meta.dirname, "../.."),
    );
    const entry = join(import.meta.dirname, "index.ts");
    const program = ts.createProgram([entry], { ...options, noEmit: true });
    const problems = program.getSemanticDiagnostics(program.getSourceFile(entry));

    expect(problems.map((each) => ts.flattenDiagnosticMessageText(each.messageText, " "))).toEqual(
      [],
    );
  });
});
