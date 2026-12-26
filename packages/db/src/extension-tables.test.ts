import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { planInstall } from "@repo/extensions/apply";
import { buildPlans } from "@repo/extensions/build";
import { extensionSchema } from "@repo/extensions/extension";
import { expect, it, onTestFinished } from "vitest";

const DRIZZLE_KIT = join(import.meta.dirname, "../node_modules/drizzle-kit/bin.cjs");

/** An extension with a table `users`, an enum `status` and an index `by_state`, as another has. */
const users = (exported: string) => `import { table } from "@neithly-com/sdk/table";
import { index, pgEnum, uuid } from "drizzle-orm/pg-core";

export const status = pgEnum("status", ["on", "off"]);

${exported} table("users", { id: uuid().primaryKey(), state: status() }, (t) => [
  index("by_state").on(t.state),
]);
`;

it("makes one migration of two extensions that both have users (#1969)", () => {
  // In the package, whose drizzle-orm the files import.
  const dir = mkdtempSync(join(import.meta.dirname, "../.extension-tables-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const files = new Map([
    ["pnpm-workspace.yaml", "catalog:\n  drizzle-orm: 1.0.0-rc.5\n  zod: ^4.6.7\n"],
    ["apps/api/package.json", "{}"],
    ["apps/api/src/app.module.ts", "@Module({ imports: [] })\nexport class AppModule {}\n"],
    ["packages/db/src/schema.ts", "export {};\n"],
  ]);
  for (const [id, exported] of [
    ["ada/shop", "export const users ="],
    ["bob/club", "export default"],
  ] as const) {
    const sources: Record<string, string> = { "src/users.table.ts": users(exported) };
    const built = buildPlans({ id, targets: ["nestjs"] }, sources);
    expect(built.problems).toEqual([]);
    const { changes, problems } = planInstall({
      extension: extensionSchema.parse({
        manifest: 2,
        kind: "module",
        id,
        name: id,
        version: "1.0.0",
        targets: ["nestjs"],
      }),
      plan: built.plans[0]!.plan,
      settings: {},
      apps: [{ folder: "api", kind: "nestjs" }],
      source: { repository: id, folder: "", commit: "c".repeat(40) },
      extensionFile: (path) => sources[path],
      projectFile: (path) => files.get(path),
      sdkFiles: [],
    });
    expect(problems).toEqual([]);
    for (const { path, content } of changes) {
      if (content !== null) files.set(path, content);
    }
  }
  const packages = {
    "node_modules/@repo/extension-sdk/package.json": `{ "type": "module", "exports": { "./table": "./table.ts" } }`,
    "node_modules/@repo/extension-sdk/table.ts": `import { snakeCase } from "drizzle-orm/pg-core";\nexport const table = snakeCase.table;\n`,
  };
  for (const [path, content] of [...files, ...Object.entries(packages)]) {
    const target = join(dir, path.replace(/^packages\/(?=ada--|bob--)/, "node_modules/@repo/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  writeFileSync(
    join(dir, "drizzle.config.ts"),
    `export default { dialect: "postgresql", schema: "./packages/db/src/schema.ts", out: "./migrations" };\n`,
  );

  execFileSync(process.execPath, [DRIZZLE_KIT, "generate"], { cwd: dir, stdio: "pipe" });

  const [migration] = readdirSync(join(dir, "migrations"));
  const sql = readFileSync(join(dir, "migrations", migration!, "migration.sql"), "utf8");
  const made = [...sql.matchAll(/CREATE (TYPE|TABLE|INDEX) "(\w+)"/g)].map(
    ([, what, name]) => `${what} ${name}`,
  );
  expect(made.toSorted()).toEqual([
    "INDEX club_by_state",
    "INDEX shop_by_state",
    "TABLE club_users",
    "TABLE shop_users",
    "TYPE club_status",
    "TYPE shop_status",
  ]);
}, 60_000);
