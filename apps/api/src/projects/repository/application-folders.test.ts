import { FIXTURE_EXTENSIONS } from "@repo/extensions/fixtures";
import { ExtensionStore } from "@repo/extensions/store";
import { describe, expect, it } from "vitest";

import { readFolder } from "#src/projects/repository/application-folders";

/** The built-in kinds and Example Python, imported. */
const { kinds } = new ExtensionStore(FIXTURE_EXTENSIONS).read();

const manifest = (dependencies: object, devDependencies: object = {}) =>
  JSON.stringify({ name: "app", dependencies, devDependencies });

describe("a folder of apps/, read as an application", () => {
  it("is an API with NestJS and the engine, a site with Vite, wherever they are listed", () => {
    expect(
      readFolder(
        "shop",
        manifest({ "@nestjs/core": "^12.0.0", "@repo/workflow": "workspace:*" }),
        kinds,
      ),
    ).toEqual({ folder: "shop", type: "api", kind: "nestjs" });
    expect(
      readFolder("shop", manifest({ "@nestjs/core": "^12.0.0" }, { "@repo/workflow": "1" }), kinds),
    ).toEqual({ folder: "shop", type: "api", kind: "nestjs" });
    expect(readFolder("site", manifest({}, { vite: "^8.0.0" }), kinds)).toEqual({
      folder: "site",
      type: "web",
      kind: "vite",
    });
    // Both: an API that builds something with Vite is still an API.
    expect(
      readFolder(
        "shop",
        manifest({ "@nestjs/core": "1", "@repo/workflow": "1", vite: "1" }),
        kinds,
      ),
    ).toEqual({ folder: "shop", type: "api", kind: "nestjs" });
  });

  it("is neither without both packages of an API or Vite, and says so", () => {
    expect(readFolder("shop", manifest({ "@nestjs/core": "1" }), kinds)).toEqual({
      folder: "shop",
      reason: "neither",
    });
    expect(readFolder("shop", JSON.stringify({ name: "shop" }), kinds)).toEqual({
      folder: "shop",
      reason: "neither",
    });
    expect(readFolder("shop", JSON.stringify({ dependencies: ["vite"] }), kinds)).toEqual({
      folder: "shop",
      reason: "neither",
    });
  });

  it("is of no kind when it names a guest whose extension is not installed", () => {
    const named = JSON.stringify({ name: "billing", "neithly-studio": { kind: "django" } });
    expect(readFolder("billing", named, kinds)).toEqual({ folder: "billing", reason: "neither" });
  });

  it("is an API when its package.json names a guest kind, example-python, with no dependency of its own (ADR 0032)", () => {
    expect(
      readFolder(
        "billing",
        JSON.stringify({ name: "billing", "neithly-studio": { kind: "example-python" } }),
        kinds,
      ),
    ).toEqual({ folder: "billing", type: "api", kind: "example-python" });
  });

  it("needs a package.json that is a JSON object", () => {
    expect(readFolder("shop", null, kinds)).toEqual({ folder: "shop", reason: "no_package" });
    for (const text of ["{", "", "[]", "null", "42"]) {
      expect(readFolder("shop", text, kinds)).toEqual({ folder: "shop", reason: "not_json" });
    }
  });

  it("needs a name that is an identifier of the console, whatever it holds", () => {
    const api = manifest({ "@nestjs/core": "1", "@repo/workflow": "1" });
    for (const folder of ["Shop", "my_app", "2shop", "shop-", "a".repeat(51)]) {
      expect(readFolder(folder, api, kinds)).toEqual({ folder, reason: "name" });
    }
    expect(readFolder("a".repeat(50), api, kinds)).toEqual({
      folder: "a".repeat(50),
      type: "api",
      kind: "nestjs",
    });
    expect(readFolder("my-shop-2", api, kinds)).toEqual({
      folder: "my-shop-2",
      type: "api",
      kind: "nestjs",
    });
  });
});
