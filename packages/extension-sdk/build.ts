import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

import { parse } from "yaml";

/**
 * Writes in `dist` the package an author installs as `@neithly-com/sdk`: the sources compiled one by
 * one with their types, a manifest, the license. The workspace keeps reading `src` as it is, and a
 * project receives those sources under `@repo/extension-sdk`.
 */
const root = import.meta.dirname;
const dist = join(root, "dist");
rmSync(dist, { recursive: true, force: true });
execFileSync("tsc", ["-p", "tsconfig.build.json"], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
});

/**
 * The sources import each other without an extension, which Node refuses in a package: each
 * relative import, and the module `./table` adds to, takes the name of its file.
 */
for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  const named = (specifier: string) => {
    const target = join(dirname(path), specifier);
    return existsSync(`${target}.js`) ? `${specifier}.js` : `${specifier}/index.js`;
  };
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace(
      /(\bfrom |\bimport |\bimport\(|\bdeclare module )"(\.{1,2}(?:\/[^"]*)?)"/g,
      (_, before: string, specifier: string) => `${before}"${named(specifier)}"`,
    ),
  );
}

type Manifest = {
  version: string;
  license: string;
  exports: Record<string, string>;
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional: boolean }>;
};
const own = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Manifest;
const { catalog } = parse(readFileSync(join(root, "../../pnpm-workspace.yaml"), "utf8")) as {
  catalog: Record<string, string>;
};
const versions = (names: Record<string, string>) =>
  Object.fromEntries(Object.keys(names).map((name) => [name, catalog[name]]));

const manifest = {
  name: "@neithly-com/sdk",
  version: own.version,
  description: "What an extension of Neithly Studio is written with.",
  license: own.license,
  repository: {
    type: "git",
    url: "git+https://github.com/neithly-com/neithly-studio.git",
    directory: relative(join(root, "../.."), root).replaceAll("\\", "/"),
  },
  type: "module",
  sideEffects: false,
  exports: Object.fromEntries(
    Object.entries(own.exports).map(([entry, source]) => {
      const file = source.replace("./src/", "./").replace(/\.ts$/, "");
      return [entry, { types: `${file}.d.ts`, default: `${file}.js` }];
    }),
  ),
  dependencies: versions(own.dependencies),
  peerDependencies: versions(own.peerDependencies),
  peerDependenciesMeta: own.peerDependenciesMeta,
  publishConfig: { access: "public" },
};
writeFileSync(join(dist, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
copyFileSync(join(root, "LICENSE"), join(dist, "LICENSE"));
copyFileSync(join(root, "npm.md"), join(dist, "README.md"));
