import { createHmac, timingSafeEqual } from "node:crypto";

const sign = (payload: string, secret: string) =>
  createHmac("sha256", secret).update(payload).digest("base64url");

/** Who the token is for and when it ends, then their signature: nothing is stored for it. */
export function makeToken(userId: string, seconds: number, secret: string, now = Date.now()) {
  const claims = JSON.stringify({ sub: userId, exp: now + seconds * 1000 });
  const payload = Buffer.from(claims).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

/** The user of a token this application signed and that has not ended, or null. */
export function readToken(token: string, secret: string, now = Date.now()): string | null {
  const [payload = "", signature = "", extra] = token.split(".");
  const expected = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (extra !== undefined || given.length !== expected.length) return null;
  if (!timingSafeEqual(given, expected)) return null;
  // Signed here, so written by makeToken.
  const { sub, exp } = JSON.parse(Buffer.from(payload, "base64url").toString()) as {
    sub: string;
    exp: number;
  };
  return exp > now ? sub : null;
}
