import { describe, expect, expectTypeOf, it } from "vitest";

import { authenticate } from "../testing";
import { roles, signIn } from "./provider";

const bearer = signIn("Bearer token", ({ request, settings }) =>
  request.headers["authorization"] === `Bearer ${settings["token"]}` ? { id: "u1" } : null,
);

describe("a sign-in written by its name", () => {
  it("makes what defineProvider makes: an auth provider, named by the plan's name", () => {
    expect(bearer).toMatchObject({ contribution: "provider", kind: "auth", name: "bearer-token" });
    expect(signIn("Email & password!", () => null).name).toBe("email-password");
  });

  it("says who calls, given the request and the settings, or null", async () => {
    const settings = { token: "t" };
    expect(await authenticate(bearer, { authorization: "Bearer t" }, { settings })).toEqual({
      id: "u1",
    });
    expect(await authenticate(bearer, { authorization: "Bearer x" }, { settings })).toBeNull();
  });

  it("types what it is given", () => {
    signIn("Typed", ({ request }) => {
      expectTypeOf(request.headers).toEqualTypeOf<Record<string, string | undefined>>();
      return null;
    });
  });
});

describe("the roles written by their name", () => {
  const log: string[] = [];
  const given = roles("Roles of the rules", ({ userId }) => (userId === "u1" ? "admin" : null), {
    ref: ({ userId }) => (userId === "u1" ? { id: "r1", bypass: true } : null),
    set: ({ userId, role }) => void log.push(`${userId}:${role}`),
  });
  const context = {
    env: {},
    settings: {},
    services: {},
    emit: async () => {},
    use: () => undefined,
  };

  it("makes what defineProvider makes for the roles", async () => {
    expect(given).toMatchObject({
      contribution: "provider",
      kind: "roles",
      name: "roles-of-the-rules",
    });
    expect(await given.roleOf("u1", context)).toBe("admin");
    expect(await given.roleOf("u2", context)).toBeNull();
    expect(await given.roleRefOf?.("u1", context)).toEqual({ id: "r1", bypass: true });
    await given.setRole?.("u1", null, context);
    expect(log).toEqual(["u1:null"]);
  });

  it("has no reference and no way to give a role when it says none", () => {
    const only = roles("Roles", () => null);
    expect(only).not.toHaveProperty("roleRefOf");
    expect(only).not.toHaveProperty("setRole");
  });
});
