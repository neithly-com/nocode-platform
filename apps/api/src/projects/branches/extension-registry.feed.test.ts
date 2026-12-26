import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiEnv } from "#src/env";
import { ExtensionRegistryFeed } from "#src/projects/branches/extension-registry.feed";

// A key made here: the real one is the owner's (ADR 0090).
const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as unknown as {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
};
const b64 = (data: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data)));
const publicKey = b64(await crypto.subtle.exportKey("raw", pair.publicKey));
const signed = async (sequence: number, key = pair.privateKey) => {
  const payload = JSON.stringify({
    sequence,
    validUntil: "2999-01-01T00:00:00.000Z",
    extensions: {},
  });
  const signature = b64(
    await crypto.subtle.sign("Ed25519", key, new TextEncoder().encode(payload)),
  );
  return JSON.stringify({ payload, signature });
};

describe("the signed registry, read from the site of the owner", () => {
  let dir: string;
  let kept: string;
  let answer: () => Response | Promise<never>;
  const feed = (extra: Record<string, unknown> = {}) =>
    new ExtensionRegistryFeed(
      {
        EXTENSION_REGISTRY_KEY: publicKey,
        EXTENSION_REGISTRY_URL: "https://registry.example/registry.json",
        EXTENSIONS_DIR: join(dir, "extensions"),
        ...extra,
      } as unknown as ApiEnv,
      (async () => answer()) as unknown as typeof fetch,
    );

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "feed-"));
    kept = join(dir, "extension-registry.json");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("keeps a registry whose signature checks out", async () => {
    const text = await signed(3);
    answer = () => new Response(text);
    await feed().refresh();
    expect(await readFile(kept, "utf8")).toBe(text);
  });

  it("replaces the kept copy by a newer one", async () => {
    await writeFile(kept, await signed(3));
    const text = await signed(4);
    answer = () => new Response(text);
    await feed().refresh();
    expect(await readFile(kept, "utf8")).toBe(text);
  });

  it("refuses a copy with a false signature and keeps the last one", async () => {
    const good = await signed(3);
    await writeFile(kept, good);
    const other = (await crypto.subtle.generateKey("Ed25519", true, ["sign"])) as unknown as {
      privateKey: CryptoKey;
    };
    const forged = await signed(9, other.privateKey);
    answer = () => new Response(forged);
    await feed().refresh();
    expect(await readFile(kept, "utf8")).toBe(good);
  });

  it("refuses a replayed copy, of a lower or equal sequence", async () => {
    const current = await signed(5);
    await writeFile(kept, current);
    const old = await signed(2);
    answer = () => new Response(old);
    await feed().refresh();
    expect(await readFile(kept, "utf8")).toBe(current);
  });

  it("keeps the kept copy when the sequence read is equal to it", async () => {
    const current = await signed(5);
    await writeFile(kept, current);
    // Same sequence, other validity: a second signature of number 5 is not news.
    const payload = JSON.stringify({
      sequence: 5,
      validUntil: "2998-01-01T00:00:00.000Z",
      extensions: {},
    });
    const signature = b64(
      await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(payload)),
    );
    answer = () => new Response(JSON.stringify({ payload, signature }));
    await feed().refresh();
    expect(await readFile(kept, "utf8")).toBe(current);
  });

  it("refuses a body over the limit", async () => {
    const current = await signed(5);
    await writeFile(kept, current);
    answer = () => new Response("x".repeat(1024 * 1024 + 1));
    await feed().refresh();
    expect(await readFile(kept, "utf8")).toBe(current);
  });

  it("keeps the last copy when the site does not answer or has nothing yet", async () => {
    const current = await signed(5);
    await writeFile(kept, current);
    answer = () => Promise.reject(new Error("offline"));
    await feed().refresh();
    answer = () => new Response("not found", { status: 404 });
    await feed().refresh();
    expect(await readFile(kept, "utf8")).toBe(current);
  });

  it("says once, quietly, that nothing is published yet", async () => {
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    answer = () => new Response("not found", { status: 404 });
    const held = feed();
    await held.refresh();
    await held.refresh();
    expect(log).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    log.mockRestore();
    warn.mockRestore();
  });

  it("starts from the copy that comes with the image when it has none", async () => {
    const bundled = join(dir, "bundled.json");
    const text = await signed(1);
    await writeFile(bundled, text);
    answer = () => Promise.reject(new Error("offline"));
    await feed({ EXTENSION_REGISTRY_BUNDLED: bundled }).refresh();
    expect(await readFile(kept, "utf8")).toBe(text);
  });

  it("reads nothing from the network when told `off`", async () => {
    answer = () => {
      throw new Error("should not be called");
    };
    await feed({ EXTENSION_REGISTRY_URL: "off" }).refresh();
    await expect(readFile(kept, "utf8")).rejects.toThrow(/ENOENT/);
  });
});
