import { describe, expect, it } from "vitest";

import { type InstallInput, LOCK_FILE, planInstall, planRemove, readLock } from "./apply";
import { type BuildDefinition, buildPlans } from "./build";
import { checkExtension } from "./check";
import { extensionSchema } from "./extension";
import { asInstalled, isShortWriting, withTablePrefix } from "./short-writing";

const BASIC_AUTH = { slug: "basic-auth", key: "ada--basic-auth" };

const definition: BuildDefinition = {
  id: "ada/basic-auth",
  targets: ["nestjs"],
  settings: {
    registration: { type: "boolean", default: true },
    secret: { type: "secret", env: "BASIC_AUTH_SECRET", generate: 32 },
    tokenTtl: { type: "number", env: "BASIC_AUTH_TOKEN_TTL", default: 3600 },
  },
};

const SHORT: Record<string, string> = {
  "src/hash.node.ts": `import { field, node } from "@neithly-com/sdk";

export default node(
  "Hash a password",
  { input: { password: field("Password", z.string()) } },
  async ({ input }) => {
    const log = { category: "not this one" };
    return { hash: input.password, log };
  },
);
`,
  "src/login.route.ts": `import { route } from "@neithly-com/sdk";
import { users } from "./users.table";

export default route.post("/auth/login", { access: "public" }, async ({ db }) => {
  const other = { method: "GET", path: "/elsewhere" };
  return db.select().from(users);
});
`,
  "src/users.table.ts": `import { secret, table } from "@neithly-com/sdk/table";

export const users = table("users", {
  id: uuid().primaryKey(),
  passwordHash: secret(text().notNull()),
});
`,
};

const SHORT_SIGN_IN: Record<string, string> = {
  "src/basic.provider.ts": `import { signIn } from "@neithly-com/sdk";

export default signIn("Email and password", async ({ request, db }) => {
  const own = { kind: "roles", name: "not this one" };
  return request.headers.authorization ? { id: "u1", own, db } : null;
});
`,
  "src/roles.provider.ts": `import { roles } from "@neithly-com/sdk";

export default roles("Roles of the rules", ({ userId }) => userId);
`,
  "src/stop.hook.ts": `import { hook } from "@neithly-com/sdk";

export default hook.beforeRequest({ order: "first" }, ({ request }) => {
  const own = { order: "last", at: "noon" };
  return request.path === "/stop" ? { status: 418, body: own } : undefined;
});
`,
  "src/clear.hook.ts": `import { hook } from "@neithly-com/sdk";

export default hook.personCreated(async ({ person, db }) => {
  const own = { order: "first" };
  await db.delete(person.id, own);
});
`,
  "src/audit.hook.ts": `import { hook } from "@neithly-com/sdk";

export default hook.nestModule(AuditModule, { order: "last" });
`,
  "src/rules.check.ts": `import { check } from "@neithly-com/sdk";

export default check("Rules point to existing roles", async ({ read, problem }) => {});
`,
};

const LONG_SIGN_IN: Record<string, string> = {
  "src/basic.provider.ts": `export default defineProvider({ kind: "auth", name: "email-and-password" });\n`,
  "src/roles.provider.ts": `export default defineProvider({ kind: "roles", name: "roles-of-the-rules" });\n`,
  "src/stop.hook.ts": `export default defineHook({ at: "api.request@1", order: "first", run });\n`,
  "src/clear.hook.ts": `export default defineHook({ at: "api.person-created@1", run });\n`,
  "src/audit.hook.ts": `export default defineHook({ at: "nestjs.imports@1", order: "last", module });\n`,
  "src/rules.check.ts": `export default defineCheck({ name: "rules", run });\n`,
};

const LONG: Record<string, string> = {
  "src/hash.node.ts": `export default defineNode({ name: "Hash a password", category: "basic-auth" });\n`,
  "src/login.route.ts": `export default defineRoute({ method: "POST", path: "/auth/login" });\n`,
  "src/users.table.ts": `export const users = defineTable(snakeCase.table("basic_auth_users", {}));\n`,
};

const PROJECT: Record<string, string> = {
  "pnpm-workspace.yaml": "catalog:\n  drizzle-orm: 1.0.0-rc.5\n  zod: ^4.6.7\n",
  "apps/api/package.json": `{ "name": "api" }\n`,
  "apps/api/src/app.module.ts": `import { Module } from "@nestjs/common";\n\n@Module({ imports: [] })\nexport class AppModule {}\n`,
  "apps/api/src/database.ts": "export const DB = Symbol();\n",
  "packages/db/src/schema.ts": "export {};\n",
  "packages/db/package.json": `{ "name": "@repo/db" }\n`,
};

const manifest = {
  manifest: 2,
  kind: "module",
  id: "ada/basic-auth",
  name: "Basic Auth",
  version: "1.0.0",
  targets: ["nestjs"],
  settings: definition.settings,
};
const KEY = "ada--basic-auth";

function install(
  project: Record<string, string>,
  files: Record<string, string>,
  more: Partial<InstallInput> = {},
) {
  const { changes, problems, merges } = planInstall({
    extension: extensionSchema.parse(manifest),
    plan: buildPlans(definition, files).plans[0]!.plan,
    settings: { registration: true },
    apps: [{ folder: "api", kind: "nestjs" }],
    source: { repository: "ada/basic-auth", folder: "", commit: "c".repeat(40) },
    extensionFile: (path) => files[path],
    projectFile: (path) => project[path],
    sdkFiles: [{ path: "src/index.ts", content: "export {};\n" }],
    ...more,
  });
  expect(problems).toEqual([]);
  return { after: applied(project, changes), merges };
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

describe("building an extension in short functions", () => {
  it("gives the plans of the same extension in the older writing", () => {
    const short = buildPlans(definition, SHORT);

    expect(short.problems).toEqual([]);
    expect(short).toEqual(buildPlans(definition, LONG));
  });

  it("gives the plans of a sign-in, the hooks and a check, as the older writing does", () => {
    const short = buildPlans(definition, SHORT_SIGN_IN);

    expect(short.problems).toEqual([]);
    expect(short).toEqual(buildPlans(definition, LONG_SIGN_IN));
    expect(short.plans[0]!.plan.operations).toContainEqual({
      op: "provider",
      kind: "auth",
      name: "email-and-password",
      file: "src/basic.provider.ts",
    });
  });

  it("says a sign-in or a hook it cannot read", () => {
    const { problems, plans } = buildPlans(definition, {
      "src/a.provider.ts": "export default signIn(NAME, () => null);\n",
      "src/b.hook.ts": "export default hook.somethingElse(() => 1);\n",
    });

    expect(problems).toEqual([
      "src/a.provider.ts: its kind and its name are not written as strings",
      "src/b.hook.ts: its hook point is not written as a string, as nestjs.imports@1",
    ]);
    expect(
      plans[0]!.plan.operations.filter(({ op }) => op === "provider" || op === "hook"),
    ).toEqual([]);
  });

  it("takes the category a node says itself", () => {
    const files = {
      "src/hash.node.ts": `export default node("Hash", { category: "auth", input: {} }, () => 1);\n`,
    };

    expect(buildPlans(definition, files).plans[0]!.plan.operations).toContainEqual({
      op: "node",
      file: "src/hash.node.ts",
      category: "auth",
    });
  });

  it("says a path or a name it cannot read", () => {
    const { problems } = buildPlans(definition, {
      "src/a.route.ts": "export default route.get(PATH, {}, () => 1);\n",
      "src/a.table.ts": `import { table } from "@neithly-com/sdk/table";\nexport const a = table(NAME, {});\n`,
    });

    expect(problems).toEqual([
      "src/a.table.ts: no table name written as a string",
      "src/a.route.ts: its method and its path are not written as strings",
    ]);
  });
});

describe("a route whose path is not written in its call", () => {
  it("is said, and never given the path of something in its handler", () => {
    const text = SHORT["src/login.route.ts"]!.replace('"/auth/login"', "PATH");
    const { plans, problems } = buildPlans(definition, { "src/login.route.ts": text });
    expect(problems).toEqual([
      "src/login.route.ts: its method and its path are not written as strings",
    ]);
    expect(plans[0]!.plan.operations.filter(({ op }) => op === "route")).toEqual([]);
  });
});

describe("the prefix of a table", () => {
  const from = `import { table } from "@neithly-com/sdk/table";\n`;

  it("is put once, on every table of the file", () => {
    const text = `${from}const a = table("users", {});\nconst b = table(\n  'basic_auth_roles', {});\n`;
    const once = withTablePrefix(text, "basic-auth");

    expect(once).toContain(`table("basic_auth_users", {})`);
    expect(once).toContain(`table(\n  'basic_auth_roles', {})`);
    expect(withTablePrefix(once, "basic-auth")).toBe(once);
  });

  it("is not put on a table of Drizzle, which says its whole name", () => {
    const older = `const a = snakeCase.table("users", {});\n`;

    expect(withTablePrefix(older, "basic-auth")).toBe(older);
    expect(withTablePrefix(`${from}${older}`, "basic-auth")).toBe(`${from}${older}`);
  });
});

describe("installing an extension in short functions", () => {
  it("writes the whole name of its table, and the SDK by its name in the project", () => {
    const { after } = install(PROJECT, SHORT);

    expect(after[`packages/${KEY}/src/users.table.ts`]).toBe(
      SHORT["src/users.table.ts"]!.replace(
        "@neithly-com/sdk/table",
        "@repo/extension-sdk/table",
      ).replace(`table("users"`, `table("basic_auth_users"`),
    );
    expect(after[`packages/${KEY}/src/login.route.ts`]).toContain(`from "@repo/extension-sdk";`);
    expect(readLock(after[LOCK_FILE]).extensions[KEY]!.tables).toEqual([
      { name: "basic_auth_users", file: "src/users.table.ts" },
    ]);
  });

  it("tells the application how to read its settings kept in a variable, never their value", () => {
    const { after } = install(PROJECT, SHORT);
    const variables = {
      secret: { env: "BASIC_AUTH_SECRET", type: "secret", length: 32 },
      tokenTtl: { env: "BASIC_AUTH_TOKEN_TTL", type: "number", default: 3600 },
    };

    expect(after["apps/api/src/extensions.ts"]).toContain(
      `    variables: ${JSON.stringify(variables)},\n`,
    );
    // An older tool would drop them as it writes the file again: it refuses it instead.
    expect(JSON.parse(after[LOCK_FILE]!).version).toBe(5);
  });

  it("leaves an extension of the older writing, and its lock, as they were", () => {
    const { after } = install(PROJECT, LONG);

    expect(after[`packages/${KEY}/src/users.table.ts`]).toBe(LONG["src/users.table.ts"]);
    expect(after["apps/api/src/extensions.ts"]).not.toContain("variables");
    expect(JSON.parse(after[LOCK_FILE]!).version).toBe(1);
  });

  it("renames its table and a secret column as a person asks", () => {
    const { after } = install(PROJECT, SHORT, {
      renames: { basic_auth_users: { name: "members", columns: { passwordHash: "hash" } } },
    });
    const text = after[`packages/${KEY}/src/users.table.ts`];

    expect(text).toContain(`table("members", {`);
    expect(text).toContain(`passwordHash: secret(text("hash").notNull())`);
  });

  it("updates a file nobody touched without a merge, and merges one a person changed", () => {
    const baseFile = (path: string) => SHORT[path];
    const { after } = install(PROJECT, SHORT);
    const newer = {
      ...SHORT,
      "src/users.table.ts": SHORT["src/users.table.ts"]!.replace("  id:", "  name: text(),\n  id:"),
    };

    const update = install(after, newer, { baseFile });
    expect(update.merges).toEqual([]);
    expect(update.after[`packages/${KEY}/src/users.table.ts`]).toContain(
      `table("basic_auth_users", {\n  name: text(),`,
    );

    const path = `packages/${KEY}/src/users.table.ts`;
    const changed = { ...after, [path]: `// Mine.\n${after[path]}` };
    const [merge] = install(changed, newer, { baseFile }).merges;
    expect(merge).toMatchObject({ path, ancestor: after[path], ours: changed[path] });
  });

  it("keeps its table under its name when it is removed without its data", () => {
    const { after } = install(PROJECT, SHORT);
    const { changes, problems } = planRemove({
      slug: KEY,
      deleteTables: false,
      projectFile: (path) => after[path],
      sdkFiles: [],
    });

    expect(problems).toEqual([]);
    expect(applied(after, changes)[`packages/db/src/kept/${KEY}/users.table.ts`]).toBe(
      after[`packages/${KEY}/src/users.table.ts`],
    );
  });
});

describe("what the short functions need", () => {
  it.each([
    [`import { route } from "@repo/extension-sdk";`, true],
    [`import {\n  error,\n  node,\n} from "@repo/extension-sdk";`, true],
    [`import { table } from "@repo/extension-sdk/table";`, true],
    [`import type { ExtensionContext } from "@neithly-com/sdk";`, true],
    [`import { defineRoute, defineNode } from "@repo/extension-sdk";`, false],
    [`import { route } from "./route";\nimport { target } from "@repo/extension-sdk";`, false],
    [`import { signIn } from "@neithly-com/sdk";`, true],
    [`import { hook } from "@repo/extension-sdk";`, true],
    [`import { check } from "@neithly-com/sdk";`, true],
    [`import { defineHook } from "@repo/extension-sdk";`, false],
  ])("is told from the imports of a file: %s", (text, short) => {
    expect(isShortWriting(text)).toBe(short);
  });

  it("leaves a text that is not code alone", () => {
    const text = `from "@neithly-com/sdk"\n`;
    expect(asInstalled("LICENSE.md", text, BASIC_AUTH)).toBe(text);
    expect(asInstalled("src/a.ts", `${text}// by "@neithly-com/sdk-tools"\n`, BASIC_AUTH)).toBe(
      `from "@repo/extension-sdk"\n// by "@neithly-com/sdk-tools"\n`,
    );
  });

  it("is a recent tool, which the check asks the manifest to say", () => {
    const saying = (engines?: Record<string, string>) =>
      checkExtension({
        manifest: { ...manifest, ...(engines ? { engines } : {}) },
        definition,
        files: SHORT,
        images: {},
      }).filter((problem) => problem.includes("engines"));

    expect(saying()).toEqual([
      expect.stringContaining(`engines["neithly-studio"] has to be >=2026.12.26 or later`),
    ]);
    expect(saying({ "neithly-studio": ">=2026.12.23" })).toHaveLength(1);
    expect(saying({ "neithly-studio": ">=2026.12.26" })).toEqual([]);
  });
});
