import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ExtensionStore, SOURCE_FILE } from "@repo/extensions/store";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { Fetch } from "#src/extensions/github";
import {
  MARKETPLACE_TTL,
  MarketplaceService,
  MarketplaceUnavailable,
} from "#src/extensions/marketplace.service";

const INDEX = "https://registry.test/index.json";
const RAW = "https://raw.githubusercontent.com/neithly-com/extensions/c1/modules/basic-auth";

const version = (number: string, more: object = {}) => ({
  version: number,
  tag: `v${number}`,
  commit: "c1",
  published: null,
  revoked: false,
  verified: true,
  targets: ["nestjs"],
  permissions: { routes: ["POST /auth/login"] },
  engines: { plan: "1" },
  docs: {
    icon: null,
    banner: null,
    screenshots: [],
    readme: `${RAW}/README.md`,
    changelog: null,
    locales: { fr: `${RAW}/docs/README.fr.md` },
  },
  ...more,
});

const basicAuth = {
  id: "neithly-com/basic-auth",
  key: "neithly-com--basic-auth",
  kind: "module",
  name: "Basic Auth",
  description: "Sign in with an email and a password.",
  author: "neithly-com",
  categories: ["auth"],
  license: "MIT",
  homepage: null,
  repository: "neithly-com/extensions",
  path: "modules/basic-auth",
  icon: `${RAW}/assets/icon.png`,
  badges: ["official", "verified", "unknown"],
  installs: null,
  latest: "1.2.0",
  versions: [
    version("1.3.0", { revoked: true }),
    version("1.2.0", { engines: { plan: "1", "neithly-studio": ">=2027.01.01" } }),
    version("1.1.0"),
  ],
};

/** The registry, answering `index` (or failing) and the files of `files`. */
function registry(files: Record<string, string> = {}) {
  const state = {
    index: { index: 1, extensions: [basicAuth, { id: "broken" }] } as unknown,
    down: false,
  };
  const asked: string[] = [];
  const get: Fetch = async (url) => {
    asked.push(url);
    if (url === INDEX) {
      if (state.down) throw new Error("connect ECONNREFUSED");
      return Response.json(state.index);
    }
    const text = files[url];
    return text === undefined ? new Response("", { status: 404 }) : new Response(text);
  };
  return { state, asked, get };
}

/** The extensions folder of the instance, with Basic Auth installed from `repository` if given. */
function store(installed?: { repository: string; folder: string; version: string }) {
  const dir = mkdtempSync(join(tmpdir(), "marketplace-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  if (installed) {
    const folder = join(dir, "neithly-com--basic-auth");
    mkdirSync(folder);
    writeFileSync(
      join(folder, "extension.json"),
      JSON.stringify({
        manifest: 2,
        kind: "module",
        id: "neithly-com/basic-auth",
        name: "Basic Auth",
        version: installed.version,
        targets: ["nestjs"],
      }),
    );
    writeFileSync(
      join(folder, SOURCE_FILE),
      JSON.stringify({
        repository: installed.repository,
        folder: installed.folder,
        ref: `v${installed.version}`,
        commit: "c".repeat(40),
        installedAt: new Date().toISOString(),
      }),
    );
  }
  return new ExtensionStore(dir);
}

function marketplace(get: Fetch, extensions = store(), toolVersion?: string) {
  return new MarketplaceService(
    { MARKETPLACE_URL: INDEX, TOOL_VERSION: toolVersion },
    extensions,
    get,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the marketplace", () => {
  it("lists the extensions the registry gives, leaving out one it cannot read", async () => {
    const { get } = registry();
    const { extensions, stale } = await marketplace(get).list();
    expect(stale).toBe(false);
    expect(extensions.map((each) => each.key)).toEqual(["neithly-com--basic-auth"]);
    // A badge the console does not know is not shown.
    expect(extensions[0]!.badges).toEqual(["official", "verified"]);
    expect(extensions[0]!.installed).toBeNull();
  });

  it("offers the newest version not revoked that this tool accepts", async () => {
    const { get } = registry();
    const [fromSource] = (await marketplace(get).list()).extensions;
    // A tool built from its source accepts every version.
    expect(fromSource!.offered).toBe("1.2.0");
    const [old] = (await marketplace(get, store(), "2026.12.20").list()).extensions;
    expect(old!.offered).toBe("1.1.0");
  });

  it("says nothing of maintenance when the registry does not, and only hints at its signs", async () => {
    const { get } = registry();
    const [item] = (await marketplace(get).list()).extensions;
    expect(item!.maintenance).toBeNull();
    expect(item!.replacement).toBeNull();
    expect(item!.signals).toEqual({ lastRelease: null, stale: false, incompatible: false });
  });

  it("gives who declared an extension unmaintained, and the replacement the registry lists", async () => {
    const { get, state } = registry();
    const old = {
      ...basicAuth,
      id: "acme/simple-login",
      key: "acme--simple-login",
      name: "Simple Login",
      maintenance: {
        status: "unmaintained",
        message: "Use Basic Auth.",
        replacedBy: "neithly-com/basic-auth",
        by: "registry",
      },
      signals: { lastRelease: "2025-01-01T00:00:00Z", stale: true },
    };
    const lost = {
      ...old,
      id: "acme/lost",
      key: "acme--lost",
      maintenance: { status: "unmaintained", replacedBy: "acme/nowhere", by: "author" },
    };
    state.index = { index: 1, extensions: [basicAuth, old, lost] };
    const [, login, gone] = (await marketplace(get).list()).extensions;
    expect(login!.maintenance).toEqual(old.maintenance);
    expect(login!.replacement).toEqual({
      id: "neithly-com/basic-auth",
      key: "neithly-com--basic-auth",
      name: "Basic Auth",
    });
    expect(login!.signals.stale).toBe(true);
    // A replacement nobody lists is not made up.
    expect(gone!.replacement).toBeNull();
  });

  it("says a tool no version of which it accepts, apart from any declaration", async () => {
    const { get, state } = registry();
    state.index = {
      index: 1,
      extensions: [
        {
          ...basicAuth,
          versions: [version("1.2.0", { engines: { "neithly-studio": ">=2027.01.01" } })],
        },
      ],
    };
    const [item] = (await marketplace(get, store(), "2026.12.20").list()).extensions;
    expect(item!.signals.incompatible).toBe(true);
    expect(item!.maintenance).toBeNull();
  });

  it("does not call incompatible a listing whose versions are all revoked", async () => {
    const { get, state } = registry();
    state.index = {
      index: 1,
      extensions: [{ ...basicAuth, versions: [version("1.2.0", { revoked: true })] }],
    };
    const [item] = (await marketplace(get).list()).extensions;
    expect(item!.offered).toBeNull();
    expect(item!.signals.incompatible).toBe(false);
  });

  it("says the version installed from the folder it lists, and from another repository when the id is the same (a moved extension)", async () => {
    const { get } = registry();
    const here = store({
      repository: "Neithly-com/extensions",
      folder: "modules/basic-auth",
      version: "1.1.0",
    });
    expect((await marketplace(get, here).list()).extensions[0]!.installed).toBe("1.1.0");
    // The registry moved the id: what is installed from the old repository is this extension, and its
    // update brings it to the new one.
    const moved = store({ repository: "someone/fork", folder: "basic-auth", version: "1.1.0" });
    expect((await marketplace(get, moved).list()).extensions[0]!.installed).toBe("1.1.0");
    // The same repository, another folder of it: not this one.
    const folder = store({
      repository: "neithly-com/extensions",
      folder: "other",
      version: "1.1.0",
    });
    expect((await marketplace(get, folder).list()).extensions[0]!.installed).toBeNull();
  });

  it("says installed what was installed under the former name of the official repository", async () => {
    const { get, state } = registry();
    state.index = {
      index: 1,
      extensions: [{ ...basicAuth, repository: "neithly-com/neithly-studio-extensions" }],
    };
    const here = store({
      repository: "neithly-com/nocode-platform-extensions",
      folder: "modules/basic-auth",
      version: "1.1.0",
    });
    expect((await marketplace(get, here).list()).extensions[0]!.installed).toBe("1.1.0");
  });

  it("reads the registry again only once the list is old", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-20T20:00:00Z"), toFake: ["Date"] });
    const { get, asked } = registry();
    const service = marketplace(get);
    await service.list();
    await service.list();
    expect(asked.filter((url) => url === INDEX)).toHaveLength(1);
    vi.advanceTimersByTime(MARKETPLACE_TTL);
    await service.list();
    expect(asked.filter((url) => url === INDEX)).toHaveLength(2);
  });

  it("keeps the last list while the registry is down, and fails with none", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-20T20:00:00Z"), toFake: ["Date"] });
    const { get, state } = registry();
    const service = marketplace(get);
    await service.list();
    state.down = true;
    vi.advanceTimersByTime(MARKETPLACE_TTL);
    const kept = await service.list();
    expect(kept.stale).toBe(true);
    expect(kept.extensions).toHaveLength(1);
    await expect(marketplace(get).list()).rejects.toThrow(MarketplaceUnavailable);
  });

  it("says where the registry puts an id, whatever the case, and tells an unlisted id from a registry that is down", async () => {
    const { get, state } = registry();
    const service = marketplace(get);
    expect(await service.listingOf("Neithly-com/Basic-Auth")).toEqual({
      state: "listed",
      repository: "neithly-com/extensions",
      repositoryId: null,
      path: "modules/basic-auth",
    });
    expect(await service.listingOf("alice/other")).toEqual({ state: "unlisted" });
    state.down = true;
    expect(await marketplace(get).listingOf("neithly-com/basic-auth")).toEqual({
      state: "unknown",
    });
  });

  it("reads the number the registry notes for a repository", async () => {
    const { get, state } = registry();
    state.index = { index: 1, extensions: [{ ...basicAuth, repositoryId: 1503860221 }] };
    expect(await marketplace(get).listingOf("neithly-com/basic-auth")).toMatchObject({
      state: "listed",
      repositoryId: 1503860221,
    });
  });

  it("fails when the registry gives something else than an index", async () => {
    const { get, state } = registry();
    state.index = { extensions: "none" };
    await expect(marketplace(get).list()).rejects.toThrow(MarketplaceUnavailable);
  });
});

describe("the page of an extension", () => {
  it("gives the README in the language asked, else in English, and no changelog it lacks", async () => {
    const { get } = registry({
      [`${RAW}/README.md`]: "# Basic Auth",
      [`${RAW}/docs/README.fr.md`]: "# Basic Auth, en français",
    });
    const service = marketplace(get);
    expect(await service.docs("neithly-com--basic-auth", "1.1.0", "fr")).toEqual({
      readme: "# Basic Auth, en français",
      language: "fr",
      changelog: null,
    });
    expect(await service.docs("neithly-com--basic-auth", "1.1.0", "de")).toEqual({
      readme: "# Basic Auth",
      language: "en",
      changelog: null,
    });
  });

  it("reads no address outside the files of the releases", async () => {
    const { get, state, asked } = registry();
    const docs = { ...version("1.1.0").docs, readme: "http://169.254.169.254/latest", locales: {} };
    state.index = {
      index: 1,
      extensions: [{ ...basicAuth, versions: [version("1.1.0", { docs })] }],
    };
    const read = await marketplace(get).docs("neithly-com--basic-auth", "1.1.0", undefined);
    expect(read.readme).toBeNull();
    expect(asked).toEqual([INDEX]);
  });

  it("answers 404 for a version the marketplace does not list", async () => {
    const { get } = registry();
    await expect(
      marketplace(get).docs("neithly-com--basic-auth", "9.9.9", undefined),
    ).rejects.toThrow("No version 9.9.9");
    // The console says it in its language from the code and its values.
    await expect(
      marketplace(get).docs("neithly-com--basic-auth", "9.9.9", undefined),
    ).rejects.toMatchObject({
      response: {
        problem: "no_such_version",
        values: { version: "9.9.9", key: "neithly-com--basic-auth" },
      },
    });
  });
});
