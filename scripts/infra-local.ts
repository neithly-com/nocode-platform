/**
 * The infrastructure of dev without Docker (`pnpm infra:local`, `pnpm infra:local down`): where
 * `pnpm infra:up` cannot run, as in a cloud session, the same Postgres and Valkey, started from
 * binaries, on the same ports, with the same roles and databases (`docker/postgres/init`).
 *
 * Postgres is the version of `docker/postgres/Dockerfile`, which the migrations need (`uuidv7()`
 * came with 18): the one on the PATH if it is that version, else the binaries that the npm
 * package of embedded-postgres ships, fetched once into `.infra/`. Valkey is `valkey-server`, or
 * `redis-server`, which BullMQ takes as well, from the PATH. The init scripts run with `psql`
 * from the PATH, of any version.
 *
 * Its data stays in `.infra/` until that folder is deleted.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  chownSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";

import { postgresBin as fetchedBin } from "@repo/cli/postgres-binaries";

export { binariesPackage, binariesVersion } from "@repo/cli/postgres-binaries";

const root = join(import.meta.dirname, "..");
const infra = join(root, ".infra");
const POSTGRES_PORT = 5432;
const VALKEY_PORT = 6379;

/** The version of Postgres the image of docker/postgres runs: `FROM postgres:18.6`. */
export function postgresVersion(dockerfile: string) {
  const version = /^FROM postgres:(\d+(?:\.\d+)?)/m.exec(dockerfile)?.[1];
  if (!version) throw new Error("docker/postgres/Dockerfile names no version of postgres.");
  return version;
}

/** The settings of docker/.env (or its example): passwords and the name of the database. */
export function readEnv(text: string) {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (match) values[match[1]!] = match[2]!;
  }
  return values;
}

function answers(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

function which(command: string) {
  const found = spawnSync(process.platform === "win32" ? "where" : "which", [command], {
    encoding: "utf8",
  });
  return found.status === 0 ? found.stdout.split(/\r?\n/)[0]!.trim() : undefined;
}

/** The folder of pg_ctl, initdb and postgres of the version asked. */
function postgresBin(version: string) {
  const onPath = which("pg_ctl");
  if (onPath) {
    const said = execFileSync(onPath, ["--version"], { encoding: "utf8" });
    if (said.includes(` ${version}`)) return join(onPath, "..");
  }
  // What the command of the authors fetches too: one way to get the binaries (ADR 0106).
  return fetchedBin(infra, console.log, version);
}

/**
 * Postgres refuses to run as root, which a cloud session is: its commands then run as the user
 * `postgres` of the system, or `nobody`.
 */
function asServer(): { user?: string; run: (command: string, args: string[]) => void } {
  const isRoot = process.getuid?.() === 0;
  const user = isRoot ? (hasUser("postgres") ? "postgres" : "nobody") : undefined;
  return {
    user,
    run: (command, args) => {
      const [file, all] = user
        ? ["runuser", ["-u", user, "--", command, ...args]]
        : [command, args];
      execFileSync(file, all, { stdio: "inherit" });
    },
  };
}

function hasUser(name: string) {
  return spawnSync("id", [name]).status === 0;
}

async function up() {
  const env = readEnv(
    readFileSync(
      join(root, existsSync(join(root, "docker/.env")) ? "docker/.env" : "docker/.env.example"),
      "utf8",
    ),
  );
  const db = env.APP_DB || "app";
  mkdirSync(infra, { recursive: true });

  if (await answers(POSTGRES_PORT)) {
    console.log(`Something answers on ${POSTGRES_PORT}: Postgres is left as it is.`);
  } else {
    const version = postgresVersion(readFileSync(join(root, "docker/postgres/Dockerfile"), "utf8"));
    const bin = postgresBin(version);
    const server = asServer();
    const data = join(infra, "postgres-data");
    const fresh = !existsSync(join(data, "PG_VERSION"));
    if (fresh) {
      mkdirSync(data, { recursive: true });
      const passwordFile = join(infra, "postgres-password");
      writeFileSync(passwordFile, `${env.POSTGRES_PASSWORD || "postgres"}\n`, { mode: 0o644 });
      if (server.user) {
        const id = Number(execFileSync("id", ["-u", server.user], { encoding: "utf8" }));
        for (const path of [infra, data]) chownSync(path, id, -1);
      }
      server.run(join(bin, "initdb"), [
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
      rmSync(passwordFile);
    }
    server.run(join(bin, "pg_ctl"), [
      "-D",
      data,
      "-l",
      join(infra, "postgres.log"),
      "-w",
      "start",
      "-o",
      `-c listen_addresses=127.0.0.1 -p ${POSTGRES_PORT} -k ${infra}`,
    ]);
    if (fresh) {
      if (!which("psql")) throw new Error("psql is needed once, to make the roles.");
      const scripts = join(root, "docker/postgres/init");
      for (const script of readdirSync(scripts).sort()) {
        execFileSync("sh", [join(scripts, script)], {
          stdio: "inherit",
          env: {
            ...process.env,
            PGHOST: "127.0.0.1",
            PGPORT: String(POSTGRES_PORT),
            PGPASSWORD: env.POSTGRES_PASSWORD || "postgres",
            APP_RW_PASSWORD: env.APP_RW_PASSWORD,
            APP_RO_PASSWORD: env.APP_RO_PASSWORD,
            APP_DB: db,
            APP_TEST_DB: `${db}_test`,
          },
        });
      }
    }
  }

  if (await answers(VALKEY_PORT)) {
    console.log(`Something answers on ${VALKEY_PORT}: Valkey is left as it is.`);
  } else {
    const valkey = which("valkey-server") ?? which("redis-server");
    if (!valkey) throw new Error("Install valkey-server or redis-server, then run this again.");
    const data = join(infra, "valkey-data");
    mkdirSync(data, { recursive: true });
    execFileSync(valkey, [
      "--port",
      String(VALKEY_PORT),
      "--bind",
      "127.0.0.1",
      "--dir",
      data,
      "--daemonize",
      "yes",
      "--logfile",
      join(infra, "valkey.log"),
    ]);
  }
  console.log("Postgres and Valkey are up. Then: pnpm --filter @repo/db db:migrate:test");
}

function down() {
  const data = join(infra, "postgres-data");
  if (existsSync(join(data, "postmaster.pid"))) {
    const version = postgresVersion(readFileSync(join(root, "docker/postgres/Dockerfile"), "utf8"));
    asServer().run(join(postgresBin(version), "pg_ctl"), ["-D", data, "-m", "fast", "stop"]);
  }
  const cli = which("valkey-cli") ?? which("redis-cli");
  if (cli) spawnSync(cli, ["-p", String(VALKEY_PORT), "shutdown", "nosave"], { stdio: "inherit" });
}

if (import.meta.main) {
  try {
    if (process.argv[2] === "down") down();
    else await up();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
