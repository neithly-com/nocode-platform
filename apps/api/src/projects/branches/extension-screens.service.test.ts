import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiEnv } from "#src/env";
import { ExtensionScreensService } from "#src/projects/branches/extension-screens.service";

// A key made here: the real one is the owner's (ADR 0090).
const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as unknown as {
  publicKey: CryptoKey;
  privateKey: CryptoKey;
};
const b64 = (data: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data)));
const publicKey = b64(await crypto.subtle.exportKey("raw", pair.publicKey));
const sign = async (payload: string) =>
  b64(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(payload)));
const SCREEN_HASH = "a".repeat(64);

const registry = (sequence: number, validUntil: string) =>
  JSON.stringify({
    sequence,
    validUntil,
    extensions: {
      permissions: {
        versions: {
          "1.0.0": { archive: "0".repeat(64), screens: { "a.screen.json": SCREEN_HASH } },
        },
      },
    },
  });

describe("the registry of official extensions, as the service holds it", () => {
  let dir: string;
  let file: string;
  const service = () =>
    new ExtensionScreensService(
      {
        EXTENSION_REGISTRY_FILE: file,
        EXTENSION_REGISTRY_KEY: publicKey,
        EXTENSIONS_DIR: join(dir, "extensions"),
        EXTENSION_SCREENS: "official",
      } as unknown as ApiEnv,
      {} as never,
      {} as never,
    );
  const put = async (payload: string) =>
    writeFile(file, JSON.stringify({ payload, signature: await sign(payload) }));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "registry-"));
    file = join(dir, "registry.json");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("vouches for a listed version of a registry in date", async () => {
    await put(registry(3, "2999-01-01T00:00:00.000Z"));
    expect(await service().officialFiles("permissions", "1.0.0")).toEqual({
      "a.screen.json": SCREEN_HASH,
    });
  });

  it("vouches for nothing new once the registry is past its date", async () => {
    // A restored screen is a new vouching: it waits for a fresh registry.
    await put(registry(3, "2020-01-01T00:00:00.000Z"));
    expect(await service().officialFiles("permissions", "1.0.0")).toBeUndefined();
  });

  it("does not let an old registry come back after a restart", async () => {
    await put(registry(7, "2999-01-01T00:00:00.000Z"));
    expect(await service().officialFiles("permissions", "1.0.0")).toBeDefined();
    expect((await readFile(join(dir, "extension-registry-sequence"), "utf8")).trim()).toBe("7");
    // The file is put back to an older, signed registry, and the process starts again.
    await put(registry(4, "2999-01-01T00:00:00.000Z"));
    expect(await service().officialFiles("permissions", "1.0.0")).toBeUndefined();
    // The same sequence, or a newer one, is still accepted.
    await put(registry(7, "2999-01-01T00:00:00.000Z"));
    expect(await service().officialFiles("permissions", "1.0.0")).toBeDefined();
  });

  it("vouches for nothing while the kept sequence cannot be read", async () => {
    await put(registry(3, "2999-01-01T00:00:00.000Z"));
    await writeFile(join(dir, "extension-registry-sequence"), "not a number");
    expect(await service().officialFiles("permissions", "1.0.0")).toBeUndefined();
    // Put right, the registry is vouched for again.
    await writeFile(join(dir, "extension-registry-sequence"), "2");
    expect(await service().officialFiles("permissions", "1.0.0")).toBeDefined();
  });

  it("says once, quietly, that no registry is held yet, and still warns of a real failure", async () => {
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const held = service();
    // No file yet: before the first signature, which is no fault.
    expect(await held.officialFiles("permissions", "1.0.0")).toBeUndefined();
    expect(await held.officialFiles("permissions", "1.0.0")).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    // A file that is not a registry is a real failure: a warning on each read.
    await writeFile(file, "not json");
    expect(await held.officialFiles("permissions", "1.0.0")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    log.mockRestore();
    warn.mockRestore();
  });

  it("finds nothing for an extension or a version named like a member of Object", async () => {
    await put(registry(3, "2999-01-01T00:00:00.000Z"));
    const held = service();
    for (const name of ["constructor", "__proto__", "toString"]) {
      expect(await held.officialFiles(name, "1.0.0")).toBeUndefined();
      expect(await held.officialFiles("permissions", name)).toBeUndefined();
    }
  });
});
