import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Logger } from "@nestjs/common";
import { isMap, isScalar, parseDocument } from "yaml";

import type { Account } from "#src/command";
import { logged, messageOf } from "#src/failures";
import { collect, type Collected } from "#src/packages/store-collector";
import { COPY_SCRIPT } from "#src/packages/store-copy-script";

/**
 * One copy of the packages for every project (ADR 0095). pnpm's global virtual store keeps the
 * packages in one folder and makes the `node_modules` of a project only links into it. Nobody
 * but the tool writes there: a system user of its own installs the lockfile of a project in a
 * scratch folder, from the server's registry, with no script and no pnpmfile; the project's own
 * user then installs offline from a view of the store, a folder of its own that holds a private
 * copy of the index and links to the packages, which it can read and not write.
 *
 * Any step that does not work (a package with a script to run, a dependency from a file or a
 * link, a lockfile out of date) leaves the install to the project's own store, as before.
 */

/** What the scratch folder gets of the project: the files that say what is installed. */
const MAX_FILES = 2_000;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_DEPTH = 8;
const SKIPPED = ["node_modules", ".git", "dist", "build", ".turbo", ".next"];

/**
 * The settings of `pnpm-workspace.yaml` the lockfile depends on, and no other: a project does not
 * choose the store, the registry, the hooks or the linker of an install the store user runs.
 */
const WORKSPACE_KEYS = [
  "packages",
  "catalog",
  "catalogs",
  "overrides",
  "packageExtensions",
  "autoInstallPeers",
  "excludeLinksFromLockfile",
  "peersSuffixMaxLength",
];

/**
 * Makes `index.snapshot.db` from the index of the store, as the store user: `VACUUM INTO` writes
 * a whole, consistent copy even while pnpm keeps the index in WAL mode, which a copy of the file
 * would not. Written under another name and moved, so a view never copies a half-made one. Nothing
 * when the store has no index yet.
 */
const SNAPSHOT_SCRIPT = `
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const [store] = process.argv.slice(1);
const index = store + "/index.db";
const partial = store + "/index.snapshot.db.part";
if (!fs.existsSync(index)) process.exit(0);
fs.rmSync(partial, { force: true });
const db = new DatabaseSync(index, { readOnly: true });
try {
  db.exec("VACUUM INTO '" + partial.replaceAll("'", "''") + "'");
} finally {
  db.close();
}
fs.renameSync(partial, store + "/index.snapshot.db");
`;

/** The arguments of Node that run COPY_SCRIPT from a folder into another. */
function copyArguments(from: string, to: string) {
  return [
    "-e",
    COPY_SCRIPT,
    from,
    to,
    String(MAX_FILES),
    String(MAX_BYTES),
    String(MAX_DEPTH),
    ...SKIPPED,
  ];
}

export interface StoreRun {
  exitCode: number;
  output: string;
}

/** What the store needs of the executor: its commands, its users and its folders. */
export interface StoreHost {
  /** The system user of the store; undefined when the commands do not run as users. */
  account(): Promise<Account>;
  /** pnpm in `cwd`, as `account`. */
  pnpm(
    cwd: string,
    account: Account,
    home: string,
    args: string[],
    signal?: AbortSignal,
  ): Promise<StoreRun>;
  /** A command as `account` (the executor's own user without one); fails when it does. */
  command(bin: string, args: string[], cwd: string, account: Account): Promise<unknown>;
  /** Makes folders the account's, readable by every user and writable by it alone. */
  claim(paths: string[], account: Account): Promise<void>;
  /** Makes a folder and what is in it the account's, closed to every other user. */
  own(path: string, account: Account): Promise<void>;
  /** Removes folders, as the account. */
  remove(paths: string[], cwd: string, account: Account): Promise<void>;
}

/** An install that links what its lockfile holds, and may be served from the store. */
export function linksOnly(options: string[]) {
  return !options.some((option) => ["--lockfile-only", "--no-frozen-lockfile"].includes(option));
}

/** The text of `pnpm-workspace.yaml` kept to what the lockfile depends on. */
export function sanitizedWorkspace(text: string): string | undefined {
  const document = parseDocument(text, { merge: false, uniqueKeys: false });
  if (document.errors.length > 0 || !isMap(document.contents)) return undefined;
  const kept = document.contents.items.filter(
    (entry) => isScalar(entry.key) && WORKSPACE_KEYS.includes(String(entry.key.value)),
  );
  document.contents.items = kept;
  return document.toString();
}

export class SharedStore {
  private readonly logger = new Logger(SharedStore.name);
  constructor(
    /** The folder of the store: its packages, its index and its scratch folders. */
    readonly dir: string,
    private readonly registry: string,
    private readonly host: StoreHost,
  ) {}

  /** The folder pnpm calls the store: `files`, `links` and the index are under its `v11`. */
  private get packages() {
    return join(this.dir, "packages");
  }

  /** Installs running now, and the cleaning waiting for them: see `installing` and `clean`. */
  private active = 0;
  private cleaning: Promise<unknown> | undefined;
  private drained: (() => void) | undefined;

  /**
   * Runs an install that fills the store and links from it. Installs run together; the cleaning
   * waits for them and holds the next ones back, because what it removes is what no project links
   * *yet*: a package a fill just reused would be removed between its fill and its link.
   */
  async installing<T>(work: () => Promise<T>): Promise<T> {
    while (this.cleaning) await this.cleaning.catch(() => undefined);
    this.active += 1;
    try {
      return await work();
    } finally {
      this.active -= 1;
      if (this.active === 0) this.drained?.();
    }
  }

  /**
   * Removes the packages no project of `homes` reaches and that are older than `graceMs`
   * (store-collector.ts), with no install running. Undefined when one is already under way.
   */
  async clean(homes: string[], graceMs: number): Promise<Collected | undefined> {
    if (this.cleaning) return undefined;
    const job = (async () => {
      while (this.active > 0) await new Promise<void>((resolve) => (this.drained = resolve));
      const account = await this.host.account();
      // A cut in the middle of a fill leaves its scratch folder. No install runs now, so what is
      // older than the grace belongs to no fill.
      await this.dropOldScratch(graceMs, account);
      return collect(
        join(this.packages, "v11"),
        homes,
        {
          command: (bin, args, cwd) => this.host.command(bin, args, cwd, account),
          remove: (paths, cwd) => this.host.remove(paths, cwd, account),
        },
        graceMs,
      );
    })();
    this.cleaning = job;
    try {
      return await job;
    } finally {
      this.cleaning = undefined;
    }
  }

  private async dropOldScratch(graceMs: number, account: Account) {
    const folder = join(this.dir, "scratch");
    const old: string[] = [];
    for (const name of await readdir(folder).catch(() => [] as string[])) {
      const info = await lstat(join(folder, name)).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs >= graceMs) old.push(join(folder, name));
    }
    if (old.length > 0) await this.host.remove(old, this.dir, account);
  }

  /**
   * Makes the user of the store again in a new container, with the numbers that own its folder.
   * Nothing when the store has never been filled.
   */
  async restore() {
    try {
      await lstat(this.dir);
    } catch {
      return;
    }
    await this.host.account();
  }

  /**
   * Makes the folders of the store, its user's and readable by every project. Only the folders:
   * what the store user writes in them is readable as it comes, and a store is never made over
   * (the projects' users could no longer read it, and 500 MB would be walked at each install).
   */
  async prepare() {
    // The folder first: the user of the store takes the numbers that own it.
    await mkdir(this.dir, { recursive: true });
    const account = await this.host.account();
    await mkdir(join(this.packages, "v11"), { recursive: true });
    await mkdir(join(this.dir, "scratch"), { recursive: true });
    await this.host.claim(
      [this.dir, this.packages, join(this.packages, "v11"), join(this.dir, "scratch")],
      account,
    );
    return account;
  }

  /**
   * Installs the lockfile of the folder into the store, as its user. False when it cannot be done
   * the safe way: the install is then the project's own.
   */
  async fill(work: string, project: { account: Account }, signal?: AbortSignal): Promise<boolean> {
    // One at a time: each ends with a snapshot of the index, which a second fill writing to it
    // would tear. A fill that finds everything already in the store is short.
    const turn = this.filling.then(() => this.fillNow(work, project, signal));
    this.filling = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  }

  private filling: Promise<void> = Promise.resolve();

  private async fillNow(
    work: string,
    project: { account: Account },
    signal?: AbortSignal,
  ): Promise<boolean> {
    const account = await this.prepare();
    const scratch = join(this.dir, "scratch", randomBytes(8).toString("hex"));
    const clean = `${scratch}-clean`;
    try {
      // The project's user copies the files, then the store user takes the folder: what the
      // project's code does with its own folder reaches the store user's files by no link.
      await mkdir(scratch);
      await this.host.own(scratch, project.account);
      try {
        await this.host.command(
          process.execPath,
          copyArguments(work, scratch),
          work,
          project.account,
        );
      } catch (error) {
        this.logger.warn(`The project could not be copied into the store: ${messageOf(error)}`);
        return false;
      }
      await this.host.own(scratch, account);
      // The project's code may hold a file of the scratch folder open for writing, and a handle
      // outlives a change of owner. The store user therefore copies everything again into a
      // folder that was never the project's, and installs from that one.
      await mkdir(clean);
      await this.host.own(clean, account);
      await this.host.command(process.execPath, copyArguments(scratch, clean), clean, account);
      if (!(await this.keepWorkspaceSettings(clean))) return false;
      await writeFile(join(clean, ".npmrc"), `registry=${this.registry}\n`, { flag: "wx" });
      await this.host.own(clean, account);
      const done = await this.host.pnpm(
        clean,
        account,
        this.dir,
        [
          "install",
          "--frozen-lockfile",
          "--ignore-scripts",
          "--ignore-pnpmfile",
          "--registry",
          this.registry,
          "--config.enableGlobalVirtualStore=true",
          "--store-dir",
          this.packages,
        ],
        signal,
      );
      if (done.exitCode !== 0) return false;
      await this.host.command(
        process.execPath,
        ["-e", SNAPSHOT_SCRIPT, join(this.packages, "v11")],
        this.dir,
        account,
      );
      return true;
    } finally {
      await this.host
        .remove([scratch, clean], this.dir, account)
        .catch(logged(this.logger, "The scratch folders of the store were not removed"));
      await rm(scratch, { recursive: true, force: true }).catch(
        logged(this.logger, `${scratch} was not removed`),
      );
      await rm(clean, { recursive: true, force: true }).catch(
        logged(this.logger, `${clean} was not removed`),
      );
    }
  }

  /** The workspace file of the scratch folder, kept to the settings the lockfile depends on. */
  private async keepWorkspaceSettings(scratch: string) {
    const path = join(scratch, "pnpm-workspace.yaml");
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      // A project with no workspace file: nothing to keep.
      return true;
    }
    const kept = sanitizedWorkspace(text);
    if (kept === undefined) return false;
    await writeFile(path, kept);
    return true;
  }

  /**
   * The folder a project gives pnpm as its store: a copy of the index and links to the packages
   * of the store, all the project user's own, so that it can write nothing of the store's.
   */
  async view(home: string, account: Account) {
    const view = join(home, ".store-view");
    const root = join(view, "v11");
    const shared = join(this.packages, "v11");
    // As the project's user: it owns `home`, and may have put a link on this path. Root following
    // it would remove or hand over the real store.
    const as = (bin: string, args: string[]) => this.host.command(bin, args, home, account);
    await as("mkdir", ["-p", "--", join(root, "projects")]);
    // The index of the view is a copy of the last snapshot, made again at each install: a fill of
    // another project has added packages to the store since, and an index without them would make
    // the offline link fail. It is made under another name and moved, as the project's user.
    await as("cp", ["-f", "--", join(shared, "index.snapshot.db"), join(root, "index.db.part")]);
    await as("mv", ["-f", "--", join(root, "index.db.part"), join(root, "index.db")]);
    for (const name of ["files", "links"]) {
      await as("rm", ["-rf", "--", join(root, name)]);
      await as("ln", ["-s", "--", join(shared, name), join(root, name)]);
    }
    return view;
  }

  /** The options an install gets to link from the view, offline. */
  static linkOptions(view: string) {
    return [
      "--offline",
      "--config.enableGlobalVirtualStore=true",
      // pnpm asks the registry for publication dates even offline; the store was filled by an
      // install that refused the versions younger than the delay.
      "--config.minimumReleaseAge=0",
      "--store-dir",
      view,
    ];
  }
}
