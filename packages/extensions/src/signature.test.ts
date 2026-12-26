import { describe, expect, it } from "vitest";

import { isOfficial, verifyRegistry } from "./signature";

// A test key made here: the real key is the owner's and is never in the code (ADR 0090).
const generate = async () =>
  (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as unknown as {
    publicKey: CryptoKey;
    privateKey: CryptoKey;
  };
const pair = await generate();
const b64 = (data: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data)));
const publicKey = b64(await crypto.subtle.exportKey("raw", pair.publicKey));
const sign = async (payload: string) =>
  b64(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(payload)));
const hex = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const SCREEN = '{"ui":1}';
const body = async (extra: object = {}) =>
  JSON.stringify({
    sequence: 5,
    validUntil: "2027-06-01T00:00:00.000Z",
    extensions: {
      permissions: {
        versions: {
          "1.0.0": { archive: "0".repeat(64), screens: { "a.screen.json": await hex(SCREEN) } },
        },
      },
    },
    ...extra,
  });
const now = new Date("2026-12-24T00:00:00Z");

async function verdict(payload: string, lastSequence = 0, at = now) {
  const result = await verifyRegistry({
    payload,
    signature: await sign(payload),
    publicKey,
    lastSequence,
    now: at,
  });
  if (!result.ok) throw new Error(result.reason);
  return result;
}

describe("verifyRegistry", () => {
  it("accepts a registry signed by the key", async () => {
    expect((await verdict(await body())).stale).toBe(false);
  });

  it("reads the repository and its number beside an extension, and a list without them as well", async () => {
    const withRepository = JSON.stringify({
      sequence: 5,
      validUntil: "2027-06-01T00:00:00.000Z",
      extensions: {
        permissions: {
          repository: "neithly-com/neithly-studio-extensions",
          repositoryId: 1503860221,
          versions: {},
        },
      },
    });
    const kept = await verdict(withRepository);
    expect(kept.ok && kept.registry.extensions.permissions).toMatchObject({
      repository: "neithly-com/neithly-studio-extensions",
      repositoryId: 1503860221,
    });
    expect((await verdict(await body())).ok).toBe(true);
    const wrong = JSON.stringify({
      sequence: 5,
      validUntil: "2027-06-01T00:00:00.000Z",
      extensions: { permissions: { repositoryId: -1, versions: {} } },
    });
    await expect(verdict(wrong)).rejects.toThrow("bad_format");
  });

  it("refuses a payload changed after it was signed", async () => {
    const payload = await body();
    const result = await verifyRegistry({
      payload: payload.replace('"sequence":5', '"sequence":9'),
      signature: await sign(payload),
      publicKey,
      lastSequence: 0,
      now,
    });
    expect(result).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("refuses a registry signed by another key", async () => {
    const other = await generate();
    const payload = await body();
    const signature = b64(
      await crypto.subtle.sign("Ed25519", other.privateKey, new TextEncoder().encode(payload)),
    );
    expect(await verifyRegistry({ payload, signature, publicKey, lastSequence: 0, now })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("refuses a registry older than one already seen", async () => {
    const payload = await body();
    expect(
      await verifyRegistry({
        payload,
        signature: await sign(payload),
        publicKey,
        lastSequence: 6,
        now,
      }),
    ).toEqual({ ok: false, reason: "replayed" });
  });

  it("refuses garbage as a key or a signature without throwing", async () => {
    expect(
      await verifyRegistry({
        payload: "{}",
        signature: "!!",
        publicKey: "!!",
        lastSequence: 0,
        now,
      }),
    ).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("flags an expired registry as stale", async () => {
    expect((await verdict(await body(), 0, new Date("2027-07-01T00:00:00Z"))).stale).toBe(true);
  });
});

describe("isOfficial", () => {
  const files = { "a.screen.json": SCREEN };

  it("accepts the files the registry signed", async () => {
    expect(await isOfficial(await verdict(await body()), "permissions", "1.0.0", files)).toEqual({
      official: true,
    });
  });

  it("refuses a screen modified after it was signed", async () => {
    const result = await isOfficial(await verdict(await body()), "permissions", "1.0.0", {
      "a.screen.json": '{"ui":1,"x":1}',
    });
    expect(result).toEqual({ official: false, reason: "modified" });
  });

  it("refuses a screen file the registry never listed", async () => {
    const result = await isOfficial(await verdict(await body()), "permissions", "1.0.0", {
      ...files,
      "b.screen.json": "{}",
    });
    expect(result).toEqual({ official: false, reason: "extra_file" });
  });

  it("refuses an extension or a version it does not list", async () => {
    const known = await verdict(await body());
    expect(await isOfficial(known, "other", "1.0.0", files)).toEqual({
      official: false,
      reason: "unknown",
    });
    expect(await isOfficial(known, "permissions", "2.0.0", files)).toEqual({
      official: false,
      reason: "unknown",
    });
  });

  it("takes a folder or a version named like a member of Object as unknown, never as a crash", async () => {
    const known = await verdict(await body());
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(await isOfficial(known, name, "1.0.0", files)).toEqual({
        official: false,
        reason: "unknown",
      });
      expect(await isOfficial(known, "permissions", name, files)).toEqual({
        official: false,
        reason: "unknown",
      });
      // A file named so is not one the registry signed.
      expect(await isOfficial(known, "permissions", "1.0.0", { ...files, [name]: "{}" })).toEqual({
        official: false,
        reason: "extra_file",
      });
    }
  });

  it("refuses a revoked extension even with the right hashes", async () => {
    const known = await verdict(await body({ revoked: ["permissions@1.0.0"] }));
    expect(await isOfficial(known, "permissions", "1.0.0", files)).toEqual({
      official: false,
      reason: "revoked",
    });
  });
});
