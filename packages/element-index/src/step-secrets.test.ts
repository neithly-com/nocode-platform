import { describe, expect, it } from "vitest";

import { applyChanges, type Edit, editWorkflow, readFile } from "./index";
import type { KnownElement } from "./resolve";
import type { IndexedWorkflow } from "./types";
import { walkOutline } from "./workflow";

// A step that reads a table keeps the secret columns (`privateColumn(…)`) out, as the routes do
// (#1622): what a step gives is kept in the journal of the runs and returned by the route that
// ends the workflow. Tests of docs/test-plan/ (a step that reads a table, security).

const PATH = "apps/api/src/people/workflows/lookup.workflow.ts";

const LOOKUP = `import { Inject } from "@nestjs/common";
import { type Db, peopleTable, notesTable } from "@repo/db";
import { Step } from "@repo/workflow";

import { Workflow } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

@Workflow({ slug: "lookup", name: "Lookup", version: 1, trigger: { type: "manual" } })
export class LookupWorkflow {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run() {
    return { done: true };
  }
}
`;

const table = (declaredAs: string, columns: [string, boolean][]): KnownElement => ({
  kind: "table",
  path: `packages/db/src/tables/${declaredAs}.table.ts`,
  declaredAs,
  columns: columns.map(([name, secret]) => ({
    name,
    ...(secret ? { private: true as const } : {}),
  })),
});

const ELEMENTS = [
  table("peopleTable", [
    ["id", false],
    ["email", false],
    ["password_hash", true],
    ["token", true],
  ]),
  table("notesTable", [
    ["id", false],
    ["text", false],
  ]),
];

const add = (does: "read" | "list", local: string, elements = ELEMENTS) => {
  const result = editWorkflow(
    PATH,
    LOOKUP,
    {
      kind: "insert",
      place: { first: "run" },
      part: { kind: "step", name: "found", does, table: { local, from: "@repo/db" } },
    },
    elements,
  );
  return "refused" in result ? result.refused : applyChanges(LOOKUP, result.changes);
};

describe("a step that reads a table with secret columns", () => {
  it("names the columns that are not secret when it reads a row", () => {
    const text = add("read", "peopleTable");
    expect(text).toContain(
      "    const [row] = await this.db\n      .select({ id: peopleTable.id, email: peopleTable.email })\n      .from(peopleTable)\n      .limit(1);\n",
    );
    expect(text).not.toContain("password_hash");
    expect(text).not.toContain("token");
  });

  it("names them when it lists rows", () => {
    const text = add("list", "peopleTable");
    expect(text).toContain(".select({ id: peopleTable.id, email: peopleTable.email })");
    expect(text).toContain(".limit(100)");
    expect(text).not.toContain("password_hash");
  });

  it("keeps select() for a table with no secret column", () => {
    expect(add("list", "notesTable")).toContain(
      "const rows = await this.db.select().from(notesTable).limit(100);",
    );
  });

  it("keeps select() for a table the caller does not know, as before", () => {
    expect(add("read", "peopleTable", [])).toContain("this.db.select().from(peopleTable)");
  });

  it("breaks the query, then the list of columns, where they do not fit a line", () => {
    const many = table("peopleTable", [
      ...Array.from(
        { length: 12 },
        (_, index) => [`a_long_column_name_${index}`, false] as [string, boolean],
      ),
      ["password_hash", true],
    ]);
    const text = add("list", "peopleTable", [many]);
    expect(text).toContain(
      "const rows = await this.db\n      .select({\n        a_long_column_name_0: peopleTable.a_long_column_name_0,",
    );
    expect(text).toContain("\n      })\n      .from(peopleTable)\n      .limit(100);");
    expect(text).not.toContain("password_hash");
  });

  it("is refused when every column is secret", () => {
    const only = table("peopleTable", [["password_hash", true]]);
    expect(add("read", "peopleTable", [only])).toBe(
      "The table peopleTable has only secret columns: a step has nothing to read from it.",
    );
  });
});

describe("the drawer of a read of a table with secret columns", () => {
  const listed = add("list", "peopleTable");
  const atOf = (text: string) => {
    let at = -1;
    walkOutline((readFile(PATH, text).elements[0] as IndexedWorkflow).outline, (node) => {
      if (node.kind === "step" && node.key === "found") at = node.at.from;
    });
    return at;
  };
  const keep = (columns: string[] | undefined) => {
    const edit: Edit = { kind: "kept", at: atOf(listed), columns };
    const result = editWorkflow(PATH, listed, edit, ELEMENTS);
    return "refused" in result ? result.refused : applyChanges(listed, result.changes);
  };

  it("refuses to keep a secret column", () => {
    expect(keep(["id", "password_hash"])).toBe(
      "The column password_hash is a secret column: a read does not keep it.",
    );
  });

  it("keeps all the columns that are not secret when it keeps all of them", () => {
    const text = keep(["id"]);
    expect(text).toContain("select({ id: peopleTable.id })");
    const all = (() => {
      const result = editWorkflow(
        PATH,
        text,
        { kind: "kept", at: atOf(text), columns: undefined },
        ELEMENTS,
      );
      return "refused" in result ? result.refused : applyChanges(text, result.changes);
    })();
    expect(all).toContain("select({ id: peopleTable.id, email: peopleTable.email })");
    expect(all).not.toContain("password_hash");
  });
});
