import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// The cost OWASP asks of scrypt at least. Written in no hash: change it before the first account.
const COST = { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, 64, COST, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  );

/** What to keep in place of a password: its salt and its hash. */
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `${salt.toString("base64url")}.${key.toString("base64url")}`;
}

/** Whether `password` is the one of `stored`, in a time that does not say where they differ. */
export async function verifyPassword(password: string, stored: string) {
  const [salt = "", hash = ""] = stored.split(".");
  const expected = Buffer.from(hash, "base64url");
  const key = await derive(password, Buffer.from(salt, "base64url"));
  return key.length === expected.length && timingSafeEqual(key, expected);
}
