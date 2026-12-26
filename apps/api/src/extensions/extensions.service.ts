import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { type Db, projectsTable, repositoriesTable } from "@repo/db";
import { APP_KINDS } from "@repo/extensions";
import {
  engineVersion,
  type Extension,
  extensionSchema,
  issuesOf,
  ownedBy,
  toolAccepts,
  toolEngine,
} from "@repo/extensions/extension";
import { servableImage } from "@repo/extensions/images";
import { permissionProblems } from "@repo/extensions/permissions";
import { planSchema } from "@repo/extensions/plan";
import {
  type ExtensionSource,
  ExtensionStore,
  type InstalledExtension,
  SOURCE_FILE,
} from "@repo/extensions/store";
import {
  currentRepository,
  sameRepository,
  type ExtensionItem,
  type InstallExtension,
} from "@repo/schemas";
import { asc, eq, inArray } from "drizzle-orm";

import type { Reach } from "#src/accounts/project-access";
import { DB } from "#src/database";
import { type ApiEnv, ENV } from "#src/env";
import { GitHub } from "#src/extensions/github";
import { MarketplaceService } from "#src/extensions/marketplace.service";
import {
  planDefaultOf,
  ProjectExtensionsService,
} from "#src/extensions/project-extensions.service";
import { ApplicationsService } from "#src/projects/applications.service";
import { ExecutorClient } from "#src/projects/repository/executor-client";
import { refuse } from "#src/refusals";

/** The owner whose repositories hold the official extensions. */
const OFFICIAL_OWNER = "neithly-com";

/** How many earlier tags are read for a version that an older tool accepts. */
const COMPATIBLE_TAGS = 10;

/** Why an extension cannot be installed or removed, as the API says it (`problem`). */
export class ExtensionRefused extends ConflictException {
  constructor(
    readonly problem:
      | "built_in"
      | "id_taken"
      | "in_use"
      | "invalid_extension"
      | "kind_taken"
      | "links"
      | "registry_unavailable"
      | "tool_too_old",
    message: string,
  ) {
    super({ statusCode: 409, problem, message });
  }
}

const toolsOf = (extension: InstalledExtension["extension"]) =>
  (extension.kind === "app-kind" ? (extension.appKind.toolchain ?? []) : []).map(
    ({ name, version }) => ({ name, version }),
  );

/** Each folder under `root` that holds an `extension.json`, at most two levels down. */
async function manifestsUnder(root: string) {
  const found: string[] = [];
  const visit = async (folder: string, depth: number) => {
    if (existsSync(join(folder, "extension.json"))) found.push(relative(root, folder));
    if (depth === 2) return;
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        await visit(join(folder, entry.name), depth + 1);
      }
    }
  };
  await visit(root, 0);
  return found.map((folder) => folder.split("\\").join("/")).sort();
}

/** The first link under `folder`, if any: an extension's files are its own, never a path elsewhere. */
async function linkUnder(folder: string): Promise<string | undefined> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if ((await lstat(path)).isSymbolicLink()) return path;
    if (entry.isDirectory()) {
      const link = await linkUnder(path);
      if (link) return link;
    }
  }
  return undefined;
}

/**
 * The extensions of the instance (ADR 0036): listed with the applications they bring the kind of,
 * imported from a folder of a public GitHub repository at a commit, removed when no application
 * needs them. An import writes a folder into `EXTENSIONS_DIR`, which the executor reads too.
 */
/** The two images an extension presents itself with. */
export type ExtensionImage = "icon" | "banner";

@Injectable()
export class ExtensionsService {
  private readonly logger = new Logger(ExtensionsService.name);
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ExtensionStore) private readonly store: ExtensionStore,
    @Inject(ApplicationsService) private readonly applications: ApplicationsService,
    @Inject(GitHub) private readonly github: GitHub,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(ENV) private readonly env: Pick<ApiEnv, "TOOL_VERSION">,
    @Inject(ProjectExtensionsService) private readonly modules: ProjectExtensionsService,
    @Inject(MarketplaceService) private readonly marketplace: MarketplaceService,
  ) {}

  /**
   * Has the executor remove the tools no extension names any more, after an install or a removal.
   * Best effort: the change is made, and what the executor could not remove it removes at its next
   * start or the next change, so a refusal here fails nothing.
   */
  private async pruneTools() {
    try {
      await this.executor.pruneToolchains();
    } catch (error) {
      this.logger.warn(
        `The tools of the extensions gone were not removed: ${(error as Error).message}`,
      );
    }
  }

  /**
   * The applications of every project, by the kind of their folder and by the modules added to
   * them. A project whose applications
   * cannot be read (no executor answering) counts in `unread`. `reach` leaves out the projects the
   * person asking does not reach (ADR 0066).
   */
  protected async uses(reach?: Reach) {
    const projects = await this.db
      .select({ id: projectsTable.id, slug: projectsTable.slug, name: projectsTable.name })
      .from(projectsTable)
      .innerJoin(repositoriesTable, eq(repositoriesTable.projectId, projectsTable.id))
      .where(reach && inArray(projectsTable.id, [...reach]))
      .orderBy(asc(projectsTable.name));
    const byKind = new Map<string, ExtensionItem["uses"]>();
    const byModule = new Map<string, ExtensionItem["uses"]>();
    const add = (to: typeof byKind, key: string, use: ExtensionItem["uses"][number]) =>
      to.set(key, [...(to.get(key) ?? []), use]);
    let unread = 0;
    for (const project of projects) {
      let read;
      try {
        read = await this.applications.read(project.id);
      } catch (error) {
        this.logger.warn(`The applications of ${project.id} not read: ${(error as Error).message}`);
        unread += 1;
        continue;
      }
      if (read.problem !== null) {
        unread += 1;
        continue;
      }
      let modules;
      try {
        const branches = [read.branch, read.devBranch].filter((branch) => branch !== null);
        modules = await this.modules.appsOfModules(project.id, branches);
      } catch (error) {
        this.logger.warn(`The modules of ${project.id} not read: ${(error as Error).message}`);
        unread += 1;
      }
      for (const application of read.applications) {
        const use = {
          projectId: project.id,
          projectSlug: project.slug,
          projectName: project.name,
          applicationId: application.id,
          applicationName: application.name,
          folder: application.slug,
        };
        const kind = read.kinds[application.id];
        if (kind !== undefined) add(byKind, kind, use);
        for (const [key, folders] of modules ?? []) {
          if (folders.has(application.slug)) add(byModule, key, use);
        }
      }
    }
    return { byKind, byModule, unread };
  }

  /** The projects whose branches have the module `key`, with those branches (E6). */
  protected async addedTo(key: string) {
    const projects = await this.db
      .select({ id: projectsTable.id, name: projectsTable.name })
      .from(projectsTable)
      .innerJoin(repositoriesTable, eq(repositoriesTable.projectId, projectsTable.id))
      .orderBy(asc(projectsTable.name));
    const found: { projectId: string; projectName: string; branches: string[] }[] = [];
    for (const project of projects) {
      try {
        const branches = await this.modules.branchesWith(project.id, key);
        if (branches.length > 0) {
          found.push({ projectId: project.id, projectName: project.name, branches });
        }
      } catch (error) {
        this.logger.warn(`The modules of ${project.id} not read: ${(error as Error).message}`);
      }
    }
    return found;
  }

  private itemOf(installed: InstalledExtension, uses: ExtensionItem["uses"]): ExtensionItem {
    const { extension, source } = installed;
    const official = source.repository.split("/")[0] === OFFICIAL_OWNER;
    return {
      // Its key, `owner--name`: an id of the API, in its routes (ADR 0051).
      id: extension.key,
      name: extension.name,
      version: extension.version,
      description: extension.description ?? null,
      type: extension.kind,
      tier: official ? "official" : "community",
      source: { ...source, repository: currentRepository(source.repository) },
      family: extension.kind === "app-kind" ? extension.appKind.family : null,
      language: extension.kind === "app-kind" ? extension.appKind.language : null,
      targets: extension.targets ?? [],
      planSettings: planSettingsOfItem(extension),
      model: installed.model !== undefined,
      tools: toolsOf(extension),
      uses,
      icon: this.imageUrl(installed, "icon"),
      banner: this.imageUrl(installed, "banner"),
    };
  }

  /** The address of an image the manifest names, versioned so a new release is read again. */
  private imageUrl({ extension }: InstalledExtension, what: ExtensionImage) {
    return extension[what] === undefined
      ? null
      : `/extensions/${extension.key}/images/${what}?v=${encodeURIComponent(extension.version)}`;
  }

  /**
   * The icon or the banner of an installed extension: the bytes, and the type found in them. What
   * the author wrote is not trusted: the file must be inside the extension's folder, of a format,
   * a weight and a size the tool accepts, and a SVG must hold no script (`servableImage`).
   */
  async image(id: string, what: ExtensionImage) {
    const installed = this.store.find(id);
    const path = installed?.extension[what];
    if (installed === undefined || path === undefined) {
      throw new NotFoundException({ statusCode: 404, problem: "no_image" });
    }
    const full = resolve(installed.folder, path);
    if (relative(installed.folder, full).startsWith("..")) {
      throw new NotFoundException({ statusCode: 404, problem: "no_image" });
    }
    // The real path, so that a link inside the folder cannot lead to a file outside it.
    const real = await realpath(full).catch(() => undefined);
    const root = await realpath(installed.folder).catch(() => undefined);
    if (real === undefined || root === undefined || relative(root, real).startsWith("..")) {
      throw new NotFoundException({ statusCode: 404, problem: "no_image" });
    }
    const data = await readFile(real).catch(() => undefined);
    const found = data && servableImage(data, what);
    if (data === undefined || found === undefined) {
      throw new NotFoundException({ statusCode: 404, problem: "no_image" });
    }
    return { data, type: found.type };
  }

  /**
   * The applications of the kind it brings (those of a project name the kind by its name alone),
   * or those a module is added to.
   */
  private usesOf(
    installed: InstalledExtension,
    { byKind, byModule }: Awaited<ReturnType<ExtensionsService["uses"]>>,
  ) {
    return installed.kind
      ? (byKind.get(installed.kind.id) ?? [])
      : (byModule.get(installed.extension.key) ?? []);
  }

  async list(reach?: Reach) {
    const found = await this.uses(reach);
    return {
      extensions: this.store
        .read()
        .extensions.map((each) => this.itemOf(each, this.usesOf(each, found))),
      unread: found.unread,
    };
  }

  /** In a folder of its own, removed after `work`. */
  private async withArchive<T>(
    repository: string,
    commit: string,
    work: (files: string) => Promise<T>,
  ) {
    const temporary = join(tmpdir(), `extension-${randomUUID()}`);
    try {
      return await work(await this.github.download(repository, commit, temporary));
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }

  /** Why the extension of `manifest` cannot be installed from `repository`, if it cannot. */
  private async refusalOf(
    manifest: unknown,
    repository: string,
  ): Promise<
    | {
        ok: false;
        problem:
          | "invalid_extension"
          | "built_in"
          | "id_taken"
          | "kind_taken"
          | "registry_unavailable"
          | "tool_too_old";
        message: string;
      }
    | { ok: true; extension: Extension; installed: InstalledExtension | undefined }
  > {
    const parsed = extensionSchema.safeParse(manifest);
    if (!parsed.success) {
      return { ok: false, problem: "invalid_extension", message: issuesOf(parsed.error) };
    }
    // The id is fixed at the first publication (ADR 0101). An extension of the registry is judged by
    // the repository the registry names for its id, not by the name of the account that holds it:
    // that account may have been renamed, or given the extension, and its old name may now be
    // someone else's. One the registry does not list keeps the rule of its first import: the owner
    // of the id is the owner of the repository.
    const owner = parsed.data.id.includes("/") ? parsed.data.id.split("/")[0] : undefined;
    const listing =
      owner === undefined ? undefined : await this.marketplace.listingOf(parsed.data.id);
    const listedHere =
      listing?.state === "listed" && sameRepository(listing.repository, repository);
    if (listing?.state === "listed" && !listedHere) {
      return {
        ok: false,
        problem: "id_taken",
        message: `${parsed.data.id} is listed in the registry in ${listing.repository}, not in ${repository}`,
      };
    }
    // The registry notes the number GitHub gives the repository: the repository read now must be it.
    if (listing?.state === "listed" && listing.repositoryId !== null) {
      const live = await this.github.repositoryId(repository);
      if (live !== listing.repositoryId) {
        return {
          ok: false,
          problem: "id_taken",
          message: `${repository} is not the repository the registry lists for ${parsed.data.id}`,
        };
      }
    }
    if (
      !listedHere &&
      owner !== undefined &&
      owner.toLowerCase() !== repository.split("/")[0]!.toLowerCase()
    ) {
      return {
        ok: false,
        problem: "invalid_extension",
        message: `id: ${parsed.data.id} is not of the owner of ${repository}`,
      };
    }
    // An id the tool has not seen is added only when the registry answers, so that what it says
    // about the id is known; one already installed keeps being updated.
    if (
      listing?.state === "unknown" &&
      this.store.find(ownedBy(parsed.data, repository).key) === undefined
    ) {
      return {
        ok: false,
        problem: "registry_unavailable",
        message: "The registry does not answer now: try again in a moment",
      };
    }
    // Known by its owner and its name: one of the same name from another owner is another.
    const extension = ownedBy(parsed.data, repository);
    const engine = toolEngine(extension.engines);
    if (!toolAccepts(engine, this.env.TOOL_VERSION)) {
      return {
        ok: false,
        problem: "tool_too_old",
        message: `${extension.id} needs the tool ${engineVersion(engine!)} or newer, and this one is ${this.env.TOOL_VERSION}`,
      };
    }
    // The applications of a project name a kind by its name alone: one name, one kind.
    if (extension.kind === "app-kind") {
      if (APP_KINDS.some((kind) => kind.id === extension.slug)) {
        return {
          ok: false,
          problem: "built_in",
          message: `${extension.slug} is a kind of the tool's own`,
        };
      }
      const namesake = this.store
        .read()
        .extensions.find(
          (each) => each.kind?.id === extension.slug && each.extension.key !== extension.key,
        );
      if (namesake) {
        return {
          ok: false,
          problem: "kind_taken",
          message: `A kind ${extension.slug} is installed already, from ${namesake.source.repository}`,
        };
      }
    }
    const known = this.store.find(extension.key);
    // Installed from where it was: the registry now names the repository it moved to.
    if (known && !listedHere && !sameRepository(known.source.repository, repository)) {
      return {
        ok: false,
        problem: "id_taken",
        message: `${extension.key} is installed already, from ${known.source.repository}`,
      };
    }
    return { ok: true, extension, installed: known };
  }

  /** What the plans of a module do beyond its permissions (E7), read where they are imported. */
  private async permissionsOf(folder: string, extension: Extension) {
    if (extension.kind !== "module") return [];
    const names = await readdir(join(folder, "plans")).catch(() => [] as string[]);
    const problems: string[] = [];
    for (const name of names.filter((each) => each.endsWith(".json")).toSorted()) {
      const read = planSchema.safeParse(
        await readFile(join(folder, "plans", name), "utf8").then(
          (text) => JSON.parse(text) as unknown,
          () => undefined,
        ),
      );
      if (!read.success) {
        problems.push(`plans/${name} is not a plan`);
        continue;
      }
      problems.push(...permissionProblems(read.data, extension, `plans/${name}`));
    }
    return problems;
  }

  /** What `repository` offers at `ref` (its latest tag, else its default branch). */
  async sources(repository: string, ref?: string) {
    const { defaultBranch, tags } = await this.github.describe(repository);
    const at = ref ?? tags[0] ?? defaultBranch;
    const commit = await this.github.commitOf(repository, at);
    const extensions = await this.withArchive(repository, commit, async (files) => {
      const folders = await manifestsUnder(files);
      return Promise.all(
        folders.map(async (folder) => {
          let manifest: unknown;
          try {
            manifest = JSON.parse(await readFile(join(files, folder, "extension.json"), "utf8"));
          } catch (error) {
            manifest = undefined;
            this.logger.debug(`${repository}/${folder}: ${(error as Error).message}`);
          }
          const read = extensionSchema.safeParse(manifest);
          const refusal = await this.refusalOf(manifest, repository);
          const compatible =
            !refusal.ok && refusal.problem === "tool_too_old"
              ? await this.compatibleBefore(repository, folder, tags, at)
              : null;
          return {
            folder,
            id: read.success ? ownedBy(read.data, repository).key : null,
            name: read.success ? read.data.name : null,
            version: read.success ? read.data.version : null,
            description: read.success ? (read.data.description ?? null) : null,
            tools: read.success ? toolsOf(read.data) : [],
            problem: refusal.ok ? null : refusal.problem,
            installed: refusal.ok ? (refusal.installed?.extension.version ?? null) : null,
            compatible,
          };
        }),
      );
    });
    return { repository, defaultBranch, tags, ref: at, commit, extensions };
  }

  /**
   * The newest tag older than `at` where the extension of `folder` is one this tool accepts: a
   * tool too old for the latest version can still install an earlier one. Only the manifest is
   * read, at most COMPATIBLE_TAGS tags back, since GitHub allows 60 requests an hour unsigned.
   */
  private async compatibleBefore(
    repository: string,
    folder: string,
    tags: readonly string[],
    at: string,
  ) {
    const index = tags.indexOf(at);
    const older = tags.slice(index + 1, index + 1 + COMPATIBLE_TAGS);
    const path = folder === "" ? "extension.json" : `${folder}/extension.json`;
    for (const tag of older) {
      let manifest: unknown;
      try {
        const text = await this.github.file(repository, tag, path);
        if (text === undefined) continue;
        manifest = JSON.parse(text);
      } catch (error) {
        this.logger.debug(`${repository}/${path} at ${tag}: ${(error as Error).message}`);
        return null;
      }
      const refusal = await this.refusalOf(manifest, repository);
      if (refusal.ok) return { ref: tag, version: refusal.extension.version };
    }
    return null;
  }

  /**
   * Installs the extension of `folder` in `repository` at `ref`, or puts it in place of the one
   * installed from the same repository (an update). The folder is copied whole beside its place,
   * then moved there: the servers never read half an extension.
   */
  async install({ repository, folder, ref }: InstallExtension, reach?: Reach) {
    const commit = await this.github.commitOf(repository, ref);
    const dir = resolve(this.store.dir);
    await mkdir(dir, { recursive: true });
    const id = await this.withArchive(repository, commit, async (files) => {
      const from = resolve(files, folder);
      if (relative(files, from).startsWith("..") || !existsSync(join(from, "extension.json"))) {
        throw new NotFoundException({
          statusCode: 404,
          problem: "no_extension",
          message: `No extension.json in ${folder || "the root"} of ${repository} at ${ref}`,
        });
      }
      let manifest: unknown;
      try {
        manifest = JSON.parse(await readFile(join(from, "extension.json"), "utf8"));
      } catch (error) {
        throw new ExtensionRefused("invalid_extension", (error as Error).message);
      }
      const refusal = await this.refusalOf(manifest, repository);
      if (!refusal.ok) throw new ExtensionRefused(refusal.problem, refusal.message);
      const link = await linkUnder(from);
      if (link) {
        throw new ExtensionRefused("links", `The extension holds a link: ${relative(from, link)}`);
      }
      const unannounced = await this.permissionsOf(from, refusal.extension);
      if (unannounced.length > 0) {
        throw new ExtensionRefused("invalid_extension", unannounced.join("; "));
      }
      const id = refusal.extension.key;
      const source: ExtensionSource = {
        repository,
        folder,
        ref,
        commit,
        installedAt: new Date().toISOString(),
      };
      const ready = join(dir, `.${randomUUID()}`);
      await cp(from, ready, { recursive: true });
      await writeFile(join(ready, SOURCE_FILE), `${JSON.stringify(source, null, 2)}\n`);
      // An extension imported before its key was its folder name stays in its folder: a copy beside
      // it would be left out by the store (the key is taken), and the update would never show.
      const place = this.store.find(id)?.folder ?? join(dir, id);
      const old = join(dir, `.${randomUUID()}`);
      if (existsSync(place)) await rename(place, old);
      await rename(ready, place);
      await rm(old, { recursive: true, force: true });
      this.store.forget();
      return id;
    });
    const installed = this.store.find(id);
    if (!installed) throw new Error(`The extension ${id} was copied but is not read`);
    await this.pruneTools();
    return this.itemOf(installed, this.usesOf(installed, await this.uses(reach)));
  }

  /**
   * Removes an imported extension that no application needs, in any project: one that the person
   * does not reach holds it too, and is not named to them (ADR 0066).
   */
  async remove(id: string, reach?: Reach) {
    const installed = this.store.find(id);
    if (!installed) {
      throw refuse.notFound("no_such_extension", `No extension ${id}`, { slug: id });
    }
    // A module is refused by `addedTo`, which reads every branch and names them.
    const uses = installed.kind ? this.usesOf(installed, await this.uses()) : [];
    // A module is in the lock file of the branches that have it, not in the kinds of applications.
    const added = installed.kind ? [] : await this.addedTo(id);
    if (added.length > 0) {
      const named = added
        .filter((each) => reach === undefined || reach.has(each.projectId))
        .map((each) => `${each.projectName} (${each.branches.join(", ")})`);
      if (named.length < added.length) named.push("others in projects you are not assigned to");
      throw new ExtensionRefused(
        "in_use",
        `${installed.extension.name} is added to ${named.join(", ")}: remove it there first`,
      );
    }
    if (uses.length > 0) {
      const named = uses
        .filter((use) => reach === undefined || reach.has(use.projectId))
        .map((use) => `${use.projectName}/${use.folder}`);
      if (named.length < uses.length) named.push("others in projects you are not assigned to");
      throw new ExtensionRefused(
        "in_use",
        `${uses.length} application(s) are of the kind ${installed.kind!.id}: ${named.join(", ")}`,
      );
    }
    // Moved aside first: the servers stop reading it at once, even if removing its files fails.
    const aside = join(this.store.dir, `.${randomUUID()}`);
    await rename(installed.folder, aside);
    this.store.forget();
    await rm(aside, { recursive: true, force: true });
    await this.pruneTools();
  }
}

/** The settings that pick a plan, each with its default as `planSettingsOf` takes it. */
function planSettingsOfItem(extension: Extension): ExtensionItem["planSettings"] {
  return Object.entries(extension.settings ?? {}).flatMap(
    ([name, setting]): ExtensionItem["planSettings"] =>
      setting.type === "boolean"
        ? [{ name, options: [], default: planDefaultOf(setting), label: setting.label ?? null }]
        : setting.type === "choice"
          ? [
              {
                name,
                options: setting.options,
                default: planDefaultOf(setting),
                label: setting.label ?? null,
              },
            ]
          : [],
  );
}
