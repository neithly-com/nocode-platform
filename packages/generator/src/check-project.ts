// pnpm --filter @repo/generator check-project [--keep]
//
// Generates the whole monorepo of the test definitions, in a folder next to the platform, and
// runs it as its user would: install, bootstrap, then the full check with the tests of fixtures/.
// Before it, the small projects (ADR 0025): the core alone, then the core and the database, then
// an API alone, to which it adds an extension, then removes it (ADR 0076). The boutique gets an
// extension that sends an event, a workflow that event starts, and workflows of the extension itself,
// whose applications are then killed and started again (ADR 0097).
// The API with a database gets one that works on tables of the project, on PostgreSQL (ADR 0100).
// Two APIs: the boutique, and shipping, which serves orders/shipping and shares with it events
// and a block through packages.
// Nothing of it touches the platform: the project has its own containers, on ports of its own.
// One check at a time on the machine, whatever the checkout of the platform it runs from.
import { execFileSync, execSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { Documents } from "@repo/definition";
import { type Change, planInstall, planRemove } from "@repo/extensions/apply";
import { buildPlans } from "@repo/extensions/build";
import { extensionSchema } from "@repo/extensions/extension";
import { withWorkflowsPoint } from "@repo/extensions/fixtures";
import { runtimeFiles } from "@repo/extensions/runtime-files";

import { blockDocument, type BlockDocument, blockFilesOf, importBlock } from "./blocks";
import { checkRestarts } from "./check-restarts";
import { projectName } from "./monorepo";
import { ALL_PIECES, type Piece } from "./pieces";
import { generateInto } from "./project";
import { readDefinition } from "./read";
import { projectFiles } from "./starter";

const PLATFORM = resolve(import.meta.dirname, "../../..");
const FIXTURES = resolve(import.meta.dirname, "../fixtures");
const BOUTIQUE = resolve(PLATFORM, "packages/definition/src/fixtures/boutique");
const PROJECT = resolve(PLATFORM, "..", "neithly-studio-check-project");
/** The small projects, one after the other: a Docker project of their own, on the same ports. */
const SMALL = resolve(PLATFORM, "..", "neithly-studio-check-small");
const SMALL_TITLE = "Neithly Studio check small";
/**
 * Where the user writes the block by hand: in the package of its module, as both apps call it.
 * The generator tests say so: a block that is not there fails the typecheck.
 */
const BLOCK = "packages/billing/src/blocks/send-invoice.ts";

/**
 * Generated files the user changes by hand between two generations: the first changes again
 * with the definition, a few lines from the edit; the second does not change.
 */
const HAND_EDITS = [
  {
    path: "apps/api/src/workflows/job-versioned.workflow.ts",
    before: "@Workflow({",
    note: "// Written by hand: a regeneration keeps it, with what the definition changed.",
    generated: "version: 2,",
  },
  {
    path: "apps/api/src/orders/orders.controller.ts",
    before: "@Controller()",
    note: "// Written by hand: a regeneration leaves this file alone.",
    generated: "@Controller()",
  },
];

/** Its own ports: the infrastructure of the platform keeps running. */
const PORTS: [number, number][] = [
  [5432, 55432],
  [6379, 56379],
];

function run(command: string, cwd = PROJECT) {
  console.log(`\n$ ${command}`);
  execSync(command, { cwd, stdio: "inherit" });
}

/**
 * The check stops before it touches anything: what it would use is another check's, or Docker
 * cannot tell.
 */
class Refusal extends Error {}

type Owner = { pid: number; project: string; since: string };

function readOwner(path: string): Owner | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Owner;
  } catch {
    // Not written yet, or by a check stopped halfway through.
    return undefined;
  }
}

function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // The process is there, run by another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Every checkout of the platform generates the same project: the same Docker project, the same
 * volumes and the same ports. A folder in the temporary folder of the machine, as making one
 * either succeeds or fails, with who holds it. A check that was killed holds it no longer.
 * Returns what releases it.
 */
function lock(name: string) {
  const path = join(tmpdir(), `neithly-studio-check-project-${name}.lock`);
  const ownerFile = join(path, "owner.json");
  for (let attempt = 0; ; attempt++) {
    try {
      mkdirSync(path);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      const owner = readOwner(ownerFile);
      if (attempt === 0 && owner && !running(owner.pid)) {
        rmSync(path, { recursive: true, force: true });
        continue;
      }
      const holder = owner
        ? `process ${owner.pid}, for ${owner.project}, since ${owner.since}`
        : "a check that has not said who it is";
      throw new Refusal(
        `Another check-project runs on this machine (${holder}): wait for its end. ` +
          `If none runs, remove ${path}.`,
      );
    }
  }
  const owner: Owner = { pid: process.pid, project: PROJECT, since: new Date().toISOString() };
  writeFileSync(ownerFile, `${JSON.stringify(owner)}\n`);
  return () => rmSync(path, { recursive: true, force: true });
}

/** `dir` is the folder of the project or a folder in it. */
function inProject(dir: string, project: string) {
  const path = relative(project, dir);
  return path === "" || (!isAbsolute(path) && path.split(sep)[0] !== "..");
}

/**
 * The containers of the Docker project that another checkout left, kept for a look or with
 * --keep: the check would take them over, and its `down -v` would remove them with their
 * volumes. They are left alone.
 */
function refuseOthersContainers(name: string, project = PROJECT) {
  let listed: string;
  try {
    listed = execFileSync(
      "docker",
      [
        "ps",
        "--all",
        "--filter",
        `label=com.docker.compose.project=${name}`,
        "--format",
        '{{.Names}}\t{{.Label "com.docker.compose.project.working_dir"}}',
      ],
      // A Docker that is starting or stuck does not answer at all: the check would wait forever,
      // holding the lock.
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 },
    );
  } catch (error) {
    throw new Refusal(
      `Docker does not answer, which the project needs: ${(error as Error).message.trim()}`,
    );
  }
  const others = listed
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [container = "", dir = ""] = line.split("\t");
      return { container, dir };
    })
    .filter(({ dir }) => dir === "" || !inProject(dir, project));
  if (others.length > 0) {
    const where = [...new Set(others.map(({ dir }) => dir || "an unknown folder"))].join(", ");
    throw new Refusal(
      `The Docker project ${name} belongs to another checkout (${where}): ` +
        `${others.map(({ container }) => container).join(", ")}. Run check-project there, ` +
        `which removes them, or remove them with docker compose -p ${name} down -v.`,
    );
  }
}

/** Its containers, then the folder: removed without following the links of node_modules. */
function removeProject(project = PROJECT) {
  if (!existsSync(project)) {
    return;
  }
  // Compose cannot read its file without the .env of `pnpm bootstrap`, and before it there is
  // no container: a run that failed earlier must not make the next one fail here.
  if (
    existsSync(join(project, "docker/compose.yaml")) &&
    existsSync(join(project, "docker/.env"))
  ) {
    run("docker compose -f docker/compose.yaml down -v --remove-orphans", project);
  }
  if (process.platform === "win32") {
    execSync(`cmd /c rmdir /s /q "${project}"`, { stdio: "inherit" });
  } else {
    execSync(`rm -rf "${project}"`, { stdio: "inherit" });
  }
}

/** docker/compose.yaml and every .env.example: where the ports are written. */
function portFiles(project: string) {
  const folders = [
    "docker",
    ...["apps", "packages"].flatMap((parent) =>
      (existsSync(join(project, parent)) ? readdirSync(join(project, parent)) : []).map(
        (name) => `${parent}/${name}`,
      ),
    ),
  ];
  return [
    "docker/compose.yaml",
    ...folders
      .map((folder) => `${folder}/.env.example`)
      .filter((file) => existsSync(join(project, file))),
  ];
}

function moveToOwnPorts(project = PROJECT) {
  for (const file of portFiles(project)) {
    const path = join(project, file);
    let content = readFileSync(path, "utf8");
    for (const [from, to] of PORTS) {
      content = content
        .replaceAll(`127.0.0.1:${from}:${from}`, `127.0.0.1:${to}:${from}`)
        .replaceAll(`localhost:${from}`, `localhost:${to}`);
    }
    writeFileSync(path, content);
  }
}

/** The boutique, the operations and the app shipping, as one definition. */
function readFixtures(versioned: "before" | "after"): Documents {
  const boutique = readDefinition(BOUTIQUE);
  // The operations have no project.json: the project is the boutique's.
  const operations = readDefinition(join(FIXTURES, "operations"));
  const issues = [...boutique.issues, ...operations.issues.filter((i) => i.document !== "project")];
  if (issues.length > 0) {
    throw new Error(`The fixtures cannot be read: ${JSON.stringify(issues)}`);
  }
  const fixture = (file: string): unknown => JSON.parse(readFileSync(join(FIXTURES, file), "utf8"));
  const both = (kind: Exclude<keyof Documents, "project" | "routes" | "types">) => [
    ...boutique.documents[kind],
    ...operations.documents[kind],
  ];
  const before = fixture("job-versioned.before.json") as { id: string };
  return {
    project: boutique.documents.project,
    apps: [...both("apps"), fixture("shipping.json")],
    tables: both("tables"),
    events: both("events"),
    workflows: both("workflows").map((workflow) =>
      versioned === "before" && (workflow as { id: string }).id === before.id ? before : workflow,
    ),
    blocks: both("blocks"),
  };
}

function editByHand() {
  for (const { path, before, note } of HAND_EDITS) {
    const file = join(PROJECT, path);
    const content = readFileSync(file, "utf8");
    if (!content.includes(before)) {
      throw new Error(`${path} no longer has ${before}, where the edit by hand goes`);
    }
    writeFileSync(
      file,
      content.replace(
        before,
        `${note}
${before}`,
      ),
    );
  }
}

/**
 * A column the user marks private by hand, as the definition has no word for it: the contract
 * test reads it marked in the answer of the route.
 */
function markPrivate() {
  const file = join(PROJECT, "packages/db/src/tables/gadgets.table.ts");
  const content = readFileSync(file, "utf8");
  const marked = content.replace(/^( +weight: )(.+),$/m, "$1privateColumn($2),");
  if (marked === content) {
    throw new Error("gadgets.table.ts no longer has the column weight, marked private here");
  }
  writeFileSync(file, `import { privateColumn } from "../private-column";\n${marked}`);
}

/** The edits by hand are still there, next to what the generation changed. */
function checkEditsKept() {
  for (const { path, note, generated } of HAND_EDITS) {
    const content = readFileSync(join(PROJECT, path), "utf8");
    if (!content.includes(note) || !content.includes(generated)) {
      throw new Error(`The regeneration lost the edit by hand of ${path}, or its own change`);
    }
  }
}

function noConflicts(conflicts: string[]) {
  if (conflicts.length > 0) {
    throw new Error(`The regeneration left conflicts: ${conflicts.join(", ")}`);
  }
}

/** What `blocks` reads of the block written by hand: found in its package, with its module. */
async function checkBlock(documents: Documents) {
  const [found, ...others] = blockFilesOf(PROJECT, documents).filter(
    (file) => file.id === "send-invoice",
  );
  if (!found || others.length > 0) {
    throw new Error("The command blocks does not find send-invoice.ts once");
  }
  const read = blockDocument(
    "send-invoice",
    await importBlock(join(found.folder, "send-invoice.ts")),
    undefined,
    found.module,
  );
  const expected = JSON.parse(
    readFileSync(join(BOUTIQUE, "blocks/send-invoice.json"), "utf8"),
  ) as BlockDocument;
  const shape = (document: BlockDocument) =>
    JSON.stringify([
      document.label,
      document.module,
      (document.input as { required: string[] }).required.toSorted(),
      (document.output as { required: string[] }).required.toSorted(),
    ]);
  if (shape(read) !== shape(expected)) {
    throw new Error("The document of the block is not the one of the definition");
  }
}

async function main() {
  const keep = process.argv.includes("--keep");
  // The name of the Docker project, as the generator writes it in docker/compose.yaml.
  const name = projectName((readFixtures("after").project as { name: string }).name);
  const release = lock(name);
  try {
    refuseOthersContainers(name);
    refuseOthersContainers(projectName(SMALL_TITLE), SMALL);
    // What a failed check, or --keep, left: its containers hold the ports the small ones take.
    removeProject();
    await checkSmall([]);
    await checkSmall(["database"]);
    await checkSmall([], true);
    // An API on a database that has no table yet: nothing to migrate, and it still builds.
    await checkSmall(["database"], true, false);
    await check(keep);
  } finally {
    release();
  }
}

/** A table as the editor of the tool writes the first one, which brings the database. */
const FIRST_TABLE = `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const notesTable = snakeCase.table("notes", {
  id: uuid().primaryKey().defaultRandom(),
  content: text().notNull(),
});
`;

/** A project with no application, as its user would run it: its own check passes. */
async function checkSmall(pieces: Piece[], api = false, table = true) {
  console.log(
    `\nA project with ${[...pieces, ...(api ? ["an API alone"] : [])].join(", ") || "no piece"}.`,
  );
  removeProject(SMALL);
  const apps = api ? [{ id: "api", port: 3000 }] : undefined;
  for (const { path, content } of await projectFiles(SMALL_TITLE, { pieces, apps })) {
    const file = join(SMALL, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  if (pieces.includes("database") && table) {
    mkdirSync(join(SMALL, "packages/db/src/tables"), { recursive: true });
    writeFileSync(join(SMALL, "packages/db/src/tables/notes.table.ts"), FIRST_TABLE);
    writeFileSync(
      join(SMALL, "packages/db/src/schema.ts"),
      'export * from "./tables/notes.table";\n',
    );
  }
  if (pieces.includes("database")) {
    moveToOwnPorts(SMALL);
  }
  run("pnpm install", SMALL);
  // An API alone has the bootstrap too: it writes its .env.
  if (pieces.includes("database") || api) {
    run("pnpm bootstrap", SMALL);
  }
  run("pnpm format:check", SMALL);
  run("pnpm turbo run lint typecheck test build", SMALL);
  if (api && pieces.length === 0) checkExtension();
  if (api && pieces.includes("database")) checkTables();
  removeProject(SMALL);
}

/** The witness extensions: what each is made of is in `fixtures/<folder>`. */
const WITNESS = {
  folder: "witness",
  id: "nocode/witness",
  paths: ["src/stop.hook.ts", "src/witness.hook.ts", "src/witness.module.ts"],
};
/** It has events and workflows (ADR 0097): only an application with the engine takes it. */
const TICKETS = {
  folder: "witness-events",
  id: "nocode/tickets",
  paths: [
    "src/ticket-sold.event.ts",
    "src/ticket-printed.event.ts",
    "src/sell.route.ts",
    "src/print-ticket.workflow.ts",
    "src/count-seats.workflow.ts",
    "src/say.ts",
  ],
};

/** It works on tables of the project, matched as the tool writes it (ADR 0100). */
const TEAMS = {
  folder: "witness-tables",
  id: "nocode/teams",
  paths: ["src/people.ts", "src/groups.type.ts", "src/members.table.ts"],
};

/** The files of a witness extension, by their path in it. */
const witnessFile = (folder: string) => (path: string) =>
  readFileSync(join(FIXTURES, folder, path.replace(/^src\//, "")), "utf8");

const fileOf = (project: string) => (path: string) => {
  const file = join(project, path);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
};

/** Writes the changes of an extension in `project`, and gives the files it wrote. */
function write(project: string, { changes, problems }: { changes: Change[]; problems: string[] }) {
  if (problems.length > 0) throw new Error(`The witness extension: ${problems.join(", ")}`);
  for (const { path, content } of changes) {
    const file = join(project, path);
    mkdirSync(dirname(file), { recursive: true });
    if (content === null) rmSync(file, { force: true });
    else writeFileSync(file, content);
  }
  return changes.filter((change) => change.content !== null).map((change) => change.path);
}

/** Adds a witness extension to applications of `project`, by what the tool uses for it. */
function addExtension(
  project: string,
  { folder, id, paths }: typeof WITNESS,
  apps: readonly string[] = ["api"],
) {
  const extensionFile = witnessFile(folder);
  const extension = extensionSchema.parse({
    manifest: 2,
    kind: "module",
    id,
    name: "Witness",
    version: "1.0.0",
    targets: ["nestjs"],
  });
  const built = buildPlans(
    { id, targets: ["nestjs"] },
    Object.fromEntries(paths.map((path) => [path, extensionFile(path)])),
  );
  const sdkFiles = runtimeFiles(join(PLATFORM, "packages/extension-sdk"));
  const added = planInstall({
    extension,
    plan: built.plans[0]!.plan,
    settings: {},
    apps: apps.map((each) => ({ folder: each, kind: "nestjs" })),
    source: { repository: id, folder: "", commit: "0".repeat(40) },
    extensionFile,
    projectFile: fileOf(project),
    sdkFiles,
  });
  const written = write(project, { ...added, problems: [...built.problems, ...added.problems] });
  return { slug: extension.key, sdkFiles, written };
}

/**
 * An extension that hooks into the API of the small project (ADR 0076), added then removed by what
 * the tool uses for it: the code it writes passes the check of the project, and its hooks run.
 */
function checkExtension() {
  console.log("\nThe same API, with an extension that hooks into it.");
  const install = () => {
    run("pnpm install --no-frozen-lockfile", SMALL);
    // As the tool does before it commits them.
    run("pnpm format", SMALL);
  };
  const { slug, sdkFiles } = addExtension(SMALL, WITNESS);
  install();
  const test = join(SMALL, "apps/api/src/witness.test.ts");
  writeFileSync(test, witnessFile(WITNESS.folder)("witness.test.ts"));
  run("pnpm format:check", SMALL);
  run("pnpm turbo run lint typecheck test build", SMALL);

  rmSync(test);
  write(SMALL, planRemove({ slug, deleteTables: false, projectFile: fileOf(SMALL), sdkFiles }));
  install();
  run("pnpm turbo run typecheck", SMALL);
}

/**
 * An extension that works on two tables of the project: what it declares passes the check of the
 * project, its tables point at those of the project, and it reads and writes them on PostgreSQL. The
 * matches are written as the tool does, which a test of `@repo/element-index` holds to.
 */
function checkTables() {
  console.log("\nThe same project, with an extension that works on its tables.");
  const fixtures = join(FIXTURES, TEAMS.folder);
  mkdirSync(join(SMALL, "packages/db/src/tables"), { recursive: true });
  for (const [from, to] of [
    ["project/clients.table.ts", "packages/db/src/tables/clients.table.ts"],
    ["project/teams.table.ts", "packages/db/src/tables/teams.table.ts"],
    ["project/table-types.ts", "packages/db/src/table-types.ts"],
    ["witness-tables.test.ts", "apps/api/src/witness-tables.test.ts"],
  ] as const) {
    cpSync(join(fixtures, from), join(SMALL, to));
  }
  const schema = join(SMALL, "packages/db/src/schema.ts");
  const exports = ["clients", "teams"].map((name) => `export * from "./tables/${name}.table";\n`);
  // The first tables of the project: its schema exported nothing.
  writeFileSync(schema, exports.join(""));
  addExtension(SMALL, TEAMS);
  run("pnpm install --no-frozen-lockfile", SMALL);
  run("pnpm format", SMALL);
  run("pnpm --filter @repo/db db:generate", SMALL);
  run("pnpm turbo run lint typecheck test build", SMALL);
}

async function check(keep: boolean) {
  removeProject();
  mkdirSync(PROJECT, { recursive: true });

  // Two generations, with edits by hand between them, and the second breaks job-versioned;
  // then a third, which must change nothing. With the tests of the engine: the copy the base
  // holds is checked here.
  // And with the people who sign in, which no route of the fixtures asks for.
  const options = { engineTests: true, pieces: new Set([...ALL_PIECES, "users" as const]) };
  const before = await generateInto(PROJECT, readFixtures("before"), undefined, options);
  noConflicts(before.conflicts);
  editByHand();
  const after = await generateInto(PROJECT, readFixtures("after"), before.state, options);
  noConflicts(after.conflicts);
  checkEditsKept();
  const again = await generateInto(PROJECT, readFixtures("after"), after.state, options);
  if (
    again.changed.length > 0 ||
    JSON.stringify(again.state.files) !== JSON.stringify(after.state.files)
  ) {
    throw new Error(`A generation of the same definition changed: ${again.changed.join(", ")}`);
  }

  // What the user writes by hand: a custom block, and the tests of the shop.
  mkdirSync(dirname(join(PROJECT, BLOCK)), { recursive: true });
  cpSync(join(FIXTURES, "send-invoice.ts"), join(PROJECT, BLOCK));
  cpSync(join(FIXTURES, "boutique.test.ts"), join(PROJECT, "apps/api/src/boutique.test.ts"));
  cpSync(join(FIXTURES, "shipping.test.ts"), join(PROJECT, "apps/shipping/src/shipping.test.ts"));
  // The contract of the admin API as the platform reads it, against the real answers of each app.
  for (const app of ["api", "shipping"]) {
    cpSync(
      join(PLATFORM, "packages/schemas/src/admin.ts"),
      join(PROJECT, `apps/${app}/src/admin/contract.ts`),
    );
    // The contract says its refusals through this module: here their keys are enough.
    writeFileSync(
      join(PROJECT, `apps/${app}/src/admin/say.ts`),
      "export const say = (key: string, _values?: Record<string, unknown>) => key;\n",
    );
    cpSync(
      join(FIXTURES, "admin-contract.test.ts"),
      join(PROJECT, `apps/${app}/src/admin/contract.test.ts`),
    );
  }
  // An extension that sends an event to the engine of the boutique, and a workflow it starts; its own
  // workflows, in both applications.
  const takeBack = withWorkflowsPoint();
  const { written } = addExtension(PROJECT, TICKETS, ["api", "shipping"]);
  takeBack();
  cpSync(
    join(FIXTURES, TICKETS.folder, "witness-events.test.ts"),
    join(PROJECT, "apps/api/src/witness-events.test.ts"),
  );
  moveToOwnPorts();

  // As the README of the project says.
  run("pnpm install");
  // By hand too, once the formatter is there to put the import in its place.
  markPrivate();
  run("pnpm exec oxfmt packages/db/src/tables/gadgets.table.ts");
  // As the tool does with what an extension brings.
  run(`pnpm exec oxfmt ${written.filter((path) => /\.(ts|json)$/.test(path)).join(" ")}`);
  await checkBlock(readFixtures("after"));
  run("pnpm bootstrap");
  run("pnpm format:check");
  run("pnpm turbo run lint typecheck test build");
  console.log("\nIts applications, killed while the workflows of the extension run.");
  await checkRestarts(PROJECT, ["api", "shipping"]);

  console.log("\nThe generated project passes its full check.");
  if (keep) {
    console.log(`Kept: ${PROJECT}. The next check-project removes it.`);
  } else {
    removeProject();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  // A refusal touched nothing: what is there is not this check's.
  if (!(error instanceof Refusal)) {
    console.error(
      `\nKept for a look: ${PROJECT} or ${SMALL}. The next check-project removes them.`,
    );
  }
  process.exitCode = 1;
}
