import { describe, expect, it } from "vitest";

import {
  catalogOf,
  dependenciesOf,
  importersOf,
  lockOf,
  manifestsOf,
  resolveDependency,
  targetOf,
  versionOf,
} from "#src/components/packages/manifests";

describe("the manifests of a monorepo (docs/test-plan: npm packages)", () => {
  it("lists a manifest once when it is both committed and drafted", () => {
    expect(manifestsOf(["package.json", "apps/api/package.json", "apps/api/package.json"])).toEqual(
      ["package.json", "apps/api/package.json"],
    );
  });

  it("keeps the root, the applications and the shared packages, the root first", () => {
    expect(
      manifestsOf([
        "apps/bot/package.json",
        "apps/bot/src/package.json",
        "node_modules/x/package.json",
        "package.json",
        "packages/utils/package.json",
        "tooling/x/package.json",
        "apps/api/package.json",
      ]),
    ).toEqual([
      "package.json",
      "apps/api/package.json",
      "apps/bot/package.json",
      "packages/utils/package.json",
    ]);
  });

  it("tells the folder a manifest is in", () => {
    expect(targetOf("package.json")).toBe(".");
    expect(targetOf("apps/bot/package.json")).toBe("apps/bot");
  });

  it("reads the dependencies, development ones marked, and nothing from a broken manifest", () => {
    const text = JSON.stringify({
      dependencies: { necord: "^7.1.2", "@repo/x": "workspace:*" },
      devDependencies: { prettier: "3.8.0" },
      scripts: { a: "b" },
    });
    expect(dependenciesOf(text)).toEqual([
      { name: "@repo/x", range: "workspace:*", dev: false },
      { name: "necord", range: "^7.1.2", dev: false },
      { name: "prettier", range: "3.8.0", dev: true },
    ]);
    expect(dependenciesOf("{ not json")).toEqual([]);
    expect(dependenciesOf('{"dependencies": {"a": 1}}')).toEqual([]);
  });

  it("shows the version under a range", () => {
    expect(versionOf("^7.1.2")).toBe("7.1.2");
    expect(versionOf("~1.0.0")).toBe("1.0.0");
    expect(versionOf("workspace:*")).toBe("workspace:*");
  });

  it("finds the files that import a package, not those that only mention it", () => {
    const at = (path: string, ...texts: string[]) => ({
      path,
      lines: texts.map((text, index) => ({ line: index + 1, text })),
    });
    const files = [
      at("apps/bot/src/a.ts", 'import { x } from "necord";'),
      at("apps/bot/src/b.ts", "const n = require('necord/sub');"),
      at("apps/bot/src/c.ts", "// we used necord before", 'const s = "necord";'),
      at("apps/bot/src/d.ts", 'const m = await import("necord");'),
      at("apps/bot/src/e.ts", 'import x from "necord-extra";'),
      at("apps/api/src/f.ts", 'import { x } from "necord";'),
      at("apps/bot/package.json", '"necord": "^7"'),
    ];
    expect(importersOf(files, "necord", "apps/bot").map((hit) => hit.path)).toEqual([
      "apps/bot/src/a.ts",
      "apps/bot/src/b.ts",
      "apps/bot/src/d.ts",
    ]);
    expect(importersOf(files, "necord", ".")).toHaveLength(4);
    expect(
      importersOf([at("apps/bot/src/g.ts", 'import x from "@a/b.c";')], "@a/b.c", "."),
    ).toHaveLength(1);
  });
});

const LOCK = `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      '@repo/tsconfig':
        specifier: workspace:*
        version: link:packages/tsconfig
      typescript:
        specifier: 'catalog:'
        version: 6.0.2

  apps/api:
    dependencies:
      '@nestjs/common':
        specifier: catalog:'
        version: 12.0.1(reflect-metadata@0.2.2)
      pino:
        specifier: ^9.5.0
        version: 9.5.3

packages:

  pino@9.5.3:
    resolution: {integrity: x}
`;

describe("the versions a project really stands on (docs/test-plan: npm packages)", () => {
  it("reads the catalog of the workspace, names quoted or not", () => {
    expect(
      catalogOf(
        "packages:\n  - apps/*\ncatalog:\n  '@types/node': ^26.6.6  # node\n  zod: 4.0.0\ncatalogs:\n  legacy:\n    zod: 3.0.0\n",
      ),
    ).toEqual(
      new Map([
        ["@types/node", "^26.6.6"],
        ["zod", "4.0.0"],
      ]),
    );
  });

  it("reads what the lockfile resolved for each importer, without peer suffixes or links", () => {
    const lock = lockOf(LOCK);
    expect(lock.get(".\0typescript")).toBe("6.0.2");
    expect(lock.get("apps/api\0@nestjs/common")).toBe("12.0.1");
    expect(lock.get("apps/api\0pino")).toBe("9.5.3");
    expect(lock.has(".\0@repo/tsconfig")).toBe(false);
    expect(lock.has("pino")).toBe(false);
  });

  it("shows the locked version, and says what was asked and where", () => {
    const lock = lockOf(LOCK);
    const catalog = new Map([["typescript", "^6.0.0"]]);
    const workspace = new Map([["@repo/tsconfig", "0.0.0"]]);
    const of = (name: string, range: string, file: string) =>
      resolveDependency({ name, range, dev: false }, file, catalog, workspace, lock);
    expect(of("typescript", "catalog:", "package.json")).toEqual({
      version: "6.0.2",
      origin: { kind: "catalog", range: "^6.0.0", file: "package.json", locked: true },
    });
    expect(of("pino", "^9.5.0", "apps/api/package.json")).toEqual({
      version: "9.5.3",
      origin: { kind: "manifest", range: "^9.5.0", file: "apps/api/package.json", locked: true },
    });
    expect(of("@repo/tsconfig", "workspace:*", "package.json").version).toBe("0.0.0");
    // A package added and not yet in the lockfile: the range's own version, said not to be locked.
    expect(of("zod", "^4.1.0", "package.json")).toEqual({
      version: "4.1.0",
      origin: { kind: "manifest", range: "^4.1.0", file: "package.json", locked: false },
    });
    // A catalog the console does not read: the range as it is, not a guess.
    expect(of("left-pad", "catalog:", "package.json").origin.kind).toBe("unknown");
  });

  it("says where a package comes from when it is not in the registry (24 Dec)", () => {
    const of = (name: string, range: string) =>
      resolveDependency(
        { name, range, dev: false },
        "apps/api/package.json",
        new Map(),
        new Map([["@repo/tsconfig", "0.0.0"]]),
        new Map(),
      );
    for (const range of [
      "workspace:*",
      "link:../shared",
      "file:../vendor/x.tgz",
      "git+https://github.com/a/b.git#v1",
      "github:a/b",
      "a/b#main",
      "https://example.com/x.tgz",
      "../shared",
      "./vendor/x",
      "git@github.com:a/b.git",
      "jsr:@std/path@^1",
    ]) {
      expect(of("local", range).source, range).toBe(range);
    }
    // A range, a tag and an alias are the registry's.
    for (const range of ["^1.2.0", "latest", "npm:other@^2"]) {
      expect(of("pkg", range).source, range).toBeUndefined();
    }
  });

  it("reads an alias by the name of the registry, through a catalog or not (24 Dec)", () => {
    // `"@typescript/native": "catalog:"`, the catalog saying `npm:typescript@^7.0.2`, and the lockfile
    // `typescript@7.0.2`: the page asks the registry for `typescript`, not for the alias.
    const catalog = new Map([["@typescript/native", "npm:typescript@^7.0.2"]]);
    const lock = new Map([[".\0@typescript/native", "typescript@7.0.2"]]);
    const viaCatalog = resolveDependency(
      { name: "@typescript/native", range: "catalog:", dev: true },
      "package.json",
      catalog,
      new Map(),
      lock,
    );
    expect(viaCatalog.registryName).toBe("typescript");
    expect(viaCatalog.version).toBe("7.0.2");
    expect(viaCatalog.origin.range).toBe("^7.0.2");
    const direct = resolveDependency(
      { name: "ts", range: "npm:@scope/other@~1.2.0", dev: false },
      "apps/api/package.json",
      new Map(),
      new Map(),
      new Map(),
    );
    expect(direct.registryName).toBe("@scope/other");
    expect(direct.version).toBe("1.2.0");
    // A catalog the console does not read (a named one): the lockfile alone tells it is an alias.
    const named = resolveDependency(
      { name: "native", range: "catalog:tools", dev: false },
      "package.json",
      new Map(),
      new Map(),
      new Map([[".\0native", "typescript@7.0.2"]]),
    );
    expect(named.registryName).toBe("typescript");
    expect(named.version).toBe("7.0.2");
    // `npm:` with the package's own name is no alias, and a plain package has none.
    const same = resolveDependency(
      { name: "zod", range: "npm:zod@^4.0.0", dev: false },
      "package.json",
      new Map(),
      new Map(),
      new Map(),
    );
    expect(same.registryName).toBeUndefined();
  });
});
