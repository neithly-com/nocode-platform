import { describe, expect, it } from "vitest";

import { type BuildDefinition, buildPlans, planCombinations } from "./build";
import { planSchema } from "./plan";

/** The sources of Basic Auth, as far as the plans read them (neithly-com/neithly-studio-extensions). */
const BASIC_AUTH: Record<string, string> = {
  "extension.ts": "export default defineExtension({});\n",
  "extension.json": "{}\n",
  "README.md": "# Basic Auth\n",
  "plans/registration=true.json": "{}\n",
  "src/basic.provider.ts": `export default defineProvider({\n  kind: "auth",\n  name: "basic",\n});\n`,
  "src/context.ts": "export const dbOf = 1;\n",
  "src/credentials.ts": "export const credentials = 1;\n",
  "src/hash-password.node.ts": `export default defineNode({\n  name: { en: "Hash", fr: "Chiffrer" },\n  category: "auth",\n});\n`,
  "src/login.route.ts": `export default defineRoute({\n  method: "POST",\n  path: "/auth/login",\n});\n`,
  "src/me.route.ts": `export default defineRoute({\n  method: "GET",\n  path: "/auth/me",\n});\n`,
  "src/password.ts": "export const hashPassword = 1;\n",
  "src/password.test.ts": "test();\n",
  "src/register.route.ts": `export default defineRoute({\n  method: 'POST',\n  path: "/auth/register",\n});\n`,
  "src/token.ts": "export const signToken = 1;\n",
  "src/users.table.ts": `export const basicAuthUsers = defineTable(\n  snakeCase.table("basic_auth_users", {}),\n);\n`,
};

const definition: BuildDefinition = {
  id: "neithly-com/basic-auth",
  targets: ["nestjs"],
  settings: {
    registration: { type: "boolean", default: true },
    secret: { type: "secret", env: "BASIC_AUTH_SECRET" },
    tokenTtl: { type: "number", env: "BASIC_AUTH_TOKEN_TTL", default: 3600 },
  },
  include: { "src/register.route.ts": ({ settings }) => settings.registration === true },
  exclude: ["**/*.test.ts"],
};

/** The plan of Basic Auth as it was written by hand, with or without sign-up. */
const handWritten = (registration: boolean) =>
  planSchema.parse({
    plan: 1,
    settings: { registration },
    operations: [
      {
        op: "files",
        paths: [
          "src/basic.provider.ts",
          "src/context.ts",
          "src/credentials.ts",
          "src/hash-password.node.ts",
          "src/login.route.ts",
          "src/me.route.ts",
          "src/password.ts",
          ...(registration ? ["src/register.route.ts"] : []),
          "src/token.ts",
          "src/users.table.ts",
        ],
      },
      { op: "table", name: "basic_auth_users", file: "src/users.table.ts" },
      { op: "env", name: "BASIC_AUTH_SECRET", secret: true },
      { op: "env", name: "BASIC_AUTH_TOKEN_TTL", default: "3600" },
      { op: "provider", kind: "auth", name: "basic", file: "src/basic.provider.ts" },
      { op: "node", file: "src/hash-password.node.ts", category: "auth" },
      { op: "route", method: "POST", path: "/auth/login", file: "src/login.route.ts" },
      { op: "route", method: "GET", path: "/auth/me", file: "src/me.route.ts" },
      ...(registration
        ? [{ op: "route", method: "POST", path: "/auth/register", file: "src/register.route.ts" }]
        : []),
    ],
  });

describe("building the plans of a module", () => {
  it("copies the licence files of a module with its code, Markdown or not", () => {
    const licences = ["LICENSE", "LICENSE.md", "NOTICE.txt", "COPYING"];
    const files = Object.fromEntries(licences.map((path) => [path, "Some licence\n"]));
    const built = buildPlans(definition, { ...BASIC_AUTH, ...files });
    expect(built.plans.map(({ plan }) => plan.operations[0])).toEqual(
      built.plans.map(() => expect.objectContaining({ paths: expect.arrayContaining(licences) })),
    );
  });

  it("leaves what the author's folder has for itself in it: its types, its lockfile, its tests' settings", () => {
    const built = buildPlans(definition, {
      ...BASIC_AUTH,
      "package-lock.json": "{}\n",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "vitest.config.ts": "export default {};\n",
      "neithly.d.ts": "declare module '@neithly-com/sdk' {}\n",
    });
    expect(built.plans).toEqual(buildPlans(definition, BASIC_AUTH).plans);
  });

  it("gives the plans of Basic Auth as they were written by hand", () => {
    const built = buildPlans(definition, BASIC_AUTH);
    expect(built.problems).toEqual([]);
    expect(built.plans).toEqual([
      { key: "registration=false", plan: handWritten(false) },
      { key: "registration=true", plan: handWritten(true) },
    ]);
  });

  it("makes one plan per combination of booleans and choices, by their names in order", () => {
    expect(planCombinations({})).toEqual([{}]);
    expect(
      planCombinations({
        session: { type: "choice", options: ["token", "cookie"] },
        admin: { type: "boolean" },
        title: { type: "string", env: "TITLE" },
      }),
    ).toEqual([
      { admin: false, session: "token" },
      { admin: false, session: "cookie" },
      { admin: true, session: "token" },
      { admin: true, session: "cookie" },
    ]);
    expect(buildPlans({ id: "a/b" }, {}).plans.map((each) => each.key)).toEqual(["default"]);
  });

  it("reads the point of a hook, and its order when it asks for one", () => {
    const { plans, problems } = buildPlans(
      { id: "alice/audit" },
      {
        "src/audit.hook.ts": `const rows = { order: "last", at: "noon" };\nexport default defineHook({\n  at: "nestjs.imports@1",\n  module: AuditModule,\n});\n`,
        "src/guard.hook.ts": `export default defineHook({ at: "nestjs.imports@1", order: "first", module: Guard });\n`,
        "src/stop.hook.ts": `export default defineHook({\n  at: "api.request@1", // order: "first"\n  run: () => ({ status: 403, body: { order: "last" } }),\n});\n`,
        "src/odd.hook.ts": `export default defineHook({ at: POINT, module: Odd });\n`,
      },
    );
    expect(plans[0]!.plan.operations.slice(1)).toEqual([
      { op: "hook", at: "nestjs.imports@1", file: "src/audit.hook.ts" },
      { op: "hook", at: "nestjs.imports@1", file: "src/guard.hook.ts", order: "first" },
      { op: "hook", at: "api.request@1", file: "src/stop.hook.ts" },
    ]);
    expect(problems).toEqual([
      "src/odd.hook.ts: its hook point is not written as a string, as nestjs.imports@1",
    ]);
  });

  it("asks for the packages of the author's package.json, but the SDK and what only they use", () => {
    const built = (manifest: unknown) =>
      buildPlans(
        { id: "alice/mails" },
        {
          "package.json": typeof manifest === "string" ? manifest : JSON.stringify(manifest),
          "src/a.ts": "",
        },
      );
    const { plans, problems } = built({
      dependencies: { nodemailer: "^7.0.0", "@neithly-com/sdk": "^1.0.0", "@aws/sign": "~1.2.0" },
      devDependencies: { vitest: "^5.0.0" },
    });
    expect(plans[0]!.plan.operations).toEqual([
      { op: "files", paths: ["src/a.ts"] },
      { op: "dependency", catalog: { "@aws/sign": "~1.2.0", nodemailer: "^7.0.0" } },
    ]);
    expect(planSchema.safeParse(plans[0]!.plan).success).toBe(true);
    expect(problems).toEqual([]);
    expect(built({ devDependencies: { vitest: "^5.0.0" } }).plans[0]!.plan.operations).toHaveLength(
      1,
    );

    for (const range of [
      "file:../mails",
      "workspace:*",
      "*",
      "latest",
      ">=1.0.0 <2.0.0",
      "^1.0.0\n",
      7,
    ]) {
      expect(built({ dependencies: { nodemailer: range } }).problems).toEqual([
        `package.json: nodemailer is asked as ${JSON.stringify(range)}; write its versions as ^1.2.0, ~1.2.0 or 1.2.0`,
      ]);
    }
    expect(built({ dependencies: { NodeMailer: "^7.0.0" } }).problems).toEqual([
      "package.json: NodeMailer is not the name of an npm package",
    ]);
    expect(built("{").problems).toEqual(["package.json cannot be read"]);
  });

  it("plans a check for each file ending .check.ts", () => {
    const { plans, problems } = buildPlans(
      { id: "alice/rules" },
      {
        "src/rules.check.ts": `export default defineCheck({ name: "rules", run: () => [] });\n`,
        "src/helper.ts": `export const x = 1;\n`,
      },
    );
    expect(plans[0]!.plan.operations.slice(1)).toEqual([
      { op: "check", file: "src/rules.check.ts" },
    ]);
    expect(problems).toEqual([]);
  });

  it("says what it cannot read without running the code, and an include that names nothing", () => {
    const built = buildPlans(
      { id: "a/b", include: { "src/gone.ts": () => true } },
      {
        "src/users.table.ts": "export const users = defineTable(makeTable(NAME));\n",
        "src/hello.route.ts": "export default defineRoute({ method: METHOD, path: `/hello` });\n",
        "src/basic.provider.ts": "export default defineProvider(PROVIDER);\n",
        "src/shout.node.ts": "export default defineNode({ category });\n",
      },
    );
    expect(built.problems).toEqual([
      "include: src/gone.ts names no file of the extension",
      "src/users.table.ts: no table name written as a string",
      "src/basic.provider.ts: its kind and its name are not written as strings",
      "src/shout.node.ts: its category is not written as a string",
      "src/hello.route.ts: its method and its path are not written as strings",
    ]);
  });
});

describe("the events of an extension", () => {
  const built = (text: string) => buildPlans({ id: "acme/stripe" }, { "src/paid.event.ts": text });
  const PAID = `import { event } from "@neithly-com/sdk";
import { z } from "zod";
export default event("Payment received", { label: z.string() });
`;

  it("are in the plan with the text shown", () => {
    const { plans, problems } = built(PAID);
    expect(problems).toEqual([]);
    expect(plans[0]!.plan.operations).toContainEqual({
      op: "event",
      file: "src/paid.event.ts",
      label: "Payment received",
    });
  });

  it("are said when they cannot be read, or lean on another file", () => {
    expect(built(PAID.replace('"Payment received"', "TITLE")).problems).toEqual([
      expect.stringMatching(/^src\/paid\.event\.ts: no export default event/),
    ]);
    expect(built(`import { money } from "./money";\n${PAID}`).problems).toEqual([
      expect.stringMatching(/^src\/paid\.event\.ts: it imports \.\/money/),
    ]);
  });
});

describe("the workflows of an extension", () => {
  const FILES = {
    "src/events/paid.event.ts": `import { event } from "@neithly-com/sdk";
import { z } from "zod";
export default event("Payment received", { label: z.string() });
`,
    "src/thank-customer.workflow.ts": `import { workflow } from "@neithly-com/sdk";
import paid from "./events/paid.event";
export default workflow("Thank the customer", { on: paid }, async ({ step }) => {
  await step("Send the receipt", () => 1);
});
`,
  };

  it("are in the plan with what starts them", () => {
    const { plans, problems } = buildPlans(
      { id: "acme/stripe" },
      {
        ...FILES,
        "src/clean.workflow.ts": `import { workflow } from "@neithly-com/sdk";
export default workflow("Clean up", { every: "day at 8:00", timezone: "Europe/Paris" }, () => 1);
`,
      },
    );
    expect(problems).toEqual([]);
    expect(plans[0]!.plan.operations.filter(({ op }) => op === "workflow")).toEqual([
      {
        op: "workflow",
        file: "src/clean.workflow.ts",
        label: "Clean up",
        every: "day at 8:00",
        timezone: "Europe/Paris",
      },
      {
        op: "workflow",
        file: "src/thank-customer.workflow.ts",
        label: "Thank the customer",
        on: "paid",
      },
    ]);
  });

  it("are said when the event that starts them is left out of the plan", () => {
    const { problems } = buildPlans({ id: "acme/stripe", exclude: ["src/events/**"] }, FILES);
    expect(problems).toEqual([
      "src/thank-customer.workflow.ts: it starts on src/events/paid.event.ts, which is not among its files",
    ]);
  });
});
