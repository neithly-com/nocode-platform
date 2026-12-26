import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

import { buildPlans } from "@repo/extensions/build";
import { screenJsonSchema } from "@repo/extensions/screens";
import { SHORT_WRITING_SINCE } from "@repo/extensions/short-writing";

import { buildExtension, definitionIn, ExtensionError, readExtension } from "#src/extension";
import { VERSIONS } from "#src/versions";

/**
 * `neithly-studio extension init` (ADR 0098): a folder an author opens, installs and changes. The
 * models are extensions of their own in `templates`, written for `ada/my-extension` and tested as
 * they are; the names are replaced as they are copied.
 */

/** The models, each with what it holds: the first is the one of `init` without `--model`. */
export const MODELS = {
  screens: "a screen in the console, its texts in two languages, and a route",
  nodes: "two nodes of the workflow editor",
  "sign-in": "sign-in with an email and a password: a table, its routes, who calls",
} as const;
export type Model = keyof typeof MODELS;

export const isModel = (name: string): name is Model => Object.hasOwn(MODELS, name);

/** Beside the command once built, beside its sources before. */
const templates = () => {
  const built = join(import.meta.dirname, "templates");
  return existsSync(built) ? built : join(import.meta.dirname, "../templates");
};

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

/** What the plans do, as the manifest has to announce it to the person who installs. */
async function permissionsOf(folder: string) {
  const { files } = await readExtension(folder);
  const { plans } = buildPlans(definitionIn(files)!, files);
  const lists = { tables: new Set<string>(), routes: new Set<string>(), env: new Set<string>() };
  for (const operation of plans.flatMap(({ plan }) => plan.operations)) {
    if (operation.op === "table") lists.tables.add(operation.name);
    if (operation.op === "route") lists.routes.add(`${operation.method} ${operation.path}`);
    if (operation.op === "env") lists.env.add(operation.name);
  }
  return Object.fromEntries(
    Object.entries(lists).flatMap(([list, names]) => (names.size > 0 ? [[list, [...names]]] : [])),
  );
}

const readme = (title: string, model: Model) => `# ${title}

What it brings, its settings, and how it is made.

## Work on it

\`\`\`bash
npm install
npm run typecheck
npm test
npm run build   # writes the plans the tool installs from
npm run check   # says what is missing before you publish
npm run preview # shows its screens, if it has some
\`\`\`

Replace \`assets/icon.png\`, a grey placeholder, with your own 256 × 256 PNG.
${
  model === "sign-in"
    ? `
A token is stored nowhere: it lasts until it ends, even once its account is deleted. Shorten
\`tokenTtl\`, or keep the sessions in a table, if that is too long for you.
`
    : ""
}`;

/** A module to start from: its sources, its manifest, and what its author's editor and tests need. */
export async function initExtension(folder: string, id: string, model: Model) {
  if (!/^[a-z0-9-]+\/[a-z][a-z0-9-]*$/.test(id)) {
    throw new ExtensionError(
      `${id} is not owner/name: the owner of its GitHub repository, then a name in lower case`,
    );
  }
  const existing = await readdir(folder).catch(() => []);
  if (existing.length > 0) throw new ExtensionError(`${folder} is not empty`);
  const name = id.split("/")[1]!;
  const title = name.replaceAll("-", " ").replace(/^./, (first) => first.toUpperCase());
  const names: Record<string, string> = {
    "ada/my-extension": id,
    "my-extension": name,
    "My extension": title,
    my_extension: name.replaceAll("-", "_"),
    MY_EXTENSION: name.replaceAll("-", "_").toUpperCase(),
  };
  // All in one pass: the name of the author may itself hold `my-extension`.
  const named = (text: string) =>
    text.replace(new RegExp(Object.keys(names).join("|"), "g"), (found) => names[found]!);
  const write = async (path: string, text: string) => {
    await mkdir(join(folder, path, ".."), { recursive: true });
    await writeFile(join(folder, path), text);
  };
  const writeJson = (path: string, value: unknown) =>
    write(path, `${JSON.stringify(value, null, 2)}\n`);

  const source = join(templates(), model);
  for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const text = await readFile(path, "utf8");
    await write(named(path.slice(source.length + 1)), named(text));
  }
  // Makes an editor complete the format of a screen and underline a mistake; it is not signed, only
  // `*.screen.json` is (ADR 0090).
  if (model === "screens") await writeJson("screens/screen.schema.json", screenJsonSchema());

  await writeJson("extension.json", {
    manifest: 2,
    kind: "module",
    id,
    name: title,
    version: "0.1.0",
    description: `${title}, a module of the tool.`,
    license: "MIT",
    icon: "assets/icon.png",
    targets: ["nestjs"],
    permissions: await permissionsOf(folder),
    docs: { readme: "README.md" },
    engines: { plan: "1", "neithly-studio": `>=${SHORT_WRITING_SINCE}` },
  });
  await writeJson("package.json", {
    name,
    private: true,
    type: "module",
    scripts: {
      build: "neithly-studio extension build",
      check: "neithly-studio extension check",
      preview: "neithly-studio extension preview",
      test: "vitest run --passWithNoTests",
      typecheck: "tsc --noEmit",
    },
    devDependencies: {
      "@neithly-com/sdk": VERSIONS.sdk,
      "@types/node": VERSIONS.nodeTypes,
      ...(model === "sign-in" ? { "drizzle-orm": VERSIONS.drizzle } : {}),
      "neithly-studio": VERSIONS.cli,
      typescript: VERSIONS.typescript,
      vite: VERSIONS.vite,
      vitest: VERSIONS.vitest,
      zod: VERSIONS.zod,
    },
  });
  await writeJson("tsconfig.json", {
    compilerOptions: {
      target: "es2024",
      lib: ["es2024"],
      module: "preserve",
      moduleResolution: "bundler",
      isolatedModules: true,
      strict: true,
      noUncheckedIndexedAccess: true,
      skipLibCheck: true,
      noEmit: true,
      types: ["node"],
    },
    include: ["."],
  });
  await write(".gitignore", "node_modules/\n");
  await write("README.md", readme(title, model));
  await mkdir(join(folder, "assets"), { recursive: true });
  await writeFile(join(folder, "assets", "icon.png"), placeholderIcon());
  return buildExtension(folder);
}
