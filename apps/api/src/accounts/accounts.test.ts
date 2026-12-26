import { createHash } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import {
  accountsTable,
  apiKeysTable,
  type Db,
  githubIdentitiesTable,
  invitationsTable,
  passkeysTable,
  passwordResetsTable,
  securityEventsTable,
  sessionsTable,
} from "@repo/db";
import { eq, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountsService } from "#src/accounts/accounts.service";
import { GithubClient, GithubFailed, type GithubIdentity } from "#src/accounts/github-client";
import { PasskeyDevice } from "#src/accounts/passkey-device";
import { hashPassword, NO_PASSWORD, noAccountHashOf } from "#src/accounts/passwords";
import { resetLinkOf } from "#src/accounts/reset-link-of";
import { SecurityLog } from "#src/accounts/security-log";
import { SESSION_COOKIE } from "#src/accounts/session-cookie";
import { MAX_FAILURES, MAX_FAILURES_OF_ALL } from "#src/accounts/sign-in-limit";
import { DB } from "#src/database";
import { apiClient, startApp } from "#src/testing";

// The only tests with the real sessions: the others are signed in by `startApp`, so that the
// accounts made here do not close their routes.
let app: INestApplication;
let db: Db;

const FIRST = { email: "Ada@Example.com", name: "Ada", password: "correct horse" };

/** GitHub, as the tests of the sign-in with it have it: who the next code is worth. */
const github = {
  on: true,
  codes: new Map<string, GithubIdentity | "fails">(),
  enabled: () => github.on,
  authorizeUrl: (redirectUri: string, state: string) =>
    `https://github.com/login/oauth/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
  async identityOf(code: string) {
    const who = github.codes.get(code);
    if (!who || who === "fails") throw new GithubFailed("GitHub did not answer");
    return who;
  },
};

// Every sign-in, wrong password or unknown address included, is one scrypt of 128 MB by design
// (`passwords.ts`): about half a second here, several seconds on a loaded runner, and a test that
// signs in six times takes six of them. The default 5 s is a guess about the machine, not about
// what these tests check, so the budget follows the number of hashes instead.
vi.setConfig({ testTimeout: 30_000 });

beforeAll(async () => {
  // The hash an unknown address is compared with is made at the first such sign-in: made here, it
  // is not counted in the time of the test that happens to come first.
  await noAccountHashOf();
  app = await startApp({
    sessions: "real",
    override: (builder) => builder.overrideProvider(GithubClient).useValue(github),
  });
  db = app.get<Db>(DB);
});

beforeEach(async () => {
  await db.delete(accountsTable);
});

afterAll(async () => {
  await db?.delete(accountsTable);
  await app?.close();
});

const api = () => request(app.getHttpServer());

function cookieOf(response: request.Response) {
  const header = [response.headers["set-cookie"] ?? []].flat()[0] ?? "";
  return header.split(";")[0]!;
}

describe("before the first account", () => {
  it("says the tool has no account, and answers nothing else (ADR 0088)", async () => {
    await api().get("/session").expect(200, { accounts: false, account: null });
    const refused = await api().get("/projects").expect(401);
    expect(refused.body.problem).toBe("sign_in_first");
  });

  it("makes the first account an admin, signed in at once", async () => {
    const client = await apiClient(app);
    const { body, headers } = await client.post("/session/first-account").send(FIRST).expect(201);
    expect(body).toMatchObject({ email: "ada@example.com", name: "Ada", role: "admin" });
    expect(headers["set-cookie"]![0]).toMatch(/HttpOnly/);
    expect(headers["set-cookie"]![0]).toMatch(/SameSite=Lax/);
    await client.get("/session").expect(200, { accounts: true, account: body });
    await client.get("/projects").expect(200);
  });

  it("refuses a password shorter than 8 characters, and makes no account", async () => {
    await api()
      .post("/session/first-account")
      .send({ ...FIRST, password: "1234567" })
      .expect(400);
    await api().get("/session").expect(200, { accounts: false, account: null });
  });

  it("makes one first account of two asked at once", async () => {
    const answers = await Promise.all([
      api().post("/session/first-account").send(FIRST),
      api()
        .post("/session/first-account")
        .send({ ...FIRST, email: "grace@example.com" }),
    ]);
    expect(answers.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([201, 409]);
    expect(await db.select().from(accountsTable)).toHaveLength(1);
  });
});

describe("once there is an account", () => {
  beforeEach(async () => {
    await api().post("/session/first-account").send(FIRST).expect(201);
  });

  it("refuses the routes without a session, but the health and the session", async () => {
    await api().get("/projects").expect(401);
    await api().post("/projects").send({}).expect(401);
    await api().get("/session").expect(200, { accounts: true, account: null });
    await api()
      .get("/health")
      .expect((response) => expect(response.status).not.toBe(401));
  });

  it("refuses a second first account", async () => {
    await api()
      .post("/session/first-account")
      .send({ ...FIRST, email: "mallory@example.com" })
      .expect(409);
  });

  it("signs in whatever the case of the address, and opens the routes", async () => {
    const client = await apiClient(app);
    await client
      .post("/session")
      .send({ email: "ADA@example.COM", password: FIRST.password })
      .expect(201);
    await client.get("/projects").expect(200);
  });

  it("gives one answer to a wrong password and to an unknown address", async () => {
    const wrong = await api()
      .post("/session")
      .send({ email: FIRST.email, password: "wrong password" })
      .expect(401);
    const unknown = await api()
      .post("/session")
      .send({ email: "nobody@example.com", password: FIRST.password })
      .expect(401);
    expect(wrong.body.message).toBe(unknown.body.message);
    expect(wrong.headers["set-cookie"]).toBeUndefined();
  });

  it(`makes every client wait after ${MAX_FAILURES_OF_ALL} failed sign-ins of an address`, async () => {
    const email = "carol@example.com";
    await db
      .insert(accountsTable)
      .values({ email, name: "Carol", passwordHash: await hashPassword("carol's password") });
    const signIn = (client: number, password: string) =>
      api().post("/session").set("X-Forwarded-For", `192.0.2.${client}`).send({ email, password });
    // The failures of other clients, counted as theirs were: a check of a password each would
    // take longer than a loaded runner allows.
    const limit = app.get(AccountsService)["limit"];
    for (let i = 0; i < MAX_FAILURES_OF_ALL - 1; i++) limit.failed(email);
    await signIn(1, "wrong password").expect(401);

    await signIn(2, "carol's password").expect(429);
  });

  it(`makes an address wait after ${MAX_FAILURES} failed sign-ins, even with the right password`, async () => {
    // An account of its own: the failures stay counted for the other tests of this app.
    const email = "bob@example.com";
    await db
      .insert(accountsTable)
      .values({ email, name: "Bob", passwordHash: await hashPassword("bob's password") });
    for (let i = 0; i < MAX_FAILURES; i++) {
      await api()
        .post("/session")
        .send({ email, password: `wrong ${i}` })
        .expect(401);
    }
    await api().post("/session").send({ email, password: "bob's password" }).expect(429);
    // Its owner, from elsewhere, is not kept out by the failures of another.
    await api()
      .post("/session")
      .set("X-Forwarded-For", "192.0.2.7")
      .send({ email, password: "bob's password" })
      .expect(201);
    // Six scrypt hashes (2^17, 8, 1 each): more than the 5 s of a test on a loaded runner.
  }, 30_000);

  it("never keeps a browser that signed in before waiting for the failures of others", async () => {
    const email = "dave@example.com";
    await db
      .insert(accountsTable)
      .values({ email, name: "Dave", passwordHash: await hashPassword("dave's password") });
    const first = await api()
      .post("/session")
      .send({ email, password: "dave's password" })
      .expect(201);
    const device = (first.headers["set-cookie"] as unknown as string[]).find((c: string) =>
      c.startsWith("neithly_studio_device_"),
    )!;
    expect(device).toMatch(/HttpOnly/);
    const deviceCookie = device.split(";")[0]!;
    // A stranger on the same client (a tunnel, an office) and from many others fills both counts
    // without a cookie.
    const limit = app.get(AccountsService)["limit"];
    for (let i = 0; i < MAX_FAILURES_OF_ALL; i++) limit.failed(email);
    for (let i = 0; i < MAX_FAILURES; i++) limit.failed(`::ffff:127.0.0.1 ${email}`);
    await api().post("/session").send({ email, password: "dave's password" }).expect(429);
    // Its owner's browser still gets in.
    await api()
      .post("/session")
      .set("Cookie", deviceCookie)
      .send({ email, password: "dave's password" })
      .expect(201);
    // A cookie of another account, or made up, is no cookie.
    await api()
      .post("/session")
      .set("Cookie", deviceCookie.replace(/=.*/, "=forged"))
      .send({ email, password: "dave's password" })
      .expect(429);
    // Failures with the cookie are counted apart, and wait too: guessing stays slow.
    for (let i = 0; i < MAX_FAILURES; i++) {
      await api()
        .post("/session")
        .set("Cookie", deviceCookie)
        .send({ email, password: `wrong ${i}` })
        .expect(401);
    }
    await api()
      .post("/session")
      .set("Cookie", deviceCookie)
      .send({ email, password: "dave's password" })
      .expect(429);
  }, 60_000);

  it("closes the session on sign-out, and on the server too", async () => {
    const response = await api()
      .post("/session")
      .send({ email: FIRST.email, password: FIRST.password })
      .expect(201);
    const cookie = cookieOf(response);
    await api().get("/projects").set("Cookie", cookie).expect(200);
    const out = await api().delete("/session").set("Cookie", cookie).expect(204);
    expect(out.headers["set-cookie"]![0]).toMatch(/Max-Age=0/);
    // A copy of the cookie kept before the sign-out opens nothing any more.
    await api().get("/projects").set("Cookie", cookie).expect(401);
  });

  it("keeps only a hash of the token, which opens no session", async () => {
    const response = await api()
      .post("/session")
      .send({ email: FIRST.email, password: FIRST.password })
      .expect(201);
    const token = cookieOf(response).slice(SESSION_COOKIE.length + 1);
    const ids = (await db.select({ id: sessionsTable.id }).from(sessionsTable)).map(({ id }) => id);
    expect(ids).not.toContain(token);
    await api().get("/projects").set("Cookie", `${SESSION_COOKIE}=${ids[0]}`).expect(401);
  });

  it("refuses a session that has ended", async () => {
    const response = await api()
      .post("/session")
      .send({ email: FIRST.email, password: FIRST.password })
      .expect(201);
    await db.update(sessionsTable).set({ expiresAt: sql`now() - interval '1 second'` });
    await api().get("/projects").set("Cookie", cookieOf(response)).expect(401);
  });

  it("sets the cookie Secure behind HTTPS", async () => {
    const { headers } = await api()
      .post("/session")
      .set("X-Forwarded-Proto", "https")
      .send({ email: FIRST.email, password: FIRST.password })
      .expect(201);
    expect(headers["set-cookie"]![0]).toMatch(/; Secure/);
  });
});

// In this file, not another: the accounts are one table of one database, which two files running
// together would empty under each other.
describe("the people and their roles", () => {
  const PASSWORD = "correct horse";

  /** An account of a role, signed in: its cookie. */
  async function signedIn(role: string, email = `${role}@example.com`) {
    await db
      .insert(accountsTable)
      .values({ email, name: role, passwordHash: await hashPassword(PASSWORD), role })
      .onConflictDoNothing();
    const response = await api().post("/session").send({ email, password: PASSWORD }).expect(201);
    return String(response.headers["set-cookie"]![0]).split(";")[0]!;
  }

  let admin: string;
  let developer: string;
  let reader: string;

  beforeEach(async () => {
    await db.delete(accountsTable);
    admin = await signedIn("admin");
    developer = await signedIn("developer");
    reader = await signedIn("reader");
  });

  describe("the roles", () => {
    it("lets a reader read, and refuses it every write", async () => {
      await api().get("/projects").set("Cookie", reader).expect(200);
      await api().post("/projects").set("Cookie", reader).send({}).expect(403);
      await api()
        .delete("/projects/00000000-0000-7000-8000-000000000000")
        .set("Cookie", reader)
        .expect(403);
    });

    it("lets a reader use the routes that only read, though they are POSTs", async () => {
      // Past the guard: the project does not exist, which is its own answer.
      const answer = await api()
        .post("/projects/00000000-0000-7000-8000-000000000000/repository/search")
        .set("Cookie", reader)
        .send({});
      expect(answer.status).not.toBe(403);
    });

    it("lets a developer write, but not manage the people nor make a project", async () => {
      // Past the guard: the body is refused, which is the answer of the route.
      await api().post("/connection-tests").set("Cookie", developer).send({}).expect(400);
      await api().post("/projects").set("Cookie", developer).send({}).expect(403);
      await api().get("/people").set("Cookie", developer).expect(403);
      await api()
        .post("/invitations")
        .set("Cookie", developer)
        .send({ role: "reader" })
        .expect(403);
    });

    it("lets an admin do all of it", async () => {
      const { body } = await api().get("/people").set("Cookie", admin).expect(200);
      expect(body.people.map(({ role }: { role: string }) => role).toSorted()).toEqual([
        "admin",
        "developer",
        "reader",
      ]);
      expect(JSON.stringify(body)).not.toMatch(/password|hash/i);
    });

    it("reads the role again at each request: a change applies at once", async () => {
      const { body } = await api().get("/people").set("Cookie", admin).expect(200);
      const { id } = body.people.find(({ role }: { role: string }) => role === "developer");
      await api().patch(`/people/${id}`).set("Cookie", admin).send({ role: "reader" }).expect(200);
      await api().post("/projects").set("Cookie", developer).send({}).expect(403);
    });
  });

  describe("changing the people", () => {
    async function idOf(role: string) {
      const { body } = await api().get("/people").set("Cookie", admin).expect(200);
      return body.people.find((person: { role: string }) => person.role === role).id as string;
    }

    it("keeps one admin at least, however it is asked", async () => {
      const only = await idOf("admin");
      await api()
        .patch(`/people/${only}`)
        .set("Cookie", admin)
        .send({ role: "reader" })
        .expect(409);
      await api().delete(`/people/${only}`).set("Cookie", admin).expect(409);
    });

    it("lets an admin go once another is there", async () => {
      const other = await signedIn("admin", "second@example.com");
      const first = await idOf("admin");
      await api().delete(`/people/${first}`).set("Cookie", other).expect(204);
      await api().get("/projects").set("Cookie", admin).expect(401);
    });

    it("signs a person out everywhere when it removes them", async () => {
      await api()
        .delete(`/people/${await idOf("reader")}`)
        .set("Cookie", admin)
        .expect(204);
      await api().get("/projects").set("Cookie", reader).expect(401);
    });

    it("answers 404 for a person that is not there, and 400 for a bad role", async () => {
      const missing = "00000000-0000-7000-8000-000000000000";
      await api()
        .patch(`/people/${missing}`)
        .set("Cookie", admin)
        .send({ role: "reader" })
        .expect(404);
      await api()
        .patch(`/people/${await idOf("reader")}`)
        .set("Cookie", admin)
        .send({ role: "owner" })
        .expect(400);
    });
  });

  describe("the invitations", () => {
    async function invite(role = "developer") {
      const { body } = await api()
        .post("/invitations")
        .set("Cookie", admin)
        .send({ role })
        .expect(201);
      return body as { id: string; token: string; role: string };
    }
    const NEW = { name: "Grace", email: "Grace@Example.com", password: "a new password" };

    it("brings a new account of its role, signed in, and is used up", async () => {
      const { token } = await invite("reader");
      await api()
        .get(`/session/invitations/${token}`)
        .expect(200, { role: "reader", invitedBy: "admin", projectCount: 0, projectNames: [] });
      const joined = await api()
        .post("/session/invitations")
        .send({ token, ...NEW })
        .expect(201);
      expect(joined.body).toMatchObject({ email: "grace@example.com", role: "reader" });
      const cookie = String(joined.headers["set-cookie"]![0]).split(";")[0]!;
      await api().get("/projects").set("Cookie", cookie).expect(200);
      await api().post("/projects").set("Cookie", cookie).send({}).expect(403);
      // A second use of the same link: nothing.
      await api().get(`/session/invitations/${token}`).expect(404);
      await api()
        .post("/session/invitations")
        .send({ token, ...NEW, email: "other@example.com" })
        .expect(404);
    });

    it("never keeps the token in clear, and lists the pending ones", async () => {
      const { token, id } = await invite();
      const rows = await db.select().from(invitationsTable);
      expect(JSON.stringify(rows)).not.toContain(token);
      const { body } = await api().get("/invitations").set("Cookie", admin).expect(200);
      expect(body.invitations.map((row: { id: string }) => row.id)).toContain(id);
    });

    it("refuses an invitation that was revoked or has ended", async () => {
      const revoked = await invite();
      await api().delete(`/invitations/${revoked.id}`).set("Cookie", admin).expect(204);
      await api().get(`/session/invitations/${revoked.token}`).expect(404);
      await api().delete(`/invitations/${revoked.id}`).set("Cookie", admin).expect(404);

      const ended = await invite();
      await db.update(invitationsTable).set({ expiresAt: sql`now() - interval '1 second'` });
      await api().get(`/session/invitations/${ended.token}`).expect(404);
      await api()
        .post("/session/invitations")
        .send({ token: ended.token, ...NEW })
        .expect(404);
    });

    it("keeps the invitation when the address is taken", async () => {
      const { token } = await invite();
      await api()
        .post("/session/invitations")
        .send({ token, ...NEW, email: "reader@example.com" })
        .expect(409);
      await api()
        .post("/session/invitations")
        .send({ token, ...NEW })
        .expect(201);
    });

    it("makes one account of a link opened twice at once", async () => {
      const { token } = await invite();
      const answers = await Promise.all([
        api()
          .post("/session/invitations")
          .send({ token, ...NEW }),
        api()
          .post("/session/invitations")
          .send({ token, ...NEW, email: "other@example.com" }),
      ]);
      expect(answers.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([201, 404]);
    });

    it("refuses a short password and a token that cannot be one", async () => {
      const { token } = await invite();
      await api()
        .post("/session/invitations")
        .send({ token, ...NEW, password: "short" })
        .expect(400);
      await api().get("/session/invitations/abc").expect(400);
    });
  });
});

describe("the passkeys", () => {
  const PASSWORD = "correct horse";
  const HOST = "localhost";
  const ORIGIN = `http://${HOST}`;

  /** A request as the browser at the address of the tool sends it. */
  const asBrowser = (test: request.Test, cookie?: string) => {
    test.set("Host", HOST).set("Origin", ORIGIN);
    return cookie ? test.set("Cookie", cookie) : test;
  };

  async function signedIn(role: string) {
    await db
      .insert(accountsTable)
      .values({
        email: `${role}@example.com`,
        name: role,
        passwordHash: await hashPassword(PASSWORD),
        role,
      })
      .onConflictDoNothing();
    const response = await api()
      .post("/session")
      .send({ email: `${role}@example.com`, password: PASSWORD })
      .expect(201);
    return String(response.headers["set-cookie"]![0]).split(";")[0]!;
  }

  /** A passkey made by a device, for the account of `cookie`. */
  async function makePasskey(cookie: string, device = new PasskeyDevice(), name = "My phone") {
    const { body } = await asBrowser(api().post("/account/passkeys/options"), cookie).expect(200);
    const { body: made } = await asBrowser(api().post("/account/passkeys"), cookie)
      .send({ challengeId: body.challengeId, name, response: device.create(body.options, ORIGIN) })
      .expect(201);
    return { device, passkey: made as { id: string; name: string } };
  }

  /** The answer of a device to a request to sign in. */
  async function signInWith(status: number, device: PasskeyDevice, counter?: number) {
    const { body } = await asBrowser(api().post("/session/passkeys/options")).expect(200);
    return asBrowser(api().post("/session/passkeys"))
      .send({ challengeId: body.challengeId, response: device.get(body.options, ORIGIN, counter) })
      .expect(status);
  }

  let admin: string;

  beforeEach(async () => {
    await db.delete(accountsTable);
    admin = await signedIn("admin");
  });

  it("makes a passkey, lists it without its key, and signs in with it", async () => {
    const { device, passkey } = await makePasskey(admin);
    expect(passkey).toMatchObject({ name: "My phone" });

    const { body } = await asBrowser(api().get("/account/passkeys"), admin).expect(200);
    expect(body).toEqual({
      passkeys: [
        { id: passkey.id, name: "My phone", createdAt: expect.any(String), lastUsedAt: null },
      ],
    });

    const answer = await signInWith(201, device);
    expect(answer.body).toMatchObject({ email: "admin@example.com", role: "admin" });
    const cookie = cookieOf(answer);
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    await api()
      .get("/session")
      .set("Cookie", cookie)
      .expect(200)
      .expect(({ body: state }) => {
        expect(state.account).toMatchObject({ email: "admin@example.com" });
      });
    const [row] = await db.select().from(passkeysTable);
    expect(row).toMatchObject({ counter: 1 });
    expect(row?.lastUsedAt).not.toBeNull();
  });

  it("keeps no private key and no raw key in what it says", async () => {
    await makePasskey(admin);
    const { text } = await asBrowser(api().get("/account/passkeys"), admin).expect(200);
    expect(text).not.toMatch(/publicKey|credentialId|counter/);
  });

  it("lets a reader make and remove their own", async () => {
    const reader = await signedIn("reader");
    const { passkey } = await makePasskey(reader);
    await asBrowser(api().delete(`/account/passkeys/${passkey.id}`), reader).expect(204);
  });

  it("serves a challenge once: a recorded answer replays nothing", async () => {
    const device = new PasskeyDevice();
    const { body } = await asBrowser(api().post("/account/passkeys/options"), admin).expect(200);
    const sent = {
      challengeId: body.challengeId,
      name: "Phone",
      response: device.create(body.options, ORIGIN),
    };
    await asBrowser(api().post("/account/passkeys"), admin).send(sent).expect(201);
    await asBrowser(api().post("/account/passkeys"), admin).send(sent).expect(400);

    const options = await asBrowser(api().post("/session/passkeys/options")).expect(200);
    const answer = {
      challengeId: options.body.challengeId,
      response: device.get(options.body.options, ORIGIN),
    };
    await asBrowser(api().post("/session/passkeys")).send(answer).expect(201);
    await asBrowser(api().post("/session/passkeys")).send(answer).expect(401);
  });

  it("refuses a challenge made for another account", async () => {
    const developer = await signedIn("developer");
    const device = new PasskeyDevice();
    const { body } = await asBrowser(api().post("/account/passkeys/options"), admin).expect(200);
    await asBrowser(api().post("/account/passkeys"), developer)
      .send({
        challengeId: body.challengeId,
        name: "Phone",
        response: device.create(body.options, ORIGIN),
      })
      .expect(400);
  });

  it("refuses a request from a page that is not the tool's", async () => {
    await api()
      .post("/session/passkeys/options")
      .set("Host", HOST)
      .set("Origin", "http://look-alike.example")
      .expect(403); // Nest's CSRF protection answers first
    await api()
      .post("/account/passkeys/options")
      .set("Host", HOST)
      .set("Cookie", admin)
      .expect(400);
  });

  it("makes a passkey for a page over https that the proxy hands over as http", async () => {
    // A tunnel or a load balancer ends TLS: Caddy sees http, the browser's origin is https (R6).
    const HTTPS = `https://${HOST}`;
    const device = new PasskeyDevice();
    const { body } = await api()
      .post("/account/passkeys/options")
      .set("Host", HOST)
      .set("Origin", HTTPS)
      .set("Cookie", admin)
      .expect(200);
    await api()
      .post("/account/passkeys")
      .set("Host", HOST)
      .set("Origin", HTTPS)
      .set("Cookie", admin)
      .send({
        challengeId: body.challengeId,
        name: "Phone",
        response: device.create(body.options, HTTPS),
      })
      .expect(201);
  });

  it("says why it refuses a page that is not the tool's, with a code the console translates", async () => {
    const refused = await api()
      .post("/account/passkeys/options")
      .set("Host", HOST)
      .set("Cookie", admin)
      .expect(400);
    expect(refused.body).toMatchObject({ problem: "origin_mismatch", statusCode: 400 });
  });

  it("refuses a passkey made for another address", async () => {
    const device = new PasskeyDevice();
    const { body } = await asBrowser(api().post("/account/passkeys/options"), admin).expect(200);
    await asBrowser(api().post("/account/passkeys"), admin)
      .send({
        challengeId: body.challengeId,
        name: "Phone",
        response: device.create(body.options, "http://look-alike.example"),
      })
      .expect(400);
    expect(await db.select().from(passkeysTable)).toEqual([]);
  });

  it("refuses an answer whose counter goes back, as a copied key", async () => {
    const { device } = await makePasskey(admin);
    await signInWith(201, device, 5);
    const refused = await signInWith(401, device, 3);
    expect(refused.headers["set-cookie"]).toBeUndefined();
  });

  it("says a passkey it does not know as it says a wrong password", async () => {
    const stranger = new PasskeyDevice();
    const answer = await signInWith(401, stranger);
    expect(answer.body).toMatchObject({
      message: "Wrong email or password",
      problem: "wrong_credentials",
    });
    expect(answer.headers["set-cookie"]).toBeUndefined();
  });

  it("refuses an answer that is not signed by the key it knows", async () => {
    const { device } = await makePasskey(admin);
    const forger = new PasskeyDevice();
    Object.defineProperty(forger, "credentialId", { value: device.credentialId });
    const refused = await signInWith(401, forger);
    expect(refused.headers["set-cookie"]).toBeUndefined();
  });

  it("removes a passkey, which then opens nothing; another account's is not found", async () => {
    const developer = await signedIn("developer");
    const { device, passkey } = await makePasskey(admin);
    await asBrowser(api().delete(`/account/passkeys/${passkey.id}`), developer).expect(404);
    await asBrowser(api().delete(`/account/passkeys/${passkey.id}`), admin).expect(204);
    await signInWith(401, device);
  });

  it("does not offer the passkeys an account has already", async () => {
    const { device } = await makePasskey(admin);
    const { body } = await asBrowser(api().post("/account/passkeys/options"), admin).expect(200);
    expect(body.options.excludeCredentials).toEqual([
      expect.objectContaining({ id: device.credentialId.toString("base64url") }),
    ]);
  });

  it("goes with its account", async () => {
    await makePasskey(admin);
    await db.delete(accountsTable);
    expect(await db.select().from(passkeysTable)).toEqual([]);
  });

  it("asks a session to make one", async () => {
    await asBrowser(api().post("/account/passkeys/options")).expect(401);
    await asBrowser(api().get("/account/passkeys")).expect(401);
  });
});

describe("the API keys", () => {
  const PASSWORD = "correct horse";

  async function signedIn(role: string) {
    await db
      .insert(accountsTable)
      .values({
        email: `${role}@example.com`,
        name: role,
        passwordHash: await hashPassword(PASSWORD),
        role,
      })
      .onConflictDoNothing();
    const response = await api()
      .post("/session")
      .send({ email: `${role}@example.com`, password: PASSWORD })
      .expect(201);
    return String(response.headers["set-cookie"]![0]).split(";")[0]!;
  }

  let admin: string;

  beforeEach(async () => {
    await db.delete(accountsTable);
    admin = await signedIn("admin");
  });

  const makeKey = async (cookie: string, body: object = { name: "Assistant" }) =>
    (await api().post("/account/api-keys").set("Cookie", cookie).send(body).expect(201)).body as {
      id: string;
      key: string;
      prefix: string;
      readOnly: boolean;
    };

  // D4 (campaign 3): a link that opens an account and a key that works with no password left no
  // line in the activity.
  it("leaves a line for each link, account and key made or ended, never a secret", async () => {
    const link = (
      await api().post("/invitations").set("Cookie", admin).send({ role: "admin" }).expect(201)
    ).body as { id: string; token: string };
    await api()
      .post("/session/invitations")
      .send({
        token: link.token,
        name: "Grace",
        email: "grace@example.com",
        password: "a new password",
      })
      .expect(201);
    const other = (
      await api().post("/invitations").set("Cookie", admin).send({ role: "reader" }).expect(201)
    ).body as { id: string };
    await api().delete(`/invitations/${other.id}`).set("Cookie", admin).expect(204);
    const made = await makeKey(admin, { name: "Assistant" });
    await api().delete(`/account/api-keys/${made.id}`).set("Cookie", admin).expect(204);

    const { body } = await api().get("/people-security-log").set("Cookie", admin).expect(200);
    const lines = (
      body.events as { kind: string; detail: string | null; actorName: string | null }[]
    )
      .filter(({ kind }) => /^(invitation|account_created|api_key)/.test(kind))
      .map(({ kind, detail }) => [kind, detail]);
    expect(lines).toEqual(
      expect.arrayContaining([
        ["invitation_created", "admin"],
        ["invitation_created", "reader"],
        ["account_created", "admin"],
        ["invitation_revoked", "reader"],
        ["api_key_created", "Assistant"],
        ["api_key_deleted", "Assistant"],
      ]),
    );
    expect(
      body.events.find((event: { kind: string }) => event.kind === "account_created"),
    ).toMatchObject({ actorName: "admin" });
    expect(JSON.stringify(body)).not.toContain(made.key);
    expect(JSON.stringify(body)).not.toContain(link.token);
  });

  it("makes a key, shows its text once, and lists it without it", async () => {
    const made = await makeKey(admin);
    expect(made.key).toMatch(/^nsk_[A-Za-z0-9_-]{43}$/);
    expect(made.prefix).toBe(made.key.slice(0, 10));
    const { body } = await api().get("/account/api-keys").set("Cookie", admin).expect(200);
    expect(body.apiKeys).toEqual([
      expect.objectContaining({
        id: made.id,
        name: "Assistant",
        readOnly: false,
        lastUsedAt: null,
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain(made.key);
  });

  it("keeps a key made before the rename working", async () => {
    const made = await makeKey(admin);
    const OLD_key = `nck_${made.key.slice(4)}`;
    await db
      .update(apiKeysTable)
      .set({ keyHash: createHash("sha256").update(OLD_key).digest("hex") })
      .where(eq(apiKeysTable.id, made.id));
    await api().get("/projects").set("Authorization", `Bearer ${OLD_key}`).expect(200);
  });

  it("says who a key is on the session route, as a cookie does", async () => {
    const made = await makeKey(admin, { name: "Reading", readOnly: true });
    const { body } = await api()
      .get("/session")
      .set("Authorization", `Bearer ${made.key}`)
      .expect(200);
    expect(body.account).toMatchObject({ email: "admin@example.com", role: "reader" });
    expect(JSON.stringify(body)).not.toContain("viaKey");
  });

  it("keeps only the hash of the key, which opens nothing", async () => {
    const made = await makeKey(admin);
    const [row] = await db.select().from(apiKeysTable);
    expect(row!.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.keyHash).not.toContain(made.key);
    await api().get("/projects").set("Authorization", `Bearer ${row!.keyHash}`).expect(401);
  });

  it("opens the routes with the rights of its account, and dates its use", async () => {
    const made = await makeKey(admin);
    await api().get("/projects").set("Authorization", `Bearer ${made.key}`).expect(200);
    await api().post("/projects").set("Authorization", `Bearer ${made.key}`).send({}).expect(400);
    const { body } = await api().get("/account/api-keys").set("Cookie", admin).expect(200);
    expect(body.apiKeys[0].lastUsedAt).not.toBeNull();
  });

  it("gives a developer's key the developer's rights, not the admin's", async () => {
    const developer = await signedIn("developer");
    const made = await makeKey(developer);
    const auth = { Authorization: `Bearer ${made.key}` };
    await api().post("/connection-tests").set(auth).send({}).expect(400);
    await api().post("/projects").set(auth).send({}).expect(403);
    await api().get("/people").set("Authorization", `Bearer ${made.key}`).expect(403);
  });

  it("makes a key that only reads, whatever the role of its account", async () => {
    const made = await makeKey(admin, { name: "Reader", readOnly: true });
    await api().get("/projects").set("Authorization", `Bearer ${made.key}`).expect(200);
    await api().post("/projects").set("Authorization", `Bearer ${made.key}`).send({}).expect(403);
  });

  it("never lets a key reach the people, the invitations or the keys", async () => {
    const made = await makeKey(admin);
    const auth = { Authorization: `Bearer ${made.key}` };
    await api().get("/people").set(auth).expect(403);
    await api().post("/invitations").set(auth).send({ role: "reader" }).expect(403);
    await api().get("/account/api-keys").set(auth).expect(403);
    await api().post("/account/api-keys").set(auth).send({ name: "More" }).expect(403);
    await api().delete(`/account/api-keys/${made.id}`).set(auth).expect(403);
  });

  it("answers an invalid body 400 before it refuses a key", async () => {
    const made = await makeKey(admin);
    const auth = { Authorization: `Bearer ${made.key}` };
    await api().post("/account/api-keys").set(auth).send({}).expect(400);
  });

  it("stops a revoked key at once, and a key that is not one is a 401", async () => {
    const made = await makeKey(admin);
    await api().delete(`/account/api-keys/${made.id}`).set("Cookie", admin).expect(204);
    await api().get("/projects").set("Authorization", `Bearer ${made.key}`).expect(401);
    await api().get("/projects").set("Authorization", "Bearer nck_nothing").expect(401);
    await api().get("/projects").set("Authorization", "Bearer something").expect(401);
  });

  it("does not fall back to the cookie when the key is wrong", async () => {
    await api()
      .get("/projects")
      .set("Cookie", admin)
      .set("Authorization", "Bearer nck_nothing")
      .expect(401);
  });

  it("revokes only the keys of the account that asks", async () => {
    const developer = await signedIn("developer");
    const made = await makeKey(admin);
    await api().delete(`/account/api-keys/${made.id}`).set("Cookie", developer).expect(404);
    await api().delete(`/account/api-keys/${made.id}`).set("Cookie", admin).expect(204);
    await api().delete(`/account/api-keys/${made.id}`).set("Cookie", admin).expect(404);
  });

  it("lets a reader make and list their own keys", async () => {
    const reader = await signedIn("reader");
    await makeKey(reader, { name: "Mine", readOnly: false });
    const { body } = await api().get("/account/api-keys").set("Cookie", reader).expect(200);
    expect(body.apiKeys).toHaveLength(1);
    // Whatever it asks, a reader's key is a reader's.
    const made = (await api().get("/account/api-keys").set("Cookie", reader)).body.apiKeys[0];
    expect(made.name).toBe("Mine");
  });

  it("refuses a name that is empty, and asks a session", async () => {
    await api().post("/account/api-keys").set("Cookie", admin).send({ name: "  " }).expect(400);
    await api().get("/account/api-keys").expect(401);
    await api().post("/account/api-keys").send({ name: "x" }).expect(401);
  });

  it("goes with its account", async () => {
    await makeKey(admin);
    await db.delete(accountsTable);
    expect(await db.select().from(apiKeysTable)).toEqual([]);
  });
});

describe("GitHub", () => {
  const PASSWORD = "correct horse";
  const ADA = { id: 4242, login: "ada-l", name: "Ada L.", email: "ada@github.example" };

  async function signedIn(role: string) {
    await db
      .insert(accountsTable)
      .values({
        email: `${role}@example.com`,
        name: role,
        passwordHash: await hashPassword(PASSWORD),
        role,
      })
      .onConflictDoNothing();
    const response = await api()
      .post("/session")
      .send({ email: `${role}@example.com`, password: PASSWORD })
      .expect(201);
    return String(response.headers["set-cookie"]![0]).split(";")[0]!;
  }

  /** The trip to GitHub, started: the state it holds and the cookie that keeps it. */
  async function start(intent: string, cookie?: string, token?: string) {
    const query = token ? `intent=${intent}&token=${token}` : `intent=${intent}`;
    const test = api().get(`/session/github/start?${query}`).set("Host", "localhost");
    const response = await (cookie ? test.set("Cookie", cookie) : test).expect(302);
    const location = String(response.headers.location);
    return {
      location,
      state: location.includes("github.com")
        ? new URL(location).searchParams.get("state")!
        : undefined,
      cookie: (response.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "",
    };
  }

  /** The browser back from GitHub with a code, with the cookie it kept (or another). */
  function back(code: string, state: string | undefined, cookie: string) {
    return api()
      .get(`/session/github/callback?code=${code}&state=${state ?? ""}`)
      .set("Host", "localhost")
      .set("Cookie", cookie)
      .expect(302);
  }

  const sessionOf = (response: request.Response) =>
    ([response.headers["set-cookie"] ?? []].flat() as string[])
      .find((one) => one.startsWith(`${SESSION_COOKIE}=`) && !one.startsWith(`${SESSION_COOKIE}=;`))
      ?.split(";")[0];

  /** Links GitHub as `ada` to the account of `cookie`. */
  async function link(cookie: string, code = "ada") {
    github.codes.set(code, ADA);
    const trip = await start("link", cookie);
    await back(code, trip.state, `${cookie}; ${trip.cookie}`).expect(
      "location",
      "/account?github=linked",
    );
  }

  beforeEach(async () => {
    await db.delete(accountsTable);
    github.on = true;
    github.codes.clear();
  });

  it("says whether it is offered", async () => {
    await api().get("/session/github").expect(200, { enabled: true });
    github.on = false;
    await api().get("/session/github").expect(200, { enabled: false });
    const trip = await start("signin");
    expect(trip.location).toBe("/?github=refused");
  });

  it("sends to GitHub with a state, and its redirect address under /api", async () => {
    const trip = await start("signin");
    const url = new URL(trip.location);
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost/api/session/github/callback",
    );
    expect(trip.cookie).toBe(`neithly_studio_github=${trip.state}`);
  });

  it("links an account from its owner's session, then signs it in", async () => {
    const admin = await signedIn("admin");
    await link(admin);
    await api().get("/account/github").set("Cookie", admin).expect(200, { login: "ada-l" });

    github.codes.set("again", { ...ADA, login: "ada-renamed" });
    const trip = await start("signin");
    const end = await back("again", trip.state, trip.cookie).expect(
      "location",
      "/?github=signed-in",
    );
    const cookie = sessionOf(end);
    expect(cookie).toBeDefined();
    const state = await api().get("/session").set("Cookie", cookie!).expect(200);
    expect(state.body.account).toMatchObject({ email: "admin@example.com" });
    const [row] = await db.select().from(githubIdentitiesTable);
    expect(row).toMatchObject({ githubId: 4242, login: "ada-renamed" });
  });

  it("does not sign in a GitHub account nobody linked, and makes no account", async () => {
    github.codes.set("stranger", ADA);
    const trip = await start("signin");
    const end = await back("stranger", trip.state, trip.cookie).expect(
      "location",
      "/?github=unknown",
    );
    expect(sessionOf(end)).toBeUndefined();
    expect(await db.select().from(accountsTable)).toEqual([]);
  });

  it("serves a state once, and only to the browser that started the trip", async () => {
    const admin = await signedIn("admin");
    await link(admin);
    github.codes.set("c", ADA);
    const trip = await start("signin");
    const other = await start("signin");
    // Another browser's cookie, or none: a link followed for someone else signs nobody in.
    const hijacked = await back("c", trip.state, other.cookie).expect(
      "location",
      "/?github=refused",
    );
    expect(sessionOf(hijacked)).toBeUndefined();
    // The state is gone, even for the right browser.
    await back("c", trip.state, trip.cookie).expect("location", "/?github=refused");
    const fresh = await start("signin");
    await back("c", fresh.state, fresh.cookie).expect("location", "/?github=signed-in");
  });

  it("refuses a code GitHub does not honour, and a refusal on its side", async () => {
    github.codes.set("bad", "fails");
    const trip = await start("signin");
    await back("bad", trip.state, trip.cookie).expect("location", "/?github=refused");
    const denied = await start("signin");
    await api()
      .get(`/session/github/callback?error=access_denied&state=${denied.state}`)
      .set("Host", "localhost")
      .set("Cookie", denied.cookie)
      .expect(302)
      .expect("location", "/?github=refused");
  });

  it("links to a session only: without one, the trip does not start", async () => {
    const trip = await start("link");
    expect(trip.location).toBe("/?github=refused");
  });

  it("does not link a GitHub account that another account has", async () => {
    const admin = await signedIn("admin");
    const developer = await signedIn("developer");
    await link(admin);
    github.codes.set("dev", ADA);
    const trip = await start("link", developer);
    await back("dev", trip.state, `${developer}; ${trip.cookie}`).expect(
      "location",
      "/account?github=taken",
    );
    await api().get("/account/github").set("Cookie", developer).expect(200, { login: null });
  });

  it("makes the account of an invitation accepted with GitHub: no password, its verified address", async () => {
    const admin = await signedIn("admin");
    const created = await api()
      .post("/invitations")
      .set("Cookie", admin)
      .send({ role: "developer" })
      .expect(201);
    const token = created.body.token as string;
    github.codes.set("new", ADA);
    const trip = await start("invite", undefined, token);
    const end = await back("new", trip.state, trip.cookie).expect("location", "/?github=signed-in");
    const cookie = sessionOf(end)!;
    const state = await api().get("/session").set("Cookie", cookie).expect(200);
    expect(state.body.account).toMatchObject({
      email: "ada@github.example",
      name: "Ada L.",
      role: "developer",
    });
    // No password at all: neither the empty one nor any other opens it.
    await api()
      .post("/session")
      .send({ email: "ada@github.example", password: "none" })
      .expect(401);
    // The link is used up.
    const again = await start("invite", undefined, token);
    github.codes.set("late", { ...ADA, id: 1, email: "other@github.example" });
    await back("late", again.state, again.cookie).expect(
      "location",
      `/invitations/${token}?github=gone`,
    );
  });

  it("keeps the invitation when the GitHub account has no verified address, or one an account has", async () => {
    const admin = await signedIn("admin");
    const { body } = await api()
      .post("/invitations")
      .set("Cookie", admin)
      .send({ role: "reader" })
      .expect(201);
    github.codes.set("none", { ...ADA, email: null });
    let trip = await start("invite", undefined, body.token);
    await back("none", trip.state, trip.cookie).expect(
      "location",
      `/invitations/${body.token}?github=no-email`,
    );
    github.codes.set("taken", { ...ADA, email: "ADMIN@example.com".toLowerCase() });
    trip = await start("invite", undefined, body.token);
    await back("taken", trip.state, trip.cookie).expect(
      "location",
      `/invitations/${body.token}?github=email-taken`,
    );
    expect(await db.select().from(invitationsTable)).toHaveLength(1);
  });

  it("unlinks, so that the account no longer signs in with it", async () => {
    const admin = await signedIn("admin");
    await link(admin);
    await api().delete("/account/github").set("Cookie", admin).expect(204);
    await api().get("/account/github").set("Cookie", admin).expect(200, { login: null });
    github.codes.set("c", ADA);
    const trip = await start("signin");
    await back("c", trip.state, trip.cookie).expect("location", "/?github=unknown");
  });

  it("refuses to unlink the account GitHub made, which would lock it out, unless it has a passkey", async () => {
    const admin = await signedIn("admin");
    const { body } = await api()
      .post("/invitations")
      .set("Cookie", admin)
      .send({ role: "reader" })
      .expect(201);
    github.codes.set("new", ADA);
    const trip = await start("invite", undefined, body.token);
    const end = await back("new", trip.state, trip.cookie);
    const cookie = sessionOf(end)!;
    await api().delete("/account/github").set("Cookie", cookie).expect(409);
    await api().get("/account/github").set("Cookie", cookie).expect(200, { login: "ada-l" });

    const [account] = await db
      .select()
      .from(accountsTable)
      .where(eq(accountsTable.email, "ada@github.example"));
    await db.insert(passkeysTable).values({
      accountId: account!.id,
      credentialId: "cred",
      publicKey: "key",
      name: "Phone",
    });
    await api().delete("/account/github").set("Cookie", cookie).expect(204);
  });

  it("shows the GitHub image once linked, and the initials again once unlinked", async () => {
    const cookie = await signedIn("developer");
    const before = await api().get("/session").set("Cookie", cookie).expect(200);
    expect(before.body.account.avatarUrl).toBeNull();
    await link(cookie);
    const after = await api().get("/session").set("Cookie", cookie).expect(200);
    expect(after.body.account.avatarUrl).toMatch(/^\/api\/avatars\/[\w-]+\?v=\d+$/);
    const image = await api()
      .get(String(after.body.account.avatarUrl).replace("/api", ""))
      .set("Cookie", cookie)
      .expect(302);
    expect(image.headers.location).toMatch(/avatars\.githubusercontent\.com\/u\/4242/);
    await api().delete("/account/github").set("Cookie", cookie).expect(204);
    const gone = await api().get("/session").set("Cookie", cookie).expect(200);
    expect(gone.body.account.avatarUrl).toBeNull();
  });

  it("asks a session to read or unlink", async () => {
    await api().get("/account/github").expect(401);
    await api().delete("/account/github").expect(401);
  });
});

describe("the basics of an account", () => {
  const PASSWORD = "correct horse";
  const PNG =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  async function makeAccount(role: string, email = `${role}@example.com`, password = PASSWORD) {
    const [row] = await db
      .insert(accountsTable)
      .values({ email, name: role, passwordHash: await hashPassword(password), role })
      .returning();
    return row!;
  }

  async function signIn(email: string, password = PASSWORD) {
    const response = await api().post("/session").send({ email, password }).expect(201);
    return cookieOf(response);
  }

  let admin: string;
  let developer: string;
  let developerId: string;

  beforeEach(async () => {
    await db.delete(accountsTable);
    // The log outlives its accounts, so a test starts from an empty one.
    await db.delete(securityEventsTable);
    await makeAccount("admin");
    developerId = (await makeAccount("developer")).id;
    admin = await signIn("admin@example.com");
    developer = await signIn("developer@example.com");
  });

  describe("a link asked on the server", () => {
    const TOKEN = "/session/password-resets";

    it("lets the only admin who lost their password back in, whatever the case", async () => {
      const link = await resetLinkOf(db, " Admin@Example.com ");
      if (!link.found) throw new Error(link.reason);
      await api().post(TOKEN).send({ token: link.token, password: "another horse" }).expect(201);
      await api()
        .post("/session")
        .send({ email: "admin@example.com", password: "another horse" })
        .expect(201);
    });

    it("keeps the password until the link is used, and writes it in the log", async () => {
      await resetLinkOf(db, "admin@example.com");
      await api()
        .post("/session")
        .send({ email: "admin@example.com", password: PASSWORD })
        .expect(201);
      const events = await db
        .select()
        .from(securityEventsTable)
        .where(eq(securityEventsTable.kind, "password_reset_made"));
      expect(events).toMatchObject([{ email: "admin@example.com", actorId: null }]);
    });

    it("makes no link for an unknown address or a disabled account", async () => {
      expect(await resetLinkOf(db, "nobody@example.com")).toEqual({
        found: false,
        reason: "No account has the address nobody@example.com",
      });
      await db
        .update(accountsTable)
        .set({ disabledAt: new Date() })
        .where(eq(accountsTable.email, "developer@example.com"));
      expect(await resetLinkOf(db, "developer@example.com")).toEqual({
        found: false,
        reason: "The account developer@example.com is disabled",
      });
      expect(await db.select().from(passwordResetsTable)).toEqual([]);
    });
  });

  describe("the password reset links", () => {
    async function resetLink(force = false) {
      const { body } = await api()
        .post(`/people/${developerId}/password-reset`)
        .set("Cookie", admin)
        .send({ force })
        .expect(201);
      return body as { token: string; expiresAt: string };
    }

    it("lets an admin make a link that sets a new password, signs in, and is used up", async () => {
      const { token, expiresAt } = await resetLink();
      const minutes = (new Date(expiresAt).getTime() - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(58);
      expect(minutes).toBeLessThanOrEqual(60);
      await api()
        .get(`/session/password-resets/${token}`)
        .expect(200, { email: "developer@example.com" });
      const done = await api()
        .post("/session/password-resets")
        .send({ token, password: "a brand new secret" })
        .expect(201);
      expect(done.body).toMatchObject({ email: "developer@example.com" });
      await api().get("/projects").set("Cookie", cookieOf(done)).expect(200);
      await api()
        .post("/session")
        .send({ email: "developer@example.com", password: PASSWORD })
        .expect(401);
      await signIn("developer@example.com", "a brand new secret");
      // The old session of that person is closed, and the link serves once.
      await api().get("/projects").set("Cookie", developer).expect(401);
      await api().get(`/session/password-resets/${token}`).expect(404);
      await api()
        .post("/session/password-resets")
        .send({ token, password: "another secret one" })
        .expect(404);
    });

    it("keeps the old password until the link is used, unless it is forced", async () => {
      await resetLink();
      await signIn("developer@example.com");
      await api().get("/projects").set("Cookie", developer).expect(200);
      await resetLink(true);
      await api().get("/projects").set("Cookie", developer).expect(401);
      await api()
        .post("/session")
        .send({ email: "developer@example.com", password: PASSWORD })
        .expect(401);
    });

    it("replaces the link of a person by a new one, and ends it after an hour", async () => {
      const first = await resetLink();
      const second = await resetLink();
      await api().get(`/session/password-resets/${first.token}`).expect(404);
      await db.update(passwordResetsTable).set({ expiresAt: new Date(Date.now() - 1000) });
      await api().get(`/session/password-resets/${second.token}`).expect(404);
      await api()
        .post("/session/password-resets")
        .send({ token: second.token, password: "a brand new secret" })
        .expect(404);
    });

    it("keeps only a hash, refuses a weak password and leaves the link good", async () => {
      const { token } = await resetLink();
      const rows = await db.select().from(passwordResetsTable);
      expect(rows[0]!.tokenHash).not.toContain(token);
      await api()
        .post("/session/password-resets")
        .send({ token, password: "password123" })
        .expect(400);
      await api().post("/session/password-resets").send({ token, password: "short" }).expect(400);
      await api().get(`/session/password-resets/${token}`).expect(200);
    });

    it("is for the admins alone, and not for an API key", async () => {
      await api()
        .post(`/people/${developerId}/password-reset`)
        .set("Cookie", developer)
        .send({})
        .expect(403);
      await api().post(`/people/${developerId}/password-reset`).send({}).expect(401);
      await api()
        .post("/people/00000000-0000-7000-8000-00000000dead/password-reset")
        .set("Cookie", admin)
        .send({})
        .expect(404);
    });
  });

  describe("changing the password", () => {
    it("asks the current password, closes the other sessions and keeps this one", async () => {
      const other = await signIn("developer@example.com");
      await api()
        .put("/account/password")
        .set("Cookie", developer)
        .send({ currentPassword: "wrong one here", password: "a brand new secret" })
        .expect(403);
      await api()
        .put("/account/password")
        .set("Cookie", developer)
        .send({ password: "a brand new secret" })
        .expect(403);
      await api()
        .put("/account/password")
        .set("Cookie", developer)
        .send({ currentPassword: PASSWORD, password: "a brand new secret" })
        .expect(204);
      await api().get("/projects").set("Cookie", developer).expect(200);
      await api().get("/projects").set("Cookie", other).expect(401);
      await signIn("developer@example.com", "a brand new secret");
      await api()
        .post("/session")
        .send({ email: "developer@example.com", password: PASSWORD })
        .expect(401);
    });

    it("counts the wrong current passwords as failed sign-ins", async () => {
      for (let attempt = 0; attempt < MAX_FAILURES; attempt++) {
        await api()
          .put("/account/password")
          .set("Cookie", developer)
          .send({ currentPassword: "wrong one here", password: "a brand new secret" })
          .expect(403);
      }
      await api()
        .put("/account/password")
        .set("Cookie", developer)
        .send({ currentPassword: PASSWORD, password: "a brand new secret" })
        .expect(429);
    });

    it("refuses what everybody tries first, and what holds the name or the address", async () => {
      for (const password of [
        "password123",
        "qwertyuiop",
        "aaaaaaaaaa",
        "12345678",
        "developer-2026",
        "Developer@example.com",
      ]) {
        await api()
          .put("/account/password")
          .set("Cookie", developer)
          .send({ currentPassword: PASSWORD, password })
          .expect(400);
      }
      await api()
        .put("/account/password")
        .set("Cookie", developer)
        .send({ currentPassword: PASSWORD, password: "1234567" })
        .expect(400);
    });

    it("lets an account with no password set one without a current one", async () => {
      await db
        .update(accountsTable)
        .set({ passwordHash: NO_PASSWORD })
        .where(eq(accountsTable.id, developerId));
      const session = await api().get("/session").set("Cookie", developer).expect(200);
      expect(session.body.account.hasPassword).toBe(false);
      await api()
        .put("/account/password")
        .set("Cookie", developer)
        .send({ password: "a brand new secret" })
        .expect(204);
      await signIn("developer@example.com", "a brand new secret");
    });

    it("is not for an API key", async () => {
      const { body } = await api()
        .post("/account/api-keys")
        .set("Cookie", developer)
        .send({ name: "ci" })
        .expect(201);
      await api()
        .put("/account/password")
        .set("Authorization", `Bearer ${body.key}`)
        .send({ currentPassword: PASSWORD, password: "a brand new secret" })
        .expect(403);
      await api().get("/account/sessions").set("Authorization", `Bearer ${body.key}`).expect(403);
      await api()
        .delete("/account")
        .set("Authorization", `Bearer ${body.key}`)
        .send({ password: PASSWORD })
        .expect(403);
    });
  });

  describe("the name and the address", () => {
    it("changes the name", async () => {
      const { body } = await api()
        .patch("/account")
        .set("Cookie", developer)
        .send({ name: "  Dev Eloper " })
        .expect(200);
      expect(body.name).toBe("Dev Eloper");
      await api().patch("/account").set("Cookie", developer).send({ name: " " }).expect(400);
    });

    it("changes the address with the current password, whatever its case, and signs in with it", async () => {
      await api()
        .put("/account/email")
        .set("Cookie", developer)
        .send({ email: "New@Example.com", currentPassword: "wrong one here" })
        .expect(403);
      const { body } = await api()
        .put("/account/email")
        .set("Cookie", developer)
        .send({ email: "New@Example.com", currentPassword: PASSWORD })
        .expect(200);
      expect(body.email).toBe("new@example.com");
      await signIn("new@example.com");
      await api()
        .post("/session")
        .send({ email: "developer@example.com", password: PASSWORD })
        .expect(401);
    });

    it("refuses an address that another account has, or that is not one", async () => {
      await api()
        .put("/account/email")
        .set("Cookie", developer)
        .send({ email: "ADMIN@example.com", currentPassword: PASSWORD })
        .expect(409);
      await api()
        .put("/account/email")
        .set("Cookie", developer)
        .send({ email: "nope", currentPassword: PASSWORD })
        .expect(400);
    });
  });

  describe("the open sessions", () => {
    it("lists those of the account, marks the current one, and closes one by one", async () => {
      const other = await signIn("developer@example.com");
      const { body } = await api().get("/account/sessions").set("Cookie", developer).expect(200);
      expect(body.sessions).toHaveLength(2);
      expect(body.sessions.filter((one: { current: boolean }) => one.current)).toHaveLength(1);
      const mine = await api().get("/account/sessions").set("Cookie", other).expect(200);
      const current = mine.body.sessions.find((one: { current: boolean }) => one.current);
      const notCurrent = mine.body.sessions.find((one: { current: boolean }) => !one.current);
      await api().delete(`/account/sessions/${notCurrent.id}`).set("Cookie", other).expect(204);
      await api().get("/projects").set("Cookie", developer).expect(401);
      await api().delete(`/account/sessions/${notCurrent.id}`).set("Cookie", other).expect(404);
      await api().get("/projects").set("Cookie", other).expect(200);
      expect(current.id).not.toBe(notCurrent.id);
    });

    it("never shows or closes the session of another account", async () => {
      const theirs = await api().get("/account/sessions").set("Cookie", admin).expect(200);
      expect(theirs.body.sessions).toHaveLength(1);
      await api()
        .delete(`/account/sessions/${theirs.body.sessions[0].id}`)
        .set("Cookie", developer)
        .expect(404);
      await api().get("/projects").set("Cookie", admin).expect(200);
    });

    it("signs out everywhere, this one too", async () => {
      await signIn("developer@example.com");
      await api().delete("/account/sessions").set("Cookie", developer).expect(204);
      expect(
        await db.select().from(sessionsTable).where(eq(sessionsTable.accountId, developerId)),
      ).toHaveLength(0);
      await api().get("/projects").set("Cookie", developer).expect(401);
    });

    it("keeps the browser it was opened from", async () => {
      await api()
        .post("/session")
        .set("User-Agent", "Firefox/200 Linux")
        .send({ email: "developer@example.com", password: PASSWORD })
        .expect(201);
      const rows = await db
        .select()
        .from(sessionsTable)
        .where(eq(sessionsTable.accountId, developerId));
      expect(rows.map((row) => row.userAgent)).toContain("Firefox/200 Linux");
    });
  });

  describe("leaving", () => {
    it("deletes the account of whoever asks with the right password", async () => {
      await api()
        .delete("/account")
        .set("Cookie", developer)
        .send({ password: "wrong one here" })
        .expect(403);
      await api()
        .delete("/account")
        .set("Cookie", developer)
        .send({ password: PASSWORD })
        .expect(204);
      await api().get("/projects").set("Cookie", developer).expect(401);
      expect(
        await db.select().from(accountsTable).where(eq(accountsTable.id, developerId)),
      ).toHaveLength(0);
      const events = await db
        .select()
        .from(securityEventsTable)
        .where(eq(securityEventsTable.kind, "account_deleted"));
      expect(events).toMatchObject([{ email: "developer@example.com", accountId: null }]);
    });

    it("refuses the last admin", async () => {
      await api().delete("/account").set("Cookie", admin).send({ password: PASSWORD }).expect(409);
      await api().get("/projects").set("Cookie", admin).expect(200);
    });
  });

  describe("disabling an account", () => {
    it("signs the person out, refuses every way in, and lets them back once enabled", async () => {
      const { body } = await api()
        .post("/account/api-keys")
        .set("Cookie", developer)
        .send({ name: "ci" })
        .expect(201);
      await api().get("/projects").set("Authorization", `Bearer ${body.key}`).expect(200);
      const disabled = await api()
        .post(`/people/${developerId}/disable`)
        .set("Cookie", admin)
        .expect(200);
      expect(disabled.body.disabled).toBe(true);
      await api().get("/projects").set("Cookie", developer).expect(401);
      await api().get("/projects").set("Authorization", `Bearer ${body.key}`).expect(401);
      const refused = await api()
        .post("/session")
        .send({ email: "developer@example.com", password: PASSWORD })
        .expect(403);
      expect(refused.body.problem).toBe("account_disabled");
      // A wrong password is still told as one: the answer does not say the account exists.
      await api()
        .post("/session")
        .send({ email: "developer@example.com", password: "wrong one here" })
        .expect(401);
      await api().post(`/people/${developerId}/enable`).set("Cookie", admin).expect(200);
      await signIn("developer@example.com");
      await api().get("/projects").set("Authorization", `Bearer ${body.key}`).expect(200);
    });

    it("is for the admins, and never for oneself or the last admin", async () => {
      await api().post(`/people/${developerId}/disable`).set("Cookie", developer).expect(403);
      const adminId = (
        await db.select().from(accountsTable).where(eq(accountsTable.email, "admin@example.com"))
      )[0]!.id;
      await api().post(`/people/${adminId}/disable`).set("Cookie", admin).expect(409);
      await db
        .update(accountsTable)
        .set({ role: "admin" })
        .where(eq(accountsTable.id, developerId));
      await api().post(`/people/${adminId}/disable`).set("Cookie", developer).expect(200);
      await api().post(`/people/${developerId}/disable`).set("Cookie", developer).expect(409);
    });
  });

  describe("handing the admin role over", () => {
    it("makes the other an admin and the caller a developer", async () => {
      const { body } = await api()
        .post(`/people/${developerId}/hand-over`)
        .set("Cookie", admin)
        .expect(200);
      expect(body.role).toBe("admin");
      const rows = await db.select().from(accountsTable);
      expect(Object.fromEntries(rows.map((row) => [row.name, row.role]))).toEqual({
        admin: "developer",
        developer: "admin",
      });
      await api().get("/people").set("Cookie", admin).expect(403);
    });

    it("is refused for oneself, for a disabled account, and for who is not an admin", async () => {
      await api().post(`/people/${developerId}/hand-over`).set("Cookie", developer).expect(403);
      const adminId = (
        await db.select().from(accountsTable).where(eq(accountsTable.email, "admin@example.com"))
      )[0]!.id;
      await api().post(`/people/${adminId}/hand-over`).set("Cookie", admin).expect(409);
      await api().post(`/people/${developerId}/disable`).set("Cookie", admin).expect(200);
      await api().post(`/people/${developerId}/hand-over`).set("Cookie", admin).expect(409);
    });
  });

  describe("the last admin who can sign in", () => {
    it("stays, though a disabled admin remains, who can still be removed", async () => {
      const adminId = (
        await db.select().from(accountsTable).where(eq(accountsTable.email, "admin@example.com"))
      )[0]!.id;
      await db
        .update(accountsTable)
        .set({ role: "admin", disabledAt: new Date() })
        .where(eq(accountsTable.id, developerId));
      // One at a time: each is made as it is sent.
      for (const attempt of [
        () => api().patch(`/people/${adminId}`).set("Cookie", admin).send({ role: "developer" }),
        () => api().delete(`/people/${adminId}`).set("Cookie", admin),
        () => api().delete("/account").set("Cookie", admin).send({ password: PASSWORD }),
      ]) {
        const { body } = await attempt().expect(409);
        expect(body.problem).toBe("last_admin");
      }
      await api().delete(`/people/${developerId}`).set("Cookie", admin).expect(204);
    });
  });

  describe("the security log", () => {
    it("records the sign-ins and the sensitive changes, for the person and the admins", async () => {
      await api()
        .put("/account/password")
        .set("Cookie", developer)
        .send({ currentPassword: PASSWORD, password: "a brand new secret" })
        .expect(204);
      await api()
        .post("/session")
        .send({ email: "developer@example.com", password: "wrong one here" })
        .expect(401);
      await api()
        .patch(`/people/${developerId}`)
        .set("Cookie", admin)
        .send({ role: "reader" })
        .expect(200);
      const own = await api().get("/account/security-log").set("Cookie", developer).expect(200);
      const kinds = own.body.events.map((event: { kind: string }) => event.kind);
      expect(kinds).toEqual(
        expect.arrayContaining(["sign_in", "password_changed", "sign_in_refused", "role_changed"]),
      );
      expect(
        own.body.events.find((event: { kind: string }) => event.kind === "role_changed"),
      ).toMatchObject({ actorName: "admin", detail: "reader" });
      expect(JSON.stringify(own.body)).not.toMatch(/secret|hash/i);
      const all = await api().get("/people-security-log").set("Cookie", admin).expect(200);
      expect(all.body.events.length).toBeGreaterThan(own.body.events.length - 1);
      // The reader sees only their own; the admins' log is for admins.
      await api().get("/people-security-log").set("Cookie", developer).expect(403);
      const adminOwn = await api().get("/account/security-log").set("Cookie", admin).expect(200);
      expect(
        adminOwn.body.events.every(
          (event: { email: string }) => event.email === "admin@example.com",
        ),
      ).toBe(true);
    });

    it("searches, filters and sorts the whole log, and counts what matches", async () => {
      await api()
        .post("/session")
        .send({ email: "developer@example.com", password: "wrong one here" })
        .expect(401);
      await api()
        .patch(`/people/${developerId}`)
        .set("Cookie", admin)
        .send({ role: "reader" })
        .expect(200);
      const adminId = (
        await db.select().from(accountsTable).where(eq(accountsTable.email, "admin@example.com"))
      )[0]!.id;
      const read = (query: string) =>
        api().get(`/people-security-log?${query}`).set("Cookie", admin).expect(200);
      const everything = (await read("")).body;
      expect(everything.total).toBe(everything.events.length);

      const refused = (await read("kind=sign_in_refused")).body;
      expect(refused.events.length).toBeGreaterThan(0);
      expect(
        refused.events.every((event: { kind: string }) => event.kind === "sign_in_refused"),
      ).toBe(true);

      // A filter on the person and one on the author; the search finds a word of the detail.
      const byAdmin = (await read(`actor=${adminId}&account=${developerId}`)).body;
      expect(byAdmin.events.map((event: { kind: string }) => event.kind)).toContain("role_changed");
      const found = (await read("q=reader")).body;
      expect(found.events.map((event: { kind: string }) => event.kind)).toContain("role_changed");
      expect((await read("q=%25")).body.total).toBe(0);

      // Sorted by event, ascending, and a page that starts further on: the total stays whole.
      const sorted = (await read("sort=event&direction=asc")).body.events.map(
        (event: { kind: string }) => event.kind,
      );
      expect(sorted).toEqual([...sorted].sort((a, b) => a.localeCompare(b)));
      const second = (await read("offset=1")).body;
      expect(second.total).toBe(everything.total);
      expect(second.events[0].id).toBe(everything.events[1].id);

      await api().get("/people-security-log?kind=nonsense").set("Cookie", admin).expect(400);
    });

    // Written before a change is sent to an application, whose refusal means it was not made.
    it("takes back the lines it is given, and no other", async () => {
      const log = app.get(SecurityLog);
      const line = { accountId: developerId, email: "developer@example.com" };
      const kept = await log.note({ ...line, kind: "app_person_blocked", detail: "kept" });
      const refused = await log.note({ ...line, kind: "app_person_blocked", detail: "refused" });

      await log.takeBack([refused]);

      const lines = (await log.read(developerId)).events.filter(
        (event) => event.kind === "app_person_blocked",
      );
      expect(lines.map(({ id, detail }) => ({ id, detail }))).toEqual([
        { id: kept, detail: "kept" },
      ]);
    });

    it("keeps what happened to an account that is gone, under its address", async () => {
      await api().delete(`/people/${developerId}`).set("Cookie", admin).expect(204);
      const all = await api().get("/people-security-log").set("Cookie", admin).expect(200);
      expect(all.body.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "account_deleted",
            email: "developer@example.com",
            actorName: "admin",
          }),
        ]),
      );
    });
  });

  describe("the avatar", () => {
    it("shows an uploaded image to whoever is signed in, and the initials once it is removed", async () => {
      const { body } = await api()
        .put("/account/avatar")
        .set("Cookie", developer)
        .send({ contentType: "image/png", data: PNG })
        .expect(200);
      expect(body.avatarUrl).toMatch(/^\/api\/avatars\/[\w-]+\?v=1$/);
      const image = await api().get(`/avatars/${body.id}`).set("Cookie", admin).expect(200);
      expect(image.headers["content-type"]).toBe("image/png");
      expect(Buffer.from(image.body).equals(Buffer.from(PNG, "base64"))).toBe(true);
      const people = await api().get("/people").set("Cookie", admin).expect(200);
      expect(people.body.people.find((one: { id: string }) => one.id === body.id).avatarUrl).toBe(
        body.avatarUrl,
      );
      const gone = await api().delete("/account/avatar").set("Cookie", developer).expect(200);
      expect(gone.body.avatarUrl).toBeNull();
      await api().get(`/avatars/${body.id}`).set("Cookie", admin).expect(404);
    });

    it("refuses what is not an image of the type it says, or is too big", async () => {
      const text = Buffer.from("<svg onload=alert(1)>").toString("base64");
      await api()
        .put("/account/avatar")
        .set("Cookie", developer)
        .send({ contentType: "image/png", data: text })
        .expect(400);
      await api()
        .put("/account/avatar")
        .set("Cookie", developer)
        .send({ contentType: "image/jpeg", data: PNG })
        .expect(400);
      await api()
        .put("/account/avatar")
        .set("Cookie", developer)
        .send({ contentType: "image/svg+xml", data: PNG })
        .expect(400);
      const big = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        Buffer.alloc(300 * 1024),
      ]).toString("base64");
      await api()
        .put("/account/avatar")
        .set("Cookie", developer)
        .send({ contentType: "image/png", data: big })
        .expect(400);
    });

    it("is not served without a session, and a version change is a new address", async () => {
      const first = await api()
        .put("/account/avatar")
        .set("Cookie", developer)
        .send({ contentType: "image/png", data: PNG })
        .expect(200);
      await api().get(`/avatars/${first.body.id}`).expect(401);
      const second = await api()
        .put("/account/avatar")
        .set("Cookie", developer)
        .send({ contentType: "image/png", data: PNG })
        .expect(200);
      expect(second.body.avatarUrl).not.toBe(first.body.avatarUrl);
    });
  });

  describe("the last way to sign in", () => {
    it("keeps the only passkey of an account that has no password and no GitHub", async () => {
      await db
        .update(accountsTable)
        .set({ passwordHash: NO_PASSWORD })
        .where(eq(accountsTable.id, developerId));
      const [passkey] = await db
        .insert(passkeysTable)
        .values({ accountId: developerId, credentialId: "only", publicKey: "key", name: "Phone" })
        .returning();
      await api().delete(`/account/passkeys/${passkey!.id}`).set("Cookie", developer).expect(409);
      await api()
        .put("/account/password")
        .set("Cookie", developer)
        .send({ password: "a brand new secret" })
        .expect(204);
      await api().delete(`/account/passkeys/${passkey!.id}`).set("Cookie", developer).expect(204);
    });
  });
});
