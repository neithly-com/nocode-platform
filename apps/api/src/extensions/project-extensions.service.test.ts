import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LOCK_FILE, readLock } from "@repo/extensions/apply";
import { ExtensionStore } from "@repo/extensions/store";
import { describe, expect, it, onTestFinished } from "vitest";

import type { GitHub } from "#src/extensions/github";
import type { MarketplaceService } from "#src/extensions/marketplace.service";
import { ProjectExtensionsService } from "#src/extensions/project-extensions.service";
import { sdkFiles } from "#src/extensions/sdk-files";
import type { ApplicationsService } from "#src/projects/applications.service";
import type { BranchCommits } from "#src/projects/branches/branch-commits.service";
import type { DraftsService } from "#src/projects/branches/drafts.service";
import { type ExecutorClient, ExecutorError } from "#src/projects/repository/executor-client";
import type { RepositoryService } from "#src/projects/repository/repository.service";

const APP_MODULE = `import { Module } from "@nestjs/common";

import { EnvModule } from "#src/env";

@Module({
imports: [EnvModule],
})
export class AppModule {}
`;

/** A project with one NestJS API in apps/api, and no database. */
const PROJECT: Record<string, string> = {
  "pnpm-workspace.yaml": "packages:\n  - apps/*\n\ncatalog:\n  zod: ^4.6.7\n",
  "apps/api/package.json": `${JSON.stringify({ name: "api", dependencies: {} }, null, 2)}\n`,
  "apps/api/src/app.module.ts": APP_MODULE,
};

function temporary() {
  const dir = mkdtempSync(join(tmpdir(), "project-extensions-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** An instance where a module `hello` is imported, with one plan per value of `loud`. */
function instance() {
  const dir = temporary();
  const folder = join(dir, "hello");
  mkdirSync(join(folder, "plans"), { recursive: true });
  mkdirSync(join(folder, "src"));
  writeFileSync(
    join(folder, "extension.json"),
    JSON.stringify({
      manifest: 2,
      kind: "module",
      id: "alice/hello",
      name: "Hello",
      version: "1.0.0",
      targets: ["nestjs"],
      settings: { loud: { type: "boolean" } },
      permissions: { routes: ["GET /hello", "GET /shout"] },
    }),
  );
  writeFileSync(
    join(folder, ".source.json"),
    JSON.stringify({
      repository: "alice/extensions",
      folder: "hello",
      ref: "v1.0.0",
      commit: "c".repeat(40),
      installedAt: "2026-12-20T00:00:00.000Z",
    }),
  );
  writeFileSync(join(folder, "src/hello.route.ts"), "export default 1;\n");
  writeFileSync(join(folder, "src/shout.route.ts"), "export default 2;\n");
  for (const loud of [false, true]) {
    writeFileSync(
      join(folder, "plans", `loud=${loud}.json`),
      JSON.stringify({
        plan: 1,
        settings: { loud },
        operations: [
          { op: "files", paths: ["src/hello.route.ts", ...(loud ? ["src/shout.route.ts"] : [])] },
          { op: "route", method: "GET", path: "/hello", file: "src/hello.route.ts" },
          ...(loud
            ? [{ op: "route", method: "GET", path: "/shout", file: "src/shout.route.ts" }]
            : []),
        ],
      }),
    );
  }
  hashModule(join(dir, "hash"));
  hookModule(join(dir, "audit"), "audit", "Audit");
  hookModule(join(dir, "guard"), "guard", "Guard");
  bellModule(join(dir, "bell"));
  servicesModule(join(dir, "invoices"), "invoices", { asks: ["email", "files"] });
  servicesModule(join(dir, "smtp"), "smtp", { answers: "email" });
  relatedModule(join(dir, "needy"), "needy", { requires: [{ extension: "alice/hello" }] });
  relatedModule(join(dir, "pay"), "pay", {}, "2.0.0", { stripe: "^17.0.0" });
  writeFileSync(
    join(dir, "pay/CHANGELOG.md"),
    "## 2.0.0 - 2026-12-20\n\n- PAY_MODE is gone.\n\n## 1.0.0\n\n- First, with PAY_KEY.\n",
  );
  tableModule(join(dir, "shelf"));
  officialModule(join(dir, "scope"), "scope");
  officialModule(join(dir, "permissions"), "permissions", ["data/permissions.json"]);
  relatedModule(join(dir, "rival"), "rival", {
    conflicts: [
      {
        extension: "alice/hello",
        reason: { en: "Both answer /hello.", fr: "Les deux répondent à /hello." },
      },
    ],
  });
  return new ExtensionStore(dir);
}

/** A module of the tool itself, by its id: what it writes besides depends on the project. */
function officialModule(folder: string, name: string, shipped: string[] = ["src/index.ts"]) {
  mkdirSync(join(folder, "plans"), { recursive: true });
  for (const [path, content] of [
    [
      "extension.json",
      JSON.stringify({
        manifest: 2,
        kind: "module",
        id: `neithly-com/${name}`,
        name,
        version: "1.0.0",
        targets: ["nestjs"],
      }),
    ],
    [
      ".source.json",
      JSON.stringify({
        repository: "neithly-com/neithly-studio-extensions",
        folder: name,
        ref: "v1.0.0",
        commit: "e".repeat(40),
        installedAt: "2026-12-20T00:00:00.000Z",
      }),
    ],
    [
      "plans/default.json",
      JSON.stringify({ plan: 1, settings: {}, operations: [{ op: "files", paths: shipped }] }),
    ],
    ...shipped.map((path) => [path, '{ "version": 1, "roles": [] }\n']),
  ] as [string, string][]) {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
}

/** A module `hash` with a node, `hash-text`. */
function hashModule(folder: string) {
  mkdirSync(join(folder, "plans"), { recursive: true });
  mkdirSync(join(folder, "src"));
  writeFileSync(
    join(folder, "extension.json"),
    JSON.stringify({
      manifest: 2,
      kind: "module",
      id: "alice/hash",
      name: "Hash",
      version: "1.0.0",
      targets: ["nestjs"],
    }),
  );
  writeFileSync(
    join(folder, ".source.json"),
    JSON.stringify({
      repository: "alice/extensions",
      folder: "hash",
      ref: "v1.0.0",
      commit: "d".repeat(40),
      installedAt: "2026-12-20T00:00:00.000Z",
    }),
  );
  writeFileSync(
    join(folder, "src/hash-text.node.ts"),
    'import { z } from "zod";\n\nexport default defineNode({ name: "Hash", input: z.object({ text: z.string() }), run });\n',
  );
  writeFileSync(
    join(folder, "plans/default.json"),
    JSON.stringify({
      plan: 1,
      settings: {},
      operations: [
        { op: "files", paths: ["src/hash-text.node.ts"] },
        { op: "node", file: "src/hash-text.node.ts", category: "text" },
      ],
    }),
  );
}

const eventFile = (name: string) =>
  `import { event } from "@neithly-com/sdk";\nimport { z } from "zod";\n\nexport default event("${name}", { at: z.string() });\n`;

/** A module that sends an event, `rung` (ADR 0097). */
function bellModule(folder: string) {
  relatedModule(folder, "bell", {
    permissions: { events: ["rung"] },
    engines: { "neithly-studio": ">=2026.12.27" },
  });
  writeFileSync(join(folder, "src/rung.event.ts"), eventFile("Rung"));
  writeFileSync(
    join(folder, "plans/default.json"),
    JSON.stringify({
      plan: 1,
      settings: {},
      operations: [
        { op: "files", paths: ["src/rung.event.ts"] },
        { op: "event", file: "src/rung.event.ts", label: "Rung" },
      ],
    }),
  );
}

/** A module that asks for services of the project, or answers one (ADR 0104). */
function servicesModule(
  folder: string,
  id: string,
  { asks = [], answers }: { asks?: string[]; answers?: string },
) {
  relatedModule(folder, id, {
    engines: { "neithly-studio": ">=2026.12.28" },
    permissions: { asks, answers: answers ? [answers] : [] },
  });
  const file = `src/${answers ? `${id}.answer` : id}.ts`;
  writeFileSync(
    join(folder, file),
    answers
      ? `import { ${answers} } from "@neithly-com/sdk";\n\nexport default ${answers}.answer({});\n`
      : `import { ${asks.join(", ")} } from "@neithly-com/sdk";\n\nexport default [${asks.join(", ")}];\n`,
  );
  writeFileSync(
    join(folder, "plans/default.json"),
    JSON.stringify({
      plan: 1,
      settings: {},
      operations: [
        { op: "files", paths: [file] },
        ...asks.map((service) => ({ op: "ask", service })),
        ...(answers ? [{ op: "answer", service: answers, file }] : []),
      ],
    }),
  );
}

/** A module with one file, and the relations given (ADR 0091). */
function relatedModule(
  folder: string,
  id: string,
  relations: Record<string, unknown>,
  version = "1.0.0",
  catalog?: Record<string, string>,
) {
  mkdirSync(join(folder, "plans"), { recursive: true });
  mkdirSync(join(folder, "src"));
  const file = `src/${id}.ts`;
  const json = {
    "extension.json": {
      manifest: 2,
      kind: "module",
      id: `alice/${id}`,
      name: id,
      version,
      targets: ["nestjs"],
      ...relations,
    },
    ".source.json": {
      repository: "alice/extensions",
      folder: id,
      ref: "v1.0.0",
      commit: "f".repeat(40),
      installedAt: "2026-12-20T00:00:00.000Z",
    },
    "plans/default.json": {
      plan: 1,
      settings: {},
      operations: [
        { op: "files", paths: [file] },
        ...(catalog ? [{ op: "dependency", catalog }] : []),
      ],
    },
  };
  for (const [path, content] of Object.entries(json)) {
    writeFileSync(join(folder, path), JSON.stringify(content));
  }
  writeFileSync(join(folder, file), "export default 1;\n");
}

/** A module with a table, `shelf_books`. */
function tableModule(folder: string) {
  relatedModule(folder, "shelf", { permissions: { tables: ["shelf_books"] } });
  const file = "src/books.table.ts";
  writeFileSync(join(folder, file), `export const books = snakeCase.table("shelf_books", {});\n`);
  writeFileSync(
    join(folder, "plans/default.json"),
    JSON.stringify({
      plan: 1,
      settings: {},
      operations: [
        { op: "files", paths: [file] },
        { op: "table", name: "shelf_books", file },
      ],
    }),
  );
}

/** A module whose only contribution is a hook, at `nestjs.imports@1`. */
function hookModule(folder: string, id: string, name: string) {
  mkdirSync(join(folder, "plans"), { recursive: true });
  mkdirSync(join(folder, "src"));
  const file = `src/${id}.hook.ts`;
  const json = {
    "extension.json": {
      manifest: 2,
      kind: "module",
      id: `alice/${id}`,
      name,
      version: "1.0.0",
      targets: ["nestjs"],
      permissions: { hooks: ["nestjs.imports@1"] },
      engines: { "neithly-studio": ">=2026.12.23" },
    },
    ".source.json": {
      repository: "alice/extensions",
      folder: id,
      ref: "v1.0.0",
      commit: "e".repeat(40),
      installedAt: "2026-12-20T00:00:00.000Z",
    },
    "plans/default.json": {
      plan: 1,
      settings: {},
      operations: [
        { op: "files", paths: [file] },
        { op: "hook", at: "nestjs.imports@1", file },
      ],
    },
  };
  for (const [path, content] of Object.entries(json)) {
    writeFileSync(join(folder, path), JSON.stringify(content));
  }
  writeFileSync(join(folder, file), "export default 1;\n");
}

/** GitHub, holding `hello` 0.9.0, whose route said 0, and `pay` 1.0.0, at commit b…b. */
function github(downloads: string[] = [], down = false) {
  return {
    download: async (repository: string, commit: string, into: string) => {
      downloads.push(`${repository}@${commit}`);
      if (down || commit !== "b".repeat(40)) throw new Error("No such commit");
      const root = join(into, "files");
      mkdirSync(join(root, "hello/src"), { recursive: true });
      writeFileSync(join(root, "hello/src/hello.route.ts"), "export default 0;\n");
      // The one before: it sent `muted` too.
      mkdirSync(join(root, "bell/src"), { recursive: true });
      writeFileSync(join(root, "bell/src/rung.event.ts"), eventFile("Rung"));
      writeFileSync(join(root, "bell/src/muted.event.ts"), eventFile("Muted"));
      relatedModule(join(root, "pay"), "pay", {}, "1.0.0", { stripe: "^14.0.0" });
      writeFileSync(join(into, "secret.txt"), "not for the project\n");
      return root;
    },
  };
}

/** A project where `hello` 0.9.0 went in, at the commit of its release, its route as given. */
function withOldHello(route: string, files = ["src/hello.route.ts"]) {
  return {
    ...PROJECT,
    "packages/alice--hello/src/hello.route.ts": route,
    [LOCK_FILE]: JSON.stringify({
      version: 1,
      extensions: {
        "alice--hello": {
          id: "alice/hello",
          version: "0.9.0",
          settings: { loud: false },
          plan: "loud=false",
          apps: ["api"],
          source: { repository: "alice/extensions", folder: "hello", commit: "b".repeat(40) },
          files,
          tables: [],
          env: [],
          routes: [{ method: "GET", path: "/hello", file: "src/hello.route.ts" }],
          providers: [],
          nodes: [],
          overrides: {},
        },
      },
    }),
  };
}

function service(
  project: Record<string, string> = PROJECT,
  {
    downloads = [],
    down = false,
    drafted = {},
    meanwhile,
    protectedBranch,
    cutFor,
    registry = [],
    ...searched
  }: {
    downloads?: string[];
    /** GitHub does not answer. */
    down?: boolean;
    /** The drafts the branch holds, over its files. */
    drafted?: Record<string, string>;
    /** A file another tab saves once the branch was first read. */
    meanwhile?: string;
    /** The branch a protected environment runs: nothing is written there. */
    protectedBranch?: string;
    timedOut?: boolean;
    truncated?: boolean;
    /** The extensions the registry lists, with their versions. */
    registry?: { id: string; versions: string[] }[];
    /** The only name whose search is cut short. */
    cutFor?: string;
  } = {},
) {
  const commits: { branch: string; changes: { path: string; content: string | null }[] }[] = [];
  const branches: { name: string; from: string }[] = [];
  const formatted: string[] = [];
  const searchIn = (
    files: Record<string, string>,
    { query, wholeWord }: { query: string; wholeWord?: boolean },
  ) => ({
    ...searched,
    ...(query === cutFor ? { truncated: true } : {}),
    files: Object.keys(files)
      .filter((path) =>
        wholeWord ? new RegExp(`\\b${query}\\b`).test(files[path]!) : files[path]!.includes(query),
      )
      .map((path) => ({
        path,
        lines: files[path]!.split("\n")
          .map((text, index) => ({ line: index + 1, text }))
          .filter((each) => each.text.includes(query)),
      })),
  });
  const executor = {
    file: async (_: string, __: string, path: string) => {
      if (!(path in project)) throw new ExecutorError(404, "not_found", `No ${path}`);
      return { content: project[path] };
    },
    status: async (_: string, { paths }: { paths: string[] }) => ({
      head: "h",
      files: paths.map((path) => ({ path, sha: path in project ? "s" : null })),
    }),
    search: async (_: string, query: { query: string; wholeWord?: boolean }) =>
      searchIn(project, query),
    describeWorkspace: async () => ({ branches: [{ name: "main" }, { name: "ext/alice--hello" }] }),
    // As the fake executor of the projects: one side's change, or both in markers.
    mergeTexts: async (_: string, input: { ours: string; ancestor: string; theirs: string }) =>
      input.ours === input.ancestor
        ? { content: input.theirs, conflicts: 0 }
        : {
            content: `<<<<<<< yours\n${input.ours}=======\n${input.theirs}>>>>>>>\n`,
            conflicts: 1,
          },
  };
  const repositories = {
    createBranch: async (_: string, body: { name: string; from: string }) => {
      branches.push(body);
      return { name: body.name, head: "h1", pushed: false };
    },
    commit: async (
      _: string,
      input: { branch: string; changes: { path: string; content: string | null }[] },
    ) => {
      commits.push(input);
      return { branch: input.branch, commit: "c2", parent: "h1", pushed: false };
    },
    // Records what goes through the project's formatter, and gives it back as it is.
    format: async (_: string, body: { path: string; content: string }) => {
      formatted.push(body.path);
      return { content: body.content };
    },
  };
  // The tool commits nothing (ADR 0091): the changes land as drafts of the branch, all or none.
  const saved: { path: string; previous?: string | null }[] = [];
  let reads = 0;
  const drafts = {
    shown: async () => {
      const later = reads++ > 0 ? meanwhile : undefined;
      return {
        head: "h",
        read: async (path: string) => {
          if (path === later) {
            return { content: "// typed\n", base: "h", baseSha: "s", previous: "t2" };
          }
          if (path in drafted) {
            return { content: drafted[path]!, base: "h", baseSha: null, previous: "t1" };
          }
          return path in project
            ? { content: project[path]!, base: "h", baseSha: "s", previous: null }
            : undefined;
        },
      };
    },
    // The files of the branch, the drafts over them.
    search: async (_: string, query: { query: string; wholeWord?: boolean }) =>
      searchIn({ ...project, ...drafted }, query),
    saveMany: async (
      _: string,
      input: {
        branch: string;
        drafts: { path: string; content: string | null; previous?: string | null }[];
        remove?: { path: string; previous: string | null }[];
      },
    ) => {
      saved.push(...input.drafts, ...(input.remove ?? []));
      commits.push({
        branch: input.branch,
        changes: [
          ...input.drafts.map(({ path, content }) => ({ path, content })),
          ...(input.remove ?? []).map(({ path }) => ({ path, content: null })),
        ],
      });
    },
  };
  const marketplace = {
    entries: async () =>
      registry.map(({ id, versions }) => ({
        id,
        key: id.replace("/", "--"),
        kind: "module",
        name: id,
        badges: [],
        versions: versions.map((version) => ({ version, targets: ["nestjs"], engines: {} })),
      })),
  };
  const applications = {
    read: async () => ({
      applications: [
        { id: "a1", slug: "api" },
        { id: "a2", slug: "site" },
        { id: "a3", slug: "worker" },
      ],
      kinds: { a1: "nestjs", a2: "vite", a3: "nestjs" },
    }),
  };
  return {
    commits,
    saved,
    branches,
    formatted,
    extensions: new ProjectExtensionsService(
      instance(),
      applications as unknown as ApplicationsService,
      executor as unknown as ExecutorClient,
      repositories as unknown as RepositoryService,
      github(downloads, down) as unknown as GitHub,
      drafts as unknown as DraftsService,
      {
        refuseProtected: async (_: string, branch: string) => {
          if (branch === protectedBranch) {
            throw new ExecutorError(409, "branch_protected", `The branch ${branch} is protected`);
          }
        },
      } as unknown as BranchCommits,
      marketplace as unknown as MarketplaceService,
      { TOOL_VERSION: "2026.12.28" },
    ),
  };
}

describe("adding a module to a project", () => {
  it("refuses a protected branch before any plan: no preview, no add, no removal, no routes", async () => {
    const { extensions, commits, saved } = service(PROJECT, {
      protectedBranch: "main",
    });
    const body = { branch: "main", apps: ["api"], settings: {} };
    await expect(extensions.preview("p", "alice--hello", body)).rejects.toMatchObject({
      problem: "branch_protected",
    });
    await expect(extensions.add("p", "alice--hello", body)).rejects.toMatchObject({
      problem: "branch_protected",
    });
    await expect(
      extensions.previewRemoval("p", "alice--hello", {
        branch: "main",
        deleteTables: false,
        withDependants: false,
      }),
    ).rejects.toMatchObject({ problem: "branch_protected" });
    await expect(
      extensions.remove("p", "alice--hello", {
        branch: "main",
        deleteTables: false,
        withDependants: false,
      }),
    ).rejects.toMatchObject({ problem: "branch_protected" });
    await expect(
      extensions.setOverrides("p", "alice--hello", {
        branch: "main",
        overrides: {},
      }),
    ).rejects.toMatchObject({ problem: "branch_protected" });
    expect(commits).toEqual([]);
    expect(saved).toEqual([]);
  });

  it("shows what its plan would write, for the settings given, before writing anything", async () => {
    const { extensions, commits } = service();
    const preview = await extensions.preview("p", "alice--hello", {
      branch: "main",
      apps: ["api"],
      settings: { loud: true },
    });
    expect(preview).toMatchObject({
      plan: "loud=true",
      problems: [],
      renamable: [],
      routes: [
        { method: "GET", path: "/hello" },
        { method: "GET", path: "/shout" },
      ],
    });
    expect(preview.files).toContainEqual({
      path: "packages/alice--hello/src/shout.route.ts",
      change: "added",
    });
    expect(preview.files).toContainEqual({ path: "apps/api/src/app.module.ts", change: "changed" });
    expect(preview.files).toContainEqual({
      path: "packages/extension-sdk/src/nestjs/index.ts",
      change: "added",
    });
    expect(commits).toEqual([]);
  });

  it("says the hook points it plugs into, with the extensions there by their names", async () => {
    const project = {
      ...PROJECT,
      "pnpm-workspace.yaml":
        'catalog:\n  "@nestjs/common": ^12.3.2\n  "@nestjs/core": ^12.3.2\n  zod: ^4.6.7\n',
    };
    const body = { branch: "main", apps: ["api"], settings: {} };
    const first = service(project);
    const at = "nestjs.imports@1";
    expect(await first.extensions.preview("p", "alice--guard", body)).toMatchObject({
      problems: [],
      hooks: [{ at, before: [], after: [] }],
    });
    await first.extensions.add("p", "alice--guard", body);
    const written = first.commits[0]!.changes.map(({ path, content }) => [path, content!]);
    const { extensions } = service({ ...project, ...Object.fromEntries(written) });
    expect(await extensions.preview("p", "alice--audit", body)).toMatchObject({
      problems: [],
      hooks: [{ at, before: [], after: ["Guard"] }],
    });
  });

  it("leaves out of the preview the runtime the project has already", async () => {
    const runtime = sdkFiles().map((file) => [`packages/extension-sdk/${file.path}`, file.content]);
    const { extensions } = service({ ...PROJECT, ...Object.fromEntries(runtime) });
    const preview = await extensions.preview("p", "alice--hello", {
      branch: "main",
      apps: ["api"],
      settings: {},
    });
    const paths = preview.files.map((file) => file.path);
    expect(paths).toContain("packages/alice--hello/src/hello.route.ts");
    expect(paths.filter((path) => path.startsWith("packages/extension-sdk/"))).toEqual([]);
  });

  it("takes the default of a setting not given", async () => {
    const preview = await service().extensions.preview("p", "alice--hello", {
      branch: "main",
      apps: ["api"],
      settings: {},
    });
    expect(preview.plan).toBe("loud=false");
  });

  it("writes it as drafts of the branch given, and commits nothing", async () => {
    const { extensions, commits, branches } = service();
    const added = await extensions.add("p", "alice--hello", {
      branch: "main",
      apps: ["api"],
      settings: {},
    });
    expect(branches).toEqual([]);
    expect(added).toMatchObject({ branch: "main", extensions: ["alice--hello"] });
    expect(added.files).toContain(LOCK_FILE);
    expect(commits[0]!.branch).toBe("main");
    const lock = commits[0]!.changes.find((change) => change.path === LOCK_FILE)!;
    expect(readLock(lock.content!).extensions["alice--hello"]).toMatchObject({
      id: "alice/hello",
      apps: ["api"],
    });
  });

  it("marks the rules the branch has when Scope is added, and says nothing about them (#1731)", async () => {
    const rules = "packages/neithly-com--permissions/data/permissions.json";
    const { extensions, commits } = service({ ...PROJECT, [rules]: '{ "version": 1 }\n' });
    const asked = { branch: "main", apps: ["api"], settings: {} };
    const shown = await extensions.preview("p", "neithly-com--scope", asked);
    expect(shown.warnings.join("\n")).not.toContain("Permissions is not installed");
    await extensions.add("p", "neithly-com--scope", asked);
    const marked = commits[0]!.changes.find((change) => change.path === rules)?.content;
    expect(JSON.parse(marked ?? "{}")).toMatchObject({ scoped: true });
  });

  it("keeps the roles the branch has when Permissions is first added (#1733)", async () => {
    const roles = 'export const ROLES = ["admin", "courier", "Shop Manager"] as const;\n';
    const { extensions, commits } = service({ ...PROJECT, "packages/db/src/roles.ts": roles });
    await extensions.add("p", "neithly-com--permissions", {
      branch: "main",
      apps: ["api"],
      settings: {},
    });
    const rules = commits[0]!.changes.find((change) =>
      change.path.endsWith("data/permissions.json"),
    );
    const { roles: written } = JSON.parse(rules?.content ?? "{}") as { roles: { name: string }[] };
    expect(written.map((role) => role.name)).toEqual(["admin", "courier", "Shop Manager"]);
  });

  it("formats the TypeScript and JSON it writes with the project's formatter before committing", async () => {
    const { extensions, formatted, commits } = service();
    await extensions.add("p", "alice--hello", { branch: "main", apps: ["api"], settings: {} });
    expect(formatted).toContain("apps/api/src/app.module.ts");
    expect(formatted).toContain("apps/api/src/extensions.ts");
    expect(formatted).toContain(LOCK_FILE);
    expect(formatted.every((path) => /\.(ts|json)$/.test(path))).toBe(true);
    expect(commits[0]!.changes.map((change) => change.path).sort()).toEqual([...formatted].sort());
  });

  it("refuses an application of another kind, and an extension the instance does not have", async () => {
    const { extensions, commits } = service();
    await expect(
      extensions.add("p", "alice--hello", { branch: "main", apps: ["site"], settings: {} }),
    ).rejects.toMatchObject({
      response: {
        problem: "extension_not_added",
        problems: [expect.stringContaining("apps/site is a vite application")],
      },
    });
    await expect(
      extensions.preview("p", "nowhere", { branch: "main", apps: ["api"], settings: {} }),
    ).rejects.toThrow(/No extension nowhere/);
    expect(commits).toEqual([]);
  });

  it("types the calls of its nodes in the workflows of its applications, in the same branch", async () => {
    const call = (text: string) =>
      `import { runExtensionNode } from "#src/extensions";\n\nexport const hash = () => ${text};\n`;
    const old = call('runExtensionNode("alice--hash", "hash-text", { text: "a" })');
    const { extensions, commits, formatted } = service({
      ...PROJECT,
      "apps/api/src/a.workflow.ts": old,
      // Its names are not known before it runs.
      "apps/api/src/b.workflow.ts": call('runExtensionNode(extension, "hash-text", { text: "a" })'),
      // An application the module is not added to.
      "apps/other/src/c.workflow.ts": old,
    });
    const body = { branch: "main", apps: ["api"], settings: {} };
    const preview = await extensions.preview("p", "alice--hash", body);
    expect(preview.problems).toEqual([]);
    expect(preview.files.filter((file) => file.path.endsWith(".workflow.ts"))).toEqual([
      { path: "apps/api/src/a.workflow.ts", change: "changed" },
    ]);
    await extensions.add("p", "alice--hash", body);
    expect(
      commits[0]!.changes.find((change) => change.path === "apps/api/src/a.workflow.ts")?.content,
    ).toBe(
      'import { Hash } from "#src/extensions";\n\nexport const hash = () => Hash.hashText({ text: "a" });\n',
    );
    expect(formatted).toContain("apps/api/src/a.workflow.ts");
  });

  it("says when the search of the old calls was cut short, and still adds the module", async () => {
    for (const cut of [{ timedOut: true }, { truncated: true }]) {
      const { extensions } = service(PROJECT, cut);
      const preview = await extensions.preview("p", "alice--hash", {
        branch: "main",
        apps: ["api"],
        settings: {},
      });
      expect(preview.problems).toEqual([]);
      expect(preview.warnings).toEqual([expect.stringContaining("runExtensionNode")]);
    }
  });

  it("lists the modules of a project made before the rename, from the old lock", async () => {
    const OLD_lock = "nocode.extensions.json";
    const { [LOCK_FILE]: lock, ...project } = withOldHello("export {};\n");
    const listed = await service({ ...project, [OLD_lock]: lock! }).extensions.list("p", "main");
    expect(listed.extensions.map((extension) => extension.slug)).toEqual(["alice--hello"]);
  });

  it("lists the modules of a branch from its lock file", async () => {
    const { extensions, commits } = service();
    await extensions.add("p", "alice--hello", {
      branch: "main",
      apps: ["api"],
      settings: { loud: true },
    });
    const lock = commits[0]!.changes.find((change) => change.path === LOCK_FILE)!.content!;
    const listed = await service({ ...PROJECT, [LOCK_FILE]: lock }).extensions.list("p", "main");
    expect(listed.extensions).toEqual([
      expect.objectContaining({
        slug: "alice--hello",
        version: "1.0.0",
        apps: ["api"],
        settings: { loud: true },
      }),
    ]);
  });
});

describe("a table of the project with the name of one of the module (#1969)", () => {
  const project = {
    ...PROJECT,
    "pnpm-workspace.yaml": `${PROJECT["pnpm-workspace.yaml"]}  drizzle-orm: 1.0.0-rc.5\n`,
    "packages/db/package.json": "{}",
    "packages/db/src/schema.ts": "export {};\n",
  };
  const path = "packages/db/src/tables/shelf-books.table.ts";
  const own = {
    [path]: `export const shelfBooksTable = snakeCase.table(\n  "shelf_books",\n  {},\n);\n`,
  };
  const body = { branch: "main", apps: ["api"], settings: {} };

  it("is said before anything is written, in the drafts too, until the table is renamed", async () => {
    const problems = [expect.stringContaining(`a table shelf_books already, in ${path}`)];
    const { extensions, commits } = service({ ...project, ...own });
    const refused = await extensions.preview("p", "alice--shelf", body);
    expect(refused.problems).toEqual(problems);
    // The names are given still, or there would be nothing to rename.
    expect(refused.renamable.map((table) => table.name)).toEqual(["shelf_books"]);
    const { extensions: draft } = service(project, { drafted: own });
    expect((await draft.preview("p", "alice--shelf", body)).problems).toEqual(problems);
    expect(commits).toEqual([]);

    const tables = { shelf_books: { name: "shelf_titles" } };
    const renamed = await extensions.preview("p", "alice--shelf", { ...body, tables });
    expect(renamed.problems).toEqual([]);
  });

  it("is not looked for outside the tables of the project", async () => {
    const elsewhere = { "apps/api/src/books.ts": `const label = table("shelf_books");\n` };
    const { extensions } = service({ ...project, ...elsewhere });
    expect((await extensions.preview("p", "alice--shelf", body)).problems).toEqual([]);
  });
});

describe("updating a module of a project", () => {
  it("replaces a file the person left alone with the new version, reading the old one from its release", async () => {
    const downloads: string[] = [];
    const { extensions, commits } = service(withOldHello("export default 0;\n"), { downloads });
    const preview = await extensions.preview("p", "alice--hello", {
      branch: "main",
      apps: ["api"],
      settings: {},
    });
    expect(preview).toMatchObject({ installed: "0.9.0", conflicts: [], warnings: [] });

    await extensions.add("p", "alice--hello", { branch: "main", apps: ["api"], settings: {} });
    const route = commits[0]!.changes.find(
      (change) => change.path === "packages/alice--hello/src/hello.route.ts",
    );
    expect(route?.content).toBe("export default 1;\n");
    // The release is read once for both.
    expect(downloads).toEqual([`alice/extensions@${"b".repeat(40)}`]);
  });

  it("raises a package only the module brought, and refuses once the project uses it (#1958)", async () => {
    const project = {
      ...PROJECT,
      "pnpm-workspace.yaml": `${PROJECT["pnpm-workspace.yaml"]}  stripe: ^14.0.0\n`,
      "apps/api/package.json": JSON.stringify({ dependencies: { stripe: "catalog:" } }),
      "packages/alice--pay/package.json": JSON.stringify({ dependencies: { stripe: "catalog:" } }),
      "packages/alice--pay/src/pay.ts": 'import Stripe from "stripe";\n',
      [LOCK_FILE]: JSON.stringify({
        version: 1,
        extensions: {
          "alice--pay": {
            id: "alice/pay",
            version: "1.0.0",
            settings: {},
            plan: "default",
            apps: ["api"],
            source: { repository: "alice/extensions", folder: "pay", commit: "b".repeat(40) },
            files: ["src/pay.ts"],
            tables: [],
            env: [],
            routes: [],
            providers: [],
            nodes: [],
            overrides: {},
          },
        },
      }),
    };
    const body = { branch: "main", apps: ["api"], settings: {} };
    const { extensions, commits } = service(project);
    await extensions.add("p", "alice--pay", body);
    const workspace = commits[0]!.changes.find((each) => each.path === "pnpm-workspace.yaml");
    expect(workspace?.content).toContain("  stripe: ^17.0.0\n");

    const refusal = [expect.stringContaining("another major version")];
    const uses: Record<string, string>[] = [
      { "apps/api/src/bill.ts": 'import Stripe from "stripe";\n' },
      { "packages/billing/package.json": '{\n  "dependencies": {\n    "stripe": "catalog:"\n' },
    ];
    for (const used of uses) {
      const { extensions: other } = service({ ...project, ...used });
      expect((await other.preview("p", "alice--pay", body)).problems).toEqual(refusal);
    }
    // A file not committed yet counts as well.
    const drafted = { "apps/api/src/bill.ts": 'import Stripe from "stripe";\n' };
    const { extensions: draft } = service(project, { drafted });
    expect((await draft.preview("p", "alice--pay", body)).problems).toEqual(refusal);
    // A search cut short cannot tell: the version of the project is not touched.
    const { extensions: cut } = service(project, { truncated: true });
    expect((await cut.preview("p", "alice--pay", body)).problems).toEqual(refusal);
  });

  it("says the names the new version no longer has, with the notes of the versions between (#1970)", async () => {
    const project = {
      ...PROJECT,
      "packages/alice--pay/src/pay.ts": "export default 1;\n",
      [LOCK_FILE]: JSON.stringify({
        version: 1,
        extensions: {
          "alice--pay": {
            id: "alice/pay",
            version: "1.0.0",
            settings: {},
            plan: "default",
            apps: ["api"],
            source: { repository: "alice/extensions", folder: "pay", commit: "b".repeat(40) },
            files: ["src/pay.ts"],
            tables: [],
            env: ["PAY_MODE", "PAY_KEY"].map((name) => ({ name, secret: false })),
            routes: [],
            providers: [],
            nodes: [],
            overrides: {},
          },
        },
      }),
    };
    const registry = [{ id: "alice/pay", versions: ["2.1.0", "2.0.0", "1.5.0", "1.0.0"] }];
    const body = { branch: "main", apps: ["api"], settings: {} };
    const { updates } = await service(project, { registry }).extensions.preview(
      "p",
      "alice--pay",
      body,
    );
    const variable = { kind: "variable", table: null };
    expect(updates).toEqual([
      {
        key: "alice--pay",
        name: "pay",
        from: "1.0.0",
        to: "2.0.0",
        repository: "alice/extensions",
        gone: [
          { ...variable, name: "PAY_MODE" },
          { ...variable, name: "PAY_KEY" },
        ],
        // That of the version installed is behind: what it says of PAY_KEY is no answer.
        notes: [
          {
            version: "2.0.0",
            date: "2026-12-20",
            text: "- PAY_MODE is gone.",
            names: ["PAY_MODE"],
          },
        ],
        silent: ["1.5.0"],
      },
    ]);
    // A first add loses nothing.
    const { extensions } = service(PROJECT, { registry });
    expect((await extensions.preview("p", "alice--pay", body)).updates).toEqual([]);
  });

  it("refuses the update when the version installed cannot be read, and writes nothing (#1710)", async () => {
    const { extensions, commits } = service(withOldHello("export default 0; // mine\n"), {
      down: true,
    });
    const body = { branch: "main", apps: ["api"], settings: {} };
    const preview = await extensions.preview("p", "alice--hello", body);
    expect(preview.problems).toEqual([expect.stringContaining("GitHub did not give Hello 0.9.0")]);
    expect(preview.warnings).toEqual([]);
    await expect(extensions.add("p", "alice--hello", body)).rejects.toMatchObject({
      response: { problem: "extension_not_added" },
    });
    expect(commits).toEqual([]);
  });

  it("merges a file both the person and the new version changed, and names the conflicts", async () => {
    const { extensions, commits } = service(withOldHello("export default 0; // mine\n"));
    const preview = await extensions.preview("p", "alice--hello", {
      branch: "main",
      apps: ["api"],
      settings: {},
    });
    expect(preview.conflicts).toEqual(["packages/alice--hello/src/hello.route.ts"]);

    await extensions.add("p", "alice--hello", { branch: "main", apps: ["api"], settings: {} });
    const route = commits[0]!.changes.find(
      (change) => change.path === "packages/alice--hello/src/hello.route.ts",
    );
    expect(route?.content).toBe(
      "<<<<<<< yours\nexport default 0; // mine\n=======\nexport default 1;\n>>>>>>>\n",
    );
  });

  it("reads nothing out of the folder of the release, whatever the lock file says", async () => {
    const project = withOldHello("export default 0; // mine\n", [
      "src/hello.route.ts",
      "../secret.txt",
      "/etc/passwd",
    ]);
    const { extensions, commits } = service(project);
    await extensions.add("p", "alice--hello", { branch: "main", apps: ["api"], settings: {} });
    const written = commits[0]!.changes.map((change) => change.content ?? "").join("");
    expect(written).not.toContain("not for the project");
  });
});

describe("removing a module from a project", () => {
  /** The project once `hello` is added, as the commit of the add leaves it. */
  async function withHello() {
    const { extensions, commits } = service();
    await extensions.add("p", "alice--hello", { branch: "main", apps: ["api"], settings: {} });
    const project = { ...PROJECT };
    for (const change of commits[0]!.changes) {
      if (change.content === null) delete project[change.path];
      else project[change.path] = change.content;
    }
    return project;
  }

  it("says a module already on the branch is there, instead of a branch with nothing in it (E4)", async () => {
    const body = { branch: "main", apps: ["api"], settings: {} };
    const { extensions, commits, branches } = service(await withHello());
    expect((await extensions.preview("p", "alice--hello", body)).files).toEqual([]);
    await expect(extensions.add("p", "alice--hello", body)).rejects.toMatchObject({
      response: {
        problem: "extension_not_added",
        message: "Hello 1.0.0 is already on main: nothing to change",
      },
    });
    expect(commits).toEqual([]);
    expect(branches).toEqual([]);
  });

  it("tells the branches that have a module, for an instance that would uninstall it (E6)", async () => {
    expect(await service().extensions.branchesWith("p", "alice--hello")).toEqual([]);
    expect(await service(await withHello()).extensions.branchesWith("p", "alice--hello")).toEqual([
      "main",
      "ext/alice--hello",
    ]);
  });

  it("gives what an extension says of its removal, from the lock (ADR 0091)", async () => {
    const project = await withHello();
    const lock = readLock(project[LOCK_FILE]);
    lock.extensions["alice--hello"]!.removal = {
      title: { en: "Hello closes", fr: "Hello ferme" },
      text: { en: "Nothing says hello.", fr: "Plus rien ne dit bonjour." },
    };
    project[LOCK_FILE] = `${JSON.stringify(lock, null, 2)}\n`;
    const body = { branch: "main", deleteTables: false, withDependants: false };

    const said = await service(project).extensions.previewRemoval("p", "alice--hello", body);
    expect(said.notices).toEqual([
      {
        key: "alice--hello",
        name: expect.any(String),
        title: { en: "Hello closes", fr: "Hello ferme" },
        text: { en: "Nothing says hello.", fr: "Plus rien ne dit bonjour." },
      },
    ]);
    // The table of what closes is read from its document on the branch.
    const listed = readLock(project[LOCK_FILE]);
    listed.extensions["alice--hello"]!.removal!.list = {
      document: "rules.json",
      path: "rules.*",
      when: [{ path: "$", equals: "granted" }],
      columns: [{ title: { en: "Table" }, capture: 1 }],
    };
    const withDocument = {
      ...project,
      [LOCK_FILE]: `${JSON.stringify(listed, null, 2)}\n`,
      "packages/alice--hello/data/rules.json": JSON.stringify({
        rules: { clients: "granted", orders: "denied" },
      }),
    };
    const table = await service(withDocument).extensions.previewRemoval("p", "alice--hello", body);
    expect(table.notices[0]!.list).toEqual({ columns: [{ en: "Table" }], rows: [["clients"]] });
    const silent = await service(await withHello()).extensions.previewRemoval(
      "p",
      "alice--hello",
      body,
    );
    expect(silent.notices).toEqual([]);
  });

  it("shows what goes, then commits it on a branch of its own", async () => {
    const { extensions, commits, branches } = service(await withHello());
    const preview = await extensions.previewRemoval("p", "alice--hello", {
      branch: "main",
      deleteTables: false,
      withDependants: false,
    });
    expect(preview.problems).toEqual([]);
    expect(preview.files).toContainEqual({
      path: "packages/alice--hello/src/hello.route.ts",
      change: "removed",
    });
    expect(commits).toEqual([]);

    const removed = await extensions.remove("p", "alice--hello", {
      branch: "main",
      deleteTables: false,
      withDependants: false,
    });
    expect(branches).toEqual([]);
    expect(removed).toMatchObject({ branch: "main", extensions: ["alice--hello"] });
    const lock = commits[0]!.changes.find((change) => change.path === LOCK_FILE)!;
    expect(readLock(lock.content!).extensions).toEqual({});
  });

  it("warns, before a removal, of the steps that still call its nodes (#1226)", async () => {
    const workflow = `import { Step } from "@repo/workflow";

import { Hash, runExtensionNode } from "#src/extensions";

export class AWorkflow {
  @Step()
  async hash() {
    return Hash.hashText({ text: "a" });
  }

  @Step()
  async dynamic(name: string) {
    return runExtensionNode("alice--hash", name, {});
  }
}
`;
    const { extensions, commits } = service();
    await extensions.add("p", "alice--hash", { branch: "main", apps: ["api"], settings: {} });
    const project: Record<string, string> = { ...PROJECT };
    for (const change of commits[0]!.changes) {
      if (change.content === null) delete project[change.path];
      else project[change.path] = change.content;
    }
    const body = { branch: "main", deleteTables: false, withDependants: false };
    const before = await service(project).extensions.previewRemoval("p", "alice--hash", body);
    expect(before.warnings).toEqual([]);

    project["apps/api/src/a.workflow.ts"] = workflow;
    const preview = await service(project).extensions.previewRemoval("p", "alice--hash", body);
    expect(preview.warnings).toEqual([
      "apps/api/src/a.workflow.ts, step hash, still calls Hash.hashText: it fails without the extension",
      "apps/api/src/a.workflow.ts, step dynamic, still calls runExtensionNode: it fails without the extension",
    ]);
  });

  it("takes out the packages the module brought, unless the code of the app imports them (#1562)", async () => {
    const { extensions, commits } = service();
    await extensions.add("p", "alice--hello", { branch: "main", apps: ["api"], settings: {} });
    const project: Record<string, string> = { ...PROJECT };
    for (const change of commits[0]!.changes) {
      if (change.content === null) delete project[change.path];
      else project[change.path] = change.content;
    }
    const manifest = () => JSON.parse(project["apps/api/package.json"]!).dependencies;
    expect(manifest()).toHaveProperty("zod");
    const body = { branch: "main", deleteTables: false, withDependants: false };

    const free = await service(project).extensions.previewRemoval("p", "alice--hello", body);
    expect(free.warnings).toEqual([]);
    expect(free.files).toContainEqual({ path: "apps/api/package.json", change: "changed" });

    project["apps/api/src/a.ts"] = 'import { z } from "zod";\nexport const a = z.string();\n';
    const used = await service(project).extensions.previewRemoval("p", "alice--hello", body);
    expect(used.warnings.join()).toMatch(/apps\/api still imports zod/);
  });

  it("keeps a package only a draft imports, or whose own search was cut short", async () => {
    const { extensions, commits } = service();
    await extensions.add("p", "alice--pay", { branch: "main", apps: ["api"], settings: {} });
    const project: Record<string, string> = { ...PROJECT };
    for (const { path, content } of commits[0]!.changes) {
      if (content !== null) project[path] = content;
    }
    const body = { branch: "main", deleteTables: false, withDependants: false };
    const kept = async (given: Parameters<typeof service>[1]) => {
      const { extensions: next } = service(project, given);
      const { warnings } = await next.previewRemoval("p", "alice--pay", body);
      return ["stripe", "zod"].filter((name) => warnings.join().includes(`imports ${name}`));
    };
    expect(await kept({})).toEqual([]);
    const file = "apps/api/src/bill.ts";
    expect(await kept({ drafted: { [file]: 'import Stripe from "stripe";\n' } })).toEqual([
      "stripe",
    ]);
    expect(await kept({ cutFor: "stripe" })).toEqual(["stripe"]);
  });

  it("deletes the tables only with the name typed again, and refuses a module the branch lacks", async () => {
    const { extensions, commits } = service(await withHello());
    await expect(
      extensions.remove("p", "alice--hello", {
        branch: "main",
        deleteTables: true,
        withDependants: false,
        confirm: "Alice--hello",
      }),
    ).rejects.toMatchObject({ response: { problem: "extension_not_removed" } });
    await expect(
      service().extensions.remove("p", "alice--hello", {
        branch: "main",
        deleteTables: false,
        withDependants: false,
      }),
    ).rejects.toMatchObject({
      response: { problems: ["The branch has no extension alice--hello"] },
    });
    expect(commits).toEqual([]);
    await extensions.remove("p", "alice--hello", {
      branch: "main",
      deleteTables: true,
      withDependants: false,
      confirm: "alice--hello",
    });
    expect(commits[0]!.changes.some((change) => change.path === LOCK_FILE)).toBe(true);
  });
});

describe("overriding the routes of a module", () => {
  it("writes the overrides as drafts of the branch, and lists them", async () => {
    const { extensions, commits } = service();
    await extensions.add("p", "alice--hello", { branch: "main", apps: ["api"], settings: {} });
    const project = { ...PROJECT };
    for (const change of commits[0]!.changes)
      if (change.content) project[change.path] = change.content;

    const routes = service(project);
    const done = await routes.extensions.setOverrides("p", "alice--hello", {
      branch: "main",
      overrides: { "GET /hello": { path: "/hi", access: "user" } },
    });
    expect(done).toMatchObject({ branch: "main", extensions: ["alice--hello"] });
    expect(routes.commits[0]!.changes.map((change) => change.path).sort()).toEqual([
      "apps/api/src/extensions.ts",
      LOCK_FILE,
    ]);
    const lock = routes.commits[0]!.changes.find((change) => change.path === LOCK_FILE)!.content!;
    const listed = await service({ ...project, [LOCK_FILE]: lock }).extensions.list("p", "main");
    expect(listed.extensions[0]?.overrides).toEqual({
      "GET /hello": { path: "/hi", access: "user" },
    });
    await expect(
      routes.extensions.setOverrides("p", "alice--hello", {
        branch: "main",
        overrides: { "GET /nowhere": { path: "/x" } },
      }),
    ).rejects.toMatchObject({
      response: {
        problem: "routes_not_changed",
        said: [{ message: { code: "noRoute", key: "alice--hello", route: "GET /nowhere" } }],
      },
    });
  });
});

describe("another tab writing while a module is added or changed (#1709)", () => {
  const body = { branch: "main", apps: ["api"], settings: {} };

  // Saved over what was read to work the files out: the drafts service refuses the other's.
  it("says it wrote over the branch as it first read it, not as it is at the end", async () => {
    const { extensions, saved } = service(PROJECT, { meanwhile: "apps/api/src/app.module.ts" });
    await extensions.add("p", "alice--hello", body);
    expect(saved.find((draft) => draft.path === "apps/api/src/app.module.ts")).toMatchObject({
      previous: null,
    });
  });

  it("removes a module from the branch as it first read it", async () => {
    const added = service();
    await added.extensions.add("p", "alice--hello", body);
    const project = { ...PROJECT };
    for (const change of added.commits[0]!.changes)
      if (change.content) project[change.path] = change.content;

    const { extensions, saved } = service(project, { meanwhile: "apps/api/src/extensions.ts" });
    await extensions.remove("p", "alice--hello", {
      branch: "main",
      deleteTables: false,
      withDependants: false,
    });
    expect(saved.find((draft) => draft.path === "apps/api/src/extensions.ts")).toMatchObject({
      previous: null,
    });
  });

  it("counts a module only a draft holds, before adding or removing another", async () => {
    const added = service();
    await added.extensions.add("p", "alice--needy", body);
    const drafted = Object.fromEntries(
      added.commits[0]!.changes.flatMap(({ path, content }) =>
        content === null ? [] : [[path, content]],
      ),
    );

    const { extensions } = service(PROJECT, { drafted });
    await expect(extensions.add("p", "alice--rival", body)).rejects.toMatchObject({
      response: { problem: "extension_not_added" },
    });
    const preview = await extensions.previewRemoval("p", "alice--hello", {
      branch: "main",
      deleteTables: false,
      withDependants: false,
    });
    expect(preview.neededBy).toEqual([{ key: "alice--needy", name: "needy" }]);
  });

  it("changes the routes of a module only a draft holds", async () => {
    const added = service();
    await added.extensions.add("p", "alice--hello", body);
    const drafted = Object.fromEntries(
      added.commits[0]!.changes.flatMap(({ path, content }) =>
        content === null ? [] : [[path, content]],
      ),
    );

    const { extensions, saved } = service(PROJECT, { drafted });
    await extensions.setOverrides("p", "alice--hello", {
      branch: "main",
      overrides: { "GET /hello": { path: "/hi" } },
    });
    expect(saved.find((draft) => draft.path === LOCK_FILE)).toMatchObject({ previous: "t1" });
  });
});

describe("the runtime a project receives", () => {
  it("is the sources of the SDK without their tests, with a manifest of the project's", () => {
    const files = sdkFiles();
    const paths = files.map((file) => file.path);
    expect(paths).toContain("src/nestjs/index.ts");
    expect(paths.some((path) => path.endsWith(".test.ts"))).toBe(false);
    const manifest = JSON.parse(files.find((file) => file.path === "package.json")!.content);
    expect(manifest).toMatchObject({
      name: "@repo/extension-sdk",
      dependencies: { zod: "catalog:" },
    });
    expect(manifest.devDependencies).not.toHaveProperty("vitest");
  });
});

describe("extensions that need or exclude each other (ADR 0091)", () => {
  const body = { branch: "main", apps: ["api"], settings: {} };

  it("shows what a module brings with it, and writes them all as one set of drafts", async () => {
    const { extensions, commits } = service();
    const preview = await extensions.preview("p", "alice--needy", body);
    expect(preview.problems).toEqual([]);
    expect(preview.set.map(({ key, action, reason }) => [key, action, reason])).toEqual([
      ["alice--hello", "add", "dependency"],
      ["alice--needy", "add", "chosen"],
    ]);
    expect(commits).toEqual([]);

    const added = await extensions.add("p", "alice--needy", body);
    expect(added.extensions).toEqual(["alice--hello", "alice--needy"]);
    const lock = readLock(
      commits[0]!.changes.find((change) => change.path === LOCK_FILE)!.content!,
    );
    expect(Object.keys(lock.extensions).toSorted()).toEqual(["alice--hello", "alice--needy"]);
    expect(lock.extensions["alice--hello"]).toMatchObject({ reason: "dependency" });
    expect(commits[0]!.changes.map((change) => change.path)).toContain(
      "packages/alice--needy/src/needy.ts",
    );
    expect(commits[0]!.changes.map((change) => change.path)).toContain(
      "packages/alice--hello/src/hello.route.ts",
    );
  });

  it("refuses a module that a declared incompatibility excludes, before writing anything", async () => {
    const first = service();
    await first.extensions.add("p", "alice--hello", body);
    const written = Object.fromEntries(
      first.commits[0]!.changes.map(({ path, content }) => [path, content!]),
    );
    const { extensions, commits } = service({ ...PROJECT, ...written });
    const preview = await extensions.preview("p", "alice--rival", body);
    expect(preview.problems.length).toBeGreaterThan(0);
    await expect(extensions.add("p", "alice--rival", body)).rejects.toMatchObject({
      response: { problem: "extension_not_added" },
    });
    expect(commits).toEqual([]);
  });

  it("refuses to remove a module another needs, and removes both when asked", async () => {
    const first = service();
    await first.extensions.add("p", "alice--needy", body);
    const written = Object.fromEntries(
      first.commits[0]!.changes.map(({ path, content }) => [path, content!]),
    );
    const { extensions, commits } = service({ ...PROJECT, ...written });
    const alone = { branch: "main", deleteTables: false, withDependants: false };
    const preview = await extensions.previewRemoval("p", "alice--hello", alone);
    expect(preview.neededBy).toEqual([{ key: "alice--needy", name: "needy" }]);
    expect(preview.problems.length).toBeGreaterThan(0);
    // Each sentence the console translates comes with its code, in the preview and in the refusal.
    const said = [
      {
        text: preview.problems[0],
        message: { code: "neededBy", needers: ["alice--needy"], needed: "alice--hello" },
      },
    ];
    expect(preview.said).toEqual(said);
    await expect(extensions.remove("p", "alice--hello", alone)).rejects.toMatchObject({
      response: { problem: "extension_not_removed", said },
    });
    expect(commits).toEqual([]);

    const removed = await extensions.remove("p", "alice--hello", {
      ...alone,
      withDependants: true,
    });
    expect(removed.extensions.toSorted()).toEqual(["alice--hello", "alice--needy"]);
    const lock = readLock(
      commits[0]!.changes.find((change) => change.path === LOCK_FILE)!.content!,
    );
    expect(lock.extensions).toEqual({});
  });
});

describe("an extension that sends events (ADR 0097)", () => {
  const WITH_ENGINE: Record<string, string> = {
    ...PROJECT,
    "apps/api/src/workflows/workflows.module.ts":
      "export class WorkflowsModule {\n  static forFeature({ events }) {}\n}\n",
  };
  const USER = "apps/api/src/ring/on-muted.workflow.ts";
  const USES = "@Workflow({ trigger: { event: bellMutedEvent.name } })\n";
  const add = { branch: "main", apps: ["api"], settings: {} };
  const remove = { branch: "main", deleteTables: false, withDependants: false };

  async function withBell() {
    const { extensions, commits } = service(WITH_ENGINE);
    await extensions.add("p", "alice--bell", add);
    const project = { ...WITH_ENGINE };
    for (const { path, content } of commits[0]!.changes) {
      if (content !== null) project[path] = content;
    }
    return project;
  }

  /** The project where the version before went in, which sent `muted` too. */
  async function withOldBell() {
    const project = await withBell();
    const lock = JSON.parse(project[LOCK_FILE]!);
    const bell = lock.extensions["alice--bell"];
    bell.version = "0.9.0";
    bell.source.commit = "b".repeat(40);
    bell.files.push("src/muted.event.ts");
    bell.events.push({ file: "src/muted.event.ts", label: "Muted" });
    project[LOCK_FILE] = JSON.stringify(lock);
    // As the tool writes it, for the packages of the project.
    project["packages/alice--bell/src/muted.event.ts"] = project[
      "packages/alice--bell/src/rung.event.ts"
    ]!.replace("Rung", "Muted");
    return project;
  }

  it("goes in an application that has the engine, and says it needs it in one that has not", async () => {
    const without = await service().extensions.preview("p", "alice--bell", add);
    expect(without.problems).toEqual([expect.stringContaining("engine")]);
    const project = await withBell();
    expect(project["apps/api/src/extensions.ts"]).toContain(
      'export const bellRungEvent = engineEvent("alice--bell.rung"',
    );
  });

  it("keeps an event a new version no longer sends while a file uses it, a draft included", async () => {
    const old = await withOldBell();
    const kept = "packages/alice--bell/kept/muted.event.ts";
    const used = service(old, { drafted: { [USER]: USES } });
    expect((await used.extensions.preview("p", "alice--bell", add)).warnings).toEqual([
      expect.stringContaining(USER),
    ]);
    await used.extensions.add("p", "alice--bell", add);
    expect(used.commits[0]!.changes.map((change) => change.path)).toContain(kept);

    // No file names it: it goes.
    const free = service(old);
    expect((await free.extensions.preview("p", "alice--bell", add)).warnings).toEqual([]);
    await free.extensions.add("p", "alice--bell", add);
    expect(free.commits[0]!.changes.map((change) => change.path)).not.toContain(kept);
  });

  it("keeps it too when the search was cut short: no one knows whether it is used", async () => {
    const { extensions, commits } = service(await withOldBell(), { timedOut: true });
    await extensions.add("p", "alice--bell", add);
    expect(commits[0]!.changes.map((change) => change.path)).toContain(
      "packages/alice--bell/kept/muted.event.ts",
    );
  });

  it("names, before a removal, the files that still use its events", async () => {
    const project = await withBell();
    expect(
      (await service(project).extensions.previewRemoval("p", "alice--bell", remove)).warnings,
    ).toEqual([]);
    project[USER] = USES.replace("Muted", "Rung");
    const preview = await service(project).extensions.previewRemoval("p", "alice--bell", remove);
    expect(preview.warnings).toEqual([
      `${USER} still uses the event rung: it fails without the extension`,
    ]);
    expect(preview.said).toEqual([
      expect.objectContaining({ message: { code: "stillUses", path: USER, event: "rung" } }),
    ]);
  });
});

describe("an extension that asks for a service the project answers (ADR 0104)", () => {
  it("leaves the file of the project as it is, a draft included", async () => {
    const file = "apps/api/src/email.answer.ts";
    const lock = JSON.stringify({ version: 9, extensions: {}, services: { email: "project" } });
    const add = { branch: "main", apps: ["api"], settings: { loud: false } };
    const written = async (project: Record<string, string>, drafted?: Record<string, string>) => {
      const { extensions, commits } = service(
        { ...PROJECT, [LOCK_FILE]: lock, ...project },
        { drafted },
      );
      await extensions.add("p", "alice--hello", add);
      return commits[0]!.changes.map((change) => change.path);
    };
    // Its file to fill in, once.
    expect(await written({})).toContain(file);
    expect(await written({ [file]: "// ours\n" })).not.toContain(file);
    expect(await written({}, { [file]: "// ours, not committed\n" })).not.toContain(file);
  });

  const add = { branch: "main", apps: ["api"], settings: {} };
  const INVOICES = "alice--invoices";
  const SMTP = "alice--smtp";

  /** The project once `act` wrote its drafts. */
  async function after(
    project: Record<string, string>,
    act: (extensions: ReturnType<typeof service>["extensions"]) => Promise<unknown>,
  ) {
    const { extensions, commits } = service(project);
    await act(extensions);
    const next = { ...project };
    for (const { path, content } of commits.flatMap((commit) => commit.changes)) {
      if (content === null) delete next[path];
      else next[path] = content;
    }
    return next;
  }
  const listed = async (project: Record<string, string>) =>
    (await service(project).extensions.services("p", "main")).services;
  const CODE = { key: "project", name: null };

  it("says before the add what it asks for, new, with who answers and who can", async () => {
    const project = await after(PROJECT, (each) => each.add("p", SMTP, add));
    const preview = await service(project).extensions.preview("p", INVOICES, add);
    const smtp = { key: SMTP, name: "smtp" };
    const row = { extension: INVOICES, extensionName: "invoices", allowed: null };
    expect(preview.services).toEqual([
      { ...row, service: "email", who: smtp, options: [smtp, CODE], unanswered: [] },
      { ...row, service: "files", who: null, options: [CODE], unanswered: ["api"] },
    ]);
  });

  it("writes what the person allows and who they choose, in the same drafts as the add", async () => {
    const project = await after(PROJECT, (each) =>
      each.add("p", INVOICES, {
        ...add,
        allow: { [INVOICES]: ["files"] },
        services: { files: "project" },
      }),
    );
    expect(project["apps/api/src/files.answer.ts"]).toContain("files.answer({");
    const asked = { key: INVOICES, id: "alice/invoices", name: "invoices" };
    expect(await listed(project)).toEqual([
      {
        service: "email",
        who: null,
        options: [CODE],
        askedBy: [{ ...asked, allowed: false, unanswered: ["api"] }],
      },
      {
        service: "files",
        who: CODE,
        options: [CODE],
        askedBy: [{ ...asked, allowed: true, unanswered: [] }],
      },
    ]);
    // Added again, it is no longer new: what the branch says is where the person starts from.
    const again = await service(project).extensions.preview("p", INVOICES, add);
    expect(again.services.map(({ service: name, allowed }) => [name, allowed])).toEqual([
      ["email", false],
      ["files", true],
    ]);
  });

  it("leaves the other applications as they are, the file filled in there included", async () => {
    const both = {
      ...PROJECT,
      "apps/worker/package.json": PROJECT["apps/api/package.json"]!,
      "apps/worker/src/app.module.ts": APP_MODULE,
    };
    let project = await after(both, (each) => each.add("p", SMTP, { ...add, apps: ["worker"] }));
    project = await after(project, (each) =>
      each.setServices("p", { branch: "main", services: { files: "project" } }),
    );
    const file = "apps/worker/src/files.answer.ts";
    expect(project[file]).toContain("files.answer({");
    project[file] = "// ours\n";
    const next = await after(project, (each) =>
      each.add("p", INVOICES, { ...add, allow: { [INVOICES]: ["files", "email"] } }),
    );
    expect(next[file]).toBe("// ours\n");
    expect(next["apps/api/src/files.answer.ts"]).toContain("files.answer({");
    expect((await listed(next)).flatMap((each) => each.askedBy)).toEqual([
      // SMTP is in the other application only.
      expect.objectContaining({ allowed: true, unanswered: ["api"] }),
      expect.objectContaining({ allowed: true, unanswered: [] }),
    ]);
  });

  it("waits for the agreement when the add says nothing of it", async () => {
    const project = await after(PROJECT, (each) => each.add("p", INVOICES, add));
    expect((await listed(project)).flatMap((each) => each.askedBy)).toEqual([
      expect.objectContaining({ allowed: false }),
      expect.objectContaining({ allowed: false }),
    ]);
  });

  it("changes who answers and who may use a service, as drafts, and refuses what cannot be", async () => {
    let project = await after(PROJECT, (each) => each.add("p", SMTP, add));
    project = await after(project, (each) => each.add("p", INVOICES, add));
    project = await after(project, (each) =>
      each.setServices("p", {
        branch: "main",
        services: { email: null },
        allow: { [INVOICES]: ["email"] },
      }),
    );
    const [email] = await listed(project);
    expect(email).toMatchObject({ who: null, askedBy: [{ allowed: true, unanswered: ["api"] }] });

    const { extensions, commits } = service(project);
    for (const body of [
      { services: { files: SMTP } },
      { allow: { [INVOICES]: ["ai" as const] } },
    ]) {
      await expect(extensions.setServices("p", { branch: "main", ...body })).rejects.toMatchObject({
        response: { problem: "services_not_changed" },
      });
    }
    const guarded = service(project, { protectedBranch: "main" }).extensions;
    await expect(
      guarded.setServices("p", { branch: "main", services: { email: SMTP } }),
    ).rejects.toMatchObject({ problem: "branch_protected" });
    expect(commits).toEqual([]);
  });

  it("names, before the removal of who answers, the extensions left with no answer", async () => {
    let project = await after(PROJECT, (each) => each.add("p", SMTP, add));
    project = await after(project, (each) =>
      each.add("p", INVOICES, { ...add, allow: { [INVOICES]: ["email"] } }),
    );
    const preview = await service(project).extensions.previewRemoval("p", SMTP, {
      branch: "main",
      deleteTables: false,
      withDependants: false,
    });
    expect(preview.warnings).toEqual([expect.stringContaining("alice/invoices")]);
  });
});
