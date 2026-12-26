import { describe, expect, it } from "vitest";

import {
  appRegistry,
  catalogOf,
  type Change,
  type InstallInput,
  LOCK_FILE,
  OLD_LOCK_FILE,
  planInstall,
  planOverrides,
  planRemove,
  pluggedHooks,
  readLock,
  withExtensionsModule,
} from "./apply";
import { extensionSchema } from "./extension";
import { APP_KINDS } from "./index";
import { messageText } from "./messages";
import { nodeFunction, nodesObject } from "./node-names";
import { planSchema } from "./plan";
import { SOCKETS } from "./sockets";

const APP_MODULE = `import { Module } from "@nestjs/common";
import { APP_PIPE } from "@nestjs/core";

import { DatabaseModule } from "#src/database";
import { type ApiEnv, ENV, EnvModule } from "#src/env";

@Module({
imports: [EnvModule, DatabaseModule],
providers: [{ provide: APP_PIPE, useValue: 1 }],
})
export class AppModule {}`;

/** A project with one API, `api`, and a database. */
const PROJECT: Record<string, string> = {
  "pnpm-workspace.yaml": `packages:\n  - apps/*\n  - packages/*\n\ncatalog:\n  "@nestjs/common": ^12.3.2\n  drizzle-orm: 1.0.0-rc.5\n  zod: ^4.6.7\n`,
  "apps/api/package.json": `${JSON.stringify({ name: "api", dependencies: { zod: "catalog:" } }, null, 2)}\n`,
  "apps/api/src/app.module.ts": APP_MODULE,
  "apps/api/src/database.ts": "export const DB = Symbol();\n",
  "apps/api/.env.example": "PORT=3000\n",
  "packages/db/src/schema.ts": `export * from "./tables/orders";\n`,
  "packages/db/package.json": `${JSON.stringify({ name: "@repo/db", dependencies: {} }, null, 2)}\n`,
};

const EXTENSION_FILES: Record<string, string> = {
  "src/users.table.ts": "export const users = 1;\n",
  "src/login.route.ts": "export default 1;\n",
  "src/register.route.ts": "export default 2;\n",
  "src/basic.provider.ts": "export default 3;\n",
  "src/password.ts": "export const hash = 1;\n",
  "src/hash-password.node.ts": "export default 4;\n",
};

const basicAuth = extensionSchema.parse({
  manifest: 2,
  kind: "module",
  id: "neithly-com/basic-auth",
  name: "Basic Auth",
  version: "1.0.0",
  targets: ["nestjs"],
  settings: { registration: { type: "boolean", default: true } },
});

const plan = (registration: boolean) =>
  planSchema.parse({
    plan: 1,
    settings: { registration },
    operations: [
      {
        op: "files",
        paths: [
          "src/users.table.ts",
          "src/login.route.ts",
          "src/basic.provider.ts",
          "src/password.ts",
          "src/hash-password.node.ts",
          ...(registration ? ["src/register.route.ts"] : []),
        ],
      },
      { op: "dependency", catalog: { "@node-rs/argon2": "^2.0.2" } },
      { op: "table", name: "basic_auth_users", file: "src/users.table.ts" },
      { op: "env", name: "BASIC_AUTH_SECRET", secret: true },
      { op: "env", name: "BASIC_AUTH_TOKEN_TTL", default: "3600" },
      { op: "provider", kind: "auth", name: "basic", file: "src/basic.provider.ts" },
      { op: "node", file: "src/hash-password.node.ts", category: "auth" },
      { op: "route", method: "POST", path: "/auth/login", file: "src/login.route.ts" },
      ...(registration
        ? [{ op: "route", method: "POST", path: "/auth/register", file: "src/register.route.ts" }]
        : []),
    ],
  });

/** The runtime the tool gives. */
const SDK_FILES = [
  { path: "package.json", content: "{}\n" },
  { path: "src/index.ts", content: "export {};\n" },
];

function install(project: Record<string, string>, more: Partial<InstallInput> = {}) {
  return planInstall({
    extension: basicAuth,
    plan: plan(true),
    settings: { registration: true },
    apps: [{ folder: "api", kind: "nestjs" }],
    source: {
      repository: "neithly-com/neithly-studio-extensions",
      folder: "modules/basic-auth",
      commit: "c".repeat(40),
    },
    extensionFile: (path) => EXTENSION_FILES[path],
    projectFile: (path) => project[path],
    sdkFiles: SDK_FILES,
    ...more,
  });
}

/** The project once the changes are written. */
function applied(
  project: Record<string, string>,
  changes: { path: string; content: string | null }[],
) {
  const next = { ...project };
  for (const change of changes) {
    if (change.content === null) delete next[change.path];
    else next[change.path] = change.content;
  }
  return next;
}

describe("installing a module", () => {
  it("writes its package, the runtime, its tables, its variables and the list of the app", () => {
    const result = install(PROJECT);
    expect(result.problems).toEqual([]);
    const after = applied(PROJECT, result.changes);

    expect(after["packages/neithly-com--basic-auth/src/login.route.ts"]).toBe(
      "export default 1;\n",
    );
    expect(JSON.parse(after["packages/neithly-com--basic-auth/package.json"]!)).toMatchObject({
      name: "@repo/neithly-com--basic-auth",
      exports: { "./*": "./*.ts" },
      dependencies: {
        "@repo/extension-sdk": "workspace:*",
        "@node-rs/argon2": "catalog:",
        zod: "catalog:",
        "drizzle-orm": "catalog:",
      },
    });
    expect(after["packages/extension-sdk/src/index.ts"]).toBe("export {};\n");
    expect(catalogOf(after["pnpm-workspace.yaml"]!).get("@node-rs/argon2")).toBe("^2.0.2");
    expect(JSON.parse(after["apps/api/package.json"]!).dependencies).toMatchObject({
      "@repo/neithly-com--basic-auth": "workspace:*",
      "@repo/extension-sdk": "workspace:*",
      "@node-rs/argon2": "catalog:",
    });
    expect(after["apps/api/.env.example"]).toBe(
      "PORT=3000\n# Basic Auth (neithly-com/basic-auth)\nBASIC_AUTH_SECRET=\nBASIC_AUTH_TOKEN_TTL=3600\n",
    );
    expect(after["packages/db/src/schema.ts"]).toContain(`export * from "./extensions";`);
    expect(after["packages/db/src/extensions.ts"]).toContain(
      `export { users as basicAuthUsers } from "@repo/neithly-com--basic-auth/src/users.table";`,
    );
    expect(after["apps/api/src/extensions.ts"]).toContain(
      `import neithlyComBasicAuth0 from "@repo/neithly-com--basic-auth/src/login.route";`,
    );
    expect(after["apps/api/src/extensions.ts"]).toContain(
      `export const EXTENSION_SERVICES = { db: DB };`,
    );
    // Its nodes by the name of their file, and what the workflows of the app call them with.
    expect(after["apps/api/src/extensions.ts"]).toContain(
      `import neithlyComBasicAuth3 from "@repo/neithly-com--basic-auth/src/hash-password.node";`,
    );
    expect(after["apps/api/src/extensions.ts"]).toContain(
      `    nodes: { "hash-password": neithlyComBasicAuth3 },\n`,
    );
    expect(after["apps/api/src/extensions.ts"]).toContain(
      "export const runExtensionNode = nodeRunner(EXTENSIONS);",
    );
    // Its nodes as typed functions, under the name of the extension (ADR 0068).
    expect(after["apps/api/src/extensions.ts"]).toContain(
      `import { type InstalledExtension, nodeCalls, nodeRunner } from "@repo/extension-sdk/nestjs";`,
    );
    expect(after["apps/api/src/extensions.ts"]).toContain(
      `export const BasicAuth = nodeCalls(EXTENSIONS, "neithly-com--basic-auth", {\n  hashPassword: neithlyComBasicAuth3,\n});\n`,
    );
    expect(after["apps/api/src/app.module.ts"]).toContain(
      "imports: [ExtensionsModule.forRoot(EXTENSIONS, { services: EXTENSION_SERVICES }), EnvModule",
    );
    const lock = readLock(after[LOCK_FILE]);
    expect(lock.extensions["neithly-com--basic-auth"]).toMatchObject({
      id: "neithly-com/basic-auth",
      version: "1.0.0",
      plan: "registration=true",
      apps: ["api"],
      routes: [
        { method: "POST", path: "/auth/login", file: "src/login.route.ts" },
        { method: "POST", path: "/auth/register", file: "src/register.route.ts" },
      ],
    });
  });

  it("says in the lock which secrets the project generates, and how long", () => {
    const extension = extensionSchema.parse({
      ...basicAuth,
      settings: { secret: { type: "secret", env: "BASIC_AUTH_SECRET", generate: 32 } },
    });
    const { env } = readLock(applied(PROJECT, install(PROJECT, { extension }).changes)[LOCK_FILE])
      .extensions["neithly-com--basic-auth"]!;
    expect(env).toEqual([
      { name: "BASIC_AUTH_SECRET", secret: true, generate: 32 },
      { name: "BASIC_AUTH_TOKEN_TTL", secret: false, default: "3600" },
    ]);
  });

  it("records in the lock the secret columns its manifest names, for the tool to withhold", () => {
    const secretColumns = { "src/users.table.ts": ["passwordHash"] };
    const extension = extensionSchema.parse({ ...basicAuth, secretColumns });
    const locked = readLock(applied(PROJECT, install(PROJECT, { extension }).changes)[LOCK_FILE])
      .extensions["neithly-com--basic-auth"]!;
    expect(locked.secretColumns).toEqual(secretColumns);
  });

  it("moves a variable left at its default to the default of the new version, not one typed over", () => {
    const first = applied(PROJECT, install(PROJECT).changes);
    const newer = plan(true);
    const next = {
      ...newer,
      operations: newer.operations.map((each) =>
        each.op === "env" && each.default !== undefined ? { ...each, default: "60" } : each,
      ),
    };
    const example = (project: Record<string, string>) =>
      applied(project, install(project, { plan: next }).changes)["apps/api/.env.example"];

    expect(example(first)).toContain("\nBASIC_AUTH_TOKEN_TTL=60\n");
    // Whatever ends the line.
    const windows = first["apps/api/.env.example"]!.trimEnd().replaceAll("\n", "\r\n");
    expect(example({ ...first, "apps/api/.env.example": windows })).toMatch(
      /TOKEN_TTL=60(\r|\n|$)/,
    );
    const typed = {
      ...first,
      "apps/api/.env.example": first["apps/api/.env.example"]!.replace("=3600", "=120"),
    };
    expect(example(typed) ?? typed["apps/api/.env.example"]).toContain(
      "BASIC_AUTH_TOKEN_TTL=120\n",
    );
  });

  it("writes the table under the name and the column names the person gave, kept through an update", () => {
    const table = `export const users = defineTable(\n  snakeCase.table("basic_auth_users", {\n    id: uuid().primaryKey(),\n    email: text().notNull(),\n  }),\n);\n`;
    const files: Record<string, string> = { ...EXTENSION_FILES, "src/users.table.ts": table };
    const first = install(PROJECT, {
      extensionFile: (path) => files[path],
      renames: { basic_auth_users: { name: "members", columns: { email: "mail" } } },
    });
    expect(first.problems).toEqual([]);
    expect(first.tables).toEqual([
      {
        original: "basic_auth_users",
        name: "members",
        columns: [
          { key: "id", name: "id", type: "uuid" },
          { key: "email", name: "mail", type: "text" },
        ],
      },
    ]);
    const after = applied(PROJECT, first.changes);
    expect(after["packages/neithly-com--basic-auth/src/users.table.ts"]).toContain('"members"');
    expect(readLock(after[LOCK_FILE]).extensions["neithly-com--basic-auth"]?.tables).toEqual([
      { name: "members", file: "src/users.table.ts" },
    ]);

    // Installed again with the same files: the renamed file is the person's, nothing is written.
    const again = install(after, {
      extensionFile: (path) => files[path],
      baseFile: (path) => files[path],
    });
    expect(again.tables[0]?.name).toBe("members");
    expect(again.merges).toEqual([]);
  });

  describe("the names a new version no longer has (#1970)", () => {
    const table = (name: string, columns: string[]) =>
      `export const users = defineTable(\n  snakeCase.table("${name}", {\n${columns
        .map((column) => `    ${column}: text(),\n`)
        .join("")}  }),\n);\n`;
    const FILE = "src/users.table.ts";
    const OURS = `packages/neithly-com--basic-auth/${FILE}`;
    const given = table("basic_auth_users", ["id", "email", "expires"]);
    const read = (text: string) => (path: string) => (path === FILE ? text : EXTENSION_FILES[path]);
    const installed = (renames?: InstallInput["renames"]) =>
      applied(
        PROJECT,
        install(PROJECT, { extensionFile: read(given), ...(renames ? { renames } : {}) }).changes,
      );
    const update = (
      project: Record<string, string>,
      text: string,
      {
        version = "2.0.0",
        plan: next = plan(true),
        ...more
      }: Partial<InstallInput> & {
        version?: string;
      } = {},
    ) =>
      install(project, {
        extension: { ...basicAuth, version },
        plan: next,
        extensionFile: read(text),
        baseFile: read(given),
        ...more,
      }).gone;
    const key = "neithly-com--basic-auth";
    const renamed = (name: string) => {
      const next = plan(true);
      for (const each of next.operations) if (each.op === "table") each.name = name;
      return next;
    };

    it("are a column, a table, a variable and a setting", () => {
      const project = installed();
      expect(update(project, table("basic_auth_users", ["id", "email", "expiresAt"]))).toEqual([
        {
          key,
          names: [
            { kind: "column", table: "basic_auth_users", name: "expires", original: "expires" },
          ],
        },
      ]);
      const next = renamed("basic_auth_accounts");
      next.operations = next.operations.filter(
        (each) => each.op !== "env" || each.name !== "BASIC_AUTH_TOKEN_TTL",
      );
      expect(
        update(project, table("basic_auth_accounts", ["id"]), { plan: next, settings: {} }),
      ).toEqual([
        {
          key,
          // The columns go with their table: said once.
          names: [
            { kind: "table", name: "basic_auth_users", original: "basic_auth_users" },
            {
              kind: "variable",
              name: "BASIC_AUTH_TOKEN_TTL",
              original: "BASIC_AUTH_TOKEN_TTL",
            },
            { kind: "setting", name: "registration", original: "registration" },
          ],
        },
      ]);
    });

    it("are not those the person gave, which an update keeps", () => {
      const project = installed({
        basic_auth_users: { name: "members", columns: { email: "mail" } },
      });
      expect(project[OURS]).toContain('"members"');
      // The author renames the table and drops a column: the person's table stays theirs.
      expect(
        update(project, table("basic_auth_accounts", ["id", "email"]), {
          plan: renamed("basic_auth_accounts"),
        }),
      ).toEqual([
        {
          key,
          names: [{ kind: "column", table: "members", name: "expires", original: "expires" }],
        },
      ]);
      // A column renamed by the person, then dropped by the author: said by the name it has.
      expect(update(project, table("basic_auth_users", ["id", "expires"]))).toEqual([
        { key, names: [{ kind: "column", table: "members", name: "mail", original: "email" }] },
      ]);
    });

    it("count a column the person renamed in a file the author moves: nothing of theirs is merged", () => {
      const project = installed({ basic_auth_users: { columns: { email: "mail" } } });
      const moved = "src/people.table.ts";
      const next = plan(true);
      for (const each of next.operations) {
        if (each.op === "table") each.file = moved;
        if (each.op === "files")
          each.paths = each.paths.map((path) => (path === FILE ? moved : path));
      }
      const gone = update(project, given, {
        plan: next,
        extensionFile: (path) => (path === moved ? given : EXTENSION_FILES[path]),
      });
      expect(gone).toEqual([
        {
          key,
          names: [{ kind: "column", table: "basic_auth_users", name: "mail", original: "email" }],
        },
      ]);
    });

    it("are none when nothing goes, on a first install, or in the same version", () => {
      const project = installed();
      expect(
        update(project, table("basic_auth_users", ["id", "email", "expires", "more"])),
      ).toEqual([]);
      expect(install(PROJECT, { extensionFile: read(given) }).gone).toEqual([]);
      expect(update(project, table("basic_auth_users", ["id"]), { version: "1.0.0" })).toEqual([]);
    });
  });

  it("refuses a table name that is not one, and a column the table does not have", () => {
    const table = `export const users = defineTable(\n  snakeCase.table("basic_auth_users", {\n    id: uuid().primaryKey(),\n  }),\n);\n`;
    const files: Record<string, string> = { ...EXTENSION_FILES, "src/users.table.ts": table };
    const refused = install(PROJECT, {
      extensionFile: (path) => files[path],
      renames: { basic_auth_users: { name: "Bad Name", columns: { nope: "x" } } },
    });
    expect(refused.problems).toEqual([
      expect.stringContaining("is not a table name"),
      "basic_auth_users: The table has no column nope",
    ]);
  });

  it("keeps a base address in the lock and writes it for the application, at lock version 7", () => {
    const result = install(PROJECT, { baseAddress: "/billing" });
    expect(result.problems).toEqual([]);
    const after = applied(PROJECT, result.changes);
    expect(readLock(after[LOCK_FILE]).extensions["neithly-com--basic-auth"]?.baseAddress).toBe(
      "/billing",
    );
    expect(JSON.parse(after[LOCK_FILE]!).version).toBe(7);
    expect(after["apps/api/src/extensions.ts"]).toContain(`baseAddress: "/billing"`);
  });

  it("keeps the base address through an update that gives none, and takes it away with an empty one", () => {
    const once = applied(PROJECT, install(PROJECT, { baseAddress: "/billing" }).changes);
    const kept = applied(
      once,
      install(once, { extension: { ...basicAuth, version: "1.1.0" } }).changes,
    );
    expect(readLock(kept[LOCK_FILE]).extensions["neithly-com--basic-auth"]?.baseAddress).toBe(
      "/billing",
    );
    const cleared = applied(kept, install(kept, { baseAddress: "" }).changes);
    expect(
      readLock(cleared[LOCK_FILE]).extensions["neithly-com--basic-auth"]?.baseAddress,
    ).toBeUndefined();
    expect(cleared["apps/api/src/extensions.ts"]).not.toContain("baseAddress");
  });

  it.each(["billing", "/billing/", "/:id", "/a b", "//"])(
    "refuses %s as a base address, and writes nothing",
    (base) => {
      const result = install(PROJECT, { baseAddress: base });
      expect(result.problems).toEqual([expect.stringContaining("is not valid")]);
    },
  );

  it("writes nothing twice when installed again with the same settings", () => {
    const once = applied(PROJECT, install(PROJECT).changes);
    expect(install(once).changes).toEqual([]);
  });

  it("removes the files a new combination of settings no longer copies, and keeps the overrides", () => {
    const once = applied(PROJECT, install(PROJECT).changes);
    const lock = readLock(once[LOCK_FILE]);
    lock.extensions["neithly-com--basic-auth"]!.overrides = {
      "POST /auth/login": { path: "/login" },
    };
    once[LOCK_FILE] = JSON.stringify(lock);
    const result = install(once, { plan: plan(false), settings: { registration: false } });
    const after = applied(once, result.changes);
    expect(after["packages/neithly-com--basic-auth/src/register.route.ts"]).toBeUndefined();
    expect(after["apps/api/src/extensions.ts"]).not.toContain("register.route");
    expect(after["apps/api/src/extensions.ts"]).toContain(`"POST /auth/login":{"path":"/login"}`);
  });

  it("updates the files the person left alone, keeps their changes where the new version has none, and merges the rest", () => {
    const once = applied(PROJECT, install(PROJECT).changes);
    once["packages/neithly-com--basic-auth/src/login.route.ts"] = "export default 1; // mine\n";
    once["packages/neithly-com--basic-auth/src/password.ts"] = "export const hash = 1; // mine\n";
    const next: Record<string, string> = {
      ...EXTENSION_FILES,
      "src/users.table.ts": "export const users = 2;\n",
      "src/password.ts": "export const hash = 2;\n",
    };
    const result = install(once, {
      extension: { ...basicAuth, version: "1.1.0" },
      extensionFile: (path) => next[path],
      baseFile: (path) => EXTENSION_FILES[path],
    });
    const after = applied(once, result.changes);

    expect(after["packages/neithly-com--basic-auth/src/users.table.ts"]).toBe(
      "export const users = 2;\n",
    );
    expect(after["packages/neithly-com--basic-auth/src/login.route.ts"]).toBe(
      "export default 1; // mine\n",
    );
    expect(result.merges).toEqual([
      {
        path: "packages/neithly-com--basic-auth/src/password.ts",
        ancestor: "export const hash = 1;\n",
        ours: "export const hash = 1; // mine\n",
        theirs: "export const hash = 2;\n",
        // The conflict marks of the merge name the update, not "someone else" (#1462).
        labels: { ours: "Today", theirs: "Update of Basic Auth 1.1.0" },
      },
    ]);
    expect(readLock(after[LOCK_FILE]).extensions["neithly-com--basic-auth"]?.version).toBe("1.1.0");
    expect(result.warnings).toEqual([]);
  });

  it("says a changed file it replaces or removes without being able to keep the change", () => {
    const once = applied(PROJECT, install(PROJECT).changes);
    once["packages/neithly-com--basic-auth/src/login.route.ts"] = "export default 1; // mine\n";
    once["packages/neithly-com--basic-auth/src/register.route.ts"] = "export default 2; // mine\n";
    expect(install(once).warnings).toEqual([
      "packages/neithly-com--basic-auth/src/login.route.ts is replaced: the version installed could not be read to keep your changes",
      "packages/neithly-com--basic-auth/src/register.route.ts is replaced: the version installed could not be read to keep your changes",
    ]);
    const result = install(once, {
      plan: plan(false),
      settings: { registration: false },
      baseFile: (path) => EXTENSION_FILES[path],
    });
    expect(result.warnings).toEqual([
      "packages/neithly-com--basic-auth/src/register.route.ts is removed with your changes: the new version no longer has it",
    ]);
    expect(result.merges).toEqual([]);
  });

  it("refuses an application of another kind, a folder already taken, and an app.module it cannot read", () => {
    expect(install(PROJECT, { apps: [{ folder: "site", kind: "vite" }] }).problems).toContain(
      "apps/site is a vite application: Basic Auth is for nestjs",
    );
    expect(
      install({ ...PROJECT, "packages/neithly-com--basic-auth/package.json": "{}" }).problems,
    ).toContain(
      "packages/neithly-com--basic-auth is already in the project, and is not neithly-com/basic-auth",
    );
    expect(
      install({ ...PROJECT, "apps/api/src/app.module.ts": "export class AppModule {}" }).problems,
    ).toEqual([expect.stringMatching(/has no @Module/)]);
  });

  it("refuses a module of the name of one the project has, from another owner", () => {
    const after = applied(PROJECT, install(PROJECT).changes);
    const theirs = { ...basicAuth, id: "alice/basic-auth", key: "alice--basic-auth" };
    expect(install(after, { extension: theirs }).problems).toEqual([
      "neithly-com--basic-auth is in the project already: alice/basic-auth has its name, so its tables and variables would be the same",
    ]);
  });

  it("needs a database for a module with tables, and keeps the project's version of a package", () => {
    const { "packages/db/src/schema.ts": _schema, ...withoutDb } = PROJECT;
    expect(install(withoutDb).problems).toContain(
      "The project has no packages/db/src/schema.ts: add the database to it first",
    );
    const pinned = {
      ...PROJECT,
      "pnpm-workspace.yaml": PROJECT["pnpm-workspace.yaml"]!.replace(
        "catalog:\n",
        'catalog:\n  "@node-rs/argon2": ^2.0.0\n',
      ),
    };
    expect(install(pinned).warnings).toEqual([
      "@node-rs/argon2: the project's ^2.0.0 is kept, the extension asks ^2.0.2",
    ]);
  });

  describe("the packages an update asks for (#1958)", () => {
    const asking = (range: string) => ({
      ...plan(true),
      operations: plan(true).operations.map((each) =>
        each.op === "dependency" ? { ...each, catalog: { "@node-rs/argon2": range } } : each,
      ),
    });
    const installed = () => applied(PROJECT, install(PROJECT).changes);
    const update = (project: Record<string, string>, more: Partial<InstallInput> = {}) =>
      install(project, {
        extension: { ...basicAuth, version: "2.0.0" },
        plan: asking("^3.0.0"),
        baseFile: (path) =>
          path.startsWith("plans/") ? JSON.stringify(plan(true)) : EXTENSION_FILES[path],
        usedInProject: () => false,
        ...more,
      });
    const rangeAfter = (project: Record<string, string>, result: { changes: Change[] }) =>
      catalogOf(applied(project, result.changes)["pnpm-workspace.yaml"]!).get("@node-rs/argon2");

    it("raises a package only the extension uses, in place in the catalog", () => {
      const project = installed();
      const result = update(project);
      expect(result.problems).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(rangeAfter(project, result)).toBe("^3.0.0");
      const lines = applied(project, result.changes)["pnpm-workspace.yaml"]!.split("\n");
      expect(lines.filter((line) => line.includes("argon2"))).toHaveLength(1);
      expect(lines).toHaveLength(project["pnpm-workspace.yaml"]!.split("\n").length);
    });

    const refusal =
      "@node-rs/argon2: the project uses ^2.0.2 and Basic Auth needs ^3.0.0, another major version: change the project's version first";

    it("refuses another major when the project uses the package, or when that is not known", () => {
      expect(update(installed(), { usedInProject: () => true }).problems).toEqual([refusal]);
      expect(install(installed(), { plan: asking("^3.0.0") }).problems).toEqual([refusal]);
    });

    it("refuses another major at a first install too, unless nothing uses what the catalog has", () => {
      const older = {
        ...PROJECT,
        "pnpm-workspace.yaml": `${PROJECT["pnpm-workspace.yaml"]}  "@node-rs/argon2": ^1.0.0\n`,
      };
      expect(install(older, { usedInProject: () => true }).problems).toEqual([
        "@node-rs/argon2: the project uses ^1.0.0 and Basic Auth needs ^2.0.2, another major version: change the project's version first",
      ]);
      // What the removal of an extension leaves in the catalog does not stop the next one.
      const left = install(older, { usedInProject: () => false });
      expect([left.problems, left.warnings]).toEqual([[], []]);
      expect(rangeAfter(older, left)).toBe("^2.0.2");
    });

    it("keeps a version of the same major the project uses, and says so", () => {
      const project = installed();
      const result = update(project, { plan: asking("^2.1.0"), usedInProject: () => true });
      expect(result.problems).toEqual([]);
      expect(result.warnings).toEqual([
        "@node-rs/argon2: the project's ^2.0.2 is kept, the extension asks ^2.1.0",
      ]);
      expect(rangeAfter(project, result)).toBe("^2.0.2");
    });

    it("never touches a range the person changed, even when only the extension uses it", () => {
      const project = installed();
      project["pnpm-workspace.yaml"] = project["pnpm-workspace.yaml"]!.replace("^2.0.2", "^2.4.0");
      expect(update(project).problems).toEqual([refusal.replace("^2.0.2", "^2.4.0")]);
    });

    it("refuses while another extension still asks for the old major, not when both move together", () => {
      const project = installed();
      const lock = readLock(project[LOCK_FILE]);
      lock.extensions["acme--hash"] = {
        ...lock.extensions["neithly-com--basic-auth"]!,
        id: "acme/hash",
        tables: [],
        nodes: [],
        routes: [],
        apps: [],
      };
      project[LOCK_FILE] = JSON.stringify(lock);
      project["packages/acme--hash/package.json"] = JSON.stringify({
        dependencies: { "@node-rs/argon2": "catalog:" },
      });
      expect(update(project).problems).toEqual([refusal]);
      const together = new Map([["acme--hash", { "@node-rs/argon2": "^3.0.0" }]]);
      const both = update(project, { together });
      expect(both.problems).toEqual([]);
      expect(rangeAfter(project, both)).toBe("^3.0.0");
    });
  });

  it("follows in the lock a table the author renamed, and keeps the name a person gave (#1959)", () => {
    const table = (name: string) =>
      `export const users = defineTable(\n  snakeCase.table("${name}", {\n    id: uuid().primaryKey(),\n  }),\n);\n`;
    const old = { ...EXTENSION_FILES, "src/users.table.ts": table("basic_auth_users") };
    const next = { ...EXTENSION_FILES, "src/users.table.ts": table("basic_auth_people") };
    const from = (files: Record<string, string>) => (path: string) => files[path];
    const newer = plan(true);
    const update = (project: Record<string, string>) => {
      const result = install(project, {
        extension: { ...basicAuth, version: "1.1.0" },
        plan: {
          ...newer,
          operations: newer.operations.map((each) =>
            each.op === "table" ? { ...each, name: "basic_auth_people" } : each,
          ),
        },
        extensionFile: from(next),
        baseFile: from(old),
      });
      expect(result.problems).toEqual([]);
      const lock = readLock(applied(project, result.changes)[LOCK_FILE]);
      return [result.tables[0]?.name, lock.extensions["neithly-com--basic-auth"]?.tables[0]?.name];
    };
    const first = applied(PROJECT, install(PROJECT, { extensionFile: from(old) }).changes);
    expect(update(first)).toEqual(["basic_auth_people", "basic_auth_people"]);

    // Another change of the person in the file is merged with the new name.
    const file = "packages/neithly-com--basic-auth/src/users.table.ts";
    const touched = { ...first, [file]: `${first[file]}// mine\n` };
    expect(update(touched)).toEqual(["basic_auth_people", "basic_auth_people"]);

    const named = applied(
      PROJECT,
      install(PROJECT, {
        extensionFile: from(old),
        renames: { basic_auth_users: { name: "members" } },
      }).changes,
    );
    expect(update(named)).toEqual(["members", "members"]);
  });

  it("says a setting that changes in an application the person did not choose (#1960)", () => {
    const once = applied(PROJECT, install(PROJECT).changes);
    const project = {
      ...once,
      "apps/admin/package.json": PROJECT["apps/api/package.json"]!,
      "apps/admin/src/app.module.ts": APP_MODULE,
      "apps/admin/.env.example": "",
    };
    const off = { plan: plan(false), settings: { registration: false } };
    const admin = { folder: "admin", kind: "nestjs" };
    const api = { folder: "api", kind: "nestjs" };
    expect(install(project, { ...off, apps: [admin] }).warnings).toEqual([
      "The setting registration goes from true to false in apps/api too: an extension has the same settings in the whole project",
    ]);
    // Chosen with the other, or with the same setting: nothing to say.
    expect(install(project, { ...off, apps: [api, admin] }).warnings).toEqual([]);
    expect(install(project, { apps: [admin] }).warnings).toEqual([]);
  });
});

describe("the hook points of an application (ADR 0076)", () => {
  it("refuses what no point of the application takes, and writes nothing", () => {
    const { operations } = plan(true);
    const file = "src/password.ts";
    const more = planSchema.parse({
      plan: 1,
      settings: { registration: true },
      operations: [
        ...operations,
        { op: "workflow", file },
        { op: "hook", at: "api.imports@1", file },
        { op: "hook", at: "api.routes@1", file },
        { op: "provider", kind: "mail", name: "smtp", file },
      ],
    });
    const result = install(PROJECT, { plan: more });
    expect(result.problems).toEqual([
      "apps/api has no hook point for the workflow src/password.ts",
      "apps/api has no hook point for the hook api.imports@1",
      "api.routes@1 takes a route, not a hook",
      "apps/api has no hook point for a provider of the kind mail",
    ]);
    expect(result.changes).toEqual([]);
  });

  it("refuses a kind that declares no point, though the extension names it as a target", () => {
    const extension = extensionSchema.parse({ ...basicAuth, targets: ["nestjs", "vite"] });
    const result = install(PROJECT, { extension, apps: [{ folder: "site", kind: "vite" }] });
    expect(result.problems).toContain(
      "apps/site has no hook point for the route src/login.route.ts",
    );
    expect(result.changes).toEqual([]);
  });

  it("links every kind that declares points, and only those", () => {
    expect(Object.keys(SOCKETS)).toEqual(
      APP_KINDS.filter((kind) => kind.hookPoints).map((kind) => kind.id),
    );
  });
});

describe("an extension that brings a check of its own rules (ADR 0092)", () => {
  const checked = (on: Record<string, string>) =>
    install(on, {
      extension: extensionSchema.parse({
        manifest: 2,
        kind: "module",
        id: "alice/rules",
        name: "Rules",
        version: "1.0.0",
        targets: ["nestjs"],
      }),
      plan: planSchema.parse({
        plan: 1,
        settings: {},
        operations: [
          { op: "files", paths: ["src/rules.check.ts"] },
          { op: "check", file: "src/rules.check.ts" },
        ],
      }),
      settings: {},
      apps: [{ folder: "api", kind: "nestjs" }],
      extensionFile: () => "export default 1;\n",
    });

  it("keeps its checks in the lock, which an older tool then refuses, and wires nothing", () => {
    const result = checked(PROJECT);
    expect(result.problems).toEqual([]);
    const after = applied(PROJECT, result.changes);
    expect(after["packages/alice--rules/src/rules.check.ts"]).toBe("export default 1;\n");
    const lock = JSON.parse(after[LOCK_FILE]!);
    expect(lock.version).toBe(4);
    expect(readLock(after[LOCK_FILE]).extensions["alice--rules"]!.checks).toEqual([
      { file: "src/rules.check.ts" },
    ]);
    // The tool never imports a check into the application: the executor runs it.
    expect(after["apps/api/src/extensions.ts"] ?? "").not.toContain("rules.check");
  });
});

describe("an extension that hooks into its application (ADR 0076)", () => {
  const project = {
    ...PROJECT,
    "pnpm-workspace.yaml": PROJECT["pnpm-workspace.yaml"]!.replace(
      "catalog:\n",
      'catalog:\n  "@nestjs/core": ^12.3.2\n',
    ),
  };
  /** Adds `alice/<name>`, whose only contribution is a hook, or none. */
  const hooked = (
    on: Record<string, string>,
    name: string,
    hook: { order?: "first" | "last" } | null = {},
    folder = "api",
  ) => {
    const file = "src/audit.hook.ts";
    return install(on, {
      extension: extensionSchema.parse({
        manifest: 2,
        kind: "module",
        id: `alice/${name}`,
        name,
        version: "1.0.0",
        targets: ["nestjs"],
      }),
      plan: planSchema.parse({
        plan: 1,
        settings: {},
        operations: [
          { op: "files", paths: [file] },
          ...(hook ? [{ op: "hook", at: "nestjs.imports@1", file, ...hook }] : []),
        ],
      }),
      settings: {},
      apps: [{ folder, kind: "nestjs" }],
      extensionFile: () => "export default 1;\n",
    });
  };

  it("is listed with its hook, and gets the packages of the framework it imports", () => {
    const result = hooked(project, "audit");
    expect(result.problems).toEqual([]);
    const after = applied(project, result.changes);
    const list = after["apps/api/src/extensions.ts"];
    expect(list).toContain(`import aliceAudit0 from "@repo/alice--audit/src/audit.hook";`);
    expect(list).toContain("    hooks: [aliceAudit0],");
    for (const manifest of ["packages/alice--audit/package.json", "apps/api/package.json"]) {
      expect(JSON.parse(after[manifest]!).dependencies).toMatchObject({
        "@nestjs/common": "catalog:",
        "@nestjs/core": "catalog:",
      });
    }
    // Without it, the decorators of its module do not compile in the tests of the application.
    expect(JSON.parse(after["packages/alice--audit/tsconfig.json"]!)).toEqual({
      extends: "@repo/tsconfig/nest.json",
      include: ["src"],
    });
    expect(readLock(after[LOCK_FILE]).extensions["alice--audit"]!.hooks).toEqual([
      { at: "nestjs.imports@1", file: "src/audit.hook.ts" },
    ]);
    expect(hooked(PROJECT, "audit").problems).toEqual([
      "The catalog of pnpm-workspace.yaml has no @nestjs/core, which audit needs",
    ]);
  });

  it("makes the lock file one an older tool refuses, for as long as a hook is there", () => {
    const version = (files: Record<string, string>) => JSON.parse(files[LOCK_FILE]!).version;
    const without = applied(project, install(project).changes);
    expect(version(without)).toBe(1);
    const both = applied(without, hooked(without, "audit").changes);
    expect(version(both)).toBe(2);
    const removed = planRemove({
      slug: "alice--audit",
      deleteTables: false,
      projectFile: (path) => both[path],
      sdkFiles: SDK_FILES,
    });
    const after = applied(both, removed.changes);
    // As if it had never been there.
    expect(after[LOCK_FILE]).toBe(without[LOCK_FILE]);
    expect(Object.keys(after).filter((path) => path.includes("alice--audit"))).toEqual([]);
    expect(after["apps/api/src/extensions.ts"]).toBe(without["apps/api/src/extensions.ts"]);
  });

  it("says the point an update adds or takes away", () => {
    const once = applied(project, hooked(project, "audit", null).changes);
    const added = hooked(once, "audit");
    expect(added.warnings).toEqual(["It now plugs into nestjs.imports@1"]);
    const twice = applied(once, added.changes);
    expect(hooked(twice, "audit").warnings).toEqual([]);
    const gone = hooked(twice, "audit", null);
    expect(gone.warnings).toEqual(["It no longer plugs into nestjs.imports@1"]);
    const after = applied(twice, gone.changes);
    expect(after["apps/api/src/extensions.ts"]).not.toContain("hooks");
    expect(after).not.toHaveProperty(["packages/alice--audit/tsconfig.json"]);
  });

  it("comes among those of its application by what it asks, then by its key", () => {
    let now: Record<string, string> = {
      ...project,
      "apps/other/package.json": PROJECT["apps/api/package.json"]!,
      "apps/other/src/app.module.ts": APP_MODULE,
    };
    const add = (...asked: Parameters<typeof hooked> extends [unknown, ...infer R] ? R : never) => {
      const { changes, lock } = hooked(now, ...asked);
      now = applied(now, changes);
      return pluggedHooks(lock, `alice--${asked[0]}`);
    };
    const at = "nestjs.imports@1";
    expect(add("b")).toEqual([{ at, before: [], after: [] }]);
    expect(add("a", { order: "last" })).toEqual([{ at, before: ["alice--b"], after: [] }]);
    expect(add("z", { order: "first" })).toEqual([
      { at, before: [], after: ["alice--b", "alice--a"] },
    ]);
    expect(add("c")).toEqual([{ at, before: ["alice--z", "alice--b"], after: ["alice--a"] }]);
    expect(add("d", {}, "other")).toEqual([{ at, before: [], after: [] }]);
  });
});

describe("two extensions that answer the same route", () => {
  const other = extensionSchema.parse({ ...basicAuth, id: "alice/passkeys", name: "Passkeys" });
  const otherPlan = (path: string) =>
    planSchema.parse({
      plan: 1,
      settings: {},
      operations: [
        { op: "files", paths: ["src/login.route.ts"] },
        { op: "route", method: "POST", path, file: "src/login.route.ts" },
      ],
    });
  const second = { extension: other, settings: {} };
  const once = applied(PROJECT, install(PROJECT).changes);

  it("are refused, whatever the case, the last slash and the names of the parameters, and not on another method or path", () => {
    expect(install(once, { ...second, plan: otherPlan("/auth/login") }).problems).toEqual([
      "alice--passkeys and neithly-com--basic-auth would both answer POST /auth/login: give that route of neithly-com--basic-auth another path first",
    ]);
    // Express answers these from `/auth/login` too.
    for (const path of ["/Auth/Login", "/auth/login/"]) {
      expect(install(once, { ...second, plan: otherPlan(path) }).problems).toEqual([
        expect.stringContaining(`would both answer POST ${path}`),
      ]);
    }
    expect(install(once, { ...second, plan: otherPlan("/auth/passkey") }).problems).toEqual([]);

    const byId = applied(
      PROJECT,
      install(PROJECT, { ...second, plan: otherPlan("/u/:id") }).changes,
    );
    const bySlug = planSchema.parse({
      ...plan(true),
      operations: plan(true).operations.map((each) =>
        each.op === "route" && each.path === "/auth/login" ? { ...each, path: "/u/:slug" } : each,
      ),
    });
    expect(install(byId, { plan: bySlug }).problems).toEqual([
      expect.stringContaining("would both answer POST /u/:slug"),
    ]);
  });

  it("follow the paths the person gave: one moved leaves its place, and cannot take another's", () => {
    const moved = applied(
      once,
      planOverrides({
        slug: "neithly-com--basic-auth",
        overrides: { "POST /auth/login": { path: "/login" } },
        projectFile: (path) => once[path],
        sdkFiles: SDK_FILES,
      }).changes,
    );
    const added = install(moved, { ...second, plan: otherPlan("/auth/login") });
    expect(added.problems).toEqual([]);

    const both = applied(moved, added.changes);
    const back = planOverrides({
      slug: "neithly-com--basic-auth",
      overrides: {},
      projectFile: (path) => both[path],
      sdkFiles: SDK_FILES,
    });
    expect(back.problems).toEqual([expect.stringContaining("would both answer POST /auth/login")]);
    expect(back.changes).toEqual([]);
  });

  it("answer under their base address: the same route of two extensions is no clash under two bases", () => {
    const based = applied(PROJECT, install(PROJECT, { baseAddress: "/one" }).changes);
    const added = install(based, {
      ...second,
      plan: otherPlan("/auth/login"),
      baseAddress: "/two",
    });
    expect(added.problems).toEqual([]);
    const same = install(based, { ...second, plan: otherPlan("/auth/login"), baseAddress: "/one" });
    expect(same.problems).toEqual([
      expect.stringContaining("would both answer POST /one/auth/login"),
    ]);
  });

  it("may each be in an application of its own", () => {
    const two = {
      ...once,
      "apps/shop/package.json": PROJECT["apps/api/package.json"]!,
      "apps/shop/src/app.module.ts": APP_MODULE,
    };
    const apps = [{ folder: "shop", kind: "nestjs" }];
    expect(install(two, { ...second, plan: otherPlan("/auth/login"), apps }).problems).toEqual([]);
  });
});

describe("the files the tool writes for the extensions", () => {
  it("imports the module once in app.module.ts, after its imports", () => {
    const once = withExtensionsModule(APP_MODULE)!;
    expect(withExtensionsModule(once)).toBe(once);
    const lines = once.split("\n");
    expect(lines.indexOf(`import { ExtensionsModule } from "@repo/extension-sdk/nestjs";`)).toBe(
      lines.indexOf(`import { type ApiEnv, ENV, EnvModule } from "#src/env";`) + 1,
    );
  });

  it("lists no extension for an app that has none, and lends no db without a database", () => {
    const text = appRegistry({ version: 1, extensions: {} }, "api", false);
    expect(text).toContain("export const EXTENSIONS: InstalledExtension[] = [\n];");
    expect(text).not.toContain("#src/database");
  });
});

describe("the extensions an extension may ask a service of (ADR 0091)", () => {
  const entry = (id: string, extra: object = {}) => ({
    id,
    version: "1.0.0",
    settings: {},
    plan: "",
    apps: ["api"],
    source: { repository: id, folder: "", commit: "abc" },
    files: [],
    tables: [],
    env: [],
    routes: [],
    providers: [],
    nodes: [],
    overrides: {},
    ...extra,
  });
  const registry = (...entries: ReturnType<typeof entry>[]) =>
    appRegistry(
      {
        version: 3,
        extensions: Object.fromEntries(entries.map((each) => [each.id.replace("/", "--"), each])),
      },
      "api",
      false,
    );

  it("lists what an extension requires or integrates with, when it is on the application", () => {
    const text = registry(
      entry("neithly-com/basic-auth", { provides: ["auth.user@1"] }),
      entry("neithly-com/profiles"),
      entry("neithly-com/permissions", {
        requires: [{ capability: "auth.user@1" }, { extension: "neithly-com/profiles" }],
        integrates: [{ extension: "neithly-com/scope" }],
      }),
    );
    expect(text).toContain(`    uses: ["neithly-com--basic-auth","neithly-com--profiles"],`);
  });

  it("leaves out what is not installed on this application, and writes nothing without any", () => {
    const text = registry(
      entry("neithly-com/permissions", {
        requires: [{ extension: "neithly-com/profiles" }],
        integrates: [{ extension: "neithly-com/scope" }],
      }),
      entry("neithly-com/profiles", { apps: ["shop"] }),
    );
    expect(text).not.toContain("uses:");
  });
});

describe("the removal message of an extension (ADR 0091)", () => {
  const lockedRemoval = (extension: unknown, files: Record<string, string> = {}) => {
    const { changes } = install(PROJECT, {
      extension: extensionSchema.parse(extension),
      extensionFile: (path) => EXTENSION_FILES[path] ?? files[path],
    });
    const lock = changes.find((change) => change.path === LOCK_FILE)!;
    return Object.values(readLock(lock.content!).extensions)[0]!.removal;
  };
  const base = { ...basicAuth, manifest: 2 };

  it("copies a direct text to the lock, the same in each language", () => {
    expect(
      lockedRemoval({ ...base, removal: { title: "Rights close", text: "Nothing opens." } }),
    ).toEqual({
      title: { en: "Rights close", fr: "Rights close" },
      text: { en: "Nothing opens.", fr: "Nothing opens." },
    });
  });

  it("reads a key in the language files of the extension, English where the console's language lacks it", () => {
    expect(
      lockedRemoval(
        { ...base, removal: { title: { key: "removal.title" }, text: { en: "E", fr: "F" } } },
        {
          "locales/en.json": JSON.stringify({ removal: { title: "Rights close" } }),
          "locales/fr.json": JSON.stringify({ other: "x" }),
        },
      ),
    ).toEqual({
      title: { en: "Rights close", fr: "Rights close" },
      text: { en: "E", fr: "F" },
    });
  });

  it("copies the table of what closes, its titles read in each language", () => {
    const removal = lockedRemoval({
      ...base,
      removal: {
        title: "Rights close",
        text: "Nothing opens.",
        list: {
          document: "permissions.json",
          path: "rules.*.*.*",
          when: [{ path: "$", equals: "granted" }],
          columns: [
            { title: { en: "Table", fr: "Table" }, capture: 1 },
            { title: "Effect", text: "closed" },
          ],
        },
      },
    });
    expect(removal?.list).toMatchObject({
      document: "permissions.json",
      path: "rules.*.*.*",
      columns: [
        { title: { en: "Table", fr: "Table" }, capture: 1 },
        { title: { en: "Effect", fr: "Effect" }, text: { en: "closed", fr: "closed" } },
      ],
    });
  });

  it("writes nothing when the extension says none", () => {
    expect(lockedRemoval(base)).toBeUndefined();
  });
});

describe("the runtime of the extensions in a project (ADR 0068)", () => {
  const SDK = "packages/extension-sdk";
  /** A project an older tool wrote the runtime of, with a file of its own formatting. */
  const older = (): Record<string, string> => ({
    ...applied(PROJECT, install(PROJECT).changes),
    [`${SDK}/src/index.ts`]: "export const old = 1;\n",
  });

  it("is brought up to date by an update, a removal and a change of a route", () => {
    const project = older();
    const projectFile = (path: string) => project[path];
    const slug = "neithly-com--basic-auth";
    for (const { changes } of [
      install(project),
      planRemove({ slug, deleteTables: false, projectFile, sdkFiles: SDK_FILES }),
      planOverrides({
        slug,
        overrides: { "POST /auth/login": { path: "/login" } },
        projectFile,
        sdkFiles: SDK_FILES,
      }),
    ]) {
      expect(changes).toContainEqual({ path: `${SDK}/src/index.ts`, content: "export {};\n" });
      expect(changes.map((change) => change.path)).not.toContain(`${SDK}/package.json`);
    }
  });

  it("leaves a manifest the formatter of the project wrote its own way", () => {
    const manifest = { name: "@repo/extension-sdk", include: ["src"] };
    const sdkFiles = [{ path: "package.json", content: JSON.stringify(manifest, null, 2) }];
    const project = {
      ...PROJECT,
      [`${SDK}/package.json`]: `{ "include": ["src"], "name": "@repo/extension-sdk" }\n`,
    };
    expect(
      install(project, { sdkFiles }).changes.filter((change) => change.path.startsWith(SDK)),
    ).toEqual([]);
  });
});

describe("the names of the nodes of an extension (ADR 0068)", () => {
  it("are those of the extension and of its files, as code can write them", () => {
    expect(nodesObject("neithly-com--basic-auth")).toBe("BasicAuth");
    // JavaScript has it: importing it would hide the other.
    expect(nodesObject("ada--date")).toBe("DateExtension");
    expect(nodesObject("ada--crypto")).toBe("CryptoExtension");
    // The type the file of an application imports beside the objects.
    expect(nodesObject("ada--installed-extension")).toBe("InstalledExtensionExtension");
    expect(nodesObject("ada--2fa")).toBe("_2fa");
    expect(nodeFunction("src/deep/hash-password.node.ts")).toBe("hashPassword");
    expect(nodeFunction("src/2fa.node.ts")).toBe("_2fa");
  });

  it("refuses two nodes of one name", () => {
    const twice = plan(true);
    const files = { ...EXTENSION_FILES, "src/other/hash_password.node.ts": "export default 5;\n" };
    twice.operations.push(
      { op: "files", paths: ["src/other/hash_password.node.ts"] },
      { op: "node", file: "src/other/hash_password.node.ts", category: "auth" },
    );
    expect(
      install(PROJECT, {
        plan: twice,
        extensionFile: (path) => files[path as keyof typeof files],
      }).problems,
    ).toEqual([
      "src/other/hash_password.node.ts and src/hash-password.node.ts would both be called BasicAuth.hashPassword",
    ]);
  });

  it("refuses two extensions of an application under one name", () => {
    const project = applied(PROJECT, install(PROJECT).changes);
    const other = extensionSchema.parse({ ...basicAuth, id: "ada/basic-auth" });
    // The rule of the names refuses it first when the two have the same id.
    expect(install(project, { extension: other }).problems.join()).toContain("has its name");

    const lock = readLock(project[LOCK_FILE]);
    const installed = lock.extensions["neithly-com--basic-auth"]!;
    lock.extensions["ada--basic-2"] = { ...installed, tables: [] };
    project[LOCK_FILE] = JSON.stringify(lock);
    const same = extensionSchema.parse({ ...basicAuth, id: "ada/basic2" });
    expect(install(project, { extension: same }).problems).toContain(
      "The nodes of ada--basic2 and of ada--basic-2 would both be called Basic2",
    );
  });
});

describe("removing a module", () => {
  const installed = () => applied(PROJECT, install(PROJECT).changes);

  it("takes away its package and what links the project to it, and keeps its tables", () => {
    const once = installed();
    const result = planRemove({
      slug: "neithly-com--basic-auth",
      deleteTables: false,
      projectFile: (path) => once[path],
      sdkFiles: SDK_FILES,
    });
    const after = applied(once, result.changes);

    expect(result.problems).toEqual([]);
    expect(result.tables).toEqual([{ name: "basic_auth_users", kept: true }]);
    expect(
      Object.keys(after).filter((path) => path.startsWith("packages/neithly-com--basic-auth/")),
    ).toEqual([]);
    expect(after["packages/db/src/kept/neithly-com--basic-auth/users.table.ts"]).toBe(
      EXTENSION_FILES["src/users.table.ts"],
    );
    expect(after["packages/db/src/extensions.ts"]).toContain(
      `export { users as basicAuthUsers } from "./kept/neithly-com--basic-auth/users.table";`,
    );
    expect(after["packages/db/src/extensions.ts"]).not.toContain("@repo/neithly-com--basic-auth");
    expect(JSON.parse(after["packages/db/package.json"]!).dependencies).toEqual({
      "@repo/extension-sdk": "workspace:*",
    });
    expect(JSON.parse(after["apps/api/package.json"]!).dependencies).not.toHaveProperty(
      "@repo/neithly-com--basic-auth",
    );
    expect(after["apps/api/.env.example"]).toBe("PORT=3000\n");
    expect(after["apps/api/src/extensions.ts"]).not.toContain("basic");
    const lock = readLock(after[LOCK_FILE]);
    expect(lock.extensions).toEqual({});
    expect(lock.kept).toEqual({
      "neithly-com--basic-auth": {
        tables: [{ name: "basic_auth_users", file: "src/users.table.ts" }],
      },
    });
  });

  it("takes its kept tables back when added again", () => {
    const once = installed();
    const removed = applied(
      once,
      planRemove({
        slug: "neithly-com--basic-auth",
        deleteTables: false,
        projectFile: (path) => once[path],
        sdkFiles: SDK_FILES,
      }).changes,
    );
    const again = applied(removed, install(removed).changes);

    expect(again["packages/db/src/kept/neithly-com--basic-auth/users.table.ts"]).toBeUndefined();
    expect(again["packages/db/src/extensions.ts"]).toBe(once["packages/db/src/extensions.ts"]);
    expect(readLock(again[LOCK_FILE]).kept).toBeUndefined();
  });

  it("declares its kept tables under the names they had when added again (#1712)", () => {
    const table = `export const users = defineTable(\n  snakeCase.table("basic_auth_users", {\n    id: uuid().primaryKey(),\n    email: text().notNull(),\n  }),\n);\n`;
    const files: Record<string, string> = { ...EXTENSION_FILES, "src/users.table.ts": table };
    const extensionFile = (path: string) => files[path];
    const once = applied(
      PROJECT,
      install(PROJECT, {
        extensionFile,
        renames: { basic_auth_users: { name: "members", columns: { email: "mail" } } },
      }).changes,
    );
    const removed = applied(
      once,
      planRemove({
        slug: "neithly-com--basic-auth",
        deleteTables: false,
        projectFile: (path) => once[path],
        sdkFiles: SDK_FILES,
      }).changes,
    );

    const result = install(removed, { extensionFile });
    expect(result.problems).toEqual([]);
    expect(result.tables).toEqual([
      expect.objectContaining({
        name: "members",
        columns: [
          { key: "id", name: "id", type: "uuid" },
          { key: "email", name: "mail", type: "text" },
        ],
      }),
    ]);
  });

  it("keeps the other names when one column is typed again (#1712)", () => {
    const table = `export const users = defineTable(\n  snakeCase.table("basic_auth_users", {\n    id: uuid().primaryKey(),\n    email: text().notNull(),\n  }),\n);\n`;
    const files: Record<string, string> = { ...EXTENSION_FILES, "src/users.table.ts": table };
    const extensionFile = (path: string) => files[path];
    const once = applied(
      PROJECT,
      install(PROJECT, {
        extensionFile,
        renames: { basic_auth_users: { columns: { email: "mail" } } },
      }).changes,
    );
    const removed = applied(
      once,
      planRemove({
        slug: "neithly-com--basic-auth",
        deleteTables: false,
        projectFile: (path) => once[path],
        sdkFiles: SDK_FILES,
      }).changes,
    );

    const result = install(removed, {
      extensionFile,
      renames: { basic_auth_users: { columns: { id: "key" } } },
    });
    expect(result.tables[0]?.columns).toEqual([
      { key: "id", name: "key", type: "uuid" },
      { key: "email", name: "mail", type: "text" },
    ]);
  });

  it("drops its tables with it when asked", () => {
    const once = installed();
    const result = planRemove({
      slug: "neithly-com--basic-auth",
      deleteTables: true,
      projectFile: (path) => once[path],
      sdkFiles: SDK_FILES,
    });
    const after = applied(once, result.changes);

    expect(result.tables).toEqual([{ name: "basic_auth_users", kept: false }]);
    expect(Object.keys(after).some((path) => path.includes("kept/"))).toBe(false);
    expect(after["packages/db/src/extensions.ts"]).not.toContain("users.table");
    expect(readLock(after[LOCK_FILE]).kept).toBeUndefined();
  });

  it("says a module the branch does not have", () => {
    expect(
      planRemove({
        slug: "neithly-com--basic-auth",
        deleteTables: false,
        projectFile: (path) => PROJECT[path],
        sdkFiles: SDK_FILES,
      }).problems,
    ).toEqual(["The branch has no extension neithly-com--basic-auth"]);
  });
});

describe("overriding the routes of a module", () => {
  it("keeps them in the lock file and the lists of the apps, and through an update", () => {
    const once = applied(PROJECT, install(PROJECT).changes);
    const result = planOverrides({
      slug: "neithly-com--basic-auth",
      overrides: {
        "POST /auth/login": { path: "/login", rateLimit: { requests: 3, seconds: 60 } },
        "POST /auth/register": {},
      },
      projectFile: (path) => once[path],
      sdkFiles: SDK_FILES,
    });
    const after = applied(once, result.changes);

    expect(result.problems).toEqual([]);
    expect(result.changes.map((change) => change.path).sort()).toEqual([
      "apps/api/src/extensions.ts",
      LOCK_FILE,
    ]);
    expect(readLock(after[LOCK_FILE]).extensions["neithly-com--basic-auth"]?.overrides).toEqual({
      "POST /auth/login": { path: "/login", rateLimit: { requests: 3, seconds: 60 } },
    });
    expect(after["apps/api/src/extensions.ts"]).toContain(`"path":"/login"`);

    const updated = install(after, { extension: { ...basicAuth, version: "1.1.0" } });
    expect(
      readLock(applied(after, updated.changes)[LOCK_FILE]).extensions["neithly-com--basic-auth"]
        ?.overrides,
    ).toEqual({ "POST /auth/login": { path: "/login", rateLimit: { requests: 3, seconds: 60 } } });
  });

  it("drops the override of a route a new version no longer has, and says so", () => {
    const once = applied(PROJECT, install(PROJECT).changes);
    const after = applied(
      once,
      planOverrides({
        slug: "neithly-com--basic-auth",
        overrides: { "POST /auth/register": { access: "key" } },
        projectFile: (path) => once[path],
        sdkFiles: SDK_FILES,
      }).changes,
    );
    const result = install(after, { plan: plan(false), settings: { registration: false } });
    expect(result.warnings).toContain(
      "POST /auth/register is gone from this version: its override goes too",
    );
    expect(result.lock.extensions["neithly-com--basic-auth"]?.overrides).toEqual({});
  });

  it("refuses a route the module does not have, and two routes on one path", () => {
    const once = applied(PROJECT, install(PROJECT).changes);
    const overrides = (value: Record<string, { path?: `/${string}` }>) =>
      planOverrides({
        slug: "neithly-com--basic-auth",
        overrides: value,
        projectFile: (path) => once[path],
        sdkFiles: SDK_FILES,
      }).problems;
    expect(overrides({ "GET /nowhere": { path: "/x" } })).toEqual([
      "neithly-com--basic-auth has no route GET /nowhere",
    ]);
    expect(overrides({ "POST /auth/register": { path: "/auth/login" } })).toEqual([
      "POST /auth/register and POST /auth/login would both answer POST /auth/login",
    ]);
  });
});

describe("a project made before the rename to Neithly Studio", () => {
  it("moves its lock to the new name at the next change, and tells its bootstrap script", () => {
    const first = install(PROJECT);
    const made = new Map(Object.entries(PROJECT));
    for (const { path, content } of first.changes) {
      if (content !== null) made.set(path, content);
    }
    made.set(OLD_LOCK_FILE, made.get(LOCK_FILE)!);
    made.delete(LOCK_FILE);
    made.set("scripts/bootstrap.ts", `join(root, "${OLD_LOCK_FILE}")`);

    const removed = planRemove({
      slug: Object.keys(first.lock.extensions)[0]!,
      deleteTables: true,
      projectFile: (path) => made.get(path),
      sdkFiles: SDK_FILES,
    });

    const after = new Map(removed.changes.map(({ path, content }) => [path, content]));
    expect(after.get(OLD_LOCK_FILE)).toBeNull();
    expect(readLock(after.get(LOCK_FILE)!).extensions).toEqual({});
    expect(after.get("scripts/bootstrap.ts")).toBe(`join(root, "${LOCK_FILE}")`);
  });

  it("leaves a bootstrap script that already reads both names", () => {
    const first = install(PROJECT);
    const made = new Map(Object.entries(PROJECT));
    for (const { path, content } of first.changes) {
      if (content !== null) made.set(path, content);
    }
    made.set(OLD_LOCK_FILE, made.get(LOCK_FILE)!);
    made.delete(LOCK_FILE);
    made.set("scripts/bootstrap.ts", `["${LOCK_FILE}", "${OLD_LOCK_FILE}"]`);

    const removed = planRemove({
      slug: Object.keys(first.lock.extensions)[0]!,
      deleteTables: true,
      projectFile: (path) => made.get(path),
      sdkFiles: SDK_FILES,
    });

    const after = new Map(removed.changes.map(({ path, content }) => [path, content]));
    expect(after.get(OLD_LOCK_FILE)).toBeNull();
    expect(readLock(after.get(LOCK_FILE)!).extensions).toEqual({});
    expect(after.has("scripts/bootstrap.ts")).toBe(false);
  });
});

describe("the install of Permissions and of Scope", () => {
  const core = extensionSchema.parse({
    manifest: 2,
    kind: "module",
    id: "neithly-com/permissions",
    name: "Permissions",
    version: "1.0.0",
    targets: ["nestjs"],
  });
  const scope = extensionSchema.parse({ ...core, id: "neithly-com/scope", name: "Scope" });
  const filesPlan = planSchema.parse({
    plan: 1,
    settings: {},
    operations: [{ op: "files", paths: ["data/permissions.json"] }],
  });
  const SHIPPED = `${JSON.stringify({
    version: 1,
    adminBypass: true,
    scoped: false,
    defaultRole: "r_user",
    tables: [],
    roles: [
      { id: "r_admin", name: "Admin", system: true },
      { id: "r_user", name: "User" },
    ],
    rules: {},
  })}\n`;
  const RULES = "packages/neithly-com--permissions/data/permissions.json";
  const installWith = (
    extension: typeof core,
    project: Record<string, string>,
    shipped: Record<string, string>,
  ) =>
    install(project, {
      extension,
      plan: filesPlan,
      settings: {},
      extensionFile: (path) => shipped[path],
    });

  it("keeps the roles the project had at the first install of Permissions", () => {
    const project = {
      ...PROJECT,
      "packages/db/src/roles.ts": `export const ROLES = ["admin", "Shop Manager"] as const;\n`,
    };
    const result = installWith(core, project, { "data/permissions.json": SHIPPED });
    expect(result.problems).toEqual([]);
    const written = result.changes.find((change) => change.path === RULES)?.content;
    const roles = JSON.parse(written ?? "{}").roles;
    expect(roles.map((role: { name: string }) => role.name)).toEqual([
      "admin",
      "User",
      "Shop Manager",
    ]);
  });

  it("says which spelling of a role the first install does not keep (#1748)", () => {
    const project = {
      ...PROJECT,
      "packages/db/src/roles.ts": `export const ROLES = ["admin", "Admin"] as const;\n`,
    };
    const result = installWith(core, project, { "data/permissions.json": SHIPPED });
    expect(result.warnings).toContain(
      messageText({ code: "spellingDropped", kept: "admin", dropped: "Admin" }),
    );
  });

  it("does not adopt again on an update: the file the project holds is kept", () => {
    const project = {
      ...PROJECT,
      "packages/db/src/roles.ts": `export const ROLES = ["Shop Manager"] as const;\n`,
      [RULES]: SHIPPED,
    };
    const first = installWith(core, project, { "data/permissions.json": SHIPPED });
    const lock = first.changes.find((change) => change.path === LOCK_FILE)?.content;
    const updated = installWith(
      core,
      { ...project, ...(lock ? { [LOCK_FILE]: lock } : {}) },
      { "data/permissions.json": SHIPPED },
    );
    expect(updated.changes.find((change) => change.path === RULES)).toBeUndefined();
  });

  it("writes the file as shipped when the project had no role", () => {
    const result = installWith(core, PROJECT, { "data/permissions.json": SHIPPED });
    expect(result.changes.find((change) => change.path === RULES)?.content).toBe(SHIPPED);
  });

  it("marks the rules as narrowed by Scope when Scope is installed", () => {
    const project = { ...PROJECT, [RULES]: SHIPPED };
    const result = installWith(scope, project, { "data/permissions.json": "{}\n" });
    const marked = result.changes.find((change) => change.path === RULES)?.content;
    expect(JSON.parse(marked ?? "{}").scoped).toBe(true);
  });

  describe("removing Scope", () => {
    const scopeInstalled = (rules: string) => {
      const project = { ...PROJECT, [RULES]: SHIPPED };
      const result = installWith(scope, project, { "data/permissions.json": "{}\n" });
      return { ...applied(project, result.changes), [RULES]: rules };
    };
    const removeScope = (project: Record<string, string>) =>
      planRemove({
        slug: "neithly-com--scope",
        deleteTables: true,
        projectFile: (path) => project[path],
        sdkFiles: SDK_FILES,
      });

    it("writes the mark when the rules lack it, so that the rights close", () => {
      const removed = removeScope(scopeInstalled(SHIPPED));
      expect(removed.problems).toEqual([]);
      const written = removed.changes.find((change) => change.path === RULES)?.content;
      expect(JSON.parse(written ?? "{}").scoped).toBe(true);
    });

    it("leaves the rules as they are when they are marked", () => {
      const marked = `${JSON.stringify({ ...JSON.parse(SHIPPED), scoped: true })}\n`;
      const removed = removeScope(scopeInstalled(marked));
      expect(removed.changes.find((change) => change.path === RULES)).toBeUndefined();
    });

    it("refuses when Permissions is installed and its rules are not there to read", () => {
      const withCore = installWith(core, PROJECT, { "data/permissions.json": SHIPPED });
      const base = applied(PROJECT, withCore.changes);
      const both = applied(
        base,
        installWith(scope, base, { "data/permissions.json": "{}\n" }).changes,
      );
      const withoutRules = Object.fromEntries(
        Object.entries(both).filter(([path]) => path !== RULES),
      );
      const removed = removeScope(withoutRules);
      expect(removed.problems.join("\n")).toContain("would open the rights");
    });

    it("refuses when the rules cannot be read: it could not close the rights", () => {
      const removed = removeScope(scopeInstalled("{ nope"));
      expect(removed.problems.join("\n")).toContain("would open the rights");
    });
  });

  it("says so when Scope is installed and Permissions is not", () => {
    const result = installWith(scope, PROJECT, { "data/permissions.json": "{}\n" });
    expect(result.warnings.join("\n")).toContain("Permissions is not installed");
  });

  it("says so when the rules cannot be read, and does not touch them", () => {
    const project = { ...PROJECT, [RULES]: "{ nope" };
    const result = installWith(scope, project, { "data/permissions.json": "{}\n" });
    expect(result.warnings.join("\n")).toContain("without its mark");
    expect(result.changes.find((change) => change.path === RULES)).toBeUndefined();
  });
});
