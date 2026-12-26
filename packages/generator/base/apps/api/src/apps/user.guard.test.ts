import type { IncomingMessage } from "node:http";

import { Controller, Get, type INestApplication } from "@nestjs/common";
import { authUsersTable, type Db } from "@repo/db";
import { eq, like } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Caller,
  type CurrentUser,
  ForUser,
  People,
  TEST_CALLER_HEADER,
} from "#src/apps/user.guard";
import { DB } from "#src/database";
import { startApp } from "#src/testing";

/** Roles of the tests: those of the project are its own, and there may be none. */
const { MANAGER, SELLER } = vi.hoisted(() => ({
  MANAGER: "test-manager" as never,
  SELLER: "test-seller" as never,
}));
vi.mock("@repo/db", async (original) => ({ ...(await original()), ROLES: [MANAGER, SELLER] }));

/** The people of this file, apart from any other in the database of the tests. */
const id = (name: string) => `guard-${process.pid}-${name}`;

type Check = (signedIn: { user: { id: string }; extension: string }) => Promise<unknown>;
let check: Check | undefined;

/** What the runtime of the extensions gives, with a token that says all: `Bearer <module> <id> <name>`. */
const extensions = {
  signedInOf: async (incoming: IncomingMessage) => {
    const [scheme, extension, user, name] = (incoming.headers.authorization ?? "").split(" ");
    if (extension === "broken") throw new Error("The module of the sign-in is down");
    return scheme === "Bearer" && extension && user
      ? { extension, user: { id: user, ...(name && { name }) } }
      : null;
  },
  checkPeople: (given: Check) => {
    check = given;
  },
};

/** The core of the permissions, when a test installs it: what it says by person. */
const core = {
  roles: new Map<string, string | null>(),
  down: false,
  installed: false,
  clearing: "up" as "up" | "down",
  /** How long the core takes to clear, so that two calls at once overlap. */
  clearMs: 0,
};
Object.assign(extensions, {
  personCreated: async (person: { id: string }) => {
    if (core.clearMs > 0) await new Promise((resolve) => setTimeout(resolve, core.clearMs));
    if (core.clearing === "down") throw new Error("The core cannot clear");
    if (core.installed) core.roles.delete(person.id);
  },
  setRoleOf: async (userId: string, role: string | null) => {
    if (!core.installed) return false;
    if (role === null) core.roles.delete(userId);
    else core.roles.set(userId, role);
    return true;
  },
  roleOf: async (userId: string) => {
    if (!core.installed) return undefined;
    if (core.down) throw new Error("The core is down");
    return core.roles.get(userId) ?? null;
  },
});

@Controller("probe")
class ProbeController {
  @Get("anyone")
  @ForUser()
  anyone(@Caller() currentUser: CurrentUser) {
    return currentUser;
  }

  @Get("manager")
  @ForUser({ roles: [MANAGER] })
  manager(@Caller() currentUser: CurrentUser) {
    return currentUser;
  }

  @Get("either")
  @ForUser({ roles: [MANAGER, SELLER] })
  either() {
    return {};
  }

  @Get("unguarded")
  unguarded(@Caller() currentUser: CurrentUser) {
    return currentUser;
  }
}

@Controller("probe-managers")
@ForUser({ roles: [MANAGER] })
class ManagersController {
  @Get()
  all() {
    return {};
  }

  @Get("restated")
  @ForUser()
  restated() {
    return {};
  }
}

let app: INestApplication;
let db: Db;

beforeAll(async () => {
  app = await startApp({
    controllers: [ProbeController, ManagersController],
    // Not by the token of the runtime: a project with an extension has the real one there.
    override: (builder) =>
      builder
        .overrideProvider(People)
        .useFactory({ factory: (own: Db) => new People(own, extensions), inject: [DB] }),
  });
  db = app.get<Db>(DB);
});
beforeEach(() => db.delete(authUsersTable).where(like(authUsersTable.id, id("%"))));
afterAll(async () => {
  await db.delete(authUsersTable).where(like(authUsersTable.id, id("%")));
  await app.close();
});

const call = (path: string, bearer?: string, server = app) => {
  const sent = request(server.getHttpServer()).get(`/probe/${path}`);
  return bearer === undefined ? sent : sent.set("authorization", `Bearer ${bearer}`);
};
const personOf = async (name: string) =>
  (
    await db
      .select()
      .from(authUsersTable)
      .where(eq(authUsersTable.id, id(name)))
  )[0];
const set = (name: string, values: Partial<typeof authUsersTable.$inferInsert>) =>
  db
    .update(authUsersTable)
    .set(values)
    .where(eq(authUsersTable.id, id(name)));

describe("a route for a signed-in user", () => {
  it("gives the caller to the route, known at their first call and without a role", async () => {
    await call("anyone", `basic ${id("ada")} Ada`).expect(200, {
      id: id("ada"),
      name: "Ada",
      role: null,
    });
    expect(await personOf("ada")).toMatchObject({
      provider: "basic",
      name: "Ada",
      role: null,
      blocked: false,
    });
  });

  it("keeps the last name the module gave, and works with a module that gives none", async () => {
    await call("anyone", `basic ${id("ada")}`).expect(200, {
      id: id("ada"),
      name: null,
      role: null,
    });
    await call("anyone", `basic ${id("ada")} Ada`).expect(200);
    const { body } = await call("anyone", `basic ${id("ada")}`).expect(200);
    expect(body.name).toBe("Ada");
  });

  it("refuses a call no module recognises with a 401, and makes no one of it", async () => {
    await call("anyone").expect(401);
    await call("anyone", "").expect(401);
    await request(app.getHttpServer()).get("/probe/anyone").set("x-user-id", id("ada")).expect(401);
    expect(await personOf("ada")).toBeUndefined();
  });

  it("makes one person of two first calls at once", async () => {
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => call("anyone", `basic ${id("ada")} Ada`)),
    );
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
  });
});

describe("a route for some roles", () => {
  it("keeps the roles its controller names, though the route asks for a signed-in user alone", async () => {
    const get = (path: string) =>
      request(app.getHttpServer())
        .get(`/probe-managers${path}`)
        .set("authorization", `Bearer basic ${id("ada")}`);
    await get("").expect(403);
    await get("/restated").expect(403);
    await set("ada", { role: MANAGER });
    await get("").expect(200);
    await get("/restated").expect(200);
  });

  it("lets in any of the roles it names, and answers 403 to the others", async () => {
    const ada = `basic ${id("ada")}`;
    // D6: it says what to ask for, and of whom, to someone who has no role yet.
    const none = await call("manager", ada).expect(403);
    expect(none.body.message).toMatch(/no role yet.*needs the role .*ask an administrator/);
    await set("ada", { role: SELLER });
    const other = await call("manager", ada).expect(403);
    expect(other.body.message).toContain(`has the role ${String(SELLER)}`);
    await call("either", ada).expect(200);
    await set("ada", { role: MANAGER });
    const { body } = await call("manager", ada).expect(200);
    expect(body.role).toBe(MANAGER);
  });

  it("refuses from the next call on once the role is taken away, with the same token", async () => {
    const ada = `basic ${id("ada")}`;
    await call("anyone", ada);
    await set("ada", { role: MANAGER });
    await call("manager", ada).expect(200);
    await set("ada", { role: null });
    await call("manager", ada).expect(403);
  });

  it("takes a role the project no longer has as none", async () => {
    const ada = `basic ${id("ada")}`;
    await call("anyone", ada);
    await set("ada", { role: "gone" as never });
    await call("manager", ada).expect(403);
    const { body } = await call("anyone", ada).expect(200);
    expect(body.role).toBeNull();
  });
});

describe("what never lets a call through", () => {
  it("a blocked person, from the next call on, on every route", async () => {
    const ada = `basic ${id("ada")}`;
    await call("anyone", ada).expect(200);
    await set("ada", { role: MANAGER, blocked: true });
    await call("anyone", ada).expect(403);
    await call("manager", ada).expect(403);
    await set("ada", { blocked: false });
    await call("manager", ada).expect(200);
  });

  it("the same id from another module: it would take the role of the first person", async () => {
    await call("anyone", `basic ${id("ada")}`).expect(200);
    await set("ada", { role: MANAGER });
    await call("manager", `github ${id("ada")}`).expect(401);
    await call("anyone", `github ${id("ada")}`).expect(401);
  });

  it("a module that fails, or a project where none is installed", async () => {
    await call("anyone", `broken ${id("ada")}`).expect(500);
    const bare = await startApp({ controllers: [ProbeController] });
    await call("anyone", `basic ${id("ada")}`, bare).expect(401);
    await bare.close();
  });

  it("a table that cannot be read", async () => {
    const select = vi.spyOn(db, "select").mockImplementation(() => {
      throw new Error("Postgres is down");
    });
    const { status } = await call("anyone", `basic ${id("ada")}`);
    select.mockRestore();
    expect(status).toBeGreaterThanOrEqual(500);
  });

  it("a route that reads its caller without asking for one", async () => {
    await call("unguarded", `basic ${id("ada")}`).expect(500);
  });
});

describe("the routes of the extensions", () => {
  it("are given the same check: the role of the table, and the refusal of a blocked person", async () => {
    const ada = { user: { id: id("ada"), roles: [MANAGER] }, extension: "basic" };
    expect(await check?.(ada)).toMatchObject({ role: null });
    await set("ada", { role: SELLER });
    expect(await check?.(ada)).toMatchObject({ role: SELLER });
    await set("ada", { blocked: true });
    expect(await check?.(ada)).toMatchObject({ refused: { status: 403 } });
  });
});

describe("a person lent to a request of the test mode", () => {
  const send = (path: string, headers: Record<string, string>) =>
    request(app.getHttpServer()).get(path).set(headers);
  const lend = async (name: string) => {
    const lent = await app.get(People).lend(id(name));
    if (!lent) throw new Error(`${name} never signed in`);
    return lent;
  };

  beforeEach(() =>
    db.insert(authUsersTable).values([
      { id: id("lea"), provider: "probe", name: "Lea", role: MANAGER },
      { id: id("marc"), provider: "probe", name: "Marc", blocked: true },
    ]),
  );

  it("is the caller of the route, without their token, and refused as anyone is", async () => {
    await send("/probe/anyone", (await lend("lea")).headers).expect(200, {
      id: id("lea"),
      name: "Lea",
      role: MANAGER,
    });
    await send("/probe/anyone", (await lend("marc")).headers).expect(403);
    expect(await app.get(People).lend(id("nobody"))).toBeNull();
  });

  it("passes a controller and a route that both ask for a signed-in user", async () => {
    await send("/probe-managers/restated", (await lend("lea")).headers).expect(200);
    await set("lea", { role: SELLER });
    await send("/probe-managers/restated", (await lend("lea")).headers).expect(403);
  });

  it("lets no one in by the header alone: an id, or a word that served or was ended", async () => {
    const served = await lend("lea");
    await send("/probe/anyone", served.headers).expect(200);
    const ended = await lend("lea");
    ended.end();

    for (const headers of [
      served.headers,
      ended.headers,
      { [TEST_CALLER_HEADER]: id("lea") },
      { [TEST_CALLER_HEADER]: "undefined" },
    ]) {
      await send("/probe/anyone", headers).expect(401);
    }
  });
});

describe("with the Permissions core: the role comes from its provider (ADR 0092)", () => {
  const ada = () => `basic ${id("ada")}`;
  beforeEach(() => {
    core.roles.clear();
    core.down = false;
    core.clearing = "up";
    core.clearMs = 0;
    core.installed = true;
  });
  afterAll(() => {
    core.installed = false;
  });

  it("does not give a person made again the role the core kept under their id", async () => {
    await call("anyone", ada()).expect(200);
    core.roles.set(id("ada"), SELLER as string);
    await call("anyone", ada()).expect(200, { id: id("ada"), name: null, role: SELLER });
    // Their row is deleted by hand, and the sign-in gives the same id at the next call.
    await db.delete(authUsersTable).where(eq(authUsersTable.id, id("ada")));
    const { body } = await call("anyone", ada()).expect(200);
    expect(body.role).toBeNull();
    expect(core.roles.has(id("ada"))).toBe(false);
  });

  it("does not make a person whose old role could not be cleared, and tries again at the next call", async () => {
    await call("anyone", ada()).expect(200);
    core.roles.set(id("ada"), SELLER as string);
    await db.delete(authUsersTable).where(eq(authUsersTable.id, id("ada")));
    core.clearing = "down";
    await call("anyone", ada()).expect(500);
    // Not made: no row to let the old role back in, and the role is still there to clear.
    expect(await personOf("ada")).toBeUndefined();
    core.clearing = "up";
    const { body } = await call("anyone", ada()).expect(200);
    expect(body.role).toBeNull();
    expect(core.roles.has(id("ada"))).toBe(false);
  });

  it("lets no call of a person made again see the old role while it is cleared", async () => {
    await call("anyone", ada()).expect(200);
    core.roles.set(id("ada"), SELLER as string);
    await db.delete(authUsersTable).where(eq(authUsersTable.id, id("ada")));
    core.clearMs = 40;
    const answers = await Promise.all([call("anyone", ada()), call("anyone", ada())]);
    for (const answer of answers) expect(answer.body.role).toBeNull();
    expect(core.roles.has(id("ada"))).toBe(false);
  });

  it("takes the role of the core, and not the one left in auth_users.role", async () => {
    await call("anyone", ada()).expect(200);
    await set("ada", { role: MANAGER });
    // The old column says Manager; the core says nothing: no role, nothing opens.
    await call("manager", ada()).expect(403);
    core.roles.set(id("ada"), SELLER as string);
    const { body } = await call("anyone", ada()).expect(200);
    expect(body.role).toBe(SELLER);
    await call("manager", ada()).expect(403);
    await call("either", ada()).expect(200);
  });

  it("reads it at each call: a role taken away counts at once", async () => {
    // The person exists first: one made by the call would have the role kept under their id cleared.
    await call("anyone", ada()).expect(200);
    core.roles.set(id("ada"), MANAGER as string);
    await call("manager", ada()).expect(200);
    core.roles.delete(id("ada"));
    await call("manager", ada()).expect(403);
  });

  it("gives no role when the core cannot answer: it closes, it never opens", async () => {
    await call("anyone", ada()).expect(200);
    await set("ada", { role: MANAGER });
    core.roles.set(id("ada"), MANAGER as string);
    core.down = true;
    await call("manager", ada()).expect(403);
    const { body } = await call("anyone", ada()).expect(200);
    expect(body.role).toBeNull();
  });

  it("still refuses a blocked person, whatever the core says", async () => {
    await call("anyone", ada()).expect(200);
    core.roles.set(id("ada"), MANAGER as string);
    await call("anyone", ada()).expect(200);
    await set("ada", { blocked: true });
    await call("manager", ada()).expect(403);
  });

  it("keeps the role of auth_users.role while no core is installed", async () => {
    core.installed = false;
    await call("anyone", ada()).expect(200);
    await set("ada", { role: MANAGER });
    await call("manager", ada()).expect(200);
  });
});
