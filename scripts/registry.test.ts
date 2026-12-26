import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { makeKey, signRegistry } from "#scripts/registry";

import { verifyRegistry } from "../packages/extensions/src/signature";

const NOW = new Date("2026-12-24T00:00:00Z");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "registry-"));
  const folder = join(dir, "packages", "acme--rights");
  mkdirSync(join(folder, "locales"), { recursive: true });
  writeFileSync(join(folder, "rights.screen.json"), '{"ui":1}\n');
  writeFileSync(join(folder, "locales", "en.json"), '{"a":"b"}\n');
  writeFileSync(join(folder, "README.md"), "not signed\n");
  return { dir, folder, keyFile: join(dir, "private.key") };
}

describe("the registry script", () => {
  it("signs a registry the tool accepts with the public key it printed", async () => {
    const { folder, keyFile } = setup();
    const publicKey = await makeKey(keyFile);
    const signed = await signRegistry({
      keyFile,
      add: [`acme--rights@1.0.0=${folder}`],
      revoke: [],
      days: 90,
      now: NOW,
    });
    expect(signed.publicKey).toBe(publicKey);
    const verdict = await verifyRegistry({
      payload: signed.payload,
      signature: signed.signature,
      publicKey,
      lastSequence: 0,
      now: NOW,
    });
    if (!verdict.ok) throw new Error(verdict.reason);
    expect(verdict.registry.sequence).toBe(1);
    expect(verdict.stale).toBe(false);
    // Only the screen, document and language files are signed, by their path inside the package.
    expect(
      Object.keys(verdict.registry.extensions["acme--rights"]!.versions["1.0.0"]!.screens),
    ).toEqual(["locales/en.json", "rights.screen.json"]);
  });

  it("notes the repository of a listed extension and the number GitHub gives it, and keeps them on renewal", async () => {
    const { folder, keyFile } = setup();
    await makeKey(keyFile);
    const first = await signRegistry({
      keyFile,
      add: [`acme--rights@1.0.0=${folder}`],
      repository: ["acme--rights=acme/rights:1503860221"],
      revoke: [],
      days: 90,
      now: NOW,
    });
    const body = JSON.parse(first.payload).extensions["acme--rights"];
    expect(body).toMatchObject({ repository: "acme/rights", repositoryId: 1503860221 });
    const renewed = await signRegistry({
      keyFile,
      previous: first,
      add: [],
      revoke: [],
      days: 90,
      now: NOW,
    });
    expect(JSON.parse(renewed.payload).extensions["acme--rights"]).toMatchObject({
      repositoryId: 1503860221,
    });
    await expect(
      signRegistry({
        keyFile,
        add: [],
        repository: ["acme--rights=acme/rights"],
        revoke: [],
        days: 90,
        now: NOW,
      }),
    ).rejects.toThrow(/--repository wants/);
    await expect(
      signRegistry({
        keyFile,
        add: [],
        repository: ["acme--none=acme/none:5"],
        revoke: [],
        days: 90,
        now: NOW,
      }),
    ).rejects.toThrow(/no such extension/);
  });

  it("goes on from the previous registry: its extensions stay and its sequence goes up", async () => {
    const { folder, keyFile } = setup();
    await makeKey(keyFile);
    const first = await signRegistry({
      keyFile,
      add: [`acme--rights@1.0.0=${folder}`],
      revoke: [],
      days: 90,
      now: NOW,
    });
    const second = await signRegistry({
      keyFile,
      previous: first,
      add: [`acme--rights@1.1.0=${folder}`],
      revoke: ["acme--old"],
      days: 90,
      now: NOW,
    });
    const body = JSON.parse(second.payload) as {
      sequence: number;
      extensions: Record<string, { versions: object }>;
      revoked: string[];
    };
    expect(body.sequence).toBe(2);
    expect(Object.keys(body.extensions["acme--rights"]!.versions)).toEqual(["1.0.0", "1.1.0"]);
    expect(body.revoked).toEqual(["acme--old"]);
  });

  it("refuses a sequence that does not go past the previous one", async () => {
    const { folder, keyFile } = setup();
    await makeKey(keyFile);
    const first = await signRegistry({
      keyFile,
      add: [`acme--rights@1.0.0=${folder}`],
      revoke: [],
      days: 90,
      now: NOW,
    });
    await expect(
      signRegistry({
        keyFile,
        previous: first,
        add: [],
        revoke: [],
        days: 90,
        sequence: 1,
        now: NOW,
      }),
    ).rejects.toThrow(/does not go past/);
  });

  it("refuses a number of days or a sequence that is not a whole number", async () => {
    const { folder, keyFile } = setup();
    await makeKey(keyFile);
    const add = [`acme--rights@1.0.0=${folder}`];
    await expect(
      signRegistry({ keyFile, add, revoke: [], days: Number("abc"), now: NOW }),
    ).rejects.toThrow(/--days/);
    await expect(
      signRegistry({ keyFile, add, revoke: [], days: 90, sequence: Number("x"), now: NOW }),
    ).rejects.toThrow(/--sequence/);
  });

  it("never writes a key over another, and refuses a file that is not a key", async () => {
    const { dir, folder, keyFile } = setup();
    await makeKey(keyFile);
    await expect(makeKey(keyFile)).rejects.toThrow(/never written over/);
    writeFileSync(join(dir, "other.key"), "not a key");
    await expect(
      signRegistry({
        keyFile: join(dir, "other.key"),
        add: [`acme--rights@1.0.0=${folder}`],
        revoke: [],
        days: 90,
        now: NOW,
      }),
    ).rejects.toThrow(/does not hold a private key/);
    expect(readFileSync(keyFile, "utf8").trim().length).toBeGreaterThan(40);
  });

  it("refuses files with Windows line ends, which the tool would hash differently", async () => {
    const { folder, keyFile } = setup();
    await makeKey(keyFile);
    writeFileSync(join(folder, "rights.screen.json"), '{"ui":1}\r\n');
    await expect(
      signRegistry({
        keyFile,
        add: [`acme--rights@1.0.0=${folder}`],
        revoke: [],
        days: 90,
        now: NOW,
      }),
    ).rejects.toThrow(/Windows line ends/);
  });
});
