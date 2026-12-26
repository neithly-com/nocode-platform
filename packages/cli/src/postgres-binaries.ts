import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The Postgres an author's test project runs on, without Docker (ADR 0106): the binaries that the
 * npm packages `@embedded-postgres/<os>-<cpu>` ship, fetched once into a cache of the machine. Its
 * two pure functions are also those of `scripts/infra-local.ts`, which starts the tool's own.
 */

/** The version of Postgres the tool runs (`docker/postgres/Dockerfile` of the base). */
export const POSTGRES_VERSION = "18.6";

/** The npm package of embedded-postgres with the binaries of this machine, if there is one. */
export function binariesPackage(platform: string, arch: string) {
  const os = { linux: "linux", darwin: "darwin", win32: "windows" }[platform];
  const cpu = { x64: "x64", arm64: "arm64" }[arch];
  return os && cpu ? `@embedded-postgres/${os}-${cpu}` : undefined;
}

/** The version of embedded-postgres that ships a version of Postgres: 18.6 → 18.6.0-beta.N. */
export function binariesVersion(versions: readonly string[], postgres: string) {
  const [major, minor = "0"] = postgres.split(".");
  const prefix = `${major}.${minor}.0-`;
  return versions.filter((version) => version.startsWith(prefix)).at(-1);
}

/** Where the binaries are kept for every project of the machine. */
export const cacheFolder = (env: Readonly<Record<string, string | undefined>> = process.env) =>
  join(
    env.NEITHLY_STUDIO_CACHE ??
      join(env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "neithly-studio"),
  );

/** The folder of `pg_ctl`, `initdb` and `postgres`, fetched into the cache the first time. */
export function postgresBin(
  cache: string,
  say: (text: string) => void = () => {},
  version: string = POSTGRES_VERSION,
) {
  const name = binariesPackage(process.platform, process.arch);
  if (!name) {
    throw new Error(
      `There is no Postgres ${version} to run on ${process.platform}-${process.arch}: start one yourself and give its address in DATABASE_URL`,
    );
  }
  const target = join(cache, `postgres-${version}`);
  if (existsSync(join(target, "bin"))) return join(target, "bin");

  // npm is there wherever Node is: it gives the versions and the tarball, with no library of ours.
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const run = (args: string[], cwd?: string) =>
    execFileSync(npm, args, { encoding: "utf8", shell: process.platform === "win32", cwd });
  const versions = JSON.parse(run(["view", name, "versions", "--json"])) as string[];
  const exact = binariesVersion(versions, version);
  if (!exact) throw new Error(`${name} ships no Postgres ${version}`);
  say(`Fetching Postgres ${version} once (${name}@${exact}), kept in ${cache}\n`);
  const download = join(cache, "download");
  rmSync(download, { recursive: true, force: true });
  mkdirSync(download, { recursive: true });
  const file = run(["pack", `${name}@${exact}`, "--pack-destination", download])
    .trim()
    .split(/\r?\n/)
    .at(-1)!;
  // `tar` is on Windows 10 and later, as on the others.
  execFileSync("tar", ["-xzf", join(download, file), "-C", download]);
  // The package keeps its links in a list that its install script makes again: `npm pack` runs none.
  const native = join(download, "package", "native");
  if (existsSync(join(native, "pg-symlinks.json"))) {
    execFileSync(process.execPath, [join(download, "package", "scripts", "hydrate-symlinks.js")]);
  }
  renameSync(native, target);
  rmSync(download, { recursive: true, force: true });
  return join(target, "bin");
}
