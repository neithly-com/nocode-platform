import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { testExtension } from "./testing";

const root = join(import.meta.dirname, "../fixtures/author");
// Read by its path: the folder of an author has its own tsconfig, which `typecheck` runs apart.
const { default: extension } = (await import(join(root, "extension"))) as {
  default: Parameters<typeof testExtension>[0];
};

/** A database that knows one person, as far as the login route asks it. */
const db = {
  select: () => ({
    from: () => ({
      where: async () => [{ id: "u1", email: "ada@example.com", passwordHash: "pw" }],
    }),
  }),
};

const login = { email: "ada@example.com", password: "pw" };

describe("testing an extension without a project", () => {
  it("runs a route of the extension with its settings and its database", async () => {
    const app = await testExtension(extension, { root, services: { db } });
    const answer = await app.post("/auth/login", login);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ token: `u1.${"x".repeat(32)}`, expiresIn: 3600 });
  });

  it("answers with the error the route throws, and checks the input", async () => {
    const app = await testExtension(extension, { root, services: { db } });
    expect(await app.post("/auth/login", { ...login, password: "no" })).toMatchObject({
      status: 401,
      body: { code: "wrong_password" },
    });
    expect(await app.post("/auth/login", { email: "nope" })).toMatchObject({ status: 400 });
  });

  it("keeps the rate limit across the calls", async () => {
    const app = await testExtension(extension, { root, services: { db } });
    for (let call = 0; call < 10; call++) await app.post("/auth/login", login);
    expect(await app.post("/auth/login", login)).toMatchObject({ status: 429 });
  });

  it("changes a setting for the test, and the variable it is kept in", async () => {
    const app = await testExtension(extension, {
      root,
      services: { db },
      settings: { tokenTtl: 60 },
    });
    expect((await app.post("/auth/login", login)).body).toMatchObject({ expiresIn: 60 });
  });

  it("answers 404 for a path no route has", async () => {
    const app = await testExtension(extension, { root, services: { db } });
    expect(await app.get("/nothing")).toMatchObject({ status: 404 });
    expect(await app.get("/auth/login")).toMatchObject({ status: 404 });
  });

  it("calls as a given user, with the rate limit of the application", async () => {
    const app = await testExtension(extension, { root, services: { db } });
    expect(await app.get("/auth/me")).toMatchObject({ status: 401 });
    const admin = app.as({ id: "u1", roles: ["admin"] });
    expect(await admin.get("/auth/me")).toMatchObject({ status: 200 });
    // Still unsigned from the application it was made from.
    expect(await app.get("/auth/me")).toMatchObject({ status: 401 });
    for (let call = 0; call < 10; call++) await admin.post("/auth/login", login);
    expect(await app.post("/auth/login", login)).toMatchObject({ status: 429 });
  });

  it("leaves out the files the extension excludes", async () => {
    const app = await testExtension({ ...extension, exclude: ["src/me.route.ts"] }, { root });
    expect(await app.get("/auth/me")).toMatchObject({ status: 404 });
  });

  it("reads a secret from the variables given, else a fixed value of its length", async () => {
    const fixed = await testExtension(extension, { root });
    expect((await fixed.get("/auth/key")).body).toEqual({ key: "x".repeat(32) });
    const given = await testExtension(extension, {
      root,
      env: { BASIC_AUTH_SECRET: "s".repeat(40) },
    });
    expect((await given.get("/auth/key")).body).toEqual({ key: "s".repeat(40) });
  });
});
