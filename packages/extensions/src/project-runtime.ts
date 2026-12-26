/**
 * What a project holds of the runtime of the extensions, from the files the tool ships
 * (`./runtime-files`): all of them but those that need a package the project may not have.
 */

/** A file of the runtime, and the package of the project it cannot do without, if any. */
export type RuntimeFile = { path: string; content: string; needs?: "drizzle-orm" };

/**
 * The files of the runtime before it had a folder per subject. A project that still has them would
 * not pass its checks: they import names the new `src/index.ts` no longer gives.
 */
export const FORMER_RUNTIME_FILES = ["src/nestjs.ts", "src/openapi.ts", "src/runtime.ts"] as const;

/** The file that gives the runtime the types of the tables of the project (ADR 0100). */
const TYPES_FILE = "src/table/project.ts";
/**
 * By a path and not by `@repo/db`, which depends on the extensions, which depend on this package:
 * Turborepo refuses the cycle.
 */
const TYPES = `// Written by the tool: what packages/db/src/table-types.ts says, for the extensions.
export { types } from "../../../db/src/table-types";
`;

/** Has the checks of the runtime, and of the extensions that use it, run again when a table changes. */
export const RUNTIME_TURBO = "turbo.json";
const INPUTS = ["$TURBO_DEFAULT$", "$TURBO_ROOT$/packages/db/src/**"];
const TURBO = {
  extends: ["//"],
  tasks: {
    transit: { inputs: INPUTS },
    lint: { inputs: [...INPUTS, "$TURBO_ROOT$/oxlint.config.ts"] },
    typecheck: { inputs: INPUTS },
  },
};

/**
 * The files to write in the runtime of a project, `null` for one to remove. `types` says that an
 * extension of the project works on its tables.
 */
export function projectRuntime(
  files: readonly RuntimeFile[],
  { database, types = false }: { database: boolean; types?: boolean },
): { path: string; content: string | null }[] {
  const shipped = new Set(files.map((file) => file.path));
  const drizzle = database && files.some((file) => file.needs === "drizzle-orm");
  return [
    ...files
      .filter((file) => file.needs === undefined || database)
      .map(({ path, content }) => ({
        path,
        content:
          path === TYPES_FILE && types
            ? TYPES
            : path === "package.json" && drizzle
              ? withDrizzle(content)
              : content,
      })),
    { path: RUNTIME_TURBO, content: types ? `${JSON.stringify(TURBO, null, 2)}\n` : null },
    ...FORMER_RUNTIME_FILES.filter((path) => !shipped.has(path)).map((path) => ({
      path,
      content: null,
    })),
  ];
}

/** The manifest with the package the tables of the extensions are made with. */
function withDrizzle(text: string) {
  const manifest = JSON.parse(text) as { dependencies?: Record<string, string> };
  manifest.dependencies = { "drizzle-orm": "catalog:", ...manifest.dependencies };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
