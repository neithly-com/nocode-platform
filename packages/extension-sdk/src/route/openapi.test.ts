import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { InstalledExtension } from "../extension/installed";
import { defineRoute } from "./define-route";
import { openApiPathsOf } from "./openapi";

const login = defineRoute({
  method: "POST",
  path: "/auth/login",
  summary: "Sign in with an email and a password",
  access: "public",
  input: { body: z.object({ email: z.email(), password: z.string() }) },
  output: { 200: z.object({ token: z.string() }), 401: z.object({ message: z.string() }) },
  handle: () => ({ status: 200 }),
});

const item = defineRoute({
  method: "GET",
  path: "/items/:id",
  access: { role: "admin" },
  input: {
    params: z.object({ id: z.coerce.number() }),
    query: z.object({ full: z.boolean().optional() }),
  },
  handle: () => ({ status: 200 }),
});

const keyed = defineRoute({
  method: "GET",
  path: "/keyed/:name",
  access: "key",
  handle: () => ({ status: 200 }),
});

const optional = defineRoute({
  method: "POST",
  path: "/auth/register",
  access: "public",
  enabled: (settings) => settings.registration === true,
  handle: () => ({ status: 201 }),
});

const demo = (settings = {}, more: Partial<InstalledExtension> = {}): InstalledExtension => ({
  slug: "demo",
  settings,
  routes: [login, item, keyed, optional],
  ...more,
});

describe("the OpenAPI paths of an extension", () => {
  it("lists a route with its summary, its body and its answers", () => {
    const { "/auth/login": path } = openApiPathsOf([demo()]);

    expect(path).toMatchObject({
      post: {
        summary: "Sign in with an email and a password",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["email", "password"] },
            },
          },
        },
        responses: {
          200: { content: { "application/json": { schema: { type: "object" } } } },
          401: {},
        },
      },
    });
    expect((path!.post as { security?: unknown }).security).toBeUndefined();
  });

  it("writes parameters as OpenAPI does, and asks what the access asks", () => {
    const paths = openApiPathsOf([demo()]);

    expect(paths["/items/{id}"]!.get).toMatchObject({
      parameters: [
        { name: "id", in: "path", required: true },
        { name: "full", in: "query", required: false },
      ],
      security: [{ bearer: [] }],
    });
    // A parameter the route gave no schema for is still a parameter of the path.
    expect(paths["/keyed/{name}"]!.get).toMatchObject({
      parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
      security: [{ "api-key": [] }],
    });
  });

  it("leaves out a route that its setting turns off, and writes the path the person gave", () => {
    expect(Object.keys(openApiPathsOf([demo({ registration: false })]))).not.toContain(
      "/auth/register",
    );
    expect(Object.keys(openApiPathsOf([demo({ registration: true })]))).toContain("/auth/register");

    const moved = openApiPathsOf([
      demo({}, { overrides: { "POST /auth/login": { path: "/sign-in" } } }),
    ]);
    expect(Object.keys(moved)).toContain("/sign-in");
    expect(Object.keys(moved)).not.toContain("/auth/login");
  });

  it("leaves open a field that has no JSON form, rather than failing the document", () => {
    const odd = defineRoute({
      method: "POST",
      path: "/odd",
      access: "public",
      input: {
        body: z.object({ when: z.date(), upper: z.string().transform((text) => text.length) }),
      },
      handle: () => ({ status: 200 }),
    });

    const paths = openApiPathsOf([{ slug: "odd", settings: {}, routes: [odd] }]);

    expect(paths["/odd"]!.post).toMatchObject({
      requestBody: { content: { "application/json": { schema: { type: "object" } } } },
    });
  });
});
