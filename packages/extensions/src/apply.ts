import {
  PERMISSIONS_FILE,
  PERMISSIONS_ID,
  ROLES_FILE,
  SCOPE_ID,
  adoptRoles,
  droppedSpellings,
  markScoped,
} from "./adopt-roles";
import { askedBefore, askedBy, catalogEntries, catalogOf, withCatalog } from "./catalog";
import { dependantsOf, lockProblems } from "./dependencies";
import { brokenEvent, eventFileProblem, eventName, KEPT_IN_PACKAGE } from "./event-files";
import type { Extension } from "./extension";
import {
  columnNames,
  goneNames,
  type GoneName,
  personalColumns,
  type VersionNames,
} from "./gone-names";
import { hookNeeds, missingHookPoints } from "./hook-points";
import {
  BASE_ADDRESS,
  type Lock,
  LOCK_FILE,
  lockText,
  type LockedExtension,
  type LockedOverride,
  moduleOf,
  readLock,
} from "./lock";
import { messageText } from "./messages";
import { eventConstant, nodeFunction, nodesObject } from "./node-names";
import { type Plan, planKey } from "./plan";
import { projectRuntime, type RuntimeFile } from "./project-runtime";
import { readLocales, sayIn, type Words } from "./screens";
import { answerFile, answerTemplate, PROJECT_ANSWERS, SERVICES, unanswered } from "./services";
import { asInstalled, databaseNames, isShortWriting } from "./short-writing";
import { LOCKED_KIND, SOCKETS } from "./sockets";
import {
  exportLine,
  nameInKey,
  type TableExport,
  tableExports,
  writtenExports,
} from "./table-names";
import {
  columnsOf,
  renameTable,
  type TableRename,
  tableNameOf,
  type TypedColumn,
  typedColumnsOf,
} from "./tables";

/**
 * What installing an extension writes in a project (ADR 0051), worked out from its plan and the
 * files of the project, without writing anything: the API commits the changes in a branch, the
 * console shows them first. Browser-safe and pure, so that both see the same thing.
 *
 * The extension writes only in its own package, `packages/<slug>` (`@repo/<slug>`). What links the
 * rest of the project to it the tool writes itself, from the lock file `neithly-studio.extensions.json`:
 *
 * - what the socket of its kind writes in an application (`./sockets`);
 * - `packages/db/src/extensions.ts`, the tables of the extensions, and once its export from
 *   `schema.ts`;
 * - the dependencies of the packages, the catalog, the variables of `.env.example`.
 */

export { askedBy, catalogOf } from "./catalog";
export { type Lock, LOCK_FILE, type LockedExtension, readLock } from "./lock";
export { eventName } from "./event-files";
export { type PluggedHook, pluggedHooks } from "./hook-points";
export { eventConstant } from "./node-names";
export { answerFile } from "./services";
export { appRegistry, engineFile, withExtensionsModule } from "./sockets/nestjs";

/** The name of the lock before the rename: read, and replaced at the next change. */
export const OLD_LOCK_FILE = "nocode.extensions.json";
/** The script of a generated project that reads the lock, which a project keeps as it was made. */
const BOOTSTRAP = "scripts/bootstrap.ts";

/** The files of a project `saveLock` needs, beside the lock itself. */
export const LOCK_FILES = [LOCK_FILE, OLD_LOCK_FILE, BOOTSTRAP];

/** The text of the lock of a project, under either of its names. */
export const lockSource = (projectFile: (path: string) => string | undefined) =>
  projectFile(LOCK_FILE) ?? projectFile(OLD_LOCK_FILE);
/** Where the tables of a module removed without its data are kept, by slug. */
export const KEPT_FOLDER = "packages/db/src/kept";
/** What `packages/db` exports of the tables of the extensions. */
const DB_EXTENSIONS = "packages/db/src/extensions.ts";
/** Where the runtime of the extensions lives in a project: the tool's, written again on each change. */
export const SDK_FOLDER = "packages/extension-sdk";

export type Change = { path: string; content: string | null };

/** An application of the project the extension is added to: its folder in `apps/` and its kind. */
export type TargetApp = { folder: string; kind: string };

/** The files of the runtime package of the tool, by their path in it. */
export type SdkFiles = readonly RuntimeFile[];

export type InstallInput = {
  extension: Extension;
  plan: Plan;
  settings: Record<string, boolean | string>;
  apps: readonly TargetApp[];
  source: LockedExtension["source"];
  /** A file of the extension's folder, by its path there. */
  extensionFile: (path: string) => string | undefined;
  /** A file of the project, at the head of the branch the install starts from. */
  projectFile: (path: string) => string | undefined;
  sdkFiles: SdkFiles;
  /**
   * The address all its routes are mounted under (`/billing`). Absent keeps what an update finds in
   * the lock; an empty string takes it away (ADR 0103).
   */
  baseAddress?: string;
  /**
   * A file of the version installed before, read again from its release: the base of a three-way
   * merge when the person changed a file the new version changes too. Absent for a first install.
   */
  baseFile?: (path: string) => string | undefined;
  /**
   * What the person renamed of the tables, by the name the module gives them (R17): written into
   * their files on a first install. On an update the file already holds them, and the merge keeps them.
   */
  renames?: Record<string, TableRename>;
  /**
   * Why it is installed: asked for, or brought by an extension that needs it (ADR 0091). An update
   * keeps what the lock says.
   */
  reason?: "chosen" | "dependency";
  /**
   * The services the person lets it use, of those it asks for (ADR 0104). An update keeps what was
   * agreed to, and a service it did not ask for before waits for an agreement of its own.
   */
  allow?: readonly string[];
  /**
   * Whether the lock as it would be is judged as a whole: what each extension needs is there and
   * none refuses another. `planInstallSet` turns it off for each step and judges the last.
   */
  checkRelations?: boolean;
  /**
   * The files of the project whose code names an event, by the constant it has there (ADR 0097): one
   * the new version drops stays declared for them. Undefined when it could not be told: it stays.
   */
  eventUsers?: (constant: string) => readonly string[] | undefined;
  /**
   * Whether the project uses a package anywhere but in its extensions: then its version is the
   * project's to choose. Unknown means it does. The other extensions are read from the project.
   */
  usedInProject?: (name: string) => boolean;
  /** The file of the project that declares a table of this name, but those of the extensions. */
  tableInProject?: (name: string) => string | undefined;
  /** What the extensions written with this one ask for, by key: they change version together. */
  together?: ReadonlyMap<string, Record<string, string>>;
};

/** A file both the person and the new version changed: merged as git does by the caller. */
export type FileMerge = {
  path: string;
  ancestor: string;
  ours: string;
  theirs: string;
  /** What names the new version in the conflict marks of the merge: the update, not "someone else". */
  labels: { ours: string; theirs: string };
};

export type InstallResult = {
  changes: Change[];
  lock: Lock;
  /** Why it cannot be installed as asked: nothing should be written. */
  problems: string[];
  /** What the person should know, which does not stop the install. */
  warnings: string[];
  /**
   * The files to merge before writing: their change holds the new version until then. Pure code
   * cannot merge texts; the API asks the executor (ADR 0034).
   */
  merges: FileMerge[];
  /** The tables it brings with the names they will have, for the console to let a person rename them. */
  tables: { original: string; name: string; columns: TypedColumn[] }[];
  /** What each extension updated no longer has, by its key: rows and values that would be lost. */
  gone: { key: string; names: GoneName[] }[];
};

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
/** The names `declared` gives the table and the columns that `content` declares too. */
function namesOf(declared: string, content: string): TableRename {
  const names = new Map(columnsOf(declared).map((column) => [column.key, column.name]));
  const columns = columnsOf(content).flatMap((column) => {
    const name = names.get(column.key);
    return name === undefined || name === column.name ? [] : [[column.key, name] as const];
  });
  const name = tableNameOf(declared);
  return { ...(name === undefined ? {} : { name }), columns: Object.fromEntries(columns) };
}

/** The name of a kept table file in its folder: its name without folders nor extension. */
const keptName = (file: string) => file.split("/").at(-1)!.replace(/\.ts$/, "");
/** Where the declaration of a kept table of `slug` is, from its file in the module. */
export const keptPath = (slug: string, file: string) =>
  `${KEPT_FOLDER}/${slug}/${keptName(file)}.ts`;
/**
 * Writes the lock under its name. A project made before the rename loses the old file, and its
 * bootstrap script, which reads the lock for the secrets of Local, is told the new name.
 */
function saveLock(changes: Changes, projectFile: (path: string) => string | undefined, lock: Lock) {
  changes.set(LOCK_FILE, lockText(lock));
  if (projectFile(OLD_LOCK_FILE) === undefined) return;
  changes.set(OLD_LOCK_FILE, null);
  const bootstrap = changes.get(BOOTSTRAP);
  // A script that already knows the new name reads both: it is left as the tool wrote it.
  if (bootstrap !== undefined && !bootstrap.includes(LOCK_FILE)) {
    changes.set(BOOTSTRAP, bootstrap.replaceAll(OLD_LOCK_FILE, LOCK_FILE));
  }
}

/** Changes kept by path: the last one written wins, as several steps may touch one file. */
class Changes {
  private readonly byPath = new Map<string, string | null>();
  private readonly read: (path: string) => string | undefined;

  // Not a parameter property: check-project runs this file with Node, which only strips the types.
  constructor(read: (path: string) => string | undefined) {
    this.read = read;
  }

  /** The file as the changes so far leave it. */
  get(path: string) {
    if (this.byPath.has(path)) return this.byPath.get(path) ?? undefined;
    return this.read(path);
  }

  set(path: string, content: string | null) {
    if (content !== null && this.read(path) === content) this.byPath.delete(path);
    else this.byPath.set(path, content);
  }

  list(): Change[] {
    return [...this.byPath].map(([path, content]) => ({ path, content }));
  }
}

/** A `package.json` with `dependencies` added, as `workspace:*` or `catalog:`. */
function withDependencies(text: string, dependencies: Record<string, string>) {
  const manifest = JSON.parse(text) as { dependencies?: Record<string, string> };
  const merged = { ...manifest.dependencies };
  for (const [name, range] of Object.entries(dependencies)) merged[name] ??= range;
  manifest.dependencies = Object.fromEntries(
    Object.entries(merged).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return json(manifest);
}

/**
 * The tables of the extensions, exported by the schema of `packages/db`, each under a name no other
 * extension has (`table-names.ts`). `exportsOf`: what a table file exports. Unknown for the files of
 * an extension that does not change here, whose lines stay as `registry`, the file so far, has them.
 */
function dbRegistry(
  lock: Lock,
  exportsOf: (path: string, slug: string) => readonly TableExport[] | undefined,
  registry: string,
) {
  const written = writtenExports(registry);
  const line = (from: string, path: string, key: string) => {
    const exports = exportsOf(path, nameInKey(key)) ?? [];
    // Exports that cannot be read are given whole: a table left out would be dropped.
    return exportLine(from, exports) ?? written.get(from) ?? `export * from "${from}";`;
  };
  const lines = [
    ...Object.entries(lock.extensions)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([key, locked]) =>
        locked.tables.map(({ file }) => line(moduleOf(key, file), `packages/${key}/${file}`, key)),
      ),
    ...Object.entries(lock.kept ?? {})
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([key, kept]) =>
        kept.tables.map(({ file }) =>
          line(`./kept/${key}/${keptName(file)}`, keptPath(key, file), key),
        ),
      ),
  ];
  return [
    "// Written by the tool from neithly-studio.extensions.json (ADR 0051): the tables of the extensions.",
    ...lines,
    ...(lines.length === 0 ? ["export {};"] : []),
    "",
  ].join("\n");
}

/** The package.json of the package of an extension in the project, with a `tsconfig.json` or not. */
function packageManifest(
  slug: string,
  dependencies: Record<string, string>,
  tsconfig: string | undefined,
) {
  return json({
    name: `@repo/${slug}`,
    private: true,
    type: "module",
    exports: { "./*": "./*.ts" },
    dependencies: Object.fromEntries(
      Object.entries(dependencies).sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
    ...(tsconfig === undefined
      ? {}
      : { devDependencies: { "@repo/tsconfig": "workspace:*", "@types/node": "catalog:" } }),
  });
}

/** Whether a file of a plan goes to the project, for the kinds of its applications. */
const forApps = (target: string | undefined, apps: readonly TargetApp[]) =>
  target === undefined || apps.some((app) => app.kind === target);

/** A JSON value with its keys sorted. */
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, each]) => [key, sorted(each)]),
        )
      : value;

/** Whether a file says the same: a JSON file whatever the way the project's formatter left it. */
function sameFile(path: string, now: string | undefined, next: string) {
  if (now === undefined || now === next || !path.endsWith(".json")) return now === next;
  try {
    return JSON.stringify(sorted(JSON.parse(now))) === JSON.stringify(sorted(JSON.parse(next)));
  } catch {
    return false;
  }
}

/** The names of the nodes and of the events that are the same, in an application or an extension. */
function sameNames(lock: Lock, folders: readonly string[]) {
  const problems = new Set<string>();
  for (const folder of folders) {
    const objects = new Map<string, string>();
    const constants = new Map<string, string>();
    for (const [key, locked] of Object.entries(lock.extensions)) {
      if (!locked.apps.includes(folder)) continue;
      for (const { file } of locked.events ?? []) {
        const name = eventConstant(key, file);
        const same = constants.get(name);
        if (same) {
          problems.add(
            messageText({ code: "sameFunction", file: `${key}/${file}`, other: same, name }),
          );
        }
        constants.set(name, `${key}/${file}`);
      }
      if (locked.nodes.length === 0) continue;
      const object = nodesObject(key);
      const other = objects.get(object);
      if (other) problems.add(`The nodes of ${key} and of ${other} would both be called ${object}`);
      objects.set(object, key);
      const functions = new Map<string, string>();
      for (const { file } of locked.nodes) {
        const name = nodeFunction(file);
        const same = functions.get(name);
        if (same) problems.add(`${file} and ${same} would both be called ${object}.${name}`);
        functions.set(name, file);
      }
    }
  }
  return [...problems];
}

/** Where a route of `locked` answers, under its base address (the global prefix is the project's). */
const addressOf = (locked: LockedExtension, path: string) =>
  `${locked.baseAddress ?? ""}${path === "/" && locked.baseAddress ? "" : path}`;

/**
 * A path as the requests that match it see it: neither the names of its parameters, nor its case,
 * nor a slash at its end make a difference to Express.
 */
const shapeOf = (path: string) =>
  path
    .toLowerCase()
    .replace(/(.)\/$/, "$1")
    .replace(/:[a-z0-9_]+/g, ":");

/**
 * The routes of `key` another extension of the same application answers already, the paths the person
 * gave included: the first one mounted would answer, and the other never.
 */
function takenRoutes(lock: Lock, key: string) {
  const own = lock.extensions[key]!;
  const answered = (locked: LockedExtension) =>
    locked.routes.map(({ method, path }) => {
      const now = addressOf(locked, locked.overrides[`${method} ${path}`]?.path ?? path);
      return { at: `${method} ${now}`, shape: `${method} ${shapeOf(now)}` };
    });
  return Object.entries(lock.extensions).flatMap(([other, locked]) => {
    if (other === key || !locked.apps.some((app) => own.apps.includes(app))) return [];
    const theirs = new Set(answered(locked).map((route) => route.shape));
    return answered(own)
      .filter((route) => theirs.has(route.shape))
      .map(
        (route) =>
          `${key} and ${other} would both answer ${route.at}: give that route of ${other} another path first`,
      );
  });
}

/**
 * Writes the files the lock says, for every application it names, and the runtime they import: a
 * list written today may use what the runtime copied by an older tool lacks (ADR 0068).
 */
function writeRegistries(
  changes: Changes,
  lock: Lock,
  apps: Iterable<string>,
  sdkFiles: SdkFiles,
  problems: string[],
  merges: readonly FileMerge[] = [],
) {
  const database = catalogOf(changes.get("pnpm-workspace.yaml") ?? "").has("drizzle-orm");
  for (const file of projectRuntime(sdkFiles, { database })) {
    const path = `${SDK_FOLDER}/${file.path}`;
    const now = changes.get(path);
    if (file.content === null) {
      if (now !== undefined) changes.set(path, null);
    } else if (!sameFile(path, now, file.content)) changes.set(path, file.content);
  }
  for (const folder of apps) {
    // Asked of its code, a service has a file to fill in, in each application with an extension.
    const isUsed = Object.values(lock.extensions).some((locked) => locked.apps.includes(folder));
    for (const [service, who] of Object.entries(lock.services ?? {})) {
      const path = answerFile(folder, service);
      if (isUsed && who === PROJECT_ANSWERS && changes.get(path) === undefined) {
        changes.set(path, answerTemplate(service));
      }
    }
    const { files, problem } = SOCKETS[LOCKED_KIND]!(lock, folder, (path) => changes.get(path));
    for (const file of files) changes.set(file.path, file.content);
    if (problem !== undefined) problems.push(problem);
  }
  const anyTable =
    Object.values(lock.extensions).some((locked) => locked.tables.length > 0) ||
    Object.keys(lock.kept ?? {}).length > 0;
  if (anyTable || changes.get(DB_EXTENSIONS) !== undefined) {
    const exportsOf = (path: string, slug: string) => {
      const content = changes.get(path);
      if (content === undefined) return undefined;
      const merge = merges.find((each) => each.path === path);
      const exports = tableExports(path, content, slug);
      if (merge === undefined) return exports;
      // The merge comes after: what the person exports of their own is still in the file then.
      const known = new Set(
        [...exports, ...tableExports(path, merge.ancestor, slug)].map(({ name }) => name),
      );
      const own = tableExports(path, merge.ours, slug).filter(({ name }) => !known.has(name));
      return [...exports, ...own];
    };
    const registry = changes.get(DB_EXTENSIONS) ?? "";
    changes.set(DB_EXTENSIONS, dbRegistry(lock, exportsOf, registry));
  }
}

/** How many random bytes the manifest asks for the secret `env`, when it asks to generate it. */
export function generatedBytes(extension: Extension, env: string) {
  if (extension.kind !== "module") return undefined;
  for (const setting of Object.values(extension.settings ?? {})) {
    if (setting.type === "secret" && setting.env === env) return setting.generate;
  }
  return undefined;
}

/** The settings of the extension kept in a variable, by name, as the SDK reads them. */
function variablesOf(extension: Extension): NonNullable<LockedExtension["variables"]> {
  if (extension.kind !== "module") return {};
  return Object.fromEntries(
    Object.entries(extension.settings ?? {}).flatMap(([name, setting]) => {
      if (!("env" in setting)) return [];
      const { env, type } = setting;
      const said =
        setting.type === "secret" ? { length: setting.generate } : { default: setting.default };
      return [[name, { env, type, ...said }]];
    }),
  );
}

/** The base address as the lock keeps it, or why it is not one: nothing when there is none. */
function baseOf(base: string | undefined, problems: string[]) {
  if (base === undefined || base === "") return {};
  if (!BASE_ADDRESS.test(base)) {
    problems.push(
      `The base address ${base} is not valid: start with a slash and use letters, digits, - and _ only, like /billing`,
    );
    return {};
  }
  return { baseAddress: base };
}

/** What installing `input.extension` writes, or why it cannot. */
export function planInstall(input: InstallInput): InstallResult {
  const { extension, plan, apps, settings } = input;
  // Its package and its entry in the lock go by its owner and its name (`owner--name`).
  const slug = extension.key;
  const problems: string[] = [];
  const warnings: string[] = [];
  const changes = new Changes(input.projectFile);
  const lock = readLock(lockSource(input.projectFile));
  const previous = lock.extensions[slug];
  const folder = `packages/${slug}`;

  if (extension.kind !== "module") problems.push(`${extension.id} is not a module`);
  // Its tables, variables and routes start with its name: two of one name would take the same.
  const namesake = Object.keys(lock.extensions).find(
    (key) => key !== slug && (key === extension.slug || key.endsWith(`--${extension.slug}`)),
  );
  if (namesake !== undefined) {
    problems.push(
      `${namesake} is in the project already: ${extension.id} has its name, so its tables and variables would be the same`,
    );
  }
  if (previous === undefined && input.projectFile(`${folder}/package.json`) !== undefined) {
    problems.push(`${folder} is already in the project, and is not ${extension.id}`);
  }
  if (apps.length === 0) problems.push("Choose at least one application");
  for (const app of apps) {
    if (!(extension.targets ?? []).includes(app.kind)) {
      problems.push(
        `apps/${app.folder} is a ${app.kind} application: ${extension.name} is for ${(extension.targets ?? []).join(", ")}`,
      );
    } else problems.push(...missingHookPoints(plan, app.kind, `apps/${app.folder}`));
  }

  // Nothing more to say of a module that cannot go where it is asked.
  if (problems.length > 0) {
    return { changes: [], lock, problems, warnings, merges: [], tables: [], gone: [] };
  }

  // Tables kept by an earlier removal: the package declares them again, under the names they had,
  // or the rows would be left behind by the next migration.
  const kept = new Map<string, string>();
  for (const table of lock.kept?.[slug]?.tables ?? []) {
    const path = keptPath(slug, table.file);
    const declared = input.projectFile(path);
    if (declared !== undefined) kept.set(table.file, declared);
    changes.set(path, null);
  }
  if (lock.kept?.[slug]) {
    delete lock.kept[slug];
    if (Object.keys(lock.kept).length === 0) delete lock.kept;
  }

  // Two versions of an event are compared as the project holds them, edits of the person included.
  const eventsBefore = new Map(
    (previous?.events ?? []).map(({ file, label }) => [
      eventName(file),
      { file, label, text: input.projectFile(`${folder}/${file}`) },
    ]),
  );
  // Its files, those of the kinds of its applications. A file the person changed since the tool
  // wrote it keeps their change: taken as is when the new version leaves it alone, merged when
  // both changed it.
  const files: string[] = [];
  const merges: FileMerge[] = [];
  const shown: { original: string; file: string; name: string; content: string }[] = [];
  // The names of its enums and indexes the database has already, its kept tables included.
  const named = new Set(
    [
      ...(previous?.files ?? []).map((path) => input.projectFile(`${folder}/${path}`)),
      ...kept.values(),
    ].flatMap((text) => (text === undefined ? [] : databaseNames(text))),
  );
  const inProject = (path: string, text: string | undefined) =>
    text === undefined ? undefined : asInstalled(path, text, extension, named);
  const base = (path: string) => (previous ? inProject(path, input.baseFile?.(path)) : undefined);
  let short = false;
  for (const operation of plan.operations) {
    if (operation.op !== "files" || !forApps(operation.target, apps)) continue;
    for (const path of operation.paths) {
      const given = input.extensionFile(path);
      let theirs = inProject(path, given);
      if (theirs === undefined) {
        problems.push(`The extension lacks ${path}, which its plan copies`);
        continue;
      }
      files.push(path);
      short ||= path.endsWith(".ts") && isShortWriting(given ?? "");
      const target = `${folder}/${path}`;
      const ours = input.projectFile(target);
      const ancestor = base(path);
      if (path.endsWith(".event.ts")) {
        const problem = eventFileProblem(path, theirs);
        if (problem !== undefined) problems.push(problem);
        // What the person added to theirs stays through the merge: only the release is judged then.
        const was = eventsBefore.get(eventName(path));
        const before = was && (was.file === path ? (ancestor ?? was.text) : was.text);
        const field =
          before === undefined || problem !== undefined ? undefined : brokenEvent(before, theirs);
        if (field !== undefined) {
          const said = {
            name: extension.name,
            version: extension.version,
            event: eventName(path),
          };
          problems.push(
            messageText(
              field === "content"
                ? { code: "eventContent", ...said }
                : { code: "eventField", ...said, field },
            ),
          );
        }
      }
      const table = plan.operations.find((each) => each.op === "table" && each.file === path);
      if (table?.op === "table") {
        const before = kept.get(path);
        const had = before === undefined ? undefined : namesOf(before, theirs);
        const typed = input.renames?.[table.name];
        const renamed = renameTable(
          theirs,
          previous
            ? {}
            : {
                ...had,
                ...typed,
                // Column by column: one typed again leaves the others as they were kept.
                columns: { ...had?.columns, ...typed?.columns },
              },
        );
        if ("problems" in renamed) {
          problems.push(...renamed.problems.map((problem) => `${table.name}: ${problem}`));
          shown.push({
            original: table.name,
            file: path,
            name: tableNameOf(theirs) ?? table.name,
            content: theirs,
          });
        } else {
          theirs = renamed.content;
          // On an update, a name the person gave stays; one they left alone follows the author's.
          const isUntouched = ours === undefined || ancestor === undefined || ours === ancestor;
          const content = isUntouched ? theirs : ours;
          const own = tableNameOf(content);
          const isNamedByPerson = !isUntouched && own !== tableNameOf(ancestor);
          const name = (isNamedByPerson ? own : tableNameOf(theirs)) ?? table.name;
          shown.push({ original: table.name, file: path, name, content });
        }
      }
      if (ours !== undefined && ancestor !== undefined && ours !== ancestor && ours !== theirs) {
        if (theirs === ancestor) continue;
        merges.push({
          path: target,
          ancestor,
          ours,
          theirs,
          labels: { ours: "Today", theirs: `Update of ${extension.name} ${extension.version}` },
        });
      } else if (previous && ours !== undefined && ancestor === undefined && ours !== theirs) {
        warnings.push(
          `${target} is replaced: the version installed could not be read to keep your changes`,
        );
      }
      // The first install of Permissions keeps the roles the project already had (ADR 0092).
      if (extension.id === PERMISSIONS_ID && !previous && path === "data/permissions.json") {
        const roles = input.projectFile(ROLES_FILE);
        theirs = adoptRoles(theirs, roles);
        warnings.push(
          ...droppedSpellings(roles).map((spelling) =>
            messageText({ code: "spellingDropped", ...spelling }),
          ),
        );
      }
      changes.set(target, theirs);
    }
  }
  // Scope narrows the rights of Permissions: the rules file says so, so that its removal closes them.
  const rules = changes.get(PERMISSIONS_FILE);
  if (extension.id === SCOPE_ID && rules === undefined) {
    warnings.push(
      `Permissions is not installed: Scope has no rules to mark, and narrows nothing until it is`,
    );
  }
  if (extension.id === SCOPE_ID && rules !== undefined) {
    const marked = markScoped(rules);
    if (marked === undefined) {
      warnings.push(
        `${PERMISSIONS_FILE} cannot be read: Scope is installed without its mark (scoped)`,
      );
    } else changes.set(PERMISSIONS_FILE, marked);
  }
  // An event the new version no longer has: declared as long as the code of the project names it, or
  // its triggers would name nothing, and the runs it started could not read their input again.
  const events = plan.operations.flatMap((each) =>
    each.op === "event" ? [{ file: each.file, label: each.label }] : [],
  );
  const sent = new Set(events.map(({ file }) => eventName(file)));
  const movedToKept = new Set<string>();
  for (const [name, { file, label, text }] of eventsBefore) {
    if (sent.has(name) || text === undefined) continue;
    const users = input.eventUsers?.(eventConstant(slug, file));
    if (users?.length === 0) continue;
    const said = { name: extension.name, version: extension.version, event: name };
    const keptFile = `${KEPT_IN_PACKAGE}${name}.event.ts`;
    if (file !== keptFile) {
      changes.set(`${folder}/${keptFile}`, text);
      movedToKept.add(file);
      warnings.push(
        messageText(
          users === undefined
            ? { code: "eventMaybeKept", ...said }
            : { code: "eventKept", ...said, files: users.join(", ") },
        ),
      );
    }
    files.push(keptFile);
    events.push({ file: keptFile, label });
  }
  for (const stale of previous?.files ?? []) {
    if (files.includes(stale)) continue;
    const target = `${folder}/${stale}`;
    const ours = input.projectFile(target);
    if (
      ours !== undefined &&
      base(stale) !== undefined &&
      ours !== base(stale) &&
      !movedToKept.has(stale)
    ) {
      warnings.push(`${target} is removed with your changes: the new version no longer has it`);
    }
    changes.set(target, null);
  }

  // Its dependencies, from the catalog of the project.
  const workspace = changes.get("pnpm-workspace.yaml") ?? "";
  const catalog = catalogOf(workspace);
  const wanted = askedBy(plan);
  const tables = plan.operations.flatMap((each) => (each.op === "table" ? [each] : []));
  const entries = catalogEntries({
    catalog,
    asked: wanted,
    before: previous && askedBefore(input.baseFile?.(`plans/${previous.plan}.json`)),
    usedElsewhere: (name) =>
      (input.usedInProject?.(name) ?? true) ||
      Object.keys(lock.extensions).some(
        (other) =>
          other !== slug &&
          name in dependenciesOf(input.projectFile, other) &&
          input.together?.get(other)?.[name] !== wanted[name],
      ),
    extension: extension.name,
  });
  problems.push(...entries.problems);
  warnings.push(...entries.warnings);
  const { dependencies: framework, tsconfig } = hookNeeds(plan);
  for (const needed of ["zod", ...(tables.length > 0 ? ["drizzle-orm"] : []), ...framework]) {
    if (!catalog.has(needed) && !(needed in entries.written)) {
      problems.push(
        messageText({ code: "missingPackage", package: needed, extension: extension.name }),
      );
    }
  }
  changes.set("pnpm-workspace.yaml", withCatalog(workspace, entries.written));
  const packageDependencies: Record<string, string> = {
    "@repo/extension-sdk": "workspace:*",
    zod: "catalog:",
    ...(tables.length > 0 ? { "drizzle-orm": "catalog:" } : {}),
    ...Object.fromEntries([...framework, ...Object.keys(wanted)].map((name) => [name, "catalog:"])),
  };
  changes.set(`${folder}/package.json`, packageManifest(slug, packageDependencies, tsconfig));
  const configPath = `${folder}/tsconfig.json`;
  if (tsconfig !== undefined) {
    changes.set(configPath, json({ extends: tsconfig, include: ["src"] }));
  } else if (input.projectFile(configPath) !== undefined) changes.set(configPath, null);

  // The applications: their dependencies (bundled code resolves its imports from the app), and
  // their variables.
  const variables = plan.operations.flatMap((each) => (each.op === "env" ? [each] : []));
  for (const app of apps) {
    const manifestPath = `apps/${app.folder}/package.json`;
    const manifest = changes.get(manifestPath);
    if (manifest === undefined) {
      problems.push(`apps/${app.folder} has no package.json`);
      continue;
    }
    changes.set(
      manifestPath,
      withDependencies(manifest, {
        "@repo/extension-sdk": "workspace:*",
        [`@repo/${slug}`]: "workspace:*",
        ...Object.fromEntries(
          Object.keys(packageDependencies)
            .filter((name) => !name.startsWith("@repo/"))
            .map((name) => [name, "catalog:"]),
        ),
      }),
    );
    const examplePath = `apps/${app.folder}/.env.example`;
    // A line still holding the default of the version installed follows the new one: left behind,
    // it would read as a value typed over it.
    const example = variables.reduce(
      (text, variable) => {
        const was = previous?.env.find((each) => each.name === variable.name)?.default;
        if (typeof was !== "string" || typeof variable.default !== "string") return text;
        // Whatever ends the line: CRLF, or nothing on the last one.
        const line = new RegExp(`^${variable.name}=${RegExp.escape(was)}(?=\\r?$)`, "m");
        return text.replace(line, () => `${variable.name}=${variable.default}`);
      },
      changes.get(examplePath) ?? "",
    );
    if (example !== (changes.get(examplePath) ?? "")) changes.set(examplePath, example);
    const missing = variables.filter(
      (variable) => !new RegExp(`^${variable.name}=`, "m").test(example),
    );
    if (missing.length > 0) {
      const lines = missing.map(
        (variable) => `${variable.name}=${variable.secret ? "" : (variable.default ?? "")}`,
      );
      const separator = example === "" || example.endsWith("\n") ? "" : "\n";
      changes.set(
        examplePath,
        `${example}${separator}# ${extension.name} (${extension.id})\n${lines.join("\n")}\n`,
      );
    }
  }

  // The tables, through packages/db.
  if (tables.length > 0) {
    const schemaPath = "packages/db/src/schema.ts";
    const schema = changes.get(schemaPath);
    if (schema === undefined) {
      problems.push(messageText({ code: "noDatabase" }));
    } else {
      if (!schema.includes(`from "./extensions"`)) {
        const separator = schema === "" || schema.endsWith("\n") ? "" : "\n";
        changes.set(schemaPath, `${schema}${separator}export * from "./extensions";\n`);
      }
      const dbManifest = changes.get("packages/db/package.json");
      if (dbManifest !== undefined) {
        changes.set(
          "packages/db/package.json",
          withDependencies(dbManifest, { [`@repo/${slug}`]: "workspace:*" }),
        );
      }
    }
  }

  const nameOf = (original: string, file: string) =>
    shown.find((each) => each.file === file)?.name ?? original;
  // Two tables of one name in a database: the second would fail at the migration.
  const takenBy = new Map(
    // Those of an extension removed without its data are still in the database.
    [...Object.entries(lock.kept ?? {}), ...Object.entries(lock.extensions)].flatMap(
      ([key, { tables: theirs }]) =>
        key === slug ? [] : theirs.map((table) => [table.name, key] as const),
    ),
  );
  const seen = new Set<string>();
  for (const { name, file } of tables) {
    const now = nameOf(name, file);
    const other = takenBy.get(now);
    if (other !== undefined) problems.push(`The table ${now} is the table of ${other} already`);
    else if (seen.has(now)) problems.push(`Two tables of the module are named ${now}`);
    else {
      const path = input.tableInProject?.(now);
      if (path !== undefined) {
        problems.push(messageText({ code: "tableInProject", table: now, path }));
      }
    }
    seen.add(now);
  }
  const names =
    previous === undefined || previous.version === extension.version
      ? []
      : goneNames(
          namesBefore(previous, base, (file) => input.projectFile(`${folder}/${file}`)),
          {
            tables: shown.map(({ original, name, file }) => {
              const was = previous.tables.find(
                (table) => table.file === file || tableNameOf(base(table.file) ?? "") === original,
              );
              const given = was && base(was.file);
              // In a file of another name, nothing of the person is merged: the names are the author's.
              const ours = was?.file === file ? input.projectFile(`${folder}/${file}`) : undefined;
              const theirs = inProject(file, input.extensionFile(file)) ?? "";
              return {
                name,
                original,
                columns: columnNames(
                  theirs,
                  given === undefined || ours === undefined
                    ? undefined
                    : personalColumns(given, ours),
                ),
              };
            }),
            env: variables.map(({ name }) => name),
            settings: Object.keys(settings),
          },
        );
  const appFolders = [...new Set([...(previous?.apps ?? []), ...apps.map((app) => app.folder)])];
  const routes = plan.operations.flatMap((each) =>
    each.op === "route" ? [{ method: each.method, path: each.path, file: each.file }] : [],
  );
  const hooks = plan.operations.flatMap((each) =>
    each.op === "hook"
      ? [{ at: each.at, file: each.file, ...(each.order ? { order: each.order } : {}) }]
      : [],
  );
  const checks = plan.operations.flatMap((each) =>
    each.op === "check" ? [{ file: each.file }] : [],
  );
  const asks = plan.operations.flatMap((each) => (each.op === "ask" ? [each.service] : []));
  const answers = plan.operations.flatMap((each) =>
    each.op === "answer" ? [{ service: each.service, file: each.file }] : [],
  );
  const allows = asks.filter(
    (service) => input.allow?.includes(service) || previous?.allows?.includes(service),
  );
  for (const service of asks) {
    // One already refused was a choice: an update does not ask again.
    if (allows.includes(service) || previous?.asks?.includes(service)) continue;
    warnings.push(messageText({ code: "serviceNotAllowed", id: extension.id, service }));
  }
  const lacking = unanswered(lock);
  const reason = input.reason ?? previous?.reason ?? "chosen";
  lock.extensions[slug] = {
    ...(reason === "dependency" ? { reason } : {}),
    ...(extension.provides?.length ? { provides: [...extension.provides] } : {}),
    ...(extension.requires?.length ? { requires: [...extension.requires] } : {}),
    ...(extension.conflicts?.length ? { conflicts: [...extension.conflicts] } : {}),
    ...(extension.integrates?.length ? { integrates: [...extension.integrates] } : {}),
    ...removalOf(extension, input.extensionFile),
    id: extension.id,
    version: extension.version,
    settings,
    plan: planKey(plan.settings),
    apps: appFolders,
    source: input.source,
    files,
    tables: tables.map(({ name, file }) => ({ name: nameOf(name, file), file })),
    env: variables.map((variable) => {
      const generate = generatedBytes(extension, variable.name);
      return {
        name: variable.name,
        secret: variable.secret ?? false,
        ...(variable.secret ? {} : { default: variable.default ?? null }),
        ...(generate === undefined ? {} : { generate }),
      };
    }),
    ...(extension.secretColumns ? { secretColumns: extension.secretColumns } : {}),
    ...(short && Object.keys(variables).length > 0 ? { variables: variablesOf(extension) } : {}),
    routes,
    providers: plan.operations.flatMap((each) =>
      each.op === "provider" ? [{ kind: each.kind, name: each.name, file: each.file }] : [],
    ),
    nodes: plan.operations.flatMap((each) =>
      each.op === "node" ? [{ file: each.file, category: each.category }] : [],
    ),
    ...(hooks.length > 0 ? { hooks } : {}),
    ...(checks.length > 0 ? { checks } : {}),
    ...(events.length > 0 ? { events } : {}),
    ...(asks.length > 0 ? { asks } : {}),
    ...(allows.length > 0 ? { allows } : {}),
    ...(answers.length > 0 ? { answers } : {}),
    overrides: keptOverrides(previous?.overrides ?? {}, routes, warnings),
    ...baseOf(input.baseAddress ?? previous?.baseAddress, problems),
  };
  forgetAnswers(lock);
  // The first that can answer does. One that could already was left out by a choice of the project.
  for (const { service } of answers) {
    if (lock.services?.[service] !== undefined) continue;
    if (previous?.answers?.some((before) => before.service === service)) continue;
    lock.services = { ...lock.services, [service]: slug };
    if (previous) {
      warnings.push(messageText({ code: "serviceTaken", name: extension.name, service }));
    }
  }
  if (input.checkRelations !== false) warnings.push(...nowUnanswered(lacking, lock, slug));
  if (previous) warnings.push(...changedElsewhere(previous, settings, apps));
  if (previous) warnings.push(...changedPoints(previous, lock.extensions[slug]));
  problems.push(...sameNames(lock, appFolders), ...takenRoutes(lock, slug));
  if (input.checkRelations !== false) problems.push(...lockProblems(lock));
  saveLock(changes, input.projectFile, lock);
  writeRegistries(changes, lock, appFolders, input.sdkFiles, problems, merges);

  return {
    changes: changes.list(),
    lock,
    problems,
    warnings,
    merges,
    tables: shown.map(({ original, name, content }) => ({
      original,
      name,
      columns: typedColumnsOf(content),
    })),
    gone: names.length > 0 ? [{ key: slug, names }] : [],
  };
}

/**
 * The names of the version installed that hold something of the person, as the project has them. A
 * column they took out is theirs to know, and those of a version that cannot be read are not said.
 */
function namesBefore(
  previous: LockedExtension,
  base: (file: string) => string | undefined,
  projectFile: (file: string) => string | undefined,
): VersionNames {
  return {
    tables: previous.tables.map(({ name, file }) => {
      const given = base(file);
      const ours = projectFile(file);
      if (given === undefined || ours === undefined) return { name, original: name, columns: [] };
      const there = new Set(columnsOf(ours).map((column) => column.name));
      return {
        name,
        original: tableNameOf(given) ?? name,
        columns: columnNames(given, personalColumns(given, ours)).filter((column) =>
          there.has(column.name),
        ),
      };
    }),
    env: previous.env.map(({ name }) => name),
    settings: Object.keys(previous.settings),
  };
}

/** A service whose answerer is gone, or no longer answers it, has nobody. */
function forgetAnswers(lock: Lock) {
  const services = Object.entries(lock.services ?? {}).filter(
    ([service, who]) =>
      who === PROJECT_ANSWERS ||
      lock.extensions[who]?.answers?.some((answer) => answer.service === service),
  );
  if (services.length > 0) lock.services = Object.fromEntries(services);
  else delete lock.services;
}

/**
 * The services no one answers since a change, one line each; those the extension `added` asks for
 * are said even when they had nobody before.
 */
function nowUnanswered(before: ReturnType<typeof unanswered>, lock: Lock, added?: string) {
  const at = (each: { key: string; service: string; folder: string }) =>
    `${each.key} ${each.service} ${each.folder}`;
  const known = new Set(before.map(at));
  return unanswered(lock)
    .filter((each) => each.key === added || !known.has(at(each)))
    .map(({ id, service, folder }) => messageText({ code: "serviceMissing", id, service, folder }));
}

/**
 * The settings that change in an application the person did not choose here: an extension has one
 * set of them for the whole project (#1960).
 */
function changedElsewhere(
  previous: LockedExtension,
  settings: InstallInput["settings"],
  apps: readonly TargetApp[],
) {
  const others = previous.apps.filter((folder) => !apps.some((app) => app.folder === folder));
  if (others.length === 0) return [];
  return Object.entries(settings).flatMap(([setting, value]) => {
    const before = previous.settings[setting];
    if (before === undefined || before === value) return [];
    return [
      messageText({
        code: "settingElsewhere",
        setting,
        before: String(before),
        after: String(value),
        apps: others.map((folder) => `apps/${folder}`).join(", "),
      }),
    ];
  });
}

/** The hook points an update plugs the extension into, or no longer, one line each. */
function changedPoints(previous: LockedExtension, next: LockedExtension) {
  const before = new Set((previous.hooks ?? []).map((hook) => hook.at));
  const after = new Set((next.hooks ?? []).map((hook) => hook.at));
  return [
    ...[...after.difference(before)].map((at) => `It now plugs into ${at}`),
    ...[...before.difference(after)].map((at) => `It no longer plugs into ${at}`),
  ];
}

/** The overrides of the routes the new plan still has; a dropped one is said. */
function keptOverrides(
  overrides: Record<string, LockedOverride>,
  routes: readonly { method: string; path: string }[],
  warnings: string[],
) {
  const known = new Set(routes.map((route) => `${route.method} ${route.path}`));
  for (const key of Object.keys(overrides)) {
    if (!known.has(key)) warnings.push(`${key} is gone from this version: its override goes too`);
  }
  return Object.fromEntries(Object.entries(overrides).filter(([key]) => known.has(key)));
}

export type OverridesInput = {
  slug: string;
  /** By `METHOD /path` as the extension says it; a route left out takes its own settings again. */
  overrides: Record<string, LockedOverride>;
  projectFile: (path: string) => string | undefined;
  sdkFiles: SdkFiles;
};

/**
 * What changing the routes of an installed module writes (ADR 0051): only the lock file and the
 * lists of its applications, never the files of its package, so that an update keeps them.
 */
export function planOverrides({ slug, overrides, projectFile, sdkFiles }: OverridesInput) {
  const problems: string[] = [];
  const changes = new Changes(projectFile);
  const lock = readLock(lockSource(projectFile));
  const locked = lock.extensions[slug];
  if (!locked) {
    problems.push(`The branch has no extension ${slug}`);
    return { changes: [], lock, problems };
  }
  const known = new Set(locked.routes.map((route) => `${route.method} ${route.path}`));
  for (const key of Object.keys(overrides)) {
    if (!known.has(key)) problems.push(`${slug} has no route ${key}`);
  }
  const answered = new Map<string, string>();
  for (const route of locked.routes) {
    const key = `${route.method} ${route.path}`;
    const at = `${route.method} ${addressOf(locked, overrides[key]?.path ?? route.path)}`;
    const other = answered.get(at);
    if (other) problems.push(`${key} and ${other} would both answer ${at}`);
    answered.set(at, key);
  }
  if (problems.length > 0) return { changes: [], lock, problems };
  // An empty override is no override.
  locked.overrides = Object.fromEntries(
    Object.entries(overrides).filter(([, override]) => Object.keys(override).length > 0),
  );
  problems.push(...takenRoutes(lock, slug));
  if (problems.length > 0) return { changes: [], lock, problems };
  saveLock(changes, projectFile, lock);
  writeRegistries(changes, lock, locked.apps, sdkFiles, problems);
  return { changes: changes.list(), lock, problems };
}

export type ServicesInput = {
  /** Who answers each service named: the key of an extension, `project`, or null for nobody. */
  services?: Record<string, string | null>;
  /** The services each extension named may use from now on, by its key, in place of those it had. */
  allows?: Record<string, readonly string[]>;
  projectFile: (path: string) => string | undefined;
  sdkFiles: SdkFiles;
};

/**
 * What choosing who answers the services, and who may use them, writes (ADR 0104): the lock file, the lists of the
 * applications, and the file to fill in where the code of the project answers. That file stays when
 * another answers next: it is the project's.
 */
export function planServices({ services = {}, allows = {}, projectFile, sdkFiles }: ServicesInput) {
  const problems: string[] = [];
  const changes = new Changes(projectFile);
  const lock = readLock(lockSource(projectFile));
  const lacking = unanswered(lock);
  for (const [service, who] of Object.entries(services)) {
    const isKnown = (SERVICES as readonly string[]).includes(service);
    const answers =
      who === PROJECT_ANSWERS ||
      lock.extensions[who ?? ""]?.answers?.some((answer) => answer.service === service);
    if (!isKnown || (who !== null && !answers)) {
      problems.push(messageText({ code: "cannotAnswer", who: who ?? "", service }));
    }
  }
  for (const [key, allowed] of Object.entries(allows)) {
    const locked = lock.extensions[key];
    for (const service of allowed) {
      if (!locked?.asks?.includes(service)) {
        problems.push(messageText({ code: "notAsked", id: key, service }));
      }
    }
    if (!locked) continue;
    // In the order it asks for them, whatever that of the choice.
    const kept = (locked.asks ?? []).filter((service) => allowed.includes(service));
    if (kept.length > 0) locked.allows = kept;
    else delete locked.allows;
  }
  if (problems.length > 0) return { changes: [], lock, problems, warnings: [] };
  const chosen = Object.entries({ ...lock.services, ...services });
  lock.services = Object.fromEntries(
    chosen.flatMap(([service, who]) => (who === null ? [] : [[service, who] as const])),
  );
  forgetAnswers(lock);
  saveLock(changes, projectFile, lock);
  writeRegistries(changes, lock, appsOf(lock), sdkFiles, problems);
  return { changes: changes.list(), lock, problems, warnings: nowUnanswered(lacking, lock) };
}

/** Every application that has an extension. */
const appsOf = (lock: Lock) =>
  new Set(Object.values(lock.extensions).flatMap((locked) => locked.apps));

/** A `package.json` without `dependencies` named. */
function withoutDependencies(text: string, names: readonly string[]) {
  const manifest = JSON.parse(text) as { dependencies?: Record<string, string> };
  if (!manifest.dependencies || !names.some((name) => name in manifest.dependencies!)) return text;
  manifest.dependencies = Object.fromEntries(
    Object.entries(manifest.dependencies).filter(([name]) => !names.includes(name)),
  );
  return json(manifest);
}

/** `.env.example` without the variables of the extension `id` and the line the install wrote above them. */
function withoutVariables(text: string, names: readonly string[], id: string) {
  return text
    .split("\n")
    .filter(
      (line) =>
        !(line.startsWith("# ") && line.endsWith(`(${id})`)) &&
        !names.some((name) => line.startsWith(`${name}=`)),
    )
    .join("\n");
}

export type RemoveInput = {
  slug: string;
  /** Drop its tables and their rows too: the next migration of the project has the DROP. */
  deleteTables: boolean;
  projectFile: (path: string) => string | undefined;
  sdkFiles: SdkFiles;
  /**
   * Whether the code of an application still imports a package: one it does is kept in its
   * `package.json`, with a warning. Unknown means kept.
   */
  imported?: (app: string, name: string) => boolean;
  /** Whether it says the services no one answers any more; `planRemoveSet` says them at the end. */
  checkServices?: boolean;
};

export type RemoveResult = Omit<InstallResult, "merges" | "tables" | "gone"> & {
  /** The tables kept, their rows with them, or dropped by the next migration. */
  tables: { name: string; kept: boolean }[];
};

/**
 * What removing a module from a project writes: the reverse of its install, but its tables. Their
 * declarations move to `packages/db/src/kept/<slug>/`, so that the next migration drops nothing
 * and adding the module again finds its rows; `deleteTables` lets them go.
 */
export function planRemove({
  slug,
  deleteTables,
  projectFile,
  sdkFiles,
  imported,
  checkServices = true,
}: RemoveInput): RemoveResult {
  const problems: string[] = [];
  const warnings: string[] = [];
  const changes = new Changes(projectFile);
  const lock = readLock(lockSource(projectFile));
  const locked = lock.extensions[slug];
  if (!locked) {
    problems.push(`The branch has no extension ${slug}`);
    return { changes: [], lock, problems, warnings, tables: [] };
  }
  const folder = `packages/${slug}`;

  // What another extension needs of it: they go first, or together (ADR 0091).
  const needers = dependantsOf(lock, slug);
  if (needers.length > 0) {
    problems.push(messageText({ code: "neededBy", needers, needed: slug }));
    return { changes: [], lock, problems, warnings, tables: [] };
  }

  // Its tables, kept unless asked: the declaration first, before the package goes.
  const keep = !deleteTables && locked.tables.length > 0;
  if (keep) {
    for (const table of locked.tables) {
      const content = projectFile(`${folder}/${table.file}`);
      if (content === undefined) {
        problems.push(
          `${folder}/${table.file} is not there: the table ${table.name} cannot be kept`,
        );
        continue;
      }
      if (/from "\.{1,2}\//.test(content)) {
        warnings.push(
          `${table.file} imports other files of the module: check ${KEPT_FOLDER}/${slug} builds`,
        );
      }
      changes.set(keptPath(slug, table.file), content);
    }
    lock.kept = {
      ...lock.kept,
      [slug]: {
        tables: locked.tables,
        ...(locked.secretColumns ? { secretColumns: locked.secretColumns } : {}),
      },
    };
  }

  // Its package.
  for (const file of [...locked.files, "package.json"]) changes.set(`${folder}/${file}`, null);
  if (projectFile(`${folder}/tsconfig.json`) !== undefined) {
    changes.set(`${folder}/tsconfig.json`, null);
  }

  // Scope narrows the rights of Permissions: with it gone, they must close, so the rules file says
  // it is narrowed, whoever wrote it (an install of Scope did, a file edited by hand or a project
  // from before may not have). A file that cannot be read stops the removal: closing is not possible.
  if (locked.id === SCOPE_ID) {
    const rules = changes.get(PERMISSIONS_FILE);
    // Only where Permissions ships the file: a project whose lock has it without the file is told by
    // its own check, and an install that wrote no rules has none to mark.
    const core = lock.extensions[PERMISSIONS_ID.replace("/", "--")];
    if (rules === undefined && core?.files.includes("data/permissions.json")) {
      problems.push(
        `${PERMISSIONS_FILE} is not there to read: removing Scope would open the rights it limited`,
      );
    }
    if (rules !== undefined) {
      const marked = markScoped(rules);
      if (marked === undefined) {
        problems.push(
          `${PERMISSIONS_FILE} cannot be read: it cannot be marked as narrowed, so removing Scope would open the rights it limited`,
        );
      } else if (marked !== rules) changes.set(PERMISSIONS_FILE, marked);
    }
  }

  // What links the project to it.
  const lacking = unanswered(lock);
  delete lock.extensions[slug];
  forgetAnswers(lock);
  if (checkServices) warnings.push(...nowUnanswered(lacking, lock));
  const dependency = `@repo/${slug}`;
  for (const app of locked.apps) {
    const manifestPath = `apps/${app}/package.json`;
    const manifest = changes.get(manifestPath);
    if (manifest !== undefined) {
      // The packages it brought to the application, unless another extension of it, or the code
      // of the application, still needs them (ADR 0089).
      const stillNeeded = new Set(
        Object.entries(lock.extensions).flatMap(([other, kept]) =>
          kept.apps.includes(app) ? Object.keys(dependenciesOf(projectFile, other)) : [],
        ),
      );
      const brought = Object.keys(dependenciesOf(projectFile, slug)).filter(
        (name) => !name.startsWith("@repo/") && !stillNeeded.has(name),
      );
      const kept = brought.filter((name) => imported === undefined || imported(app, name));
      for (const name of kept) {
        warnings.push(
          `apps/${app} still imports ${name}: it stays in its package.json, remove it there when the code no longer needs it`,
        );
      }
      changes.set(
        manifestPath,
        withoutDependencies(manifest, [
          dependency,
          ...brought.filter((name) => !kept.includes(name)),
        ]),
      );
    }
    const examplePath = `apps/${app}/.env.example`;
    const example = changes.get(examplePath);
    if (example !== undefined) {
      changes.set(
        examplePath,
        withoutVariables(
          example,
          locked.env.map((variable) => variable.name),
          locked.id,
        ),
      );
    }
  }
  const dbManifest = changes.get("packages/db/package.json");
  if (dbManifest !== undefined) {
    let next = withoutDependencies(dbManifest, [dependency]);
    // The kept tables still use the SDK's defineTable.
    if (keep) next = withDependencies(next, { "@repo/extension-sdk": "workspace:*" });
    changes.set("packages/db/package.json", next);
  }

  saveLock(changes, projectFile, lock);
  writeRegistries(changes, lock, locked.apps, sdkFiles, problems);

  return {
    changes: changes.list(),
    lock,
    problems,
    warnings,
    tables: locked.tables.map((table) => ({ name: table.name, kept: keep })),
  };
}

/**
 * Whether a line of code imports the package `name`, or a path under it: `from "x"`,
 * `import("x")`, `require("x")`. A mention in a comment or a string is not one.
 */
export function importsPackage(line: string, name: string) {
  const way = new RegExp(
    `(?:\\bfrom\\s*|\\bimport\\s*(?:\\(\\s*)?|\\brequire\\s*\\(\\s*)["'\`]${RegExp.escape(name)}(?:/[^"'\`]*)?["'\`]`,
  );
  return way.test(line);
}

/** The dependencies of the package of an extension in the project: none when it has no manifest. */
function dependenciesOf(projectFile: (path: string) => string | undefined, slug: string) {
  const text = projectFile(`packages/${slug}/package.json`);
  if (text === undefined) return {};
  try {
    return (JSON.parse(text) as { dependencies?: Record<string, string> }).dependencies ?? {};
  } catch {
    return {};
  }
}

/** A project file as the changes so far leave it: a null change is a file that is gone. */
function overlay(
  projectFile: (path: string) => string | undefined,
  changes: ReadonlyMap<string, string | null>,
) {
  return (path: string) =>
    changes.has(path) ? (changes.get(path) ?? undefined) : projectFile(path);
}

/**
 * What installing several extensions together writes (ADR 0091): one plan, one set of changes, all
 * or nothing. Each is applied over what the one before wrote, dependencies first, and the lock as
 * the last one leaves it is judged once. The registries and the lock are written from that final
 * state, so no step leaves a file that names an extension not yet there.
 */
export function planInstallSet(
  inputs: readonly InstallInput[],
  options: { allowDeclared?: boolean } & Pick<ServicesInput, "services" | "allows"> = {},
): InstallResult {
  const done = new Map<string, string | null>();
  const merges: FileMerge[] = [];
  const tables: InstallResult["tables"] = [];
  const gone: InstallResult["gone"] = [];
  const problems: string[] = [];
  const warnings: string[] = [];
  let lock: Lock = readLock(lockSource(inputs[0]?.projectFile ?? (() => undefined)));
  const lacking = unanswered(lock);
  const together = new Map(inputs.map((each) => [each.extension.key, askedBy(each.plan)]));
  for (const input of inputs) {
    const allow = options.allows?.[input.extension.key] ?? input.allow;
    const result = planInstall({
      ...input,
      ...(allow ? { allow } : {}),
      together,
      projectFile: overlay(input.projectFile, done),
      checkRelations: false,
    });
    problems.push(...result.problems);
    warnings.push(...result.warnings);
    tables.push(...result.tables);
    if (result.problems.length > 0) break;
    for (const change of result.changes) done.set(change.path, change.content);
    merges.push(...result.merges);
    gone.push(...result.gone);
    lock = result.lock;
  }
  if (problems.length === 0) {
    problems.push(...lockProblems(lock, { conflicts: options.allowDeclared !== true }));
  }
  // Chosen with the install, and written once all are there: one of them may be who answers.
  const { services, allows } = options;
  const [first] = inputs;
  if (problems.length === 0 && first && (services || allows)) {
    const chosen = planServices({
      ...(services ? { services } : {}),
      ...(allows ? { allows } : {}),
      projectFile: overlay(first.projectFile, done),
      sdkFiles: first.sdkFiles,
    });
    problems.push(...chosen.problems);
    for (const change of chosen.changes) done.set(change.path, change.content);
    lock = chosen.lock;
  }
  // The tables stay: a name that is taken is changed there.
  if (problems.length > 0)
    return { changes: [], lock, problems, warnings, merges: [], tables, gone: [] };
  // Once all are there: one of them may answer what another asks for.
  const said = new Set(
    inputs.flatMap(({ extension }) => nowUnanswered(lacking, lock, extension.key)),
  );
  warnings.push(...said);
  return {
    changes: [...done].map(([path, content]) => ({ path, content })),
    lock,
    problems,
    warnings,
    merges,
    tables,
    gone,
  };
}

/**
 * What removing several extensions together writes: those that need another first, in the order
 * `removalSet` gives. A removal that leaves something needing what went is refused.
 */
export function planRemoveSet(inputs: readonly RemoveInput[]): RemoveResult {
  const done = new Map<string, string | null>();
  const problems: string[] = [];
  const warnings: string[] = [];
  const tables: RemoveResult["tables"] = [];
  let lock: Lock = readLock(lockSource(inputs[0]?.projectFile ?? (() => undefined)));
  const lacking = unanswered(lock);
  for (const input of inputs) {
    const result = planRemove({
      ...input,
      projectFile: overlay(input.projectFile, done),
      checkServices: false,
    });
    problems.push(...result.problems);
    warnings.push(...result.warnings);
    if (result.problems.length > 0) break;
    for (const change of result.changes) done.set(change.path, change.content);
    tables.push(...result.tables);
    lock = result.lock;
  }
  if (problems.length > 0) return { changes: [], lock, problems, warnings, tables: [] };
  warnings.push(...nowUnanswered(lacking, lock));
  return {
    changes: [...done].map(([path, content]) => ({ path, content })),
    lock,
    problems,
    warnings,
    tables,
  };
}

/** The languages of the console: what an extension says on its removal is written in each. */
const MESSAGE_LANGUAGES = ["en", "fr"] as const;

/**
 * Its removal message in each language of the console (ADR 0091), a key read in its own
 * `locales/<language>.json`: the lock keeps the sentences, not the files. Nothing when it says none.
 */
function removalOf(
  extension: Extension,
  fileOf: (path: string) => string | undefined,
): { removal: NonNullable<LockedExtension["removal"]> } | Record<string, never> {
  if (extension.removal === undefined) return {};
  const messages = readLocales(
    Object.fromEntries(
      MESSAGE_LANGUAGES.flatMap((language) => {
        const path = `locales/${language}.json`;
        const content = fileOf(path);
        return content === undefined ? [] : [[path, content] as const];
      }),
    ),
  ).messages;
  const say = (words: Words) =>
    Object.fromEntries(
      MESSAGE_LANGUAGES.flatMap((language) => {
        const said = sayIn(language, words, messages);
        return said === "" ? [] : [[language, said] as const];
      }),
    );
  const list = extension.removal.list;
  return {
    removal: {
      title: say(extension.removal.title),
      text: say(extension.removal.text),
      ...(list
        ? {
            list: {
              ...list,
              columns: list.columns.map((column) =>
                "text" in column
                  ? { title: say(column.title), text: say(column.text) }
                  : { ...column, title: say(column.title) },
              ),
            },
          }
        : {}),
    },
  };
}
