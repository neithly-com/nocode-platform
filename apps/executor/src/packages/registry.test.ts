import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { InvalidRequest } from "#src/names";
import { Registry, RegistryUnavailable } from "#src/packages/registry";
import { NotFound } from "#src/repository";

const PACKUMENT = {
  description: "Discord bots using NestJS",
  readme: "# Necord",
  maintainers: [{ name: "a", email: "a@example.com" }, { name: "b" }],
  "dist-tags": { latest: "7.1.2", next: "8.0.0-beta.1" },
  time: {
    created: "2026-10-01T00:00:00.000Z",
    modified: "2026-12-24T00:00:00.000Z",
    "7.1.1": "2026-11-01T00:00:00.000Z",
    "7.1.2": "2026-12-23T00:00:00.000Z",
  },
  versions: {
    "7.1.1": { license: "MIT" },
    "7.1.2": {
      license: "MIT",
      scripts: { postinstall: "opencollective", test: "vitest" },
      types: "dist/index.d.ts",
      dependencies: { "discord.js": "^14" },
      peerDependencies: { rxjs: "^7", "reflect-metadata": "^0.2" },
      peerDependenciesMeta: {
        rxjs: { optional: true },
        "reflect-metadata": {},
        other: { optional: true },
      },
      repository: { type: "git", url: "git+https://github.com/necordjs/necord.git" },
      homepage: "https://necord.org",
    },
  },
};

function registry(answer: (url: string) => Response | Promise<Response>) {
  const asked: string[] = [];
  const client = new Registry("https://registry.test/", async (url) => {
    asked.push(url);
    return answer(url);
  });
  return { client, asked };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Registry (docs/test-plan: npm packages, dependency down and security)", () => {
  it("reads what a package says of itself, at the version a tag points to", async () => {
    const { client, asked } = registry(() => json(PACKUMENT));
    const manifest = await client.manifest("necord");
    expect(asked).toEqual(["https://registry.test/necord"]);
    expect(manifest).toMatchObject({
      version: "7.1.2",
      license: "MIT",
      publishedAt: "2026-12-23T00:00:00.000Z",
      installScripts: { postinstall: "opencollective" },
      types: "included",
      repository: "https://github.com/necordjs/necord",
      createdAt: "2026-10-01T00:00:00.000Z",
      // The newest version's date, not `modified`, which moves for any change of the package.
      lastPublishedAt: "2026-12-23T00:00:00.000Z",
      // Their names only: the address of a collaborator never leaves the server.
      maintainers: [{ name: "a" }, { name: "b" }],
      readme: "# Necord",
      peerDependencies: { rxjs: "^7", "reflect-metadata": "^0.2" },
      // Only the peers of the package, and only those it marks optional.
      optionalPeers: ["rxjs"],
    });
    expect(manifest.versions.map((entry) => entry.version)).toEqual(["7.1.2", "7.1.1"]);
  });

  it("keeps the address of each collaborator for their picture, an hour", async () => {
    const { client, asked } = registry(() => json(PACKUMENT));
    expect([...(await client.maintainerAddresses("necord"))]).toEqual([["a", "a@example.com"]]);
    await client.maintainerAddresses("necord");
    expect(asked).toHaveLength(1);
  });

  it("reads the document once for pictures asked at the same time", async () => {
    const { client, asked } = registry(() => json(PACKUMENT));
    await Promise.all(Array.from({ length: 10 }, () => client.maintainerAddresses("necord")));
    expect(asked).toHaveLength(1);
  });

  it("reads the readme from the archive of the version when the document has none, only from its own host (#1897)", async () => {
    const withoutReadme = {
      ...PACKUMENT,
      readme: "",
      versions: {
        ...PACKUMENT.versions,
        "7.1.2": {
          ...PACKUMENT.versions["7.1.2"],
          dist: { tarball: "https://registry.test/necord/-/necord-7.1.2.tgz" },
        },
      },
    };
    const header = Buffer.alloc(512);
    header.write("package/README.md");
    header.write("00000000005\0", 124, "ascii");
    header.write("0", 156, "ascii");
    const archive = gzipSync(
      Buffer.concat([header, Buffer.from("# Hey"), Buffer.alloc(507), Buffer.alloc(1024)]),
    );
    const { client, asked } = registry((url) =>
      url.endsWith(".tgz") ? new Response(archive) : json(withoutReadme),
    );
    expect((await client.manifest("necord")).readme).toBe("# Hey");
    expect(asked).toContain("https://registry.test/necord/-/necord-7.1.2.tgz");
    // An archive on another host is not asked: no readme.
    const elsewhere = structuredClone(withoutReadme);
    elsewhere.versions["7.1.2"].dist.tarball = "https://elsewhere.test/necord.tgz";
    const other = registry(() => json(elsewhere));
    expect((await other.client.manifest("necord")).readme).toBeNull();
    expect(other.asked).toEqual(["https://registry.test/necord"]);
  });

  it("encodes a scoped name and resolves an exact version", async () => {
    const { client, asked } = registry(() => json(PACKUMENT));
    const manifest = await client.manifest("@necord/pagination", "7.1.1");
    expect(asked).toEqual(["https://registry.test/@necord%2Fpagination"]);
    expect(manifest.version).toBe("7.1.1");
    expect(manifest.installScripts).toEqual({});
  });

  it("reads the repository of a package from the small document of its latest version", async () => {
    const { client, asked } = registry(() =>
      json({ repository: { type: "git", url: "git+https://github.com/nestjs/config.git" } }),
    );
    expect(await client.repositoryOf("@nestjs/config")).toBe("https://github.com/nestjs/config");
    expect(asked).toEqual(["https://registry.test/@nestjs%2Fconfig/latest"]);
    // An address that is not https, or none at all, gives none.
    expect(
      await registry(() => json({ repository: "file:///etc" })).client.repositoryOf("a"),
    ).toBeNull();
    expect(await registry(() => json({})).client.repositoryOf("a")).toBeNull();
  });

  it("answers not found for a missing package or version", async () => {
    await expect(registry(() => json({}, 404)).client.manifest("nope")).rejects.toThrow(NotFound);
    await expect(
      registry(() => json(PACKUMENT)).client.manifest("necord", "9.9.9"),
    ).rejects.toThrow(NotFound);
  });

  it("refuses a bad name or version before any request", async () => {
    const { client, asked } = registry(() => json(PACKUMENT));
    await expect(client.manifest("git+https://x/y.git")).rejects.toThrow(InvalidRequest);
    await expect(client.manifest("necord", "^7")).rejects.toThrow(InvalidRequest);
    expect(asked).toEqual([]);
  });

  it("says the registry is unavailable when it is down, slow to answer wrongly or not JSON", async () => {
    const down = new Registry("https://registry.test", async () => {
      throw new Error("ECONNREFUSED");
    });
    await expect(down.manifest("necord")).rejects.toThrow(RegistryUnavailable);
    await expect(registry(() => json({}, 503)).client.manifest("necord")).rejects.toThrow(
      RegistryUnavailable,
    );
    await expect(
      registry(() => new Response("<html>", { status: 200 })).client.manifest("necord"),
    ).rejects.toThrow(RegistryUnavailable);
    // A body cut short is not a package either.
    const whole = JSON.stringify(PACKUMENT);
    await expect(
      registry(
        () => new Response(whole.slice(0, whole.length - 20), { status: 200 }),
      ).client.manifest("necord"),
    ).rejects.toThrow(RegistryUnavailable);
  });

  it("gives back only an https address as a link", async () => {
    const hostile = {
      ...PACKUMENT,
      versions: {
        "7.1.2": { repository: "javascript:alert(1)", homepage: "javascript:alert(1)" },
      },
    };
    const manifest = await registry(() => json(hostile)).client.manifest("necord");
    expect(manifest.repository).toBeNull();
  });

  it("searches and drops what is not a package", async () => {
    const { client, asked } = registry(() =>
      json({
        objects: [
          { package: { name: "necord", version: "7.1.2", description: "d", date: "2026-12-23" } },
          { package: { version: "1.0.0" } },
          {},
        ],
      }),
    );
    expect(await client.search(" necord ")).toEqual([
      { name: "necord", version: "7.1.2", description: "d", publishedAt: "2026-12-23" },
    ]);
    expect(asked).toEqual(["https://registry.test/-/v1/search?text=necord&size=20"]);
    await expect(client.search("")).rejects.toThrow(InvalidRequest);
  });

  it("lists the popular packages of a framework in npm's order, with their weekly downloads", async () => {
    const { client, asked } = registry(() =>
      json({
        objects: [
          {
            package: {
              name: "@nestjs/common",
              version: "12.0.1",
              description: "d",
              date: "2026-12-01",
            },
            downloads: { weekly: 27_000_000 },
          },
          { package: { name: "@nestjs/core", version: "12.0.1" } },
          { package: { version: "1.0.0" } },
        ],
      }),
    );
    expect(await client.popular("nestjs")).toEqual([
      {
        name: "@nestjs/common",
        version: "12.0.1",
        description: "d",
        publishedAt: "2026-12-01",
        weeklyDownloads: 27_000_000,
      },
      {
        name: "@nestjs/core",
        version: "12.0.1",
        description: null,
        publishedAt: null,
        weeklyDownloads: null,
      },
    ]);
    // npm's score weighted for popularity alone, on one keyword: the only ranking npm offers.
    expect(asked).toEqual([
      "https://registry.test/-/v1/search?text=keywords%3Anestjs&popularity=1.0&quality=0&maintenance=0&size=20",
    ]);
  });

  it("tells which packages run a script, and counts one it cannot read as having one", async () => {
    const { client, asked } = registry((url) => {
      if (url.endsWith("/esbuild"))
        return json({ versions: { "1.0.0": { hasInstallScript: true } } });
      if (url.endsWith("/zod")) return json({ versions: { "4.0.0": {} } });
      return json({}, 503);
    });
    const scripted = await client.withInstallScripts([
      { name: "esbuild", version: "1.0.0" },
      { name: "zod", version: "4.0.0" },
      { name: "broken", version: "1.0.0" },
    ]);
    expect(scripted.toSorted()).toEqual(["broken", "esbuild"]);
    expect(asked).toHaveLength(3);
  });

  it("reads the known vulnerabilities of one version, and says unknown when it cannot", async () => {
    const sent: { url: string; body?: string; method?: string }[] = [];
    const ok = new Registry("https://registry.test", async (url, init) => {
      sent.push({
        url,
        ...(init.body ? { body: init.body } : {}),
        ...(init.method ? { method: init.method } : {}),
      });
      return json({
        necord: [
          {
            id: 1,
            title: "Prototype pollution",
            severity: "critical",
            url: "https://github.com/advisories/x",
          },
          { id: 2, title: "Odd", severity: "weird", url: "javascript:alert(1)" },
          { id: 3, title: "Slow regex", severity: "low", url: "http://insecure.test" },
        ],
      });
    });
    expect(await ok.advisories("necord", "7.1.2")).toEqual([
      {
        id: "1",
        title: "Prototype pollution",
        severity: "critical",
        url: "https://github.com/advisories/x",
      },
      { id: "3", title: "Slow regex", severity: "low", url: null },
    ]);
    expect(sent).toEqual([
      {
        url: "https://registry.test/-/npm/v1/security/advisories/bulk",
        method: "POST",
        body: JSON.stringify({ necord: ["7.1.2"] }),
      },
    ]);
    const none = new Registry("https://registry.test", async () => json({}));
    expect(await none.advisories("necord", "7.1.2")).toEqual([]);
    const refused = new Registry("https://registry.test", async () => json({}, 404));
    expect(await refused.advisories("necord", "7.1.2")).toBeNull();
    const down = new Registry("https://registry.test", async () => {
      throw new Error("down");
    });
    expect(await down.advisories("necord", "7.1.2")).toBeNull();
  });
});

describe("Registry reads (docs/test-plan: npm packages, dependency down and security)", () => {
  /** A registry on this machine that answers each path as the test says. */
  async function served(
    answer: (path: string, response: import("node:http").ServerResponse, port: number) => void,
    maxDocumentBytes?: number,
  ) {
    const server = createServer((request, response) => {
      answer(request.url ?? "", response, (server.address() as AddressInfo).port);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
      client: new Registry(`http://127.0.0.1:${port}`, undefined, maxDocumentBytes),
      port,
      close: () => new Promise((resolve) => server.close(resolve)),
    };
  }

  it("follows a redirect inside the registry's own host, and no other", async () => {
    const seen: string[] = [];
    const inside = await served((path, response, port) => {
      seen.push(path);
      if (path === "/old") {
        response.writeHead(302, { location: `http://127.0.0.1:${port}/necord` });
        response.end();
        return;
      }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(PACKUMENT));
    });
    expect(await inside.client.manifest("old")).toMatchObject({ version: "7.1.2" });
    expect(seen).toEqual(["/old", "/necord"]);
    await inside.close();

    const internal: string[] = [];
    const elsewhere = await served((path, response) => {
      internal.push(path);
      response.end("{}");
    });
    const sender = await served((_path, response) => {
      response.writeHead(302, { location: `http://localhost:${elsewhere.port}/internal` });
      response.end();
    });
    await expect(sender.client.manifest("necord")).rejects.toThrow(RegistryUnavailable);
    expect(internal).toEqual([]);
    await Promise.all([sender.close(), elsewhere.close()]);
  });

  it("drops a download that grows past the limit, whatever it says of its length", async () => {
    let sent = 0;
    const big = await served(
      (_path, response) => {
        response.setHeader("content-type", "application/json");
        // Chunked, no content-length: only the count of what arrives can tell.
        const chunk = Buffer.alloc(1024 * 1024, "a");
        const write = () => {
          if (response.destroyed || sent > 64) return response.end();
          sent += 1;
          response.write(chunk, write);
        };
        write();
      },
      8 * 1024 * 1024,
    );
    await expect(big.client.manifest("necord")).rejects.toThrow(/too large/);
    // The download was cut well before its end.
    expect(sent).toBeLessThan(40);
    await big.close();
  });
});
