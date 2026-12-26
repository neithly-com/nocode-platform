import { describe, expect, it } from "vitest";

import { type InstallInput, LOCK_FILE, planInstall, planRemove, readLock } from "./apply";
import { buildPlans } from "./build";
import { extensionSchema } from "./extension";
import { nameInKey, nameProblems, tableExports } from "./table-names";

const REGISTRY = "packages/db/src/extensions.ts";
const PROJECT: Record<string, string> = {
  "pnpm-workspace.yaml": "catalog:\n  drizzle-orm: 1.0.0-rc.5\n  zod: ^4.6.7\n",
  "apps/api/package.json": `{ "name": "api" }\n`,
  "apps/api/src/app.module.ts": `import { Module } from "@nestjs/common";\n\n@Module({ imports: [] })\nexport class AppModule {}\n`,
  "packages/db/src/schema.ts": "export {};\n",
  "packages/db/package.json": `{ "name": "@repo/db" }\n`,
};

const FROM = `import { table } from "@neithly-com/sdk/table";\n`;
const USERS = `${FROM}
export const status = pgEnum("status", ["on", "off"]);

export type User = typeof users.$inferSelect;

export const users = table("users", { state: status() }, (t) => [index("by_state").on(t.state)]);
`;

function install(
  project: Record<string, string>,
  id: string,
  files: Record<string, string>,
  more: Partial<InstallInput> = {},
) {
  const extension = { manifest: 2, kind: "module", id, name: id, version: "1.0.0" };
  const result = planInstall({
    extension: extensionSchema.parse({ ...extension, targets: ["nestjs"] }),
    plan: buildPlans({ id, targets: ["nestjs"] }, files).plans[0]!.plan,
    settings: {},
    apps: [{ folder: "api", kind: "nestjs" }],
    source: { repository: id, folder: "", commit: "c".repeat(40) },
    extensionFile: (path) => files[path],
    projectFile: (path) => project[path],
    sdkFiles: [],
    ...more,
  });
  return { ...result, after: applied(project, result.changes) };
}

function applied(
  project: Record<string, string>,
  changes: { path: string; content: string | null }[],
) {
  const next = { ...project };
  for (const { path, content } of changes) {
    if (content === null) delete next[path];
    else next[path] = content;
  }
  return next;
}

/** The names the exports of a file take, for the extension `basic-auth`. */
const named = (content: string, file = "src/users.table.ts") =>
  tableExports(file, content, "basic-auth").map(({ as }) => as);

describe("the names of what a table file exports", () => {
  it("start with the name of the extension, a type as a type", () => {
    expect(tableExports("src/users.table.ts", USERS, "basic-auth")).toEqual([
      { name: "status", type: false, as: "basicAuthStatus" },
      { name: "users", type: false, as: "basicAuthUsers" },
      { name: "User", type: true, as: "BasicAuthUser" },
    ]);
  });

  it("stay as they are when the author wrote the whole name", () => {
    expect(named("export const basicAuthUsers = 1;\nexport type BasicAuthUser = 1;\n")).toEqual([
      "basicAuthUsers",
      "BasicAuthUser",
    ]);
    expect(named("export const basicAuthority = 1;\n")).toEqual(["basicAuthBasicAuthority"]);
  });

  it("are read in a list, and not in a comment", () => {
    expect(named("export { a, b as c, type D };\n// export const e = 1;\n")).toEqual([
      "basicAuthA",
      "basicAuthC",
      "basicAuthD",
    ]);
  });

  it("are read past a string that looks like a comment, and in a list of variables", () => {
    const text = `export const files = table("files", { type: text().default("image/*") });
/* Its folders. */
export const folders = table("folders", { a: b, c: d }), kinds: Kind<A, B> = [1, 2];
export const { on, off: none } = states;
export const given = <T, U = string>(value: T) => value;
export const last = 1
export const one = last === 1, two = "a, b = 1";
`;
    expect(tableExports("src/files.table.ts", text, "shop").map(({ name }) => name)).toEqual([
      "files",
      "folders",
      "kinds",
      "on",
      "none",
      "given",
      "last",
      "one",
      "two",
    ]);
  });

  it("take a default export by its file, once when it is a table exported already", () => {
    expect(named(`export default table("users", {});\n`)).toEqual(["basicAuthUsers"]);
    expect(named(`export default table("x", {});\n`, "src/log-in.table.ts")).toEqual([
      "basicAuthLogIn",
    ]);
    expect(named("const people = 1;\nexport default people;\n")).toEqual(["basicAuthPeople"]);
    expect(named("export const users = 1;\nexport default users;\n")).toEqual(["basicAuthUsers"]);
  });

  it("are names code can hold", () => {
    expect(tableExports("src/a.table.ts", "export const a = 1;", "2fa")[0]!.as).toBe("_2faA");
    expect(nameInKey("neithly-com--basic-auth")).toBe("basic-auth");
    expect(nameInKey("basic-auth")).toBe("basic-auth");
  });
});

describe("installing two extensions that name their tables alike", () => {
  const first = install(PROJECT, "ada/shop", { "src/users.table.ts": USERS });
  const other = USERS.replace("export const users", "const users").concat(
    "\nexport default users;\n",
  );
  const both = install(first.after, "bob/club", { "src/users.table.ts": other });

  it("exports each under a name of its own, the default export too", () => {
    expect(both.problems).toEqual([]);
    expect(both.after[REGISTRY])
      .toBe(`// Written by the tool from neithly-studio.extensions.json (ADR 0051): the tables of the extensions.
export {
  status as shopStatus,
  users as shopUsers,
  type User as ShopUser,
} from "@repo/ada--shop/src/users.table";
export {
  status as clubStatus,
  type User as ClubUser,
  default as clubUsers,
} from "@repo/bob--club/src/users.table";
`);
  });

  it("names their enums and indexes apart in the database, as their tables", () => {
    const text = both.after["packages/ada--shop/src/users.table.ts"]!;

    expect(text).toContain(`pgEnum("shop_status"`);
    expect(text).toContain(`table("shop_users"`);
    expect(text).toContain(`index("shop_by_state")`);
    expect(both.after["packages/bob--club/src/users.table.ts"]).toContain(`pgEnum("club_status"`);
  });

  it("keeps the line of an extension whose files are not read, formatted or not", () => {
    const { ["packages/ada--shop/src/users.table.ts"]: _, ...unread } = first.after;
    const now = install(unread, "bob/club", { "src/users.table.ts": other });
    expect(now.after[REGISTRY]).toBe(both.after[REGISTRY]);

    const older = { ...unread, [REGISTRY]: `export * from "@repo/ada--shop/src/users.table";\n` };
    expect(install(older, "bob/club", { "src/users.table.ts": other }).after[REGISTRY]).toContain(
      `export * from "@repo/ada--shop/src/users.table";`,
    );
  });

  it("gives a file whole when no export of it can be read, rather than leave its table out", () => {
    const { after } = install(PROJECT, "ada/shop", {
      "src/a.table.ts": `${FROM}table("a", {});\n`,
    });
    expect(after[REGISTRY]).toContain(`export * from "@repo/ada--shop/src/a.table";`);
  });

  it("keeps the names of the code in a table a removal leaves behind", () => {
    const { changes } = planRemove({
      slug: "ada--shop",
      deleteTables: false,
      projectFile: (path) => both.after[path],
      sdkFiles: [],
    });

    expect(applied(both.after, changes)[REGISTRY]).toContain(
      `  type User as ShopUser,\n} from "./kept/ada--shop/users.table";`,
    );
  });
});

describe("the names an update finds in the project", () => {
  const files: Record<string, string> = { "src/users.table.ts": USERS };
  const path = "packages/ada--shop/src/users.table.ts";
  const { after } = install(PROJECT, "ada/shop", files);
  /** As a tool that named only the tables installed it. */
  const older: Record<string, string> = {
    ...after,
    [path]: after[path]!.replace("shop_status", "status").replace("shop_by_state", "by_state"),
  };
  const newer = {
    "src/users.table.ts": USERS.replace('"off"]', '"off", "new"]').concat(
      `\nexport const kinds = pgEnum("kind", ["a"]);\n`,
    ),
  };
  const baseFile = (file: string) => files[file];

  it("stay for the enums and indexes the database has, and a new one takes the prefix", () => {
    const { after: updated, merges } = install(older, "ada/shop", newer, { baseFile });

    expect(merges).toEqual([]);
    expect(updated[path]).toContain(`pgEnum("status", ["on", "off", "new"])`);
    expect(updated[path]).toContain(`index("by_state")`);
    expect(updated[path]).toContain(`pgEnum("shop_kind"`);
  });

  it("stay for the tables kept by a removal, added again", () => {
    const { changes } = planRemove({
      slug: "ada--shop",
      deleteTables: false,
      projectFile: (file) => older[file],
      sdkFiles: [],
    });

    expect(install(applied(older, changes), "ada/shop", files).after[path]).toContain(
      `pgEnum("status"`,
    );
  });

  it("export what the person added to a file the update merges", () => {
    const mine = {
      ...after,
      [path]: `${after[path]}\nexport const mine = pgEnum("mine", ["a"]);\n`,
    };
    const { after: updated, merges } = install(mine, "ada/shop", newer, { baseFile });

    expect(merges).toHaveLength(1);
    expect(updated[REGISTRY]).toContain("  mine as shopMine,\n");
    expect(updated[REGISTRY]).toContain("  kinds as shopKinds,\n");
  });
});

describe("a table of the project that has the name already", () => {
  const files = { "src/users.table.ts": USERS };
  const tableInProject = (name: string) =>
    name === "shop_users" ? "packages/db/src/tables/shop-users.table.ts" : undefined;

  it("is said before anything is written, and renaming the table settles it", () => {
    const refused = install(PROJECT, "ada/shop", files, { tableInProject });
    expect(refused.problems).toEqual([
      "The project has a table shop_users already, in packages/db/src/tables/shop-users.table.ts: rename that of the extension",
    ]);

    const renames = { shop_users: { name: "shop_people" } };
    const { problems, lock } = install(PROJECT, "ada/shop", files, { tableInProject, renames });
    expect(problems).toEqual([]);
    expect(lock.extensions["ada--shop"]!.tables[0]!.name).toBe("shop_people");
  });

  it("is said of the tables an extension left behind too", () => {
    const { after } = install(PROJECT, "ada/shop", files, {
      renames: { shop_users: { name: "club_users" } },
    });
    const { changes } = planRemove({
      slug: "ada--shop",
      deleteTables: false,
      projectFile: (path) => after[path],
      sdkFiles: [],
    });
    const left = applied(after, changes);

    expect(readLock(left[LOCK_FILE]).kept).toBeDefined();
    expect(install(left, "bob/club", files).problems).toEqual([
      "The table club_users is the table of ada--shop already",
    ]);
  });
});

describe("what an author is told of the names", () => {
  const problemsOf = (files: Record<string, string>) => nameProblems(files, "shop");

  it("is nothing for a table, an enum and an index in short functions", () => {
    expect(problemsOf({ "src/users.table.ts": USERS })).toEqual([]);
  });

  it("is an enum or an index of the older writing without the name of the extension", () => {
    const older = USERS.replace(FROM, "").replace('"by_state"', '"shop_by_state"');

    expect(problemsOf({ "src/users.table.ts": older })).toEqual([
      "src/users.table.ts: the enum or index status has to start with shop_",
    ]);
  });

  it("is an enum or a table the migration would not see", () => {
    expect(
      problemsOf({
        "src/status.ts": `export const status = pgEnum("status", []);\n`,
        "src/a.table.ts": `${FROM}const a = pgEnum("a", []);\nexport const b = 1;\n`,
        "src/c.table.ts": `${FROM}const c = table("c", {});\n`,
        "src/d.table.ts": `${FROM}export * from "./more";\n`,
      }),
    ).toEqual([
      "src/status.ts: a pgEnum goes in a *.table.ts, or the migration makes no type for it",
      "src/a.table.ts: export a, or the migration makes no type for this pgEnum",
      "src/c.table.ts: export its table, or the migration does not make it",
      "src/d.table.ts: name each export: export * hides them",
    ]);
  });

  it("is two exports that would have one name, before anything is installed", () => {
    const { problems } = buildPlans(
      { id: "ada/shop", targets: ["nestjs"] },
      {
        "src/a.table.ts": `${FROM}export const users = table("a", {});\n`,
        "src/b.table.ts": `${FROM}export const users = table("b", {});\n`,
      },
    );

    expect(problems).toEqual([
      "users of src/b.table.ts and users of src/a.table.ts would both be shopUsers in a project",
    ]);
  });
});
