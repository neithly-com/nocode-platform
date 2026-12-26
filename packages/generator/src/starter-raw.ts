import { schemaSource } from "./assembly";
import type { GeneratedFile } from "./generate";
import { type BaseOptions, baseOf, checkedName, generateMonorepo } from "./monorepo";
import { type Piece, withNeeds } from "./pieces";

/** What a project is made of: its pieces (those they need come with them), and its APIs. */
export interface ProjectShape {
  pieces: Iterable<Piece>;
  apps?: readonly { id: string; port: number }[];
}

/**
 * The files of a project with no part of its own yet: its core, its pieces and its applications
 * (ADR 0025). With no piece, the core alone: what an empty TypeScript repository needs.
 */
export function rawProjectFiles(
  title: string,
  { pieces, apps = [] }: ProjectShape,
  options?: BaseOptions,
): GeneratedFile[] {
  const all = withNeeds(apps.length > 0 ? [...pieces, "api"] : pieces);
  if (all.has("api") && apps.length === 0) {
    throw new Error("An API is a piece with an application: say which");
  }
  if (apps.length > 0) {
    const { files } = generateMonorepo(
      {
        project: { format_version: 1, version: 1, name: title },
        // The first one is the main app; the others list the modules they serve, none yet.
        apps: apps.map(({ id, port }, index) => ({
          id,
          version: 1,
          type: "api",
          port,
          ...(index > 0 && { modules: [] }),
        })),
        tables: [],
        events: [],
        workflows: [],
        blocks: [],
      },
      undefined,
      { ...options, pieces: all },
    );
    return files;
  }
  checkedName(title);
  return [
    ...baseOf(title, [], options, all),
    ...(all.has("database")
      ? [
          {
            path: "packages/db/src/schema.ts",
            content: schemaSource([], all.has("engine"), all.has("users")),
          },
        ]
      : []),
  ];
}
