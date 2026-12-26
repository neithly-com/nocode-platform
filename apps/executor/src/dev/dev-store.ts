import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Logger } from "@nestjs/common";

import { isMissing, messageOf } from "#src/failures";
import type { Job } from "#src/jobs";
import { Locks } from "#src/locks";
import { InvalidRequest, PROJECT_ID } from "#src/names";

/** An application of Dev: its folder in `apps/`, its admin key, the port it listens on. */
export type DevApp = { id: string; adminKey: string; port: number };

/**
 * The Dev of a project, as the executor keeps it: what to deploy, and where it runs. The API
 * gives the branch and the applications; the executor makes the ports and the passwords.
 */
export type DevConfig = {
  branch: string;
  apps: DevApp[];
  /** What a person gave it (ADR 0084); an older file has none. */
  variables?: Record<string, string>;
  /** The passwords of its role in Postgres and of its user in Valkey: made once. */
  databasePassword: string;
  valkeyPassword: string;
  /** The folder Dev runs from, `a` or `b` in `dev/`, and its commit: none before a deploy. */
  slot: "a" | "b" | null;
  commit: string | null;
  /** When that commit started to run; none before a deploy (an older file has none either). */
  deployedAt?: string | null;
  /**
   * The job of the last deploy asked, until it ends: a restart of the executor forgets the jobs,
   * and makes that deploy again, once only (`resumed`), or a build that takes the tool down would
   * do it at each start.
   */
  owed?: { job: string; resumed?: boolean } | undefined;
};

/** The ports of Dev, 4100 to 4999 by default: none of the tool's own. */
export type PortRange = { first: number; last: number };

/** The name of an application's folder in `apps/`, which is its package name too. */
const APP_ID = /^[a-z0-9][a-z0-9-]{0,49}$/;

export function appId(id: string) {
  if (!APP_ID.test(id)) throw new InvalidRequest(`Not an application folder: ${id}`);
  return id;
}

/** A password of Dev: hex, so that it goes in a URL and in SQL as it is. */
export function devPassword() {
  return randomBytes(24).toString("hex");
}

/**
 * The port of each application: the one it had, or the lowest that no application of any
 * project holds. Ports stay with their application from one deploy to the next.
 */
export function allocatePorts(
  wanted: string[],
  current: DevApp[],
  taken: Set<number>,
  range: PortRange,
) {
  const held = new Set(taken);
  const ports = new Map<string, number>();
  for (const app of current) {
    if (wanted.includes(app.id)) ports.set(app.id, app.port);
  }
  for (const port of ports.values()) held.add(port);
  for (const id of wanted) {
    if (ports.has(id)) continue;
    let port = range.first;
    while (held.has(port)) port += 1;
    if (port > range.last) throw new InvalidRequest("No port of Dev is free");
    ports.set(id, port);
    held.add(port);
  }
  return ports;
}

/** The name of the file of the migrations not written, after the id of the project. */
const UNWRITTEN = ".json.migrations";

/**
 * The configurations of Dev, one file per project in `<workspaces>/.dev`, which root alone
 * reads: they hold the admin keys and the passwords. Not in the folder of a project, whose
 * user could change them.
 */
export class DevStore {
  private readonly logger = new Logger(DevStore.name);
  private readonly dir: string;
  /** One change of the store at a time: the ports of a project depend on those of the others. */
  private readonly locks = new Locks();

  constructor(root: string) {
    this.dir = join(root, ".dev");
  }

  private path(projectId: string) {
    if (!PROJECT_ID.test(projectId)) throw new InvalidRequest("The project id must be a uuid");
    return join(this.dir, `${projectId}.json`);
  }

  /**
   * Runs a change of the store after the ones before it, whatever their outcome: what it reads
   * stays true until it writes. Every read then write of a configuration goes through it.
   */
  update<T>(change: () => Promise<T>): Promise<T> {
    return this.locks.run("store", change);
  }

  async read(projectId: string): Promise<DevConfig | undefined> {
    try {
      return JSON.parse(await readFile(this.path(projectId), "utf8")) as DevConfig;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async write(projectId: string, config: DevConfig) {
    await this.put(this.path(projectId), config);
  }

  private async put(path: string, value: DevConfig | Job[]) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700);
    // Written aside, then put in place: a stop halfway leaves the old file whole. A name of its
    // own, so that two writes never share the file aside.
    const next = `${path}.${randomBytes(6).toString("hex")}.next`;
    try {
      await writeFile(next, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      await rename(next, path);
    } catch (error) {
      await rm(next, { force: true });
      throw error;
    }
  }

  async remove(projectId: string) {
    await rm(this.path(projectId), { force: true });
  }

  private unwrittenPath(projectId: string) {
    return this.path(projectId).replace(/\.json$/, UNWRITTEN);
  }

  /**
   * The last migrations job of each branch, when it wrote none: kept on the disk, as a restart
   * forgets the jobs. Dev is held while the migration of its branch is missing (test of 2026-12-15,
   * M4), and the merge of any branch says it (N1). With or without a Dev.
   */
  async unwritten(projectId: string): Promise<Job[]> {
    try {
      const kept = JSON.parse(await readFile(this.unwrittenPath(projectId), "utf8")) as Job | Job[];
      // Until 2026-12-16, the job of the branch of Dev alone.
      return Array.isArray(kept) ? kept : [kept];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  /** Keeps the last migrations job of a branch if it failed, or forgets the one before. */
  async keepUnwritten(projectId: string, job: Job) {
    const before = await this.unwritten(projectId);
    const others = before.filter((kept) => kept.branch !== job.branch);
    if (job.status === "failed") await this.put(this.unwrittenPath(projectId), [job, ...others]);
    else if (others.length === 0) await this.forgetUnwritten(projectId);
    else if (others.length < before.length) await this.put(this.unwrittenPath(projectId), others);
  }

  async forgetUnwritten(projectId: string) {
    await rm(this.unwrittenPath(projectId), { force: true });
  }

  /** The projects that have one. */
  async projectsUnwritten() {
    return (await this.names())
      .filter((name) => name.endsWith(UNWRITTEN))
      .map((name) => name.slice(0, -UNWRITTEN.length))
      .filter((projectId) => PROJECT_ID.test(projectId));
  }

  private async names() {
    try {
      return await readdir(this.dir);
    } catch (error) {
      if (!isMissing(error)) this.logger.warn(`The folder of Dev is not read: ${messageOf(error)}`);
      return [];
    }
  }

  /**
   * Marks the database and the Valkey user of a removed Dev as still to drop, until they are: a
   * drop that failed is tried again by the next deploy or the deletion of the project, which the
   * configuration gone would no longer tell.
   */
  async markTeardown(projectId: string) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(`${this.path(projectId)}.teardown`, "", { mode: 0o600 });
  }

  async teardownPending(projectId: string) {
    try {
      await stat(`${this.path(projectId)}.teardown`);
      return true;
    } catch {
      return false;
    }
  }

  async clearTeardown(projectId: string) {
    await rm(`${this.path(projectId)}.teardown`, { force: true });
  }

  /**
   * Every project that has a Dev. A file that cannot be read is left out, and said through
   * `unreadable`: the others are listed all the same.
   */
  async list(unreadable: (projectId: string, error: Error) => void = () => {}) {
    const names = await this.names();
    const configs: { projectId: string; config: DevConfig }[] = [];
    for (const name of names) {
      const projectId = name.replace(/\.json$/, "");
      if (!name.endsWith(".json") || !PROJECT_ID.test(projectId)) continue;
      try {
        const config = await this.read(projectId);
        if (config) configs.push({ projectId, config });
      } catch (error) {
        unreadable(projectId, error as Error);
      }
    }
    return configs;
  }
}
