import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { gunzipSync } from "node:zlib";

import type { RuntimeFile } from "@repo/extensions/project-runtime";
import { runtimeFiles } from "@repo/extensions/runtime-files";

import { type DevAssets, temporaryBase } from "#src/dev";
import { EMBEDDED_BASE, EMBEDDED_SDK } from "#src/dev-assets-embedded";

/** What `extension dev` makes a project from: carried by the built command, read from the tool's sources otherwise. */
const SKIPPED = new Set(["node_modules", ".turbo", "dist", ".venv", "__pycache__"]);

function walk(root: string, folder = root): string[] {
  return readdirSync(folder).flatMap((name) => {
    if (SKIPPED.has(name)) return [];
    const path = join(folder, name);
    return statSync(path).isDirectory() ? walk(root, path) : [path];
  });
}

/** The base of the generator, by path, from the sources of the tool. */
export function baseFromSources(root: string): Record<string, string> {
  return Object.fromEntries(
    walk(root).map((path) => [
      relative(root, path).replaceAll("\\", "/"),
      readFileSync(path, "utf8"),
    ]),
  );
}

/** The assets: the embedded ones when the command was built, else those of the repository. */
export function devAssets(repository = join(import.meta.dirname, "../../..")): DevAssets {
  const embedded = Object.keys(EMBEDDED_BASE).length > 0;
  return {
    base: () =>
      temporaryBase(
        embedded
          ? Object.fromEntries(
              Object.entries(EMBEDDED_BASE).map(([path, file]) => [
                path,
                gunzipSync(Buffer.from(file, "base64")).toString("utf8"),
              ]),
            )
          : baseFromSources(join(repository, "packages/generator/base")),
      ),
    sdkFiles: (): RuntimeFile[] =>
      embedded ? EMBEDDED_SDK : runtimeFiles(join(repository, "packages/extension-sdk")),
  };
}
