import { authenticate, callRoute } from "@neithly/sdk/testing";
import { expect, it } from "vitest";

import login from "./login.route";
import me from "./me.route";
import { hashPassword } from "./password";
import { makeToken, readToken } from "./token";
import provider from "./token.provider";

const secret = "s".repeat(32);
const settings = { registration: true, tokenTtl: 60, secret };
const account = {
  id: "1",
  email: "ada@example.com",
  passwordHash: await hashPassword("correct horse battery"),
};
/** The database of a project, reduced to what the routes ask of it: one account. */
const db = { select: () => ({ from: () => ({ where: async () => [account] }) }) };
const headers = (token: string) => ({ authorization: `Bearer ${token}` });
const signIn = (password: string) =>
  callRoute(login, { body: { email: account.email, password } }, { settings, services: { db } });

it("gives a token for the right password, which says who calls", async () => {
  const { status, body } = await signIn("correct horse battery");
  expect(status).toBe(200);
  const { token } = body as { token: string };
  const env = { MY_EXTENSION_SECRET: secret };
  expect(await authenticate(provider, headers(token), { env })).toEqual({ id: "1" });
});

it("refuses a wrong password", async () => {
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
  const answer = await callRoute(me, {}, { user: { id: "1" }, services: { db } });
  expect(answer.body).toEqual({ id: "1", email: "ada@example.com" });
});
