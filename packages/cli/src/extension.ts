import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join, relative, sep } from "node:path";
import { runInNewContext } from "node:vm";

import * as sdk from "@repo/extension-sdk";
import { type BuildDefinition, buildPlans, manifestSettings } from "@repo/extensions/build";
import { checkExtension, type ImageInfo, readImage } from "@repo/extensions/check";

import { isShallow, previousVersion } from "#src/previous-version";

/**
 * `neithly-studio extension build | check` (ADR 0051): what an author of an extension runs in its
 * folder. `build` writes the plans of a module from its `extension.ts` and the suffixes of its
 * files; `check` is the first level, the files alone.
 */

/** Why `extension.ts` cannot be read: said as is, exit code 2. */
export class ExtensionError extends Error {}

/** The most files and bytes read from a folder: an extension is a few sources. */
const MAX_FILES = 2000;
const MAX_BYTES = 5 * 1024 * 1024;
const IMAGE = /\.(png|jpe?g|webp|svg)$/i;
const SKIPPED = new Set(["node_modules", ".git", "dist"]);
const TEXT = /\.(ts|tsx|js|mjs|json|md|sql|txt|yaml|yml|css|html)$/;
/** A licence file is text, whatever it is called: it is often without an extension. */
const LICENCE = /^(LICEN[CS]E|COPYING|NOTICE)([-.].*)?$/;

/** The files of an extension, by their path in it with `/`: the texts, and what each image is. */
export async function readExtension(folder: string) {
  const files: Record<string, string> = {};
  const images: Record<string, ImageInfo> = {};
  // Run at the root of a repository, `build` read its whole tree and stopped at "More than 2000
  // files": a folder with neither file of an extension is said to be none, and what to give (H12).
  const isExtension = await Promise.all(
    ["extension.json", "extension.ts"].map((name) =>
      stat(join(folder, name)).then(
        (file) => file.isFile(),
        () => false,
      ),
    ),
  );
  if (!isExtension.includes(true)) {
    throw new ExtensionError(
      `${folder} is not the folder of an extension: it has no extension.json or extension.ts. Run the command in that folder, or give it: neithly-studio extension build <folder>`,
    );
  }
  let count = 0;
  const visit = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || SKIPPED.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
        continue;
      }
      if (!entry.isFile()) continue;
      count += 1;
      if (count > MAX_FILES) throw new ExtensionError(`More than ${MAX_FILES} files in ${folder}`);
      const name = relative(folder, path).split(sep).join("/");
      if ((await stat(path)).size > MAX_BYTES) continue;
      if (IMAGE.test(name)) images[name] = readImage(await readFile(path));
      else if (TEXT.test(name) || LICENCE.test(name)) files[name] = await readFile(path, "utf8");
    }
  };
  await visit(folder);
  return { files, images };
}

const SDK_IMPORT =
  /^\s*import\s+(type\s+)?\{[^}]*\}\s+from\s+["'](?:@neithly-com\/sdk|@repo\/extension-sdk)["'];?[ \t]*$/gm;

/**
 * What `extension.ts` gives, run with the SDK of the CLI: its conditions are functions. It may
 * import the SDK only, so that it runs without the packages of the extension installed.
 */
export function evaluateDefinition(text: string): BuildDefinition {
  const code = text.replaceAll(SDK_IMPORT, "");
  if (/^\s*import\s/m.test(code)) {
    throw new ExtensionError("extension.ts imports only from @repo/extension-sdk");
  }
  let script: string;
  try {
    script = stripTypeScriptTypes(code).replace(/^\s*export\s+default\s+/m, "result.value = ");
  } catch (error) {
    throw new ExtensionError(`extension.ts cannot be read: ${(error as Error).message}`);
  }
  const result: { value?: unknown } = {};
  try {
    runInNewContext(script, { ...sdk, result }, { filename: "extension.ts", timeout: 1000 });
  } catch (error) {
    throw new ExtensionError(`extension.ts fails: ${(error as Error).message}`);
  }
  const value = result.value as BuildDefinition | undefined;
  if (typeof value?.id !== "string") {
    throw new ExtensionError("extension.ts has no export default defineExtension({ id, … })");
  }
  return value;
}

export function definitionIn(files: Record<string, string>) {
  const text = files["extension.ts"];
  return text === undefined ? undefined : evaluateDefinition(text);
}

/** Writes `plans/<key>.json` of each combination; gives the problems found on the way. */
export async function buildExtension(folder: string) {
  const { files } = await readExtension(folder);
  const definition = definitionIn(files);
  if (!definition) throw new ExtensionError(`No extension.ts in ${folder}`);
  const built = buildPlans(definition, files);
  await mkdir(join(folder, "plans"), { recursive: true });
  for (const { key, plan } of built.plans) {
    await writeFile(join(folder, "plans", `${key}.json`), `${JSON.stringify(plan, null, 2)}\n`);
  }
  // A plan of a combination the settings no longer make (`default.json` once a setting is added)
  // would be read in place of the new ones: the plans written are exactly those of `extension.ts` (E3).
  const wanted = new Set(built.plans.map(({ key }) => `${key}.json`));
  for (const name of await readdir(join(folder, "plans"))) {
    if (name.endsWith(".json") && !wanted.has(name)) await rm(join(folder, "plans", name));
  }
  const settingsWritten = await syncSettings(folder, definition, files);
  return {
    plans: built.plans.map(({ key }) => `plans/${key}.json`),
    problems: built.problems,
    settingsWritten,
  };
}

/**
 * The settings of `extension.json` are those of `extension.ts` (E2): without them the tool asks
 * nothing at the add and finds no plan. Written when they differ, the labels already there kept.
 */
async function syncSettings(
  folder: string,
  definition: BuildDefinition,
  files: Record<string, string>,
) {
  if (files["extension.json"] === undefined) return false;
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(files["extension.json"]) as Record<string, unknown>;
  } catch {
    return false;
  }
  const settings = manifestSettings(definition.settings, manifest.settings);
  if (JSON.stringify(settings) === JSON.stringify(manifest.settings ?? {})) return false;
  if (Object.keys(settings).length === 0) delete manifest.settings;
  else manifest.settings = settings;
  await writeFile(join(folder, "extension.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return true;
}

/** The first level of the check: the problems, none when it passes, and what it could not do. */
export async function checkExtensionFolder(folder: string) {
  const { files, images } = await readExtension(folder);
  let manifest: unknown;
  try {
    manifest =
      files["extension.json"] === undefined ? undefined : JSON.parse(files["extension.json"]);
  } catch {
    manifest = undefined;
  }
  const { version } = (manifest ?? {}) as { version?: unknown };
  const previous = await previousVersion(folder, version);
  const notes =
    previous === undefined && (await isShallow(folder))
      ? [
          "The git history is shallow, with no version before this one: the names gone since were not compared.",
        ]
      : [];
  const definition = definitionIn(files);
  return { problems: checkExtension({ manifest, definition, files, images, previous }), notes };
}
