import { type AddressInfo, connect } from "node:net";

import "reflect-metadata";
import { inspect } from "node:util";

import {
  Controller,
  type DynamicModule,
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  Get,
  HttpException,
  Injectable,
  type INestApplication,
  Logger,
  type MiddlewareConsumer,
  Module,
  type OnModuleInit,
  type Provider,
  Put,
  RequestMethod,
  Scope,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { map } from "rxjs";
import request from "supertest";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { z } from "zod";

import { defineCheck, defineHook, defineNode, defineProvider, defineRoute, email } from "../index";
import {
  EXTENSION_ROUTE,
  EXTENSION_SERVICES,
  EXTENSION_USERS,
  ExtensionsModule,
  type InstalledExtension,
  NodeError,
  nodeCalls,
  nodeRunner,
  type SignedIn,
  type PersonCheck,
} from "./index";

const STORE = Symbol("STORE");

/** A sign-in of tests: `Bearer <id>:<role>`. */
const tokens = defineProvider({
  kind: "auth",
  name: "tokens",
  authenticate: (request) => {
    const match = /^Bearer (\w+):(\w+)$/.exec(request.headers.authorization ?? "");
    return match ? { id: match[1]!, roles: [match[2]!] } : null;
  },
});

const hello = defineRoute({
  method: "POST",
  path: "/hello",
  summary: "Greets someone",
  access: "public",
  input: { body: z.object({ name: z.string().min(1) }) },
  handle: ({ body, env }) => ({
    status: 200,
    body: { text: `Hello ${body.name}${env.DEMO_SUFFIX ?? ""}` },
  }),
});

const me = defineRoute({
  method: "GET",
  path: "/me",
  access: "user",
  handle: ({ user }) => ({ status: 200, body: { id: user?.id } }),
});

const admin = defineRoute({
  method: "GET",
  path: "/admin",
  access: { role: "admin" },
  handle: () => ({ status: 204 }),
});

const keyed = defineRoute({
  method: "GET",
  path: "/keyed/:id",
  access: "key",
  input: { params: z.object({ id: z.coerce.number().int() }) },
  rateLimit: { requests: 2, seconds: 60 },
  handle: ({ params, services }) => ({
    status: 200,
    body: { id: params.id, store: (services.store as { name: string }).name },
  }),
});

const optional = defineRoute({
  method: "POST",
  path: "/register",
  access: "public",
  enabled: (settings) => settings.registration === true,
  handle: () => ({ status: 201 }),
});

const guarded = defineRoute({
  method: "GET",
  path: "/guarded",
  access: "public",
  middleware: [
    async (context, next) =>
      context.request.headers["x-stop"] ? { status: 418, body: { message: "stopped" } } : next(),
  ],
  handle: () => ({ status: 200, body: { passed: true } }),
});

const failing = defineRoute({
  method: "GET",
  path: "/failing",
  access: "public",
  handle: () => {
    throw new Error("secret detail");
  },
});

const demo = (more: Partial<InstalledExtension> = {}): InstalledExtension => ({
  slug: "demo",
  settings: { registration: false },
  env: ["DEMO_SUFFIX"],
  routes: [hello, me, admin, keyed, optional, guarded, failing],
  providers: [tokens],
  ...more,
});

async function app(
  extensions: InstalledExtension[],
  project: (nest: INestApplication) => void = () => {},
  providers: Provider[] = [],
) {
  const moduleRef = await Test.createTestingModule({
    imports: [ExtensionsModule.forRoot(extensions, { services: { store: STORE } })],
    providers: [{ provide: STORE, useValue: { name: "the store" } }, ...providers],
  }).compile();
  const nest = moduleRef.createNestApplication({ logger: false });
  project(nest);
  await nest.init();
  onTestFinished(() => nest.close());
  return nest;
}

describe("the services an extension asks for in a NestJS app", () => {
  it("go to who the project chose, with the services of the app, before anything starts", async () => {
    const sent: unknown[] = [];
    const receipt = defineRoute({
      method: "POST",
      path: "/receipt",
      access: "public",
      handle: async () => {
        await email.send({ to: "ada@example.com", subject: "Receipt", text: "Thank you." });
        return { status: 204 };
      },
    });
    const answer = email.answer({ send: ({ to }, { settings }) => void sent.push([to, settings]) });
    class Greets {
      async onModuleInit() {
        await email.send({ to: "admin@example.com", subject: "Started", text: "It runs." });
      }
    }
    const nest = await app([
      demo({
        routes: [receipt],
        hooks: [defineHook({ at: "nestjs.imports@1", module: Greets })],
      }),
      { slug: "acme--smtp", settings: { from: "shop" }, answers: [answer] },
    ]);
    await request(nest.getHttpServer()).post("/receipt").expect(204);
    expect(sent).toEqual([
      ["admin@example.com", { from: "shop" }],
      ["ada@example.com", { from: "shop" }],
    ]);

    const without = await app([demo({ routes: [receipt] })]);
    const { body } = await request(without.getHttpServer()).post("/receipt").expect(503);
    expect(body.code).toBe("service_missing");
  });
});

describe("the routes of an extension in a NestJS app", () => {
  let api: string | undefined;
  beforeEach(() => {
    api = process.env.API_KEY;
    process.env.API_KEY = "the-key";
    process.env.DEMO_SUFFIX = "!";
  });
  afterEach(() => {
    if (api === undefined) delete process.env.API_KEY;
    else process.env.API_KEY = api;
    delete process.env.DEMO_SUFFIX;
  });

  it("answers with the input it validated and the variables it declares", async () => {
    const server = (await app([demo()])).getHttpServer();
    const answer = await request(server).post("/hello").send({ name: "Ada" });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ text: "Hello Ada!" });
  });

  it("refuses an input that is not valid with a 400 that says where", async () => {
    const server = (await app([demo()])).getHttpServer();
    const answer = await request(server).post("/hello").send({ name: "" });
    expect(answer.status).toBe(400);
    expect(answer.body.issues).toEqual([expect.objectContaining({ in: "body", path: "name" })]);
  });

  it("asks a user of the auth providers, and a role where the route needs one", async () => {
    const server = (await app([demo()])).getHttpServer();
    expect((await request(server).get("/me")).status).toBe(401);
    const signedIn = await request(server).get("/me").set("authorization", "Bearer ada:user");
    expect(signedIn.body).toEqual({ id: "ada" });
    expect(
      (await request(server).get("/admin").set("authorization", "Bearer ada:user")).status,
    ).toBe(403);
    expect(
      (await request(server).get("/admin").set("authorization", "Bearer bob:admin")).status,
    ).toBe(204);
  });

  it("follows what the app knows of the person once it gives a check: its role, its refusal", async () => {
    const nest = await app([demo()]);
    const seen: unknown[] = [];
    nest.get(EXTENSION_USERS).checkPeople(async (signedIn: SignedIn) => {
      seen.push(signedIn);
      return signedIn.user.id === "eve"
        ? { refused: { status: 403, message: "This account is blocked" } }
        : { role: signedIn.user.id === "ada" ? "admin" : null };
    });
    const get = (path: string, bearer: string) =>
      request(nest.getHttpServer()).get(path).set("authorization", `Bearer ${bearer}`);

    // The role is that of the app, whatever the module says of itself.
    expect((await get("/admin", "ada:user")).status).toBe(204);
    expect((await get("/admin", "bob:admin")).status).toBe(403);
    expect((await get("/me", "bob:admin")).status).toBe(200);
    expect((await get("/me", "eve:admin")).status).toBe(403);
    expect((await request(nest.getHttpServer()).get("/me")).status).toBe(401);
    expect(seen[0]).toEqual({ user: { id: "ada", roles: ["user"] }, extension: "demo" });
  });

  it("asks the key of the app, lends the services, and limits the rate", async () => {
    const server = (await app([demo()])).getHttpServer();
    expect((await request(server).get("/keyed/7")).status).toBe(401);
    const keyed = await request(server).get("/keyed/7").set("x-api-key", "the-key");
    expect(keyed.body).toEqual({ id: 7, store: "the store" });
    await request(server).get("/keyed/7").set("x-api-key", "the-key");
    const third = await request(server).get("/keyed/7").set("x-api-key", "the-key");
    expect(third.status).toBe(429);
    expect(third.headers["retry-after"]).toBe("60");
  });

  it("mounts a route of an option only when its setting says so", async () => {
    expect((await request((await app([demo()])).getHttpServer()).post("/register")).status).toBe(
      404,
    );
    const on = await app([demo({ settings: { registration: true } })]);
    expect((await request(on.getHttpServer()).post("/register")).status).toBe(201);
  });

  it("runs the middleware first, which may answer itself", async () => {
    const server = (await app([demo()])).getHttpServer();
    expect((await request(server).get("/guarded")).body).toEqual({ passed: true });
    expect((await request(server).get("/guarded").set("x-stop", "1")).status).toBe(418);
  });

  it("answers a 500 that tells nothing when a handler throws", async () => {
    const answer = await request((await app([demo()])).getHttpServer()).get("/failing");
    expect(answer.status).toBe(500);
    expect(JSON.stringify(answer.body)).not.toContain("secret detail");
  });

  it("writes why in the log of the app when a handler throws", async () => {
    const written = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    onTestFinished(() => written.mockRestore());

    await request((await app([demo()])).getHttpServer()).get("/failing");

    expect(written).toHaveBeenCalledWith(
      { err: expect.any(Error), route: "GET /failing of demo" },
      expect.stringContaining("secret detail"),
    );
  });

  // The values of a query are those of the caller: an email, a password hash.
  it("writes what Postgres said of a failed query, never its values", async () => {
    const written = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    onTestFinished(() => written.mockRestore());
    const cause = new Error("relation does not exist");
    const failed = Object.assign(new Error("Failed query: select ada@b.c", { cause }), {
      params: ["ada@b.c"],
    });
    const throwing = demo();
    for (const route of throwing.routes ?? []) {
      if (route.path !== "/failing") continue;
      route.handle = () => {
        throw failed;
      };
    }

    await request((await app([throwing])).getHttpServer()).get("/failing");

    expect(written).toHaveBeenCalledWith(
      { err: cause, route: "GET /failing of demo" },
      "relation does not exist",
    );
  });

  // A handler may throw anything: nothing, or what a pg client of its own threw.
  it.each([
    ["nothing", null],
    [
      "an error of Postgres with a row in its detail",
      Object.assign(new Error('invalid input syntax for type uuid: "ada@b.c"'), {
        code: "22P02",
        severity: "ERROR",
        detail: "Failing row contains (ada@b.c).",
      }),
    ],
    [
      "an error that wraps a failed query",
      new Error("Could not register", {
        cause: Object.assign(new Error("Failed query: insert ada@b.c"), {
          params: ["ada@b.c"],
          cause: Object.assign(new Error("duplicate key"), {
            code: "23505",
            severity: "ERROR",
            detail: "Key (email)=(ada@b.c) already exists.",
          }),
        }),
      }),
    ],
    [
      "two errors that are the cause of one another",
      (() => {
        const first = new Error("first");
        first.cause = new Error("second", { cause: first });
        return first;
      })(),
    ],
  ])("answers 500 and logs no value when a handler throws %s", async (_, thrown) => {
    const written = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    onTestFinished(() => written.mockRestore());
    const throwing = demo();
    for (const route of throwing.routes ?? []) {
      if (route.path !== "/failing") continue;
      route.handle = () => {
        throw thrown;
      };
    }

    await request((await app([throwing])).getHttpServer())
      .get("/failing")
      .expect(500);

    expect(written).toHaveBeenCalledOnce();
    expect(inspect(written.mock.calls, { depth: 10 })).not.toContain("ada@b.c");
  });

  it("applies the overrides of the person: path, access, rate limit", async () => {
    const overridden = demo({
      overrides: {
        "POST /hello": { path: "/greet", access: "key" },
        "GET /keyed/:id": { rateLimit: null },
      },
    });
    const server = (await app([overridden])).getHttpServer();
    expect((await request(server).post("/hello").send({ name: "Ada" })).status).toBe(404);
    expect((await request(server).post("/greet").send({ name: "Ada" })).status).toBe(401);
    for (let index = 0; index < 4; index += 1) {
      expect((await request(server).get("/keyed/1").set("x-api-key", "the-key")).status).toBe(200);
    }
  });

  it("tells the app's own routes who calls", async () => {
    const nest = await app([demo()]);
    const users = nest.get<{ userOf: (request: unknown) => Promise<unknown> }>(EXTENSION_USERS);
    const user = await users.userOf({ headers: { authorization: "Bearer ada:user" }, socket: {} });
    expect(user).toEqual({ id: "ada", roles: ["user"] });
  });

  it("tells them what the app knows of the caller: its role, and no one when it refuses them", async () => {
    const nest = await app([demo()]);
    const users = nest.get<{
      userOf: (request: unknown) => Promise<unknown>;
      checkPeople: (check: PersonCheck) => void;
    }>(EXTENSION_USERS);
    users.checkPeople(async ({ user }) =>
      user.id === "ada"
        ? { role: "seller" }
        : { refused: { status: 403, message: "This account is blocked" } },
    );
    const as = (bearer: string) =>
      users.userOf({ headers: { authorization: `Bearer ${bearer}` }, socket: {} });

    expect(await as("ada:admin")).toEqual({ id: "ada", roles: ["seller"] });
    expect(await as("bob:admin")).toBeNull();
  });

  it("lends the services of the app to a Nest module of an extension, read when it needs them", async () => {
    const lent = (await app([demo()])).get<Record<string, unknown>>(EXTENSION_SERVICES);
    expect(lent.store).toEqual({ name: "the store" });
    expect("store" in lent).toBe(true);
    expect(Object.keys(lent)).toEqual(["store"]);
  });

  it("lets an extension lend services under its key, readable only by those that declare it", async () => {
    const lends = defineProvider({
      kind: "service",
      name: "profiles",
      build: (context) => ({ seen: context.services.store }),
    });
    const reads: unknown[] = [];
    const reader = defineProvider({
      kind: "roles",
      name: "reader",
      roleOf: (_user, context) => {
        reads.push(context.use("lender"), context.use("other"));
        return null;
      },
    });
    const extensions = [
      { ...demo(), slug: "lender", providers: [lends] },
      { ...demo(), slug: "reader", uses: ["lender"], providers: [reader] },
    ];
    const nest = await app(extensions);
    await nest.get<{ roleOf: (id: string) => Promise<unknown> }>(EXTENSION_USERS).roleOf("ada");
    // `lender` is read; `other` is not installed: undefined.
    expect(reads).toEqual([{ seen: { name: "the store" } }, undefined]);
  });

  it("gives no role, not the column of the app, when a roles provider answers nothing", async () => {
    const lame = defineProvider({
      kind: "roles",
      name: "lame",
      roleOf: () => undefined as unknown as null,
    });
    const nest = await app([{ ...demo(), slug: "lame", providers: [lame] }]);
    const users = nest.get<{ roleOf: (id: string) => Promise<unknown> }>(EXTENSION_USERS);
    expect(await users.roleOf("ada")).toBeNull();
    // With no roles provider at all, the application keeps its own column.
    const bare = await app([demo()]);
    expect(
      await bare.get<{ roleOf: (id: string) => Promise<unknown> }>(EXTENSION_USERS).roleOf("ada"),
    ).toBeUndefined();
  });

  it("tells every extension that a person was made, and fails once if any could not clear", async () => {
    const seen: string[] = [];
    const hook = (name: string, fails = false) =>
      defineHook({
        at: "api.person-created@1",
        run: (person, context) => {
          seen.push(`${name}:${person.id}:${person.provider}`);
          void context;
          if (fails) throw new Error("down");
        },
      });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const nest = await app([
      { ...demo(), slug: "a", hooks: [hook("a")] },
      { ...demo(), slug: "b", hooks: [hook("b", true)] },
      { ...demo(), slug: "c", hooks: [hook("c")] },
    ]);
    const users = nest.get<{
      personCreated: (person: {
        id: string;
        provider: string;
        name: string | null;
      }) => Promise<void>;
    }>(EXTENSION_USERS);
    await expect(users.personCreated({ id: "ada", provider: "basic", name: null })).rejects.toThrow(
      /What b kept for the person could not be cleared/,
    );
    // The one after the failure still ran: a failure never leaves another extension's rows behind.
    expect(seen).toEqual(["a:ada:basic", "b:ada:basic", "c:ada:basic"]);
    errors.mockRestore();
  });

  it("asks the hook of an extension for a simulation, and names only those that have one", async () => {
    const hook = defineHook({
      at: "api.simulation@1",
      run: (input) => ({
        seen: `${input.role}:${input.profiles.join(",")}:${input.person ?? "-"}`,
      }),
    });
    const nest = await app([
      { ...demo(), slug: "a", hooks: [hook] },
      { ...demo(), slug: "b" },
    ]);
    const users = nest.get<{
      simulators: () => string[];
      simulate: (slug: string, input: unknown) => Promise<unknown>;
    }>(EXTENSION_USERS);
    expect(users.simulators()).toEqual(["a"]);
    const signal = new AbortController().signal;
    expect(await users.simulate("a", { role: "r_user", profiles: ["p1", "p2"], signal })).toEqual({
      seen: "r_user:p1,p2:-",
    });
    // An extension with no such hook is a mistake, not "nothing to simulate".
    await expect(users.simulate("b", { role: "r_user", profiles: [], signal })).rejects.toThrow(
      /b has no hook at api.simulation@1/,
    );
  });

  it("does not start when a service that another extension declares failed to build", async () => {
    const broken = defineProvider({
      kind: "service",
      name: "scope",
      build: () => {
        throw new Error("no");
      },
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => quiet.mockRestore());
    const reader = { ...demo(), slug: "reader", uses: ["broken"] };
    await expect(app([{ ...demo(), slug: "broken", providers: [broken] }, reader])).rejects.toThrow(
      /does not start.*broken/,
    );
    // A broken service that nobody declares does not stop the others: it is only logged.
    await expect(app([{ ...demo(), slug: "broken", providers: [broken] }])).resolves.toBeDefined();
    expect(quiet).toHaveBeenCalledWith(
      expect.stringContaining("service of broken could not be built"),
    );
  });

  it("refuses to use an extension when the list of the installed ones is missing", async () => {
    const { contextOf } = await import("../extension/installed");
    const context = contextOf({ ...demo(), slug: "reader", uses: ["lender"] }, {});
    expect(() => context.use("lender")).toThrow(/list of the extensions installed is missing/);
  });

  it("refuses to read an extension that is installed but not declared, never reads it as absent", async () => {
    const reads: string[] = [];
    const reader = defineProvider({
      kind: "roles",
      name: "reader",
      roleOf: (_user, context) => {
        reads.push(String(context.use("absent")));
        try {
          context.use("silent");
        } catch (error) {
          reads.push((error as Error).message);
        }
        return null;
      },
    });
    const nest = await app([
      { ...demo(), slug: "silent" },
      { ...demo(), slug: "reader", providers: [reader] },
    ]);
    await nest.get<{ roleOf: (id: string) => Promise<unknown> }>(EXTENSION_USERS).roleOf("ada");
    // Not installed: undefined. Installed and not declared: a refusal, so a right that the
    // extension narrows (a scope) cannot read as "no scope" and open every row.
    expect(reads).toEqual([
      "undefined",
      "reader reads silent, which it does not declare in requires or integrates",
    ]);
  });

  it("gives a node the person of the workflow that calls it, and none outside one", async () => {
    const { AsyncLocalStorage } = await import("node:async_hooks");
    const seen: unknown[] = [];
    const watcher = defineProvider({
      kind: "roles",
      name: "watcher",
      roleOf: (_user, context) => {
        seen.push(context.caller);
        return null;
      },
    });
    const nest = await app([demo({ providers: [tokens, watcher] })]);
    const users = nest.get<{ roleOf: (id: string) => Promise<unknown> }>(EXTENSION_USERS);
    const key = Symbol.for("nocode.workflow-caller");
    const storage = new AsyncLocalStorage<{ id: string; role: string | null }>();
    (globalThis as Record<symbol, unknown>)[key] = storage;
    onTestFinished(() => {
      delete (globalThis as Record<symbol, unknown>)[key];
    });
    await storage.run({ id: "ada", role: "Manager" }, () => users.roleOf("x"));
    await users.roleOf("x");
    expect(seen).toEqual([{ id: "ada", role: "Manager" }, undefined]);
  });

  it("gives the role by its id with the bypass, and undefined when no provider says", async () => {
    type Ref = {
      roleRefOf: (userId: string) => Promise<{ id: string; bypass: boolean } | null | undefined>;
    };
    const roles = defineProvider({
      kind: "roles",
      name: "core",
      roleOf: () => "Admin",
      roleRefOf: () => ({ id: "r_admin", bypass: true }),
    });
    const given = (await app([demo({ providers: [tokens, roles] })])).get<Ref>(EXTENSION_USERS);
    expect(await given.roleRefOf("ada")).toEqual({ id: "r_admin", bypass: true });
    const bare = (await app([demo()])).get<Ref>(EXTENSION_USERS);
    expect(await bare.roleRefOf("ada")).toBeUndefined();
  });

  it("asks the roles provider which role a person has, and says none is installed when none is (ADR 0092)", async () => {
    type Roles = { roleOf: (userId: string) => Promise<string | null | undefined> };
    const roles = defineProvider({
      kind: "roles",
      name: "core",
      roleOf: (userId) => (userId === "ada" ? "Manager" : null),
    });
    const given = (await app([demo({ providers: [tokens, roles] })])).get<Roles>(EXTENSION_USERS);
    expect(await given.roleOf("ada")).toBe("Manager");
    // A person it does not know has no role: null, not "no provider".
    expect(await given.roleOf("bob")).toBeNull();

    const bare = (await app([demo()])).get<Roles>(EXTENSION_USERS);
    expect(await bare.roleOf("ada")).toBeUndefined();
  });

  it("gives a role through the roles provider, and says none handled it when none is installed", async () => {
    type Gives = { setRoleOf: (userId: string, role: string | null) => Promise<boolean> };
    const written: unknown[] = [];
    const roles = defineProvider({
      kind: "roles",
      name: "core",
      roleOf: () => null,
      setRole: (userId, role) => {
        if (role === "Nope") throw new Error("No role Nope");
        written.push([userId, role]);
      },
    });
    const given = (await app([demo({ providers: [tokens, roles] })])).get<Gives>(EXTENSION_USERS);
    expect(await given.setRoleOf("ada", "Manager")).toBe(true);
    expect(written).toEqual([["ada", "Manager"]]);
    await expect(given.setRoleOf("ada", "Nope")).rejects.toThrow("No role Nope");

    const bare = (await app([demo()])).get<Gives>(EXTENSION_USERS);
    expect(await bare.setRoleOf("ada", "Manager")).toBe(false);

    // A roles provider with no way to give one: refused, never "done" with the column nobody reads.
    const readOnly = defineProvider({ kind: "roles", name: "ro", roleOf: () => null });
    const stuck = (await app([demo({ providers: [tokens, readOnly] })])).get<Gives>(
      EXTENSION_USERS,
    );
    await expect(stuck.setRoleOf("ada", "Manager")).rejects.toThrow(/cannot be given from here/);
  });
});

describe("the nodes of an extension in the workflows of a NestJS app", () => {
  const shout = defineNode({
    name: { en: "Shout", fr: "Crier" },
    category: "text",
    input: z.object({ text: z.string().min(1) }),
    output: z.object({ text: z.string() }),
    run: (input, { env, services }) => ({
      text: `${input.text.toUpperCase()}${env.DEMO_SUFFIX ?? ""} (${(services.store as { name: string }).name})`,
    }),
  });
  const broken = defineNode({
    name: { en: "Broken", fr: "Cassé" },
    category: "text",
    input: z.object({}),
    output: z.object({ text: z.string() }),
    run: () => ({ text: 1 }) as unknown as { text: string },
  });

  it("labels the fields of its input, and only them", () => {
    const base = { name: { en: "Shout", fr: "Crier" }, category: "text", run: () => undefined };
    const input = z.object({ text: z.string(), loud: z.boolean().optional() });
    const labelled = defineNode({
      ...base,
      input,
      fields: { text: { label: { en: "Text", fr: "Texte" } } },
    });
    expect(labelled.fields).toEqual({ text: { label: { en: "Text", fr: "Texte" } } });
    // @ts-expect-error -- the input has no such field
    defineNode({ ...base, input, fields: { txet: { label: { en: "Text", fr: "Texte" } } } });
  });

  it("runs a node with the services the module lends, its input and output checked", async () => {
    const extensions = [demo({ routes: [], nodes: { shout, broken } })];
    const run = nodeRunner(extensions);
    await app(extensions);

    expect(await run("demo", "shout", { text: "hi" })).toEqual({ text: "HI (the store)" });
    await expect(run("demo", "shout", { text: "" })).rejects.toThrow(
      /The input of demo shout is not valid: text:/,
    );
    // What it gives against what it says it gives: the step fails rather than keep a wrong value.
    await expect(run("demo", "broken", {})).rejects.toThrow(/expected string/);
    await expect(run("demo", "whisper", {})).rejects.toBeInstanceOf(NodeError);
    await expect(run("other", "shout", {})).rejects.toThrow(
      "No node shout of other in this application: install it again",
    );
  });

  it("calls a node as a function typed by its schemas, run as by its names", async () => {
    const extensions = [demo({ routes: [], nodes: { "shout-loud": shout, broken } })];
    const Demo = nodeCalls(extensions, "demo", { shoutLoud: shout, broken });
    await app(extensions);

    expectTypeOf(Demo.shoutLoud).toEqualTypeOf<
      (input: { text: string }) => Promise<{ text: string }>
    >();
    expect(await Demo.shoutLoud({ text: "hi" })).toEqual({ text: "HI (the store)" });
    // @ts-expect-error -- a field of the wrong type is an error of the code, and still of the run
    await expect(Demo.shoutLoud({ text: 1 })).rejects.toThrow(
      /The input of demo shout-loud is not valid: text:/,
    );
    await expect(Demo.broken({})).rejects.toThrow(/expected string/);
  });

  it("gives unknown for a node that says no output, and takes what its input reads", () => {
    const later = defineNode({
      name: { en: "Later", fr: "Plus tard" },
      category: "time",
      input: z.object({ days: z.number().default(1), note: z.string().optional() }),
      run: ({ days }) => days,
    });
    const Demo = nodeCalls([], "demo", { later });
    expectTypeOf(Demo.later).parameter(0).toEqualTypeOf<{ days?: number; note?: string }>();
    expectTypeOf(Demo.later).returns.toEqualTypeOf<Promise<unknown>>();
  });

  it("refuses a node the list of the app no longer has", async () => {
    const Demo = nodeCalls([demo({ routes: [] })], "demo", { shout });
    await expect(Demo.shout({ text: "hi" })).rejects.toBeInstanceOf(NodeError);
  });
});

describe("the modules of the hooks at nestjs.imports@1 (ADR 0076)", () => {
  const started: string[] = [];
  beforeEach(() => {
    started.length = 0;
  });

  /** An extension whose module says when it starts. */
  const starting = (name: string, order?: "first" | "last"): InstalledExtension => {
    class Starting implements OnModuleInit {
      onModuleInit() {
        started.push(name);
      }
    }
    Module({})(Starting);
    return demo({
      slug: name,
      routes: [],
      hooks: [defineHook({ at: "nestjs.imports@1", module: Starting, ...(order && { order }) })],
    });
  };

  it("bring their guards and their start-up code to the application", async () => {
    class Guard {
      canActivate(context: ExecutionContext) {
        return context.switchToHttp().getRequest().headers["x-stop"] === undefined;
      }
    }
    class Guards {}
    Module({ providers: [{ provide: APP_GUARD, useClass: Guard }] })(Guards);
    class Ping {
      ping() {
        return "pong";
      }
    }
    Get("ping")(Ping.prototype, "ping", Object.getOwnPropertyDescriptor(Ping.prototype, "ping")!);
    Controller()(Ping);
    const moduleRef = await Test.createTestingModule({
      imports: [
        ExtensionsModule.forRoot([
          demo({ hooks: [defineHook({ at: "nestjs.imports@1", module: { module: Guards } })] }),
          starting("audit"),
        ]),
      ],
      controllers: [Ping],
    }).compile();
    const nest = moduleRef.createNestApplication({ logger: false });
    await nest.init();
    onTestFinished(() => nest.close());

    expect(started).toEqual(["audit"]);
    // A route of the application, which the extension has never heard of.
    await request(nest.getHttpServer()).get("/ping").expect(200, "pong");
    await request(nest.getHttpServer()).get("/ping").set("x-stop", "1").expect(403);
  });

  it("are taken in the order they ask, then in that of the list", () => {
    const { imports = [] } = ExtensionsModule.forRoot([
      starting("a", "last"),
      starting("b"),
      starting("c", "first"),
      starting("d"),
    ]);
    for (const each of imports) new (each as new () => OnModuleInit)().onModuleInit();
    expect(started).toEqual(["c", "b", "d", "a"]);
  });
});

describe("the hooks at api.request@1 (ADR 0076)", () => {
  /** Answers 418 to a request with `x-stop: <name>`, and says what it saw. */
  const stopping = (name: string, seen: string[], order?: "first" | "last") =>
    demo({
      slug: name,
      env: ["DEMO_SUFFIX"],
      hooks: [
        defineHook({
          at: "api.request@1",
          ...(order && { order }),
          run: ({ method, path, headers }, { env, settings }) => {
            seen.push(`${name} ${method} ${path}`);
            if (headers["x-throw"] === name) throw new Error("secret detail");
            if (headers["x-stop"] !== name) return;
            const body = { by: name, suffix: env.DEMO_SUFFIX, settings };
            return { status: 418, headers: { "x-by": name }, body };
          },
        }),
      ],
    });

  /** An application with routes of its own, beside those of the extensions. */
  async function withRoutes(
    extensions: InstalledExtension[],
    modules: DynamicModule[] = [],
    setUp?: (nest: INestApplication) => void,
  ) {
    const controller = (prefix: string, routes: [typeof Get, string][]) => {
      class Own {}
      for (const [method, path] of routes) {
        const name = `own ${path}`;
        const own = { value: () => "own", writable: true, configurable: true };
        Object.defineProperty(Own.prototype, name, own);
        method(path)(Own.prototype, name, own);
      }
      Controller(prefix)(Own);
      return Own;
    };
    const moduleRef = await Test.createTestingModule({
      imports: [ExtensionsModule.forRoot(extensions), ...modules],
      controllers: [
        controller("health", [[Get, ""]]),
        controller("admin/v1", [[Get, "runs"]]),
        // As a project may have: parameters that the paths of the tool fit too.
        controller("", [
          [Get, "orders"],
          [Get, "health/visits"],
          [Put, ":slug"],
          [Get, ":tenant/v1/orders"],
        ]),
      ],
    }).compile();
    const nest = moduleRef.createNestApplication({ logger: false });
    setUp?.(nest);
    await nest.init();
    onTestFinished(() => nest.close());
    return nest.getHttpServer();
  }

  it("let a request go on or answer in its place, on the routes of the app and of the extensions", async () => {
    process.env.DEMO_SUFFIX = "!";
    onTestFinished(() => void delete process.env.DEMO_SUFFIX);
    const seen: string[] = [];
    const server = await withRoutes([stopping("one", seen)]);
    await request(server).get("/orders?page=2").expect(200, "own");
    await request(server).post("/hello").send({ name: "Ada" }).expect(200, { text: "Hello Ada!" });
    expect(seen).toEqual(["one GET /orders", "one POST /hello"]);
    const answer = { by: "one", suffix: "!", settings: { registration: false } };
    for (const path of ["/orders", "/guarded", "/nowhere"]) {
      const { body } = await request(server).get(path).set("x-stop", "one").expect(418);
      expect(body).toEqual(answer);
    }
    await request(server).get("/orders").set("x-stop", "one").expect("x-by", "one");
  });

  it("never see the admin API nor the health of the application, however they are written", async () => {
    const seen: string[] = [];
    const server = await withRoutes([stopping("one", seen)]);
    for (const path of [
      "/health",
      "/HEALTH/",
      "/health?x=/orders",
      "/admin/v1/runs",
      "/Admin/V1/runs",
    ]) {
      await request(server).get(path).set("x-stop", "one").expect(200, "own");
    }
    expect(seen).toEqual([]);
    // Another route of the project, though its path starts the same.
    await request(server).get("/health/visits").set("x-stop", "one").expect(418);
  });

  it.each(["api", "/api/", ":tenant/api"])(
    "never see them under the global prefix %s either",
    async (prefix) => {
      const seen: string[] = [];
      const server = await withRoutes([stopping("one", seen)], [], (nest) =>
        nest.setGlobalPrefix(prefix),
      );
      const under = prefix.startsWith(":") ? "/acme/api" : "/api";
      for (const path of ["/health", "/HEALTH/", "/admin/v1/runs", "/Admin/V1/runs"]) {
        await request(server).get(`${under}${path}`).set("x-stop", "one").expect(200, "own");
      }
      expect(seen).toEqual([]);
      await request(server).get(`${under}/orders`).set("x-stop", "one").expect(418);
      // A route of the project that answers under the admin API runs unseen: it is not there.
      await request(server).get(`${under}/admin/v1/orders`).expect(404);
    },
  );

  it.each([
    ["api", ["health"], "/health", "/api/health"],
    [":tenant", ["docs/health"], "/acme/health", "/docs/health"],
  ])(
    "read the prefix %s only where the project puts it (%s left out)",
    async (prefix, exclude, unseen, seenPath) => {
      const seen: string[] = [];
      const server = await withRoutes([stopping("one", seen)], [], (nest) =>
        nest.setGlobalPrefix(prefix, { exclude }),
      );
      await request(server).get(seenPath).set("x-stop", "one").expect(418);
      seen.length = 0;
      await request(server).get(unseen).set("x-stop", "one").expect(200, "own");
      expect(seen).toEqual([]);
    },
  );

  it("see the other routes that the paths of the tool fit, or keep them from answering", async () => {
    const seen: string[] = [];
    const tenant = defineRoute({
      method: "GET",
      path: "/:tenant/v1/hello",
      summary: "Greets a tenant",
      access: "public",
      handle: () => ({ status: 200, body: "hello" }),
    });
    const server = await withRoutes([
      stopping("one", seen),
      demo({ slug: "two", routes: [tenant] }),
    ]);
    for (const path of ["/health", "/HEALTH/"]) {
      await request(server).put(path).set("x-stop", "one").expect(418);
    }
    for (const path of ["orders", "hello"]) {
      await request(server).get(`/acme/v1/${path}`).expect(200);
      await request(server).get(`/acme/v1/${path}`).set("x-stop", "one").expect(418);
      await request(server).get(`/admin/v1/${path}`).expect(404);
      await request(server).get(`/ADMIN/v1/${path}/`).expect(404);
    }
  });

  it("see the path the application answers, however the client writes the address", async () => {
    const seen: string[] = [];
    const server = await withRoutes([stopping("one", seen)]);
    const { port } = server.listen(0).address() as AddressInfo;
    const statusOf = (path: string, headers = {}) =>
      new Promise((resolve, reject) => {
        // Written as it is: the client of Node would refuse some of them.
        const socket = connect(port, "127.0.0.1", () => {
          const lines = { host: "x", connection: "close", ...headers };
          const head = Object.entries(lines).map(([name, value]) => `${name}: ${value}`);
          socket.write([`GET ${path} HTTP/1.1`, ...head, "", ""].join("\r\n"));
        });
        let answer = "";
        socket.on("data", (data) => (answer += data));
        socket.on("end", () => resolve(Number(answer.split(" ")[1])));
        socket.on("error", reject);
      });
    for (const path of [
      "/orders/",
      "/orders?page=/health",
      "/orders#a",
      "http://elsewhere/orders",
      "ws://elsewhere/orders",
      "ws://elsewhere/orders?a#b",
    ]) {
      seen.length = 0;
      // The route answers that address, so the hook must see it as the path of the route.
      expect([path, await statusOf(path)]).toEqual([path, 200]);
      expect([path, await statusOf(path, { "x-stop": "one" })]).toEqual([path, 418]);
      expect(seen).toEqual(["one GET /orders", "one GET /orders"]);
    }
  });

  it("are given what the request is, not what it carries", async () => {
    const given: string[][] = [];
    const run = (asked: object) => void given.push(Object.keys(asked).toSorted());
    const hooks = [defineHook({ at: "api.request@1", run })];
    const server = await withRoutes([demo({ slug: "one", hooks })]);
    await request(server).post("/hello?a=1").send({ name: "Ada" }).expect(200);
    expect(given).toEqual([["headers", "ip", "method", "path"]]);
  });

  it("run after the middleware of the global modules, which log the requests they answer", async () => {
    const logged: string[] = [];
    class Logging {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((asked: { originalUrl: string }, _: unknown, next: () => void) => {
            logged.push(asked.originalUrl);
            next();
          })
          .forRoutes("{*path}");
      }
    }
    const server = await withRoutes([stopping("one", [])], [{ module: Logging, global: true }]);
    await request(server).get("/orders").set("x-stop", "one").expect(418);
    expect(logged).toEqual(["/orders"]);
  });

  it("run in the order they ask, and stop at the first that answers", async () => {
    const seen: string[] = [];
    const server = await withRoutes([
      stopping("a", seen, "last"),
      stopping("b", seen),
      stopping("c", seen, "first"),
    ]);
    await request(server).get("/orders").expect(200);
    expect(seen).toEqual(["c GET /orders", "b GET /orders", "a GET /orders"]);
    seen.length = 0;
    await request(server).get("/orders").set("x-stop", "b").expect(418);
    expect(seen).toEqual(["c GET /orders", "b GET /orders"]);
  });

  it("answer a 500 when one throws, and the log names its extension", async () => {
    const logged = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const seen: string[] = [];
    const server = await withRoutes([stopping("one", seen), stopping("two", seen)]);
    await request(server).get("/orders").set("x-throw", "one").expect(500, {
      statusCode: 500,
      error: "Internal Server Error",
      message: "Internal server error",
      code: "internal_error",
    });
    // The route is not reached, nor the next extension.
    expect(seen).toEqual(["one GET /orders"]);
    expect(logged).toHaveBeenCalledWith(
      { err: expect.objectContaining({ message: "secret detail" }), extension: "one" },
      "The hook api.request@1 of one failed",
    );
    await request(server).get("/orders").expect(200, "own");
  });
});

describe("a check of an extension (ADR 0092)", () => {
  it("is given back as a check, and reads the project it is given", async () => {
    const check = defineCheck({
      name: "rules",
      run: async (project) => {
        const text = await project.read("data/rules.json");
        return text === undefined ? [{ file: "data/rules.json", message: "There is no file" }] : [];
      },
    });
    expect(check.kind).toBe("check");
    const none = { read: async () => undefined, list: async () => [] };
    expect(await check.run(none)).toEqual([
      { file: "data/rules.json", message: "There is no file" },
    ]);
    expect(await check.run({ ...none, read: async () => "{}" })).toEqual([]);
  });
  it("mounts the routes of an extension under its base address", async () => {
    const nest = await app([demo({ baseAddress: "/billing" })]);
    const server = nest.getHttpServer();
    expect((await request(server).post("/billing/hello").send({ name: "Ada" })).status).toBe(200);
    expect((await request(server).post("/hello").send({ name: "Ada" })).status).toBe(404);
  });

  it("answers at the base address itself for a route on /, and moves an overridden path under it", async () => {
    const root = defineRoute({
      method: "GET",
      path: "/",
      access: "public",
      handle: () => ({ status: 200, body: { root: true } }),
    });
    const nest = await app([
      demo({
        baseAddress: "/billing",
        routes: [root, hello],
        overrides: { "POST /hello": { path: "/hi" } },
      }),
    ]);
    const server = nest.getHttpServer();
    expect((await request(server).get("/billing")).body).toEqual({ root: true });
    expect((await request(server).post("/billing/hi").send({ name: "Ada" })).status).toBe(200);
  });
});

describe("the routes of an extension follow the project (#1967)", () => {
  beforeEach(() => {
    process.env.API_KEY = "the-key";
  });
  afterEach(() => {
    delete process.env.API_KEY;
  });

  it("answers under the global prefix of the project, and only there", async () => {
    const nest = await app([demo()], (each) => each.setGlobalPrefix("api"));
    const server = nest.getHttpServer();
    expect((await request(server).post("/api/hello").send({ name: "Ada" })).status).toBe(200);
    expect((await request(server).post("/hello").send({ name: "Ada" })).status).toBe(404);
    expect((await request(server).get("/api/keyed/7").set("x-api-key", "the-key")).status).toBe(
      200,
    );
  });

  it("leaves a route out of the prefix where the project does", async () => {
    const nest = await app([demo()], (each) =>
      each.setGlobalPrefix("api", {
        exclude: [{ path: "hello", method: RequestMethod.POST }],
      }),
    );
    const server = nest.getHttpServer();
    expect((await request(server).post("/hello").send({ name: "Ada" })).status).toBe(200);
    expect(
      (await request(server).get("/api/me").set("authorization", "Bearer a:user")).status,
    ).toBe(200);
  });

  it("lists the real addresses in the OpenAPI document", async () => {
    const nest = await app([demo()], (each) => each.setGlobalPrefix("/api/"));
    expect(Object.keys(nest.get(EXTENSION_USERS).openApiPaths())).toEqual(
      expect.arrayContaining(["/api/hello", "/api/keyed/{id}"]),
    );
  });

  it("runs the guards the project gave to all its routes, whoever refuses", async () => {
    const seen: string[] = [];
    const nest = await app([demo()], (each) =>
      each.useGlobalGuards({
        canActivate(context: ExecutionContext) {
          const http = context
            .switchToHttp()
            .getRequest<{ headers: Record<string, string>; url: string }>();
          seen.push(http.url);
          if (http.headers["x-deny"] === "forbidden") return false;
          if (http.headers["x-deny"] === "teapot") throw new HttpException("A teapot", 418);
          return true;
        },
      }),
    );
    const server = nest.getHttpServer();
    expect((await request(server).post("/hello").send({ name: "Ada" })).status).toBe(200);
    const closed = await request(server).post("/hello").set("x-deny", "forbidden").send({});
    expect(closed.status).toBe(403);
    expect(closed.body).toEqual({
      statusCode: 403,
      error: "Forbidden",
      message: "Forbidden resource",
      code: "forbidden",
    });
    const teapot = await request(server)
      .post("/hello")
      .set("x-deny", "teapot")
      .send({ name: "Ada" });
    expect(teapot.status).toBe(418);
    expect(teapot.body).toMatchObject({
      message: "A teapot",
      code: "error_418",
    });
    // A refusal comes before the route: its handler never ran and no rate limit was spent.
    expect(seen).toEqual(["/hello", "/hello", "/hello"]);
  });

  it("runs a guard given as APP_GUARD, as one given to useGlobalGuards", async () => {
    const nest = await app([demo()], () => {}, [
      { provide: APP_GUARD, useValue: { canActivate: () => false } },
    ]);
    // An invalid body: a 400 would show that the route ran before the guard.
    const answer = await request(nest.getHttpServer()).post("/hello").send({});
    expect(answer.status).toBe(403);
    expect(answer.body.code).toBe("forbidden");
  });

  it("lets a guard that opens the public routes of the project read that of an extension route", async () => {
    // As a project that protects all its routes writes it: a guard of its own that lets through
    // what is marked public, which reads that mark with a Reflector.
    const reads: unknown[] = [];
    const closed: CanActivate = {
      canActivate(context: ExecutionContext) {
        const info = Reflect.getMetadata(EXTENSION_ROUTE, context.getHandler()) as
          | { access: string }
          | undefined;
        reads.push(info);
        return info?.access === "public";
      },
    };
    const nest = await app([demo()], (each) => each.useGlobalGuards(closed));
    const server = nest.getHttpServer();
    expect((await request(server).post("/hello").send({ name: "Ada" })).status).toBe(200);
    expect((await request(server).get("/me").set("authorization", "Bearer a:user")).status).toBe(
      403,
    );
    expect(reads[0]).toEqual({
      extension: "demo",
      method: "POST",
      path: "/hello",
      access: "public",
    });
  });

  it("does not start when a guard of the project is scoped to the request, and says which", async () => {
    class PerRequestGuard implements CanActivate {
      canActivate() {
        return false;
      }
    }
    // As a decorator would: this package compiles without them.
    Injectable({ scope: Scope.REQUEST })(PerRequestGuard);
    await expect(
      app([demo()], () => {}, [{ provide: APP_GUARD, useClass: PerRequestGuard }]),
    ).rejects.toThrow(/PerRequestGuard is scoped to the request/);
  });

  it("starts with a request-scoped guard when no extension has a route", async () => {
    class PerRequestGuard implements CanActivate {
      canActivate() {
        return true;
      }
    }
    // As a decorator would: this package compiles without them.
    Injectable({ scope: Scope.REQUEST })(PerRequestGuard);
    const nest = await app([demo({ routes: [] })], () => {}, [
      { provide: APP_GUARD, useClass: PerRequestGuard },
    ]);
    expect(nest).toBeDefined();
  });

  it("runs the interceptors of the project around the answer", async () => {
    const nest = await app([demo()], (each) =>
      each.useGlobalInterceptors({
        intercept: (_context: ExecutionContext, next: CallHandler) =>
          next.handle().pipe(map((body: { text: string }) => ({ ...body, seen: true }))),
      }),
    );
    const answer = await request(nest.getHttpServer()).post("/hello").send({ name: "Ada" });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ text: "Hello Ada", seen: true });
  });

  it("writes every refusal of the runtime as the project writes its errors, with a code", async () => {
    const server = (await app([demo()])).getHttpServer();
    const body = (status: number, error: string, code: string) =>
      expect.objectContaining({
        statusCode: status,
        error,
        code,
        message: expect.any(String),
      });

    expect((await request(server).post("/hello").send({ name: "" })).body).toEqual(
      expect.objectContaining({
        statusCode: 400,
        error: "Bad Request",
        code: "invalid_input",
      }),
    );
    expect((await request(server).get("/me")).body).toEqual(
      body(401, "Unauthorized", "sign_in_required"),
    );
    expect((await request(server).get("/keyed/7")).body).toEqual(
      body(401, "Unauthorized", "api_key_required"),
    );
    expect(
      (await request(server).get("/admin").set("authorization", "Bearer a:user")).body,
    ).toEqual(body(403, "Forbidden", "role_required"));
    await request(server).get("/keyed/7").set("x-api-key", "the-key");
    await request(server).get("/keyed/7").set("x-api-key", "the-key");
    expect((await request(server).get("/keyed/7").set("x-api-key", "the-key")).body).toEqual(
      body(429, "Too Many Requests", "too_many_requests"),
    );
  });
});
