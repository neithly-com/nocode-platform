/**
 * The two packages an author of an extension installs from npm (ADR 0098), `@neithly-com/sdk` and
 * `neithly-studio`: packed as they would be published, then tried as an author does, outside of this
 * repository. Each model of `extension init` is made by the packed command, and installed, typechecked,
 * tested, built and checked with the packed SDK. Nothing is published.
 *
 *     node scripts/npm-packages.ts [<folder of the tarballs>]
 *
 * The builds come first: `pnpm turbo run build --filter=@repo/cli --filter=@repo/extension-sdk`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? join(root, "npm-packages"));
const run = (cwd: string, command: string, ...args: string[]) =>
  execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    shell: process.platform === "win32",
  });

/** The tarball npm would publish of a folder, by its path. */
function pack(folder: string) {
  const [packed] = JSON.parse(
    run(join(root, folder, "dist"), "npm", "pack", "--json", "--pack-destination", out),
  ) as { filename: string; size: number; entryCount: number }[];
  console.log(`${packed!.filename}: ${packed!.entryCount} files, ${packed!.size} bytes`);
  return join(out, packed!.filename);
}

mkdirSync(out, { recursive: true });
const tarballs = {
  "@neithly-com/sdk": pack("packages/extension-sdk"),
  "neithly-studio": pack("packages/cli"),
};

const work = mkdtempSync(join(tmpdir(), "npm-packages-"));
try {
  // The command alone, as `npx` installs it.
  writeFileSync(join(work, "package.json"), `{ "private": true }\n`);
  run(work, "npm", "install", "--no-audit", "--no-fund", tarballs["neithly-studio"]);
  const command = join(work, "node_modules/neithly-studio/neithly-studio.js");
  for (const model of ["screens", "nodes", "sign-in"]) {
    const folder = join(work, model);
    run(
      work,
      "node",
      command,
      "extension",
      "init",
      folder,
      "--id",
      `ada/my-${model}`,
      "--model",
      model,
    );
    const path = join(folder, "package.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as {
      devDependencies: Record<string, string>;
    };
    for (const [name, tarball] of Object.entries(tarballs)) {
      manifest.devDependencies[name] = `file:${tarball}`;
    }
    writeFileSync(path, JSON.stringify(manifest, null, 2));
    run(folder, "npm", "install", "--no-audit", "--no-fund");
    for (const script of ["typecheck", "test", "build", "check"]) {
      run(folder, "npm", "run", script);
      console.log(`${model}: ${script} passed`);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
