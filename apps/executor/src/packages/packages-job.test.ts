import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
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

describe("a package change, worked out as drafts (ADR 0089)", { timeout: 90_000 }, () => {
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
  type Preview = { files: Draft[]; installed: boolean; restored: boolean };

  /** What the change writes, over the drafts given: nothing is committed. */
  async function change(id: string, body: Record<string, unknown>, drafts: Draft[] = []) {
    const { body: preview } = await call("post", `/v1/projects/${id}/packages/preview`)
      .send({ branch: "main", target: "apps/livraison", drafts, ...body })
      .expect(201);
    return preview as Preview;
  }

  const textOf = (preview: Preview, path: string) =>
    preview.files.find((file) => file.path === path)?.content;

  async function headOf(id: string) {
    const { body } = await call("get", `/v1/projects/${id}/workspace`).expect(200);
    return body.branches[0].head as string;
  }

  it("works out a package as three drafts, the exact version and the checked fingerprint, and commits nothing", async () => {
    const id = await project();
    const before = await headOf(id);

    const preview = await change(id, { action: "add", name: "marque" });

    expect(await headOf(id)).toBe(before);
    expect(JSON.parse(textOf(preview, "apps/livraison/package.json")!).dependencies).toEqual({
      marque: "1.2.0",
    });
    const lockfile = textOf(preview, "pnpm-lock.yaml")!;
    expect(lockfile).toContain("marque@1.2.0:");
    expect(lockfile).toContain(LIBRARIES.marque!.integrity);
    // No script of a package ran, and the editor's TypeScript has the package to read.
    expect(preview.installed).toBe(true);
  });

  it("blocks the install script of a package, and an admin's choice allows it", async () => {
    const blocked = await change(await project(), { action: "add", name: "gripe" });
    expect(textOf(blocked, "pnpm-workspace.yaml")).toMatch(
      /permissions:[\s\S]*\n  gripe:\n    build: false/,
    );

    const allowed = await change(await project(), {
      action: "add",
      name: "gripe",
      allowScripts: ["gripe"],
    });
    expect(textOf(allowed, "pnpm-workspace.yaml")).toMatch(/\n  gripe:\n    build: true/);
  });

  it("lets an admin allow later the script an earlier change blocked, and only the one named", async () => {
    const id = await project();
    const first = await change(id, { action: "add", name: "gripe" });
    expect(textOf(first, "pnpm-workspace.yaml")).toMatch(/\n  gripe:\n    build: false/);

    const same = await change(id, { action: "update", name: "gripe" }, first.files);
    expect(textOf(same, "pnpm-workspace.yaml")).toBeUndefined();

    const later = await change(
      id,
      { action: "update", name: "gripe", allowScripts: ["gripe"] },
      first.files,
    );
    expect(textOf(later, "pnpm-workspace.yaml")).toMatch(/\n  gripe:\n    build: true/);
  });

  it("takes the decision on a package out of pnpm-workspace.yaml when the package is removed", async () => {
    const id = await project();
    const added = await change(id, { action: "add", name: "gripe", allowScripts: ["gripe"] });
    expect(textOf(added, "pnpm-workspace.yaml")).toMatch(/\n  gripe:\n    build: true/);

    const removed = await change(id, { action: "remove", name: "gripe" }, added.files);
    expect(textOf(removed, "pnpm-lock.yaml")).not.toContain("gripe@");
    expect(textOf(removed, "pnpm-workspace.yaml") ?? "").not.toContain("gripe");
  });

  it("says a package added then removed before any commit leaves the files as the branch holds them (#2036)", async () => {
    const id = await project();
    const added = await change(id, { action: "add", name: "marque" });
    // An addition changes the files: there is something to commit.
    expect(added.restored).toBe(false);

    const removed = await change(id, { action: "remove", name: "marque" }, added.files);
    expect(removed.restored).toBe(true);
    // Each file is back to the branch's text.
    expect(JSON.parse(textOf(removed, "apps/livraison/package.json")!).dependencies ?? {}).toEqual(
      {},
    );
  });

  it("keeps the drafts when a script was edited by hand among them, even if the packages came back (#2036)", async () => {
    const id = await project();
    const added = await change(id, { action: "add", name: "marque" });
    // The person edits the manifest's scripts in the editor: the draft holds both changes.
    const manifest = JSON.parse(textOf(added, "apps/livraison/package.json")!);
    manifest.scripts = { build: "tsc" };
    const edited = added.files.map((file) =>
      file.path === "apps/livraison/package.json"
        ? { path: file.path, content: JSON.stringify(manifest, null, 2) + "\n" }
        : file,
    );

    const removed = await change(id, { action: "remove", name: "marque" }, edited);
    expect(removed.restored).toBe(false);
    expect(JSON.parse(textOf(removed, "apps/livraison/package.json")!).scripts).toEqual({
      build: "tsc",
    });
  });

  it("works the lockfile out again over the drafts left when the second change is given up", async () => {
    const id = await project();
    const first = await change(id, { action: "add", name: "socle", target: ".", dev: true });
    const second = await change(id, { action: "add", name: "marque" }, first.files);
    const lockWithBoth = textOf(second, "pnpm-lock.yaml")!;
    expect(lockWithBoth).toContain("marque@1.2.0:");

    // The second change is given up: its manifest is gone, its lockfile is still the draft.
    const left = first.files
      .filter((f) => f.path !== "pnpm-lock.yaml")
      .concat([{ path: "pnpm-lock.yaml", content: lockWithBoth }]);
    const { body } = await call("post", `/v1/projects/${id}/packages/relock`)
      .send({ branch: "main", drafts: left })
      .expect(201);

    const relocked = (body.files as Draft[]).find((f) => f.path === "pnpm-lock.yaml")!.content;
    expect(relocked).toContain("socle@1.0.0:");
    expect(relocked).not.toContain("marque@");
    expect(body.installed).toBe(true);
  });

  it("works over the drafts: a second change adds to the first, and a removal takes it back", async () => {
    const id = await project();
    const first = await change(id, { action: "add", name: "socle", target: ".", dev: true });
    expect(JSON.parse(textOf(first, "package.json")!).devDependencies).toEqual({ socle: "1.0.0" });

    const second = await change(id, { action: "add", name: "marque" }, first.files);
    const both = [
      ...first.files.filter((f) => !second.files.some((g) => g.path === f.path)),
      ...second.files,
    ];
    expect(textOf(second, "pnpm-lock.yaml")).toContain("socle@1.0.0:");

    const removed = await change(id, { action: "remove", name: "marque" }, both);
    expect(JSON.parse(textOf(removed, "apps/livraison/package.json")!).dependencies ?? {}).toEqual(
      {},
    );
    expect(textOf(removed, "pnpm-lock.yaml")).not.toContain("marque@");
  });

  it("makes its requests to the server's registry only, whatever the .npmrc of the branch says", async () => {
    const hits: { path: string; authorization?: string }[] = [];
    const decoy = createServer((req, res) => {
      hits.push({ path: req.url ?? "", authorization: req.headers.authorization });
      res.statusCode = 404;
      res.end("{}");
    });
    await new Promise<void>((resolve) => decoy.listen(0, "127.0.0.1", resolve));
    const { port } = decoy.address() as AddressInfo;
    try {
      const id = await project({
        ".npmrc": `@sc:registry=http://127.0.0.1:${port}/\n//127.0.0.1:${port}/:_authToken=secret-token\n`,
      });
      const { body } = await call("post", `/v1/projects/${id}/packages/preview`)
        .send({
          branch: "main",
          target: "apps/livraison",
          drafts: [],
          action: "add",
          name: "@sc/x",
        })
        .expect(400);
      expect(JSON.stringify(body)).toContain("@sc%2Fx");
      expect(JSON.stringify(body)).not.toContain(`:${port}/`);
      // A package of the server's registry still goes in, and nothing was asked of the other.
      const added = await change(id, { action: "add", name: "marque" });
      expect(textOf(added, "pnpm-lock.yaml")).toContain("marque@1.2.0:");
      expect(hits).toEqual([]);
    } finally {
      await new Promise((resolve) => decoy.close(resolve));
    }
  });

  it("writes nothing when the package is already as asked", async () => {
    const id = await project();
    const first = await change(id, { action: "add", name: "marque", version: "1.2.0" });
    const again = await change(
      id,
      { action: "add", name: "marque", version: "1.2.0" },
      first.files,
    );
    expect(again.files).toEqual([]);
  });

  it("says why a package that does not exist is not added, and leaves the branch alone", async () => {
    const id = await project();
    const head = await headOf(id);
    const { body } = await call("post", `/v1/projects/${id}/packages/preview`)
      .send({
        branch: "main",
        target: "apps/livraison",
        drafts: [],
        action: "add",
        name: "introuvable",
      })
      .expect(400);
    expect(JSON.stringify(body)).toContain("introuvable");
    expect(await headOf(id)).toBe(head);
  });

  it("tells a lockfile that lags behind its manifests from one that holds them", async () => {
    const id = await project();
    const added = await change(id, { action: "add", name: "marque" });
    const verify = (drafts: Draft[]) =>
      call("post", `/v1/projects/${id}/packages/verify`)
        .send({ branch: "main", drafts })
        .expect(201)
        .then(({ body }) => body.consistent as boolean);
    expect(await verify(added.files)).toBe(true);
    // The manifest alone: the lockfile of the branch does not have marque.
    expect(await verify(added.files.filter((file) => file.path.endsWith("package.json")))).toBe(
      false,
    );
  });

  it.each([
    ["a Git address", { name: "git+https://example.com/x.git" }],
    ["a local path", { name: "file:../x" }],
    ["a range", { name: "marque", version: "^1" }],
    ["an option", { name: "--registry=https://evil.example" }],
    ["a folder out of the monorepo", { name: "marque", target: "../x" }],
    ["a folder that is not an application", { name: "marque", target: "tooling/x" }],
  ])("refuses %s before any command runs", async (_, body) => {
    const id = await project();
    await call("post", `/v1/projects/${id}/packages/preview`)
      .send({ branch: "main", drafts: [], action: "add", target: "apps/livraison", ...body })
      .expect(400);
  });

  it("refuses a folder the branch does not have, rather than answering that it was done (#1714)", async () => {
    const id = await project();
    const { body } = await call("post", `/v1/projects/${id}/packages/preview`)
      .send({
        branch: "main",
        target: "apps/nowhere",
        drafts: [],
        action: "add",
        name: "marque",
      })
      .expect(400);
    expect(JSON.stringify(body)).toContain("apps/nowhere has no package.json");
  });

  it("refuses a branch that is not there", async () => {
    const id = await project();
    await call("post", `/v1/projects/${id}/packages/preview`)
      .send({
        branch: "absente",
        drafts: [],
        action: "add",
        name: "marque",
        target: "apps/livraison",
      })
      .expect(404);
  });
});
