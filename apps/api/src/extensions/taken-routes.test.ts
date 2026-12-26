import { describe, expect, it } from "vitest";

import { takenByProject } from "./taken-routes";

const locked = (more: object = {}) => ({
  apps: ["api"],
  routes: [
    { method: "POST", path: "/auth/login", file: "src/login.route.ts" },
    { method: "GET", path: "/auth/me", file: "src/me.route.ts" },
  ],
  overrides: {},
  ...more,
});
const own = (path: string, more: object = {}) => ({
  app: "api",
  method: "POST",
  path,
  file: "apps/api/src/auth/auth.controller.ts",
  ...more,
});

describe("the routes of an extension a route of the project answers already", () => {
  it("names the route of the project and its file", () => {
    expect(takenByProject(locked(), [own("/auth/login")])).toEqual([
      {
        method: "POST",
        path: "/auth/login",
        project: {
          method: "POST",
          path: "/auth/login",
          file: "apps/api/src/auth/auth.controller.ts",
        },
      },
    ]);
  });

  it("judges the address under the base address, and the path the person gave to a route", () => {
    expect(takenByProject(locked({ baseAddress: "/billing" }), [own("/auth/login")])).toEqual([]);
    expect(
      takenByProject(locked({ baseAddress: "/billing" }), [own("/billing/auth/login")]),
    ).toHaveLength(1);
    const moved = locked({ overrides: { "POST /auth/login": { path: "/sign-in" } } });
    expect(takenByProject(moved, [own("/auth/login")])).toEqual([]);
    expect(takenByProject(moved, [own("sign-in/")])).toHaveLength(1);
  });

  it("sees a route with parameters that hides another, and ignores other methods and applications", () => {
    expect(takenByProject(locked(), [own("/:tenant/:page", { method: "GET" })])).toEqual([
      expect.objectContaining({ method: "GET", path: "/auth/me" }),
    ]);
    expect(takenByProject(locked(), [own("/auth/login", { method: "GET" })])).toEqual([]);
    expect(takenByProject(locked(), [own("/auth/login", { app: "admin" })])).toEqual([]);
    expect(takenByProject(locked(), [own("/auth/login", { method: "ALL" })])).toHaveLength(1);
  });
});
