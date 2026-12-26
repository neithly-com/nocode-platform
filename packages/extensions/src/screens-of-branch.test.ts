import { describe, expect, it } from "vitest";

import { LOCK_FILE } from "./lock";
import { screensOfBranch } from "./screens-of-branch";
import { verifyRegistry } from "./signature";

const generate = async () =>
  (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as unknown as {
    publicKey: CryptoKey;
    privateKey: CryptoKey;
  };
const b64 = (data: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data)));
const hex = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const SCREEN = JSON.stringify({
  ui: 1,
  id: "hello",
  title: "Hello",
  at: "ui.project-page@1",
  body: [{ type: "text", text: "Hello" }],
});
const LOCK = JSON.stringify({
  version: 1,
  extensions: {
    hello: {
      id: "neithly/hello",
      version: "1.0.0",
      settings: {},
      plan: "p",
      apps: [],
      source: { repository: "r", folder: "f", commit: "c" },
      files: [],
      tables: [],
      env: [],
      routes: [],
      providers: [],
      nodes: [],
      overrides: {},
    },
  },
});

async function verdictFor(screens: Record<string, string>, now = "2026-12-24T00:00:00Z") {
  const pair = await generate();
  const payload = JSON.stringify({
    sequence: 1,
    validUntil: "2099-01-01T00:00:00.000Z",
    extensions: {
      hello: {
        versions: {
          "1.0.0": {
            archive: "0".repeat(64),
            screens: Object.fromEntries(
              await Promise.all(Object.entries(screens).map(async ([k, v]) => [k, await hex(v)])),
            ),
          },
        },
      },
    },
  });
  const signature = b64(
    await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(payload)),
  );
  const result = await verifyRegistry({
    payload,
    signature,
    publicKey: b64(await crypto.subtle.exportKey("raw", pair.publicKey)),
    lastSequence: 0,
    now: new Date(now),
  });
  if (!result.ok) throw new Error(result.reason);
  return result;
}

const files = (screen: string) => ({
  [LOCK_FILE]: LOCK,
  "packages/hello/main.screen.json": screen,
});
const reading = (all: Record<string, string>) => async (path: string) => all[path];

describe("screensOfBranch", () => {
  it("draws the screens of an official extension, read from the changes", async () => {
    const all = files(SCREEN);
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: await verdictFor({ "main.screen.json": SCREEN }),
      mode: "official",
    });
    expect(result.screens.map((each) => each.extension)).toEqual(["hello"]);
    expect(result.hidden).toEqual([]);
  });

  it("keeps what the registry listed once it is past its date, says so, and accepts nothing new", async () => {
    const all = { ...files(SCREEN), "packages/other/main.screen.json": SCREEN };
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      // The registry is valid until 2099; this read happens after.
      verdict: await verdictFor({ "main.screen.json": SCREEN }, "2100-01-01T00:00:00Z"),
      mode: "official",
    });
    expect(result.stale).toBe(true);
    expect(result.screens.map((each) => each.extension)).toEqual(["hello"]);
    expect(result.hidden.map((each) => each.extension)).toEqual(["other"]);
  });

  it("lists the screens of a branch holding a folder named like a member of Object", async () => {
    const all = {
      ...files(SCREEN),
      "packages/constructor/main.screen.json": SCREEN,
      "packages/__proto__/main.screen.json": SCREEN,
      "packages/toString/main.screen.json": SCREEN,
    };
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: await verdictFor({ "main.screen.json": SCREEN }),
      mode: "official",
    });
    // The honest extension is still drawn; the others are hidden as unknown, nothing throws.
    expect(result.screens.map((each) => each.extension)).toEqual(["hello"]);
    expect(result.hidden.map((each) => each.reason)).toEqual(["unknown", "unknown", "unknown"]);
  });

  it("reads the language files with the screens, and signs them with the screens", async () => {
    const keyed = JSON.stringify({ ...JSON.parse(SCREEN), title: { key: "title" } });
    const en = JSON.stringify({ title: "Hello" });
    const all = {
      ...files(keyed),
      "packages/hello/locales/en.json": en,
    };
    const signed = { "main.screen.json": keyed, "locales/en.json": en };
    const run = async (read: Record<string, string>) =>
      screensOfBranch({
        paths: Object.keys(read),
        read: reading(read),
        verdict: await verdictFor(signed),
        mode: "official",
      });
    const result = await run(all);
    expect(result.locales).toEqual([{ extension: "hello", messages: { en: { title: "Hello" } } }]);
    expect(result.problems).toEqual([]);
    // A text edited by hand is not what was signed: the extension is hidden, like an edited screen.
    const edited = await run({ ...all, "packages/hello/locales/en.json": '{"title":"Hacked"}' });
    expect(edited.hidden).toEqual([{ extension: "hello", reason: "modified", version: "1.0.0" }]);
  });

  it("reads the texts of an extension that has no screen, official or not, and hides nothing", async () => {
    const all = {
      [LOCK_FILE]: LOCK,
      "packages/other/locales/en.json": JSON.stringify({ "removal.warning": "Rights close." }),
      "packages/other/locales/fr.json": "not json",
    };
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: await verdictFor({}),
      mode: "official",
    });
    expect(result.hidden).toEqual([]);
    expect(result.screens).toEqual([]);
    expect(result.locales).toEqual([
      { extension: "other", messages: { en: { "removal.warning": "Rights close." } } },
    ]);
    // A language file that cannot be read is a problem of that extension's file, said by its path.
    expect(result.problems.map((problem) => problem.file)).toEqual([
      "packages/other/locales/fr.json",
    ]);
  });

  it("reads the documents an extension declares, and names a wrong declaration", async () => {
    const declaration = JSON.stringify({ id: "rules", file: "rules.json", default: {} });
    const all = {
      ...files(SCREEN),
      "packages/hello/documents/rules.document.json": declaration,
      "packages/hello/documents/bad.document.json":
        '{ "id": "x", "file": "../a.json", "default": 1 }',
    };
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: null,
      mode: "all",
    });
    expect(result.documents).toEqual([
      {
        extension: "hello",
        declarations: [
          { id: "rules", file: "rules.json", default: {}, maxBytes: 100000, shared: false },
        ],
      },
    ]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]?.file).toBe("packages/hello/documents/bad.document.json");
    expect(result.problems[0]?.message).toMatch(/^line 1: file:/);
  });

  it("reports a key with no English text", async () => {
    const keyed = JSON.stringify({ ...JSON.parse(SCREEN), title: { key: "title" } });
    const all = files(keyed);
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: null,
      mode: "all",
    });
    expect(result.problems).toEqual([
      { file: "packages/hello/locales/en.json", message: 'The key "title" has no text in en' },
    ]);
  });

  it("hides an official screen edited after it was signed, and says why", async () => {
    const all = files(SCREEN.replace("Hello", "Hacked"));
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: await verdictFor({ "main.screen.json": SCREEN }),
      mode: "official",
    });
    expect(result.screens).toEqual([]);
    expect(result.hidden).toEqual([{ extension: "hello", reason: "modified", version: "1.0.0" }]);
  });

  it("does not trust an `official` flag written in the project", async () => {
    const all = { ...files(SCREEN), "packages/hello/extension.json": '{"official":true}' };
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: await verdictFor({}),
      mode: "official",
    });
    expect(result.hidden).toEqual([{ extension: "hello", reason: "extra_file", version: "1.0.0" }]);
  });

  it("hides everything when the instance has no registry", async () => {
    const all = files(SCREEN);
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: null,
      mode: "official",
    });
    expect(result.hidden).toEqual([
      { extension: "hello", reason: "no_registry", version: "1.0.0" },
    ]);
  });

  it("draws a third party only when the instance opened that door", async () => {
    const all = files(SCREEN);
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: null,
      mode: "all",
    });
    expect(result.screens).toHaveLength(1);
  });

  it("reports an invalid screen instead of drawing it half", async () => {
    const all = files('{"ui":1}');
    const result = await screensOfBranch({
      paths: Object.keys(all),
      read: reading(all),
      verdict: null,
      mode: "all",
    });
    expect(result.screens).toEqual([]);
    expect(result.problems[0]?.file).toBe("packages/hello/main.screen.json");
  });

  it("ignores a screen file of a path that is not a package", async () => {
    const result = await screensOfBranch({
      paths: ["src/x.screen.json"],
      read: async () => SCREEN,
      verdict: null,
      mode: "all",
    });
    expect(result).toMatchObject({ screens: [], hidden: [], problems: [] });
  });
});
