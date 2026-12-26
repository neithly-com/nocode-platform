import type { INestApplication } from "@nestjs/common";
import { authUsersTable, type Db } from "@repo/db";
import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { People } from "#src/apps/user.guard";
import { DB } from "#src/database";
import { ADMIN_TEST_KEY, asAdmin, startApp } from "#src/testing";

/** A role of the tests: those of the project are its own, and there may be none. */
const { MANAGER } = vi.hoisted(() => ({ MANAGER: "test-manager" as never }));
vi.mock("@repo/db", async (original) => ({ ...(await original()), ROLES: [MANAGER] }));

const PATH = "/admin/v1/people";
const id = (name: string) => `people-${process.pid}-${name}`;

let app: INestApplication;
let db: Db;

beforeAll(async () => {
  // Closed for the rows of the tables, as in production.
  app = await startApp({ env: { ADMIN_API_KEY: ADMIN_TEST_KEY, ADMIN_DATA_WRITES: "off" } });
  db = app.get<Db>(DB);
});
beforeEach(async () => {
  await db.delete(authUsersTable).where(like(authUsersTable.id, id("%")));
  await db.insert(authUsersTable).values([
    { id: id("lea"), provider: "probe", name: "Lea" },
    { id: id("marc"), provider: "probe", name: "Marc" },
  ]);
});
afterAll(async () => {
  await db.delete(authUsersTable).where(like(authUsersTable.id, id("%")));
  await app.close();
});

const personOf = async (name: string) =>
  (
    await db
      .select()
      .from(authUsersTable)
      .where(eq(authUsersTable.id, id(name)))
  )[0];

describe("the access of a person through the admin API (revision 26)", () => {
  it("gives a role to that person alone, where the rows of the tables are read only", async () => {
    const { body } = await asAdmin(app, "patch", PATH)
      .send({ id: id("lea"), role: MANAGER })
      .expect(200);

    expect(body).toEqual({ id: id("lea"), role: MANAGER, blocked: false });
    expect(await personOf("lea")).toMatchObject({ role: MANAGER, blocked: false, name: "Lea" });
    expect(await personOf("marc")).toMatchObject({ role: null, blocked: false });
    await asAdmin(app, "patch", "/admin/v1/tables/auth_users/rows")
      .send({ key: { id: id("lea") }, values: { role: null } })
      .expect(403);
  });

  it("blocks without touching the role, then takes the role away without unblocking", async () => {
    await asAdmin(app, "patch", PATH)
      .send({ id: id("lea"), role: MANAGER })
      .expect(200);

    const blocked = await asAdmin(app, "patch", PATH).send({ id: id("lea"), blocked: true });
    const without = await asAdmin(app, "patch", PATH).send({ id: id("lea"), role: null });

    expect(blocked.body).toEqual({ id: id("lea"), role: MANAGER, blocked: true });
    expect(without.body).toEqual({ id: id("lea"), role: null, blocked: true });
  });

  it.each([
    ["a role the code does not list", { role: "test-unknown" }],
    ["nothing to change", {}],
    ["another column", { role: MANAGER, name: "Mallory" }],
    ["blocked as a text", { blocked: "true" }],
  ])("refuses %s, and writes nothing", async (_, change) => {
    await asAdmin(app, "patch", PATH)
      .send({ id: id("lea"), ...change })
      .expect(400);

    expect(await personOf("lea")).toMatchObject({ role: null, blocked: false, name: "Lea" });
  });

  it("answers 404 for someone who never signed in, and makes no row", async () => {
    await asAdmin(app, "patch", PATH)
      .send({ id: id("nobody"), role: MANAGER })
      .expect(404);

    expect(await personOf("nobody")).toBeUndefined();
  });

  it("asks the admin key", async () => {
    await asAdmin(app, "patch", PATH, "another-key")
      .send({ id: id("lea"), role: MANAGER })
      .expect(401);

    expect(await personOf("lea")).toMatchObject({ role: null });
  });
});

describe("with the Permissions core, the roles are its own (ADR 0092)", () => {
  /** What the core holds: a role by person, and the roles that exist. */
  const held = new Map<string, string>();
  const exist = ["Manager", "User"];
  const core = {
    signedInOf: async () => null,
    checkPeople: () => {},
    roleOf: async (userId: string) => held.get(userId) ?? "User",
    setRoleOf: async (userId: string, role: string | null) => {
      if (role !== null && !exist.includes(role)) throw new Error(`No role ${role}`);
      if (role === null) held.delete(userId);
      else held.set(userId, role);
      return true;
    },
  };

  let withCore: INestApplication;
  beforeAll(async () => {
    withCore = await startApp({
      env: { ADMIN_API_KEY: ADMIN_TEST_KEY, ADMIN_DATA_WRITES: "off" },
      // Not by the token of the runtime: a project with an extension has the real one there.
      override: (builder) =>
        builder
          .overrideProvider(People)
          .useFactory({ factory: (own: Db) => new People(own, core), inject: [DB] }),
    });
  });
  beforeEach(() => held.clear());
  afterAll(() => withCore.close());

  it("gives the role to the core and leaves the column alone", async () => {
    const { body } = await asAdmin(withCore, "patch", PATH)
      .send({ id: id("lea"), role: "Manager" })
      .expect(200);
    expect(body).toEqual({ id: id("lea"), role: "Manager", blocked: false });
    expect(held.get(id("lea"))).toBe("Manager");
    expect(await personOf("lea")).toMatchObject({ role: null });
  });

  it("answers the role of the core when only blocked changes", async () => {
    held.set(id("lea"), "Manager");
    const { body } = await asAdmin(withCore, "patch", PATH)
      .send({ id: id("lea"), blocked: true })
      .expect(200);
    expect(body).toEqual({ id: id("lea"), role: "Manager", blocked: true });
  });

  it("refuses a role the core does not have, with its sentence, and 404 for no one", async () => {
    const refused = await asAdmin(withCore, "patch", PATH)
      .send({ id: id("lea"), role: "Nope" })
      .expect(400);
    expect(refused.body.message).toBe("No role Nope");
    await asAdmin(withCore, "patch", PATH)
      .send({ id: id("nobody"), role: "Manager" })
      .expect(404);
    expect(held.size).toBe(0);
  });

  it("takes the role away with null: the person has the default role again", async () => {
    held.set(id("lea"), "Manager");
    const { body } = await asAdmin(withCore, "patch", PATH)
      .send({ id: id("lea"), role: null })
      .expect(200);
    expect(body.role).toBe("User");
  });
});
