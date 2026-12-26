import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { ConflictException, Inject, Injectable } from "@nestjs/common";
import {
  CONTROLLER_FILE,
  extensionCalls,
  readFile as readElements,
  withTypedNodeCalls,
} from "@repo/element-index";
import { PERMISSIONS_FILE, ROLES_FILE } from "@repo/extensions/adopt-roles";
import {
  engineFile,
  eventConstant,
  eventName,
  type InstallInput,
  type InstallResult,
  importsPackage,
  type Lock,
  type LockedExtension,
  KEPT_FOLDER,
  keptPath,
  LOCK_FILES,
  lockSource,
  askedBy,
  catalogOf,
  planInstallSet,
  planOverrides,
  planRemoveSet,
  planServices,
  pluggedHooks,
  readLock,
  SDK_FOLDER,
} from "@repo/extensions/apply";
import { CHANGELOG, mentions, notesBetween, silentVersions } from "@repo/extensions/changelog";
import {
  type Candidate,
  type Catalog,
  dependantsOf,
  keyOfId,
  removalSet,
  type Resolution,
  resolveInstall,
} from "@repo/extensions/dependencies";
import { type Extension, extensionSchema } from "@repo/extensions/extension";
import { goneLabel } from "@repo/extensions/gone-names";
import { messageText, saidOf } from "@repo/extensions/messages";
import { permissionProblems } from "@repo/extensions/permissions";
import { type Plan, planKey, planSchema, problemsOfPlan } from "@repo/extensions/plan";
import { FORMER_RUNTIME_FILES } from "@repo/extensions/project-runtime";
import { closedRows } from "@repo/extensions/removal-list";
import {
  answerersOf,
  answerFile,
  PROJECT_ANSWERS,
  SERVICES,
  servicesAskedBy,
  unansweredIn,
} from "@repo/extensions/services";
import {
  ExtensionStore,
  type InstalledExtension,
  readExtensionFile,
  readPlan,
} from "@repo/extensions/store";
import { declaresTable } from "@repo/extensions/tables";
import { compareVersions, parseVersion } from "@repo/extensions/versions";
import type {
  AddExtension,
  ExtensionPreview,
  ExtensionRemoval,
  ProjectExtensions,
  ProjectServices,
  RemoveProjectExtension,
  ServiceName,
  SetProjectServices,
  SetRouteOverrides,
} from "@repo/schemas";

import { type ApiEnv, ENV } from "#src/env";
import { GitHub } from "#src/extensions/github";
import { type Listed, MarketplaceService } from "#src/extensions/marketplace.service";
import { sdkFiles } from "#src/extensions/sdk-files";
import { ApplicationsService } from "#src/projects/applications.service";
import { BranchCommits } from "#src/projects/branches/branch-commits.service";
import { DraftsService } from "#src/projects/branches/drafts.service";
import type { ReadShown } from "#src/projects/branches/shown-files";
import { ExecutorClient, ifMissing } from "#src/projects/repository/executor-client";
import { RepositoryService } from "#src/projects/repository/repository.service";
import { refuse } from "#src/refusals";

import { type ProjectRoute, takenByProject } from "./taken-routes";

/** A note past it is cut: a changelog is a few lines by version, and the preview is asked often. */
const MAX_NOTE = 20_000;

/** Why a module cannot be added: the API says it as `problem`, with the list of reasons. */
export class ExtensionNotAdded extends ConflictException {
  constructor(message: string, problems: string[]) {
    super({
      statusCode: 409,
      problem: "extension_not_added",
      message,
      problems,
      said: saidOf([message, ...problems]),
    });
  }
}

/** Why a module cannot be removed: the API says it as `problem`, with the list of reasons. */
export class ExtensionNotRemoved extends ConflictException {
  constructor(message: string, problems: string[]) {
    super({
      statusCode: 409,
      problem: "extension_not_removed",
      message,
      problems,
      said: saidOf([message, ...problems]),
    });
  }
}

/** Why routes of a module cannot be overridden so. */
export class RoutesNotChanged extends ConflictException {
  constructor(message: string, problems: string[]) {
    super({
      statusCode: 409,
      problem: "routes_not_changed",
      message,
      problems,
      said: saidOf(problems),
    });
  }
}

/** Why the services of a branch cannot be chosen so. */
export class ServicesNotChanged extends ConflictException {
  constructor(message: string, problems: string[]) {
    super({
      statusCode: 409,
      problem: "services_not_changed",
      message,
      problems,
      said: saidOf(problems),
    });
  }
}

/** A branch as the editor showed it at one moment. */
type Shown = { head: string; read: ReadShown };

/**
 * The modules of the projects (ADR 0051): what adding one to applications writes, shown first,
 * then written as drafts of the branch the developer indicates (ADR 0091): the tool commits
 * nothing. It never runs the code of the extension: it applies its plan.
 */
@Injectable()
export class ProjectExtensionsService {
  constructor(
    @Inject(ExtensionStore) private readonly store: ExtensionStore,
    @Inject(ApplicationsService) private readonly applications: ApplicationsService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(GitHub) private readonly github: GitHub,
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
    @Inject(MarketplaceService) private readonly marketplace: MarketplaceService,
    @Inject(ENV) private readonly env: Pick<ApiEnv, "TOOL_VERSION">,
  ) {}

  /** The files of versions installed before, by commit: an archive is read once. */
  private readonly releases = new Map<string, Promise<Map<string, string>>>();

  /** The modules installed on a branch of a project, from its lock file. */
  async list(projectId: string, branch: string): Promise<ProjectExtensions> {
    const lock = await this.lockOf(projectId, branch);
    return {
      branch,
      extensions: Object.entries(lock.extensions).map(([slug, locked]) => ({
        slug,
        id: locked.id,
        version: locked.version,
        apps: locked.apps,
        settings: locked.settings,
        tables: locked.tables.map((table) => table.name),
        routes: locked.routes.map(({ method, path }) => ({ method, path })),
        providers: locked.providers.map(({ kind, name }) => ({ kind, name })),
        overrides: locked.overrides,
        reason: locked.reason ?? "chosen",
        provides: [...((locked.provides as readonly string[] | undefined) ?? [])],
        requires: (locked.requires ?? []).map((each) => ({ ...each })),
      })),
    };
  }

  /** The branches of a project whose lock file holds the module `key`: those that need it (E6). */
  async branchesWith(projectId: string, key: string) {
    const { branches } = await this.executor.describeWorkspace(projectId);
    const found: string[] = [];
    for (const branch of branches) {
      if (key in (await this.lockOf(projectId, branch.name)).extensions) found.push(branch.name);
    }
    return found;
  }

  /** The folders of the applications each module is added to, on the branches given. */
  async appsOfModules(projectId: string, branches: readonly string[]) {
    const found = new Map<string, Set<string>>();
    for (const branch of branches) {
      const { extensions } = await this.lockOf(projectId, branch);
      for (const [key, { apps }] of Object.entries(extensions)) {
        found.set(key, new Set([...(found.get(key) ?? []), ...apps]));
      }
    }
    return found;
  }

  /** What adding the module of `slug` would write, and why it could not. */
  async preview(projectId: string, slug: string, body: AddExtension): Promise<ExtensionPreview> {
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const work = await this.work(projectId, slug, body);
    const { resolution, installed, key, settings, plan, result, previous, conflicts } = work;
    const set = this.setOf(resolution, work.pending);
    const shared = {
      set,
      choices: resolution.choices.map((choice) => ({
        capability: choice.capability,
        options: choice.options.map((option) => ({
          ...option,
          name: this.nameOf(keyOfId(option.id)),
        })),
      })),
      satisfied: resolution.satisfied.map(({ capability, by, version }) => ({
        capability,
        by,
        version,
      })),
      declaredConflicts: resolution.conflicts,
      adaptations: resolution.adaptations.map((each) => ({ ...each, range: each.range ?? null })),
    };
    if (!result) {
      // The person has to choose, or something stands in the way, or a release has to be imported:
      // no file is known yet.
      const warnings = [
        ...resolution.warnings,
        ...(work.pending.length > 0
          ? [
              `${work.pending.map((step) => step.id).join(", ")} must be imported first: its files are shown once it is`,
            ]
          : []),
      ];
      return {
        plan: key,
        settings,
        installed: previous?.version ?? null,
        baseAddress: (body.baseAddress ?? previous?.baseAddress) || null,
        takenRoutes: [],
        conflicts: [],
        files: [],
        tables: [],
        renamable: [],
        routes: plan.operations.flatMap((each) =>
          each.op === "route" ? [{ method: each.method, path: each.path }] : [],
        ),
        env: [],
        providers: [],
        hooks: [],
        dependencies: [],
        services: [],
        updates: [],
        ...shared,
        problems: resolution.problems,
        said: saidOf([...resolution.problems, ...warnings]),
        warnings,
      };
    }
    const before = new Set(
      result.changes.filter((change) => change.content !== null).map((change) => change.path),
    );
    const existing = await this.existingOf(projectId, body.branch, [...before]);
    const locked = result.lock.extensions[key];
    const takenRoutes = locked
      ? takenByProject(
          locked,
          await this.projectRoutes(projectId, body.branch, locked.apps, (path) =>
            this.read(projectId, body.branch, path),
          ),
        )
      : [];
    return {
      plan: key,
      settings,
      installed: previous?.version ?? null,
      baseAddress: result.lock.extensions[key]?.baseAddress ?? null,
      takenRoutes,
      conflicts,
      files: result.changes.map((change) => ({
        path: change.path,
        change:
          change.content === null ? "removed" : existing.has(change.path) ? "changed" : "added",
      })),
      // As they will be named: the person may have renamed them.
      tables:
        result.tables.length > 0
          ? result.tables.map((table) => table.name)
          : plan.operations.flatMap((each) => (each.op === "table" ? [each.name] : [])),
      renamable: result.tables,
      routes: plan.operations.flatMap((each) =>
        each.op === "route" ? [{ method: each.method, path: each.path }] : [],
      ),
      env: plan.operations.flatMap((each) =>
        each.op === "env" ? [{ name: each.name, secret: each.secret ?? false }] : [],
      ),
      providers: plan.operations.flatMap((each) =>
        each.op === "provider" ? [{ kind: each.kind, name: each.name }] : [],
      ),
      hooks: pluggedHooks(result.lock, installed.extension.key).map(({ at, before, after }) => ({
        at,
        before: before.map((key) => this.nameOf(key)),
        after: after.map((key) => this.nameOf(key)),
      })),
      dependencies: plan.operations.flatMap((each) =>
        each.op === "dependency" ? Object.keys(each.catalog) : [],
      ),
      services: this.servicesOf(slug, result.lock, work.lock, set),
      updates: this.updatesOf(result, work.lock, work.versions),
      ...shared,
      problems: result.problems,
      warnings: [...resolution.warnings, ...result.warnings],
      said: saidOf([...result.problems, ...resolution.warnings, ...result.warnings]),
    };
  }

  /**
   * The updates that lose a name (#1970): what is gone, beside what the author says of each version
   * gone through. Whether a name was renamed is theirs to say: the tool only finds it missing.
   */
  private updatesOf(
    { gone, lock }: InstallResult,
    now: Lock,
    versions: ReadonlyMap<string, readonly string[]>,
  ): ExtensionPreview["updates"] {
    return gone.map(({ key, names }) => {
      const from = now.extensions[key]!.version;
      const { version: to, source } = lock.extensions[key]!;
      const stored = this.store.find(key)!;
      const { slug, docs } = stored.extension;
      const changelog = readExtensionFile(stored, docs?.changelog ?? CHANGELOG) ?? "";
      const notes = notesBetween(changelog, from, to);
      return {
        key,
        name: stored.extension.name,
        from,
        to,
        repository: source.repository,
        gone: names.map(({ kind, table, name }) => ({ kind, table: table ?? null, name })),
        notes: notes.map(({ version, date, text }) => ({
          version,
          date,
          text: text.length > MAX_NOTE ? `${text.slice(0, MAX_NOTE)}…` : text,
          names: names.filter((each) => mentions(text, each, slug)).map(goneLabel),
        })),
        silent: silentVersions(versions.get(key) ?? [], notes, from, to),
      };
    });
  }

  /** The services the extensions of a set ask for, as `lock` would have them; `now` is the branch. */
  private servicesOf(
    slug: string,
    lock: Lock,
    now: Lock,
    set: ExtensionPreview["set"],
  ): ExtensionPreview["services"] {
    // The one asked for first, then those it brings; not those it leaves as they are.
    const written = set.filter(({ key, action }) => key === slug || action !== "keep");
    return written.toReversed().flatMap(({ key, name }) =>
      servicesAskedBy(lock, key).map((service) => ({
        extension: key,
        extensionName: name,
        service,
        allowed: now.extensions[key]?.asks?.includes(service)
          ? (now.extensions[key].allows ?? []).includes(service)
          : null,
        ...this.answersOf(lock, service),
        unanswered: unansweredIn(lock, key, service),
      })),
    );
  }

  /** Who answers a service, and who can. */
  private answersOf(lock: Lock, service: ServiceName) {
    const named = (key: string) => ({
      key,
      name: key === PROJECT_ANSWERS ? null : this.nameOf(key),
    });
    const who = lock.services?.[service];
    return {
      who: who === undefined ? null : named(who),
      options: answerersOf(lock, service).map(named),
    };
  }

  /** The services the extensions of a branch ask for, who answers and who may use them (ADR 0104). */
  async services(projectId: string, branch: string): Promise<ProjectServices> {
    const { read } = await this.drafts.shown(projectId, branch);
    const lock = await this.lockOf(projectId, branch, async (path) => (await read(path))?.content);
    const services = SERVICES.flatMap((service) => {
      const askedBy = Object.entries(lock.extensions).flatMap(([key, locked]) =>
        servicesAskedBy(lock, key).includes(service)
          ? [
              {
                key,
                id: locked.id,
                name: this.nameOf(key),
                allowed: (locked.allows ?? []).includes(service),
                unanswered: unansweredIn(lock, key, service),
              },
            ]
          : [],
      );
      return askedBy.length === 0 ? [] : [{ service, ...this.answersOf(lock, service), askedBy }];
    });
    return { branch, services };
  }

  /**
   * Chooses who answers the services of a branch and who may use them, as its drafts: the lock file,
   * the lists of its applications, and the file to fill in where the code of the project answers.
   */
  async setServices(projectId: string, { branch, services, allow }: SetProjectServices) {
    await this.branchCommits.refuseProtected(projectId, branch);
    const shown = await this.drafts.shown(projectId, branch);
    const reader = async (path: string) => (await shown.read(path))?.content;
    const lock = await this.lockOf(projectId, branch, reader);
    const apps = [...new Set(Object.values(lock.extensions).flatMap((locked) => locked.apps))];
    const project = await this.projectFiles(projectId, branch, [], apps, reader);
    const result = planServices({
      ...(services ? { services } : {}),
      ...(allow ? { allows: allow } : {}),
      projectFile: (path) => project.get(path),
      sdkFiles: sdkFiles(),
    });
    if (result.problems.length > 0) {
      throw new ServicesNotChanged("The services cannot change so", result.problems);
    }
    const changes = await this.changed(projectId, branch, result.changes, reader);
    const files = await this.toDrafts(projectId, branch, shown, changes);
    return { branch, files, extensions: Object.keys(allow ?? {}) };
  }

  /**
   * The routes the controllers of the applications declare, as written literally. The controllers
   * come from a search of the branch, so one only in a draft is not seen: the warning is not blocking.
   */
  private async projectRoutes(
    projectId: string,
    branch: string,
    apps: readonly string[],
    reader: (path: string) => Promise<string | undefined>,
  ): Promise<ProjectRoute[]> {
    const { files } = await this.executor.search(projectId, {
      branch,
      query: "@Controller(",
      caseSensitive: true,
      wholeWord: false,
      regex: false,
      drafts: [],
    });
    const paths = files
      .map((file) => file.path)
      .filter(
        (path) => CONTROLLER_FILE.test(path) && apps.some((app) => path.startsWith(`apps/${app}/`)),
      );
    const read = await Promise.all(paths.map(async (path) => ({ path, text: await reader(path) })));
    return read.flatMap(({ path, text }) =>
      text === undefined
        ? []
        : (readElements(path, text).routes ?? []).map((route) => ({
            app: /^apps\/([^/]+)\//.exec(path)![1]!,
            method: route.method,
            path: route.route,
            file: path,
          })),
    );
  }

  /** The name of an extension of a project: its key when the instance no longer has it. */
  private nameOf(key: string) {
    return this.store.find(key)?.extension.name ?? key;
  }

  /** The steps of a resolution as the console shows them. */
  private setOf(
    resolution: Resolution,
    pending: readonly PendingImport[],
  ): ExtensionPreview["set"] {
    return resolution.steps.map((step) => ({
      id: step.id,
      key: step.key,
      name: step.extension?.name ?? this.nameOf(step.key),
      version: step.version,
      action: step.action,
      reason: step.reason,
      requiredBy: step.requiredBy,
      follows: step.follows,
      verified: step.verified,
      importFrom: pending.find((each) => each.key === step.key)?.from ?? null,
    }));
  }

  /**
   * Adds the module of `slug`, and what it needs, as drafts of `body.branch` (ADR 0091): one plan,
   * all or none. The tool commits nothing: the developer reads the changes and commits them.
   */
  async add(projectId: string, slug: string, body: AddExtension) {
    // Before any plan is worked out: a protected branch receives no extension, no update, no setting.
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const work = await this.work(projectId, slug, body);
    const { result, installed, resolution } = work;
    if (resolution.choices.length > 0) {
      throw new ExtensionNotAdded(
        `${installed.extension.name} needs a choice`,
        resolution.choices.map((choice) => `Choose what gives ${choice.capability}`),
      );
    }
    if (resolution.problems.length > 0) {
      throw new ExtensionNotAdded(
        `${installed.extension.name} cannot be added`,
        resolution.problems,
      );
    }
    if (work.pending.length > 0) {
      throw new ExtensionNotAdded(
        `${installed.extension.name} needs extensions the instance does not have yet`,
        work.pending.map((step) => `Import ${step.id} ${step.version} first`),
      );
    }
    if (!result || result.problems.length > 0) {
      throw new ExtensionNotAdded(
        `${installed.extension.name} cannot be added`,
        result?.problems ?? [],
      );
    }
    if (result.changes.length === 0) {
      throw new ExtensionNotAdded(
        `${installed.extension.name} ${installed.extension.version} is already on ${body.branch}: nothing to change`,
        ["The branch has this version with these settings already"],
      );
    }
    const files = await this.toDrafts(projectId, body.branch, work.read!, result.changes);
    return {
      branch: body.branch,
      files,
      extensions: resolution.steps.filter((step) => step.action !== "keep").map((step) => step.key),
    };
  }

  /**
   * Writes changes as the drafts of a branch, all or none. `read` is the branch as the changes were
   * worked out from, never a later one: a draft saved since refuses them all (#1709). A file only a
   * draft has is given up when the change deletes it.
   */
  private async toDrafts(
    projectId: string,
    branch: string,
    { head, read }: Shown,
    formatted: { path: string; content: string | null }[],
  ) {
    const drafts: {
      path: string;
      content: string | null;
      base: string;
      baseSha: string | null;
      previous?: string | null;
    }[] = [];
    const givenUp: { path: string; previous: string | null }[] = [];
    for (const change of formatted) {
      const now = await read(change.path);
      if (change.content === null) {
        if (now === undefined) continue;
        if (now.baseSha === null) givenUp.push({ path: change.path, previous: now.previous });
        else drafts.push({ ...now, path: change.path, content: null });
      } else if (now === undefined) {
        drafts.push({ path: change.path, content: change.content, base: head, baseSha: null });
      } else if (now.content !== change.content) {
        drafts.push({ ...now, path: change.path, content: change.content });
      }
    }
    if (drafts.length === 0 && givenUp.length === 0) return [];
    await this.drafts.saveMany(projectId, { branch, drafts, remove: givenUp });
    return [...drafts, ...givenUp].map((draft) => draft.path).toSorted();
  }

  /** What removing the module of `slug` from a branch would write. */
  async previewRemoval(
    projectId: string,
    slug: string,
    body: RemoveProjectExtension,
  ): Promise<ExtensionRemoval> {
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const { result, removes, lock } = await this.removal(projectId, slug, body);
    const neededBy = dependantsOf(lock, slug).map((key) => ({ key, name: this.nameOf(key) }));
    const existing = await this.existingOf(
      projectId,
      body.branch,
      result.changes.filter((change) => change.content !== null).map((change) => change.path),
    );
    const warnings = [
      ...result.warnings,
      ...(await this.callsLeft(projectId, body.branch, slug, lock.extensions[slug])),
    ];
    return {
      neededBy,
      removes,
      files: result.changes.map((change) => ({
        path: change.path,
        change:
          change.content === null ? "removed" : existing.has(change.path) ? "changed" : "added",
      })),
      tables: result.tables,
      problems: result.problems,
      warnings,
      said: saidOf([...result.problems, ...warnings]),
      notices: await Promise.all(
        removes.flatMap((key) => {
          const removal = lock.extensions[key]?.removal;
          return removal ? [this.notice(projectId, body.branch, key, removal)] : [];
        }),
      ),
    };
  }

  /**
   * Removes the module of `slug` as drafts of `body.branch`, with the extensions that need it when
   * `withDependants` says so, those that need others first: the tool commits nothing.
   */
  async remove(projectId: string, slug: string, body: RemoveProjectExtension) {
    await this.branchCommits.refuseProtected(projectId, body.branch);
    // Its rows go with the next migration: the name typed again says it was meant.
    if (body.deleteTables && body.confirm !== slug) {
      throw new ExtensionNotRemoved(`Type ${slug} to delete its tables`, [
        `confirm is not ${slug}`,
      ]);
    }
    const { result, removes, shown } = await this.removal(projectId, slug, body);
    if (result.problems.length > 0) {
      throw new ExtensionNotRemoved(`${slug} cannot be removed`, result.problems);
    }
    const changes = await this.changed(
      projectId,
      body.branch,
      result.changes,
      async (path) => (await shown.read(path))?.content,
    );
    const files = await this.toDrafts(projectId, body.branch, shown, changes);
    return { branch: body.branch, files, extensions: removes };
  }

  /**
   * Changes the path, access or rate limit of routes of a module, as drafts of the branch: the lock
   * file and the lists of its apps, never its files.
   */
  async setOverrides(projectId: string, slug: string, body: SetRouteOverrides) {
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const shown = await this.drafts.shown(projectId, body.branch);
    const reader = async (path: string) => (await shown.read(path))?.content;
    const project = await this.projectFiles(projectId, body.branch, [slug], [], reader);
    const result = planOverrides({
      slug,
      overrides: body.overrides,
      projectFile: (path) => project.get(path),
      sdkFiles: sdkFiles(),
    });
    if (result.problems.length > 0) {
      throw new RoutesNotChanged(`The routes of ${slug} cannot change so`, result.problems);
    }
    const changes = await this.changed(projectId, body.branch, result.changes, reader);
    const files = await this.toDrafts(projectId, body.branch, shown, changes);
    return { branch: body.branch, files, extensions: [slug] };
  }

  /**
   * The code of the applications that still calls the module of `slug`: it stays after the
   * removal, and the branch no longer type checks.
   */
  private async callsLeft(
    projectId: string,
    branch: string,
    slug: string,
    locked: LockedExtension | undefined,
  ) {
    const lock = await this.lockOf(projectId, branch);
    const apps = lock.extensions[slug]?.apps ?? [];
    const lists = await Promise.all(
      apps.map(async (app) => {
        const path = `apps/${app}/src/extensions.ts`;
        return { path, text: (await this.read(projectId, branch, path)) ?? "" };
      }),
    );
    // What names its nodes: each object the list of an app gives it, and the calls by their name.
    const objects = lists.flatMap(({ path, text }) =>
      (readElements(path, text).nodeFunctions ?? [])
        .filter((each) => each.extension === slug)
        .map((each) => `${each.object}.`),
    );
    const searches = await Promise.all(
      [...new Set([...objects, "runExtensionNode("])].map((query) =>
        this.executor.search(projectId, {
          branch,
          query,
          caseSensitive: true,
          wholeWord: false,
          regex: false,
          drafts: [],
        }),
      ),
    );
    const callers = new Set(
      searches
        .flatMap(({ files }) => files.map((file) => file.path))
        .filter((path) => apps.some((app) => path.startsWith(`apps/${app}/src/`)))
        .filter((path) => path.endsWith(".ts") && !path.endsWith("/src/extensions.ts")),
    );
    const files = await Promise.all(
      [...callers].toSorted().map(async (path) => ({
        path,
        text: (await this.read(projectId, branch, path)) ?? "",
      })),
    );
    const left = extensionCalls([...lists, ...files], slug).map(
      ({ path, method, call }) =>
        `${path}${method === undefined ? "" : `, step ${method},`} still calls ${call}: it fails without the extension`,
    );
    const usersOf = await this.eventUsers(projectId, branch, slug, locked);
    let unknown = false;
    for (const { file } of locked?.events ?? []) {
      const users = usersOf(eventConstant(slug, file));
      unknown ||= users === undefined;
      left.push(
        ...(users ?? []).map((path) =>
          messageText({ code: "stillUses", path, event: eventName(file) }),
        ),
      );
    }
    return unknown || searches.some((search) => search.timedOut || search.truncated)
      ? [...left, "some calls may not be listed: the search of the project was cut short"]
      : left;
  }

  /**
   * Whether the code of an application imports a package its extensions brought (#1562): one that
   * does stays in its `package.json`. A search cut short, or that fails, says yes for all: a
   * package is never taken out on a guess.
   */
  private async importedPackages(
    projectId: string,
    branch: string,
    removes: readonly string[],
    project: ReadonlyMap<string, string>,
  ) {
    const names = new Set<string>();
    for (const slug of removes) {
      const text = project.get(`packages/${slug}/package.json`);
      if (text === undefined) continue;
      try {
        const { dependencies = {} } = JSON.parse(text) as { dependencies?: Record<string, string> };
        for (const name of Object.keys(dependencies)) {
          if (!name.startsWith("@repo/")) names.add(name);
        }
      } catch {
        // A manifest that does not read brought nothing that can be told.
      }
    }
    const linesOf = await this.linesWith(projectId, branch, names);
    return (app: string, name: string) =>
      linesOf(name)?.some(
        (hit) => hit.path.startsWith(`apps/${app}/`) && importsPackage(hit.text, name),
      ) ?? true;
  }

  /**
   * Whether the project itself uses a package its extensions ask for (#1958): its code imports it,
   * or a `package.json` that no extension writes in has it. As above, a doubt says yes.
   */
  private async packagesInUse(
    projectId: string,
    branch: string,
    lock: Lock,
    names: ReadonlySet<string>,
  ) {
    const linesOf = await this.linesWith(projectId, branch, names);
    const extensions = Object.entries(lock.extensions);
    const theirs = extensions.map(([key]) => `packages/${key}/`);
    const written = new Set(
      extensions.flatMap(([, { apps }]) => apps.map((app) => `apps/${app}/package.json`)),
    );
    return (name: string) =>
      linesOf(name)?.some(
        ({ path, text }) =>
          !theirs.some((folder) => path.startsWith(folder)) &&
          (importsPackage(text, name) ||
            (/(^|\/)package\.json$/.test(path) &&
              !written.has(path) &&
              text.trimStart().startsWith(`"${name}":`))),
      ) ?? true;
  }

  /**
   * The file of the project that declares a table one of its extensions would add (#1969). Asked of
   * the names new to the project only. A search cut short says none: the migration then refuses.
   */
  private async projectTables(
    projectId: string,
    branch: string,
    lock: Lock,
    installs: readonly InstallInput[],
    reader: (path: string) => Promise<string | undefined>,
  ) {
    const names = new Set(
      installs.flatMap(({ extension, plan, renames }) => {
        const own = [lock.extensions[extension.key], lock.kept?.[extension.key]]
          .flatMap((each) => each?.tables ?? [])
          .map((table) => table.file);
        return plan.operations.flatMap((each) =>
          each.op === "table" && !own.includes(each.file)
            ? [renames?.[each.name]?.name ?? each.name]
            : [],
        );
      }),
    );
    const linesOf = await this.linesWith(projectId, branch, names);
    const declared = new Map<string, string>();
    for (const name of names) {
      const paths = new Set(
        (linesOf(name) ?? [])
          .map((line) => line.path)
          .filter((path) => path.startsWith("packages/db/src/"))
          .filter((path) => !path.startsWith(`${KEPT_FOLDER}/`)),
      );
      // The whole file: the name of a table with indexes is on a line of its own.
      for (const path of paths) {
        if (declaresTable((await reader(path)) ?? "", name)) declared.set(name, path);
      }
    }
    return (name: string) => declared.get(name);
  }

  /**
   * The lines that hold each name, in the branch as the editor shows it, its drafts included;
   * nothing for one whose search was cut short or failed.
   */
  private async linesWith(projectId: string, branch: string, names: Iterable<string>) {
    const found = new Map<string, { path: string; text: string }[]>();
    await Promise.all(
      [...names].map(async (name) => {
        const search = await this.drafts
          .search(projectId, {
            branch,
            query: name,
            caseSensitive: true,
            wholeWord: false,
            regex: false,
          })
          .catch(() => undefined);
        if (search === undefined || search.timedOut || search.truncated) return;
        const lines = search.files.flatMap(({ path, lines: hits }) =>
          hits.map(({ text }) => ({ path, text })),
        );
        found.set(name, lines);
      }),
    );
    return (name: string) => found.get(name);
  }

  /**
   * The files of the applications of an extension that name each event `plan` no longer has, by the
   * constant they have for it (ADR 0097), drafts included. A search cut short, or that fails, tells
   * nothing: the event is then kept.
   */
  private async eventUsers(
    projectId: string,
    branch: string,
    slug: string,
    before: Pick<LockedExtension, "apps" | "events"> | undefined,
    plan?: Plan,
  ) {
    const sent = new Set(
      (plan?.operations ?? []).flatMap((each) =>
        each.op === "event" ? [eventName(each.file)] : [],
      ),
    );
    const found = new Map<string, readonly string[]>();
    await Promise.all(
      (before?.events ?? []).map(async ({ file }) => {
        if (sent.has(eventName(file))) return;
        const constant = eventConstant(slug, file);
        try {
          const search = await this.drafts.search(projectId, {
            branch,
            query: constant,
            caseSensitive: true,
            wholeWord: true,
            regex: false,
          });
          if (search.timedOut || search.truncated) return;
          const users = search.files
            .map((each) => each.path)
            .filter((path) => before!.apps.some((app) => path.startsWith(`apps/${app}/`)))
            // The list the tool writes, where the constant is made.
            .filter((path) => !path.endsWith("/src/extensions.ts"));
          found.set(constant, users.toSorted());
        } catch {
          // Nothing is told: it is kept.
        }
      }),
    );
    return (constant: string) => found.get(constant);
  }

  private async removal(projectId: string, slug: string, body: RemoveProjectExtension) {
    const shown = await this.drafts.shown(projectId, body.branch);
    const reader = async (path: string) => (await shown.read(path))?.content;
    // As the drafts have it: a module added and not committed yet counts.
    const lock = await this.lockOf(projectId, body.branch, reader);
    const removes =
      body.withDependants && slug in lock.extensions ? removalSet(lock, slug) : [slug];
    const project = await this.projectFiles(projectId, body.branch, removes, [], reader);
    const imported = await this.importedPackages(projectId, body.branch, removes, project);
    // The tables of the others that go with it are kept unless the person asked for them all.
    const result = planRemoveSet(
      removes.map((each) => ({
        slug: each,
        deleteTables: body.deleteTables && each === slug,
        projectFile: (path: string) => project.get(path),
        sdkFiles: sdkFiles(),
        imported,
      })),
    );
    return { result, removes, shown, lock };
  }

  /**
   * The changes as the project's formatter leaves them: the tool writes its files in one line where
   * it can, and the project's `format:check` must pass on the branch as it is merged. A file oxfmt
   * refuses is written as it is.
   */
  private async formatted(
    projectId: string,
    branch: string,
    changes: { path: string; content: string | null }[],
  ) {
    return Promise.all(
      changes.map(async (change) => {
        if (change.content === null || !/\.(ts|json)$/.test(change.path)) return change;
        try {
          const { content } = await this.repositories.format(projectId, {
            branch,
            path: change.path,
            content: change.content,
          });
          return { ...change, content };
        } catch {
          return change;
        }
      }),
    );
  }

  /**
   * What adding `slug` comes to: the extensions it brings (ADR 0091), the plan of each, and what
   * writing them all would change. `result` is absent while the person has to choose, something
   * stands in the way, or an extension has to be imported before its files can be read.
   */
  private async work(projectId: string, slug: string, body: AddExtension) {
    const installed = this.store.find(slug);
    if (!installed)
      throw refuse.notFound("no_such_extension", `No extension ${slug} in this instance`, { slug });
    const { extension } = installed;
    const settings = planSettingsOf(extension, body.settings);
    const key = planKey(settings);
    const plan = this.planOf(installed, settings);
    const shown = await this.drafts.shown(projectId, body.branch);
    const reader = async (path: string) => (await shown.read(path))?.content;
    const lock = await this.lockOf(projectId, body.branch, reader);
    const apps = await this.appsOf(projectId, body.apps);
    const { catalog, sources, versions } = await this.catalog();
    const resolution = resolveInstall({
      root: extension,
      lock,
      catalog,
      toolVersion: this.env.TOOL_VERSION,
      apps,
      ...(body.use ? { use: body.use } : {}),
      ...(body.allowDeclared ? { allowDeclared: true } : {}),
    });
    const previous = lock.extensions[slug];
    const none = {
      lock,
      versions,
      resolution,
      settings,
      key,
      plan,
      installed,
      previous,
      conflicts: [] as string[],
    };

    // The versions of the set that the instance does not hold: imported first, from the registry.
    const pending: PendingImport[] = [];
    const inputs: { step: (typeof resolution.steps)[number]; stored: InstalledExtension }[] = [];
    for (const step of resolution.steps) {
      if (!step.extension) continue;
      const stored = this.store.find(step.key);
      if (stored && stored.extension.version === step.version) inputs.push({ step, stored });
      else
        pending.push({
          key: step.key,
          id: step.id,
          version: step.version,
          from: sources.get(step.key)?.(step.version) ?? null,
        });
    }
    if (resolution.problems.length > 0 || resolution.choices.length > 0 || pending.length > 0) {
      return { ...none, pending, result: undefined, read: undefined };
    }

    const slugs = inputs.map(({ step }) => step.key);
    // Choosing a service writes the files of every application with an extension, not only of those
    // the person picked: unread, the file they filled in there would be taken for a missing one.
    const inApps =
      body.services || body.allow
        ? [...body.apps, ...Object.values(lock.extensions).flatMap((locked) => locked.apps)]
        : body.apps;
    const project = await this.projectFiles(projectId, body.branch, slugs, inApps, reader);
    const installs: InstallInput[] = [];
    // The versions installed that could not be read: what the person changed cannot be told apart.
    const unread: string[] = [];
    for (const { step, stored } of inputs) {
      const here = step.key === slug;
      const own = planSettingsOf(
        stored.extension,
        here ? body.settings : (lock.extensions[step.key]?.settings ?? {}),
      );
      const stepPlan = here ? plan : this.planOf(stored, own);
      const before = lock.extensions[step.key];
      const base = before ? await this.baseOf(stored, before) : undefined;
      if (before && !base) unread.push(`${stored.extension.name} ${before.version}`);
      const eventUsers = await this.eventUsers(projectId, body.branch, step.key, before, stepPlan);
      installs.push({
        extension: stored.extension,
        plan: stepPlan,
        settings: own,
        apps,
        source: sourceOf(stored),
        extensionFile: (path) => readExtensionFile(stored, path),
        projectFile: (path) => project.get(path),
        sdkFiles: sdkFiles(),
        ...(base ? { baseFile: (path: string) => base(path) } : {}),
        ...(here ? { renames: body.tables } : {}),
        eventUsers,
        ...(here && body.baseAddress !== undefined ? { baseAddress: body.baseAddress } : {}),
        reason: step.reason,
      });
    }
    // Only a package the catalog has in another range may be raised: the others need no search.
    const catalogNow = catalogOf(project.get("pnpm-workspace.yaml") ?? "");
    const asked = new Set(
      installs.flatMap(({ plan: its }) =>
        Object.entries(askedBy(its)).flatMap(([name, range]) =>
          (catalogNow.get(name) ?? range) === range ? [] : [name],
        ),
      ),
    );
    const usedInProject = await this.packagesInUse(projectId, body.branch, lock, asked);
    const tableInProject = await this.projectTables(projectId, body.branch, lock, installs, reader);
    for (const install of installs) Object.assign(install, { usedInProject, tableInProject });
    const result: InstallResult = planInstallSet(installs, {
      allowDeclared: body.allowDeclared === true,
      ...(body.services ? { services: body.services } : {}),
      ...(body.allow ? { allows: body.allow } : {}),
    });
    if (unread.length > 0) {
      result.problems.push(
        ...unread.map(
          (each) =>
            `GitHub did not give ${each}, the version installed: without it your changes would be replaced. Try again.`,
        ),
      );
      // They announce the replacement this refusal prevents.
      result.warnings = [];
    }
    // Both the person and the new version changed these: merged as git does, in conflict markers
    // where they touch the same lines, to solve in the editor before the branch is merged.
    const conflicts: string[] = [];
    for (const merge of result.merges) {
      const merged = await this.executor.mergeTexts(projectId, merge);
      if (merged.conflicts > 0) conflicts.push(merge.path);
      const change = result.changes.find((each) => each.path === merge.path);
      if (change) change.content = merged.content;
    }
    if (result.problems.length === 0) {
      for (const each of slugs) {
        result.changes.push(
          ...(await this.typedCalls(projectId, body.branch, each, result, project, reader)),
        );
      }
    }
    if (result.problems.length === 0) {
      // What the install writes that the branch has already: listed as a change and written as an
      // empty change otherwise (E4).
      result.changes = await this.changed(projectId, body.branch, result.changes, reader);
    }
    return { ...none, conflicts, pending, result, read: shown };
  }

  /** The plan of an extension for its settings, read and checked: what it does is what it announced. */
  private planOf(installed: InstalledExtension, settings: Record<string, boolean | string>) {
    const { extension } = installed;
    const key = planKey(settings);
    const raw = readPlan(installed, key);
    if (raw === undefined) {
      throw new ExtensionNotAdded(messageText({ code: "brokenPlan", extension: extension.name }), [
        `plans/${key}.json is not in the extension`,
      ]);
    }
    const read = planSchema.safeParse(raw);
    if (!read.success) {
      throw new ExtensionNotAdded(messageText({ code: "brokenPlan", extension: extension.name }), [
        `plans/${key}.json: ${read.error.message}`,
      ]);
    }
    // What the plan does is what the manifest announced: the person read the permissions (E7).
    const planProblems = [
      ...problemsOfPlan(read.data, extension.slug).map(
        (problem) => `plans/${key}.json: ${problem}`,
      ),
      ...permissionProblems(read.data, extension, `plans/${key}.json`),
    ];
    if (planProblems.length > 0) {
      throw new ExtensionNotAdded(
        messageText({ code: "brokenPlan", extension: extension.name }),
        planProblems,
      );
    }
    return read.data;
  }

  /**
   * What the calculation of an install knows of the extensions (ADR 0091): those of the instance,
   * each in the version it holds, and the releases the registry lists, with the relations it copies
   * from their manifests. A release only the registry lists carries what the registry says, and is
   * imported before it is written. `sources` tells where to import one from, by key and version.
   */
  private async catalog(): Promise<{
    catalog: Catalog;
    sources: Map<string, (version: string) => PendingImport["from"]>;
    /** The versions the registry lists, by key. */
    versions: Map<string, string[]>;
  }> {
    const listed = await this.marketplace.entries();
    const byId = new Map<string, Candidate[]>();
    const sources = new Map<string, (version: string) => PendingImport["from"]>();
    const versions = new Map<string, string[]>();
    const verifiedIds = new Set<string>();
    for (const entry of listed) {
      if (entry.badges.some((badge) => badge === "official" || badge === "verified")) {
        verifiedIds.add(entry.id);
      }
      sources.set(entry.key, (version) => importOf(entry, version));
      versions.set(
        entry.key,
        entry.versions.map(({ version }) => version),
      );
    }
    const add = (candidate: Candidate) => {
      const list = byId.get(candidate.extension.id) ?? [];
      list.push(candidate);
      byId.set(candidate.extension.id, list);
    };
    for (const stored of this.store.read().extensions) {
      if (stored.extension.kind !== "module") continue;
      add({
        extension: stored.extension,
        verified: verifiedIds.has(stored.extension.id),
        revoked: false,
      });
    }
    for (const entry of listed) {
      for (const version of entry.versions) {
        // The instance's own copy of a version has its whole manifest: it is the one used.
        if (byId.get(entry.id)?.some((each) => each.extension.version === version.version))
          continue;
        const read = extensionSchema.safeParse({
          manifest: 2,
          kind: entry.kind,
          id: entry.id,
          name: entry.name,
          version: version.version,
          ...(version.targets.length > 0 ? { targets: version.targets } : {}),
          engines: version.engines,
          ...(version.provides ? { provides: version.provides } : {}),
          ...(version.requires ? { requires: version.requires } : {}),
          ...(version.conflicts ? { conflicts: version.conflicts } : {}),
          ...(version.integrates ? { integrates: version.integrates } : {}),
        });
        // A version the tool cannot read is not offered: it would break the calculation.
        if (!read.success || read.data.kind !== "module") continue;
        add({
          extension: read.data,
          verified: version.verified || verifiedIds.has(entry.id),
          revoked: version.revoked,
        });
      }
    }
    const newestFirst = (a: Candidate, b: Candidate) => {
      const left = parseVersion(a.extension.version);
      const right = parseVersion(b.extension.version);
      return left && right ? compareVersions(right, left) : 0;
    };
    for (const list of byId.values()) list.sort(newestFirst);
    const catalog: Catalog = {
      versionsOf: (id) => byId.get(id) ?? [],
      providersOf: (capability) =>
        [...byId.entries()]
          .filter(([, list]) =>
            list.some((each) =>
              ((each.extension.provides ?? []) as readonly string[]).includes(capability),
            ),
          )
          .map(([id]) => id),
      isVerified: (id) => verifiedIds.has(id),
    };
    return { catalog, sources, versions };
  }

  /** The changes that make a difference to `branch`: the content as the editor formats it. */
  private async changed(
    projectId: string,
    branch: string,
    changes: { path: string; content: string | null }[],
    reader: (path: string) => Promise<string | undefined>,
  ) {
    const formatted = await this.formatted(projectId, branch, changes);
    const current = await Promise.all(formatted.map((change) => reader(change.path)));
    return formatted.filter((change, index) => (change.content ?? undefined) !== current[index]);
  }

  /**
   * The workflows and the functions of the applications of the module whose calls
   * `runExtensionNode("…", "…", …)` become `BasicAuth.hashPassword(…)`, which the install writes in
   * their `src/extensions.ts` (ADR 0068).
   */
  private async typedCalls(
    projectId: string,
    branch: string,
    slug: string,
    { changes, lock, warnings }: InstallResult,
    project: ReadonlyMap<string, string>,
    reader: (path: string) => Promise<string | undefined>,
  ) {
    const apps = lock.extensions[slug]?.apps ?? [];
    const nodes = Object.entries(lock.extensions)
      .filter(([, locked]) => locked.apps.some((app) => apps.includes(app)))
      .flatMap(([key, locked]) => locked.nodes.map((node) => `packages/${key}/${node.file}`));
    if (nodes.length === 0) return [];
    const found = await this.executor.search(projectId, {
      branch,
      query: "runExtensionNode(",
      caseSensitive: true,
      wholeWord: false,
      regex: false,
      drafts: [],
    });
    // They still run: a search cut short keeps no one from adding the extension. `partial` is not
    // said: a large image is enough for it, and would warn of nothing on every change.
    if (found.timedOut || found.truncated) {
      warnings.push(
        "some calls of runExtensionNode may keep that form: the search of the project was cut short",
      );
    }
    const callers = found.files
      .map((file) => file.path)
      .filter((path) => apps.some((app) => path.startsWith(`apps/${app}/`)))
      .filter((path) => /\.(workflow|function)\.ts$/.test(path));
    if (callers.length === 0) return [];
    const written = new Map(changes.map((change) => [change.path, change.content]));
    const files = await Promise.all(
      [...apps.map((app) => `apps/${app}/src/extensions.ts`), ...nodes, ...callers].map(
        async (path) => ({
          path,
          text: written.get(path) ?? project.get(path) ?? (await reader(path)) ?? "",
        }),
      ),
    );
    return withTypedNodeCalls(files).map(({ path, text }) => ({ path, content: text }));
  }

  /**
   * The files of the version installed on the branch, the base of the merges: those of the
   * instance when it is the same commit, else read again from its release. Undefined when GitHub
   * cannot give them: the update then replaces the files, and says which.
   */
  private async baseOf(installed: InstalledExtension, previous: LockedExtension) {
    if (previous.source.commit === installed.source.commit) {
      return (path: string) => readExtensionFile(installed, path);
    }
    const { repository, commit, folder } = previous.source;
    // By its plan too: another branch may have the same version with other settings, so other files.
    const release = `${commit}/${folder}/${previous.plan}`;
    let files = this.releases.get(release);
    if (!files) {
      files = this.downloadRelease(repository, commit, folder, [
        ...previous.files,
        `plans/${previous.plan}.json`,
      ]);
      this.releases.set(release, files);
      // A few versions at most: an instance updates one extension at a time.
      if (this.releases.size > 8) this.releases.delete(this.releases.keys().next().value!);
    }
    try {
      const read = await files;
      return (path: string) => read.get(path);
    } catch {
      this.releases.delete(release);
      return undefined;
    }
  }

  private async downloadRelease(
    repository: string,
    commit: string,
    folder: string,
    paths: readonly string[],
  ) {
    const temporary = await mkdtemp(join(tmpdir(), "extension-base-"));
    try {
      const root = await this.github.download(repository, commit, temporary);
      const files = new Map<string, string>();
      const top = resolve(root, folder);
      for (const path of paths) {
        // The lock file is the project's, anyone's to write: a path out of the folder reads nothing.
        const file = resolve(top, path);
        if (relative(root, top).startsWith("..") || relative(top, file).startsWith("..")) continue;
        try {
          files.set(path, await readFile(file, "utf8"));
        } catch {
          // A file the release lacks has no base: the update replaces it.
        }
      }
      return files;
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }

  /** The applications asked, by folder, with the kind of each. */
  private async appsOf(projectId: string, folders: readonly string[]) {
    const read = await this.applications.read(projectId);
    return folders.map((folder) => {
      const application = read.applications.find((each) => each.slug === folder);
      return { folder, kind: (application && read.kinds[application.id]) ?? "unknown" };
    });
  }

  /**
   * The files of the project the install of `slugs` reads, those absent left out: as the editor
   * shows them (the drafts over the head) when a reader is given, else as the branch has them.
   */
  private async projectFiles(
    projectId: string,
    branch: string,
    slugs: readonly string[],
    apps: readonly string[],
    reader?: (path: string) => Promise<string | undefined>,
  ) {
    const lock = await this.lockOf(projectId, branch, reader);
    const folders = new Set([
      ...apps,
      ...slugs.flatMap((slug) => lock.extensions[slug]?.apps ?? []),
    ]);
    const paths = [
      ...LOCK_FILES,
      "pnpm-workspace.yaml",
      "packages/db/src/schema.ts",
      "packages/db/src/extensions.ts",
      "packages/db/package.json",
      // What the calculation reads beside the extension: the roles the project had before
      // Permissions, and the rules Scope marks.
      ROLES_FILE,
      PERMISSIONS_FILE,
      // Those of the others too: a package one of them needs stays in the application.
      ...Object.keys(lock.extensions).map((slug) => `packages/${slug}/package.json`),
      ...slugs.flatMap((slug) => [
        `packages/${slug}/package.json`,
        `packages/${slug}/tsconfig.json`,
        ...(lock.extensions[slug]?.files ?? []).map((file) => `packages/${slug}/${file}`),
      ]),
      // The declarations of the tables a removal kept: added again, they give their names back.
      ...slugs.flatMap((slug) =>
        (lock.kept?.[slug]?.tables ?? []).map((table) => keptPath(slug, table.file)),
      ),
      ...[...sdkFiles().map((file) => file.path), ...FORMER_RUNTIME_FILES].map(
        (path) => `${SDK_FOLDER}/${path}`,
      ),
      ...[...folders].flatMap((folder) =>
        [
          "package.json",
          ".env.example",
          "src/app.module.ts",
          "src/database.ts",
          "src/extensions.ts",
        ].map((file) => `apps/${folder}/${file}`),
      ),
      // Whether the application has the engine the events of an extension go to.
      ...[...folders].map(engineFile),
      // What the project answers itself: a file that is there is never written again.
      ...[...folders].flatMap((folder) => SERVICES.map((service) => answerFile(folder, service))),
    ];
    const read = reader ?? ((path: string) => this.read(projectId, branch, path));
    const files = new Map<string, string>();
    await Promise.all(
      [...new Set(paths)].map(async (path) => {
        const content = await read(path);
        if (content !== undefined) files.set(path, content);
      }),
    );
    return files;
  }

  /** Which of `paths` the branch has. */
  private async existingOf(projectId: string, branch: string, paths: string[]) {
    const { files } = await this.executor.status(projectId, { branch, paths });
    return new Set(files.filter((file) => file.sha !== null).map((file) => file.path));
  }

  /** What an extension says of its removal, with the table it reads from its own document. */
  private async notice(
    projectId: string,
    branch: string,
    key: string,
    removal: NonNullable<LockedExtension["removal"]>,
  ) {
    const { list, ...said } = removal;
    const source =
      list === undefined
        ? undefined
        : await this.read(projectId, branch, `packages/${key}/data/${list.document}`);
    return {
      key,
      name: this.nameOf(key),
      ...said,
      ...(list !== undefined && source !== undefined
        ? {
            list: {
              columns: list.columns.map((column) => column.title),
              rows: closedRows(list, source),
            },
          }
        : {}),
    };
  }

  private async lockOf(
    projectId: string,
    branch: string,
    reader: (path: string) => Promise<string | undefined> = (path) =>
      this.read(projectId, branch, path),
  ) {
    const files = new Map<string, string | undefined>();
    for (const path of LOCK_FILES.slice(0, 2)) {
      files.set(path, await reader(path));
      if (files.get(path) !== undefined) break;
    }
    return readLock(lockSource((path) => files.get(path)));
  }

  private async read(projectId: string, branch: string, path: string) {
    const file = await this.executor.file(projectId, branch, path).catch(ifMissing);
    return file?.content ?? undefined;
  }
}

/** What a setting that picks a plan takes when nothing is given. */
export function planDefaultOf(
  setting: Extract<NonNullable<Extension["settings"]>[string], { type: "boolean" | "choice" }>,
) {
  return setting.type === "boolean"
    ? (setting.default ?? false)
    : (setting.default ?? setting.options[0]!);
}

/** The values of the settings that pick a plan: those given, else their defaults. */
export function planSettingsOf(extension: Extension, given: Record<string, boolean | string>) {
  const settings: Record<string, boolean | string> = {};
  for (const [name, setting] of Object.entries(extension.settings ?? {})) {
    if (setting.type === "boolean") {
      const value = given[name];
      settings[name] = typeof value === "boolean" ? value : planDefaultOf(setting);
    } else if (setting.type === "choice") {
      const value = given[name];
      settings[name] =
        typeof value === "string" && setting.options.includes(value)
          ? value
          : planDefaultOf(setting);
    }
  }
  return settings;
}

/** A version the instance does not hold yet, and where to import it from. */
type PendingImport = {
  key: string;
  id: string;
  version: string;
  from: { repository: string; folder: string; ref: string } | null;
};

/** Where a version listed by the registry is imported from: its repository, folder and tag. */
function importOf(entry: Listed, version: string) {
  const found = entry.versions.find((each) => each.version === version);
  return found ? { repository: entry.repository, folder: entry.path, ref: found.tag } : null;
}

const sourceOf = (installed: InstalledExtension) => ({
  repository: installed.source.repository,
  folder: installed.source.folder,
  commit: installed.source.commit,
});
