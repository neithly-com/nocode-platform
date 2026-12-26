import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { type Api, createApi } from "#src/api";
import { checkDrafts } from "#src/files";
import { createServer } from "#src/server";

const P = "11111111-1111-4111-8111-111111111111";
const HEAD = "a".repeat(40);
const SHA = "b".repeat(40);
const REPO = `/projects/${P}/repository`;

interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const addressOf = (input: Parameters<typeof fetch>[0]) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

/** The server over a fake API: `routes` answers "METHOD /path" and the calls are recorded. */
async function connect(routes: Record<string, (seen: Seen) => Response>, writes = true) {
  const seen: Seen[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(addressOf(input));
    const call: Seen = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    seen.push(call);
    const route =
      routes[`${call.method} ${call.path}`] ??
      // The checks a commit or a merge waits for pass unless a test says otherwise.
      (call.method === "POST" && call.path === `${REPO}/checks`
        ? () => json({ id: "j0", status: "passed", steps: [] })
        : undefined);
    return route ? route(call) : json({ message: "No such route" }, 404);
  };
  const server = createServer(createApi({ url: "http://t.test", key: "nck_s" }, fetchImpl), {
    writes,
  });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, seen };
}

const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as { text: string }[])[0]!.text;

const repository = () =>
  json({ workspace: { defaultBranch: "main", branches: [{ name: "feature/x", head: HEAD }] } });

describe("the code tools", () => {
  it("offers the reading ones always, the writing ones only when allowed", async () => {
    const names = async (writes: boolean) =>
      (await (await connect({}, writes)).client.listTools()).tools.map((tool) => tool.name);
    const without = await names(false);
    const withWrites = await names(true);
    expect(without).toEqual(
      expect.arrayContaining(["list_branches", "list_files", "read_file", "read_index"]),
    );
    expect(without).not.toContain("write_file");
    expect(without).not.toContain("commit_changes");
    expect(withWrites).toEqual(
      expect.arrayContaining([
        "write_file",
        "move_file",
        "delete_file",
        "commit_changes",
        "create_branch",
        "merge_branches",
      ]),
    );
  });

  it("reads the draft of a file before its committed text", async () => {
    const { client } = await connect({
      [`GET ${REPO}/drafts/file`]: () =>
        json({ content: "draft text", encoding: "utf-8", updatedAt: "t" }),
    });
    const result = await client.callTool({
      name: "read_file",
      arguments: { projectId: P, branch: "main", path: "a.txt" },
    });
    expect(JSON.parse(textOf(result))).toMatchObject({ from: "draft", content: "draft text" });
  });

  it("falls back to the committed text when there is no draft", async () => {
    const { client } = await connect({
      [`GET ${REPO}/file`]: () =>
        json({ content: "committed", encoding: "utf-8", commit: HEAD, sha: SHA }),
    });
    const result = await client.callTool({
      name: "read_file",
      arguments: { projectId: P, branch: "main", path: "a.txt" },
    });
    expect(JSON.parse(textOf(result))).toMatchObject({ from: "commit", content: "committed" });
  });

  it("refuses a path that leaves the repository, before any call", async () => {
    const { client, seen } = await connect({});
    const result = await client.callTool({
      name: "read_file",
      arguments: { projectId: P, branch: "main", path: "../etc/passwd" },
    });
    expect(result.isError).toBe(true);
    expect(seen).toHaveLength(0);
  });

  it("writes a new file as a draft from the head of its branch, with no base blob", async () => {
    const { client, seen } = await connect({
      [`GET ${REPO}`]: repository,
      [`PUT ${REPO}/drafts`]: () => json({}),
    });
    const result = await client.callTool({
      name: "write_file",
      arguments: { projectId: P, branch: "feature/x", path: "notes/a.md", content: "# hi" },
    });
    expect(JSON.parse(textOf(result))).toMatchObject({ saved: true, problems: [] });
    const put = seen.find((call) => call.method === "PUT")!;
    expect(put.body).toEqual({
      branch: "feature/x",
      path: "notes/a.md",
      content: "# hi",
      encoding: "utf-8",
      base: HEAD,
      baseSha: null,
    });
  });

  it("writes over an existing file and its draft, from what was read", async () => {
    const { client, seen } = await connect({
      [`GET ${REPO}`]: repository,
      [`GET ${REPO}/file`]: () =>
        json({ content: "old", encoding: "utf-8", commit: HEAD, sha: SHA }),
      [`GET ${REPO}/drafts/file`]: () =>
        json({ content: "older", encoding: "utf-8", updatedAt: "2026-12-20T10:00:00Z" }),
      [`PUT ${REPO}/drafts`]: () => json({}),
    });
    await client.callTool({
      name: "write_file",
      arguments: { projectId: P, branch: "feature/x", path: "a.md", content: "new" },
    });
    expect(seen.find((call) => call.method === "PUT")!.body).toMatchObject({
      baseSha: SHA,
      previous: "2026-12-20T10:00:00Z",
    });
  });

  it("formats TypeScript first, and gives the exact problems of the editor's checks", async () => {
    const source = `import { step, Workflow } from "@repo/workflow";

@Workflow({ slug: "a", version: 1, trigger: { type: "event", event: "x.y" } })
export class AWorkflow {
  async run() {
    const now = Date.now();
    await step("one", async () => now);
  }
}
`;
    const { client, seen } = await connect({
      [`GET ${REPO}`]: repository,
      [`POST ${REPO}/format`]: (call) =>
        json({ content: (call.body as { content: string }).content }),
      [`PUT ${REPO}/drafts`]: () => json({}),
    });
    const result = await client.callTool({
      name: "write_file",
      arguments: {
        projectId: P,
        branch: "feature/x",
        path: "apps/api/src/a/a.workflow.ts",
        content: source,
      },
    });
    const answer = JSON.parse(textOf(result)) as { problems: { code: string; message: string }[] };
    expect(answer.problems).toHaveLength(1);
    expect(answer.problems[0]).toMatchObject({ code: "effect-outside-step" });
    expect(answer.problems[0]!.message).toContain("Date.now()");
    expect(seen.map((call) => call.method)).toEqual(["POST", "GET", "GET", "GET", "PUT"]);
  });

  it("saves nothing and says why when the formatter cannot parse the code", async () => {
    const { client, seen } = await connect({
      [`POST ${REPO}/format`]: () =>
        json({ message: "The code cannot be formatted: Unexpected token" }, 400),
    });
    const result = await client.callTool({
      name: "write_file",
      arguments: { projectId: P, branch: "feature/x", path: "a.ts", content: "const = ;" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Unexpected token");
    expect(seen.some((call) => call.method === "PUT")).toBe(false);
  });

  it("tells a protected branch refusal as the API says it", async () => {
    const { client } = await connect({
      [`GET ${REPO}`]: repository,
      [`PUT ${REPO}/drafts`]: () => json({ message: "This branch is protected" }, 409),
    });
    const result = await client.callTool({
      name: "write_file",
      arguments: { projectId: P, branch: "feature/x", path: "a.md", content: "x" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("The tool answered 409: This branch is protected");
  });

  it("commits all the drafts with the account as the author", async () => {
    const { client, seen } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET ${REPO}/drafts`]: () => json({ drafts: [{ path: "a.md" }, { path: "b.md" }] }),
      [`POST ${REPO}/commits`]: () => json({ commit: HEAD }),
    });
    await client.callTool({
      name: "commit_changes",
      arguments: { projectId: P, branch: "feature/x", message: "feat: notes" },
    });
    expect(seen.find((call) => call.path.endsWith("/commits"))!.body).toEqual({
      branch: "feature/x",
      message: "feat: notes",
      author: { name: "Ada", email: "ada@test.dev" },
      paths: ["a.md", "b.md"],
    });
  });

  it("does not commit nothing", async () => {
    const { client } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET ${REPO}/drafts`]: () => json({ drafts: [] }),
    });
    const result = await client.callTool({
      name: "commit_changes",
      arguments: { projectId: P, branch: "feature/x", message: "x" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("no draft to commit");
  });

  it("merges with the heads it just compared, as the guard of the merge wants", async () => {
    const { client, seen } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET /projects/${P}/branch-merges/comparison`]: () =>
        json({ source: { head: HEAD }, target: { head: SHA }, files: { total: 0, items: [] } }),
      [`POST /projects/${P}/branch-merges`]: () => json({ commit: HEAD, method: "merge_commit" }),
    });
    await client.callTool({
      name: "merge_branches",
      arguments: { projectId: P, source: "feature/x", target: "main" },
    });
    const post = seen.find((call) => call.path === `/projects/${P}/branch-merges`)!;
    expect(post.query).toEqual({ source: "feature/x", target: "main" });
    expect(post.body).toMatchObject({ expected: { source: HEAD, target: SHA } });
  });

  it("refuses to write an environment file, and allows .env.example", async () => {
    const { client, seen } = await connect({
      [`GET ${REPO}`]: repository,
      [`GET ${REPO}/file`]: () => json({ message: "No such file" }, 404),
      [`PUT ${REPO}/drafts`]: () => json({}),
    });
    for (const file of [".env", "apps/api/.env", "apps/api/.env.production"]) {
      const result = await client.callTool({
        name: "write_file",
        arguments: { projectId: P, branch: "feature/x", path: file, content: "SECRET=1" },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("environment file");
    }
    const moved = await client.callTool({
      name: "move_file",
      arguments: { projectId: P, branch: "feature/x", from: "a.txt", to: "apps/api/.env" },
    });
    expect(moved.isError).toBe(true);
    expect(seen.some((call) => call.method === "PUT" || call.path.endsWith("/move"))).toBe(false);
    const example = await client.callTool({
      name: "write_file",
      arguments: {
        projectId: P,
        branch: "feature/x",
        path: "apps/api/.env.example",
        content: "A=",
      },
    });
    expect(example.isError).not.toBe(true);
  });

  it("takes a deleted workflow out of the files that import it, in the same deletion", async () => {
    const workflow = "export class ShipWorkflow {}\n";
    const module = `import { Module } from "@nestjs/common";

import { ShipWorkflow } from "#src/orders/ship.workflow";

@Module({ providers: [ShipWorkflow] })
export class AppModule {}
`;
    const { client, seen } = await connect({
      [`GET ${REPO}/drafts/file`]: () => json({ message: "none" }, 404),
      [`GET ${REPO}/file`]: (call) =>
        json({
          content: call.query.path === "apps/api/src/app.module.ts" ? module : workflow,
          encoding: "utf-8",
          commit: HEAD,
          sha: SHA,
        }),
      [`POST ${REPO}/search`]: () => json({ files: [{ path: "apps/api/src/app.module.ts" }] }),
      [`POST ${REPO}/format`]: (call) =>
        json({ content: (call.body as { content: string }).content }),
      [`POST ${REPO}/drafts/delete`]: () => json({ file: null, rewritten: [], deleted: [] }),
    });
    const result = await client.callTool({
      name: "delete_file",
      arguments: {
        projectId: P,
        branch: "feature/x",
        path: "apps/api/src/orders/ship.workflow.ts",
      },
    });
    expect(result.isError).not.toBe(true);
    const body = seen.find((call) => call.path.endsWith("/drafts/delete"))!.body as {
      path: string;
      rewrites: { path: string; content: string; base: string; baseSha: string }[];
    };
    expect(body.path).toBe("apps/api/src/orders/ship.workflow.ts");
    expect(body.rewrites).toHaveLength(1);
    expect(body.rewrites[0]).toMatchObject({
      path: "apps/api/src/app.module.ts",
      base: HEAD,
      baseSha: SHA,
    });
    expect(body.rewrites[0]!.content).not.toContain("ShipWorkflow");
  });

  it("names the files that read a deleted table through the database package", async () => {
    const files: Record<string, string> = {
      "packages/db/src/tables/notes.ts":
        'import { pgTable, text } from "drizzle-orm/pg-core";\n\nexport const notesTable = pgTable("notes", { id: text() });\n',
      "apps/api/src/notes/notes.service.ts":
        'import { notesTable } from "@repo/db";\n\nexport const read = () => notesTable;\n',
    };
    const { client } = await connect({
      [`GET ${REPO}/file`]: ({ query }) =>
        query.path! in files
          ? json({ content: files[query.path!], encoding: "utf-8", commit: HEAD, sha: SHA })
          : json({ message: "Not found" }, 404),
      [`POST ${REPO}/search`]: ({ body }) => {
        const pattern = new RegExp((body as { query: string }).query);
        const found = Object.keys(files).filter((path) => pattern.test(files[path]!));
        return json({ files: found.map((path) => ({ path })) });
      },
      [`POST ${REPO}/drafts/delete`]: () => json({ file: null, rewritten: [], deleted: [] }),
    });
    const result = await client.callTool({
      name: "delete_file",
      arguments: { projectId: P, branch: "feature/x", path: "packages/db/src/tables/notes.ts" },
    });
    expect(textOf(result)).toContain("apps/api/src/notes/notes.service.ts");
  });

  it("numbers a line it names as the rewritten file has it", async () => {
    const files: Record<string, string> = {
      "packages/db/src/tables/notes.ts": "export const notesTable = 1;\n",
      "packages/db/src/schema.ts":
        'export * from "./tables/notes";\nimport { notesTable } from "@repo/db";\n\nexport const kept = notesTable;\n',
    };
    const { client, seen } = await connect({
      [`GET ${REPO}/file`]: ({ query }) =>
        query.path! in files
          ? json({ content: files[query.path!], encoding: "utf-8", commit: HEAD, sha: SHA })
          : json({ message: "Not found" }, 404),
      [`POST ${REPO}/search`]: () => json({ files: [{ path: "packages/db/src/schema.ts" }] }),
      [`POST ${REPO}/format`]: ({ body }) =>
        json({ content: (body as { content: string }).content }),
      [`POST ${REPO}/drafts/delete`]: () => json({ file: null, rewritten: [], deleted: [] }),
    });
    const result = await client.callTool({
      name: "delete_file",
      arguments: { projectId: P, branch: "feature/x", path: "packages/db/src/tables/notes.ts" },
    });
    const { mentions } = JSON.parse(textOf(result)) as {
      mentions: { lines: { line: number; text: string }[] }[];
    };
    const { rewrites } = seen.find((call) => call.path.endsWith("/drafts/delete"))!.body as {
      rewrites: { content: string }[];
    };
    const [named] = mentions[0]!.lines;
    expect(named!.text).toBe("export const kept = notesTable;");
    expect(rewrites[0]!.content.split("\n")[named!.line - 1]).toBe(named!.text);
  });

  it("does not merge migrations that may fail on existing rows, unless told to", async () => {
    const warnings = [{ kind: "not_null_without_default", path: "m.sql", table: "t", column: "c" }];
    const { client, seen } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET /projects/${P}/branch-merges/comparison`]: () =>
        json({
          source: { head: HEAD },
          target: { head: SHA },
          files: { total: 0, items: [] },
          migrations: [{ path: "m.sql", warnings }],
        }),
      [`POST /projects/${P}/branch-merges`]: () => json({ commit: HEAD, method: "merge_commit" }),
    });
    const refused = await client.callTool({
      name: "merge_branches",
      arguments: { projectId: P, source: "feature/x", target: "main" },
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("not_null_without_default");
    // A later migration does not undo the first: the advice names the file to change (D4).
    expect(textOf(refused)).toContain("change that migration's own migration.sql");
    expect(seen.some((call) => call.path === `/projects/${P}/branch-merges`)).toBe(false);
    const accepted = await client.callTool({
      name: "merge_branches",
      arguments: {
        projectId: P,
        source: "feature/x",
        target: "main",
        acceptMigrationWarnings: true,
      },
    });
    expect(accepted.isError).not.toBe(true);
    expect(seen.some((call) => call.path === `/projects/${P}/branch-merges`)).toBe(true);
  });

  it("commits nothing when the checks of the drafts fail, and goes on when told to", async () => {
    const { client, seen } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`POST ${REPO}/checks`]: () =>
        json({
          id: "j1",
          status: "failed",
          steps: [{ name: "checks", status: "failed", output: "TS2307: Cannot find module" }],
        }),
      [`POST ${REPO}/commits`]: () => json({ commit: HEAD }),
    });
    const args = { projectId: P, branch: "feature/x", message: "x", paths: ["a.md"] };
    const refused = await client.callTool({ name: "commit_changes", arguments: args });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("TS2307");
    expect(seen.some((call) => call.path.endsWith("/commits"))).toBe(false);
    const forced = await client.callTool({
      name: "commit_changes",
      arguments: { ...args, skipChecks: true },
    });
    expect(forced.isError).not.toBe(true);
    expect(seen.some((call) => call.path.endsWith("/commits"))).toBe(true);
  });

  const clockWorkflow = `import { Workflow } from "#src/workflows/workflow.decorator";

@Workflow({ slug: "a", trigger: { type: "manual" }, input: schema })
export class AWorkflow {
  async run(input: Input) {
    return Date.now();
  }
}
`;

  it("refuses to write inside node_modules", async () => {
    const { client, seen } = await connect({});
    const refused = await client.callTool({
      name: "write_file",
      arguments: {
        projectId: P,
        branch: "feature/x",
        path: "node_modules/x/index.js",
        content: "",
      },
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("node_modules");
    expect(seen.some((call) => call.path.endsWith("/drafts"))).toBe(false);
  });

  it("refuses to commit an error of the editor in the files committed, and shows what it found", async () => {
    const { client, seen } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET ${REPO}/drafts/file`]: () =>
        json({
          content: clockWorkflow,
          encoding: "utf-8",
          updatedAt: "t",
          base: SHA,
          baseSha: null,
        }),
      [`POST ${REPO}/commits`]: () => json({ commit: HEAD }),
    });
    const args = {
      projectId: P,
      branch: "feature/x",
      message: "x",
      paths: ["apps/api/src/orders/a.workflow.ts"],
    };
    const refused = await client.callTool({ name: "commit_changes", arguments: args });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("effect-outside-step");
    expect(seen.some((call) => call.path.endsWith("/commits"))).toBe(false);
    const forced = await client.callTool({
      name: "commit_changes",
      arguments: { ...args, skipChecks: true },
    });
    expect(forced.isError).not.toBe(true);
    expect(textOf(forced)).toContain("effect-outside-step");
  });

  it("warns, without refusing, when a commit opens a route that was guarded (test 14, D2)", async () => {
    const controller = (guard: string) => `import { Controller, Post } from "@nestjs/common";

@Controller()
export class AppController {
  @Post("/customers")
${guard}  async create() {
    return this.workflows.run(CreateCustomerWorkflow, {});
  }
}
`;
    const path = "apps/api/src/app.controller.ts";
    const { client } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET ${REPO}/drafts/file`]: () =>
        json({
          content: controller(""),
          encoding: "utf-8",
          updatedAt: "t",
          base: SHA,
          baseSha: null,
        }),
      [`GET ${REPO}/file`]: () =>
        json({ content: controller("  @ForKey()\n"), encoding: "utf-8", commit: HEAD, sha: "s" }),
      [`POST ${REPO}/commits`]: () => json({ commit: HEAD }),
    });
    const answer = await client.callTool({
      name: "commit_changes",
      arguments: {
        projectId: P,
        branch: "feature/x",
        message: "x",
        paths: [path],
        skipChecks: true,
      },
    });
    expect(answer.isError).not.toBe(true);
    expect(textOf(answer)).toContain("route-public");
    expect(textOf(answer)).toContain("POST /customers");
  });

  describe("tables that may fail on rows or lose data, said before the merge (#1481)", () => {
    const table = (extra: string) => `import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const clientsTable = snakeCase.table("clients", {
  id: uuid().primaryKey(),
  name: text().notNull(),
${extra}});
`;
    const PATH = "packages/db/src/tables/clients.table.ts";
    const routes = (draft: string) => ({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET ${REPO}`]: repository,
      [`POST ${REPO}/format`]: (call: Seen) =>
        json({ content: (call.body as { content: string }).content }),
      [`PUT ${REPO}/drafts`]: () => json({ saved: true }),
      [`GET ${REPO}/drafts/file`]: () =>
        json({ content: draft, encoding: "utf-8", updatedAt: "t", base: SHA, baseSha: null }),
      [`GET ${REPO}/file`]: () =>
        json({ content: table(""), encoding: "utf-8", commit: HEAD, sha: "s" }),
      [`POST ${REPO}/commits`]: () => json({ commit: HEAD }),
    });

    it("says it in the answer of write_file and of commit_changes, which commits it all the same", async () => {
      const draft = table("  phone: text().notNull(),\n");
      const { client, seen } = await connect(routes(draft));
      const written = await client.callTool({
        name: "write_file",
        arguments: { projectId: P, branch: "feature/x", path: PATH, content: draft },
      });
      expect(written.isError).not.toBe(true);
      expect(textOf(written)).toContain("not_null_without_default");
      expect(textOf(written)).toContain("clients.phone is a new required column with no default");
      const committed = await client.callTool({
        name: "commit_changes",
        arguments: {
          projectId: P,
          branch: "feature/x",
          message: "feat: phone",
          paths: [PATH],
          skipChecks: true,
        },
      });
      expect(committed.isError).not.toBe(true);
      expect(textOf(committed)).toContain("clients.phone is a new required column with no default");
      expect(textOf(committed)).toContain("migrationNote");
      expect(seen.some((call) => call.path === `${REPO}/commits`)).toBe(true);
    });

    it("says nothing of a change that cannot fail on rows", async () => {
      const draft = table("  phone: text(),\n");
      const { client } = await connect(routes(draft));
      const written = await client.callTool({
        name: "write_file",
        arguments: { projectId: P, branch: "feature/x", path: PATH, content: draft },
      });
      expect(textOf(written)).not.toContain("migrationWarnings");
    });

    it("says a column dropped", async () => {
      const draft = table("").replace("  name: text().notNull(),\n", "");
      const { client } = await connect(routes(draft));
      const written = await client.callTool({
        name: "write_file",
        arguments: { projectId: P, branch: "feature/x", path: PATH, content: draft },
      });
      expect(textOf(written)).toContain("clients.name is dropped: its values are lost.");
    });
  });

  it("refuses to merge a branch that still holds conflict marks, naming the files, and calls nothing more", async () => {
    const { client, seen } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET /projects/${P}/branch-merges/comparison`]: () =>
        json({
          source: { head: HEAD },
          target: { head: SHA },
          files: { total: 0, items: [] },
          marked: ["packages/basic-auth/src/login.ts"],
        }),
    });
    const result = await client.callTool({
      name: "merge_branches",
      arguments: { projectId: P, source: "ext/x", target: "dev" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("packages/basic-auth/src/login.ts");
    expect(seen.some((call) => call.method === "POST")).toBe(false);
  });

  it("refuses to merge an error of the editor in a file the branch brings, not in the others", async () => {
    const { client, seen } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET /projects/${P}/branch-merges/comparison`]: () =>
        json({
          source: { head: HEAD },
          target: { head: SHA },
          files: {
            total: 1,
            items: [{ path: "apps/api/src/orders/a.workflow.ts", status: "added" }],
          },
        }),
      [`GET ${REPO}/file`]: () =>
        json({ content: clockWorkflow, encoding: "utf-8", commit: HEAD, sha: "s" }),
      [`POST /projects/${P}/branch-merges`]: () => json({ commit: HEAD, method: "merge_commit" }),
    });
    const refused = await client.callTool({
      name: "merge_branches",
      arguments: { projectId: P, source: "feature/x", target: "main" },
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("effect-outside-step");
    expect(seen.some((call) => call.path === `/projects/${P}/branch-merges`)).toBe(false);
    // Only the files the branch brings are read: the errors of the others are not its author's.
    expect(seen.filter((call) => call.path === `${REPO}/file`)).toHaveLength(1);
  });

  it("does not take a failed install for an error of the code", async () => {
    const { client, seen } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`POST ${REPO}/checks`]: () =>
        json({
          id: "j2",
          status: "failed",
          steps: [{ name: "install", status: "failed", output: "ERR_PNPM_FETCH" }],
        }),
      [`POST ${REPO}/commits`]: () => json({ commit: HEAD }),
    });
    const result = await client.callTool({
      name: "commit_changes",
      arguments: { projectId: P, branch: "feature/x", message: "x", paths: ["a.md"] },
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(textOf(result))).toMatchObject({ checks: { status: "not_verified" } });
    expect(seen.some((call) => call.path.endsWith("/commits"))).toBe(true);
  });

  it("checks the commit by a new job when the checks of the drafts do not end in time", async () => {
    const checked: unknown[] = [];
    const { client } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`POST ${REPO}/checks`]: (call) => {
        checked.push(call.body);
        return json({ id: `j${checked.length}`, status: "running", steps: [] });
      },
      [`GET ${REPO}/jobs/j1`]: () => json({ id: "j1", status: "running", steps: [] }),
      [`POST ${REPO}/commits`]: () => json({ commit: HEAD }),
    });
    // A wait of 40 s would stretch the test: the clock is moved instead.
    const realNow = Date.now;
    let offset = 0;
    Date.now = () => realNow() + offset;
    const timer = setInterval(() => (offset += 20_000), 50);
    try {
      const result = await client.callTool({
        name: "commit_changes",
        arguments: { projectId: P, branch: "feature/x", message: "x", paths: ["a.md"] },
      });
      expect(JSON.parse(textOf(result))).toMatchObject({
        checks: { status: "not_verified", jobId: "j2" },
      });
    } finally {
      clearInterval(timer);
      Date.now = realNow;
    }
    expect(checked).toEqual([
      { branch: "feature/x", drafts: true },
      { branch: "feature/x", drafts: false },
    ]);
  });

  it("does not merge a branch whose committed checks fail", async () => {
    const { client, seen } = await connect({
      [`GET /session`]: () => json({ account: { name: "Ada", email: "ada@test.dev" } }),
      [`GET /projects/${P}/branch-merges/comparison`]: () =>
        json({ source: { head: HEAD }, target: { head: SHA }, files: { total: 0, items: [] } }),
      [`POST ${REPO}/checks`]: (call) =>
        json({
          id: "j3",
          status: "failed",
          steps: [
            { name: "checks", status: "failed", output: "TS2307 for " + JSON.stringify(call.body) },
          ],
        }),
      [`POST /projects/${P}/branch-merges`]: () => json({ commit: HEAD, method: "merge_commit" }),
    });
    const refused = await client.callTool({
      name: "merge_branches",
      arguments: { projectId: P, source: "feature/x", target: "main" },
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("TS2307");
    expect(seen.find((call) => call.path === `${REPO}/checks`)!.body).toEqual({
      branch: "feature/x",
      drafts: false,
    });
    expect(seen.some((call) => call.path === `/projects/${P}/branch-merges`)).toBe(false);
    const forced = await client.callTool({
      name: "merge_branches",
      arguments: { projectId: P, source: "feature/x", target: "main", skipChecks: true },
    });
    expect(forced.isError).not.toBe(true);
    expect(seen.some((call) => call.path === `/projects/${P}/branch-merges`)).toBe(true);
  });

  it("sees the clock behind a helper of another file, and runs the checks when asked", async () => {
    const workflow = `import { today } from "#src/time";

export class AWorkflow {
  async run() {
    today();
  }
}
`;
    const { client, seen } = await connect({
      [`POST ${REPO}/format`]: (call) =>
        json({ content: (call.body as { content: string }).content }),
      [`GET ${REPO}`]: repository,
      [`GET ${REPO}/file`]: (call) =>
        call.query.path === "apps/api/src/time.ts"
          ? json({
              content: "export const today = () => new Date();\n",
              encoding: "utf-8",
              commit: HEAD,
              sha: SHA,
            })
          : json({ message: "No such file" }, 404),
      [`PUT ${REPO}/drafts`]: () => json({}),
      [`POST ${REPO}/checks`]: () =>
        json({
          id: "j1",
          status: "failed",
          steps: [{ name: "checks", status: "failed", output: "TS2451: Cannot redeclare" }],
        }),
    });
    const result = await client.callTool({
      name: "write_file",
      arguments: {
        projectId: P,
        branch: "feature/x",
        path: "apps/api/src/a.workflow.ts",
        content: workflow,
        check: true,
      },
    });
    const answer = JSON.parse(textOf(result)) as {
      problems: { code: string }[];
      checks: { status: string; output: string };
    };
    expect(answer.problems.map((problem) => problem.code)).toContain("effect-outside-step");
    expect(answer.checks).toMatchObject({ status: "failed", step: "checks" });
    expect(answer.checks.output).toContain("TS2451");
    expect(seen.find((call) => call.path.endsWith("/checks"))?.body).toEqual({
      branch: "feature/x",
      drafts: true,
    });
  });

  it("keeps the saved draft when the checks cannot run", async () => {
    const { client } = await connect({
      [`POST ${REPO}/format`]: (call) =>
        json({ content: (call.body as { content: string }).content }),
      [`GET ${REPO}`]: repository,
      [`GET ${REPO}/file`]: () => json({ message: "No such file" }, 404),
      [`PUT ${REPO}/drafts`]: () => json({}),
      [`POST ${REPO}/checks`]: () => json({ message: "The executor is not answering" }, 503),
    });
    const result = await client.callTool({
      name: "write_file",
      arguments: {
        projectId: P,
        branch: "feature/x",
        path: "apps/api/src/a.ts",
        content: "export const a = 1;\n",
        check: true,
      },
    });
    const answer = JSON.parse(textOf(result)) as { saved: boolean; checks: { error: string } };
    expect(answer.saved).toBe(true);
    expect(answer.checks.error).toContain("executor");
  });

  it("keeps the saved draft when a file the workflow imports cannot be read (#1219)", async () => {
    const { client } = await connect({
      [`POST ${REPO}/format`]: (call) =>
        json({ content: (call.body as { content: string }).content }),
      [`GET ${REPO}`]: repository,
      [`GET ${REPO}/file`]: (call) =>
        call.query.path === "apps/api/src/time.ts"
          ? json({ message: "The executor is not answering" }, 503)
          : json({ message: "No such file" }, 404),
      [`PUT ${REPO}/drafts`]: () => json({}),
    });
    const result = await client.callTool({
      name: "write_file",
      arguments: {
        projectId: P,
        branch: "feature/x",
        path: "apps/api/src/a.workflow.ts",
        content: 'import { today } from "#src/time";\n\nexport const a = today;\n',
      },
    });
    expect(JSON.parse(textOf(result))).toMatchObject({
      saved: true,
      importsNotChecked: expect.stringContaining("executor"),
    });
  });

  it("gives the job to follow when the checks outlast the call", async () => {
    const seen: string[] = [];
    const api = {
      send: async () => ({ id: "j1", status: "running", steps: [] }),
      get: async (path: string) => {
        seen.push(path);
        return { id: "j1", status: "running", steps: [] };
      },
    } as unknown as Api;
    const answer = await checkDrafts(api, P, "feature/x", { deadline: 0 });
    expect(answer).toMatchObject({ status: "running", jobId: "j1" });
    expect(answer.next).toContain("get_job");
    expect(seen).toEqual([]);
  });
});
