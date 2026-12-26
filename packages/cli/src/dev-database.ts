import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";

import type { Command } from "#src/dev";
import { postgresBin } from "#src/postgres-binaries";

/**
 * The Postgres of the test project (ADR 0106): the binaries of embedded-postgres, fetched once, a
 * data folder next to the project, the roles the generated project expects (`app_rw` owns the
 * database, `app_ro` reads it), and the `.env` files that `pnpm bootstrap` would write if it had
 * Docker. Stopped when the command ends; its data stays for the next run.
 */

const DATABASE = "app";
/** The first port tried: next to 5432, so that a Postgres of the author's own is left alone. */
const FIRST_PORT = 54329;

/** What is kept of the database between two runs, beside its data. */
interface Saved {
  port: number;
  super: string;
  rw: string;
  ro: string;
}

export interface Database {
  port: number;
  url: (role: "rw" | "ro") => string;
  stop: () => Promise<void>;
}

export interface DatabaseInput {
  /** `<extension folder>/.neithly-studio`: where the data and the settings are kept. */
  root: string;
  /** The test project: its `.env` files are written and `pg` is read from it. */
  project: string;
  command: Command;
  say: (text: string) => void;
  /** Where the binaries are kept; the cache of the machine by default. */
  cache: string;
}

const secret = () => randomBytes(18).toString("hex");

/** The first free port from `start` (a port of 127.0.0.1 that nothing listens on). */
export function freePort(start: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", () => {
      server.close();
      if (start >= start + 200) reject(new Error("No free port"));
      else void freePort(start + 1).then(resolve, reject);
    });
    server.listen(start, "127.0.0.1", () => server.close(() => resolve(start)));
  });
}

/** Postgres refuses to run as root, which a container or a CI job is: it runs as another user. */
function asServer(program: string, args: string[]): [string, string[]] {
  if (process.getuid?.() !== 0) return [program, args];
  return ["runuser", ["-u", "nobody", "--", program, ...args]];
}

/** The SQL that makes what `docker/postgres/init` makes: the two roles and the database. */
export function rolesScript(saved: Saved, superUrl: string, url: (db: string) => string) {
  return `
import pg from "pg";
const run = async (connectionString, statements) => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
};
await run(${JSON.stringify(superUrl)}, [
  "CREATE ROLE app_rw LOGIN PASSWORD '${saved.rw}'",
  "CREATE ROLE app_ro LOGIN PASSWORD '${saved.ro}'",
  "ALTER ROLE app_ro SET default_transaction_read_only = on",
  "CREATE DATABASE ${DATABASE} OWNER app_rw",
]);
await run(${JSON.stringify(url(DATABASE))}, [
  "GRANT USAGE ON SCHEMA public TO app_ro",
  "ALTER DEFAULT PRIVILEGES FOR ROLE app_rw IN SCHEMA public GRANT SELECT ON TABLES TO app_ro",
]);
`;
}

/** What a `.env.example` becomes in the test project: its database and its keys filled in. */
export function envOf(example: string, urls: { rw: string; ro: string }) {
  const keys = new Map<string, string>();
  return example
    .split("\n")
    .map((line) => {
      const [name, ...rest] = line.split("=");
      const value = rest.join("=");
      if (name === "DATABASE_URL") return `${name}=${urls.rw}`;
      if (name === "DATABASE_URL_RO") return `${name}=${urls.ro}`;
      if (["ADMIN_API_KEY", "APPS_SECRET", "API_KEY"].includes(name!) && value === "") {
        if (!keys.has(name!)) keys.set(name!, secret());
        return `${name}=${keys.get(name!)}`;
      }
      return line;
    })
    .join("\n");
}

/** Writes the `.env` of each folder of the project that has a `.env.example`, keeping those there. */
export async function writeEnvFiles(project: string, urls: { rw: string; ro: string }) {
  const folders = [
    "packages/db",
    ...["apps"].flatMap((parent) =>
      existsSync(join(project, parent))
        ? readdirSync(join(project, parent), { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => `${parent}/${entry.name}`)
        : [],
    ),
  ];
  for (const folder of folders) {
    const example = join(project, folder, ".env.example");
    const target = join(project, folder, ".env");
    if (!existsSync(example)) continue;
    const text = envOf(await readFile(example, "utf8"), urls);
    // The URLs and the keys of an earlier run stay as they were, but the database is the one now.
    await writeFile(target, text);
  }
}

/**
 * Starts the database of the test project, making it the first time. The project must have its
 * packages installed: the roles are made with the `pg` of `packages/db`.
 */
export async function startDatabase(input: DatabaseInput): Promise<Database> {
  const data = join(input.root, "postgres");
  const savedFile = join(input.root, "postgres.json");
  const bin = postgresBin(input.cache, input.say);
  const exe = (name: string) => join(bin, process.platform === "win32" ? `${name}.exe` : name);
  const fresh = !existsSync(join(data, "PG_VERSION")) || !existsSync(savedFile);
  let saved: Saved;
  if (fresh) {
    await rm(data, { recursive: true, force: true });
    await mkdir(data, { recursive: true });
    saved = { port: await freePort(FIRST_PORT), super: secret(), rw: secret(), ro: secret() };
    const passwordFile = join(input.root, "postgres.pwfile");
    await writeFile(passwordFile, `${saved.super}\n`, { mode: 0o644 });
    if (process.getuid?.() === 0) {
      // As the user the server will run as: a data folder of root is refused by Postgres.
      for (const folder of [input.root, data]) {
        await input.command(
          "chown",
          [folder === data ? "-R" : "-h", "nobody", folder],
          input.root,
          { quiet: true },
        );
      }
    }
    const [program, args] = asServer(exe("initdb"), [
      "-D",
      data,
      "-U",
      "postgres",
      "--pwfile",
      passwordFile,
      "-A",
      "scram-sha-256",
      "-E",
      "UTF8",
      "--locale=C",
    ]);
    const made = await input.command(program, args, input.root, { quiet: true });
    await rm(passwordFile, { force: true });
    if (!made.ok)
      throw new Error(`initdb failed: ${made.output.trim().split("\n").slice(-3).join(" | ")}`);
    await writeFile(savedFile, JSON.stringify(saved), { mode: 0o600 });
  } else {
    saved = JSON.parse(await readFile(savedFile, "utf8")) as Saved;
  }

  const [program, args] = asServer(exe("pg_ctl"), [
    "-D",
    data,
    "-l",
    join(input.root, "postgres.log"),
    "-w",
    "start",
    "-o",
    `-c listen_addresses=127.0.0.1 -p ${saved.port} -k ${input.root}`,
  ]);
  const started = await input.command(program, args, input.root, { quiet: true });
  if (!started.ok && !existsSync(join(data, "postmaster.pid"))) {
    throw new Error(
      `Postgres did not start: ${started.output.trim().split("\n").slice(-3).join(" | ")} (see ${join(input.root, "postgres.log")})`,
    );
  }

  const url = (user: string, password: string, db: string) =>
    `postgres://${user}:${password}@127.0.0.1:${saved.port}/${db}`;
  if (fresh) {
    const script = rolesScript(saved, url("postgres", saved.super, "postgres"), (db) =>
      url("postgres", saved.super, db),
    );
    const done = await input.command(
      process.execPath,
      ["--input-type=module", "-e", script],
      join(input.project, "packages/db"),
      { quiet: true },
    );
    if (!done.ok)
      throw new Error(
        `The roles of the database could not be made: ${done.output.trim().split("\n").slice(-3).join(" | ")}`,
      );
  }
  const database: Database = {
    port: saved.port,
    url: (role) =>
      url(role === "rw" ? "app_rw" : "app_ro", role === "rw" ? saved.rw : saved.ro, DATABASE),
    stop: async () => {
      const [stop, stopArgs] = asServer(exe("pg_ctl"), ["-D", data, "-m", "fast", "stop"]);
      await input.command(stop, stopArgs, dirname(data), { quiet: true });
    },
  };
  await writeEnvFiles(input.project, { rw: database.url("rw"), ro: database.url("ro") });
  return database;
}
