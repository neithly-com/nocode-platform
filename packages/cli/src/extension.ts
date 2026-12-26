import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join, relative, sep } from "node:path";
import { runInNewContext } from "node:vm";
import { crc32, deflateSync } from "node:zlib";

import * as sdk from "@repo/extension-sdk";
import { type BuildDefinition, buildPlans, manifestSettings } from "@repo/extensions/build";
import { checkExtension, type ImageInfo, readImage } from "@repo/extensions/check";
import { screenJsonSchema } from "@repo/extensions/screens";

/**
 * `neithly-studio extension init | build | check` (ADR 0051): what an author of an extension runs in its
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
  /^\s*import\s+(type\s+)?\{[^}]*\}\s+from\s+["'](?:@neithly\/sdk|@repo\/extension-sdk)["'];?[ \t]*$/gm;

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

function definitionIn(files: Record<string, string>) {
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

/** The first level of the check: the problems, none when it passes. */
export async function checkExtensionFolder(folder: string) {
  const { files, images } = await readExtension(folder);
  let manifest: unknown;
  try {
    manifest =
      files["extension.json"] === undefined ? undefined : JSON.parse(files["extension.json"]);
  } catch {
    manifest = undefined;
  }
  return checkExtension({ manifest, definition: definitionIn(files), files, images });
}

/**
 * A plain 256 × 256 PNG for a module's icon, so that `check` passes right after `init`; the author
 * replaces it with theirs (H11). A grey square, in a few hundred bytes once deflated.
 */
function placeholderIcon() {
  const size = 256;
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 0, 0, 0, 0], 8); // 8 bits, grey, no interlace
  // Each row: the filter byte 0, then the grey of its pixels.
  const rows = Buffer.alloc(size * (size + 1), 0x9a);
  for (let row = 0; row < size; row += 1) rows[row * (size + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A module to start from: its manifest, its `extension.ts`, a route, a README. */
export async function initExtension(folder: string, id: string) {
  if (!/^[a-z0-9-]+\/[a-z][a-z0-9-]*$/.test(id)) {
    throw new ExtensionError(
      `${id} is not owner/name: the owner of its GitHub repository, then a name in lower case`,
    );
  }
  const existing = await readdir(folder).catch(() => []);
  if (existing.length > 0) throw new ExtensionError(`${folder} is not empty`);
  const name = id.split("/")[1]!;
  const title = name.replaceAll("-", " ").replace(/^./, (first) => first.toUpperCase());
  const route = `/${name}`;
  const manifest = {
    manifest: 2,
    kind: "module",
    id,
    name: title,
    version: "0.1.0",
    description: `${title}, a module of the tool.`,
    license: "MIT",
    icon: "assets/icon.png",
    targets: ["nestjs"],
    permissions: { routes: [`GET ${route}`] },
    docs: { readme: "README.md" },
    engines: { plan: "1" },
  };
  const write = async (path: string, text: string) => {
    await mkdir(join(folder, path, ".."), { recursive: true });
    await writeFile(join(folder, path), text);
  };
  await write("extension.json", `${JSON.stringify(manifest, null, 2)}\n`);
  await write(
    "extension.ts",
    `import { defineExtension } from "@repo/extension-sdk";

export default defineExtension({
  id: ${JSON.stringify(id)},
  name: ${JSON.stringify(title)},
  version: "0.1.0",
  targets: ["nestjs"],
  // The schema is for your editor, not for the projects that install the extension.
  exclude: ["**/*.test.ts", "screens/screen.schema.json"],
});
`,
  );
  await write(
    "src/hello.route.ts",
    `import { defineRoute } from "@repo/extension-sdk";

export default defineRoute({
  method: "GET",
  path: ${JSON.stringify(route)},
  summary: "Says hello",
  access: "public",
  handle: () => ({ status: 200, body: { text: "Hello" } }),
});
`,
  );
  await write(
    "README.md",
    `# ${title}\n\nWhat it brings, its settings, and how it is made.\n\nReplace assets/icon.png, a grey placeholder, with your own 256 × 256 PNG, then run \`neithly-studio extension build\` and \`neithly-studio extension check\`.\n`,
  );
  // A screen with its document and its texts in two languages, which `check` passes: the shortest
  // way to see what an extension can draw (ADR 0090). `screens/screen.schema.json` makes an editor
  // complete the format and underline a mistake; it is not signed, only `*.screen.json` is.
  await write("screens/screen.schema.json", `${JSON.stringify(screenJsonSchema(), null, 2)}\n`);
  await write(
    `screens/${name}.screen.json`,
    `${JSON.stringify(
      {
        $schema: "./screen.schema.json",
        ui: 1,
        id: name,
        title: { key: "title" },
        at: "ui.project-page@1",
        body: [
          { type: "heading", text: { key: "heading" } },
          {
            type: "field",
            document: "settings.json",
            path: "greeting",
            label: { key: "greeting.label" },
            control: "text",
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  await write(
    "documents/settings.document.json",
    `${JSON.stringify({ id: "settings", file: "settings.json", default: { greeting: "Hello" } }, null, 2)}\n`,
  );
  await write(
    "locales/en.json",
    `${JSON.stringify({ title: title, heading: title, "greeting.label": "Greeting" }, null, 2)}\n`,
  );
  await write(
    "locales/fr.json",
    `${JSON.stringify({ title: title, heading: title, "greeting.label": "Salutation" }, null, 2)}\n`,
  );
  await mkdir(join(folder, "assets"), { recursive: true });
  await writeFile(join(folder, "assets", "icon.png"), placeholderIcon());
  return buildExtension(folder);
}
