import { describe, expect, it } from "vitest";

import { InvalidRequest } from "#src/names";
import {
  blockedPackages,
  packagePaths,
  decidedPackages,
  lockedPackages,
  packagesChange,
  pnpmArguments,
  sameManifest,
  sameWorkspace,
  scriptDecisions,
  staleDecisions,
} from "#src/packages/package-changes";

const base = {
  branch: "main",
  message: "Add necord",
  author: { name: "A", email: "a@example.com" },
  action: "add" as const,
  name: "necord",
  target: "apps/bot",
};

describe("packagesChange (docs/test-plan: npm packages, invalid input and security)", () => {
  it("defaults the version and keeps a valid target", () => {
    expect(packagesChange(base)).toMatchObject({
      version: "latest",
      target: "apps/bot",
      dev: false,
    });
    expect(packagesChange({ ...base, target: "." }).target).toBe(".");
    expect(packagesChange({ ...base, target: "packages/utils" }).target).toBe("packages/utils");
  });

  it.each([
    "apps",
    "apps/bot/src",
    "tooling/x",
    "../apps/bot",
    "/apps/bot",
    "apps/bot;ls",
    "--filter",
  ])("refuses the target %s", (target) => {
    expect(() => packagesChange({ ...base, target })).toThrow(InvalidRequest);
  });

  it("changes an alias under its own name, and keeps it standing for the registry's package (#1788)", () => {
    const registry = "https://registry.npmjs.org";
    const alias = { ...base, name: "typescript", alias: "@typescript/native", version: "7.0.3" };
    expect(pnpmArguments(packagesChange({ ...alias, action: "update" }), registry)).toContain(
      "@typescript/native@npm:typescript@7.0.3",
    );
    const removal = pnpmArguments(packagesChange({ ...alias, action: "remove" }), registry);
    expect(removal.slice(0, 2)).toEqual(["remove", "@typescript/native"]);
    // A package without an alias is changed as before.
    expect(pnpmArguments(packagesChange({ ...base, version: "7.1.2" }), registry)).toContain(
      "necord@7.1.2",
    );
    expect(() => packagesChange({ ...alias, alias: "--registry=evil" })).toThrow(InvalidRequest);
  });

  it("refuses a hostile name, version or allowed script", () => {
    expect(() => packagesChange({ ...base, name: "git+https://x/y.git" })).toThrow(InvalidRequest);
    expect(() => packagesChange({ ...base, version: "^1" })).toThrow(InvalidRequest);
    expect(() => packagesChange({ ...base, allowScripts: ["a b"] })).toThrow(InvalidRequest);
  });
});

describe("pnpmArguments", () => {
  const registry = "https://registry.npmjs.org";
  it("adds to an application without installing or running a script", () => {
    expect(pnpmArguments(packagesChange({ ...base, version: "7.1.2" }), registry)).toEqual([
      "add",
      "necord@7.1.2",
      "--save-exact",
      "--filter",
      "./apps/bot",
      "--lockfile-only",
      "--ignore-scripts",
      "--ignore-pnpmfile",
      "--registry",
      registry,
    ]);
  });

  it("adds a development package to the root, and removes", () => {
    const dev = pnpmArguments(packagesChange({ ...base, target: ".", dev: true }), registry);
    expect(dev).toContain("--save-dev");
    expect(dev).toContain("--workspace-root");
    expect(
      pnpmArguments(packagesChange({ ...base, action: "remove" }), registry).slice(0, 4),
    ).toEqual(["remove", "necord", "--filter", "./apps/bot"]);
  });

  it("never puts a name where pnpm would read an option", () => {
    // The validated name cannot start with a dash; the argument is `name@version` anyway.
    expect(() => packagesChange({ ...base, name: "--registry=evil" })).toThrow(InvalidRequest);
  });
});

describe("what a commit holds", () => {
  it("is the manifest, the lockfile and the decisions on scripts", () => {
    expect(packagePaths(packagesChange(base))).toEqual([
      "apps/bot/package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
    ]);
    expect(packagePaths(packagesChange({ ...base, target: "." }))[0]).toBe("package.json");
  });
});

describe("lockedPackages and decidedPackages", () => {
  const lockfile = `lockfileVersion: '9.0'

importers:
  apps/bot:
    dependencies:
      necord:
        specifier: ^7.1.2
        version: 7.1.2

packages:

  '@nestjs/common@12.7.6':
    resolution: {integrity: sha512-x}

  necord@7.1.2:
    resolution: {integrity: sha512-y}

snapshots:

  necord@7.1.2(@nestjs/common@12.7.6):
    dependencies:
      '@nestjs/common': 12.7.6
`;

  it("lists the packages of the packages section once, scoped ones included", () => {
    expect(lockedPackages(lockfile)).toEqual([
      { name: "@nestjs/common", version: "12.7.6" },
      { name: "necord", version: "7.1.2" },
    ]);
  });

  it("reads the decisions of the permissions block, quoted names included", () => {
    const workspace = `packages:\n  - apps/*\n\npermissions:\n  esbuild:\n    build: false\n  "@scarf/scarf":\n    build: false\n\ncatalog:\n  zod: ^4\n`;
    expect([...decidedPackages(workspace)].toSorted()).toEqual(["@scarf/scarf", "esbuild"]);
  });

  it("reads the forms a regular expression missed: four spaces, flow style, a trailing comment", () => {
    const four = `permissions:\n    evil:\n        build: false\n`;
    const flow = `allowBuilds: { evil: false } # blocked\n`;
    const comment = `allowBuilds:\n  evil: false # why\n`;
    for (const workspace of [four, flow, comment]) {
      expect([...decidedPackages(workspace)]).toEqual(["evil"]);
      expect([...blockedPackages(workspace)]).toEqual(["evil"]);
    }
    // Not YAML (a tab): nothing is read, and the tool asks pnpm again rather than guess.
    expect([...decidedPackages("permissions:\n\tevil:\n")]).toEqual([]);
  });

  it("reads the allowBuilds flags pnpm writes when there is no permissions block", () => {
    const workspace = `packages:\n  - apps/*\nallowBuilds:\n  gripe: false\n  '@scarf/scarf': true\n`;
    expect([...decidedPackages(workspace)].toSorted()).toEqual(["@scarf/scarf", "gripe"]);
  });
});

describe("scriptDecisions", () => {
  it("blocks every package with a script no decision covers, unless an admin allowed it", () => {
    expect(
      scriptDecisions(["esbuild", "necord", "sharp", "necord"], new Set(["esbuild"]), ["sharp"]),
    ).toEqual(["!necord", "sharp"]);
  });
});

describe("the packages a project blocks", () => {
  it("reads the blocked ones of the permissions block and of allowBuilds", () => {
    const permissions = `packages:\n  - apps/*\n\npermissions:\n  esbuild:\n    build: false\n  "@scarf/scarf":\n    build: true\n  gripe:\n    build: false\n`;
    expect([...blockedPackages(permissions)].sort()).toEqual(["esbuild", "gripe"]);
    const flags = `allowBuilds:\n  gripe: false\n  '@scarf/scarf': true\n`;
    expect([...blockedPackages(flags)]).toEqual(["gripe"]);
  });

  it("decides again a blocked package an admin allows, and no other", () => {
    const decided = new Set(["gripe", "esbuild"]);
    const blocked = new Set(["gripe", "esbuild"]);
    expect(scriptDecisions(["gripe", "esbuild", "neuf"], decided, ["gripe"], blocked)).toEqual([
      "gripe",
      "!neuf",
    ]);
    // Allowed already: nothing to decide again.
    expect(scriptDecisions(["gripe"], new Set(["gripe"]), ["gripe"], new Set())).toEqual([]);
  });
});

describe("the decisions a removal leaves behind", () => {
  const lockfile = "packages:\n\n  socle@1.0.0:\n    resolution: {integrity: x}\n";

  it("names the decided packages that the lockfile no longer holds", () => {
    const workspace =
      "permissions:\n  socle:\n    build: false\n  gripe:\n    build: true\nallowBuilds:\n  sharp: false\n";
    expect([...staleDecisions(workspace, lockfile)].sort()).toEqual(["gripe", "sharp"]);
  });

  it("does not take the everything-allowed switch for a package", () => {
    expect([...staleDecisions("dangerouslyAllowAllBuilds: true\n", lockfile)]).toEqual([]);
  });
});

describe("sameManifest and sameWorkspace (docs/test-plan: npm packages)", () => {
  const manifest = (fields: object) => JSON.stringify({ name: "x", ...fields });

  it("reads an empty dependency field as a missing one, whatever the order", () => {
    expect(sameManifest(manifest({}), manifest({ dependencies: {} }))).toBe(true);
    expect(
      sameManifest(
        manifest({ dependencies: { b: "1", a: "2" } }),
        manifest({ dependencies: { a: "2", b: "1" } }),
      ),
    ).toBe(true);
  });

  it("tells a package, a range, a kind of dependency or any other field apart (#2036)", () => {
    const one = manifest({ dependencies: { a: "1" } });
    expect(sameManifest(one, manifest({}))).toBe(false);
    expect(sameManifest(one, manifest({ dependencies: { a: "2" } }))).toBe(false);
    expect(sameManifest(one, manifest({ devDependencies: { a: "1" } }))).toBe(false);
    // A script edited by hand is not a change that came back.
    expect(sameManifest(manifest({}), manifest({ scripts: { test: "x" } }))).toBe(false);
  });

  it("is never the same for something that is not a JSON object", () => {
    expect(sameManifest("{", manifest({}))).toBe(false);
    expect(sameManifest("[]", "[]")).toBe(false);
  });

  it("compares workspace files apart from the decisions on install scripts", () => {
    const base = "packages:\n  - apps/*\n";
    expect(sameWorkspace(base, base + "permissions:\n  esbuild:\n    build: false\n")).toBe(true);
    expect(sameWorkspace(null, "")).toBe(true);
    expect(sameWorkspace(base, base + "minimumReleaseAge: 1440\n")).toBe(false);
    expect(sameWorkspace(base, "packages: [")).toBe(false);
  });
});
