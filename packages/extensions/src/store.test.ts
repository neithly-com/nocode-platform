import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { FIXTURE_EXTENSIONS } from "./fixtures";
import { APP_KINDS } from "./index";
import { ExtensionStore, SOURCE_FILE } from "./store";

const guest = (id: string) => ({
  id,
  name: id,
  version: "1.0.0",
  type: "app-kind",
  appKind: {
    family: "api",
    language: "python",
    capabilities: ["admin"],
    run: { built: ".venv/pyvenv.cfg", start: ["uv", "run", "python", "-m", "app"] },
  },
});

const source = {
  repository: "alice/extensions",
  folder: "django",
  ref: "v1.0.0",
  commit: "a".repeat(40),
  installedAt: "2026-12-20T00:00:00.000Z",
};

function temporary() {
  const dir = mkdtempSync(join(tmpdir(), "extensions-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes an extension folder: its manifest, its source if given, a model if asked. */
function write(
  dir: string,
  folder: string,
  manifest: unknown,
  options: { source?: unknown; model?: boolean } = {},
) {
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(
    join(dir, folder, "extension.json"),
    typeof manifest === "string" ? manifest : JSON.stringify(manifest),
  );
  if (options.source) writeFileSync(join(dir, folder, SOURCE_FILE), JSON.stringify(options.source));
  if (options.model) mkdirSync(join(dir, folder, "model"));
}

describe("the extensions of an instance", () => {
  it("knows only the built-in kinds when none is imported", () => {
    expect(new ExtensionStore(join(temporary(), "none")).read()).toEqual({
      kinds: APP_KINDS,
      extensions: [],
    });
  });

  it("adds those imported after the built-in ones, with their source, and a model only where there is one", () => {
    const installed = temporary();
    write(installed, "django", guest("django"), { source, model: true });
    write(installed, "go", guest("go"), { source: { ...source, folder: "go" } });
    const store = new ExtensionStore(installed);

    expect(store.read().kinds.map((kind) => kind.id)).toEqual(["nestjs", "vite", "django", "go"]);
    expect(store.find("alice--django")?.source).toEqual(source);
    expect(store.find("alice--django")?.model).toBe(join(installed, "django", "model"));
    expect(store.find("alice--go")?.model).toBeUndefined();
    // A kind is named by its own id, the extension's name without its owner.
    expect(store.findKind("django")?.extension.key).toBe("alice--django");
    expect(store.findKind("alice--django")).toBeUndefined();
  });

  // Imported before extensions were known by their owner: its folder keeps its name alone.
  it("reads the folder the tests of the servers use, Example Python with its model", () => {
    const store = new ExtensionStore(FIXTURE_EXTENSIONS);
    expect(store.read().kinds.map((kind) => kind.id)).toEqual(["nestjs", "vite", "example-python"]);
    expect(store.find("neithly-com--example-python")?.model).toBeDefined();
  });

  // The API imports, the executor runs: neither restarts for it.
  it("reads again once an extension is added or removed", () => {
    const installed = temporary();
    const store = new ExtensionStore(installed);
    expect(store.read().kinds).toEqual(APP_KINDS);

    const ready = temporary();
    write(ready, "django", guest("django"), { source });
    renameSync(join(ready, "django"), join(installed, "django"));
    expect(store.find("alice--django")).toBeDefined();

    rmSync(join(installed, "django"), { recursive: true });
    expect(store.find("alice--django")).toBeUndefined();
  });

  it("leaves out, and says, an extension that does not parse, is invalid, takes a known id or has no valid source", () => {
    const installed = temporary();
    write(installed, "broken", "{", { source });
    write(installed, "invalid", { id: "Bad Id" }, { source });
    write(installed, "builtin", guest("nestjs"), { source });
    write(installed, "nosource", guest("go"));
    write(installed, "badsource", guest("rails"), { source: { repository: "alice/x" } });
    // A folder being copied in, or put aside, is no extension.
    write(installed, ".a1b2", guest("hidden"), { source });
    const said: string[] = [];
    const store = new ExtensionStore(installed, (line) => said.push(line));

    expect(store.read().kinds).toEqual(APP_KINDS);
    expect(said).toHaveLength(5);
    expect(said.find((line) => line.includes("builtin"))).toContain("known already");
    expect(said.find((line) => line.includes("badsource"))).toContain(".source.json: folder: ");
  });
});

describe("the manifests of the extensions of an instance", () => {
  it("reads a manifest 1 and a manifest 2 side by side, each found by its owner and its name", () => {
    const installed = temporary();
    write(installed, "django", guest("django"), { source });
    const { type: _type, ...go } = guest("neithly-com/go");
    write(
      installed,
      "neithly-com--go",
      { ...go, manifest: 2, kind: "app-kind" },
      { source: { ...source, repository: "neithly-com/extensions" } },
    );
    const store = new ExtensionStore(installed);

    expect(store.read().kinds.map((kind) => kind.id)).toEqual(["nestjs", "vite", "django", "go"]);
    expect(store.find("neithly-com--go")?.extension.id).toBe("neithly-com/go");
    // A manifest 1 says no owner: its key takes that of its repository.
    expect(store.find("alice--django")?.extension.kind).toBe("app-kind");
    expect(store.find("go")).toBeUndefined();
  });

  it("keeps two modules of one name from two owners apart, but one kind per name", () => {
    const installed = temporary();
    const module = (id: string) => ({
      manifest: 2,
      kind: "module",
      id,
      name: "Basic Auth",
      version: "1.0.0",
      targets: ["nestjs"],
    });
    write(installed, "alice--basic-auth", module("alice/basic-auth"), { source });
    write(installed, "bob--basic-auth", module("bob/basic-auth"), {
      source: { ...source, repository: "bob/extensions" },
    });
    const { type: _type, ...go } = guest("bob/django");
    write(
      installed,
      "bob--django",
      { ...go, manifest: 2, kind: "app-kind" },
      {
        source: { ...source, repository: "bob/extensions" },
      },
    );
    write(installed, "django", guest("django"), { source });
    const said: string[] = [];
    const store = new ExtensionStore(installed, (line) => said.push(line));

    expect(store.read().extensions.map((each) => each.extension.key)).toEqual([
      "alice--basic-auth",
      "bob--basic-auth",
      "bob--django",
    ]);
    expect(said).toEqual([expect.stringContaining("a kind django is known already")]);
  });
});
