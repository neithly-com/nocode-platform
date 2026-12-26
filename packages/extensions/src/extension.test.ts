import { describe, expect, it } from "vitest";

import {
  extensionSchema,
  issuesOf,
  keyOf,
  kindOfExtension,
  MAX_PLANS,
  ownedBy,
  toolAccepts,
  toolEngine,
} from "./extension";

/** An extension of type app-kind, valid, that the tests change one field of. */
const django = {
  id: "django",
  name: "Django",
  version: "1.0.0",
  type: "app-kind",
  appKind: {
    family: "api",
    language: "python",
    capabilities: ["admin"],
    run: { built: ".venv/pyvenv.cfg", start: ["uv", "run", "python", "manage.py", "runserver"] },
  },
};

describe("an extension", () => {
  it("of type app-kind brings a kind named and labelled as it says", () => {
    expect(kindOfExtension(extensionSchema.parse(django))).toEqual({
      id: "django",
      label: "Django",
      family: "api",
      language: "python",
      capabilities: ["admin"],
      run: django.appKind.run,
    });
  });

  it("is refused, with where and why, when its type is unknown, its id malformed, or an API neither serves the admin API nor runs", () => {
    for (const manifest of [
      { ...django, type: "theme" },
      { ...django, id: "Django App" },
      { ...django, appKind: { ...django.appKind, capabilities: [] } },
      { ...django, appKind: { ...django.appKind, run: undefined } },
    ]) {
      expect(extensionSchema.safeParse(manifest).success).toBe(false);
    }
    const noAdmin = extensionSchema.safeParse({
      ...django,
      appKind: { ...django.appKind, capabilities: [] },
    });
    expect(issuesOf(noAdmin.error!)).toBe(
      "appKind: An API serves the admin API: its capabilities list admin",
    );
  });

  it("of a site needs neither the admin API nor a way to run", () => {
    const astro = {
      ...django,
      id: "astro",
      name: "Astro",
      appKind: { family: "web", language: "typescript", capabilities: [] },
    };
    expect(extensionSchema.safeParse(astro).success).toBe(true);
  });
});

describe("the toolchain of an extension", () => {
  const uv = {
    name: "uv",
    version: "0.14.0",
    env: { UV_PYTHON_DOWNLOADS: "never" },
    downloads: {
      "linux-x64": {
        url: "https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz",
        sha256: "5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9",
        bin: "uv-x86_64-unknown-linux-gnu",
      },
    },
  };
  const withTool = (tool: unknown) => ({
    ...django,
    appKind: { ...django.appKind, toolchain: [tool] },
  });

  it("comes with the kind it brings", () => {
    expect(kindOfExtension(extensionSchema.parse(withTool(uv))).toolchain).toEqual([uv]);
  });

  // What the executor downloads and runs: checked, over https, unpacked where it says.
  it("refuses a download over http, without its SHA-256, or a folder out of its archive", () => {
    const download = uv.downloads["linux-x64"];
    for (const changed of [
      { ...download, url: "http://example.com/uv.tar.gz" },
      { ...download, sha256: "abc" },
      { ...download, bin: "../../bin" },
      { ...download, bin: "/usr/bin" },
    ]) {
      const tool = { ...uv, downloads: { "linux-x64": changed } };
      expect(extensionSchema.safeParse(withTool(tool)).success).toBe(false);
    }
  });

  it("refuses to set the PATH or HOME of the commands", () => {
    for (const name of ["PATH", "HOME"]) {
      expect(extensionSchema.safeParse(withTool({ ...uv, env: { [name]: "/x" } })).success).toBe(
        false,
      );
    }
  });
});

describe("the language server of an extension", () => {
  const server = {
    command: ["pyright-langserver", "--stdio"],
    languageId: "python",
    extensions: ["py"],
  };
  const withServer = (languageServer: unknown) => ({
    ...django,
    appKind: { ...django.appKind, languageServer },
  });

  it("comes with the kind it brings", () => {
    expect(kindOfExtension(extensionSchema.parse(withServer(server))).languageServer).toEqual(
      server,
    );
  });

  it("needs a command, files, and a folder that says it is built", () => {
    for (const manifest of [
      withServer({ ...server, command: [] }),
      withServer({ ...server, extensions: [] }),
      withServer({ ...server, extensions: [".py"] }),
      // A site Dev does not run: nothing says when its folder is built.
      {
        ...django,
        appKind: { family: "web", language: "python", capabilities: [], languageServer: server },
      },
    ]) {
      expect(extensionSchema.safeParse(manifest).success).toBe(false);
    }
  });
});

describe("a manifest 2", () => {
  const { type: _type, ...rest } = django;
  /** The same Django, in manifest 2. */
  const v2 = {
    ...rest,
    manifest: 2,
    kind: "app-kind",
    id: "neithly-com/django",
    description: "An API in Python, on Django.",
    license: "MIT",
    icon: "icon.png",
    docs: { readme: "README.md", locales: { fr: "README.fr.md" } },
    settings: {
      admin: { type: "boolean", default: true },
      timeout: { type: "number", env: "DJANGO_TIMEOUT", default: 30 },
    },
    permissions: { env: ["DJANGO_TIMEOUT"], network: ["pypi.org"] },
  };

  it("is read as it is, with the slug its folder and its kind take", () => {
    const read = extensionSchema.parse(v2);
    expect(read).toMatchObject({
      manifest: 2,
      kind: "app-kind",
      id: "neithly-com/django",
      slug: "django",
    });
    expect(kindOfExtension(read).id).toBe("django");
  });

  it("is what a manifest 1 becomes, its short id kept", () => {
    expect(extensionSchema.parse(django)).toMatchObject({
      manifest: 2,
      kind: "app-kind",
      id: "django",
      slug: "django",
    });
  });

  it("refuses a manifest newer than the tool reads, saying so", () => {
    const read = extensionSchema.safeParse({ ...v2, manifest: 3 });
    expect(read.success).toBe(false);
    expect(issuesOf(read.error!)).toMatch(
      /^manifest: Manifest 3 needs a newer version of the tool/,
    );
  });

  it("refuses the key `dependencies`, which no version of the tool read (E8)", () => {
    const read = extensionSchema.safeParse({
      ...v2,
      dependencies: { "neithly-com/basic-auth": "^1" },
    });
    expect(read.success).toBe(false);
    expect(issuesOf(read.error!)).toMatch(
      /^dependencies: Say what the extension needs with `requires`/,
    );
  });

  it("refuses an id without its owner, a version that is not SemVer, and files out of its folder", () => {
    for (const manifest of [
      { ...v2, id: "django" },
      { ...v2, version: "1.0" },
      { ...v2, icon: "../icon.png" },
      { ...v2, docs: { readme: "/etc/passwd" } },
      { ...v2, homepage: "http://example.com" },
      { ...v2, kind: "theme" },
    ]) {
      expect(extensionSchema.safeParse(manifest).success).toBe(false);
    }
  });

  it("refuses a variable without the prefix of the extension, and a default outside the options", () => {
    const unprefixed = extensionSchema.safeParse({
      ...v2,
      settings: { timeout: { type: "number", env: "TIMEOUT" } },
    });
    expect(issuesOf(unprefixed.error!)).toBe(
      "settings.timeout.env: A variable of the extension starts with DJANGO_",
    );
    const choice = { type: "choice", options: ["token", "cookie"], default: "jwt" };
    expect(extensionSchema.safeParse({ ...v2, settings: { session: choice } }).success).toBe(false);
  });

  it(`takes up to ${MAX_PLANS} combinations of booleans and choices, not more`, () => {
    const booleans = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`flag${index}`, { type: "boolean" }]),
      );
    expect(extensionSchema.safeParse({ ...v2, settings: booleans(5) }).success).toBe(true);
    const tooMany = extensionSchema.safeParse({ ...v2, settings: booleans(6) });
    expect(issuesOf(tooMany.error!)).toMatch(/^settings: At most 32 combinations/);
    // A secret or a string is a variable: it makes no plan.
    const withVariables = {
      ...booleans(5),
      key: { type: "secret", env: "DJANGO_KEY", generate: 32 },
      name: { type: "string", env: "DJANGO_NAME" },
    };
    expect(extensionSchema.safeParse({ ...v2, settings: withVariables }).success).toBe(true);
  });
});

describe("what an extension is known by", () => {
  it("is its owner and its name, the owner in lowercase; a manifest 1 takes the owner of its repository", () => {
    expect(keyOf("Neithly-com", "neithly-com/basic-auth")).toBe("neithly-com--basic-auth");
    const old = extensionSchema.parse(django);
    expect(old).toMatchObject({ slug: "django", key: "django" });
    expect(ownedBy(old, "alice/extensions")).toMatchObject({
      slug: "django",
      key: "alice--django",
    });
  });

  it("keeps the owner of the id when the repository has moved to another account", () => {
    const moved = extensionSchema.parse({
      manifest: 2,
      kind: "module",
      id: "Alice/basic-auth",
      name: "Basic Auth",
      version: "1.0.0",
      targets: ["nestjs"],
    });
    expect(ownedBy(moved, "acme/basic-auth").key).toBe("alice--basic-auth");
  });
});

describe("the version of the tool an extension needs", () => {
  const manifest = (nocode: string) => ({
    manifest: 2,
    kind: "module",
    id: "alice/basic-auth",
    name: "Basic Auth",
    version: "1.0.0",
    targets: ["nestjs"],
    engines: { "neithly-studio": nocode },
  });

  it("is written as the oldest date of the tool", () => {
    expect(extensionSchema.safeParse(manifest(">=2026.12.20")).success).toBe(true);
    expect(extensionSchema.safeParse(manifest(">= v2026.12.20")).success).toBe(true);
    const wrong = extensionSchema.safeParse(manifest("^1.0.0"));
    expect(wrong.success).toBe(false);
    expect(issuesOf(wrong.error!)).toContain(
      "engines.neithly-studio: A version of the tool, as >=YYYY.MM.DD",
    );
  });

  it("is compared as a date, and a tool of no version (built from its source) takes all", () => {
    expect(toolAccepts(">=2026.12.20", "v2026.12.20")).toBe(true);
    expect(toolAccepts(">=2026.12.20", "2027.01.02")).toBe(true);
    expect(toolAccepts(">=2026.12.20", "v2026.12.19")).toBe(false);
    expect(toolAccepts(">=2026.12.20", "v2026.09.30")).toBe(false);
    expect(toolAccepts(">=2026.12.20", null)).toBe(true);
    expect(toolAccepts(undefined, "v2026.01.01")).toBe(true);
  });
});

describe("the version of the tool an extension asks for", () => {
  it("is read under the key of before the rename, the new one first", () => {
    const OLD_engines = { nocode: ">=2026.12.01" };
    expect(toolEngine(OLD_engines)).toBe(">=2026.12.01");
    expect(toolEngine({ ...OLD_engines, "neithly-studio": ">=2027.01.01" })).toBe(">=2027.01.01");
    expect(toolEngine(undefined)).toBeUndefined();
  });
});

describe("the manifest of an extension with screens", () => {
  it("reads the version of the screen vocabulary and where the screens plug in", () => {
    const module = {
      manifest: 2,
      kind: "module",
      id: "neithly-com/screens",
      name: "Screens",
      version: "1.0.0",
      targets: ["nestjs"],
    };
    const good = {
      ...module,
      engines: { ui: "1" },
      permissions: { screens: ["ui.project-page@1", "permissions#matrix.column@1"] },
    };
    expect(extensionSchema.safeParse(good).success).toBe(true);
    const bad = { ...module, permissions: { screens: ["Matrix column"] } };
    expect(extensionSchema.safeParse(bad).success).toBe(false);
  });
});
