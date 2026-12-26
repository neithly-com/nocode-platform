import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Db } from "@repo/db";
import { FIXTURE_EXTENSIONS } from "@repo/extensions/fixtures";
import { ExtensionStore } from "@repo/extensions/store";
import type { ExtensionItem } from "@repo/schemas";
import { describe, expect, it, onTestFinished } from "vitest";

import { ExtensionsService } from "#src/extensions/extensions.service";
import { byVersion, type Fetch, GitHub } from "#src/extensions/github";
import type { MarketplaceService } from "#src/extensions/marketplace.service";
import type { ProjectExtensionsService } from "#src/extensions/project-extensions.service";
import type { ApplicationsService } from "#src/projects/applications.service";
import type { ExecutorClient } from "#src/projects/repository/executor-client";
import { FakeExecutor } from "#src/projects/repository/executor.fixture";

const COMMIT = "c".repeat(40);

const django = (version = "1.0.0", id = "django") => ({
  id,
  name: "Django",
  version,
  description: "An API in Python, on Django.",
  type: "app-kind",
  appKind: {
    family: "api",
    language: "python",
    capabilities: ["admin"],
    run: { built: ".venv/pyvenv.cfg", start: ["uv", "run", "python", "manage.py"] },
  },
});

function temporary() {
  const dir = mkdtempSync(join(tmpdir(), "extensions-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * The archive GitHub gives of a commit: its files under one folder. `files` maps a path to its
 * text, or to `{ link }` for a symbolic link.
 */
function archive(files: Record<string, string | { link: string }>) {
  const dir = temporary();
  const top = join(dir, `extensions-${COMMIT}`);
  mkdirSync(top);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(top, path, ".."), { recursive: true });
    if (typeof content === "string") writeFileSync(join(top, path), content);
    else symlinkSync(content.link, join(top, path));
  }
  execFileSync("tar", ["-czf", join(dir, "a.tar.gz"), "-C", dir, `extensions-${COMMIT}`]);
  return readFileSync(join(dir, "a.tar.gz"));
}

/** GitHub as a repository, `alice/extensions` if not told, with `tags`, whose every ref is at COMMIT. */
function github(
  files: Record<string, string | { link: string }>,
  tags = ["v1.0.0", "v0.9.0"],
  /** The files of earlier tags, read one by one: a tag maps a path to its text. */
  earlier: Record<string, Record<string, string>> = {},
  repository = "alice/extensions",
) {
  const asked: string[] = [];
  const bytes = archive(files);
  const get: Fetch = async (url) => {
    asked.push(url);
    if (!url.includes(repository)) return new Response("", { status: 404 });
    const content = /\/contents\/(.+)\?ref=(.+)$/.exec(url);
    if (content) {
      const text = earlier[decodeURIComponent(content[2]!)]?.[decodeURIComponent(content[1]!)];
      return text === undefined ? new Response("", { status: 404 }) : new Response(text);
    }
    if (url.endsWith(`/repos/${repository}`))
      return Response.json({ default_branch: "main", id: 77 });
    if (url.includes("/tags")) return Response.json(tags.map((name) => ({ name })));
    if (url.includes("/commits/")) {
      return url.endsWith("/nope") ? new Response("", { status: 422 }) : new Response(COMMIT);
    }
    if (url.startsWith("https://codeload.github.com/")) return new Response(bytes);
    return new Response("", { status: 500 });
  };
  return { asked, gitHub: new GitHub(get) };
}

type Listing = Awaited<ReturnType<MarketplaceService["listingOf"]>>;

/** The registry as the service sees it: the repository of each id it lists, or one that is down. */
const registryOf = (
  listed: Record<string, string> | "down" = {},
  /** The number the registry notes for the repositories it lists. */
  numbers: Record<string, number> = {},
) =>
  ({
    listingOf: async (id: string): Promise<Listing> => {
      if (listed === "down") return { state: "unknown" };
      const repository = listed[id.toLowerCase()];
      return repository === undefined
        ? { state: "unlisted" }
        : { state: "listed", repository, repositoryId: numbers[repository] ?? null, path: "" };
    },
  }) as unknown as MarketplaceService;

/** The service over `installed`, with the uses its projects would have. */
function service(
  gitHub: GitHub,
  installed: string,
  uses: Record<string, ExtensionItem["uses"]> = {},
  toolVersion?: string,
  /** The projects whose branches have each module, by its key. */
  added: Record<string, { projectId: string; projectName: string; branches: string[] }[]> = {},
  registry: Record<string, string> | "down" = {},
  numbers: Record<string, number> = {},
) {
  class Testing extends ExtensionsService {
    protected override async uses() {
      return { byKind: new Map(Object.entries(uses)), byModule: new Map(), unread: 0 };
    }

    protected override async addedTo(key: string) {
      return added[key] ?? [];
    }
  }
  const store = new ExtensionStore(installed);
  const executor = new FakeExecutor();
  return {
    store,
    executor,
    extensions: new Testing(
      {} as Db,
      store,
      {} as ApplicationsService,
      gitHub,
      executor as unknown as ExecutorClient,
      { TOOL_VERSION: toolVersion },
      {} as ProjectExtensionsService,
      registryOf(registry, numbers),
    ),
  };
}

const use = {
  projectId: "p1",
  projectSlug: "boutique",
  projectName: "Boutique",
  applicationId: "a1",
  applicationName: "Stats",
  folder: "stats",
};

describe("the tags of a repository", () => {
  it("come newest first, by their numbers", () => {
    expect(byVersion(["v1.9.2", "v1.10.0", "beta", "v2.0.0-rc.1", "v0.1"])).toEqual([
      "v2.0.0-rc.1",
      "v1.10.0",
      "v1.9.2",
      "v0.1",
      "beta",
    ]);
  });
});

describe("the extensions of the instance", () => {
  it("lists those installed, official from the official repositories, with the applications of their kind", async () => {
    const installed = temporary();
    cpSync(FIXTURE_EXTENSIONS, installed, { recursive: true });
    const { extensions } = service(github({}).gitHub, installed, { "example-python": [use] });
    const { extensions: listed } = await extensions.list();
    expect(listed).toEqual([
      expect.objectContaining({
        id: "neithly-com--example-python",
        tier: "official",
        source: expect.objectContaining({ repository: "neithly-com/neithly-studio-extensions" }),
        model: true,
        tools: [{ name: "uv", version: "0.14.0" }],
        uses: [use],
      }),
    ]);
  });

  it("serves the icon and the banner an extension names, and nothing the tool may not show", async () => {
    const installed = temporary();
    const folder = join(installed, "hello");
    mkdirSync(join(folder, "assets"), { recursive: true });
    const manifest = (more: object) =>
      JSON.stringify({
        manifest: 2,
        kind: "module",
        id: "alice/hello",
        name: "Hello",
        version: "1.2.0",
        targets: ["nestjs"],
        ...more,
      });
    writeFileSync(
      join(folder, ".source.json"),
      JSON.stringify({
        repository: "alice/extensions",
        folder: "hello",
        ref: "v1",
        commit: COMMIT,
        installedAt: "2026-12-24T00:00:00Z",
      }),
    );
    const svg = (inside: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">${inside}<rect width="8" height="8"/></svg>`;
    writeFileSync(join(folder, "assets", "icon.svg"), svg(""));
    writeFileSync(join(folder, "assets", "bad.svg"), svg("<script>alert(1)</script>"));
    writeFileSync(join(folder, "assets", "fake.png"), "not an image at all");
    // A link out of the folder, to a file that would pass as an image.
    writeFileSync(join(installed, "outside.svg"), svg(""));
    symlinkSync(join(installed, "outside.svg"), join(folder, "assets", "link.svg"));
    writeFileSync(join(folder, "extension.json"), manifest({ icon: "assets/icon.svg" }));
    const { extensions } = service(github({}).gitHub, installed);

    const [item] = (await extensions.list()).extensions;
    expect(item).toMatchObject({
      icon: "/extensions/alice--hello/images/icon?v=1.2.0",
      banner: null,
    });
    const icon = await extensions.image("alice--hello", "icon");
    expect(icon.type).toBe("image/svg+xml");
    expect(icon.data.toString()).toContain("<svg");
    // No banner named: nothing to serve.
    await expect(extensions.image("alice--hello", "banner")).rejects.toMatchObject({
      response: { problem: "no_image" },
    });
    await expect(extensions.image("nobody--here", "icon")).rejects.toMatchObject({
      response: { problem: "no_image" },
    });

    // A SVG with a script, a file that is no image, a file not there, a file of the extension
    // that is not an image, a link that leaves the folder. (A path with `..` never gets in: the manifest schema refuses it.)
    for (const icon of [
      "assets/bad.svg",
      "assets/fake.png",
      "assets/none.png",
      ".source.json",
      "assets/link.svg",
    ]) {
      writeFileSync(join(folder, "extension.json"), manifest({ icon }));
      const fresh = service(github({}).gitHub, installed).extensions;
      await expect(fresh.image("alice--hello", "icon")).rejects.toMatchObject({
        response: { problem: "no_image" },
      });
    }
  });

  it("counts the applications a module is added to, from the lock of the branches (#1729)", async () => {
    const installed = temporary();
    const folder = join(installed, "hello");
    mkdirSync(folder);
    writeFileSync(
      join(folder, "extension.json"),
      JSON.stringify({
        manifest: 2,
        kind: "module",
        id: "alice/hello",
        name: "Hello",
        version: "1.0.0",
        targets: ["nestjs"],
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
    const projects = [{ id: "p1", slug: "boutique", name: "Boutique" }];
    const db = {
      select: () => ({
        from: () => ({ innerJoin: () => ({ where: () => ({ orderBy: async () => projects }) }) }),
      }),
    };
    const applications = {
      read: async () => ({
        problem: null,
        branch: "main",
        devBranch: "dev",
        kinds: {},
        applications: [
          { id: "a1", slug: "stats", name: "Stats" },
          { id: "a2", slug: "site", name: "Site" },
        ],
      }),
    };
    const modules = {
      appsOfModules: async (_: string, branches: string[]) =>
        new Map(branches.includes("dev") ? [["alice--hello", new Set(["stats"])]] : []),
    };
    const extensions = new ExtensionsService(
      db as unknown as Db,
      new ExtensionStore(installed),
      applications as unknown as ApplicationsService,
      github({}).gitHub,
      new FakeExecutor() as unknown as ExecutorClient,
      {},
      modules as unknown as ProjectExtensionsService,
      registryOf(),
    );
    const { extensions: listed } = await extensions.list();
    expect(listed[0]!.uses).toEqual([use]);
  });

  it("tells what a repository offers at its latest tag, each folder with an extension.json", async () => {
    const { gitHub } = github({
      "django/extension.json": JSON.stringify(django()),
      "go/extension.json": "{",
      "vite/extension.json": JSON.stringify(django("1.0.0", "vite")),
      "README.md": "Extensions",
    });
    const { extensions } = service(gitHub, temporary());
    const sources = await extensions.sources("alice/extensions");

    expect(sources).toMatchObject({
      defaultBranch: "main",
      tags: ["v1.0.0", "v0.9.0"],
      ref: "v1.0.0",
      commit: COMMIT,
    });
    expect(sources.extensions.map(({ folder, id, problem }) => ({ folder, id, problem }))).toEqual([
      { folder: "django", id: "alice--django", problem: null },
      { folder: "go", id: null, problem: "invalid_extension" },
      { folder: "vite", id: "alice--vite", problem: "built_in" },
    ]);
  });

  it("says a repository that is not there, or not public, and a ref it does not have", async () => {
    const { extensions } = service(github({}).gitHub, temporary());
    await expect(extensions.sources("bob/private")).rejects.toMatchObject({
      problem: "repository_not_found",
    });
    await expect(extensions.sources("alice/extensions", "nope")).rejects.toMatchObject({
      problem: "ref_not_found",
    });
  });

  it("installs an extension from its folder at a tag, where the executor reads it, with its source", async () => {
    const installed = temporary();
    const { gitHub } = github({
      "django/extension.json": JSON.stringify(django()),
      "django/model/package.json": "{}",
    });
    const { extensions, store, executor } = service(gitHub, installed);

    const item = await extensions.install({
      repository: "alice/extensions",
      folder: "django",
      ref: "v1.0.0",
    });
    expect(item).toMatchObject({ id: "alice--django", tier: "community", model: true, uses: [] });
    expect(store.find("alice--django")?.source).toMatchObject({
      repository: "alice/extensions",
      folder: "django",
      ref: "v1.0.0",
      commit: COMMIT,
    });
    expect(existsSync(join(installed, "alice--django", "model", "package.json"))).toBe(true);
    // An update may drop a tool: the executor is asked to remove those no extension names.
    expect(executor.prunes).toBe(1);
  });

  it("updates one installed from the same repository, in place", async () => {
    const installed = temporary();
    const install = (version: string) =>
      service(
        github({ "extension.json": JSON.stringify(django(version)) }).gitHub,
        installed,
      ).extensions.install({ repository: "alice/extensions", folder: "", ref: "main" });
    await install("1.0.0");
    expect((await install("1.1.0")).version).toBe("1.1.0");
  });

  it("updates one installed under the former name of the official repository", async () => {
    const installed = temporary();
    const install = (repository: string, version: string) =>
      service(
        github({ "extension.json": JSON.stringify(django(version)) }, undefined, {}, repository)
          .gitHub,
        installed,
      ).extensions.install({ repository, folder: "", ref: "main" });
    const before = await install("neithly-com/nocode-platform-extensions", "1.0.0");
    // What an earlier install wrote is shown under today's name, without installing again.
    expect(before.source.repository).toBe("neithly-com/neithly-studio-extensions");
    const updated = await install("neithly-com/neithly-studio-extensions", "1.1.0");
    expect(updated.version).toBe("1.1.0");
    expect(updated.source.repository).toBe("neithly-com/neithly-studio-extensions");
  });

  it("updates one imported before the key was its folder name in the folder it is in, so that the update is the one read", async () => {
    const installed = temporary();
    // The folder of an earlier import: named by the slug, not by the key.
    const legacy = join(installed, "django");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "extension.json"), JSON.stringify(django("1.0.0")));
    writeFileSync(
      join(legacy, ".source.json"),
      JSON.stringify({
        repository: "alice/extensions",
        folder: "",
        ref: "main",
        commit: COMMIT,
        installedAt: "2026-12-20T10:00:00.000Z",
      }),
    );
    const { extensions, store } = service(
      github({ "extension.json": JSON.stringify(django("1.0.1")) }).gitHub,
      installed,
    );
    expect(store.find("alice--django")?.extension.version).toBe("1.0.0");

    const item = await extensions.install({
      repository: "alice/extensions",
      folder: "",
      ref: "v1.0.0",
    });

    expect(item.version).toBe("1.0.1");
    expect(store.find("alice--django")?.extension.version).toBe("1.0.1");
    // One folder holds it: no copy beside the old one that the store would leave out.
    expect(existsSync(join(installed, "alice--django"))).toBe(false);
    expect((await extensions.list()).extensions).toHaveLength(1);
  });

  it("refuses the tool's own kinds, an id installed from another repository, a kind of the same name, and a folder with a link", async () => {
    const installed = temporary();
    const { gitHub } = github({
      "vite/extension.json": JSON.stringify(django("1.0.0", "vite")),
      "django/extension.json": JSON.stringify(django()),
      "linked/extension.json": JSON.stringify(django("1.0.0", "linked")),
      // Even one that stays inside: the next version could point it anywhere.
      "linked/model/manifest": { link: "../extension.json" },
    });
    const { extensions } = service(gitHub, installed);
    const install = (folder: string) =>
      extensions.install({ repository: "alice/extensions", folder, ref: "v1.0.0" });

    await expect(install("vite")).rejects.toMatchObject({ problem: "built_in" });
    await expect(install("linked")).rejects.toMatchObject({ problem: "links" });
    await expect(install("nowhere")).rejects.toThrow(/No extension.json/);
    expect(existsSync(join(installed, "linked"))).toBe(false);

    const elsewhere = (repository: string) => {
      rmSync(join(installed, "django"), { recursive: true, force: true });
      mkdirSync(join(installed, "django"));
      writeFileSync(join(installed, "django", "extension.json"), JSON.stringify(django()));
      writeFileSync(
        join(installed, "django", ".source.json"),
        JSON.stringify({
          repository,
          folder: "",
          ref: "main",
          commit: COMMIT,
          installedAt: "2026-12-20T00:00:00.000Z",
        }),
      );
    };
    // alice--django, from another repository of hers.
    elsewhere("alice/other");
    await expect(install("django")).rejects.toMatchObject({ problem: "id_taken" });
    // bob--django: another extension, but the projects would name both kinds `django`.
    elsewhere("bob/other");
    await expect(install("django")).rejects.toMatchObject({ problem: "kind_taken" });
  });

  it("installs a manifest 2 of the owner of the repository in the folder of its owner and name, and refuses another owner's", async () => {
    const installed = temporary();
    const manifest2 = (id: string) => {
      const { type: _type, ...rest } = django();
      return { ...rest, manifest: 2, kind: "app-kind", id };
    };
    const { gitHub } = github({
      "mine/extension.json": JSON.stringify(manifest2("alice/django")),
      "theirs/extension.json": JSON.stringify(manifest2("bob/flask")),
    });
    const { extensions, store } = service(gitHub, installed);
    const install = (folder: string) =>
      extensions.install({ repository: "alice/extensions", folder, ref: "v1.0.0" });

    expect(await install("mine")).toMatchObject({ id: "alice--django", type: "app-kind" });
    expect(store.find("alice--django")?.extension.id).toBe("alice/django");
    expect(existsSync(join(installed, "alice--django", "extension.json"))).toBe(true);
    await expect(install("theirs")).rejects.toMatchObject({ problem: "invalid_extension" });
    expect(existsSync(join(installed, "bob--flask"))).toBe(false);
  });

  describe("the identity of an extension (ADR 0101)", () => {
    const manifest2 = (id: string) => {
      const { type: _type, ...rest } = django();
      return JSON.stringify({ ...rest, manifest: 2, kind: "app-kind", id });
    };
    const install = (
      repository: string,
      registry: Record<string, string> | "down",
      installed = temporary(),
      numbers: Record<string, number> = {},
    ) => {
      const { gitHub } = github(
        { "extension.json": manifest2("alice/django") },
        undefined,
        {},
        repository,
      );
      return {
        installed,
        ...service(gitHub, installed, {}, undefined, {}, registry, numbers),
      };
    };

    it("takes an extension of the registry from the repository the registry names, whoever owns it now", async () => {
      // alice gave her extension to the organization acme: the id stays alice/django.
      const { extensions, store } = install("acme/django", { "alice/django": "acme/django" });
      expect(
        await extensions.install({ repository: "acme/django", folder: "", ref: "v1.0.0" }),
      ).toMatchObject({ id: "alice--django" });
      expect(store.find("alice--django")?.source.repository).toBe("acme/django");
    });

    it("updates an extension installed from where it was, from where the registry says it is now", async () => {
      const installed = temporary();
      const before = install("alice/django", {}, installed);
      await before.extensions.install({ repository: "alice/django", folder: "", ref: "v1.0.0" });
      const moved = install("acme/django", { "alice/django": "acme/django" }, installed);
      await moved.extensions.install({ repository: "acme/django", folder: "", ref: "v1.0.0" });
      expect(moved.store.find("alice--django")?.source.repository).toBe("acme/django");
    });

    it("refuses the same id from another repository than the registry names, even one of the same owner name", async () => {
      // The account alice was renamed and someone took the name: their repository is not the link.
      const { extensions, store } = install("alice/django", { "alice/django": "acme/django" });
      await expect(
        extensions.install({ repository: "alice/django", folder: "", ref: "v1.0.0" }),
      ).rejects.toMatchObject({ problem: "id_taken" });
      expect(store.find("alice--django")).toBeUndefined();
    });

    it("keeps the rule of the owner for an extension the registry does not list", async () => {
      const fresh = install("acme/django", {});
      await expect(
        fresh.extensions.install({ repository: "acme/django", folder: "", ref: "v1.0.0" }),
      ).rejects.toMatchObject({ problem: "invalid_extension" });
      const own = install("alice/django", {});
      await expect(
        own.extensions.install({ repository: "alice/django", folder: "", ref: "v1.0.0" }),
      ).resolves.toMatchObject({ id: "alice--django" });
    });

    it("compares the number the registry notes with the one GitHub gives the repository", async () => {
      const listed = { "alice/django": "acme/django" };
      const same = install("acme/django", listed, temporary(), { "acme/django": 77 });
      await expect(
        same.extensions.install({ repository: "acme/django", folder: "", ref: "v1.0.0" }),
      ).resolves.toMatchObject({ id: "alice--django" });
      // The repository at that name is not the one the registry noted.
      const other = install("acme/django", listed, temporary(), { "acme/django": 78 });
      await expect(
        other.extensions.install({ repository: "acme/django", folder: "", ref: "v1.0.0" }),
      ).rejects.toMatchObject({ problem: "id_taken" });
      expect(other.store.find("alice--django")).toBeUndefined();
    });

    it("adds an extension it has not seen only when the registry answers, and updates one it holds", async () => {
      const first = install("alice/django", "down");
      await expect(
        first.extensions.install({ repository: "alice/django", folder: "", ref: "v1.0.0" }),
      ).rejects.toMatchObject({ problem: "registry_unavailable" });
      expect(first.store.find("alice--django")).toBeUndefined();
      const installed = temporary();
      const held = install("alice/django", {}, installed);
      await held.extensions.install({ repository: "alice/django", folder: "", ref: "v1.0.0" });
      const again = install("alice/django", "down", installed);
      await expect(
        again.extensions.install({ repository: "alice/django", folder: "", ref: "v1.0.0" }),
      ).resolves.toMatchObject({ id: "alice--django" });
    });
  });

  it("refuses an extension that needs a newer tool, and takes it on a tool built from its source", async () => {
    const manifest = JSON.stringify({
      manifest: 2,
      kind: "module",
      id: "alice/basic-auth",
      name: "Basic Auth",
      version: "1.0.0",
      targets: ["nestjs"],
      engines: { "neithly-studio": ">=2026.12.20" },
    });
    const install = (toolVersion?: string) =>
      service(
        github({ "extension.json": manifest }).gitHub,
        temporary(),
        {},
        toolVersion,
      ).extensions.install({ repository: "alice/extensions", folder: "", ref: "main" });

    await expect(install("v2026.12.19")).rejects.toMatchObject({
      problem: "tool_too_old",
      message: "alice/basic-auth needs the tool 2026.12.20 or newer, and this one is v2026.12.19",
    });
    expect(await install("v2026.12.20")).toMatchObject({ id: "alice--basic-auth" });
    expect(await install("v2027.01.03")).toMatchObject({ id: "alice--basic-auth" });
    expect(await install(undefined)).toMatchObject({ id: "alice--basic-auth" });
  });

  it("refuses at the import a module whose plan does more than its permissions say, and one that depends on another (E7, E8)", async () => {
    const module = {
      manifest: 2,
      kind: "module",
      id: "alice/hello",
      name: "Hello",
      version: "1.0.0",
      targets: ["nestjs"],
      permissions: { routes: ["GET /hello"] },
    };
    const plan = (path: string) =>
      JSON.stringify({
        plan: 1,
        settings: {},
        operations: [
          { op: "files", paths: ["src/hello.route.ts"] },
          { op: "route", method: "GET", path, file: "src/hello.route.ts" },
        ],
      });
    const install = (files: Record<string, string>) =>
      service(github(files).gitHub, temporary()).extensions.install({
        repository: "alice/extensions",
        folder: "",
        ref: "main",
      });
    const sources = { "src/hello.route.ts": "export default 1;\n" };

    await expect(
      install({
        ...sources,
        "extension.json": JSON.stringify(module),
        "plans/default.json": plan("/steal"),
      }),
    ).rejects.toMatchObject({
      problem: "invalid_extension",
      message: expect.stringContaining("permissions.routes does not name GET /steal"),
    });
    expect(
      await install({
        ...sources,
        "extension.json": JSON.stringify(module),
        "plans/default.json": plan("/hello"),
      }),
    ).toMatchObject({ id: "alice--hello" });
    await expect(
      install({
        ...sources,
        "extension.json": JSON.stringify({
          ...module,
          dependencies: { "neithly-com/basic-auth": "^1" },
        }),
        "plans/default.json": plan("/hello"),
      }),
    ).rejects.toMatchObject({
      problem: "invalid_extension",
      message: expect.stringContaining("with `requires`"),
    });
  });

  it("offers the latest earlier version a tool too old for the latest accepts, if any", async () => {
    const module = (version: string, nocode?: string) =>
      JSON.stringify({
        manifest: 2,
        kind: "module",
        id: "alice/basic-auth",
        name: "Basic Auth",
        version,
        targets: ["nestjs"],
        ...(nocode === undefined ? {} : { engines: { "neithly-studio": nocode } }),
      });
    const read = (toolVersion: string, earlier: Record<string, Record<string, string>>) => {
      const { asked, gitHub } = github(
        { "auth/extension.json": module("1.2.0", ">=2026.12.20") },
        ["v1.2.0", "v1.1.0", "v1.0.0"],
        earlier,
      );
      const sources = service(gitHub, temporary(), {}, toolVersion).extensions.sources(
        "alice/extensions",
      );
      return { asked, sources };
    };

    // v1.1.0 asks for the same tool, v1.0.0 for an older one: v1.0.0 it is, no tag further.
    const { asked, sources } = read("v2026.12.19", {
      "v1.1.0": { "auth/extension.json": module("1.1.0", ">=2026.12.20") },
      "v1.0.0": { "auth/extension.json": module("1.0.0", ">=2026.12.01") },
    });
    expect((await sources).extensions).toEqual([
      expect.objectContaining({
        folder: "auth",
        version: "1.2.0",
        problem: "tool_too_old",
        compatible: { ref: "v1.0.0", version: "1.0.0" },
      }),
    ]);
    expect(asked.filter((url) => url.includes("/contents/"))).toHaveLength(2);

    // None this tool accepts, or no extension there at all: nothing to offer.
    const none = read("v2026.11.30", {
      "v1.1.0": { "auth/extension.json": module("1.1.0", ">=2026.12.20") },
    });
    expect((await none.sources).extensions[0]).toMatchObject({
      problem: "tool_too_old",
      compatible: null,
    });

    // A tool new enough reads no earlier tag.
    const fine = read("v2026.12.20", {});
    expect((await fine.sources).extensions[0]).toMatchObject({ problem: null, compatible: null });
    expect(fine.asked.some((url) => url.includes("/contents/"))).toBe(false);
  });

  it("lists a module with the kinds it is added to and the settings that pick its plan", async () => {
    const installed = temporary();
    const { gitHub } = github({
      "auth/extension.json": JSON.stringify({
        manifest: 2,
        kind: "module",
        id: "alice/basic-auth",
        name: "Basic Auth",
        version: "1.0.0",
        targets: ["nestjs"],
        settings: {
          registration: {
            type: "boolean",
            default: true,
            label: { en: "Sign up", fr: "Inscription" },
          },
          session: { type: "choice", options: ["token", "cookie"] },
          secret: { type: "secret", env: "BASIC_AUTH_SECRET" },
        },
      }),
    });
    const { extensions } = service(gitHub, installed);

    expect(
      await extensions.install({ repository: "alice/extensions", folder: "auth", ref: "v1.0.0" }),
    ).toMatchObject({
      id: "alice--basic-auth",
      type: "module",
      family: null,
      language: null,
      targets: ["nestjs"],
      planSettings: [
        {
          name: "registration",
          options: [],
          default: true,
          label: { en: "Sign up", fr: "Inscription" },
        },
        { name: "session", options: ["token", "cookie"], default: "token", label: null },
      ],
    });
  });

  it("removes an extension no application needs, refuses one in use, and says one not installed", async () => {
    const installed = temporary();
    const { gitHub } = github({ "extension.json": JSON.stringify(django()) });
    const used = service(gitHub, installed, { django: [use] }).extensions;
    await used.install({ repository: "alice/extensions", folder: "", ref: "main" });

    await expect(used.remove("alice--django")).rejects.toMatchObject({ problem: "in_use" });
    // A project the person does not reach holds it too, and is not named to them.
    const refused = await used.remove("alice--django", new Set()).catch((error: Error) => error);
    expect(refused).toMatchObject({ problem: "in_use" });
    expect((refused as Error).message).toMatch(/not assigned to/);
    expect((refused as Error).message).not.toContain(use.projectName);
    await expect(used.remove("nestjs")).rejects.toThrow(/No extension nestjs/);
    await expect(used.remove("nestjs")).rejects.toMatchObject({
      response: { problem: "no_such_extension", values: { slug: "nestjs" } },
    });

    const { extensions, store, executor } = service(gitHub, installed);
    await extensions.remove("alice--django");
    expect(store.find("alice--django")).toBeUndefined();
    expect(existsSync(join(installed, "alice--django"))).toBe(false);
    // Its tools go with it, unless another extension names them.
    expect(executor.prunes).toBe(1);
  });

  it("refuses to remove a module that a branch of a project has, and says where (E6)", async () => {
    const installed = temporary();
    const module = {
      manifest: 2,
      kind: "module",
      id: "alice/hello",
      name: "Hello",
      version: "1.0.0",
      targets: ["nestjs"],
    };
    const { gitHub } = github({ "extension.json": JSON.stringify(module) });
    const projects = {
      "alice--hello": [{ projectId: "p1", projectName: "Boutique", branches: ["dev", "staging"] }],
    };
    const { extensions, store } = service(gitHub, installed, {}, undefined, projects);
    await extensions.install({ repository: "alice/extensions", folder: "", ref: "main" });

    const refused = await extensions.remove("alice--hello").catch((error: Error) => error);
    expect(refused).toMatchObject({ problem: "in_use" });
    expect((refused as Error).message).toBe(
      "Hello is added to Boutique (dev, staging): remove it there first",
    );
    // A project the person does not reach holds it too, and is not named to them.
    const hidden = await extensions
      .remove("alice--hello", new Set())
      .catch((error: Error) => error);
    expect((hidden as Error).message).toMatch(/others in projects you are not assigned to/);
    expect((hidden as Error).message).not.toContain("Boutique");
    expect(store.find("alice--hello")).toBeDefined();

    const free = service(gitHub, installed);
    await free.extensions.remove("alice--hello");
    expect(free.store.find("alice--hello")).toBeUndefined();
  });

  it("removes and installs all the same when the executor cannot remove the tools", async () => {
    const installed = temporary();
    const { gitHub } = github({ "extension.json": JSON.stringify(django()) });
    const { extensions, store, executor } = service(gitHub, installed);
    executor.down = true;

    await extensions.install({ repository: "alice/extensions", folder: "", ref: "main" });
    expect(store.find("alice--django")).toBeDefined();
    await extensions.remove("alice--django");
    expect(store.find("alice--django")).toBeUndefined();
    expect(executor.prunes).toBe(0);
  });
});
