import { describe, expect, it } from "vitest";

import { columnRenames, underNewNames } from "./column-renames";
import { readFile } from "./read-file";
import type { IndexedTable } from "./types";

const PATH = "packages/db/src/tables/products.table.ts";
const table = (columns: string, call = "snakeCase.table") =>
  `export const productsTable = ${call}("products", {\n  id: uuid().primaryKey(),\n${columns}});\n`;
const tablesOf = (code: string) =>
  readFile(PATH, code).elements.filter((element): element is IndexedTable => {
    return element.kind === "table";
  });

describe("columnRenames", () => {
  it("gives a column renamed by its names in the database", () => {
    expect(
      columnRenames(
        PATH,
        table("  inStock: integer(),\n  name: text(),\n"),
        table("  unitsLeft: integer(),\n  name: text(),\n"),
      ),
    ).toEqual([{ table: "products", from: "in_stock", to: "units_left" }]);
  });

  it("knows the names the table of an extension in short functions writes", () => {
    expect(
      columnRenames(
        PATH,
        table("  inStock: integer(),\n", "table"),
        table("  unitsLeft: integer(),\n", "table"),
      ),
    ).toEqual([{ table: "products", from: "in_stock", to: "units_left" }]);
  });

  it("takes the keys as they are in a table that does not change their case", () => {
    expect(
      columnRenames(
        PATH,
        table("  inStock: integer(),\n", "pgTable"),
        table("  unitsLeft: integer(),\n", "pgTable"),
      ),
    ).toEqual([{ table: "products", from: "inStock", to: "unitsLeft" }]);
  });

  it.each([
    ["one that says its name in the database", 'a: text("a"),', 'b: text("a"),'],
    ["one whose name in the database stays", "unitPrice: text(),", "unit_price: text(),"],
    ["one whose name an answer cannot hold", "a: text(),", '"é": text(),'],
    ["a column added with it", "a: text(),", "b: text(),\n  c: text(),"],
    ["a text that changed elsewhere", "a: text(),", "a: integer(),"],
  ])("gives none for %s", (_, before, after) => {
    expect(columnRenames(PATH, table(`  ${before}\n`), table(`  ${after}\n`))).toEqual([]);
  });
});

describe("underNewNames", () => {
  const before = tablesOf(table("  inStock: integer(),\n  name: text(),\n"));
  const renames = [{ table: "products", from: "in_stock", to: "units_left" }];
  const names = (after: string) =>
    underNewNames(before, tablesOf(after), renames)[0]!.columns.map(({ name }) => name);

  it("names a column as the code does after it", () => {
    expect(names(table("  unitsLeft: integer(),\n  name: text(),\n"))).toEqual([
      "id",
      "unitsLeft",
      "name",
    ]);
  });

  it("says nothing of a rename undone by hand", () => {
    const kept = ["id", "inStock", "name"];
    expect(names(table("  inStock: integer(),\n  name: text(),\n"))).toEqual(kept);
    expect(names(table("  inStock: integer(),\n  unitsLeft: integer(),\n"))).toEqual(kept);
    expect(names(table("  name: text(),\n"))).toEqual(kept);
  });
});
