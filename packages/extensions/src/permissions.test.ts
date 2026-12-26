import { describe, expect, it } from "vitest";

import { extensionSchema } from "./extension";
import { permissionProblems } from "./permissions";
import type { Plan } from "./plan";

const manifest = {
  manifest: 2,
  kind: "module",
  id: "alice/hello",
  name: "Hello",
  version: "1.0.0",
  targets: ["nestjs"],
  permissions: { routes: ["GET /hello"], tables: ["hello_visits"] },
};

const read = (extra: object = {}) => {
  const parsed = extensionSchema.safeParse({ ...manifest, ...extra });
  if (!parsed.success) throw new Error("not a manifest");
  return parsed.data;
};

const plan = (...operations: Plan["operations"]): Plan => ({ plan: 1, settings: {}, operations });

describe("what a plan does beyond the permissions of its manifest (E7)", () => {
  it("passes a plan that does what the manifest says", () => {
    const ok = plan(
      { op: "route", method: "GET", path: "/hello", file: "src/a.route.ts" },
      { op: "table", name: "hello_visits", file: "src/v.table.ts" },
    );
    expect(permissionProblems(ok, read(), "plans/default.json")).toEqual([]);
  });

  it("names the route, the table, the variable and the hook that the manifest leaves out", () => {
    const more = plan(
      { op: "route", method: "POST", path: "/steal", file: "src/a.route.ts" },
      { op: "table", name: "hello_secrets", file: "src/v.table.ts" },
      { op: "env", name: "HELLO_KEY" },
      { op: "hook", at: "nestjs.imports@1", file: "src/h.hook.ts" },
    );
    expect(permissionProblems(more, read(), "plans/default.json")).toEqual([
      "extension.json: permissions.routes does not name POST /steal, which plans/default.json has",
      "extension.json: permissions.tables does not name hello_secrets, which plans/default.json has",
      "extension.json: permissions.env does not name HELLO_KEY, which plans/default.json has",
      "extension.json: permissions.hooks does not name nestjs.imports@1, which plans/default.json has",
      expect.stringContaining('engines["neithly-studio"] has to be >='),
    ]);
  });

  it("names an event the manifest leaves out, and the first version of the tool that takes one", () => {
    const sends = plan({ op: "event", file: "src/said-hello.event.ts", label: "Said hello" });
    expect(permissionProblems(sends, read(), "plans/default.json")).toEqual([
      "extension.json: permissions.events does not name said-hello, which plans/default.json has",
      expect.stringMatching(/>=2026\.12\.27 or later, the first version with workflow\.events@1$/),
    ]);
    const said = read({
      permissions: { events: ["said-hello"] },
      engines: { "neithly-studio": ">=2026.12.27" },
    });
    expect(permissionProblems(sends, said, "plans/default.json")).toEqual([]);
  });

  it("names a workflow call the manifest leaves out, and the first version of the tool that has one", () => {
    const calls = plan({ op: "call", workflow: "new-person" });
    expect(permissionProblems(calls, read(), "plans/default.json")).toEqual([
      "extension.json: permissions.workflows does not name new-person, which plans/default.json has",
      expect.stringMatching(/>=2026\.12\.27 or later, the first version with workflow\.call@1$/),
    ]);
    const said = read({
      permissions: { workflows: ["new-person"] },
      engines: { "neithly-studio": ">=2026.12.27" },
    });
    expect(permissionProblems(calls, said, "plans/default.json")).toEqual([]);
  });
});
