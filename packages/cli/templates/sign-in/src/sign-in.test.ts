import { authenticate, callRoute } from "@neithly-com/sdk/testing";
import { expect, it } from "vitest";

import login from "./login.route";
import me from "./me.route";
import { hashPassword } from "./password";
import { makeToken, readToken } from "./token";
import provider from "./token.provider";

const secret = "s".repeat(32);
const settings = { registration: true, tokenTtl: 60, secret };
const account = {
  id: "5f0c1c0e-6f0e-4c57-9d5b-0d2f6f3f5a11",
  email: "ada@example.com",
  passwordHash: await hashPassword("correct horse battery"),
};
/** The database of a project, reduced to what the routes ask of it: one account. */
const db = { select: () => ({ from: () => ({ where: async () => [account] }) }) };
/** A hash is slow on purpose: 0.3 s alone, several seconds on a machine that is busy. */
const HASHING = { timeout: 30_000 };
const headers = (token: string) => ({ authorization: `Bearer ${token}` });
const signIn = (password: string) =>
  callRoute(login, { body: { email: account.email, password } }, { settings, services: { db } });

it("gives a token for the right password, which says who calls", HASHING, async () => {
  const { status, body } = await signIn("correct horse battery");
  expect(status).toBe(200);
  const { token } = body as { token: string };
  const env = { MY_EXTENSION_SECRET: secret };
  expect(await authenticate(provider, headers(token), { env })).toEqual({ id: account.id });
});

it("refuses a wrong password", HASHING, async () => {
  expect(await signIn("something else")).toMatchObject({
    status: 401,
    body: { code: "wrong_password" },
  });
});

it("recognises nobody by a token that ended, was changed or signed with another key", () => {
  const token = makeToken("1", 60, secret);
  expect(readToken(token, secret, Date.now() + 61_000)).toBeNull();
  expect(readToken(`x${token}`, secret)).toBeNull();
  expect(readToken(token, "t".repeat(32))).toBeNull();
});

it("never sends the hash of the password", async () => {
  const answer = await callRoute(me, {}, { user: { id: account.id }, services: { db } });
  expect(answer.body).toEqual({ id: account.id, email: account.email });
});

it("finds no account for a person another way of signing in names without a UUID", async () => {
  const answer = await callRoute(me, {}, { user: { id: "ada" }, services: { db } });
  expect(answer.status).toBe(404);
});
