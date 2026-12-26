import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { formatFiles } from "./project";
import { applicationFiles, guestApplicationFiles, starterFiles, toolFiles } from "./starter";

describe("starterFiles", () => {
  it("is the base and one application, formatted", async () => {
    const files = await starterFiles("Ma Boutique", "shop");
    const paths = files.map((file) => file.path);
    expect(paths).toContain("apps/shop/package.json");
    expect(paths).toContain("apps/shop/src/app.module.ts");
    expect(paths).toContain("pnpm-workspace.yaml");
    expect(paths.some((path) => path.startsWith("apps/api/"))).toBe(false);
    expect(files.find((file) => file.path === "package.json")?.content).toContain(
      '"name": "ma-boutique"',
    );
    expect(await formatFiles(files)).toEqual(files);
  });

  it("reads a copy of the base, as an app that bundles the generator ships it", async () => {
    const copy = mkdtempSync(join(tmpdir(), "starter-base-"));
    onTestFinished(() => rmSync(copy, { recursive: true, force: true }));
    cpSync(join(import.meta.dirname, "..", "base"), copy, { recursive: true });
    expect(await starterFiles("Boutique", "api", { base: copy })).toEqual(
      await starterFiles("Boutique", "api"),
    );
  });
});

describe("toolFiles", () => {
  it("is the starter of a project, and the folder of each application it has", async () => {
    const files = await toolFiles("Boutique", [
      { id: "api", port: 3000 },
      { id: "shop", port: 3002 },
    ]);
    const byPath = (some: { path: string }[]) =>
      some.toSorted((a, b) => (a.path < b.path ? -1 : 1));
    expect(byPath(files)).toEqual(
      byPath([
        ...(await starterFiles("Boutique", "api")),
        ...(await applicationFiles("Boutique", { id: "shop", port: 3002 }, [])),
      ]),
    );
  });

  it("is the base alone for a project whose applications are all gone", async () => {
    const paths = (await toolFiles("Boutique", [])).map((file) => file.path);
    expect(paths).toContain("packages/workflow/package.json");
    expect(paths.filter((path) => path.startsWith("apps/"))).toEqual([]);
  });
});

describe("applicationFiles", () => {
  it("is the folder the starter gives an application, alone in its monorepo", async () => {
    const files = await applicationFiles("Boutique", { id: "shop", port: 3000 }, []);
    expect(files).toEqual(
      (await starterFiles("Boutique", "shop")).filter((file) => file.path.startsWith("apps/shop/")),
    );
  });

  it("listens on its port, and runs its tests after those of the other applications", async () => {
    const files = await applicationFiles("Boutique", { id: "billing", port: 3002 }, [
      "api",
      "shipping",
    ]);
    expect(files.every((file) => file.path.startsWith("apps/billing/"))).toBe(true);
    const content = (path: string) => files.find((file) => file.path === path)?.content;
    expect(content("apps/billing/package.json")).toContain('"name": "billing"');
    expect(content("apps/billing/.env.example")).toMatch(/^PORT=3002$/m);
    const turbo = content("apps/billing/turbo.jsonc")!;
    expect(turbo).toContain('"api#test"');
    expect(turbo).toContain('"shipping#test"');
    // Said once for the two.
    expect(turbo.split("one after the other").length - 1).toBe(1);
    expect(await formatFiles(files)).toEqual(files);
  });
});

describe("guestApplicationFiles", () => {
  it("is the model of its kind in the folder of the app, named, and nothing else", () => {
    const model = join(
      import.meta.dirname,
      "..",
      "..",
      "extensions",
      "fixtures",
      "extensions",
      "example-python",
      "model",
    );
    const files = guestApplicationFiles("Ma Boutique", model, { id: "billing", port: 3002 });
    const byPath = new Map(files.map((file) => [file.path, file.content]));

    expect(files.every((file) => file.path.startsWith("apps/billing/"))).toBe(true);
    expect([...byPath.keys()]).toEqual(
      expect.arrayContaining([
        "apps/billing/package.json",
        "apps/billing/pyproject.toml",
        "apps/billing/src/app/main.py",
        "apps/billing/.env.example",
      ]),
    );
    const manifest = JSON.parse(byPath.get("apps/billing/package.json")!) as Record<
      string,
      unknown
    >;
    expect(manifest).toMatchObject({
      name: "billing",
      "neithly-studio": { kind: "example-python" },
    });
    expect(byPath.get("apps/billing/pyproject.toml")).toContain('name = "billing"');
    expect(byPath.get("apps/billing/.env.example")).toMatch(/^PORT=3002$/m);
    expect(byPath.get("apps/billing/src/app/main.py")).toContain('title="Ma Boutique"');
    for (const [path, content] of byPath) {
      expect(content, path).not.toMatch(/\{\{[A-Z_]+\}\}/);
    }
  });

  it("is in no monorepo of the tool's own apps", async () => {
    const files = await starterFiles("Ma Boutique", "shop");
    expect(files.some((file) => /\.py$|pyproject\.toml$/.test(file.path))).toBe(false);
  });
});

describe("the pieces of a project that has not all of them", () => {
  const manifestOf = (files: { path: string; content: string }[]) =>
    JSON.parse(files.find((file) => file.path === "apps/shop/package.json")!.content) as {
      dependencies: Record<string, string>;
    };

  it("gives one more application nothing of a piece the project lacks", async () => {
    const shop = { id: "shop", port: 3001 };
    const files = await applicationFiles("Boutique", shop, ["api"], undefined, ["api"]);
    const paths = files.map((file) => file.path);
    expect(paths).not.toContain("apps/shop/src/database.ts");
    expect(paths).not.toContain("apps/shop/src/workflows/workflows.module.ts");
    for (const name of ["@repo/db", "@repo/workflow", "bullmq", "drizzle-orm"]) {
      expect(manifestOf(files).dependencies).not.toHaveProperty(name);
    }
  });

  it("updates the code of the tool without bringing a piece", async () => {
    const paths = (
      await toolFiles("Boutique", [{ id: "api", port: 3000 }], undefined, ["api"])
    ).map((file) => file.path);
    expect(paths).toContain("apps/api/src/app.module.ts");
    expect(paths.filter((path) => /^(packages\/(db|queue|workflow)|docker)\//.test(path))).toEqual(
      [],
    );
    const core = (await toolFiles("Boutique", [], undefined, [])).map((file) => file.path);
    expect(core).toContain("package.json");
    expect(core.filter((path) => /^(apps|packages|docker|scripts)\//.test(path))).toEqual([]);
  });
});
