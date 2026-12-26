import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { indexProject } from "@repo/element-index";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { CommandError, runCommand } from "#src/command";
import { appEnv, ENV } from "#src/env";
import { Isolation } from "#src/isolation";
import { CLOSE } from "#src/language-servers/language-server";
import { InvalidRequest } from "#src/names";
import { RemoteFailure } from "#src/repository";
import { repositoryDir } from "#src/repository-home";
import { alive } from "#src/test-processes";
import { exePathScript, WorkspacesService } from "#src/workspaces.service";

// The indexings of a branch, counted.
vi.mock(import("@repo/element-index"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, indexProject: vi.fn(actual.indexProject) };
});

const SECRET = "ab".repeat(32);
const author = { name: "Ada", email: "ada@example.com" };

let root: string;
let app: INestApplication;

async function startApp(values: Record<string, string>) {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue(appEnv({ LOG_LEVEL: "silent", ISOLATE: "off", ...values }))
    .compile();
  const started = configureApp(
    moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }),
  );
  await started.init();
  return started;
}

/** git as a developer runs it, outside the executor. */
async function git(cwd: string, ...args: string[]) {
  const { stdout } = await runCommand(
    "git",
    ["-c", "user.name=Grace", "-c", "user.email=grace@example.com", ...args],
    { cwd, timeoutMs: 30_000 },
  );
  return stdout.toString().trim();
}

/** A bare repository standing for GitHub, and a clone of it where a developer works. */
async function remote(name: string, files: Record<string, string | Buffer> = {}) {
  const origin = join(root, `${name}.git`);
  const work = join(root, `${name}-work`);
  await git(root, "init", "--bare", "--initial-branch=main", origin);
  await git(root, "init", "--initial-branch=main", work);
  await git(work, "remote", "add", "origin", origin);
  if (Object.keys(files).length > 0) {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(join(work, path, ".."), { recursive: true });
      await writeFile(join(work, path), content);
    }
    await git(work, "add", "-A");
    await git(work, "commit", "-m", "Start");
    await git(work, "push", "origin", "main");
  }
  return { origin, work };
}

function api(method: "get" | "post" | "put" | "delete", path: string) {
  return request(app.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);
}

async function newWorkspace(remoteUrl?: string) {
  const id = randomUUID();
  await api("put", `/v1/projects/${id}/workspace`)
    .send({ defaultBranch: "main", ...(remoteUrl ? { remote: { url: remoteUrl } } : {}) })
    .expect(201);
  return id;
}

function commit(id: string, parent: string | null, changes: object[], branch = "main") {
  return api("post", `/v1/projects/${id}/commits`).send({
    branch,
    parent,
    message: "Change",
    author,
    changes,
  });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "executor-"));
  app = await startApp({
    EXECUTOR_SECRET: SECRET,
    WORKSPACES_DIR: join(root, "workspaces"),
    ALLOW_FILE_REMOTES: "true",
  });
});

afterAll(async () => {
  await app?.close();
  await rm(root, { recursive: true, force: true });
});

describe("the secret", () => {
  it("is required", async () => {
    const id = randomUUID();
    await request(app.getHttpServer()).get(`/v1/projects/${id}/workspace`).expect(401);
    await request(app.getHttpServer())
      .get(`/v1/projects/${id}/workspace`)
      .set("Authorization", `Bearer ${"cd".repeat(32)}`)
      .expect(401);
    await request(app.getHttpServer())
      .get(`/v1/projects/${id}/workspace`)
      .set("Authorization", "Bearer short")
      .expect(401);
  });

  it("refuses every action while it is not set", async () => {
    const unset = await startApp({ WORKSPACES_DIR: join(root, "unset") });
    try {
      const { body } = await request(unset.getHttpServer())
        .get(`/v1/projects/${randomUUID()}/workspace`)
        .set("Authorization", "Bearer ")
        .expect(503);
      expect(body.title).toContain("EXECUTOR_SECRET");
    } finally {
      await unset.close();
    }
  });
});

describe("a workspace without a remote", () => {
  it("starts empty, and exists once", async () => {
    const id = randomUUID();
    const { body } = await api("put", `/v1/projects/${id}/workspace`)
      .send({ defaultBranch: "dev" })
      .expect(201);
    expect(body).toEqual({ defaultBranch: "dev", remote: null, branches: [] });
    await api("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "dev" }).expect(409);
    await api("get", `/v1/projects/${id}/workspace`).expect(200);
  });

  it("is not found before it is made, and after it is deleted", async () => {
    const id = await newWorkspace();
    await api("delete", `/v1/projects/${id}/workspace`).expect(204);
    await api("get", `/v1/projects/${id}/workspace`).expect(404);
    const missing = await api("get", `/v1/projects/${randomUUID()}/workspace`).expect(404);
    expect(missing.body.code).toBe("no_workspace");
  });

  it("makes no workspace over a repository that was not moved, and keeps it", async () => {
    const id = randomUUID();
    const before = join(root, "workspaces", id, "repo.git");
    await mkdir(before, { recursive: true });
    await writeFile(join(before, "HEAD"), "nothing\n");

    const response = await api("put", `/v1/projects/${id}/workspace`)
      .send({ defaultBranch: "main" })
      .expect(409);

    expect(response.body.code).toBe("workspace_exists");
    expect(await readFile(join(before, "HEAD"), "utf8")).toBe("nothing\n");
  });

  it("makes no user for a project without a workspace", async () => {
    const service = new WorkspacesService(appEnv({ WORKSPACES_DIR: join(root, "no-user") }));
    const calls: string[] = [];
    Object.assign(service, {
      isolation: new Isolation(true, async (bin, args) => {
        calls.push([bin, ...args].join(" "));
        throw new CommandError("exit", 1, "no such user");
      }),
    });
    await expect(service.describe(randomUUID())).rejects.toMatchObject({ code: "no_workspace" });
    expect(calls).toEqual([]);
  });

  it("starts no language server for a project being deleted", async () => {
    const workspaces = join(root, "closing");
    const service = new WorkspacesService(appEnv({ WORKSPACES_DIR: workspaces, ISOLATE: "off" }));
    const id = randomUUID();
    await service.create(id, { defaultBranch: "main" });
    // A branch its checks installed: the language server would start there.
    const lib = join(
      workspaces,
      id,
      "work",
      "main",
      "node_modules",
      "@typescript",
      "native",
      "lib",
    );
    await mkdir(lib, { recursive: true });
    await writeFile(join(lib, "getExePath.js"), "");
    // A job of the project runs: its deletion waits for it, the project closing meanwhile.
    const gate = Promise.withResolvers<void>();
    const job = service["locks"].run(`${id}#work`, () => gate.promise);
    const deleting = service.delete(id);
    try {
      await expect(service.startLanguageServer(id, "main")).rejects.toMatchObject({
        code: CLOSE.notFound,
        reason: "no_workspace",
      });
    } finally {
      gate.resolve();
      await job;
      await deleting;
    }
    expect(existsSync(join(workspaces, id))).toBe(false);
  });

  it("refuses a project id that is not a uuid", async () => {
    await api("get", "/v1/projects/..%2F..%2Fetc/workspace").expect(400);
    await api("put", "/v1/projects/ABC/workspace").send({ defaultBranch: "main" }).expect(400);
  });

  it("lists every file of a branch, by path, none under node_modules", async () => {
    const id = await newWorkspace();
    await commit(id, null, [
      { path: "apps/api/src/orders.workflow.ts", content: "export const a = 1;\n" },
      { path: "README.md", content: "# Projet\n" },
      { path: "node_modules/left-pad/index.js", content: "module.exports = 1;\n" },
    ]).expect(201);

    const listed = await api("get", `/v1/projects/${id}/files`)
      .query({ branch: "main" })
      .expect(200);

    expect(listed.body).toEqual({
      branch: "main",
      paths: ["README.md", "apps/api/src/orders.workflow.ts"],
      truncated: false,
    });
    await api("get", `/v1/projects/${id}/files`).query({ branch: "nope" }).expect(404);
  });

  it("commits, then reads folders and files", async () => {
    const id = await newWorkspace();
    const first = await commit(id, null, [
      { path: "apps/api/src/orders.workflow.ts", content: "export const a = 1;\n" },
      { path: "README.md", content: "# Projet\n" },
    ]).expect(201);
    expect(first.body).toMatchObject({ branch: "main", parent: null, pushed: false });
    expect(first.body.commit).toMatch(/^[0-9a-f]{40}$/);

    const root = await api("get", `/v1/projects/${id}/tree`).query({ branch: "main" }).expect(200);
    expect(root.body.entries).toEqual([
      { name: "apps", path: "apps", type: "folder", size: null },
      { name: "README.md", path: "README.md", type: "file", size: 9 },
    ]);
    const src = await api("get", `/v1/projects/${id}/tree`)
      .query({ branch: "main", path: "apps/api/src" })
      .expect(200);
    expect(src.body.entries.map((entry: { path: string }) => entry.path)).toEqual([
      "apps/api/src/orders.workflow.ts",
    ]);

    const file = await api("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path: "apps/api/src/orders.workflow.ts" })
      .expect(200);
    expect(file.body).toMatchObject({
      encoding: "utf-8",
      content: "export const a = 1;\n",
      commit: first.body.commit,
    });

    const second = await commit(id, first.body.commit, [
      { path: "README.md", content: null },
      { path: "apps/api/src/orders.workflow.ts", content: "export const a = 2;\n" },
    ]).expect(201);
    expect(second.body.parent).toBe(first.body.commit);
    await api("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path: "README.md" })
      .expect(404);
    const workspace = await api("get", `/v1/projects/${id}/workspace`).expect(200);
    expect(workspace.body.branches).toEqual([{ name: "main", head: second.body.commit }]);
  });

  it("indexes the elements of a branch, kept by commit, without the outline of each workflow", async () => {
    const id = await newWorkspace();
    const event = {
      path: "apps/api/src/orders/order-created.event.ts",
      content:
        'export const orderCreatedEvent = defineEvent("order.created", z.object({ order_id: z.uuid() }));\n',
    };
    const workflow = {
      path: "apps/api/src/orders/ship-order.workflow.ts",
      content: `import { sleep } from "@repo/workflow";
import { orderCreatedEvent } from "#src/orders/order-created.event";
@Workflow({ slug: "ship-order", trigger: { type: "event", event: orderCreatedEvent.name } })
export class ShipOrderWorkflow {
  async run() {
    await sleep("1h", { key: "wait" });
  }
}
`,
    };
    const first = await commit(id, null, [
      event,
      workflow,
      { path: "README.md", content: "# Projet\n" },
      { path: "logo.workflow.ts", content: "\u0000\u0001" },
    ]).expect(201);

    const index = await api("get", `/v1/projects/${id}/index`)
      .query({ branch: "main" })
      .expect(200);
    expect(index.body).toMatchObject({ branch: "main", head: first.body.commit, truncated: false });
    expect(index.body.elements).toMatchObject([
      { kind: "event", name: "order.created", path: event.path },
      { kind: "workflow", slug: "ship-order", trigger: { type: "event", event: "order.created" } },
    ]);
    expect(index.body.elements[1]).not.toHaveProperty("outline");
    // No module registers it yet; the binary file is read, and declares no workflow.
    expect(index.body.problems.map((problem: { code: string }) => problem.code).toSorted()).toEqual(
      ["no-workflow", "workflow-in-no-module"],
    );

    await commit(id, first.body.commit, [
      {
        path: "apps/api/src/orders/orders.module.ts",
        content: `import { ShipOrderWorkflow } from "#src/orders/ship-order.workflow";
@Module({ providers: [ShipOrderWorkflow] })
export class OrdersModule {}
`,
      },
      { path: "logo.workflow.ts", content: null },
    ]).expect(201);
    const next = await api("get", `/v1/projects/${id}/index`).query({ branch: "main" }).expect(200);
    expect(next.body.problems).toEqual([]);

    await api("get", `/v1/projects/${id}/index`).query({ branch: "nope" }).expect(404);
    await api("get", `/v1/projects/${id}/index`).expect(400);
  });

  it("indexes a commit once for the pages that ask for it together", async () => {
    const id = await newWorkspace();
    const { body } = await commit(id, null, [{ path: "a.event.ts", content: "\n" }]).expect(201);
    vi.mocked(indexProject).mockClear();
    const service = app.get(WorkspacesService);
    const indexes = await Promise.all([1, 2, 3, 4].map(() => service.index(id, "main")));
    expect(indexes.map((index) => index.head)).toEqual(Array(4).fill(body.commit));
    expect(indexProject).toHaveBeenCalledTimes(1);
  });

  it("says when each version of a workflow started, and why (ADR 0022)", async () => {
    const id = await newWorkspace();
    const path = "apps/api/src/orders/ship-order.workflow.ts";
    const workflow = (version: number, steps: string[]) => `import { step } from "@repo/workflow";
@Workflow({ slug: "ship-order", version: ${version}, trigger: { type: "event", event: "order.paid" } })
export class ShipOrderWorkflow {
  async run() {
${steps.map((key) => `    await step("${key}", async () => "${key}");`).join("\n")}
  }
}
`;
    const history = () =>
      api("get", `/v1/projects/${id}/version-history`).query({
        branch: "main",
        slug: "ship-order",
      });
    const first = await commit(id, null, [
      { path, content: workflow(1, ["reserve", "label"]) },
    ]).expect(201);
    const grown = await commit(id, first.body.commit, [
      { path, content: workflow(1, ["reserve", "label", "notify"]) },
    ]).expect(201);
    const second = await commit(id, grown.body.commit, [
      { path, content: workflow(2, ["reserve", "notify"]) },
    ]).expect(201);
    const later = await commit(id, second.body.commit, [
      { path: "README.md", content: "# Projet\n" },
    ]).expect(201);

    const { body } = await history().expect(200);
    expect(body).toMatchObject({
      branch: "main",
      head: later.body.commit,
      path,
      complete: true,
      versions: [
        {
          version: 2,
          commit: second.body.commit,
          reasons: [
            {
              key: "change.step.removed",
              values: { name: "label" },
              message: "step label removed",
            },
          ],
        },
        { version: 1, commit: first.body.commit, reasons: null },
      ],
    });
    // The date of the commit, as git has it.
    expect(Date.parse(body.versions[0].at)).not.toBeNaN();

    await api("get", `/v1/projects/${id}/version-history`)
      .query({ branch: "main", slug: "other" })
      .expect(404);
  }, 20_000);

  it("finds the code of a version in the branch, or in the newest commit that had it (ADR 0022)", async () => {
    const id = await newWorkspace();
    const path = "apps/api/src/orders/ship-order.workflow.ts";
    const keptPath = "apps/api/src/orders/ship-order.v1.workflow.ts";
    const workflow = (
      version: number,
      className: string,
      steps: string[],
    ) => `import { step } from "@repo/workflow";
@Workflow({ slug: "ship-order", version: ${version}, trigger: { type: "event", event: "order.paid" } })
export class ${className} {
  async run() {
${steps.map((key) => `    await step("${key}", async () => "${key}");`).join("\n")}
  }
}
`;
    const source = (slug: string, version: number) =>
      api("get", `/v1/projects/${id}/version-source`).query({ branch: "main", slug, version });
    const first = await commit(id, null, [
      { path, content: workflow(1, "ShipOrderWorkflow", ["reserve", "label"]) },
    ]).expect(201);
    // Version 1 is in the branch: nothing to look for.
    expect((await source("ship-order", 1).expect(200)).body).toEqual({
      branch: "main",
      inHead: true,
      path,
      commit: first.body.commit,
      content: null,
    });

    const kept = await commit(id, first.body.commit, [
      { path, content: workflow(2, "ShipOrderWorkflow", ["reserve"]) },
      { path: keptPath, content: workflow(1, "ShipOrderWorkflowV1", ["reserve", "label"]) },
    ]).expect(201);
    const retired = await commit(id, kept.body.commit, [{ path: keptPath, content: null }]).expect(
      201,
    );
    await commit(id, retired.body.commit, [{ path: "README.md", content: "# Projet\n" }]).expect(
      201,
    );
    // Retired: as the commit before its deletion had it, the newest one.
    expect((await source("ship-order", 1).expect(200)).body).toEqual({
      branch: "main",
      inHead: false,
      path: keptPath,
      commit: kept.body.commit,
      content: workflow(1, "ShipOrderWorkflowV1", ["reserve", "label"]),
    });

    await source("ship-order", 7).expect(404);
    await source("other", 1).expect(404);
    await api("get", `/v1/projects/${id}/version-source`)
      .query({ branch: "main", slug: "ship-order", version: "zero" })
      .expect(400);
  }, 20_000);

  it("says a breaking change committed without a new version, against where the version started (ADR 0022)", async () => {
    const id = await newWorkspace();
    const path = "apps/api/src/orders/ship-order.workflow.ts";
    const workflow = (version: number, steps: string[]) => ({
      path,
      content: `import { step } from "@repo/workflow";
@Workflow({ slug: "ship-order", version: ${version}, trigger: { type: "event", event: "order.paid" } })
export class ShipOrderWorkflow {
  async run() {
${steps.map((key) => `    await step("${key}", async () => "${key}");`).join("\n")}
  }
}
`,
    });
    const module = {
      path: "apps/api/src/orders/orders.module.ts",
      content: `import { ShipOrderWorkflow } from "#src/orders/ship-order.workflow";
@Module({ providers: [ShipOrderWorkflow] })
export class OrdersModule {}
`,
    };
    const codes = async () => {
      const index = await api("get", `/v1/projects/${id}/index`)
        .query({ branch: "main" })
        .expect(200);
      return index.body.problems as { code: string; message: string }[];
    };
    const first = await commit(id, null, [module, workflow(1, ["reserve", "label"])]).expect(201);
    // A compatible change, then another commit: the version still starts at the first.
    const grown = await commit(id, first.body.commit, [
      workflow(1, ["reserve", "label", "notify"]),
    ]).expect(201);
    const readme = await commit(id, grown.body.commit, [
      { path: "README.md", content: "# Projet\n" },
    ]).expect(201);
    expect(await codes()).toEqual([]);

    const broken = await commit(id, readme.body.commit, [workflow(1, ["reserve"])]).expect(201);
    expect(await codes()).toEqual([
      {
        severity: "error",
        code: "breaking-without-version",
        // Its key, its values and why, for the console to say it in the language it shows.
        key: "problem.breaking",
        values: {
          name: expect.any(String),
          reasons: "step label removed",
          commit: first.body.commit.slice(0, 7),
          kept: 1,
          file: "ship-order.v1.workflow.ts",
          version: 2,
        },
        reasons: [
          {
            key: "change.step.removed",
            values: { name: "label" },
            message: "step label removed",
          },
        ],
        message: expect.stringMatching(
          new RegExp(
            `can no longer resume its runs under way: step label removed since commit ${first.body.commit.slice(0, 7)}, where version 1 started. Create version 2: the old code stays in ship-order.v1.workflow.ts for them.$`,
          ),
        ),
        path,
        at: expect.objectContaining({ line: 2 }),
        // The newest code of the version still compatible: runs started after « notify » was
        // added run it too.
        since: grown.body.commit,
      },
    ]);
    // That code, which « Créer la version N » keeps.
    const kept = await api("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path, commit: grown.body.commit })
      .expect(200);
    expect(kept.body).toMatchObject({
      content: workflow(1, ["reserve", "label", "notify"]).content,
      commit: grown.body.commit,
    });
    await api("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path, commit: "f".repeat(40) })
      .expect(404);

    await commit(id, broken.body.commit, [workflow(2, ["reserve"])]).expect(201);
    expect(await codes()).toEqual([]);
    // Five commits and three indexes: seconds on a busy machine.
  }, 20_000);

  it("refuses a commit made on a head that moved, and writes nothing", async () => {
    const id = await newWorkspace();
    const first = await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    const second = await commit(id, first.body.commit, [{ path: "a.ts", content: "2" }]).expect(
      201,
    );
    const late = await commit(id, first.body.commit, [{ path: "a.ts", content: "3" }]).expect(409);
    expect(late.body).toMatchObject({ code: "branch_moved" });
    expect(late.body.title).toContain(second.body.commit);
    await commit(id, null, [{ path: "a.ts", content: "4" }]).expect(409);
    const file = await api("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path: "a.ts" })
      .expect(200);
    expect(file.body.content).toBe("2");
  });

  it("takes a commit larger than a default body", async () => {
    const id = await newWorkspace();
    const big = "x".repeat(1024 * 1024);
    await commit(id, null, [
      { path: "a.txt", content: big },
      { path: "b.txt", content: big },
    ]).expect(201);
  });

  it("commits the bytes of a binary file given in base64, as they are", async () => {
    const id = await newWorkspace();
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xff]);
    const first = await commit(id, null, [
      { path: "logo.png", content: bytes.toString("base64"), encoding: "base64" },
      { path: "a.txt", content: "QUJD", encoding: "utf-8" },
    ]).expect(201);
    const raw = await api("get", `/v1/projects/${id}/raw`)
      .query({ branch: "main", path: "logo.png" })
      .expect(200);
    expect(Buffer.from(raw.body.content, "base64")).toEqual(bytes);
    // In UTF-8, as before: base64 letters are a text like any other.
    const text = await api("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path: "a.txt" })
      .expect(200);
    expect(text.body.content).toBe("QUJD");
    // The bytes of 2 MB, a third longer in base64, still go through.
    const big = Buffer.alloc(2 * 1024 * 1024, 7);
    await commit(id, first.body.commit, [
      { path: "big.bin", content: big.toString("base64"), encoding: "base64" },
    ]).expect(201);
    await commit(id, first.body.commit, [
      { path: "x.png", content: "AA==", encoding: "latin1" },
    ]).expect(400);
  });

  it("refuses a commit that changes nothing", async () => {
    const id = await newWorkspace();
    const first = await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    await commit(id, first.body.commit, [{ path: "a.ts", content: "1" }]).expect(400);
    await commit(id, first.body.commit, [{ path: "missing.ts", content: null }]).expect(400);
    await commit(id, first.body.commit, []).expect(400);
  });

  it("refuses a file where a folder is, and a folder where a file is", async () => {
    const id = await newWorkspace();
    await commit(id, null, [
      { path: "a", content: "1" },
      { path: "a/b", content: "2" },
    ]).expect(400);
    const first = await commit(id, null, [
      { path: "src/a.ts", content: "1" },
      { path: "src/b.ts", content: "2" },
      { path: "c.ts", content: "3" },
    ]).expect(201);
    const lost = await commit(id, first.body.commit, [{ path: "src", content: "file" }]).expect(
      400,
    );
    expect(lost.body.title).toContain("src/a.ts");
    await commit(id, first.body.commit, [{ path: "c.ts/d.ts", content: "4" }]).expect(400);
    // Named one by one, the folder may become a file.
    await commit(id, first.body.commit, [
      { path: "src/a.ts", content: null },
      { path: "src/b.ts", content: null },
      { path: "src", content: "file" },
    ]).expect(201);
  });

  it("reads a file name with glob characters as a name", async () => {
    const id = await newWorkspace();
    const first = await commit(id, null, [
      { path: "a.ts", content: "1" },
      { path: "[a].ts", content: "2" },
    ]).expect(201);
    await commit(id, first.body.commit, [{ path: "[a].ts", content: "3" }]).expect(201);
    const file = await api("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path: "a.ts" })
      .expect(200);
    expect(file.body.content).toBe("1");
  });

  it("refuses paths outside the repository, and branch names git would misread", async () => {
    const id = await newWorkspace();
    const first = await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    for (const path of [
      "../a.ts",
      "a/../../b",
      "/etc/passwd",
      ".git/config",
      "a\\b",
      "-x",
      "a\nb",
      "./a.ts",
    ]) {
      await commit(id, first.body.commit, [{ path, content: "x" }]).expect(400);
      await api("get", `/v1/projects/${id}/file`).query({ branch: "main", path }).expect(400);
    }
    await commit(id, first.body.commit, [
      { path: "a.ts", content: "2" },
      { path: "a.ts", content: "3" },
    ]).expect(400);
    for (const branch of ["-x", "a..b", "main.lock", ".hidden", "a b", "HEAD@{1}"]) {
      await api("get", `/v1/projects/${id}/tree`).query({ branch }).expect(400);
    }
    await api("get", `/v1/projects/${id}/tree`).query({ branch: "nope" }).expect(404);
    await api("get", `/v1/projects/${id}/tree`).query({ branch: "main", path: "a.ts" }).expect(400);
    await api("get", `/v1/projects/${id}/file`).query({ branch: "main", path: "" }).expect(400);
  });

  it("creates branches from another one", async () => {
    const id = await newWorkspace();
    const first = await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    const { body } = await api("post", `/v1/projects/${id}/branches`)
      .send({ name: "feature/orders", from: "main" })
      .expect(201);
    expect(body).toEqual({ name: "feature/orders", head: first.body.commit, pushed: false });
    await api("post", `/v1/projects/${id}/branches`)
      .send({ name: "feature/orders", from: "main" })
      .expect(409);
    await api("post", `/v1/projects/${id}/branches`).send({ name: "x", from: "nope" }).expect(404);
    await commit(id, first.body.commit, [{ path: "a.ts", content: "2" }], "feature/orders").expect(
      201,
    );
    const main = await api("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path: "a.ts" })
      .expect(200);
    expect(main.body.content).toBe("1");
  });

  it("runs one commit at a time: of several on the same head, one wins", async () => {
    const id = await newWorkspace();
    const first = await commit(id, null, [{ path: "a.ts", content: "0" }]).expect(201);
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        commit(id, first.body.commit, [{ path: "a.ts", content: `${n}` }]),
      ),
    );
    expect(results.map((result) => result.status).toSorted((a, b) => a - b)).toEqual([
      201, 409, 409, 409, 409,
    ]);
  });
});

describe("a workspace with a remote", () => {
  it("takes the branches of the remote, and reads what the editor cannot show", async () => {
    const { origin } = await remote("files", {
      "logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]),
      "latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9]),
      "big.txt": "a".repeat(2 * 1024 * 1024 + 1),
      "src/a.ts": "1",
    });
    const id = randomUUID();
    const { body } = await api("put", `/v1/projects/${id}/workspace`)
      .send({ defaultBranch: "main", remote: { url: origin } })
      .expect(201);
    expect(body.remote).toEqual({ url: origin });
    expect(body.branches.map((branch: { name: string }) => branch.name)).toEqual(["main"]);
    // The repository keeps its default branch, whatever the form asked for.
    const other = randomUUID();
    const kept = await api("put", `/v1/projects/${other}/workspace`)
      .send({ defaultBranch: "dev", remote: { url: origin } })
      .expect(201);
    expect(kept.body.defaultBranch).toBe("main");
    for (const path of ["logo.png", "latin1.txt"]) {
      const file = await api("get", `/v1/projects/${id}/file`)
        .query({ branch: "main", path })
        .expect(200);
      expect(file.body).toMatchObject({ encoding: "binary", content: null });
    }
    await api("get", `/v1/projects/${id}/file`)
      .query({ branch: "main", path: "big.txt" })
      .expect(413);

    // Their bytes, as they are, in base64: an image to show, a file to download, past the
    // editor's 2 MB.
    const raw = await api("get", `/v1/projects/${id}/raw`)
      .query({ branch: "main", path: "logo.png" })
      .expect(200);
    expect(raw.body).toMatchObject({
      branch: "main",
      path: "logo.png",
      size: 7,
      content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]).toString("base64"),
    });
    expect(raw.body.sha).toMatch(/^[0-9a-f]{40}$/);
    const big = await api("get", `/v1/projects/${id}/raw`)
      .query({ branch: "main", path: "big.txt" })
      .expect(200);
    expect(Buffer.from(big.body.content, "base64").length).toBe(2 * 1024 * 1024 + 1);
    await api("get", `/v1/projects/${id}/raw`)
      .query({ branch: "main", path: "none.png" })
      .expect(404);
  });

  // « Télécharger le code » of a project with no remote: its committed files, in base64 as the
  // bytes of a file are.
  it("gives the committed files of a branch as a zip, under the folder the API names", async () => {
    const id = await newWorkspace();
    const first = await commit(id, null, [
      { path: "apps/api/src/main.ts", content: "main" },
      { path: "README.md", content: "# Boutique" },
    ]).expect(201);
    const archive = await api("get", `/v1/projects/${id}/archive`)
      .query({ branch: "main", prefix: "boutique-main" })
      .expect(200);
    expect(archive.body).toMatchObject({ branch: "main", commit: first.body.commit });
    const zip = Buffer.from(archive.body.content, "base64");
    expect(archive.body.size).toBe(zip.length);
    expect(zip.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(zip.includes("boutique-main/apps/api/src/main.ts")).toBe(true);
    expect(zip.includes("boutique-main/README.md")).toBe(true);

    await api("get", `/v1/projects/${id}/archive`)
      .query({ branch: "none", prefix: "boutique-none" })
      .expect(404);
    // A folder that git could read as an option, or that leaves the archive's own.
    for (const prefix of ["", "-o", "../up", "a/b", "a b", ".hidden"]) {
      await api("get", `/v1/projects/${id}/archive`).query({ branch: "main", prefix }).expect(400);
    }
  });

  it("pushes each commit, keeps an executable file executable", async () => {
    const { origin, work } = await remote("push", { "run.sh": "echo 1\n" });
    await git(work, "update-index", "--chmod=+x", "run.sh");
    await git(work, "commit", "-m", "Executable");
    await git(work, "push", "origin", "main");
    const id = await newWorkspace(origin);
    const head = await git(work, "rev-parse", "HEAD");
    const { body } = await commit(id, head, [{ path: "run.sh", content: "echo 2\n" }]).expect(201);
    expect(body.pushed).toBe(true);
    expect(await git(root, `--git-dir=${origin}`, "rev-parse", "main")).toBe(body.commit);
    expect(await git(root, `--git-dir=${origin}`, "ls-tree", "main", "run.sh")).toMatch(/^100755 /);
  });

  it("refuses a commit when the remote moved, then fetches it", async () => {
    const { origin, work } = await remote("moved", { "a.ts": "1" });
    const id = await newWorkspace(origin);
    const start = await git(work, "rev-parse", "HEAD");
    await writeFile(join(work, "b.ts"), "outside");
    await git(work, "add", "-A");
    await git(work, "commit", "-m", "Outside the tool");
    await git(work, "push", "origin", "main");
    const outside = await git(work, "rev-parse", "HEAD");

    const refused = await commit(id, start, [{ path: "a.ts", content: "2" }]).expect(409);
    expect(refused.body).toMatchObject({ code: "remote_moved" });
    const before = await api("get", `/v1/projects/${id}/workspace`).expect(200);
    expect(before.body.branches).toEqual([{ name: "main", head: start }]);

    const fetched = await api("post", `/v1/projects/${id}/fetch`).send({}).expect(200);
    expect(fetched.body.branches).toEqual([{ name: "main", head: outside }]);
    await commit(id, outside, [{ path: "a.ts", content: "2" }]).expect(201);
  });

  /** A server that holds each push until told, then takes it or turns it down. */
  async function holding(name: string, files: Record<string, string>) {
    const { origin, work } = await remote(name, files);
    // Beside the hook, which git runs from the folder of the repository. It gives up after 30 s.
    const hook = [
      "#!/bin/sh",
      "touch asked",
      "for i in $(seq 300); do",
      "  if [ -f taken ]; then exit 0; fi",
      "  if [ -f refused ]; then exit 1; fi",
      "  sleep 0.1",
      "done",
      "exit 1",
    ].join("\n");
    await writeFile(join(origin, "hooks", "pre-receive"), `${hook}\n`, { mode: 0o755 });
    return {
      origin,
      work,
      asked: () => vi.waitFor(() => stat(join(origin, "asked")), { timeout: 15_000 }),
      answer: (how: "taken" | "refused") => writeFile(join(origin, how), ""),
    };
  }

  it("reads the project while the server takes its time over a push, as it was before", async () => {
    const server = await holding("slow-push", { "src/a.ts": "1" });
    const id = await newWorkspace(server.origin);
    const start = await git(server.work, "rev-parse", "HEAD");
    const service = app.get(WorkspacesService);
    const pushing = service.commit(id, {
      branch: "main",
      parent: start,
      message: "Change",
      author,
      changes: [{ path: "src/a.ts", content: "2" }],
    });
    await server.asked();
    // Not the commit the server may still turn down.
    expect(await service.file(id, "main", "src/a.ts")).toMatchObject({
      content: "1",
      commit: start,
    });
    expect((await service.describe(id)).branches).toEqual([{ name: "main", head: start }]);
    expect((await service.tree(id, "main", "")).entries).toHaveLength(1);
    expect((await service.files(id, "main")).paths).toEqual(["src/a.ts"]);
    expect((await service.index(id, "main")).head).toBe(start);
    expect((await service.status(id, { branch: "main", paths: ["src/a.ts"] })).head).toBe(start);
    await server.answer("taken");
    const { commit: pushed } = await pushing;
    expect(await service.file(id, "main", "src/a.ts")).toMatchObject({
      content: "2",
      commit: pushed,
    });
  }, 30_000);

  it("never shows a commit, a branch or a merge that the server turns down", async () => {
    const server = await holding("turned-down", { "a.ts": "1" });
    const id = await newWorkspace(server.origin);
    const start = await git(server.work, "rev-parse", "HEAD");
    const service = app.get(WorkspacesService);
    const actions = [
      service.commit(id, {
        branch: "main",
        parent: start,
        message: "Change",
        author,
        changes: [{ path: "a.ts", content: "2" }],
      }),
      service.createBranch(id, { name: "dev", from: "main" }),
      service.mergeBranches(id, {
        source: "main",
        target: "staging",
        expected: { source: start, target: null },
        message: "Merge",
        author,
      }),
    ];
    const settled = Promise.allSettled(actions);
    const seen = new Set<string>();
    const look = async () => {
      const { branches } = await service.describe(id);
      seen.add(branches.map(({ name, head }) => `${name} ${head}`).join(", "));
    };
    await server.asked();
    await look();
    await server.answer("refused");
    // Read until the three actions settle. The flag lives in an object because
    // no-unmodified-loop-condition cannot see the .then callback set a local.
    const state = { over: false };
    void settled.then(() => (state.over = true));
    while (!state.over) await look();
    expect((await settled).map((result) => result.status)).toEqual(Array(3).fill("rejected"));
    await look();
    expect([...seen]).toEqual([`main ${start}`]);
  }, 30_000);

  it("reads the project while the server takes its time over a fetch", async () => {
    const { origin } = await remote("slow-fetch", { "a.ts": "1" });
    const id = await newWorkspace(origin);
    let asked!: () => void;
    const reached = new Promise<void>((resolve) => (asked = resolve));
    const waiting: (() => void)[] = [];
    const slow = createServer((_, response) => {
      waiting.push(() => response.writeHead(404).end());
      asked();
    });
    await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(slow.address() as AddressInfo).port}/shop.git`;
      const repository = repositoryDir(join(root, "workspaces"), id);
      await git(root, `--git-dir=${repository}`, "remote", "set-url", "origin", url);
      const service = app.get(WorkspacesService);
      const fetched = service.fetch(id, undefined).catch((error: unknown) => error);
      await reached;
      expect(await service.file(id, "main", "a.ts")).toMatchObject({ content: "1" });
      for (const answer of waiting) answer();
      expect(await fetched).toBeInstanceOf(RemoteFailure);
    } finally {
      slow.closeAllConnections();
      await new Promise((resolve) => slow.close(resolve));
    }
  }, 30_000);

  it("refuses a branch git has no place for before it pushes anything", async () => {
    const { origin } = await remote("no-place", { "a.ts": "1" });
    const id = await newWorkspace(origin);
    // `main/next` would be a folder where the file of `main` is.
    const { body } = await api("post", `/v1/projects/${id}/branches`)
      .send({ name: "main/next", from: "main" })
      .expect(409);
    expect(body.code).toBe("branch_exists");
    const again = await api("post", `/v1/projects/${id}/branches`)
      .send({ name: "main", from: "main" })
      .expect(409);
    expect(again.body.code).toBe("branch_exists");
    expect(await git(root, `--git-dir=${origin}`, "for-each-ref", "--format=%(refname)")).toBe(
      "refs/heads/main",
    );
  });

  it("pushes a new branch, so that the next fetch keeps it", async () => {
    const { origin } = await remote("branch", { "a.ts": "1" });
    const id = await newWorkspace(origin);
    const { body } = await api("post", `/v1/projects/${id}/branches`)
      .send({ name: "dev", from: "main" })
      .expect(201);
    expect(body.pushed).toBe(true);
    await api("post", `/v1/projects/${id}/fetch`).send({}).expect(200);
    const workspace = await api("get", `/v1/projects/${id}/workspace`).expect(200);
    expect(workspace.body.branches.map((branch: { name: string }) => branch.name)).toEqual([
      "dev",
      "main",
    ]);
  });

  it("leaves nothing behind when the remote cannot be reached", async () => {
    const id = randomUUID();
    const { body } = await api("put", `/v1/projects/${id}/workspace`)
      .send({ defaultBranch: "main", remote: { url: join(root, "nowhere.git") } })
      .expect(502);
    expect(body.reason).toBe("unreachable");
    await api("get", `/v1/projects/${id}/workspace`).expect(404);
  });

  it("answers with what stopped a creation, though its user cannot be removed", async () => {
    const workspaces = join(root, "cleanup");
    const service = new WorkspacesService(
      appEnv({ WORKSPACES_DIR: workspaces, ISOLATE: "off", ALLOW_FILE_REMOTES: "true" }),
    );
    // Another project's useradd holds the lock of the users meanwhile.
    const isolation = new Isolation(false, runCommand);
    isolation.forget = async () => {
      throw new CommandError("exit", 1, "userdel: cannot lock /etc/passwd; try again later.");
    };
    Object.assign(service, { isolation });
    const warn = vi.spyOn(service["logger"], "warn").mockImplementation(() => {});
    const id = randomUUID();
    const error = await service
      .create(id, { defaultBranch: "main", remote: { url: join(root, "nowhere.git") } })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RemoteFailure);
    expect(error).toMatchObject({ reason: "unreachable" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("cannot lock /etc/passwd"));
    expect(existsSync(join(workspaces, id))).toBe(false);
  });

  it("refuses an address that is not https, or that holds credentials", async () => {
    for (const url of [
      "http://example.com/a.git",
      "https://me:secret@example.com/a.git",
      "ext::sh",
      "a",
    ]) {
      await api("put", `/v1/projects/${randomUUID()}/workspace`)
        .send({ defaultBranch: "main", remote: { url } })
        .expect(400);
    }
  });

  it("keeps its askpass script in a folder of its own, gone with the executor", async () => {
    // Where an older executor wrote it, a name anyone could take first: a folder there.
    const old = join(tmpdir(), `neithly-studio-askpass-${process.pid}.sh`);
    await rm(old, { recursive: true, force: true });
    await mkdir(old);
    try {
      const started = await startApp({
        EXECUTOR_SECRET: SECRET,
        WORKSPACES_DIR: join(root, "askpass"),
      });
      const askpass = started.get(WorkspacesService)["askpass"];
      try {
        expect(dirname(askpass)).not.toBe(tmpdir());
        if (process.platform !== "win32") {
          // Its users run it; none of them may change it.
          expect((await stat(dirname(askpass))).mode & 0o022).toBe(0);
          expect((await stat(askpass)).mode & 0o777).toBe(0o755);
        }
      } finally {
        await started.close();
      }
      expect(existsSync(dirname(askpass))).toBe(false);
    } finally {
      await rm(old, { recursive: true, force: true });
    }
  });

  it("refuses a local path unless the tests allow it", async () => {
    const service = new WorkspacesService(appEnv({ WORKSPACES_DIR: join(root, "strict") }));
    await expect(
      service.create(randomUUID(), { defaultBranch: "main", remote: { url: join(root, "a.git") } }),
    ).rejects.toThrow(InvalidRequest);
    await expect(service.linkRemote(randomUUID(), { url: join(root, "a.git") })).rejects.toThrow(
      InvalidRequest,
    );
  });
});

describe("the drafts of a branch", () => {
  async function started() {
    const id = await newWorkspace();
    const first = await commit(id, null, [
      { path: "a.ts", content: "one\ntwo\nthree\nfour\nfive\n" },
      { path: "b.ts", content: "b\n" },
    ]).expect(201);
    return { id, base: first.body.commit as string };
  }

  it("says the blob of each path at the head, none for a file that is not there", async () => {
    const { id, base } = await started();
    const { body } = await api("post", `/v1/projects/${id}/status`)
      .send({ branch: "main", paths: ["a.ts", "nope.ts"] })
      .expect(200);
    expect(body.head).toBe(base);
    expect(body.files).toEqual([
      { path: "a.ts", sha: expect.stringMatching(/^[0-9a-f]{40}$/) },
      { path: "nope.ts", sha: null },
    ]);
    await api("post", `/v1/projects/${id}/status`)
      .send({ branch: "main", paths: ["../x"] })
      .expect(400);
  });

  it("merges a draft with what the branch committed since, without conflict", async () => {
    const { id, base } = await started();
    await commit(id, base, [{ path: "a.ts", content: "ONE\ntwo\nthree\nfour\nfive\n" }]).expect(
      201,
    );
    const { body } = await api("post", `/v1/projects/${id}/merges`)
      .send({ branch: "main", path: "a.ts", base, content: "one\ntwo\nthree\nfour\nFIVE\n" })
      .expect(200);
    expect(body).toMatchObject({
      content: "ONE\ntwo\nthree\nfour\nFIVE\n",
      conflicts: 0,
      deleted: false,
    });
    expect(body.sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("marks the lines both changed", async () => {
    const { id, base } = await started();
    await commit(id, base, [{ path: "a.ts", content: "one\nTWO\nthree\nfour\nfive\n" }]).expect(
      201,
    );
    const { body } = await api("post", `/v1/projects/${id}/merges`)
      .send({ branch: "main", path: "a.ts", base, content: "one\nDeux\nthree\nfour\nfive\n" })
      .expect(200);
    expect(body.conflicts).toBe(1);
    expect(body.content).toContain(
      "<<<<<<< Your draft\nDeux\n=======\nTWO\n>>>>>>> The repository",
    );
  });

  it("merges two texts typed over the same one, marking the lines both changed (ADR 0034)", async () => {
    const { id } = await started();
    const ancestor = "one\ntwo\nthree\nfour\nfive\n";
    const clean = await api("post", `/v1/projects/${id}/merges/texts`)
      .send({
        ours: "ONE\ntwo\nthree\nfour\nfive\n",
        ancestor,
        theirs: "one\ntwo\nthree\nfour\nFIVE\n",
      })
      .expect(200);
    expect(clean.body).toEqual({ content: "ONE\ntwo\nthree\nfour\nFIVE\n", conflicts: 0 });
    const both = await api("post", `/v1/projects/${id}/merges/texts`)
      .send({
        ours: "one\nDeux\nthree\nfour\nfive\n",
        ancestor,
        theirs: "one\nTWO\nthree\nfour\nfive\n",
      })
      .expect(200);
    expect(both.body.conflicts).toBe(1);
    expect(both.body.content).toContain(
      "<<<<<<< Your draft\nDeux\n=======\nTWO\n>>>>>>> Saved by someone else",
    );
    // An update of an extension names its two sides in the marks (#1462).
    const named = await api("post", `/v1/projects/${id}/merges/texts`)
      .send({
        ours: "one\nDeux\nthree\nfour\nfive\n",
        ancestor,
        theirs: "one\nTWO\nthree\nfour\nfive\n",
        labels: { ours: "Today", theirs: "Update of Basic Auth 1.2.0" },
      })
      .expect(200);
    expect(named.body.content).toContain(
      "<<<<<<< Today\nDeux\n=======\nTWO\n>>>>>>> Update of Basic Auth 1.2.0",
    );
    await api("post", `/v1/projects/${id}/merges/texts`)
      .send({ ours: "a", ancestor: "b", theirs: "c", labels: { ours: "x\ny", theirs: "z" } })
      .expect(400);
    await api("post", `/v1/projects/${id}/merges/texts`)
      .send({ ours: "a", ancestor: "b" })
      .expect(400);
  });

  it("merges a new file the branch added too, and says a file the branch deleted", async () => {
    const { id, base } = await started();
    const second = await commit(id, base, [
      { path: "c.ts", content: "from the branch\n" },
      { path: "b.ts", content: null },
    ]).expect(201);
    const added = await api("post", `/v1/projects/${id}/merges`)
      .send({ branch: "main", path: "c.ts", base, content: "from the draft\n" })
      .expect(200);
    expect(added.body.conflicts).toBe(1);
    const deleted = await api("post", `/v1/projects/${id}/merges`)
      .send({ branch: "main", path: "b.ts", base, content: "b changed\n" })
      .expect(200);
    expect(deleted.body).toMatchObject({ deleted: true, sha: null, head: second.body.commit });
  });
});

describe("searching the files of a branch", () => {
  const search = (id: string, body: object) =>
    api("post", `/v1/projects/${id}/search`).send({ branch: "main", ...body });

  it("finds the lines of each text file that match, by path, its drafts in place of their files", async () => {
    const id = await newWorkspace();
    const { body: committed } = await commit(id, null, [
      { path: "src/a.ts", content: "const order = 1;\nconst other = 2;\n// Order here\n" },
      { path: "src/b.ts", content: "export const ORDER = 3;\n" },
      { path: "README.md", content: "Orders\n" },
      { path: "data.bin", content: "order\u0000order\n" },
      { path: "node_modules/x/index.js", content: "order\n" },
    ]).expect(201);
    const { body } = await search(id, {
      query: "order",
      drafts: [
        { path: "src/b.ts", content: "nothing here\n" },
        { path: "src/c.ts", content: "order again\n" },
        { path: "README.md", content: null },
      ],
    }).expect(200);
    expect(body).toEqual({
      branch: "main",
      head: committed.commit,
      files: [
        {
          path: "src/a.ts",
          draft: false,
          lines: [
            { line: 1, text: "const order = 1;", offset: 0, ranges: [{ from: 6, to: 11 }] },
            { line: 3, text: "// Order here", offset: 0, ranges: [{ from: 3, to: 8 }] },
          ],
        },
        {
          path: "src/c.ts",
          draft: true,
          lines: [{ line: 1, text: "order again", offset: 0, ranges: [{ from: 0, to: 5 }] }],
        },
      ],
      total: 3,
      truncated: false,
      partial: false,
      timedOut: false,
    });
  });

  it("matches the case, a whole word or a regular expression, and refuses one that does not read", async () => {
    const id = await newWorkspace();
    await commit(id, null, [
      { path: "a.ts", content: "Order order\norders order_id\nconst x = 1;\n" },
    ]).expect(201);
    const lines = async (body: object) =>
      (await search(id, body).expect(200)).body.files.flatMap(
        (file: { lines: { line: number }[] }) => file.lines.map((line) => line.line),
      );
    expect(await lines({ query: "Order", caseSensitive: true })).toEqual([1]);
    expect(await lines({ query: "order", wholeWord: true })).toEqual([1]);
    expect(await lines({ query: String.raw`^const \w`, regex: true })).toEqual([3]);
    const refused = await search(id, { query: "(", regex: true }).expect(400);
    expect(refused.body.title).toMatch(/^The pattern does not read: /);
    await search(id, { query: "" }).expect(400);
    await search(id, { query: "x", branch: "nope" }).expect(404);
  });

  it("stops at 2,000 lines, and says the files it left unread, too large", async () => {
    const id = await newWorkspace();
    await commit(id, null, [
      { path: "a.ts", content: "x\n".repeat(2001) },
      { path: "big.ts", content: `x${"y".repeat(1024 * 1024)}\n` },
    ]).expect(201);
    const { body } = await search(id, { query: "x" }).expect(200);
    expect(body).toMatchObject({ total: 2000, truncated: true, partial: true, timedOut: false });
    expect(body.files.map((file: { path: string }) => file.path)).toEqual(["a.ts"]);
  });

  it("stops a pattern that never ends at its time, and searches again after it", async () => {
    const id = await newWorkspace();
    await commit(id, null, [{ path: "a.ts", content: `${"a".repeat(40)}b\nab\n` }]).expect(201);
    const started = Date.now();
    const { body } = await search(id, { query: "^(a+)+$", regex: true }).expect(200);
    expect(body).toMatchObject({ files: [], total: 0, timedOut: true });
    expect(Date.now() - started).toBeLessThan(9000);
    // The executor answers meanwhile, and after.
    const { body: next } = await search(id, { query: "ab" }).expect(200);
    expect(next).toMatchObject({ total: 2, timedOut: false });
  }, 20_000);
});

describe("linking a remote", () => {
  it("pushes every branch to an empty remote, once", async () => {
    const id = await newWorkspace();
    const first = await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    await api("post", `/v1/projects/${id}/branches`)
      .send({ name: "dev", from: "main" })
      .expect(201);
    const { origin } = await remote("link");
    const { body } = await api("put", `/v1/projects/${id}/remote`)
      .send({ url: origin })
      .expect(200);
    expect(body.remote).toEqual({ url: origin });
    expect(await git(root, `--git-dir=${origin}`, "rev-parse", "main", "dev")).toBe(
      `${first.body.commit}\n${first.body.commit}`,
    );
    const again = await api("put", `/v1/projects/${id}/remote`).send({ url: origin }).expect(409);
    expect(again.body.code).toBe("has_remote");
  });

  it("refuses a remote that already holds branches, and keeps none", async () => {
    const id = await newWorkspace();
    await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    const { origin } = await remote("full", { "b.ts": "2" });
    const full = await api("put", `/v1/projects/${id}/remote`).send({ url: origin }).expect(409);
    expect(full.body.code).toBe("remote_not_empty");
    const workspace = await api("get", `/v1/projects/${id}/workspace`).expect(200);
    expect(workspace.body.remote).toBeNull();
  });

  it("says why the server turns down the first push of a link", async () => {
    const { origin } = await remote("link-refused");
    const hook = "#!/bin/sh\necho 'workflow files need their own right'\nexit 1\n";
    await writeFile(join(origin, "hooks", "pre-receive"), hook, { mode: 0o755 });
    const id = await newWorkspace();
    await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    const refused = await api("put", `/v1/projects/${id}/remote`).send({ url: origin }).expect(502);
    expect(refused.body).toMatchObject({ reason: "refused" });
    expect(refused.body.title).toContain("workflow files need their own right");
    // The server's words alone, for the console to show as they are.
    expect(refused.body.said).toBe("workflow files need their own right");
  });

  it("adds the commit asked with a link, and drops it if the push is refused", async () => {
    const { origin } = await remote("link-commit");
    const hook = join(origin, "hooks", "pre-receive");
    await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const id = await newWorkspace();
    await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    const body = {
      url: origin,
      commit: {
        message: "ci: check the code of the project",
        author: { name: "Tool", email: "tool@localhost" },
        changes: [{ path: "ci.yml", content: "on: push" }],
      },
    };
    const head = async () =>
      (await api("get", `/v1/projects/${id}/workspace`).expect(200)).body.branches[0].head;
    const before = await head();
    await api("put", `/v1/projects/${id}/remote`).send(body).expect(502);
    expect(await head()).toBe(before);
    await rm(hook);
    await api("put", `/v1/projects/${id}/remote`).send(body).expect(200);
    const pushed = await git(root, `--git-dir=${origin}`, "show", "main:ci.yml");
    expect(pushed).toContain("on: push");
  });

  it("pushes no branch of a link when the remote refuses one of them", async () => {
    const { origin } = await remote("link-one-refused");
    const hook =
      '#!/bin/sh\ntest "$1" != refs/heads/main || { echo "main is closed" >&2; exit 1; }\n';
    await writeFile(join(origin, "hooks", "update"), hook, { mode: 0o755 });
    const id = await newWorkspace();
    await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    await api("post", `/v1/projects/${id}/branches`)
      .send({ name: "dev", from: "main" })
      .expect(201);
    const refused = await api("put", `/v1/projects/${id}/remote`).send({ url: origin }).expect(502);
    expect(refused.body.title).toContain("hook declined");
    expect(refused.body.title).toContain("main is closed");
    expect(await git(root, `--git-dir=${origin}`, "for-each-ref")).toBe("");
  });

  it("unlinks the remote: the branches stay, and nothing changes there", async () => {
    const { origin } = await remote("unlink", { "a.ts": "1" });
    const id = await newWorkspace(origin);
    const before = await git(root, `--git-dir=${origin}`, "show-ref");
    const unlinked = await api("delete", `/v1/projects/${id}/remote`).expect(200);
    expect(unlinked.body.branches.map((branch: { name: string }) => branch.name)).toEqual(["main"]);
    await api("post", `/v1/projects/${id}/fetch`).send({}).expect(409);
    expect(await git(root, `--git-dir=${origin}`, "show-ref")).toEqual(before);
    // Asked again after an answer that was lost.
    await api("delete", `/v1/projects/${id}/remote`).expect(200);
  });

  it("says when the commits it has were made, and leaves out the others", async () => {
    const id = await newWorkspace();
    const made = await commit(id, null, [{ path: "a.ts", content: "1" }]).expect(201);
    const sha = made.body.commit as string;
    const { body } = await api(
      "get",
      `/v1/projects/${id}/commit-dates?shas=${sha.slice(0, 7)},${"f".repeat(40)}`,
    ).expect(200);
    expect(Object.keys(body.dates)).toEqual([sha]);
    expect(Date.parse(body.dates[sha])).toBeGreaterThan(Date.now() - 60_000);
    await api("get", `/v1/projects/${id}/commit-dates?shas=not-a-sha`).expect(400);
  });

  it("has nothing to fetch without a remote", async () => {
    const id = await newWorkspace();
    await api("post", `/v1/projects/${id}/fetch`).send({}).expect(409);
  });

  it("says whether the remote answers, and keeps nothing of it", async () => {
    const { origin } = await remote("check", { "a.ts": "1" });
    const id = await newWorkspace(origin);
    await git(root, `--git-dir=${origin}`, "branch", "other", "main");
    await api("post", `/v1/projects/${id}/remote/check`).send({}).expect(204);
    const workspace = await api("get", `/v1/projects/${id}/workspace`).expect(200);
    expect(workspace.body.branches.map((branch: { name: string }) => branch.name)).toEqual([
      "main",
    ]);
    await rename(origin, `${origin}.gone`);
    const gone = await api("post", `/v1/projects/${id}/remote/check`).send({}).expect(502);
    expect(gone.body.reason).toBe("unreachable");
    const none = await newWorkspace();
    await api("post", `/v1/projects/${none}/remote/check`).send({}).expect(409);
  });
});

describe("the checks of a branch", () => {
  let checks: INestApplication;
  const call = (method: "get" | "post" | "put", path: string) =>
    request(checks.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);

  /** A project with a check of its own, and no dependency: pnpm installs it offline. */
  const PROJECT = {
    "package.json": JSON.stringify({
      name: "essai",
      private: true,
      scripts: { check: "node check.mjs" },
    }),
    "check.mjs":
      'import { readFileSync } from "node:fs";\n' +
      'const state = readFileSync("state.txt", "utf8").trim();\n' +
      'if (state !== "ok") { console.error(`Vérification en échec : ${state}`); process.exit(1); }\n' +
      'console.log("Tout va bien");\n',
    "state.txt": "ok\n",
  };

  async function project(files: Record<string, string> = PROJECT) {
    const id = randomUUID();
    await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "main" }).expect(201);
    const { body } = await call("post", `/v1/projects/${id}/commits`)
      .send({
        branch: "main",
        parent: null,
        message: "Start",
        author,
        changes: Object.entries(files).map(([path, content]) => ({ path, content })),
      })
      .expect(201);
    return { id, head: body.commit as string };
  }

  /** The job once it ended. */
  async function ended(id: string, jobId: string) {
    for (let attempt = 0; attempt < 600; attempt += 1) {
      const { body } = await call("get", `/v1/projects/${id}/jobs/${jobId}`).expect(200);
      if (body.status === "passed" || body.status === "failed") return body;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("The job did not end");
  }

  beforeAll(async () => {
    checks = await startApp({
      EXECUTOR_SECRET: SECRET,
      WORKSPACES_DIR: join(root, "checks"),
      // The pnpm that runs these tests: an executable of its own, on Windows too.
      PNPM: process.env.npm_execpath ?? "pnpm",
      CHECK_ARGS: "run check",
      TEST_ARGS: "run test",
    });
  });

  afterAll(async () => {
    await checks?.close();
  });

  it("installs the head of the branch in its folder, then checks it", async () => {
    const { id, head } = await project();
    const { body: started } = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    expect(started).toMatchObject({ kind: "checks", branch: "main" });

    const job = await ended(id, started.id);
    expect(job).toMatchObject({ status: "passed", commit: head });
    expect(
      job.steps.map((step: { name: string; status: string }) => [step.name, step.status]),
    ).toEqual([
      ["checkout", "passed"],
      ["install", "passed"],
      ["checks", "passed"],
    ]);
    expect(job.steps[2].output).toContain("Tout va bien");
    const work = join(root, "checks", id, "work", "main");
    expect(existsSync(join(work, "check.mjs"))).toBe(true);
    expect(existsSync(join(work, "node_modules"))).toBe(true);
  }, 120_000);

  it("fails the checks of a project whose CI would fail on its format, and still runs the others", async () => {
    // The project's own CI runs `format:check` first: "Checks passed" must not hide it (G15).
    const { id } = await project({
      ...PROJECT,
      "package.json": JSON.stringify({
        name: "essai",
        private: true,
        scripts: {
          check: "node check.mjs",
          "format:check":
            "node -e \"console.error('Format issues found in: flow.ts');process.exit(1)\"",
        },
      }),
    });
    const { body: started } = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    const job = await ended(id, started.id);
    expect(job.status).toBe("failed");
    const step = job.steps.find((one: { name: string }) => one.name === "checks");
    expect(step.status).toBe("failed");
    // The format says which file, and the other checks ran all the same.
    expect(step.output).toContain("flow.ts");
    expect(step.output).toContain("Tout va bien");
  }, 120_000);

  describe("for the editor", () => {
    const ask = (id: string, install?: "auto" | "retry") =>
      checks
        .get(WorkspacesService)
        .startLanguageServer(id, "main", undefined, "typescript", install)
        .then(
          () => undefined,
          (error: unknown) => error as { code: number; reason: string },
        );
    const installs = async (id: string) =>
      (await call("get", `/v1/projects/${id}/jobs?kind=install`).expect(200)).body.jobs as {
        id: string;
        status: string;
        steps: { name: string; status: string }[];
      }[];

    /** Waits for the latest install of a project: a test must not end under a job that runs. */
    const settle = async (id: string) => {
      const [latest] = await installs(id);
      if (latest) await ended(id, latest.id);
    };

    it("installs a branch that has no dependencies when the editor asks, and only once", async () => {
      const { id } = await project();
      // A reader, or an editor that does not ask: nothing is installed.
      expect(await ask(id)).toMatchObject({ code: CLOSE.notInstalled });
      expect(await installs(id)).toHaveLength(0);

      expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.installing, reason: "installing" });
      // The editor connects again while it runs: the same job, not another.
      expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.installing });
      const [job] = await installs(id);
      expect(await installs(id)).toHaveLength(1);
      const ran = await ended(id, job!.id);
      expect(ran.status).toBe("passed");
      expect(ran.steps.map((step: { name: string }) => step.name)).toEqual(["checkout", "install"]);
      expect(existsSync(join(root, "checks", id, "work", "main", "node_modules"))).toBe(true);

      // Installed, and the project has no TypeScript: another install would change nothing.
      expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.notInstalled });
      expect(await installs(id)).toHaveLength(1);
    }, 120_000);

    it("installs again when a manifest changed since the last install, even where TypeScript is there", async () => {
      const { id, head } = await project();
      const service = checks.get(WorkspacesService);
      onTestFinished(() => void vi.restoreAllMocks());
      // TypeScript starts from the root of the branch: the stub stands for it, and refuses to run.
      vi.spyOn(
        service as unknown as { typescriptServer: () => Promise<unknown> },
        "typescriptServer",
      ).mockResolvedValue({
        start: () => Promise.reject(new Error("stub")),
      });
      expect(await ask(id, "auto")).not.toMatchObject({ code: CLOSE.installing });
      expect(await installs(id)).toHaveLength(0);

      // Installed once, then a package asked of a manifest: the second install is the editor's.
      await call("post", `/v1/projects/${id}/jobs`)
        .send({ kind: "checks", branch: "main" })
        .expect(202);
      const [first] = (await call("get", `/v1/projects/${id}/jobs`).expect(200)).body.jobs as {
        id: string;
      }[];
      await ended(id, first!.id);
      expect(await ask(id, "auto")).not.toMatchObject({ code: CLOSE.installing });
      expect(await installs(id)).toHaveLength(0);
      const added = await call("post", `/v1/projects/${id}/commits`)
        .send({
          branch: "main",
          parent: head,
          message: "Add a package",
          author,
          changes: [
            { path: "packages/db/package.json", content: '{"name":"db","private":true}\n' },
          ],
        })
        .expect(201);
      expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.installing });
      await settle(id);
      expect(await installs(id)).toHaveLength(1);
      // Installed at the head: nothing more, however often it asks.
      expect(await ask(id, "auto")).not.toMatchObject({ code: CLOSE.installing });
      expect(await installs(id)).toHaveLength(1);

      // A manifest changes again and the checks install, then fail: that install counts, the
      // editor does not install a third time.
      const before = (await installs(id)).map((job) => job.id);
      await call("post", `/v1/projects/${id}/commits`)
        .send({
          branch: "main",
          parent: added.body.commit,
          message: "Break the check",
          author,
          changes: [
            { path: "packages/db/package.json", content: '{"name":"db","private":true,"x":1}\n' },
            { path: "state.txt", content: "broken\n" },
          ],
        })
        .expect(201);
      const run = await call("post", `/v1/projects/${id}/jobs`)
        .send({ kind: "checks", branch: "main" })
        .expect(202);
      expect((await ended(id, run.body.id)).status).toBe("failed");
      const answer = await ask(id, "auto");
      // Neither « installing » nor « not installed »: the branch is installed, TypeScript starts.
      expect(answer).not.toMatchObject({ code: CLOSE.installing });
      expect(answer).not.toMatchObject({ code: CLOSE.notInstalled });
      expect((await installs(id)).map((job) => job.id)).toEqual(before);
    }, 120_000);

    it("does not install again a branch whose install failed, until the editor retries", async () => {
      const { id } = await project({
        "package.json": JSON.stringify({
          name: "essai",
          private: true,
          dependencies: { missing: "file:./nowhere" },
        }),
      });
      expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.installing });
      const [first] = await installs(id);
      expect((await ended(id, first!.id)).status).toBe("failed");

      // Asked again and again, by every tab: it says so, and starts nothing.
      expect(await ask(id, "auto")).toMatchObject({
        code: CLOSE.installFailed,
        reason: "install_failed",
      });
      expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.installFailed });
      expect(await installs(id)).toHaveLength(1);

      // The person asks: one more try.
      expect(await ask(id, "retry")).toMatchObject({ code: CLOSE.installing });
      expect(await installs(id)).toHaveLength(2);
      await settle(id);
    }, 120_000);

    it("does not start an install again when its checkout failed, until the editor retries", async () => {
      const { id } = await project();
      const service = checks.get(WorkspacesService);
      // The checkout fails (the repository does not answer): the install step is skipped.
      const checkout = vi
        .spyOn(
          service as unknown as { checkout: (...args: unknown[]) => Promise<unknown> },
          "checkout",
        )
        .mockRejectedValue(new Error("the remote does not answer"));
      try {
        expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.installing });
        const [first] = await installs(id);
        const ran = await ended(id, first!.id);
        expect(ran.status).toBe("failed");
        expect(ran.steps.map((step: { status: string }) => step.status)).toEqual([
          "failed",
          "skipped",
        ]);
        // Every connection says it failed, and none starts a job.
        expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.installFailed });
        expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.installFailed });
        expect(await installs(id)).toHaveLength(1);
        expect(await ask(id, "retry")).toMatchObject({ code: CLOSE.installing });
        expect(await installs(id)).toHaveLength(2);
        await settle(id);
      } finally {
        checkout.mockRestore();
      }
    }, 120_000);

    it("leaves the dependencies of a project that has an editor open", async () => {
      const { id } = await project();
      await ask(id, "auto");
      const [job] = await installs(id);
      await ended(id, job!.id);
      const service = checks.get(WorkspacesService);
      const slots = (service as unknown as { languageServers: Map<string, Set<object>> })
        .languageServers;
      slots.set(id, new Set([{ server: undefined }]));
      try {
        const { removed } = await service.sweepInactive(Date.now() + 15 * 24 * 60 * 60_000);
        expect(removed).not.toContain(`${id}/work/main`);
        expect(existsSync(join(root, "checks", id, "work", "main", "node_modules"))).toBe(true);
      } finally {
        slots.delete(id);
      }
    }, 120_000);

    it("does not install while a job of the branch runs, and installs a branch that is gone no more", async () => {
      const { id } = await project();
      const { body: started } = await call("post", `/v1/projects/${id}/jobs`)
        .send({ kind: "checks", branch: "main" })
        .expect(202);
      expect(await ask(id, "auto")).toMatchObject({ code: CLOSE.installing });
      expect(await installs(id)).toHaveLength(0);
      await ended(id, started.id);
      expect(await ask(randomUUID(), "auto")).toMatchObject({ code: CLOSE.notFound });
    }, 120_000);

    it("removes the dependencies of the branches nobody used for two weeks, and keeps the others", async () => {
      const used = await project();
      const old = await project();
      for (const { id } of [used, old]) {
        await ask(id, "auto");
        const [job] = await installs(id);
        await ended(id, job!.id);
      }
      const folder = (id: string) => join(root, "checks", id, "work", "main");
      // Fifteen days later for the one nobody opened: the other was used a day before.
      const later = Date.now() + 15 * 24 * 60 * 60_000;
      const day = new Date(later - 24 * 60 * 60_000);
      await utimes(join(folder(used.id), "node_modules"), day, day);
      const { removed } = await checks.get(WorkspacesService).sweepInactive(later);
      expect(removed).toContain(`${old.id}/work/main`);
      expect(removed).not.toContain(`${used.id}/work/main`);
      expect(existsSync(folder(old.id))).toBe(false);
      expect(existsSync(join(folder(used.id), "node_modules"))).toBe(true);

      // Opened again: installed again, as the first time.
      expect(await ask(old.id, "auto")).toMatchObject({ code: CLOSE.installing });
      await settle(old.id);
    }, 120_000);
  });

  it("runs the tests of a branch as a job of its own, and keeps what they wrote", async () => {
    const files = {
      ...PROJECT,
      "package.json": JSON.stringify({
        name: "essai",
        private: true,
        scripts: { check: "node check.mjs", test: "node test.mjs" },
      }),
      "test.mjs": 'console.log("2 tests passés");\n',
    };
    const { id, head } = await project(files);
    const { body: started } = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "tests", branch: "main" })
      .expect(202);
    expect(started).toMatchObject({ kind: "tests", branch: "main" });

    const job = await ended(id, started.id);
    expect(job).toMatchObject({ status: "passed", commit: head });
    expect(job.steps.map((step: { name: string }) => step.name)).toEqual([
      "checkout",
      "install",
      "tests",
    ]);
    expect(job.steps[2].output).toContain("2 tests passés");

    // Told apart from the checks when listed.
    const { body: listed } = await call("get", `/v1/projects/${id}/jobs?kind=tests`).expect(200);
    expect(listed.jobs.map((item: { id: string }) => item.id)).toEqual([started.id]);

    const failing = await project({
      ...files,
      "test.mjs": "console.error('1 test en échec');\nprocess.exit(1);\n",
    });
    const { body: second } = await call("post", `/v1/projects/${failing.id}/jobs`)
      .send({ kind: "tests", branch: "main" })
      .expect(202);
    const failed = await ended(failing.id, second.id);
    expect(failed.status).toBe("failed");
    expect(failed.steps[2]).toMatchObject({ status: "failed", exitCode: 1 });
    expect(failed.steps[2].output).toContain("1 test en échec");

    await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "tests", branch: "nope" })
      .expect(404);
  }, 180_000);

  it("says why the checks failed", async () => {
    const { id } = await project({ ...PROJECT, "state.txt": "cassé\n" });
    const { body: started } = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    const job = await ended(id, started.id);
    expect(job.status).toBe("failed");
    expect(job.steps[2]).toMatchObject({ status: "failed", exitCode: 1 });
    expect(job.steps[2].output).toContain("Vérification en échec : cassé");
  }, 120_000);

  it("shows what a step writes while it runs, then what it wrote in all", async () => {
    // A check that waits, past its first line, for a file the test writes once it read the line.
    const { id } = await project({
      ...PROJECT,
      "check.mjs":
        'import { existsSync } from "node:fs";\n' +
        'console.log("Vérification commencée");\n' +
        "const started = Date.now();\n" +
        "const wait = setInterval(() => {\n" +
        '  if (existsSync("suite.txt")) { clearInterval(wait); console.log("Vérification finie"); }\n' +
        "  else if (Date.now() - started > 60_000) process.exit(2);\n" +
        "}, 50);\n",
    });
    const { body: started } = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    let running: { status: string; output: string } | undefined;
    for (let attempt = 0; attempt < 600 && !running; attempt += 1) {
      const { body } = await call("get", `/v1/projects/${id}/jobs/${started.id}`).expect(200);
      const step = body.steps[2];
      if (step.status === "running" && step.output.includes("Vérification commencée")) {
        running = step;
      } else await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(running?.output).not.toContain("Vérification finie");
    await writeFile(join(root, "checks", id, "work", "main", "suite.txt"), "");

    const job = await ended(id, started.id);
    expect(job.steps[2]).toMatchObject({ status: "passed", exitCode: 0 });
    expect(job.steps[2].output).toContain("Vérification commencée");
    expect(job.steps[2].output).toContain("Vérification finie");
  }, 120_000);

  it("skips the checks after an install that fails", async () => {
    const { id } = await project({ ...PROJECT, "package.json": "{ not json" });
    const { body: started } = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    const job = await ended(id, started.id);
    expect(job.steps.map((step: { status: string }) => step.status)).toEqual([
      "passed",
      "failed",
      "skipped",
    ]);
  }, 120_000);

  it("takes the files of the next commit, and keeps what the install made", async () => {
    const { id, head } = await project();
    const first = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    await ended(id, first.body.id);
    const next = await call("post", `/v1/projects/${id}/commits`)
      .send({
        branch: "main",
        parent: head,
        message: "Next",
        author,
        changes: [
          { path: "state.txt", content: null },
          { path: "check.mjs", content: 'console.log("Plus de fichier d\'état");\n' },
        ],
      })
      .expect(201);
    const second = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    const job = await ended(id, second.body.id);
    expect(job).toMatchObject({ status: "passed", commit: next.body.commit });
    const work = join(root, "checks", id, "work", "main");
    expect(existsSync(join(work, "state.txt"))).toBe(false);
    expect(existsSync(join(work, "node_modules"))).toBe(true);

    // The latest first, of the branch asked.
    const { body } = await call("get", `/v1/projects/${id}/jobs`)
      .query({ branch: "main" })
      .expect(200);
    expect(body.jobs.map((listed: { id: string }) => listed.id)).toEqual([
      second.body.id,
      first.body.id,
    ]);
  }, 120_000);

  // The owner, 2026-12-13: « Vérifier » checks the drafts, not only the commit (first pass of the
  // staging test of that day).
  it("checks the head with drafts over it in a folder of its own, the branch's left as committed", async () => {
    const { id, head } = await project();
    const savedAt = "2026-12-13T20:00:00.000Z";
    const bytes = Buffer.from([0, 1, 2, 255]);
    const first = await call("post", `/v1/projects/${id}/jobs`)
      .send({
        kind: "checks",
        branch: "main",
        drafts: {
          savedAt,
          changes: [
            { path: "state.txt", content: "cassé par un brouillon\n" },
            { path: "notes/nouveau.txt", content: "nouveau\n" },
            { path: "image.bin", content: bytes.toString("base64"), encoding: "base64" },
          ],
        },
      })
      .expect(202);
    expect(first.body).toMatchObject({ kind: "checks", drafts: { count: 3, savedAt } });
    const failed = await ended(id, first.body.id);
    expect(failed).toMatchObject({ status: "failed", commit: head, drafts: { count: 3, savedAt } });
    expect(failed.steps[0].output).toContain("notes/nouveau.txt");
    expect(failed.steps[2].output).toContain("Vérification en échec : cassé par un brouillon");
    const drafted = join(root, "checks", id, "work-drafts", "main");
    expect(await readFile(join(drafted, "image.bin"))).toEqual(bytes);
    expect(existsSync(join(drafted, "notes", "nouveau.txt"))).toBe(true);

    // The drafts as they are now: the file of the drafts before is gone, a deleted one too.
    const second = await call("post", `/v1/projects/${id}/jobs`)
      .send({
        kind: "checks",
        branch: "main",
        drafts: {
          savedAt,
          changes: [
            { path: "image.bin", content: null },
            { path: "check.mjs", content: 'console.log("Sans fichier d\'état");\n' },
            { path: "state.txt", content: null },
          ],
        },
      })
      .expect(202);
    expect((await ended(id, second.body.id)).status).toBe("passed");
    expect(existsSync(join(drafted, "notes", "nouveau.txt"))).toBe(false);
    expect(existsSync(join(drafted, "state.txt"))).toBe(false);

    // The checks of the commit alone see none of them, in the folder of the branch.
    const plain = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    const committed = await ended(id, plain.body.id);
    expect(committed.status).toBe("passed");
    expect(committed.drafts).toBeUndefined();
    const work = join(root, "checks", id, "work", "main");
    expect(await readFile(join(work, "state.txt"), "utf8")).toBe("ok\n");
    expect(existsSync(join(work, "notes"))).toBe(false);
  }, 240_000);

  it("refuses drafts that name a path twice, or one out of the repository", async () => {
    const { id } = await project();
    for (const changes of [
      [
        { path: "state.txt", content: "a" },
        { path: "state.txt", content: "b" },
      ],
      [{ path: "../state.txt", content: "a" }],
    ]) {
      await call("post", `/v1/projects/${id}/jobs`)
        .send({
          kind: "checks",
          branch: "main",
          drafts: { savedAt: "2026-12-13T20:00:00.000Z", changes },
        })
        .expect(400);
    }
    const { body } = await call("get", `/v1/projects/${id}/jobs`).expect(200);
    expect(body.jobs).toEqual([]);
  });

  it("keeps apart the folders of `release` and `release.index`, whichever comes first", async () => {
    for (const order of [
      ["release", "release.index"],
      ["release.index", "release"],
    ]) {
      const { id } = await project();
      for (const name of order) {
        await call("post", `/v1/projects/${id}/branches`).send({ name, from: "main" }).expect(201);
      }
      for (const branch of order) {
        const { body } = await call("post", `/v1/projects/${id}/jobs`)
          .send({ kind: "checks", branch })
          .expect(202);
        expect((await ended(id, body.id)).status, `${order.join(" then ")}: ${branch}`).toBe(
          "passed",
        );
      }
    }
  }, 240_000);

  it("takes over the index an older executor kept next to the folder", async () => {
    const { id, head } = await project();
    const first = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    await ended(id, first.body.id);
    // Where an older executor kept it.
    const work = join(root, "checks", id, "work", "main");
    await rename(`${work}~.index`, `${work}.index`);
    await call("post", `/v1/projects/${id}/commits`)
      .send({
        branch: "main",
        parent: head,
        message: "Next",
        author,
        changes: [
          { path: "state.txt", content: null },
          { path: "check.mjs", content: 'console.log("Plus de fichier d\'état");\n' },
        ],
      })
      .expect(201);
    const second = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    expect((await ended(id, second.body.id)).status).toBe("passed");
    // The file the old index knew is gone, as with the new one.
    expect(existsSync(join(work, "state.txt"))).toBe(false);
    expect(existsSync(`${work}.index`)).toBe(false);
    expect(existsSync(`${work}~.index`)).toBe(true);
  }, 120_000);

  it("takes over the index an older executor kept where the folder of `<name>.index` goes", async () => {
    const { id } = await project();
    for (const name of ["release", "release.index"]) {
      await call("post", `/v1/projects/${id}/branches`).send({ name, from: "main" }).expect(201);
    }
    const first = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "release" })
      .expect(202);
    expect((await ended(id, first.body.id)).status).toBe("passed");
    // Where an older executor kept the index of `release`: the folder of `release.index`.
    const work = join(root, "checks", id, "work", "release");
    const index = await readFile(`${work}~.index`);
    await rename(`${work}~.index`, `${work}.index`);
    // `release.index` first: its folder takes the place of the index, which goes to its own.
    const second = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "release.index" })
      .expect(202);
    expect((await ended(id, second.body.id)).status).toBe("passed");
    expect((await stat(`${work}.index`)).isDirectory()).toBe(true);
    expect(await readFile(`${work}~.index`)).toEqual(index);
  }, 120_000);

  it("runs one job of a project at a time", async () => {
    const { id } = await project();
    const [a, b] = await Promise.all([
      call("post", `/v1/projects/${id}/jobs`).send({ kind: "checks", branch: "main" }).expect(202),
      call("post", `/v1/projects/${id}/jobs`).send({ kind: "checks", branch: "main" }).expect(202),
    ]);
    const first = await ended(id, a.body.id);
    const second = await ended(id, b.body.id);
    const [before, after] = [first, second].toSorted((x, y) =>
      String(x.startedAt).localeCompare(String(y.startedAt)),
    );
    expect(Date.parse(after.startedAt)).toBeGreaterThanOrEqual(Date.parse(before.endedAt));
  }, 120_000);

  it("refuses a branch or a job that is not there", async () => {
    const { id } = await project();
    await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "nope" })
      .expect(404);
    await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "-x" })
      .expect(400);
    await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "deploy", branch: "main" })
      .expect(400);
    await call("get", `/v1/projects/${id}/jobs/${randomUUID()}`).expect(404);
    await call("post", `/v1/projects/${randomUUID()}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(404);
  });
});

describe("a step that runs too long", () => {
  let slow: INestApplication;
  const call = (method: "get" | "post" | "put", path: string) =>
    request(slow.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);

  beforeAll(async () => {
    slow = await startApp({
      EXECUTOR_SECRET: SECRET,
      WORKSPACES_DIR: join(root, "slow"),
      PNPM: process.env.npm_execpath ?? "pnpm",
      CHECK_ARGS: "run check",
      JOB_STEP_TIMEOUT_MS: "12000",
    });
  });

  afterAll(async () => {
    await slow?.close();
  });

  it("is stopped, names its limit, and keeps the end of what it wrote", async () => {
    const id = randomUUID();
    await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "main" }).expect(201);
    await call("post", `/v1/projects/${id}/commits`)
      .send({
        branch: "main",
        parent: null,
        message: "Start",
        author,
        changes: [
          {
            path: "package.json",
            content: JSON.stringify({
              name: "essai",
              private: true,
              scripts: { check: "node check.mjs" },
            }),
          },
          {
            path: "check.mjs",
            content: 'console.log("La vérification commence");\nsetTimeout(() => {}, 120_000);\n',
          },
        ],
      })
      .expect(201);
    const { body } = await call("post", `/v1/projects/${id}/jobs`)
      .send({ kind: "checks", branch: "main" })
      .expect(202);
    let job: { status: string; steps: { status: string; output: string }[] } | undefined;
    for (let attempt = 0; attempt < 600 && !job; attempt += 1) {
      const { body: now } = await call("get", `/v1/projects/${id}/jobs/${body.id}`).expect(200);
      if (now.status === "passed" || now.status === "failed") job = now;
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(job?.steps.map((step) => step.status)).toEqual(["passed", "passed", "failed"]);
    expect(job?.steps[2]?.output).toContain("La vérification commence");
    expect(job?.steps[2]?.output).toContain("Stopped: The command took longer than 12000 ms");
  }, 120_000);
});

describe("the end of the executor", () => {
  it("stops the commands of the jobs that run", async () => {
    const stopping = await startApp({
      EXECUTOR_SECRET: SECRET,
      WORKSPACES_DIR: join(root, "shutdown"),
      PNPM: process.env.npm_execpath ?? "pnpm",
      CHECK_ARGS: "run check",
    });
    const service = stopping.get(WorkspacesService);
    const call = (method: "post" | "put", path: string) =>
      request(stopping.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);
    const pidFile = join(root, "shutdown.pid");
    const id = randomUUID();
    let jobId: string;
    try {
      await call("put", `/v1/projects/${id}/workspace`).send({ defaultBranch: "main" }).expect(201);
      await call("post", `/v1/projects/${id}/commits`)
        .send({
          branch: "main",
          parent: null,
          message: "Start",
          author,
          changes: [
            {
              path: "package.json",
              content: JSON.stringify({
                name: "essai",
                private: true,
                scripts: { check: "node check.mjs" },
              }),
            },
            {
              path: "check.mjs",
              content:
                'import { writeFileSync } from "node:fs";\n' +
                `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n` +
                "setTimeout(() => {}, 120_000);\n",
            },
          ],
        })
        .expect(201);
      const { body } = await call("post", `/v1/projects/${id}/jobs`)
        .send({ kind: "checks", branch: "main" })
        .expect(202);
      jobId = body.id;
      await vi.waitFor(
        async () => expect(Number(await readFile(pidFile, "utf8"))).toBeGreaterThan(0),
        {
          timeout: 90_000,
          interval: 100,
        },
      );
    } finally {
      await stopping.close();
    }
    // Its checks would run for two minutes: they are stopped with the executor.
    const pid = Number(await readFile(pidFile, "utf8"));
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
    await vi.waitFor(() => expect(service.job(id, jobId).status).toBe("failed"));
    expect(service.job(id, jobId).steps[2]?.output).toContain(
      "Stopped: The command was asked to stop",
    );
  }, 120_000);
});

// The program that finds the binary of the project's TypeScript (« TypeScript is not responding »
// on a branch installed with 7.1, whose getExePath takes the Node modules it needs).
describe("the binary of the project's TypeScript", () => {
  const run = async (lib: string) => {
    const { execFile } = await import("node:child_process");
    const { pathToFileURL } = await import("node:url");
    return new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          exePathScript(pathToFileURL(join(lib, "getExePath.js")).href),
        ],
        (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
      );
    });
  };
  const fake = async (source: string) => {
    const lib = join(root, `exe-${randomUUID()}`, "lib");
    await mkdir(lib, { recursive: true });
    await writeFile(join(lib, "getExePath.js"), source);
    return lib;
  };

  it("is found by a getExePath that takes no argument (TypeScript 7.0)", async () => {
    const lib = await fake('export default function getExePath() { return "/bin/tsc-7.0"; }\n');
    await expect(run(lib)).resolves.toBe("/bin/tsc-7.0");
  });

  it("is found by a getExePath that takes the Node modules it needs (TypeScript 7.1)", async () => {
    const lib = await fake(
      "export default function getExePath({ fs, module, path, url }) {\n" +
        '  return [typeof fs.existsSync, typeof module.createRequire, typeof path.join, typeof url.fileURLToPath].join(",");\n' +
        "}\n",
    );
    await expect(run(lib)).resolves.toBe("function,function,function,function");
  });
});
