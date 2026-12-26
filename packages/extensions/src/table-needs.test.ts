import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type InstallInput, LOCK_FILE, planInstall, readLock } from "./apply";
import { buildPlans } from "./build";
import { extensionSchema } from "./extension";
import { withTablePoints } from "./fixtures";
import { permissionProblems } from "./permissions";
import { planSchema, problemsOfPlan } from "./plan";
import { emptiedColumnProblems, tableNeedsOf, withTypeKeys } from "./table-needs";

const PEOPLE = `import { column, users } from "@neithly-com/sdk/table";
import { boolean, text } from "drizzle-orm/pg-core";

export const people = users.with({
  // The address they sign in with.
  email: column("E-mail", text(), { unique: true, ignoreCase: true }),
  blocked: column('Blocked account', boolean(), { optional: true }),
});
`;
const GROUPS = `import { column, self, tableType } from "@neithly-com/sdk/table";
import { text } from "drizzle-orm/pg-core";

import { people } from "../people";

export const groups = tableType("Groups", {
  unique: true,
  columns: {
    name: column("Name", text()),
    parent: column("Parent group", self(), { optional: true }),
    owner: column("Owner", people.link()),
  },
});
`;
const FILES = { "src/people.ts": PEOPLE, "src/types/groups.type.ts": GROUPS };
const email = {
  name: "email",
  label: "E-mail",
  kind: "text",
  unique: true,
  ignoreCase: true,
};
const blocked = { name: "blocked", label: "Blocked account", kind: "boolean", optional: true };

/** The problems of one `users.with` with that column. */
const asked = (column: string) =>
  tableNeedsOf({
    "src/people.ts": `import { column, self, users } from "@neithly-com/sdk/table";
import { boolean, jsonb, text } from "drizzle-orm/pg-core";
export const people = users.with({ email: ${column} });`,
  }).problems;

describe("what an extension asks of the tables of a project", () => {
  it("says each column with its label, its kind and its options, and what it points at", () => {
    expect(tableNeedsOf(FILES)).toEqual({
      users: [{ file: "src/people.ts", columns: [email, blocked] }],
      types: [
        {
          file: "src/types/groups.type.ts",
          label: "Groups",
          unique: true,
          columns: [
            { name: "name", label: "Name", kind: "text" },
            { name: "parent", label: "Parent group", kind: "link", to: "self", optional: true },
            { name: "owner", label: "Owner", kind: "link", to: "users" },
          ],
        },
      ],
      problems: [],
    });
  });

  it("follows the names a file imports, and takes no method of another object for one", () => {
    const text = `import { column as ask, users as accounts } from "@neithly-com/sdk/table";
import { text as string } from "drizzle-orm/pg-core";
export const people = accounts.with({ email: ask("E-mail", string()) });
export const rows = (db, users) => db.with(users).select();
`;
    expect(tableNeedsOf({ "src/a.ts": text })).toEqual({
      users: [{ file: "src/a.ts", columns: [{ name: "email", label: "E-mail", kind: "text" }] }],
      types: [],
      problems: [],
    });
  });

  it("asks for the table of people with no column of it", () => {
    const text = `import { users } from "@neithly-com/sdk/table";\nexport const people = users.with({});`;
    expect(tableNeedsOf({ "src/a.ts": text }).users).toEqual([{ file: "src/a.ts", columns: [] }]);
  });

  it.each([
    ["column(LABEL, text())", "its label as a string"],
    ['column("E-mail", text().notNull())', "with nothing after it"],
    ['column("E-mail", jsonb())', "write one of boolean()"],
    ['column("E-mail", others.link())', "write one of boolean()"],
    ['column("E-mail", text(), { optional: isOptional })', "each true or left out"],
    ['column("E-mail", text(), { required: true })', "each true or left out"],
    ['column("E-mail", text(), options)', "each true or left out"],
    ['column("Blocked", boolean(), { ignoreCase: true })', "ignoreCase is for a text"],
    ["shared.email", "is written column("],
  ])("refuses %s, with how to write it", (column, said) => {
    expect(asked(column)).toEqual([expect.stringContaining(said)]);
  });

  it("refuses columns that are not written there, or asked of another table", () => {
    const from = `import { column, users } from "@neithly-com/sdk/table";
import { text } from "drizzle-orm/pg-core";\n`;
    expect(tableNeedsOf({ "src/a.ts": `${from}users.with(needs);` }).problems).toEqual([
      "src/a.ts: the columns it asks for are not written there as { name: column(…) }",
    ]);
    const others = `${from}const teams = groups.with({ room: column("Room", text()) });`;
    expect(tableNeedsOf({ "src/a.ts": others }).problems).toEqual([
      expect.stringContaining("only users.with can be asked for columns"),
    ]);
  });

  it("refuses one name asked in two ways, and takes it asked twice the same", () => {
    const other = PEOPLE.replace("ignoreCase: true", "optional: true");
    expect(tableNeedsOf({ "src/a.ts": PEOPLE, "src/b.ts": PEOPLE }).problems).toEqual([]);
    expect(tableNeedsOf({ "src/a.ts": PEOPLE, "src/b.ts": other }).problems).toEqual([
      "src/b.ts: email is asked otherwise in src/a.ts: share one users.with",
    ]);
  });

  it("refuses a type out of its file, two of one name, and one that does not say for how many", () => {
    const where = "a type of a table is alone in a file named after it";
    expect(tableNeedsOf({ "src/groups.ts": GROUPS }).problems).toContainEqual(
      expect.stringContaining(where),
    );
    const twice = { "src/a/groups.type.ts": GROUPS, "src/b/groups.type.ts": GROUPS };
    expect(tableNeedsOf({ ...twice, "src/people.ts": PEOPLE }).problems).toEqual([
      "src/b/groups.type.ts and src/a/groups.type.ts would be one type: give one another name",
    ]);
    const open = { ...FILES, "src/types/groups.type.ts": GROUPS.replace("unique: true,", "") };
    expect(tableNeedsOf(open).problems).toEqual([
      expect.stringContaining("unique as true or false"),
    ]);
  });
});

describe("a column emptied when its person goes", () => {
  const table = (person: string, extras = "") =>
    emptiedColumnProblems(
      "src/notes.table.ts",
      `import { table } from "@neithly-com/sdk/table";
export const notes = table("notes", { id: uuid().primaryKey(), person: ${person} }${extras});`,
    );
  const emptied = `people.link({ onDelete: "set null" })`;

  it("is refused where it may not be empty", () => {
    const refused = [expect.stringContaining("person is emptied when its person goes")];
    expect(table(`${emptied}.notNull()`)).toEqual(refused);
    expect(table(`${emptied}.primaryKey()`)).toEqual(refused);
    expect(table(emptied, ", (t) => [primaryKey({ columns: [t.id, t.person] })]")).toEqual(refused);
  });

  it("is taken where it may, and so is one that goes with its person", () => {
    expect(table(emptied, ", (t) => [primaryKey({ columns: [t.id] })]")).toEqual([]);
    expect(table("people.link().primaryKey()")).toEqual([]);
    expect(table(`people.link({ onDelete: "cascade" }).notNull()`)).toEqual([]);
  });
});

describe("the key of the extension in its files", () => {
  it("is written after what each file asks, and nothing else changes", () => {
    expect(withTypeKeys("src/people.ts", PEOPLE, "acme--login")).toBe(
      PEOPLE.replace("\n});", '\n}, "acme--login");'),
    );
    expect(withTypeKeys("src/types/groups.type.ts", GROUPS, "acme--teams")).toBe(
      GROUPS.replace("\n});", '\n}, "acme--teams:groups");'),
    );
  });

  it("takes the place of one its author wrote: an extension reads its own columns", () => {
    const other = PEOPLE.replace("\n});", '\n}, "neithly-com--basic-auth");');
    expect(withTypeKeys("src/people.ts", other, "acme--login")).toBe(
      PEOPLE.replace("\n});", '\n}, "acme--login");'),
    );
  });

  it("leaves a file that asks for nothing as it is, and a trailing comma in its place", () => {
    const text = `import { table } from "@neithly-com/sdk/table";\ndb.with(users).select();\n`;
    expect(withTypeKeys("src/a.ts", text, "acme--login")).toBe(text);
    const comma = `import { users } from "@neithly-com/sdk/table";\nusers.with({},);\n`;
    expect(withTypeKeys("src/a.ts", comma, "acme--login")).toContain(
      'users.with({}, "acme--login",)',
    );
  });
});

describe("an extension that asks, in its plan and in a project", () => {
  const install = (id: string, lock?: string) => {
    const { plans, problems } = buildPlans({ id, targets: ["nestjs"] }, FILES);
    expect(problems).toEqual([]);
    const extension = extensionSchema.parse({
      manifest: 2,
      kind: "module",
      id,
      name: "Teams",
      version: "1.0.0",
      targets: ["nestjs"],
    });
    const project: Record<string, string | undefined> = {
      [LOCK_FILE]: lock,
      "pnpm-workspace.yaml": "catalog:\n  zod: 4.0.0\n  drizzle-orm: 1.0.0\n",
      "apps/api/package.json": "{}",
      "apps/api/src/app.module.ts": "@Module({ imports: [] })\nexport class AppModule {}\n",
    };
    const input: InstallInput = {
      extension,
      plan: plans[0]!.plan,
      settings: {},
      apps: [{ folder: "api", kind: "nestjs" }],
      source: { repository: id, folder: "", commit: "abc" },
      extensionFile: (path) => FILES[path as keyof typeof FILES],
      projectFile: (path) => project[path],
      sdkFiles: [],
    };
    return { plan: plans[0]!.plan, extension, result: planInstall(input) };
  };

  it("says it in the plan, which is valid, and asks for a tool that reads it", () => {
    const { plan, extension } = install("acme/teams");
    expect(plan.operations.map((each) => each.op)).toEqual(["files", "type", "people"]);
    expect(planSchema.parse(plan)).toEqual(plan);
    expect(problemsOfPlan(plan, "teams")).toEqual([]);
    expect(permissionProblems(plan, extension, "plans/default.json")).toEqual([
      expect.stringContaining(">=2026.12.27 or later, the first version with the types of tables"),
    ]);
  });

  it("is refused until the tool asks which columns answer", () => {
    const { result } = install("acme/teams");
    expect(result.problems).toEqual([
      "apps/api has no hook point for the type src/types/groups.type.ts",
      "apps/api has no hook point for the people src/people.ts",
    ]);
    expect(result.changes).toEqual([]);
  });

  describe("once a project takes it", () => {
    let takeBack = () => {};
    beforeAll(() => {
      takeBack = withTablePoints();
    });
    afterAll(() => takeBack());

    it("keeps it in the lock, which an older tool refuses, and writes its key in the files", () => {
      const { result } = install("acme/teams");
      expect(result.problems).toEqual([]);
      const lock = readLock(result.changes.find((each) => each.path === LOCK_FILE)!.content!);
      expect(lock.version).toBe(8);
      expect(lock.extensions["acme--teams"]).toMatchObject({
        types: [{ file: "src/types/groups.type.ts", label: "Groups", unique: true }],
        people: [email, blocked],
      });
      expect(
        result.changes.find((each) => each.path.endsWith("groups.type.ts"))!.content,
      ).toContain('}, "acme--teams:groups");');
    });

    it("installs two that bring a type of one name side by side, each under its own", () => {
      const first = install("acme/teams").result.changes;
      const lock = first.find((each) => each.path === LOCK_FILE)!.content!;
      const { result } = install("ada/clubs", lock);
      expect(result.problems).toEqual([]);
      expect(Object.keys(result.lock.extensions)).toEqual(["acme--teams", "ada--clubs"]);
      expect(
        result.changes.find((each) => each.path.endsWith("groups.type.ts"))!.content,
      ).toContain('}, "ada--clubs:groups");');
    });
  });
});
