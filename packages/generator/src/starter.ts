import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { GeneratedFile } from "./generate";
import {
  BASE,
  baseFiles,
  type BaseOptions,
  checkedName,
  generateMonorepo,
  testsAfter,
} from "./monorepo";
import { ALL_PIECES, type Piece, sharesOf, withNeeds } from "./pieces";
import { formatFiles } from "./project";
import { type ProjectShape, rawProjectFiles } from "./starter-raw";

export type { ProjectShape };

/**
 * The files of a project with no part of its own yet: its core, its pieces and its applications
 * (ADR 0025). With no piece, the core alone: what an empty TypeScript repository needs.
 */
export async function projectFiles(
  title: string,
  shape: ProjectShape,
  options?: BaseOptions,
): Promise<GeneratedFile[]> {
  return formatFiles(rawProjectFiles(title, shape, options));
}

/** A file a piece writes: `before`, what the project was given of it without the piece, if any. */
export interface PieceFile extends GeneratedFile {
  before: string | undefined;
}

/**
 * What a project of the shape `has` gets with the piece `piece`, and those it needs: the files the
 * project lacks, and those the pieces share, as they become. Whoever writes them merges the
 * latter from `before`, as the project may have changed its own.
 */
export async function pieceFiles(
  title: string,
  piece: Piece,
  has: ProjectShape,
  apps: ProjectShape["apps"] = has.apps,
  options?: BaseOptions,
): Promise<PieceFile[]> {
  const before = new Map(
    (await projectFiles(title, has, options)).map((file) => [file.path, file.content]),
  );
  const after = await projectFiles(title, { pieces: [...has.pieces, piece], apps }, options);
  return after
    .filter((file) => before.get(file.path) !== file.content)
    .map((file) => ({ ...file, before: before.get(file.path) }));
}

/** Where each host reads the CI of a repository. */
export const CI_FILES = { github: ".github/workflows/ci.yml", gitlab: ".gitlab-ci.yml" } as const;

/** The CI file of a host, for a project with `pieces`: what linking adds to one made without. */
export function ciFile(
  host: keyof typeof CI_FILES,
  pieces: Iterable<Piece>,
  options?: BaseOptions,
): GeneratedFile {
  const path = CI_FILES[host];
  const text = readFileSync(join(options?.base ?? BASE, path), "utf8");
  return { path, content: sharesOf(text, withNeeds(pieces), path) };
}

/**
 * The monorepo a project starts from in the platform: the base, and one application of the type
 * `api` in `apps/<app>`, with no workflow yet, formatted as the project formats its code.
 */
export function starterFiles(
  title: string,
  app: string,
  options?: BaseOptions,
  extra: Iterable<Piece> = [],
): Promise<GeneratedFile[]> {
  const { files } = generateMonorepo(
    {
      project: { format_version: 1, version: 1, name: title },
      apps: [{ id: app, version: 1, type: "api" }],
      tables: [],
      events: [],
      workflows: [],
      blocks: [],
    },
    undefined,
    { ...options, pieces: new Set([...ALL_PIECES, ...extra]) },
  );
  return formatFiles(files);
}

/**
 * The files of one more application of the type `api`, in `apps/<app>` of the monorepo of the
 * project `title`, which has the applications `others` already: its tests run after theirs, as
 * the apps share the database of the tests. `port` is where it listens on a developer's machine.
 * It takes the share of the `pieces` the project has, all of them when not said. Formatted as the
 * base formats its code.
 */
export async function applicationFiles(
  title: string,
  app: { id: string; port: number },
  others: readonly string[],
  options?: BaseOptions,
  pieces?: Iterable<Piece>,
): Promise<GeneratedFile[]> {
  const all = pieces === undefined ? ALL_PIECES : withNeeds([...pieces, "api"]);
  const { files } = generateMonorepo(
    {
      project: { format_version: 1, version: 1, name: title },
      apps: [{ id: app.id, version: 1, type: "api", port: app.port }],
      tables: [],
      events: [],
      workflows: [],
      blocks: [],
    },
    undefined,
    { ...options, pieces: all },
  );
  const folder = `apps/${app.id}/`;
  const turbo = `${folder}turbo.jsonc`;
  const mine = files
    .filter((file) => file.path.startsWith(folder))
    .map((file) =>
      // With no database, the apps share none: nothing to order.
      file.path === turbo && all.has("database")
        ? {
            ...file,
            content: testsAfter(
              file.path,
              file.content,
              others.map((other) => [
                `${other}#test`,
                "The apps share the database of the tests: one after the other.",
              ]),
            ),
          }
        : file,
    );
  // The options of the base's formatter, which the app's folder does not hold.
  const formatter = files.filter((file) => file.path === ".oxfmtrc.json");
  return (await formatFiles([...mine, ...formatter])).filter((file) =>
    file.path.startsWith(folder),
  );
}

/**
 * What the tool writes today for a project it made: the base, named after `title`, and the folder
 * of each of its applications, as if each were alone (ADR 0030). What a project has of it is
 * brought up to date from there, so the order of their tests, which is the project's, is left out.
 * Only the share of the `pieces` the project has: an update brings it no other.
 */
export async function toolFiles(
  title: string,
  apps: readonly { id: string; port: number }[],
  options?: BaseOptions,
  pieces: Iterable<Piece> = ALL_PIECES,
): Promise<GeneratedFile[]> {
  const all = withNeeds(apps.length > 0 ? [...pieces, "api"] : pieces);
  const files = new Map<string, GeneratedFile>();
  // The base needs an application; with none in the project, the base alone is kept.
  for (const app of apps.length > 0 ? apps : [{ id: "api", port: 3000 }]) {
    const { files: some } = generateMonorepo(
      {
        project: { format_version: 1, version: 1, name: title },
        apps: [{ id: app.id, version: 1, type: "api", port: app.port }],
        tables: [],
        events: [],
        workflows: [],
        blocks: [],
      },
      undefined,
      { ...options, pieces: all },
    );
    for (const file of some) {
      if (apps.length > 0 || !file.path.startsWith("apps/")) files.set(file.path, file);
    }
  }
  return formatFiles([...files.values()]);
}

/**
 * The files of an application of a guest kind (ADR 0032), in `apps/<app>`: the folder `model` of
 * its extension, with the names of the project and of the app put in. It brings its own libraries
 * in its folder, so no piece of the project comes with it.
 */
export function guestApplicationFiles(
  title: string,
  model: string,
  app: { id: string; port: number },
): GeneratedFile[] {
  const name = checkedName(title);
  return baseFiles(model).map((path) => ({
    path: `apps/${app.id}/${relative(model, path).replaceAll("\\", "/")}`,
    content: readFileSync(path, "utf8")
      .replaceAll("{{PROJECT_NAME}}", name)
      .replaceAll("{{PROJECT_TITLE}}", () => title)
      .replaceAll("{{APP_NAME}}", app.id)
      .replaceAll("{{APP_PORT}}", String(app.port)),
  }));
}
