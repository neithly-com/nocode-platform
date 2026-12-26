import { describe, expect, expectTypeOf, it } from "vitest";

import type { ExtensionContext } from "../extension/context";
import { callHook } from "../testing";
import { hook } from "./hook";

const context = {
  env: {},
  settings: { maintenance: true },
  services: { db: "db" },
  emit: async () => {},
  use: () => undefined,
} satisfies ExtensionContext;

class AuditModule {}

describe("hooks written by what they are for", () => {
  it("makes what defineHook makes, at the point it is for", () => {
    expect(hook.beforeRequest(() => {})).toMatchObject({ kind: "hook", at: "api.request@1" });
    expect(hook.personCreated(() => {})).toMatchObject({
      kind: "hook",
      at: "api.person-created@1",
    });
    expect(hook.nestModule(AuditModule)).toMatchObject({
      kind: "hook",
      at: "nestjs.imports@1",
      module: AuditModule,
    });
  });

  it("takes an order before its handler, or after its module", () => {
    expect(hook.beforeRequest({ order: "first" }, () => {})).toMatchObject({ order: "first" });
    expect(hook.personCreated({ order: "last" }, () => {})).toMatchObject({ order: "last" });
    expect(hook.nestModule(AuditModule, { order: "first" })).toMatchObject({ order: "first" });
    expect(hook.beforeRequest(() => {})).not.toHaveProperty("order");
  });

  it("answers in place of a route, given the request and the settings", async () => {
    const stop = hook.beforeRequest(({ request, settings }) =>
      settings["maintenance"] && request.path === "/orders" ? { status: 503 } : undefined,
    );

    expect(await callHook(stop, { path: "/orders" }, { settings: { maintenance: true } })).toEqual({
      status: 503,
    });
    expect(await callHook(stop, { path: "/orders" }, { settings: {} })).toBeUndefined();
  });

  it("is told of the person the application made, with the database", async () => {
    const seen: unknown[] = [];
    const cleared = hook.personCreated(({ person, db }) => {
      expectTypeOf(person.id).toBeString();
      seen.push(person, db);
    });
    if (cleared.at !== "api.person-created@1") throw new Error("not the point asked for");

    await cleared.run({ id: "p1", provider: "basic", name: null }, context);

    expect(seen).toEqual([{ id: "p1", provider: "basic", name: null }, "db"]);
  });
});
