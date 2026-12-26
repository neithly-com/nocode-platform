import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { RuntimeFile } from "./project-runtime";

/**
 * What the runtime makes the tables of the extensions with: only where the project has a database.
 * All of its folder but `define-table.ts`, which the entry of the runtime gives and needs no Drizzle.
 */
const needsDrizzle = (path: string) =>
  path.startsWith("src/table/") && path !== "src/table/define-table.ts";

/**
 * The files a project receives of the runtime of the extensions, `packages/extension-sdk` in `root`:
 * its sources without their tests, and a manifest.
 */
export function runtimeFiles(root: string): RuntimeFile[] {
  const files: RuntimeFile[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        const path = relative(root, full).replaceAll("\\", "/");
        files.push({
          path,
          content: readFileSync(full, "utf8"),
          ...(needsDrizzle(path) ? { needs: "drizzle-orm" as const } : {}),
        });
      }
    }
  };
  walk(join(root, "src"));
  const own = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    exports: Record<string, string>;
  };
  files.push(
    {
      path: "package.json",
      content: `${JSON.stringify(
        {
          name: "@repo/extension-sdk",
          private: true,
          type: "module",
          exports: own.exports,
          scripts: { lint: "oxlint", typecheck: "tsc --noEmit" },
          dependencies: { zod: "catalog:" },
          devDependencies: {
            "@nestjs/common": "catalog:",
            "@nestjs/core": "catalog:",
            "@repo/tsconfig": "workspace:*",
            "@types/node": "catalog:",
            rxjs: "catalog:",
          },
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "tsconfig.json",
      content: `${JSON.stringify(
        {
          extends: "@repo/tsconfig/library.json",
          // `src/table/project.ts` reads `packages/db` by its path.
          compilerOptions: { types: ["node"], rootDir: "../.." },
          include: ["src"],
        },
        null,
        2,
      )}\n`,
    },
  );
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}
