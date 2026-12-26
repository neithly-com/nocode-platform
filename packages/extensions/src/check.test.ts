import { describe, expect, it } from "vitest";

import { type BuildDefinition, buildPlans } from "./build";
import { checkExtension, pngSize } from "./check";

const definition: BuildDefinition = {
  id: "alice/hello",
  targets: ["nestjs"],
  settings: {
    shout: { type: "boolean", default: false },
    title: { type: "string", env: "HELLO_TITLE", default: "Hi" },
  },
  include: { "src/shout.route.ts": ({ settings }) => settings.shout === true },
};

const manifest = {
  manifest: 2,
  kind: "module",
  id: "alice/hello",
  name: "Hello",
  version: "1.0.0",
  description: "Says hello.",
  license: "MIT",
  icon: "assets/icon.png",
  banner: "assets/banner.png",
  targets: ["nestjs"],
  settings: {
    shout: { type: "boolean", default: false },
    title: { type: "string", env: "HELLO_TITLE", default: "Hi" },
  },
  permissions: {
    tables: ["hello_visits"],
    routes: ["GET /hello", "POST /hello/shout"],
    env: ["HELLO_TITLE"],
  },
};

const sources: Record<string, string> = {
  "README.md": "# Hello\n",
  "src/hello.route.ts": `export default defineRoute({ method: "GET", path: "/hello" });\n`,
  "src/shout.route.ts": `export default defineRoute({ method: "POST", path: "/hello/shout" });\n`,
  "src/visits.table.ts": `export const visits = snakeCase.table("hello_visits", {});\n`,
};

/** The sources with the plans their extension.ts builds. */
const withPlans = (files = sources) => ({
  ...files,
  ...Object.fromEntries(
    buildPlans(definition, files).plans.map(({ key, plan }) => [
      `plans/${key}.json`,
      JSON.stringify(plan),
    ]),
  ),
});

const images = {
  "assets/icon.png": { width: 256, height: 256 },
  "assets/banner.png": { width: 1280, height: 320 },
};

describe("the first level of checking an extension", () => {
  it("passes a module whose plans are those its extension.ts builds", () => {
    expect(checkExtension({ manifest, definition, files: withPlans(), images })).toEqual([]);
  });

  it("asks the changelog to explain each name gone since the version before (#1970)", () => {
    const files = withPlans();
    const table = (columns: string) =>
      `export const visits = snakeCase.table("hello_visits", {\n${columns}});\n`;
    const older = JSON.parse(files["plans/shout=false.json"]!);
    older.operations.push({ op: "env", name: "HELLO_GREETING", default: "Hi" });
    const previous = {
      version: "0.9.0",
      files: {
        ...files,
        "plans/shout=false.json": JSON.stringify(older),
        "src/visits.table.ts": table("  seenAt: text(),\n"),
      },
    };
    const run = (changelog?: string, path = "CHANGELOG.md") =>
      checkExtension({
        manifest: { ...manifest, docs: { changelog: path } },
        definition,
        files: changelog === undefined ? files : { ...files, [path]: changelog },
        images,
        previous,
      });
    expect(run()).toEqual([
      expect.stringContaining("the column hello_visits.seen_at of 0.9.0 is gone"),
      expect.stringContaining("the variable HELLO_GREETING of 0.9.0 is gone"),
    ]);
    // Under another version, it is not read by who updates to this one alone.
    expect(run("## 0.9.0\n\n- `seen_at` and HELLO_GREETING go soon.\n")).toHaveLength(2);
    const notes = "## 1.0.0\n\n- `seenAt` and HELLO_GREETING are removed.\n";
    expect(run(notes, "docs/CHANGES.md")).toEqual([]);
  });

  it("refuses relations that contradict each other (ADR 0091)", () => {
    const run = (relations: Record<string, unknown>) =>
      checkExtension({
        manifest: { ...manifest, ...relations },
        definition,
        files: withPlans(),
        images,
      });
    const reason = { en: "No.", fr: "Non." };
    expect(
      run({
        requires: [{ extension: "alice/other" }],
        conflicts: [{ extension: "alice/other", reason }],
      }),
    ).toContain("extension.json: alice/other is both required and declared incompatible");
    expect(
      run({ requires: [{ extension: "alice/other" }], integrates: [{ extension: "alice/other" }] }),
    ).toContain(
      "extension.json: alice/other is required and integrated: integrates is for what is optional",
    );
    expect(run({ provides: ["auth.user@1"], requires: [{ capability: "auth.user@1" }] })).toContain(
      "extension.json: it provides auth.user@1 and also requires it",
    );
    expect(run({ requires: [{ extension: "alice/other", range: "^1.0.0" }] })).toEqual([]);
  });

  it("refuses an extension that does not present itself, or with images of the wrong size", () => {
    const { description: _d, license: _l, icon: _i, ...bare } = manifest;
    expect(
      checkExtension({
        manifest: { ...bare, banner: "assets/banner.png" },
        definition,
        files: { ...withPlans(), "README.md": undefined as unknown as string },
        images: { "assets/banner.png": { width: 1280, height: 400 } },
      }),
    ).toEqual([
      "extension.json: no description",
      "extension.json: no license",
      "README.md: no README",
      "extension.json: no icon",
      "assets/banner.png: the banner is 1280 × 400, and should be 1280 × 320",
    ]);
    expect(checkExtension({ manifest, definition, files: withPlans(), images: {} })).toEqual([
      "assets/icon.png: the icon is not an image of the extension (SVG or PNG)",
      "assets/banner.png: the banner is not an image of the extension (PNG, JPEG or WebP)",
    ]);
  });

  it("accepts a maintenance block and refuses a malformed one, saying where", () => {
    const said = {
      status: "unmaintained",
      message: "Use Magic Link.",
      replacedBy: "bob/magic-link",
      since: "2026-12-03",
    };
    expect(
      checkExtension({
        manifest: { ...manifest, maintenance: said },
        definition,
        files: withPlans(),
        images,
      }),
    ).toEqual([]);
    const refused = checkExtension({
      manifest: { ...manifest, maintenance: { status: "gone", replacedBy: "Magic" } },
      definition,
      files: withPlans(),
      images,
    });
    expect(refused.join("\n")).toMatch(/maintenance/);
  });

  it("refuses plans that are missing or out of date, and what the permissions do not name", () => {
    const files = withPlans();
    delete files["plans/shout=false.json"];
    files["plans/shout=true.json"] = files["plans/shout=true.json"]!.replace("/hello/shout", "/x");
    expect(
      checkExtension({
        manifest: { ...manifest, permissions: { routes: ["GET /hello"] } },
        definition,
        files,
        images,
      }),
    ).toEqual([
      "plans/shout=false.json is missing: run neithly-studio extension build",
      "plans/shout=true.json is not what extension.ts builds: run neithly-studio extension build",
      "extension.json: permissions.tables does not name hello_visits, which plans/shout=true.json has",
      "extension.json: permissions.env does not name HELLO_TITLE, which plans/shout=true.json has",
      "extension.json: permissions.routes does not name POST /hello/shout, which plans/shout=true.json has",
    ]);
  });

  it("refuses a provider of a kind no application takes, before its author publishes it", () => {
    const files = withPlans({
      ...sources,
      "src/smtp.provider.ts": `export default defineProvider({ kind: "mail", name: "smtp" });\n`,
    });
    expect(checkExtension({ manifest, definition, files, images })).toEqual([
      "plans/shout=false.json: nestjs has no hook point for a provider of the kind mail",
      "plans/shout=true.json: nestjs has no hook point for a provider of the kind mail",
    ]);
  });

  it("asks an extension with a hook to say its point, and the version of the tool that has it", () => {
    const files = withPlans({
      ...sources,
      "src/audit.hook.ts": `export default defineHook({ at: "nestjs.imports@1", module: Audit });\n`,
    });
    const problems = (more: object) =>
      checkExtension({ manifest: { ...manifest, ...more }, definition, files, images });
    const permissions = { ...manifest.permissions, hooks: ["nestjs.imports@1"] };
    expect(problems({ permissions, engines: { nocode: ">=2026.12.23" } })).toEqual([]); // OLD_ key
    expect(problems({ engines: { "neithly-studio": ">=2027.01.04" } })).toEqual([
      "extension.json: permissions.hooks does not name nestjs.imports@1, which plans/shout=false.json has",
      "extension.json: permissions.hooks does not name nestjs.imports@1, which plans/shout=true.json has",
    ]);
    const tooOld =
      'extension.json: engines["neithly-studio"] has to be >=2026.12.23 or later, the first version with nestjs.imports@1';
    expect(problems({ permissions })).toEqual([tooOld]);
    expect(problems({ permissions, engines: { "neithly-studio": ">=2026.12.20" } })).toEqual([
      tooOld,
    ]);
  });

  it("refuses a manifest that is not one, and a module without extension.ts", () => {
    expect(checkExtension({ manifest: undefined, files: {}, images: {} })).toEqual([
      "extension.json is missing, or is not JSON",
    ]);
    expect(checkExtension({ manifest: { manifest: 2 }, files: {}, images: {} })[0]).toMatch(
      /^extension\.json: /,
    );
    expect(checkExtension({ manifest, files: withPlans(), images })).toEqual([
      "extension.ts: a module builds its plans from it",
    ]);
  });

  it("reads the size of a PNG from its header", () => {
    const header = new Uint8Array(24);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(header.buffer).setUint32(16, 256);
    new DataView(header.buffer).setUint32(20, 128);
    expect(pngSize(header)).toEqual({ width: 256, height: 128 });
    expect(pngSize(new TextEncoder().encode("GIF89a and more bytes here"))).toBeUndefined();
  });
});

describe("what extension.json and the plans must say as extension.ts does", () => {
  it("tells settings that extension.json does not have, or says otherwise (E2)", () => {
    const { settings: _settings, ...without } = manifest;
    expect(checkExtension({ manifest: without, definition, files: withPlans(), images })).toContain(
      "extension.json: settings are not what extension.ts says: run neithly-studio extension build",
    );
    const changed = { ...manifest, settings: { ...manifest.settings, shout: { type: "boolean" } } };
    expect(checkExtension({ manifest: changed, definition, files: withPlans(), images })).toContain(
      "extension.json: settings are not what extension.ts says: run neithly-studio extension build",
    );
    // A label only the manifest has is the author's: it is not a difference.
    const labelled = {
      ...manifest,
      settings: {
        ...manifest.settings,
        shout: { type: "boolean", default: false, label: { en: "Shout", fr: "Crier" } },
      },
    };
    expect(checkExtension({ manifest: labelled, definition, files: withPlans(), images })).toEqual(
      [],
    );
  });

  it("tells a plan left by settings the extension no longer has (E3)", () => {
    const files = { ...withPlans(), "plans/default.json": JSON.stringify({ plan: 1 }) };
    expect(checkExtension({ manifest, definition, files, images })).toContain(
      "plans/default.json is not a plan extension.ts builds any more: run neithly-studio extension build",
    );
  });
});
