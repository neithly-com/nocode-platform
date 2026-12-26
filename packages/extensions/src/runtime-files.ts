import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { RuntimeFile } from "./project-runtime";

/** What the runtime makes the tables of the extensions with: only where the project has a database. */
const WITH_DRIZZLE = "src/table/index.ts";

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
          ...(path === WITH_DRIZZLE ? { needs: "drizzle-orm" as const } : {}),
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
          compilerOptions: { types: ["node"] },
          include: ["src"],
        },
        null,
        2,
      )}\n`,
    },
  );
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}
