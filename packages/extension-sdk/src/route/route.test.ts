import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { InstalledExtension } from "../extension/installed";
import { callRoute } from "../testing";
import type { ExtensionRoute } from "./define-route";
import { error } from "./error";
import { openApiPathsOf } from "./openapi";
import { OutputError, reply, route } from "./route";

const call = (each: ExtensionRoute, request: Parameters<typeof callRoute>[1] = {}, more = {}) =>
  callRoute(each, request, more);

describe("a route written by its method", () => {
  it("says to the tool what defineRoute says", () => {
    const login = route.post(
      "/auth/login",
      {
        access: "public",
        summary: "Sign in",
        body: { email: z.email() },
        output: { token: z.string() },
        errors: [401],
        limit: "10/min",
      },
      () => ({ token: "t" }),
    );

    expect(login).toMatchObject({
      kind: "route",
      method: "POST",
      path: "/auth/login",
      summary: "Sign in",
      access: "public",
      rateLimit: { requests: 10, seconds: 60 },
    });
    expect(Object.keys(login.output!)).toEqual(["200", "401"]);
    const extension: InstalledExtension = { slug: "ada--auth", settings: {}, routes: [login] };
    const { post } = openApiPathsOf([extension])["/auth/login"] as {
      post: { requestBody: unknown; responses: object };
    };
    expect(post.requestBody).toBeDefined();
    expect(Object.keys(post.responses)).toEqual(["200", "401"]);
  });

  it.each(["get", "post", "put", "patch", "delete"] as const)("has the method %s", (method) => {
    expect(route[method]("/a", { access: "public" }, () => 1).method).toBe(method.toUpperCase());
  });

  it("gives the handler what was read of the request, the database and the settings", async () => {
    const order = route.post(
      "/shops/:shop/orders/:id",
      { access: "public", body: { count: z.coerce.number() }, query: { dry: z.string() } },
      ({ body, params, query, db, settings }) => ({ body, params, query, db, settings }),
    );
    const answer = await call(
      order,
      { body: { count: "3" }, params: { shop: "s1", id: "o1" }, query: { dry: "yes" } },
      { services: { db: "the database" }, settings: { ttl: 60 } },
    );

    expect(answer).toEqual({
      status: 200,
      body: {
        body: { count: 3 },
        params: { shop: "s1", id: "o1" },
        query: { dry: "yes" },
        db: "the database",
        settings: { ttl: 60 },
      },
    });
  });

  it("refuses a body that is not the one it says", async () => {
    const each = route.post("/a", { access: "public", body: { n: z.number() } }, () => 1);

    expect(await call(each, { body: { n: "x" } })).toMatchObject({ status: 400 });
  });

  it("answers an error thrown with its status, its message and a code that stays", async () => {
    const each = route.get("/a", { access: "public" }, () => {
      throw error(404, "No such order");
    });
    const named = route.get("/a", { access: "public" }, ({ error: refuse }) => {
      throw refuse(409, "Taken", { code: "email_taken", headers: { "x-a": "1" } });
    });

    expect(await call(each)).toEqual({
      status: 404,
      body: { statusCode: 404, error: "Not Found", message: "No such order", code: "not_found" },
    });
    expect(await call(named)).toEqual({
      status: 409,
      body: { statusCode: 409, error: "Conflict", message: "Taken", code: "email_taken" },
      headers: { "x-a": "1" },
    });
  });

  it("lets any other error through, which the application answers with a 500", async () => {
    const each = route.get("/a", { access: "public" }, () => {
      throw new TypeError("a secret inside");
    });

    await expect(call(each)).rejects.toThrow(TypeError);
  });

  it("refuses a status that is not one of an error", () => {
    expect(() => error(200, "Fine")).toThrow(RangeError);
    expect(() => error(600, "Beyond")).toThrow(RangeError);
  });

  it("sends only the fields its output says", async () => {
    const row = { id: "u1", passwordHash: "never sent" };
    const each = route.get("/a", { access: "public", output: { id: z.string() } }, () => row);

    expect(await call(each)).toEqual({ status: 200, body: { id: "u1" } });
  });

  it("fails when it gives back something else, saying where and not what", async () => {
    const each = route.get(
      "/a",
      { access: "public", output: { id: z.string() } },
      () => ({ id: 42 }) as never,
    );

    await expect(call(each)).rejects.toThrow(OutputError);
    await expect(call(each)).rejects.toThrow(/GET \/a .*id: /);
    await expect(call(each)).rejects.not.toThrow(/42/);
  });

  it("answers 204 when it gives nothing, and the status it says otherwise", async () => {
    expect(await call(route.delete("/a", { access: "public" }, () => {}))).toEqual({ status: 204 });
    const made = route.post(
      "/a",
      { access: "public", status: 201, output: { id: z.string() } },
      () => ({ id: "o1" }),
    );
    expect(await call(made)).toEqual({ status: 201, body: { id: "o1" } });
  });

  it("answers with another status and headers through reply, its body still checked", async () => {
    const moved = route.get("/a", { access: "public" }, () =>
      reply(302, undefined, { location: "/b" }),
    );
    const wrong = route.get("/a", { access: "public", output: { id: z.string() } }, () =>
      reply(202, { id: 1 }),
    );

    expect(await call(moved)).toEqual({ status: 302, headers: { location: "/b" } });
    await expect(call(wrong)).rejects.toThrow(OutputError);
  });

  it("cuts the body of a reply whatever its status, and leaves the errors to error()", async () => {
    const row = { id: "u1", passwordHash: "never sent" };
    const moved = route.get("/a", { access: "public", output: { id: z.string() } }, () =>
      reply(303, row),
    );

    expect(await call(moved)).toEqual({ status: 303, body: { id: "u1" } });
    expect(() => reply(404, row)).toThrow(RangeError);
  });

  it("asks for a person even once opened to everybody by whoever installed it", async () => {
    const mine = route.get("/me", { access: "user" }, ({ user }) => ({ id: user.id }));

    expect(await call(mine, {}, { user: { id: "u1" } })).toMatchObject({ body: { id: "u1" } });
    expect(await call({ ...mine, access: "public" })).toEqual({
      status: 401,
      body: {
        statusCode: 401,
        error: "Unauthorized",
        message: "This route needs a user who is signed in",
        code: "unauthorized",
      },
    });
  });

  it.each(["0/min", "1.5/min", "-1/min", "10/week", "ten/min"])("refuses the limit %s", (limit) => {
    expect(() => route.get("/a", { access: "public", limit: limit as "1/min" }, () => 1)).toThrow(
      RangeError,
    );
  });
});
