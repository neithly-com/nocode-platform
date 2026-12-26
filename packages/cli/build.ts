import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";

import { runtimeFiles } from "@repo/extensions/runtime-files";
import { rspack } from "@rspack/core";

import { licencesOf } from "#src/licences";

/**
 * The page of `extension preview` is built by the console (apps/web, `build:preview`) and carried
 * in the file of the command, so that nothing else is installed beside it: 0.85 MB packed.
 */
const pageFolder = join(import.meta.dirname, "../../apps/web/dist-preview");
execFileSync("pnpm", ["--filter", "@repo/web", "build:preview"], { stdio: "inherit" });
const embedded: Record<string, string> = {};
const collect = (dir: string) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) collect(path);
    else {
      const name = relative(pageFolder, path).split("\\").join("/");
      embedded[name] = gzipSync(readFileSync(path)).toString("base64");
    }
  }
};
collect(pageFolder);
const generated = join(import.meta.dirname, "dist-preview-assets.generated.ts");
writeFileSync(
  generated,
  `export const EMBEDDED_PAGE: Record<string, string> = ${JSON.stringify(embedded)};\n`,
);

/**
 * What `extension dev` makes a test project from (ADR 0105): the base of the generator and the files
 * of the runtime of the extensions, carried in the command like the page above.
 */
const repository = join(import.meta.dirname, "../..");
const embeddedBase: Record<string, string> = {};
const collectBase = (dir: string) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".turbo", "dist", ".venv", "__pycache__"].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) collectBase(path);
    else {
      const name = relative(join(repository, "packages/generator/base"), path)
        .split("\\")
        .join("/");
      embeddedBase[name] = gzipSync(readFileSync(path)).toString("base64");
    }
  }
};
collectBase(join(repository, "packages/generator/base"));
const embeddedSdk = runtimeFiles(join(repository, "packages/extension-sdk"));
const devAssets = join(import.meta.dirname, "dist-dev-assets.generated.ts");
writeFileSync(
  devAssets,
  `import type { RuntimeFile } from "@repo/extensions/project-runtime";\nexport const EMBEDDED_BASE: Record<string, string> = ${JSON.stringify(embeddedBase)};\nexport const EMBEDDED_SDK: RuntimeFile[] = ${JSON.stringify(embeddedSdk)};\n`,
);

/**
 * Bundles the command into `dist/neithly-studio.js`, which runs on Node with nothing installed beside
 * it but the models of `extension init`. `dist` is also the package `neithly-studio` of npm. Node alone cannot run the packages of the workspace: they import each
 * other without an extension, and their classes use syntax it does not strip.
 */
const compiler = rspack({
  mode: "production",
  target: "node22",
  context: import.meta.dirname,
  entry: { "neithly-studio": "./src/bin.ts" },
  output: {
    path: join(import.meta.dirname, "dist"),
    filename: "[name].js",
    clean: true,
    module: true,
    chunkFormat: "module",
    library: { type: "module" },
  },
  resolve: {
    extensions: [".ts", ".js"],
    alias: { "#src/preview-assets$": generated, "#src/dev-assets-embedded$": devAssets },
  },
  // Where the command is once built, not where its source was.
  node: { __dirname: false },
  externals: [
    ({ request }, callback) => {
      if (request && (request.startsWith("node:") || builtinModules.includes(request))) {
        return callback(undefined, `module ${request}`);
      }
      callback();
    },
  ],
  module: {
    rules: [
      {
        test: /\.ts$/,
        type: "javascript/auto",
        loader: "builtin:swc-loader",
        options: { jsc: { parser: { syntax: "typescript" }, target: "es2023" } },
      },
    ],
  },
  plugins: [new rspack.BannerPlugin({ banner: "#!/usr/bin/env node", raw: true, entryOnly: true })],
  optimization: { minimize: false },
  performance: false,
});

compiler.run((error, stats) => {
  compiler.close(() => {});
  if (error || stats?.hasErrors()) {
    console.error(error ?? stats?.toString({ colors: false, all: false, errors: true }));
    process.exitCode = 1;
    return;
  }
  const dist = join(import.meta.dirname, "dist");
  cpSync(join(import.meta.dirname, "templates"), join(dist, "templates"), {
    recursive: true,
    filter: (path) => !/tsconfig\.[\w-]+\.json$/.test(path),
  });
  for (const file of ["LICENSE", "LICENSING.md"]) {
    copyFileSync(join(import.meta.dirname, "../..", file), join(dist, file));
  }
  copyFileSync(join(import.meta.dirname, "npm.md"), join(dist, "README.md"));
  // The licences of what is bundled ask to go with it: that of the command, then of its page.
  writeFileSync(
    join(dist, "THIRD-PARTY-LICENSES.md"),
    `${licencesOf(stats!.compilation.fileDependencies)}\n# The page of the preview\n\n${readFileSync(join(pageFolder, "licenses.md"), "utf8")}`,
  );
  const { version } = JSON.parse(
    readFileSync(join(import.meta.dirname, "package.json"), "utf8"),
  ) as { version: string };
  const manifest = {
    name: "neithly-studio",
    version,
    description: "The command of Neithly Studio: check a project, write an extension.",
    license: "SEE LICENSE IN LICENSE",
    repository: {
      type: "git",
      url: "git+https://github.com/neithly-com/neithly-studio.git",
      directory: "packages/cli",
    },
    type: "module",
    bin: { "neithly-studio": "neithly-studio.js" },
    engines: { node: ">=22.13" },
  };
  writeFileSync(join(dist, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
});
