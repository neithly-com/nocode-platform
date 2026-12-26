import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readlink, rm, stat, utimes } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { appEnv, ENV } from "#src/env";
import { repositoryPnpm } from "#src/test-pnpm";
import { WorkspacesService } from "#src/workspaces.service";

const SECRET = "ef".repeat(32);
const author = { name: "Ada", email: "ada@example.com" };

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** The package.json of a package, packed as a registry serves it. */
function packed(manifest: object) {
  const content = Buffer.from(json(manifest));
  const header = Buffer.alloc(512);
  header.write("package/package.json", 0);
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  // The checksum is that of the header with spaces in its own place.
  header.write("        ", 148);
  header.write("0", 156);
  header.write("ustar\u000000", 257);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const padding = Buffer.alloc((512 - (content.length % 512)) % 512);
  return gzipSync(Buffer.concat([header, content, padding, Buffer.alloc(1024)]));
}

/** The libraries of the registry of the tests: the one a project starts with, and one to add. */
const LIBRARIES = Object.fromEntries(
  [
    { name: "socle", version: "1.0.0" },
    { name: "marque", version: "1.2.0" },
    // A package that runs a script when installed (what the registry calls hasInstallScript).
    { name: "gripe", version: "2.0.0", scripts: { postinstall: "node -e 0" } },
  ].map((manifest) => {
    const tarball = packed(manifest);
    const integrity = `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
    return [manifest.name, { ...manifest, tarball, integrity }];
  }),
);

/** A registry on this machine: the tests reach no other. */
function registry() {
  const server = createServer((req, res) => {
    const [, name = "", file] = (req.url ?? "").split("/");
    const library = LIBRARIES[name];
    if (library === undefined) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end('{"error":"Not found"}');
      return;
    }
    if (file !== undefined) {
      res.end(library.tarball);
      return;
    }
    const { version, integrity } = library;
    const tarball = `http://${req.headers.host}/${name}/-/${name}-${version}.tgz`;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        name,
        "dist-tags": { latest: version },
        // Old enough for pnpm, which refuses what was published today.
        time: { created: "2020-01-01T00:00:00.000Z", [version]: "2020-01-01T00:00:00.000Z" },
        versions: {
          [version]: {
            name,
            version,
            dist: { tarball, integrity },
            ...(library.scripts ? { scripts: library.scripts, hasInstallScript: true } : {}),
          },
        },
      }),
    );
  });
  return new Promise<Server>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

/** A monorepo as the tool makes one, with an application to add packages to. */
const MONOREPO = {
  "package.json": json({ name: "essai", private: true, scripts: { check: "node --version" } }),
  // As the tool's own projects have it: a `permissions` block, where pnpm puts the decisions.
  "pnpm-workspace.yaml":
    "packages:\n  - apps/*\n  - packages/*\n\npermissions:\n  esbuild:\n    build: false\n",
  "apps/livraison/package.json": json({ name: "livraison", private: true, version: "1.0.0" }),
};

describe(
  "the packages of a project, linked from the store the projects share (ADR 0095)",
  { timeout: 90_000 },
  () => {
    let app: INestApplication;
    let root: string;
    let packages: Server;

    const call = (method: "get" | "post" | "put", path: string) =>
      request(app.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "executor-packages-"));
      packages = await registry();
      const { port } = packages.address() as AddressInfo;
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(ENV)
        .useValue(
          appEnv({
            LOG_LEVEL: "silent",
            ISOLATE: "off",
            SHARED_PACKAGES: "on",
            EXECUTOR_SECRET: SECRET,
            WORKSPACES_DIR: root,
            PNPM: repositoryPnpm(),
            NPM_REGISTRY: `http://127.0.0.1:${port}`,
          }),
        )
        .compile();
      app = configureApp(
        moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }),
      );
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
      await new Promise((resolve) => packages.close(resolve));
      await rm(root, { recursive: true, force: true });
    });

    async function project(extra: Record<string, string> = {}) {
      const id = randomUUID();
      await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "main" }).expect(201);
      await call("post", `/v1/projects/${id}/commits`)
        .send({
          branch: "main",
          parent: null,
          message: "chore: start",
          author,
          changes: Object.entries({ ...MONOREPO, ...extra }).map(([path, content]) => ({
            path,
            content,
          })),
        })
        .expect(201);
      return id;
    }

    type Draft = { path: string; content: string };
    type Preview = { files: Draft[]; installed: boolean };

    /** What the change writes, over the drafts given: nothing is committed. */
    async function change(id: string, body: Record<string, unknown>, drafts: Draft[] = []) {
      const { body: preview } = await call("post", `/v1/projects/${id}/packages/preview`)
        .send({ branch: "main", target: "apps/livraison", drafts, ...body })
        .expect(201);
      return preview as Preview;
    }

    it("links the node_modules of the editor into the store, and keeps nothing of the project in it", async () => {
      const id = await project();
      const preview = await change(id, { action: "add", name: "marque" });
      expect(preview.installed).toBe(true);

      const drafts = join(root, id, "work-drafts", "main");
      const modules = join(drafts, "apps", "livraison", "node_modules");
      const target = await readlink(join(modules, "marque"));
      expect(join(modules, target)).toContain(join(id, ".store-view", "v11", "links"));
      expect(await readlink(join(root, id, ".store-view", "v11", "links"))).toBe(
        join(root, ".shared-store", "packages", "v11", "links"),
      );
      // The scratch folder the store was filled from is gone.
      expect(await readdir(join(root, ".shared-store", "scratch"))).toEqual([]);

      // A second project finds the package already in the store: the same folder, one copy.
      const other = await project();
      await change(other, { action: "add", name: "marque" });
      const again = await readlink(
        join(root, other, "work-drafts", "main", "apps", "livraison", "node_modules", "marque"),
      );
      expect(again.split("/").slice(-6)).toEqual(target.split("/").slice(-6));
    });

    it("keeps, at the daily cleaning, the packages that the node_modules of a project link to through its view", async () => {
      const id = await project();
      await change(id, { action: "add", name: "marque" });
      const modules = join(root, id, "work-drafts", "main", "apps", "livraison", "node_modules");
      const manifest = join(modules, "marque", "package.json");
      expect((await stat(manifest)).isFile()).toBe(true);

      // Every package of the store is older than the day of grace: only what a project reaches stays.
      const links = join(root, ".shared-store", "packages", "v11", "links");
      const old = new Date(Date.now() - 3 * 24 * 60 * 60_000);
      for (const scope of await readdir(links)) {
        for (const name of await readdir(join(links, scope))) {
          for (const version of await readdir(join(links, scope, name))) {
            for (const hash of await readdir(join(links, scope, name, version))) {
              await utimes(join(links, scope, name, version, hash), old, old);
            }
          }
        }
      }

      await app.get(WorkspacesService).cleanSharedStore();

      expect((await stat(manifest)).isFile()).toBe(true);
    });

    it("keeps the links to the view when a script runs after the install", async () => {
      const id = await project();
      await change(id, { action: "add", name: "marque" });
      const work = join(root, id, "work-drafts", "main");
      const link = join(work, "apps", "livraison", "node_modules", "marque");
      const before = await readlink(link);
      const ownStore = () =>
        readdir(join(root, id, ".local", "share", "pnpm"), { recursive: true }).catch(() => []);
      const stored = await ownStore();

      const service = app.get(WorkspacesService) as unknown as {
        pnpm(id: string, work: string, args: string[]): Promise<{ exitCode: number }>;
      };
      expect((await service.pnpm(id, work, ["exec", "node", "--version"])).exitCode).toBe(0);

      // No reinstall before the script: the link still goes through the view, and the project
      // fetched nothing into a store of its own.
      expect(await readlink(link)).toBe(before);
      expect(before).toContain(".store-view");
      expect(await ownStore()).toEqual(stored);
    });

    type JobView = { status: string; steps: { name: string; status: string }[] };

    /** Starts the checks over drafts and waits for their install: the later steps do not matter here. */
    async function installOf(id: string, drafts: Draft[]) {
      const { body: started } = await call("post", `/v1/projects/${id}/jobs`)
        .send({
          kind: "checks",
          branch: "main",
          drafts: { savedAt: new Date().toISOString(), changes: drafts },
        })
        .expect(202);
      for (let waited = 0; waited < 60_000; waited += 200) {
        const { body: job } = await call("get", `/v1/projects/${id}/jobs/${started.id}`).expect(
          200,
        );
        const install = (job as JobView).steps.find((step) => step.name === "install");
        if (install && !["pending", "running"].includes(install.status)) return install;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error("The install of the checks did not end");
    }

    it("links the checks over drafts that touch a manifest from the store when their lockfile is the one the manifests ask", async () => {
      const id = await project();
      const preview = await change(id, { action: "add", name: "marque" });
      expect(preview.files.map((file) => file.path)).toContain("pnpm-lock.yaml");

      const install = await installOf(id, preview.files);

      expect(install.status).toBe("passed");
      const modules = join(root, id, "work-drafts", "main", "apps", "livraison", "node_modules");
      expect(await readlink(join(modules, "marque"))).toContain(".store-view");
      // The project did not fetch the package into a store of its own.
      await expect(stat(join(root, id, ".pnpm-store"))).rejects.toThrow("ENOENT");
    });

    it("installs the checks over a manifest whose lockfile is out of date with the project's own store", async () => {
      const id = await project();
      const preview = await change(id, { action: "add", name: "marque" });
      // The manifest alone: the lockfile of the head does not have the package.
      const manifest = preview.files.filter((file) => file.path.endsWith("package.json"));

      const install = await installOf(id, manifest);

      expect(install.status).toBe("passed");
      expect((await stat(join(root, id, ".pnpm-store"))).isDirectory()).toBe(true);
    });

    it("removes the own store of a project that has a view, at the daily cleaning, and only that one", async () => {
      const service = app.get(WorkspacesService);
      const withView = randomUUID();
      const withoutView = randomUUID();
      for (const id of [withView, withoutView]) {
        await mkdir(join(root, id, ".pnpm-store", "v10"), { recursive: true });
      }
      await mkdir(join(root, withView, ".store-view", "v11"), { recursive: true });

      await service.cleanSharedStore();

      await expect(stat(join(root, withView, ".pnpm-store"))).rejects.toThrow("ENOENT");
      expect((await stat(join(root, withoutView, ".pnpm-store"))).isDirectory()).toBe(true);
    });
  },
);

describe("the daily cleaning of the shared store, with SHARED_PACKAGES off", () => {
  it("removes nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "executor-off-"));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue(
        appEnv({
          LOG_LEVEL: "silent",
          ISOLATE: "off",
          SHARED_PACKAGES: "off",
          EXECUTOR_SECRET: SECRET,
          WORKSPACES_DIR: dir,
          PNPM: repositoryPnpm(),
        }),
      )
      .compile();
    const app = configureApp(
      moduleRef.createNestApplication<NestExpressApplication>({
        bufferLogs: true,
      }),
    );
    await app.init();
    try {
      const folder = join(dir, ".shared-store", "packages", "v11", "links", "@", "x", "1.0.0", "h");
      await mkdir(folder, { recursive: true });
      const old = new Date(Date.now() - 3 * 24 * 60 * 60_000);
      await utimes(folder, old, old);

      await app.get(WorkspacesService).cleanSharedStore();

      expect((await stat(folder)).isDirectory()).toBe(true);
    } finally {
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
