import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type InstallInput, LOCK_FILE, planInstall, planRemove, readLock } from "./apply";
import { buildPlans } from "./build";
import { extensionSchema } from "./extension";
import { withWorkflowsPoint } from "./fixtures";

// An extension with workflows (ADR 0097): how the engine of an application is given them.

const KEY = "acme--stripe";
const SDK = `import { event, workflow } from "@neithly-com/sdk";\n`;
const PAID = `${SDK}import { z } from "zod";\nexport default event("Payment received", { orderId: z.string() });\n`;
const THANK = `${SDK}import paid from "./paid.event";\nexport default workflow("Thank", { on: paid }, () => 1);\n`;
const CLEAN = `${SDK}export default workflow("Clean up", { every: "day at 8:00" }, () => 1);\n`;
const FILES = { "src/paid.event.ts": PAID, "src/thank.workflow.ts": THANK };

const PROJECT: Record<string, string> = {
  "pnpm-workspace.yaml": "catalog:\n  zod: ^4.6.7\n",
  "apps/api/package.json": `{ "name": "api" }\n`,
  "apps/api/src/app.module.ts": `import { Module } from "@nestjs/common";\n\n@Module({ imports: [] })\nexport class AppModule {}\n`,
  "apps/api/src/workflows/workflows.module.ts":
    "export class WorkflowsModule {\n  static forFeature({ events }) {}\n}\n",
  "packages/workflow/src/registry.ts": "schedule?: string;\n",
};
const LIST = "apps/api/src/extensions.ts";

function install(
  files: Record<string, string>,
  project = PROJECT,
  input: Partial<InstallInput> = {},
) {
  const result = planInstall({
    extension: extensionSchema.parse({
      manifest: 2,
      kind: "module",
      id: "acme/stripe",
      name: "Stripe",
      version: "1.0.0",
      targets: ["nestjs"],
    }),
    plan: buildPlans({ id: "acme/stripe", targets: ["nestjs"] }, files).plans[0]!.plan,
    settings: {},
    apps: [{ folder: "api", kind: "nestjs" }],
    source: { repository: "acme/stripe", folder: "", commit: "c".repeat(40) },
    extensionFile: (path) => files[path],
    projectFile: (path) => project[path],
    sdkFiles: [{ path: "src/index.ts", content: "export {};\n" }],
    ...input,
  });
  return { ...result, after: applied(project, result.changes) };
}

function applied(
  project: Record<string, string>,
  changes: { path: string; content: string | null }[],
) {
  const next = { ...project };
  for (const { path, content } of changes) {
    if (content === null) delete next[path];
    else next[path] = content;
  }
  return next;
}

it("is refused until an update can keep the code of the runs under way", () => {
  const { problems, changes } = install(FILES);
  expect(problems).toEqual(["apps/api has no hook point for the workflow src/thank.workflow.ts"]);
  expect(changes).toEqual([]);
});

describe("once an application takes workflows", () => {
  let takeBack = () => {};
  beforeAll(() => {
    takeBack = withWorkflowsPoint();
  });
  afterAll(() => takeBack());

  it("gives each to the engine of the application, by the name of its file", () => {
    const { problems, after } = install(FILES);
    expect(problems).toEqual([]);
    const list = after[LIST]!;
    expect(list).toContain(`import acmeStripe1 from "@repo/${KEY}/src/thank.workflow";`);
    expect(list).toContain(
      `workflows: (own) => workflowsModule(own, { "thank": acmeStripe1 }, WORKFLOW_PARTS),`,
    );
    expect(list).toContain(`import { Workflow } from "#src/workflows/workflow.decorator";`);
    expect(list).toContain(`import { emit, sleep, step, stepInfo } from "@repo/workflow";`);
    expect(list.indexOf("const WORKFLOW_PARTS")).toBeLessThan(
      list.indexOf("export const EXTENSIONS"),
    );
  });

  it("imports only what runs a workflow when the extension has no event", () => {
    const { problems, after } = install({ "src/clean.workflow.ts": CLEAN });
    expect(problems).toEqual([]);
    expect(after[LIST]).toContain(`import { sleep, step, stepInfo } from "@repo/workflow";`);
    expect(after[LIST]).not.toMatch(/engineEvent|ENGINE_PARTS/);
  });

  it("writes them in a lock an older tool refuses", () => {
    const lock = readLock(install({ ...FILES, "src/clean.workflow.ts": CLEAN }).after[LOCK_FILE]);
    expect(lock.version).toBe(6);
    expect(lock.extensions[KEY]!.workflows).toEqual([
      { file: "src/clean.workflow.ts", label: "Clean up", scheduled: true },
      { file: "src/thank.workflow.ts", label: "Thank" },
    ]);
    const { after } = install({ "src/clean.workflow.ts": CLEAN });
    expect(readLock(after[LOCK_FILE]).version).toBe(6);
  });

  it("is refused when its file is too large to be read", () => {
    const large = { "src/clean.workflow.ts": CLEAN + " ".repeat(110_000) };
    const { problems } = install({ "src/clean.workflow.ts": CLEAN }, PROJECT, {
      extensionFile: (path) => large[path as keyof typeof large],
    });
    expect(problems).toContain(
      "src/clean.workflow.ts: it is larger than 100 KB, the most the file of a workflow may be",
    );
  });

  it("is refused by an application without the engine", () => {
    const { "apps/api/src/workflows/workflows.module.ts": _, ...bare } = PROJECT;
    expect(install({ "src/clean.workflow.ts": CLEAN }, bare).problems).toEqual([
      expect.stringMatching(/^apps\/api has no workflow engine, which runs the workflows/),
    ]);
  });

  it("is refused by an engine that knows no schedule, for one that starts at a time only", () => {
    const old = { ...PROJECT, "packages/workflow/src/registry.ts": `type: "cron"\n` };
    expect(install({ "src/clean.workflow.ts": CLEAN }, old).problems).toEqual([
      expect.stringMatching(
        /^The workflow engine of the project does not start a workflow at a time/,
      ), //
    ]);
    expect(install(FILES, old).problems).toEqual([]);
  });

  it("goes with the extension", () => {
    const { after } = install(FILES);
    const { changes, problems } = planRemove({
      slug: KEY,
      deleteTables: false,
      projectFile: (path) => after[path],
      sdkFiles: [],
    });
    expect(problems).toEqual([]);
    expect(applied(after, changes)[LIST]).not.toMatch(/workflow/i);
  });
});
