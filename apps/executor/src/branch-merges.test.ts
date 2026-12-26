import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AppModule } from "#src/app.module";
import { configureApp } from "#src/app.setup";
import { runCommand } from "#src/command";
import { appEnv, ENV } from "#src/env";
import { repositoryDir } from "#src/repository-home";

// Comparing and merging two branches of a project (ADR 0029, step 1): what a merge request
// shows before it merges, and the merge itself, in the bare repository; and deleting a branch,
// once merged or not (K32).

const SECRET = "ab".repeat(32);
const author = { name: "Ada", email: "ada@example.com" };
const merger = { name: "Grace", email: "grace@example.com" };
const SHA = /^[0-9a-f]{40}$/;

let root: string;
let app: INestApplication;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "executor-merges-"));
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue(
      appEnv({
        LOG_LEVEL: "silent",
        ISOLATE: "off",
        EXECUTOR_SECRET: SECRET,
        WORKSPACES_DIR: join(root, "workspaces"),
        ALLOW_FILE_REMOTES: "true",
        DEV_DATABASE_URL: process.env.DEV_DATABASE_URL,
      }),
    )
    .compile();
  app = configureApp(moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true }));
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await rm(root, { recursive: true, force: true });
});

/** git as a developer runs it, outside the executor. */
async function git(cwd: string, args: string[], input?: string) {
  const { stdout } = await runCommand(
    "git",
    ["-c", "user.name=Grace", "-c", "user.email=grace@example.com", ...args],
    { cwd, timeoutMs: 60_000, ...(input === undefined ? {} : { input }) },
  );
  return stdout.toString().trim();
}

function api(method: "get" | "post" | "put", path: string) {
  return request(app.getHttpServer())[method](path).set("Authorization", `Bearer ${SECRET}`);
}

/** A project, with `main` holding `files`, and its remote when one is given. */
async function project(files: Record<string, string>, remoteUrl?: string) {
  const id = randomUUID();
  await api("put", `/v1/projects/${id}/workspace`)
    .send({ defaultBranch: "main", ...(remoteUrl ? { remote: { url: remoteUrl } } : {}) })
    .expect(201);
  if (!remoteUrl) await change(id, "main", null, files);
  return id;
}

/** The head of a branch, or null when it is not there. */
async function head(id: string, branch: string) {
  const { body } = await api("get", `/v1/projects/${id}/workspace`).expect(200);
  return (
    (body.branches as { name: string; head: string }[]).find((b) => b.name === branch)?.head ?? null
  );
}

/** A commit on a branch: each file written, or deleted with null. */
async function change(
  id: string,
  branch: string,
  parent: string | null | undefined,
  files: Record<string, string | null>,
  message = "Change",
) {
  // Read before the request is made: supertest closes the server once a request ends.
  const from = parent === undefined ? await head(id, branch) : parent;
  const { body } = await api("post", `/v1/projects/${id}/commits`)
    .send({
      branch,
      parent: from,
      message,
      author,
      changes: Object.entries(files).map(([path, content]) => ({ path, content })),
    })
    .expect(201);
  return body.commit as string;
}

async function branch(id: string, name: string, from: string) {
  await api("post", `/v1/projects/${id}/branches`).send({ name, from }).expect(201);
}

function compare(id: string, source: string, target: string) {
  return api("get", `/v1/projects/${id}/comparison`).query({ source, target });
}

/**
 * Merges `source` into `target`, the heads expected being those read now unless given: the
 * answer, which `answered` checks. Awaiting a request of supertest sends it.
 */
async function merge(
  id: string,
  source: string,
  target: string,
  expected?: { source: string; target: string | null },
) {
  const heads = expected ?? { source: await head(id, source), target: await head(id, target) };
  const response = await api("post", `/v1/projects/${id}/branch-merges`).send({
    source,
    target,
    expected: heads,
    message: `Fusion de ${source} dans ${target}`,
    author: merger,
  });
  return response;
}

/** The body of an answer, once its status is the one expected. */
function answered(response: { status: number; body: unknown }, status: number) {
  expect(response.status, JSON.stringify(response.body)).toBe(status);
  // oxlint-disable-next-line typescript/no-explicit-any -- the answers are read field by field.
  return response.body as Record<string, any>;
}

/** What git says of a commit of the project's bare repository. */
function inRepository(id: string, args: string[]) {
  return git(root, [`--git-dir=${repositoryDir(join(root, "workspaces"), id)}`, ...args]);
}

const MIGRATION = "packages/db/migrations/20261215120000_heures/migration.sql";

/** A bare repository standing for a git server, with `main` holding `files`. */
async function server(name: string, files: Record<string, string>) {
  const origin = join(root, `${name}.git`);
  const work = join(root, `${name}-work`);
  await git(root, ["init", "--bare", "--initial-branch=main", origin]);
  await git(root, ["init", "--initial-branch=main", work]);
  await git(work, ["remote", "add", "origin", origin]);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(work, path, ".."), { recursive: true });
    await writeFile(join(work, path), content);
  }
  await git(work, ["add", "-A"]);
  await git(work, ["commit", "-m", "Start"]);
  await git(work, ["push", "origin", "main"]);
  return { origin, work };
}

describe("the comparison of two branches", { timeout: 20_000 }, () => {
  it("lists what a merge would bring: the commits, the files from the common ancestor, the migrations the target lacks", async () => {
    const id = await project({
      "a.ts": "a\n",
      "b.ts": "b\n",
      "old.ts": "a file renamed later, long enough for git to see the same one\n",
    });
    await branch(id, "dev", "main");
    const first = await change(
      id,
      "dev",
      undefined,
      { "a.ts": "a, on dev\n", "c.ts": "c\n" },
      "Change a",
    );
    const second = await change(
      id,
      "dev",
      first,
      {
        "b.ts": null,
        "old.ts": null,
        "new.ts": "a file renamed later, long enough for git to see the same one\n",
        [MIGRATION]: 'ALTER TABLE "heures" DROP COLUMN "note";\n',
      },
      "Drop the notes",
    );
    // A change of main since: not in what dev brings.
    await change(id, "main", undefined, { "z.ts": "z\n" });

    const { body } = await compare(id, "dev", "main").expect(200);
    expect(body.source).toEqual({ name: "dev", head: second });
    expect(body.target).toEqual({ name: "main", head: await head(id, "main") });
    expect(body.base).toBe(await inRepository(id, ["merge-base", "dev", "main"]));
    expect(body.state).toBe("merge");
    expect(body.conflicts).toEqual([]);
    expect(body.commits.total).toBe(2);
    expect(body.commits.items).toEqual([
      {
        sha: second,
        parents: [first],
        author,
        date: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z$/),
        subject: "Drop the notes",
      },
      expect.objectContaining({ sha: first, subject: "Change a" }),
    ]);
    expect(body.files).toEqual({
      total: 5,
      items: [
        { path: "a.ts", status: "modified" },
        { path: "b.ts", status: "deleted" },
        { path: "c.ts", status: "added" },
        { path: "new.ts", status: "renamed", from: "old.ts" },
        { path: MIGRATION, status: "added" },
      ],
    });
    expect(body.migrations).toEqual([
      {
        path: MIGRATION,
        warnings: [{ kind: "drop_column", path: MIGRATION, table: "heures", column: "note" }],
      },
    ]);
  });

  it("says a fast-forward, a target already up to date, and an absent target, created by the merge", async () => {
    const id = await project({ "a.ts": "a\n", [MIGRATION]: "SELECT 1;\n" });
    await branch(id, "dev", "main");
    const ahead = await change(id, "dev", undefined, { "a.ts": "a2\n" });

    const forward = (await compare(id, "dev", "main").expect(200)).body;
    expect(forward.state).toBe("fast_forward");
    expect(forward.base).toBe(await head(id, "main"));
    expect(forward.commits.items.map((c: { sha: string }) => c.sha)).toEqual([ahead]);
    // main has the migration already.
    expect(forward.migrations).toEqual([]);

    const behind = (await compare(id, "main", "dev").expect(200)).body;
    expect(behind.state).toBe("up_to_date");
    expect(behind.commits).toEqual({ total: 0, items: [] });
    expect(behind.files).toEqual({ total: 0, items: [] });

    const absent = (await compare(id, "dev", "staging").expect(200)).body;
    expect(absent.state).toBe("absent");
    expect(absent.target).toEqual({ name: "staging", head: null });
    expect(absent.base).toBeNull();
    expect(absent.commits.total).toBe(2);
    expect(absent.files.items).toEqual([
      { path: "a.ts", status: "added" },
      { path: MIGRATION, status: "added" },
    ]);
    expect(absent.migrations).toEqual([{ path: MIGRATION, warnings: [] }]);
  });

  // Dev kept running the old text of a migration rewritten on a branch, while a Staging made new
  // later replays the new one (test of 2026-12-23, D3).
  it("flags a migration both branches have that the source rewrote or deleted, and none it only added", async () => {
    const id = await project({ "a.ts": "a\n", [MIGRATION]: "SELECT 1;\n" });
    await branch(id, "dev", "main");
    await change(id, "dev", undefined, {
      [MIGRATION]: 'DROP TABLE "orders" CASCADE;\n',
      "packages/db/migrations/20261216120000_new/migration.sql": "SELECT 2;\n",
    });
    const { body } = await compare(id, "dev", "main").expect(200);
    expect(body.migrations).toEqual([
      { path: "packages/db/migrations/20261216120000_new/migration.sql", warnings: [] },
      {
        path: MIGRATION,
        warnings: [
          { kind: "migration_rewritten", path: MIGRATION, table: "20261215120000_heures" },
        ],
      },
    ]);
    expect(body).not.toHaveProperty("rewrittenMigrations");
  });

  // An update of an extension that met a change of the person leaves the marks git puts around
  // what both changed, on its branch (#1462).
  it("lists the files the source changed that still hold conflict marks, and no other", async () => {
    const id = await project({
      "a.ts": "a\n",
      "notes.md": "<<<<<<< not a mark of git\n",
      "old.ts": "<<<<<<< Today\nx\n=======\ny\n>>>>>>> Update\n",
    });
    await branch(id, "ext", "main");
    await change(id, "ext", undefined, {
      "a.ts": "<<<<<<< Today\nmine\n=======\ntheirs\n>>>>>>> Update of Basic Auth 1.2.0\n",
      "notes.md": "<<<<<<< still not\n",
      "b.ts": "b\n",
    });
    const { body } = await compare(id, "ext", "main").expect(200);
    // `old.ts` was marked before the branch: not its change; `notes.md` has only one end.
    expect(body.marked).toEqual(["a.ts"]);
    await change(id, "ext", undefined, { "a.ts": "settled\n" });
    expect((await compare(id, "ext", "main").expect(200)).body.marked).toEqual([]);
  });

  it("names the files in conflict, and two branches with no commit in common", async () => {
    const id = await project({ "a.ts": "one\ntwo\nthree\n", "b.ts": "b\n" });
    await branch(id, "dev", "main");
    await change(id, "dev", undefined, {
      "a.ts": "one\nTWO on dev\nthree\n",
      "b.ts": "b on dev\n",
    });
    await change(id, "main", undefined, { "a.ts": "one\nTWO on main\nthree\n" });
    const conflicting = (await compare(id, "dev", "main").expect(200)).body;
    expect(conflicting.state).toBe("conflicts");
    expect(conflicting.conflicts).toEqual(["a.ts"]);

    // A branch begun from nothing: its first commit has no parent.
    await change(id, "lone", null, { "lone.ts": "lone\n" });
    const unrelated = (await compare(id, "lone", "main").expect(200)).body;
    expect(unrelated.state).toBe("unrelated");
    expect(unrelated.base).toBeNull();
    expect(unrelated.conflicts).toEqual([]);
    expect(unrelated.files.items).toEqual([
      { path: "a.ts", status: "deleted" },
      { path: "b.ts", status: "deleted" },
      { path: "lone.ts", status: "added" },
    ]);
  });

  it("keeps the first 250 commits and 1,000 files, says how many there are, and reads no migration over 2 MB", async () => {
    const id = await project({ "a.ts": "a\n" });
    const main = (await head(id, "main"))!;
    // Written by git fast-import: 1,001 files and a migration in one commit, then 250 commits.
    const blob = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
    let stream = `commit refs/heads/dev\ncommitter Grace <grace@example.com> 1765800000 +0000\n${blob("Many files")}from ${main}\n`;
    for (let i = 0; i < 1000; i++) {
      stream += `M 100644 inline many/${String(i).padStart(4, "0")}.ts\n${blob(`${i}\n`)}`;
    }
    // 2 MB and a byte, of which a migrations job would refuse to read the text.
    const big = `${"-- ".repeat((2 * 1024 * 1024) / 3)}--\n`;
    expect(Buffer.byteLength(big)).toBe(2 * 1024 * 1024 + 1);
    stream += `M 100644 inline ${MIGRATION}\n${blob(big)}`;
    for (let i = 0; i < 250; i++) {
      stream += `commit refs/heads/dev\ncommitter Grace <grace@example.com> ${1765800001 + i} +0000\n${blob(`Step ${i}`)}M 100644 inline a.ts\n${blob(`a ${i}\n`)}`;
    }
    await git(
      root,
      [`--git-dir=${repositoryDir(join(root, "workspaces"), id)}`, "fast-import", "--quiet"],
      stream,
    );

    const { body } = await compare(id, "dev", "main").expect(200);
    expect(body.commits.total).toBe(251);
    expect(body.commits.items).toHaveLength(250);
    expect(body.commits.items[0].subject).toBe("Step 249");
    expect(body.files.total).toBe(1002);
    expect(body.files.items).toHaveLength(1000);
    expect(body.migrations).toEqual([{ path: MIGRATION, warnings: [], unread: true }]);
  });

  it("says what a merge brought at the commits both were at, once both moved on (K28)", async () => {
    const id = await project({ "a.ts": "a\n" });
    await branch(id, "dev", "main");
    const before = (await head(id, "main"))!;
    const brought = await change(id, "dev", undefined, {
      "b.ts": "b\n",
      [MIGRATION]: "SELECT 1;\n",
    });
    answered(await merge(id, "dev", "main"), 201);
    await change(id, "dev", undefined, { "c.ts": "c\n" });
    expect((await compare(id, "main", "dev").expect(200)).body.state).toBe("up_to_date");

    const at = (more: Record<string, string>) =>
      api("get", `/v1/projects/${id}/comparison`).query({ source: "dev", target: "main", ...more });
    const { body } = await at({ sourceCommit: brought, targetCommit: before }).expect(200);
    expect(body).toMatchObject({
      source: { name: "dev", head: brought },
      target: { name: "main", head: before },
      state: "fast_forward",
      commits: { total: 1, items: [{ sha: brought }] },
      files: { total: 2, items: [{ path: "b.ts" }, { path: MIGRATION }] },
      migrations: [{ path: MIGRATION }],
    });

    // Into a target that was absent: all of the source.
    const created = (await at({ sourceCommit: brought }).expect(200)).body;
    expect(created).toMatchObject({
      target: { name: "main", head: null },
      state: "absent",
      files: { total: 3 },
    });

    // A commit the repository lost, what is no commit, and a target's alone.
    await at({ sourceCommit: "e".repeat(40), targetCommit: before }).expect(404);
    const tree = await inRepository(id, ["rev-parse", "main^{tree}"]);
    await at({ sourceCommit: tree, targetCommit: before }).expect(404);
    await at({ sourceCommit: "HEAD" }).expect(400);
    await at({ targetCommit: before }).expect(400);
  });

  it("refuses a branch compared with itself, and an absent source", async () => {
    const id = await project({ "a.ts": "a\n" });
    await compare(id, "main", "main").expect(400);
    const { body } = await compare(id, "nope", "main").expect(404);
    expect(body.title).toContain("nope");
    await compare(id, "-main", "main").expect(400);
  });
});

describe("the merge of two branches", { timeout: 20_000 }, () => {
  it("fast-forwards the target, with no commit of its own", async () => {
    const id = await project({ "a.ts": "a\n" });
    await branch(id, "dev", "main");
    const ahead = await change(id, "dev", undefined, { "a.ts": "a2\n" });
    const main = await head(id, "main");

    const body = answered(await merge(id, "dev", "main"), 201);
    expect(body).toEqual({
      target: "main",
      method: "fast_forward",
      commit: ahead,
      previous: main,
      pushed: false,
    });
    expect(await head(id, "main")).toBe(ahead);
  });

  it("makes a merge commit by the person who merges when the target moved, with both changes", async () => {
    const id = await project({ "a.ts": "a\n", "b.ts": "b\n" });
    await branch(id, "dev", "main");
    const devHead = await change(id, "dev", undefined, { "a.ts": "a on dev\n" });
    const mainHead = await change(id, "main", undefined, { "b.ts": "b on main\n" });

    const body = answered(await merge(id, "dev", "main"), 201);
    expect(body).toEqual({
      target: "main",
      method: "merge_commit",
      commit: expect.stringMatching(SHA),
      previous: mainHead,
      pushed: false,
    });
    expect(await head(id, "main")).toBe(body.commit);
    expect(
      await inRepository(id, ["log", "-1", "--format=%P%n%an <%ae>%n%cn%n%B", body.commit]),
    ).toBe(`${mainHead} ${devHead}\nGrace <grace@example.com>\nGrace\nFusion de dev dans main`);
    expect(await inRepository(id, ["show", `${body.commit}:a.ts`])).toBe("a on dev");
    expect(await inRepository(id, ["show", `${body.commit}:b.ts`])).toBe("b on main");
    // dev is untouched; merging main back is now a fast-forward.
    expect(await head(id, "dev")).toBe(devHead);
    expect((await compare(id, "main", "dev").expect(200)).body.state).toBe("fast_forward");
  });

  it("creates an absent target at the source's commit", async () => {
    const id = await project({ "a.ts": "a\n" });
    const main = await head(id, "main");
    const body = answered(await merge(id, "main", "staging", { source: main!, target: null }), 201);
    expect(body).toEqual({
      target: "staging",
      method: "created",
      commit: main,
      previous: null,
      pushed: false,
    });
    expect(await head(id, "staging")).toBe(main);
  });

  it("refuses a conflict, naming its files, and writes nothing", async () => {
    const id = await project({ "a.ts": "one\ntwo\n", "b.ts": "b\n" });
    await branch(id, "dev", "main");
    await change(id, "dev", undefined, { "a.ts": "one\ndev\n", "b.ts": "dev\n" });
    const mainHead = await change(id, "main", undefined, {
      "a.ts": "one\nmain\n",
      "b.ts": "main\n",
    });

    const body = answered(await merge(id, "dev", "main"), 409);
    expect(body).toMatchObject({ code: "merge_conflict", paths: ["a.ts", "b.ts"] });
    expect(await head(id, "main")).toBe(mainHead);
  });

  it("refuses when a branch moved since it was read, and lets one of two merges at once through", async () => {
    const id = await project({ "a.ts": "a\n", "b.ts": "b\n" });
    await branch(id, "dev", "main");
    const read = { source: (await head(id, "dev"))!, target: await head(id, "main") };
    const devHead = await change(id, "dev", undefined, { "a.ts": "a2\n" });

    // The source moved after the page read it: what it showed is not what would merge.
    expect(answered(await merge(id, "dev", "main", read), 409).code).toBe("branch_moved");
    const mainHead = await change(id, "main", undefined, { "b.ts": "b2\n" });
    expect(
      answered(await merge(id, "dev", "main", { source: devHead, target: read.target }), 409).code,
    ).toBe("branch_moved");

    const expected = { source: devHead, target: mainHead };
    const answers = await Promise.all([
      merge(id, "dev", "main", expected),
      merge(id, "dev", "main", expected),
    ]);
    expect(answers.map((answer) => answer.status).sort((a, b) => a - b)).toEqual([201, 409]);
    expect(answers.find((answer) => answer.status === 409)!.body.code).toBe("branch_moved");
  });

  it("refuses a merge with nothing to bring, a branch into itself, an absent source, and two unrelated histories", async () => {
    const id = await project({ "a.ts": "a\n" });
    await branch(id, "dev", "main");
    await change(id, "dev", undefined, { "a.ts": "a2\n" });
    expect(answered(await merge(id, "main", "dev"), 409).code).toBe("up_to_date");
    answered(await merge(id, "main", "main"), 400);
    const main = (await head(id, "main"))!;
    answered(await merge(id, "nope", "main", { source: main, target: main }), 404);
    await change(id, "lone", null, { "lone.ts": "lone\n" });
    expect(answered(await merge(id, "lone", "main"), 409).code).toBe("unrelated_histories");
    expect(await head(id, "main")).toBe(main);
  });
});

describe("the merge of two branches of a project with a remote", { timeout: 20_000 }, () => {
  it("pushes the target it moved, and a target it created", async () => {
    const { origin } = await server(`pushed-${randomUUID()}`, { "a.ts": "a\n", "b.ts": "b\n" });
    const id = await project({}, origin);
    await branch(id, "dev", "main");
    await change(id, "dev", undefined, { "a.ts": "a on dev\n" });
    await change(id, "main", undefined, { "b.ts": "b on main\n" });

    const merged = answered(await merge(id, "dev", "main"), 201);
    expect(merged).toMatchObject({ method: "merge_commit", pushed: true });
    expect(await git(root, [`--git-dir=${origin}`, "rev-parse", "main"])).toBe(merged.commit);

    const main = (await head(id, "main"))!;
    const created = answered(
      await merge(id, "main", "staging", { source: main, target: null }),
      201,
    );
    expect(created).toMatchObject({ method: "created", pushed: true });
    expect(await git(root, [`--git-dir=${origin}`, "rev-parse", "staging"])).toBe(main);
  });

  it("puts the target back when the server refuses the push, and says why", async () => {
    const { origin } = await server(`refused-${randomUUID()}`, { "a.ts": "a\n" });
    const id = await project({}, origin);
    await branch(id, "dev", "main");
    await change(id, "dev", undefined, { "a.ts": "a on dev\n" });
    const main = await head(id, "main");
    // A protected branch, as a host would refuse it: a hook of the server.
    await writeFile(
      join(origin, "hooks", "pre-receive"),
      "#!/bin/sh\necho 'La branche main est protégée' >&2\nexit 1\n",
      { mode: 0o755 },
    );

    const body = answered(await merge(id, "dev", "main"), 502);
    expect(body.reason).toBe("refused");
    expect(body.title).toContain("La branche main est protégée");
    expect(body.title).toContain("pre-receive hook declined");
    expect(await head(id, "main")).toBe(main);
    expect(await git(root, [`--git-dir=${origin}`, "rev-parse", "main"])).toBe(main);

    // A commit the server turns down is said so too, and not taken for a branch that moved.
    const committed = await api("post", `/v1/projects/${id}/commits`).send({
      branch: "main",
      parent: main,
      message: "Change",
      author,
      changes: [{ path: "a.ts", content: "a on main\n" }],
    });
    expect(answered(committed, 502)).toMatchObject({ reason: "refused" });
    expect(await head(id, "main")).toBe(main);
  });

  it("puts the target back when the server's branch moved, which a fetch then brings", async () => {
    const { origin, work } = await server(`moved-${randomUUID()}`, {
      "a.ts": "a\n",
      "b.ts": "b\n",
    });
    const id = await project({}, origin);
    await branch(id, "dev", "main");
    await change(id, "dev", undefined, { "a.ts": "a on dev\n" });
    const main = await head(id, "main");
    // Someone pushed to the server's main meanwhile.
    await writeFile(join(work, "b.ts"), "b from elsewhere\n");
    await git(work, ["commit", "-am", "Elsewhere"]);
    await git(work, ["push", "origin", "main"]);

    expect(answered(await merge(id, "dev", "main"), 409).code).toBe("remote_moved");
    expect(await head(id, "main")).toBe(main);
    await api("post", `/v1/projects/${id}/fetch`).send({}).expect(200);
    const fetched = await head(id, "main");
    expect(fetched).not.toBe(main);
    expect(answered(await merge(id, "dev", "main"), 201)).toMatchObject({
      method: "merge_commit",
      previous: fetched,
      pushed: true,
    });
  });
});

describe("the deletion of a branch (K32)", { timeout: 20_000 }, () => {
  /** Deletes a branch at the head expected, the one it has now unless given. */
  async function remove(id: string, name: string, more: object = {}) {
    const expected = await head(id, name);
    const response = await api("post", `/v1/projects/${id}/branch-deletions`).send({
      name,
      expected,
      ...more,
    });
    return response;
  }

  const own = (id: string, name: string) =>
    api("get", `/v1/projects/${id}/own-commits`).query({ branch: name });

  it("deletes a merged branch, whose commits the target keeps", async () => {
    const id = await project({ "a.ts": "a\n" });
    await branch(id, "feature/note", "main");
    const commit = await change(id, "feature/note", undefined, { "b.ts": "b\n" });
    answered(await merge(id, "feature/note", "main"), 201);

    const { body } = await own(id, "feature/note").expect(200);
    expect(body).toEqual({ branch: "feature/note", head: commit, total: 0, items: [] });
    expect(answered(await remove(id, "feature/note"), 200)).toEqual({
      name: "feature/note",
      head: commit,
      pushed: false,
    });
    expect(await head(id, "feature/note")).toBeNull();
    expect(await head(id, "main")).toBe(commit);
  });

  it("lists the commits no other branch has, and deletes such a branch only when told so", async () => {
    const id = await project({ "a.ts": "a\n" });
    await branch(id, "essai", "main");
    const first = await change(id, "essai", undefined, { "b.ts": "b\n" }, "First try");
    await branch(id, "suite", "essai");
    const second = await change(id, "essai", undefined, { "c.ts": "c\n" }, "Second try");

    // `suite` has the first: only the second would be lost.
    const { body } = await own(id, "essai").expect(200);
    expect(body).toMatchObject({ head: second, total: 1 });
    expect(body.items).toEqual([expect.objectContaining({ sha: second, subject: "Second try" })]);

    expect(answered(await remove(id, "essai"), 409).code).toBe("branch_not_merged");
    expect(await head(id, "essai")).toBe(second);
    answered(await remove(id, "essai", { unmerged: true }), 200);
    expect(await head(id, "essai")).toBeNull();
    expect(await head(id, "suite")).toBe(first);
  });

  it("refuses the default branch, a branch that moved since it was read, and one that is not there", async () => {
    const id = await project({ "a.ts": "a\n" });
    await branch(id, "essai", "main");
    const before = await head(id, "essai");
    expect(answered(await remove(id, "main"), 409).code).toBe("default_branch");

    const after = await change(id, "essai", undefined, { "b.ts": "b\n" });
    expect(
      answered(await remove(id, "essai", { expected: before, unmerged: true }), 409).code,
    ).toBe("branch_moved");
    expect(await head(id, "essai")).toBe(after);

    answered(await remove(id, "absente", { expected: after }), 404);
    await own(id, "absente").expect(404);
    answered(await remove(id, "../main", { expected: after }), 400);
  });

  it("removes the folders its checks ran in, those of another branch kept", async () => {
    const id = await project({ "a.ts": "a\n" });
    await branch(id, "feature/note", "main");
    const home = join(root, "workspaces", id);
    const its = ["work/feature~note", "work-drafts/feature~note"];
    for (const folder of [...its, "work/main"]) {
      await mkdir(join(home, folder, "node_modules"), { recursive: true });
      await writeFile(join(home, `${folder}~.index`), "");
    }

    answered(await remove(id, "feature/note"), 200);
    await vi.waitFor(async () =>
      expect([
        ...(await readdir(join(home, "work"))),
        ...(await readdir(join(home, "work-drafts"))),
      ]).toEqual(["main", "main~.index"]),
    );
  });

  it("deletes it on the server first, and keeps it when the server refuses or has it elsewhere", async () => {
    const { origin, work } = await server(`deleted-${randomUUID()}`, { "a.ts": "a\n" });
    const at = (name: string) =>
      git(root, [
        `--git-dir=${origin}`,
        "for-each-ref",
        "--format=%(objectname)",
        `refs/heads/${name}`,
      ]);
    const id = await project({}, origin);
    await branch(id, "fini", "main");
    await branch(id, "garde", "main");
    await branch(id, "bouge", "main");

    expect(answered(await remove(id, "fini"), 200).pushed).toBe(true);
    expect(await at("fini")).toBe("");
    // A fetch does not bring it back.
    await api("post", `/v1/projects/${id}/fetch`).send({}).expect(200);
    expect(await head(id, "fini")).toBeNull();

    // A commit pushed there since the tool read it: never lost.
    await git(work, ["fetch", "origin"]);
    await git(work, ["switch", "bouge"]);
    await writeFile(join(work, "b.ts"), "b\n");
    await git(work, ["add", "-A"]);
    await git(work, ["commit", "-m", "Meanwhile"]);
    await git(work, ["push", "origin", "bouge"]);
    expect(answered(await remove(id, "bouge"), 409).code).toBe("remote_moved");
    expect(await head(id, "bouge")).not.toBeNull();
    expect(await at("bouge")).toBe(await git(work, ["rev-parse", "HEAD"]));

    await git(root, [`--git-dir=${origin}`, "config", "receive.denyDeletes", "true"]);
    const refused = answered(await remove(id, "garde"), 502);
    expect(refused.reason).toBe("refused");
    expect(await head(id, "garde")).not.toBeNull();
    expect(await at("garde")).toBe(await head(id, "garde"));
  });
});

describe("the migrations a merge would leave (K29)", { timeout: 30_000 }, () => {
  const migration = (name: string, column: string) => ({
    [`packages/db/migrations/${name}/migration.sql`]: `ALTER TABLE "customers" ADD COLUMN "${column}" text;`,
  });
  const check = (id: string, source: string, target: string) =>
    api("get", `/v1/projects/${id}/migration-check`).query({ source, target });

  it("says the migration of one branch that fails after the other's, and passes once it is rewritten", async () => {
    const id = await project({
      "packages/db/migrations/20261201080000_init/migration.sql":
        'CREATE TABLE "customers" ("id" integer PRIMARY KEY);',
    });
    await branch(id, "a", "main");
    await branch(id, "b", "main");
    await change(id, "a", undefined, migration("20261202080000_a", "note"));
    await change(id, "b", undefined, migration("20261203080000_b", "note"));
    const { body: alone } = await check(id, "a", "main").expect(200);
    expect(alone).toEqual({ state: "passed" });
    answered(await merge(id, "a", "main"), 201);

    const { body: failed } = await check(id, "b", "main").expect(200);
    expect(failed).toEqual({
      state: "failed",
      on: "target",
      path: "packages/db/migrations/20261203080000_b/migration.sql",
      message: 'column "note" of relation "customers" already exists',
    });

    await change(id, "b", undefined, migration("20261203080000_b", "phone"));
    expect((await check(id, "b", "main").expect(200)).body).toEqual({ state: "passed" });
    // Into a branch that is not there, all of them; and none when the target has them.
    expect((await check(id, "b", "staging").expect(200)).body).toEqual({ state: "passed" });
    await branch(id, "copie", "main");
    expect((await check(id, "copie", "main").expect(200)).body).toEqual({ state: "none" });
  });

  it("refuses an absent source, and two branches that never merge", async () => {
    const id = await project({ "a.ts": "a\n" });
    await check(id, "absente", "main").expect(404);
    await change(id, "ailleurs", null, { "b.ts": "b\n" });
    expect((await check(id, "ailleurs", "main").expect(409)).body.code).toBe("unrelated_histories");
  });
});

describe("the resolution of conflicts (K27)", { timeout: 20_000 }, () => {
  const REVISION = expect.stringMatching(/^(?:(?:[0-9a-f]{12}|-)(?:\.|$)){3}/);
  const conflicts = (id: string, source: string, target: string) =>
    api("get", `/v1/projects/${id}/conflicts`).query({ source, target });
  const conflict = (id: string, source: string, target: string, path: string) =>
    api("get", `/v1/projects/${id}/conflicts/file`).query({ source, target, path });
  const resolve = async (
    id: string,
    source: string,
    target: string,
    files: Record<string, unknown>[],
    expected?: { source: string; target: string },
  ) => {
    const heads = expected ?? { source: await head(id, source), target: await head(id, target) };
    const response = await api("post", `/v1/projects/${id}/conflict-resolutions`).send({
      source,
      target,
      expected: heads,
      files,
      message: `Merge branch '${target}' into ${source}`,
      author: merger,
    });
    return response;
  };

  /** `dev` and `main`, each changing the same files, and one of its own. */
  async function apart() {
    const id = await project({
      "a.ts": "one\ntwo\nthree\n",
      "gone.ts": "kept here\n",
      "lost.ts": "kept there\n",
      "same.ts": "same\n",
    });
    await branch(id, "dev", "main");
    const dev = await change(id, "dev", undefined, {
      "a.ts": "one\ntwo, on dev\nthree\n",
      "gone.ts": "kept here, on dev\n",
      "lost.ts": null,
      "new.ts": "of dev\n",
      "dev.ts": "dev alone\n",
    });
    const main = await change(id, "main", undefined, {
      "a.ts": "one\ntwo, on main\nthree\n",
      "gone.ts": null,
      "lost.ts": "kept there, on main\n",
      "new.ts": "of main\n",
      "main.ts": "main alone\n",
    });
    return { id, dev, main };
  }

  it("gives the files in conflict, what each branch made of them, and both texts", async () => {
    const { id, dev, main } = await apart();
    const { body } = await conflicts(id, "dev", "main").expect(200);
    expect(body).toEqual({
      source: { name: "dev", head: dev },
      target: { name: "main", head: main },
      files: [
        {
          path: "a.ts",
          base: "text",
          source: "text",
          target: "text",
          settles: true,
          revision: REVISION,
        },
        {
          path: "gone.ts",
          base: "text",
          source: "text",
          target: "absent",
          settles: true,
          revision: REVISION,
        },
        {
          path: "lost.ts",
          base: "text",
          source: "absent",
          target: "text",
          settles: true,
          revision: REVISION,
        },
        {
          path: "new.ts",
          base: "absent",
          source: "text",
          target: "text",
          settles: true,
          revision: REVISION,
        },
      ],
    });

    expect((await conflict(id, "dev", "main", "a.ts").expect(200)).body).toEqual({
      path: "a.ts",
      base: "one\ntwo\nthree\n",
      source: "one\ntwo, on dev\nthree\n",
      target: "one\ntwo, on main\nthree\n",
      merged: "one\n<<<<<<< dev\ntwo, on dev\n=======\ntwo, on main\n>>>>>>> main\nthree\n",
    });
    expect((await conflict(id, "dev", "main", "gone.ts").expect(200)).body).toEqual({
      path: "gone.ts",
      base: "kept here\n",
      source: "kept here, on dev\n",
      target: null,
      merged: null,
    });
    expect((await conflict(id, "dev", "main", "new.ts").expect(200)).body.merged).toContain(
      "<<<<<<< dev\nof dev\n=======\nof main\n>>>>>>> main\n",
    );
    // No conflict there, or none at all.
    await conflict(id, "dev", "main", "same.ts").expect(404);
    await branch(id, "copie", "main");
    expect((await conflicts(id, "copie", "main").expect(200)).body.files).toEqual([]);
  });

  it("makes a merge commit of the target on the source, with each file as chosen; the request then goes forward", async () => {
    const { id, dev, main } = await apart();
    const body = answered(
      await resolve(id, "dev", "main", [
        { path: "a.ts", content: "one\ntwo, on both\nthree\n" },
        { path: "gone.ts", keep: "source" },
        { path: "lost.ts", keep: "source" },
        { path: "new.ts", keep: "target" },
      ]),
      201,
    );
    expect(body).toEqual({
      branch: "dev",
      commit: expect.stringMatching(SHA),
      previous: dev,
      pushed: false,
    });
    expect(await head(id, "dev")).toBe(body.commit);
    expect(await head(id, "main")).toBe(main);
    expect(await inRepository(id, ["log", "-1", "--format=%P|%an|%s", "dev"])).toBe(
      `${dev} ${main}|Grace|Merge branch 'main' into dev`,
    );
    const text = (path: string) => inRepository(id, ["show", `dev:${path}`]);
    expect(await text("a.ts")).toBe("one\ntwo, on both\nthree");
    expect(await text("gone.ts")).toBe("kept here, on dev");
    expect(await text("new.ts")).toBe("of main");
    expect((await inRepository(id, ["ls-tree", "--name-only", "dev"])).split("\n")).toEqual([
      "a.ts",
      "dev.ts",
      "gone.ts",
      "main.ts",
      "new.ts",
      "same.ts",
    ]);
    expect((await compare(id, "dev", "main").expect(200)).body.state).toBe("fast_forward");
  });

  it("refuses a file left in conflict, one that is in none, a branch that moved and a merge with none", async () => {
    const { id, dev, main } = await apart();
    const all = [
      { path: "a.ts", keep: "source" },
      { path: "gone.ts", keep: "target" },
      { path: "lost.ts", keep: "target" },
      { path: "new.ts", keep: "source" },
    ];
    const left = answered(await resolve(id, "dev", "main", all.slice(1)), 409);
    expect(left).toMatchObject({ code: "merge_conflict", paths: ["a.ts"] });
    answered(await resolve(id, "dev", "main", [...all, { path: "same.ts", keep: "source" }]), 400);
    answered(await resolve(id, "dev", "main", [...all, all[0]!]), 400);
    answered(await resolve(id, "dev", "main", [{ path: "a.ts" }, ...all.slice(1)]), 400);

    const moved = await change(id, "main", undefined, { "z.ts": "z\n" });
    expect(
      answered(await resolve(id, "dev", "main", all, { source: dev, target: main }), 409),
    ).toEqual(expect.objectContaining({ code: "branch_moved" }));
    expect(await head(id, "dev")).toBe(dev);
    const body = answered(
      await resolve(id, "dev", "main", all, { source: dev, target: moved }),
      201,
    );
    expect(
      (await inRepository(id, ["ls-tree", "--name-only", body.commit])).split("\n"),
    ).not.toContain("gone.ts");
    // Nothing in conflict any more: there is nothing to settle.
    expect(answered(await resolve(id, "dev", "main", []), 409).code).toBe("up_to_date");
  });

  it("keeps a binary file of either branch, and says the conflicts that are not of one file", async () => {
    const id = await project({ "logo.bin": "\0start", "guide.md": "guide\n" });
    await branch(id, "dev", "main");
    await change(id, "dev", undefined, {
      "logo.bin": "\0dev",
      "guide.md": null,
      "guide.md/a": "a\n",
    });
    await change(id, "main", undefined, { "logo.bin": "\0main", "guide.md": "guide, on main\n" });
    const { body } = await conflicts(id, "dev", "main").expect(200);
    expect(body.files).toContainEqual({
      path: "logo.bin",
      base: "binary",
      source: "binary",
      target: "binary",
      settles: true,
      revision: REVISION,
    });
    const folder = (body.files as { path: string; settles: boolean }[]).find(
      (file) => file.path !== "logo.bin",
    );
    expect(folder).toMatchObject({ settles: false });
    expect((await conflict(id, "dev", "main", "logo.bin").expect(200)).body).toEqual({
      path: "logo.bin",
      base: null,
      source: null,
      target: null,
      merged: null,
    });
    const refused = answered(
      await resolve(id, "dev", "main", [
        { path: "logo.bin", keep: "target" },
        { path: folder!.path, keep: "source" },
      ]),
      409,
    );
    expect(refused).toMatchObject({ code: "merge_conflict", paths: [folder!.path] });

    const other = await project({ "logo.bin": "\0start" });
    await branch(other, "dev", "main");
    await change(other, "dev", undefined, { "logo.bin": "\0dev" });
    await change(other, "main", undefined, { "logo.bin": "\0main" });
    answered(await resolve(other, "dev", "main", [{ path: "logo.bin", keep: "target" }]), 201);
    expect(await inRepository(other, ["rev-parse", "dev:logo.bin"])).toBe(
      await inRepository(other, ["rev-parse", "main:logo.bin"]),
    );
  });

  it("pushes the source, which stays where it is when the remote refuses", async () => {
    const { origin, work } = await server("conflits", { "a.ts": "a\n" });
    await git(work, ["switch", "-c", "dev"]);
    await writeFile(join(work, "a.ts"), "a, on dev\n");
    await git(work, ["commit", "-am", "Dev"]);
    await git(work, ["push", "origin", "dev"]);
    await git(work, ["switch", "main"]);
    await writeFile(join(work, "a.ts"), "a, on main\n");
    await git(work, ["commit", "-am", "Main"]);
    await git(work, ["push", "origin", "main"]);
    const id = await project({}, origin);

    // The remote moves on its side: its history wins.
    await git(work, ["switch", "dev"]);
    await writeFile(join(work, "b.ts"), "b\n");
    await git(work, ["add", "-A"]);
    await git(work, ["commit", "-m", "More"]);
    await git(work, ["push", "origin", "dev"]);
    const before = await head(id, "dev");
    const files = [{ path: "a.ts", keep: "source" }];
    expect(answered(await resolve(id, "dev", "main", files), 409).code).toBe("remote_moved");
    expect(await head(id, "dev")).toBe(before);

    await api("post", `/v1/projects/${id}/fetch`).send({}).expect(200);
    const body = answered(await resolve(id, "dev", "main", files), 201);
    expect(await git(root, [`--git-dir=${origin}`, "rev-parse", "dev"])).toBe(body.commit);
  });
});
