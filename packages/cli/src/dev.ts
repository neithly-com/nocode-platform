import { spawn } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { type InstallInput, type Change, planInstallSet } from "@repo/extensions/apply";
import { type BuildDefinition, buildPlans, planCombinations } from "@repo/extensions/build";
import { type Extension, extensionSchema } from "@repo/extensions/extension";
import type { RuntimeFile } from "@repo/extensions/project-runtime";
import { rawProjectFiles } from "@repo/generator/starter-raw";

import { type Database, type DatabaseInput, startDatabase } from "#src/dev-database";
import { definitionIn, ExtensionError, readExtension } from "#src/extension";
import { cacheFolder } from "#src/postgres-binaries";

/**
 * `neithly-studio extension dev` (ADR 0105): a test project made beside the extension, the extension
 * installed in it as the tool installs it, and installed again at each save. The project is the
 * tool's own starter (an API alone), so what the extension does there is what it does in a real one.
 */

/** Where the test project lives: hidden, so that `build`, `check` and the preview never read it. */
export const DEV_FOLDER = ".neithly-studio";
const PROJECT = "dev-project";
/** The name of the application the extension is installed in. */
const APP = "api";

/** What the command carries to make a project: the base of the generator and the runtime. */
export interface DevAssets {
  /** The folder of the base of the generator: a temporary copy when the command is bundled. */
  base: () => Promise<{ path: string; cleanup: () => Promise<void> }>;
  sdkFiles: () => RuntimeFile[];
}

/**
 * Runs a program: whether it ended well and what it printed. `quiet` keeps the output for the
 * caller; else it goes to the terminal as it comes.
 */
export type Command = (
  program: string,
  args: readonly string[],
  cwd: string,
  options?: { quiet?: boolean },
) => Promise<{ ok: boolean; output: string }>;

export interface DevInput {
  /** Where the binaries of Postgres are kept (an extension with tables runs on one): the machine's cache. */
  cache?: string;
  /** Starts the database of the test project; `startDatabase` unless a test gives its own. */
  database?: (input: DatabaseInput) => Promise<Database>;
  folder: string;
  /** The folders of other extensions that this one requires, as `--with` gives them. */
  with: readonly string[];
  /** The values of the settings the plan is for, `name=value`: the defaults of the rest. */
  settings: readonly string[];
  port: number;
  assets: DevAssets;
  command: Command;
  out: (text: string) => void;
  err: (text: string) => void;
}

interface Loaded {
  extension: Extension;
  definition: BuildDefinition;
  files: Record<string, string>;
  folder: string;
}

/** Reads an extension's folder as `build` does, with the manifest the tool reads. */
async function load(folder: string): Promise<Loaded> {
  const { files } = await readExtension(folder);
  const definition = definitionIn(files);
  if (!definition) throw new ExtensionError(`No extension.ts in ${folder}`);
  if (files["extension.json"] === undefined) {
    throw new ExtensionError(
      `No extension.json in ${folder}: run \`neithly-studio extension init\``,
    );
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(files["extension.json"]);
  } catch (error) {
    throw new ExtensionError(`${folder}/extension.json is not JSON: ${(error as Error).message}`);
  }
  const parsed = extensionSchema.safeParse(manifest);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new ExtensionError(
      `${folder}/extension.json: ${issue?.path.join(".") ?? ""} ${issue?.message ?? "is not valid"}`,
    );
  }
  return { extension: parsed.data, definition, files, folder };
}

/**
 * The extensions this one requires, found among the folders `--with` gives, and the folders beside
 * the extension: the registry is not read by the command (#2060). Those they require come too.
 */
async function required(main: Loaded, given: readonly string[]): Promise<Loaded[]> {
  const candidates = new Map<string, string>();
  const parent = dirname(main.folder);
  const beside = await readdir(parent, { withFileTypes: true }).catch(() => []);
  for (const entry of beside) {
    if (entry.isDirectory()) candidates.set(join(parent, entry.name), join(parent, entry.name));
  }
  for (const folder of given) candidates.set(folder, folder);

  const found = new Map<string, Loaded>();
  const idOf = async (folder: string) => {
    try {
      const text = await readFile(join(folder, "extension.json"), "utf8");
      const id = (JSON.parse(text) as { id?: unknown }).id;
      return typeof id === "string" ? id : undefined;
    } catch {
      return undefined;
    }
  };
  const byId = new Map<string, string>();
  const twice = new Set<string>();
  for (const folder of candidates.values()) {
    const id = await idOf(folder);
    if (id === undefined || folder === main.folder) continue;
    if (byId.has(id)) twice.add(id);
    byId.set(id, folder);
  }
  const visit = async (extension: Extension, from: string) => {
    for (const requirement of extension.requires ?? []) {
      if (!("extension" in requirement) || found.has(requirement.extension)) continue;
      const folder = byId.get(requirement.extension);
      if (twice.has(requirement.extension)) {
        throw new ExtensionError(
          `${requirement.extension} is in two folders beside ${from}: give the one to use with --with <folder> and move the other`,
        );
      }
      if (folder === undefined) {
        throw new ExtensionError(
          `${from} requires ${requirement.extension}, which is not beside it: give its folder with --with <folder>`,
        );
      }
      const loaded = await load(folder);
      found.set(requirement.extension, loaded);
      await visit(loaded.extension, loaded.extension.id);
    }
  };
  await visit(main.extension, main.extension.id);
  // What an extension needs is installed before it.
  const ordered: Loaded[] = [];
  const placed = new Set<string>();
  const place = (loaded: Loaded) => {
    if (placed.has(loaded.extension.id)) return;
    placed.add(loaded.extension.id);
    for (const requirement of loaded.extension.requires ?? []) {
      const needed = "extension" in requirement ? found.get(requirement.extension) : undefined;
      if (needed) place(needed);
    }
    ordered.push(loaded);
  };
  for (const loaded of found.values()) place(loaded);
  return ordered;
}

/** The settings a plan is for: those given as `name=value`, else the default of each. */
export function chosenSettings(
  definition: BuildDefinition,
  given: readonly string[],
): Record<string, boolean | string> {
  const asked = new Map(
    given.map((pair) => [pair.split("=")[0]!, pair.slice(pair.indexOf("=") + 1)]),
  );
  for (const name of asked.keys()) {
    const setting = definition.settings?.[name];
    if (setting === undefined || !["boolean", "choice"].includes(setting.type)) {
      throw new ExtensionError(
        `--set ${name}: the plans differ by the booleans and choices of extension.ts: ${
          Object.entries(definition.settings ?? {})
            .filter(([, each]) => each.type === "boolean" || each.type === "choice")
            .map(([each]) => each)
            .join(", ") || "it has none"
        }`,
      );
    }
  }
  const chosen: Record<string, boolean | string> = {};
  for (const [name, setting] of Object.entries(definition.settings ?? {})) {
    if (setting.type === "boolean") {
      const value = asked.get(name);
      if (value !== undefined && value !== "true" && value !== "false") {
        throw new ExtensionError(`--set ${name}=${value}: a boolean is true or false`);
      }
      chosen[name] = value === undefined ? (setting.default ?? false) : value === "true";
    } else if (setting.type === "choice") {
      const value = asked.get(name) ?? setting.default ?? setting.options[0]!;
      if (!setting.options.includes(value)) {
        throw new ExtensionError(`--set ${name}=${value}: one of ${setting.options.join(", ")}`);
      }
      chosen[name] = value;
    }
  }
  return chosen;
}

/** The plan of an extension for the settings chosen, from the files as they are now. */
function planOf(loaded: Loaded, given: readonly string[]) {
  const chosen = chosenSettings(loaded.definition, given);
  const built = buildPlans(loaded.definition, loaded.files);
  const at = planCombinations(loaded.definition.settings).findIndex((combination) =>
    Object.entries(combination).every(([name, value]) => chosen[name] === value),
  );
  const plan = built.plans[at < 0 ? 0 : at]?.plan;
  return { plan, problems: built.problems, chosen };
}

const sourceOf = (loaded: Loaded): InstallInput["source"] => ({
  repository: loaded.extension.id,
  folder: "",
  commit: "0".repeat(40),
});

/** A file of the test project, or undefined where there is none. */
const projectReader = (project: string) => (path: string) => {
  try {
    return readFileSync(join(project, path), "utf8");
  } catch {
    return undefined;
  }
};

/** Writes what differs from the project, and says which files that was. */
async function writeChanges(project: string, changes: readonly Change[]) {
  const written: string[] = [];
  for (const { path, content } of changes) {
    const file = join(project, path);
    if (content === null) {
      if (existsSync(file)) written.push(path);
      await rm(file, { force: true });
      continue;
    }
    // Not written again when it is the same: the dev server restarts on a write, and pnpm
    // would install again for a package.json that did not change.
    if (existsSync(file) && (await readFile(file, "utf8")) === content) continue;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    written.push(path);
  }
  return written;
}

/**
 * Installs the extension (and what it requires) in the test project, as the tool does: its plan, its
 * files, the lock. What it wrote, or why it could not.
 */
export async function installInto(
  project: string,
  input: Pick<DevInput, "with" | "settings" | "assets">,
  main: Loaded,
  others: readonly Loaded[],
): Promise<{ problems: string[]; warnings: string[]; changed: string[] }> {
  const problems: string[] = [];
  const inputs: InstallInput[] = [];
  const sdkFiles = input.assets.sdkFiles();
  for (const loaded of [...others, main]) {
    const { plan, problems: built } = planOf(loaded, loaded === main ? input.settings : []);
    problems.push(...built);
    if (plan === undefined) {
      problems.push(`${loaded.extension.id}: no plan for these settings`);
      continue;
    }
    inputs.push({
      extension: loaded.extension,
      plan,
      settings: chosenSettings(loaded.definition, loaded === main ? input.settings : []),
      apps: [{ folder: APP, kind: loaded.extension.targets?.[0] ?? "nestjs" }],
      source: sourceOf(loaded),
      extensionFile: (path) => loaded.files[path],
      projectFile: projectReader(project),
      sdkFiles,
    });
  }
  if (problems.length > 0) return { problems, warnings: [], changed: [] };
  const result = planInstallSet(inputs);
  if (result.problems.length > 0) {
    return { problems: result.problems, warnings: result.warnings, changed: [] };
  }
  return {
    problems: [],
    warnings: result.warnings,
    changed: await writeChanges(project, result.changes),
  };
}

/** The test project, made once: the starter of the tool with an API, installed and ready. */
async function createProject(
  project: string,
  input: DevInput,
  title: string,
  pieces: readonly "database"[],
) {
  const { path: base, cleanup } = await input.assets.base();
  try {
    const files = rawProjectFiles(
      title,
      { pieces, apps: [{ id: APP, port: input.port }] },
      { base },
    );
    for (const { path, content } of files) {
      await mkdir(dirname(join(project, path)), { recursive: true });
      await writeFile(join(project, path), content);
    }
  } finally {
    await cleanup();
  }
}

/** What a change of the package files of the project asks of pnpm. */
const NEEDS_INSTALL = /(^|\/)package\.json$|pnpm-workspace\.yaml$/;

export interface Dev {
  /** Installs again from the folders, and says what happened. */
  refresh: () => Promise<boolean>;
  project: string;
  /** Stops what the project runs on: its database, when it has one. */
  stop: () => Promise<void>;
}

/** Whether the plan of an extension makes a table: then the project it runs in has a database. */
function hasTables(loaded: Loaded, given: readonly string[]) {
  const plan = planOf(loaded, given).plan;
  return plan?.operations.some((operation) => operation.op === "table") ?? false;
}

/**
 * Makes the test project if it is not there and installs the extension. The result is what `run`
 * keeps up to date, and what the tests call.
 */
export async function startDev(input: DevInput): Promise<Dev | undefined> {
  const folder = input.folder;
  const main = await load(folder);
  const project = join(folder, DEV_FOLDER, PROJECT);
  const first = !existsSync(join(project, "package.json"));
  // The packages are installed at the first install, then when a package.json changes.
  let installed = false;
  await mkdir(join(folder, DEV_FOLDER), { recursive: true });
  // What the author must not commit: the project, with its packages.
  await writeFile(join(folder, DEV_FOLDER, ".gitignore"), "*\n");
  // The database is a piece of the project: made with it, or not at all (the piece is not added later).
  const withDatabase = [main, ...(await required(main, input.with))].some((loaded, index) =>
    hasTables(loaded, index === 0 ? input.settings : []),
  );
  if (first) {
    input.out(`Making the test project in ${project}\n`);
    await createProject(
      project,
      input,
      `${main.extension.name} test`,
      withDatabase ? ["database"] : [],
    );
  } else if (withDatabase && !existsSync(join(project, "packages/db"))) {
    throw new ExtensionError(
      `The test project was made before this extension had tables: delete ${join(folder, DEV_FOLDER)} and run the command again`,
    );
  }
  let database: Database | undefined;
  let pushed = false;

  const refresh = async () => {
    // Read again: what was saved since.
    const now = await load(folder);
    const others = await required(now, input.with);
    const result = await installInto(project, input, now, others);
    for (const problem of result.problems) input.err(`✗ ${problem}\n`);
    for (const warning of result.warnings) input.out(`! ${warning}\n`);
    if (result.problems.length > 0) return false;
    const packages = result.changed.some((path) => NEEDS_INSTALL.test(path));
    if (packages || !installed) {
      input.out("pnpm install\n");
      if (!(await input.command("pnpm", ["install", "--no-frozen-lockfile"], project)).ok) {
        input.err("✗ pnpm install failed in the test project\n");
        return false;
      }
      installed = true;
    }
    if (withDatabase) {
      database ??= await (input.database ?? startDatabase)({
        root: join(folder, DEV_FOLDER),
        project,
        command: input.command,
        say: input.out,
        cache: input.cache ?? cacheFolder(),
      });
      // `push` takes the tables as the project declares them: nothing to migrate while it is written.
      if (!pushed || result.changed.some((path) => path.startsWith("packages/db/"))) {
        input.out("Updating the tables of the test project\n");
        const pushing = await input.command(
          "pnpm",
          [
            "--filter",
            "@repo/db",
            "exec",
            "node",
            "--env-file-if-exists=.env",
            "node_modules/drizzle-kit/bin.cjs",
            "push",
            "--force",
          ],
          project,
          { quiet: true },
        );
        if (!pushing.ok) {
          input.err(
            `✗ The tables could not be made: ${pushing.output.trim().split("\n").slice(-4).join(" | ")}\n`,
          );
          return false;
        }
        pushed = true;
      }
    }
    input.out(
      result.changed.length === 0
        ? "Nothing changed in the test project.\n"
        : `Installed ${now.extension.id}: ${result.changed.length} files written.\n`,
    );
    return true;
  };
  if (!(await refresh())) return undefined;
  // Bootstrap writes the .env of the API: where it is missing, an earlier run failed before it.
  const bootstrapped = withDatabase || existsSync(join(project, "apps/api/.env"));
  if (!bootstrapped && !(await input.command("pnpm", ["bootstrap"], project)).ok) {
    input.err("✗ pnpm bootstrap failed in the test project\n");
    return undefined;
  }
  return {
    refresh,
    project,
    stop: async () => {
      await database?.stop();
    },
  };
}

/** How long a burst of saves is waited out before installing again. */
const QUIET_MS = 300;

/** The command in a terminal: runs the server of the test project and installs at each save. */
export async function runDev(input: DevInput): Promise<number> {
  const dev = await startDev(input);
  if (!dev) return 1;
  const server = spawn("pnpm", ["--filter", APP, "dev"], {
    cwd: dev.project,
    stdio: "inherit",
  });
  input.out(
    `The extension runs in the test project on http://localhost:${input.port}. Save a file to install it again. Press Ctrl+C to stop.\n`,
  );
  let timer: NodeJS.Timeout | undefined;
  let running = Promise.resolve(true);
  const watchers = [input.folder, ...input.with].map((folder) =>
    watch(folder, { recursive: true }, (_event, name) => {
      const file = name ?? "";
      if (
        file.startsWith(DEV_FOLDER) ||
        file.startsWith("node_modules") ||
        file.startsWith(".git")
      ) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        running = running.then(() =>
          dev.refresh().catch((error: unknown) => {
            // A file that cannot be read is said with its name: the author fixes it and saves.
            input.err(`✗ ${(error as Error).message}\n`);
            return false;
          }),
        );
      }, QUIET_MS);
    }),
  );
  await new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
    server.once("exit", () => resolve());
  });
  for (const watcher of watchers) watcher.close();
  clearTimeout(timer);
  server.kill();
  await dev.stop();
  return 0;
}

/** Runs a program in a folder, its output shown or kept. */
export const spawnCommand: Command = (program, args, cwd, options) =>
  new Promise((resolve) => {
    const child = spawn(program, [...args], {
      cwd,
      stdio: options?.quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.once("error", (error) => resolve({ ok: false, output: error.message }));
    child.once("exit", (code) => resolve({ ok: code === 0, output }));
  });

/** Where a temporary copy of the base is made. */
export async function temporaryBase(files: Record<string, string>) {
  const path = await mkdtemp(join(tmpdir(), "neithly-base-"));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(path, name)), { recursive: true });
    await writeFile(join(path, name), content);
  }
  return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
}
