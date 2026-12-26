import { describe, expect, it } from "vitest";

import { type Plan, planKey, planSchema, problemsOfPlan } from "./plan";

/** The plan of Basic Auth with sign-up and tokens (ADR 0051), valid, that the tests change. */
const basicAuth: Plan = {
  plan: 1,
  settings: { registration: true, session: "token" },
  operations: [
    {
      op: "files",
      paths: [
        "src/users.table.ts",
        "src/basic.provider.ts",
        "src/login.route.ts",
        "src/create-user.node.ts",
        "src/password.ts",
        "src/guard.hook.ts",
      ],
    },
    { op: "dependency", catalog: { "@node-rs/argon2": "^2.0.2" } },
    { op: "table", name: "basic_auth_users", file: "src/users.table.ts" },
    { op: "env", name: "BASIC_AUTH_SECRET", secret: true },
    { op: "provider", kind: "auth", name: "basic", file: "src/basic.provider.ts" },
    { op: "route", method: "POST", path: "/auth/login", file: "src/login.route.ts" },
    { op: "node", file: "src/create-user.node.ts", category: "auth" },
    { op: "hook", at: "nestjs.imports@1", file: "src/guard.hook.ts", order: "first" },
  ],
};

const withOperation = (operation: unknown) => ({
  ...basicAuth,
  operations: [...basicAuth.operations, operation],
});

describe("the plan of an extension", () => {
  it("is read when its shape is right, and has no problem", () => {
    const plan = planSchema.parse(basicAuth);
    expect(problemsOfPlan(plan, "basic-auth")).toEqual([]);
  });

  it("refuses an unknown operation, another version, and a path out of the package", () => {
    for (const plan of [
      withOperation({ op: "script", run: "rm -rf /" }),
      { ...basicAuth, plan: 2 },
      withOperation({ op: "files", paths: ["../apps/api/src/main.ts"] }),
      withOperation({ op: "files", paths: ["/etc/passwd"] }),
      withOperation({ op: "files", paths: ["src\\..\\x.ts"] }),
      withOperation({ op: "files", paths: ["./src/x.ts"] }),
      withOperation({ op: "dependency", catalog: { zod: ">=4.0.0 <5.0.0" } }),
      withOperation({ op: "dependency", catalog: { zod: "^4.0.0\nother: 1" } }),
      withOperation({ op: "hook", at: "anywhere", file: "src/guard.hook.ts" }),
      withOperation({ op: "hook", at: "nestjs.imports@1", file: "../guard.hook.ts" }),
      // As ADR 0051 wrote it, which nothing ever applied.
      withOperation({ op: "hook", at: "nestjs.imports@1", import: "X", from: "@repo/basic-auth" }),
    ]) {
      expect(planSchema.safeParse(plan).success).toBe(false);
    }
  });

  it("says a name without the prefix of the extension, a file it does not copy or of the wrong suffix", () => {
    const plan = planSchema.parse(
      withOperation({ op: "table", name: "users", file: "src/password.ts" }),
    );
    expect(problemsOfPlan(plan, "basic-auth")).toEqual([
      "operations.8.file: a table is in a file ending .table.ts",
      "operations.8.name: a table of the extension starts with basic_auth_",
    ]);
    const env = planSchema.parse(withOperation({ op: "env", name: "SECRET" }));
    expect(problemsOfPlan(env, "basic-auth")).toEqual([
      "operations.8.name: a variable of the extension starts with BASIC_AUTH_",
    ]);
    const missing = planSchema.parse(
      withOperation({ op: "workflow", file: "src/x.workflow.ts", label: "X", every: "hour" }),
    );
    expect(problemsOfPlan(missing, "basic-auth")).toEqual([
      "operations.8.file: src/x.workflow.ts is not among the files the plan copies",
    ]);
  });

  it("reads a check, and says one in a file that is not a *.check.ts", () => {
    const plain = planSchema.parse({
      ...basicAuth,
      operations: [
        { op: "files", paths: ["src/rules.check.ts", "src/password.ts"] },
        { op: "check", file: "src/rules.check.ts" },
      ],
    });
    expect(problemsOfPlan(plain, "basic-auth")).toEqual([]);
    const other = planSchema.parse({
      ...basicAuth,
      operations: [
        { op: "files", paths: ["src/password.ts"] },
        { op: "check", file: "src/password.ts" },
      ],
    });
    expect(problemsOfPlan(other, "basic-auth")).toEqual([
      "operations.1.file: a check is in a file ending .check.ts",
    ]);
  });

  it("says a hook in a file that is not one, and a route or table there twice", () => {
    const other = planSchema.parse(
      withOperation({ op: "hook", at: "nestjs.imports@1", file: "src/password.ts" }),
    );
    expect(problemsOfPlan(other, "basic-auth")).toEqual([
      "operations.8.file: a hook is in a file ending .hook.ts",
    ]);
    const twice = planSchema.parse(
      withOperation({
        op: "route",
        method: "POST",
        path: "/auth/login",
        file: "src/login.route.ts",
      }),
    );
    expect(problemsOfPlan(twice, "basic-auth")).toEqual([
      "The route POST /auth/login is there twice",
    ]);
  });
});

describe("the key of a plan", () => {
  it("is the same whatever the order of the settings, and default without any", () => {
    expect(planKey({ session: "token", registration: true })).toBe(
      "registration=true,session=token",
    );
    expect(planKey({ registration: true, session: "token" })).toBe(
      "registration=true,session=token",
    );
    expect(planKey({})).toBe("default");
  });
});

describe("the events of a plan", () => {
  const sending = (...files: string[]) =>
    problemsOfPlan(
      planSchema.parse({
        plan: 1,
        settings: {},
        operations: [
          { op: "files", paths: files },
          ...files.map((file) => ({ op: "event", file, label: "Paid" })),
        ],
      }),
      "stripe",
    );

  it("are each named by a file of its own", () => {
    expect(sending("src/paid.event.ts", "src/refunded.event.ts")).toEqual([]);
    expect(sending("src/a/paid.event.ts", "src/b/paid.event.ts")).toEqual([
      "The event paid is there twice",
    ]);
    expect(sending("src/paid.ts")).toEqual(
      expect.arrayContaining([expect.stringContaining("an event is in a file ending .event.ts")]),
    );
  });

  it("have a name the engine and the code can hold", () => {
    for (const file of ["src/orderPaid.event.ts", "src/order_paid.event.ts", "src/.event.ts"]) {
      expect(sending(file)).toEqual([expect.stringContaining("in lowercase words")]);
    }
  });

  it("stay out of the folder where the tool keeps those a release dropped", () => {
    expect(sending("kept/paid.event.ts")).toEqual([expect.stringContaining("folder of the tool")]);
  });
});

describe("the workflows of a plan", () => {
  const running = (...operations: object[]) =>
    problemsOfPlan(
      planSchema.parse({
        plan: 1,
        settings: {},
        operations: [
          {
            op: "files",
            paths: [
              "src/paid.event.ts",
              ...operations.flatMap((each) => ("file" in each ? each.file : [])),
            ], //
          },
          { op: "event", file: "src/paid.event.ts", label: "Paid" },
          ...operations.map((each) => ({ op: "workflow", label: "Thank", ...each })),
        ],
      }),
      "stripe",
    );

  it("start on an event of the extension, or at a time", () => {
    expect(
      running(
        { file: "src/thank.workflow.ts", on: "paid" },
        { file: "src/clean.workflow.ts", every: "day at 8:00", timezone: "Europe/Paris" },
      ),
    ).toEqual([]);
    const file = "src/thank.workflow.ts";
    expect(running({ file, on: "refunded" })).toEqual([
      "operations.2.on: the extension has no event refunded",
    ]);
    expect(running({ file })).toEqual([expect.stringContaining("one of them")]);
    expect(running({ file, on: "paid", every: "hour" })).toEqual([
      expect.stringContaining("one of them"),
    ]);
    expect(running({ file, on: "paid", timezone: "UTC" })).toEqual([
      expect.stringContaining("operations.2.timezone"),
    ]);
  });

  it("refuse a time or a time zone that nothing reads", () => {
    const file = "src/thank.workflow.ts";
    expect(() => running({ file, every: "week" })).toThrow("A time: day at 8:00");
    expect(() => running({ file, every: "hour", timezone: "Paris" })).toThrow("A time zone");
  });

  it("are each named by a file of its own, out of the folder of the tool", () => {
    const at = (...files: string[]) => running(...files.map((file) => ({ file, on: "paid" })));
    expect(at("src/a/thank.workflow.ts", "src/b/thank.workflow.ts")).toEqual([
      "The workflow thank is there twice",
    ]);
    expect(at("src/thankYou.workflow.ts")).toEqual([expect.stringContaining("in lowercase words")]);
    expect(at("kept/thank.workflow.ts")).toEqual([expect.stringContaining("folder of the tool")]);
  });
});
