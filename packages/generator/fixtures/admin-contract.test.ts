// Copied into each API of the project that check-project creates, next to contract.ts, a copy of
// packages/schemas/src/admin.ts of the platform: the real answers of the admin API must pass the
// schemas the platform reads them with, and each app must say what it is.
import { randomUUID } from "node:crypto";

import { Controller, Get, type INestApplication, Module, Param } from "@nestjs/common";
import { authUsersTable, type Db } from "@repo/db";
import {
  defineEvent,
  defineWorkflow,
  type Engine,
  Step,
  waitFor,
  WorkflowError,
} from "@repo/workflow";
import { like, sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  ADMIN_FEATURES,
  adminAppSchema,
  adminCallProblemsSchema,
  adminCallsSchema,
  adminDeletedSchema,
  adminDurationStatsSchema,
  adminEngineSchema,
  adminErrorStatsSchema,
  adminLogsSchema,
  adminMetaSchema,
  adminInsertedRowsSchema,
  adminInstancesSchema,
  adminMetricsSchema,
  adminRowSchema,
  adminRowsSchema,
  adminRunActedSchema,
  adminRunRelaunchedSchema,
  adminRunSchema,
  adminRunFacetsSchema,
  adminRunStatsSchema,
  adminRunsSchema,
  adminStepSchema,
  adminStepStatsSchema,
  adminTablesSchema,
  adminTestAnswerSchema,
  adminTestBreakpointsSchema,
  adminTestCreatedSchema,
  adminTestEmissionsSchema,
  adminWorkflowEnabledSchema,
  adminWorkflowsSchema,
} from "#src/admin/contract";
import { SimulationRegistry } from "#src/admin/simulation/simulation";
import { Caller, type CurrentUser, ForUser } from "#src/apps/user.guard";
import { DB } from "#src/database";
import { IDENTITY } from "#src/identity";
import { ADMIN_TEST_KEY, asAdmin, startApp } from "#src/testing";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { ENGINE, WorkflowsModule } from "#src/workflows/workflows.module";

const paid = defineEvent("contract-probe.paid", z.object({ order: z.int() }));

/** A step that gives a date and a bigint, a failure skipped, then a wait: every kind of row. */
@Workflow({
  slug: "contract-probe",
  description: "# Sonde\n\nUne étape, un *échec* passé, une attente.",
  trigger: { type: "event", event: paid.name },
  input: paid.schema,
})
class ProbeWorkflow implements WorkflowRun<{ order: number }> {
  async run(input: { order: number }) {
    await this.label(input);
    await this.flaky();
    await waitFor(paid, { key: "paid", match: { order: input.order }, timeout: "1h" });
  }

  /** The journal shows what it takes: the input. */
  @Step()
  async label(_input: { order: number }) {
    return { at: new Date("2026-01-02T03:04:05.000Z"), id: 10n };
  }

  @Step({ onFailure: { action: "skip", value: null } })
  async flaky(): Promise<never> {
    throw new Error("the carrier answered 500");
  }
}

/** A route of the app, which its measures count by its declared path. */
@Controller("contract-probe")
class ProbeController {
  @Get("me")
  @ForUser()
  contractProbeMe(@Caller() currentUser: CurrentUser) {
    return currentUser;
  }

  @Get(":id")
  contractProbeRead(@Param("id") id: string) {
    return { id };
  }
}

@Module({
  imports: [WorkflowsModule.forFeature({ events: [paid] })],
  controllers: [ProbeController],
  providers: [ProbeWorkflow],
})
class ProbeModule {}

/**
 * What each app of the project of check-project says of itself, from the fixtures: the boutique's
 * api, and shipping (fixtures/shipping.json). In part: the probe of this file, and the operations
 * of the fixtures, are workflows of the app too.
 */
const EXPECTED: Record<
  string,
  { port: number; serves: object; workflows: object[]; elsewhere: string[] }
> = {
  api: {
    port: 3000,
    serves: { root: true, modules: [] },
    workflows: [
      {
        slug: "create-order",
        name: "Créer une commande",
        module: "OrdersModule",
        inRequest: true,
        versions: [
          {
            version: 1,
            trigger: { type: "http", method: "POST", path: "/orders" },
            emits: ["order.created"],
            waits: [],
          },
        ],
      },
      {
        slug: "fulfill-order",
        module: "OrdersModule",
        inRequest: false,
        versions: [expect.objectContaining({ trigger: { type: "event", event: "order.created" } })],
      },
    ],
    elsewhere: ["ship-order"],
  },
  shipping: {
    port: 3001,
    serves: { root: false, modules: ["orders/shipping"] },
    workflows: [
      {
        slug: "ship-order",
        module: "OrdersShippingModule",
        inRequest: false,
        versions: [
          expect.objectContaining({
            trigger: { type: "event", event: "order.created" },
            emits: ["shipping.failed"],
            waits: ["order.delivered"],
          }),
        ],
      },
    ],
    elsewhere: ["create-order", "fulfill-order"],
  },
};

describe("the admin API, as the platform reads it", () => {
  let app: INestApplication;
  let runId: string;
  const get = (path: string) => asAdmin(app, "get", path).expect(200);

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: ADMIN_TEST_KEY }, imports: [ProbeModule] });
    // What an earlier pass on this database left of the probe: the counts start from nothing.
    await app
      .get<Db>(DB)
      .execute(
        sql`delete from wf.runs where workflow_id in (select id from wf.workflows where slug = 'contract-probe')`,
      );
    const engine = app.get<Engine>(ENGINE);
    await engine.sync();
    runId = await engine.trigger("contract-probe", { order: 3 });
    await engine.execute(runId);
  });

  afterAll(async () => {
    await app.close();
  });

  it("gives workflows, runs, a run and its steps in the shape the platform expects", async () => {
    const workflows = adminWorkflowsSchema.parse((await get("/admin/v1/workflows")).body);
    const runs = adminRunsSchema.parse((await get("/admin/v1/runs?workflow=contract-probe")).body);
    const run = adminRunSchema.parse((await get(`/admin/v1/runs/${runId}`)).body);

    expect(workflows.workflows.map((workflow) => workflow.slug)).toContain("contract-probe");
    expect(runs.runs.map((item) => item.id)).toContain(runId);
    expect(run.steps.map((step) => [step.key, step.kind])).toEqual([
      ["label", "step"],
      ["flaky", "step"],
      ["paid", "wait"],
    ]);
    for (const key of ["label", "flaky", "paid"]) {
      adminStepSchema.parse((await get(`/admin/v1/runs/${runId}/steps/${key}`)).body);
    }
  });

  it("filters the runs and counts their facets in the shape the platform expects (revision 3)", async () => {
    const filtered = adminRunsSchema.parse(
      (
        await get(
          "/admin/v1/runs?workflow=contract-probe,nothing&status=waiting,failed&step=flaky&sort=duration&order=asc",
        )
      ).body,
    );
    const none = adminRunsSchema.parse(
      (await get("/admin/v1/runs?workflow=contract-probe&error=no%20such%20words")).body,
    );
    const facets = adminRunFacetsSchema.parse(
      (await get("/admin/v1/runs/facets?workflow=contract-probe")).body,
    );

    expect(filtered.runs.map((item) => item.id)).toContain(runId);
    expect(none.runs).toEqual([]);
    expect(facets.status.waiting).toBeGreaterThanOrEqual(1);
    expect(facets.workflow["contract-probe"]).toBeGreaterThanOrEqual(1);
  });

  it("counts the runs of a window in the shape the platform expects (revision 8)", async () => {
    const from = new Date(Date.now() - 60 * 60_000).toISOString();
    const window = `from=${from}&workflow=contract-probe`;

    const runs = adminRunStatsSchema.parse(
      (await get(`/admin/v1/stats/runs?${window}&bucket=5m`)).body,
    );
    const durations = adminDurationStatsSchema.parse(
      (await get(`/admin/v1/stats/durations?${window}`)).body,
    );
    const steps = adminStepStatsSchema.parse((await get(`/admin/v1/stats/steps?${window}`)).body);
    const errors = adminErrorStatsSchema.parse(
      (await get(`/admin/v1/stats/errors?${window}&limit=50`)).body,
    );

    const probe = runs.workflows.find((workflow) => workflow.slug === "contract-probe");
    // Its run waits for the payment: not ended yet, in a bucket of 5 minutes of the last hour.
    expect(probe?.unfinished.reduce((total, count) => total + count, 0)).toBeGreaterThanOrEqual(1);
    expect(probe?.unfinished).toHaveLength(runs.buckets.length);
    expect(runs.buckets.length).toBeGreaterThanOrEqual(12);
    expect(durations.bucket).toBe("1h");
    expect(steps.steps.map((step) => step.step)).toContain("label");
    // Its failing step is skipped: the run did not fail.
    expect(errors).toMatchObject({ bucket: "1h", failed: 0, errors: [] });
  });

  it("counts the calls run in the request in the shape the console reads (revision 25)", async () => {
    const engine = app.get<Engine>(ENGINE);
    await app
      .get<Db>(DB)
      .execute(sql`delete from wf.sync_failures where slug = 'contract-refusal'`);
    const refusal = defineWorkflow({
      slug: "contract-refusal",
      trigger: { type: "http" },
      input: z.unknown(),
      run: async () => {
        throw new WorkflowError(409, "Already ordered");
      },
    });
    await engine.runSync(refusal, {}).catch(() => undefined);

    const calls = adminCallsSchema.parse((await get("/admin/v1/calls")).body);
    const { problems } = adminCallProblemsSchema.parse(
      (await get("/admin/v1/calls/problems?workflow=contract-refusal")).body,
    );

    const counted = calls.workflows.find((workflow) => workflow.slug === "contract-refusal");
    expect(counted).toMatchObject({ failed: 0, lastProblem: { status: 409 } });
    expect(counted?.refused).toBeGreaterThanOrEqual(1);
    expect(problems).toEqual([
      expect.objectContaining({ status: 409, message: "Already ordered" }),
    ]);
  });

  it("answers the test mode in the shape the console reads (revision 5)", async () => {
    const send = (method: "put" | "post", path: string, body: object) =>
      asAdmin(app, method, path).send(body);
    const breakpoints = adminTestBreakpointsSchema.parse(
      (
        await send("put", "/admin/v1/test/breakpoints", {
          breakpoints: [{ workflow: "contract-probe", step: "label" }],
        }).expect(200)
      ).body,
    );
    expect(breakpoints.breakpoints).toHaveLength(1);
    await send("put", "/admin/v1/test/breakpoints", { breakpoints: [] }).expect(200);

    const emitted = adminTestCreatedSchema.parse(
      (
        await send("post", "/admin/v1/test/events", {
          event: paid.name,
          payload: { order: 99 },
        }).expect(201)
      ).body,
    );
    const emissions = adminTestEmissionsSchema.parse((await get("/admin/v1/test/events")).body);
    expect(emissions.emissions.map((emission) => emission.id)).toContain(emitted.id);

    const answer = adminTestAnswerSchema.parse(
      (await send("post", "/admin/v1/test/request", { method: "GET", path: "/health" }).expect(200))
        .body,
    );
    expect(answer.status).toBe(200);
  });

  it("calls a route as someone who signed in, without their token (revision 27)", async () => {
    const id = `contract-${process.pid}`;
    const db = app.get<Db>(DB);
    await db.insert(authUsersTable).values([
      { id: `${id}-lea`, provider: "probe", name: "Lea" },
      { id: `${id}-marc`, provider: "probe", name: "Marc", blocked: true },
    ]);
    const send = (more: object, status = 200) =>
      asAdmin(app, "post", "/admin/v1/test/request")
        .send({ method: "GET", path: "/contract-probe/me", ...more })
        .expect(status);
    try {
      const answer = adminTestAnswerSchema.parse((await send({ as: `${id}-lea` })).body);
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toEqual({ id: `${id}-lea`, name: "Lea", role: null });
      // The header is not the caller's to give, whatever its case.
      const typed = await send({ as: `${id}-lea`, headers: { "X-Test-Caller": "typed" } });
      expect(typed.body.status).toBe(200);
      expect((await send({ as: `${id}-marc` })).body.status).toBe(403);
      expect((await send({})).body.status).toBe(401);
      await send({ as: `${id}-nobody` }, 404);
    } finally {
      await db.delete(authUsersTable).where(like(authUsersTable.id, `${id}-%`));
    }
  });

  it("measures the app and gives the end of its log in the shape the console reads (revision 9)", async () => {
    const server = request(app.getHttpServer());
    await server.get("/contract-probe/7").expect(200);
    await server.get("/contract-probe/8").expect(200);
    await server.get("/contract-probe-nowhere").expect(404);

    const meta = adminMetaSchema.parse((await get("/admin/v1/meta")).body);
    const hour = adminMetricsSchema.parse((await get("/admin/v1/metrics")).body);
    const day = adminMetricsSchema.parse((await get("/admin/v1/metrics?window=24h")).body);
    const logs = adminLogsSchema.parse((await get("/admin/v1/logs?q=contract-probe")).body);

    // One instance answers all three.
    expect([hour.instance, day.instance, logs.instance]).toEqual([
      meta.instance,
      meta.instance,
      meta.instance,
    ]);
    expect([hour.bucket, hour.buckets.length, day.bucket, day.buckets.length]).toEqual([
      "1m",
      60,
      "1h",
      24,
    ]);
    // By its declared path: the two ids make one route. The admin API is not measured.
    const probe = hour.routes.find((route) => route.route === "/contract-probe/:id");
    expect(probe).toMatchObject({ method: "GET" });
    expect(probe?.requests.reduce((total, count) => total + count, 0)).toBe(2);
    expect(hour.routes.some((route) => route.route.startsWith("/admin"))).toBe(false);
    expect(hour.unmatched.reduce((total, count) => total + count, 0)).toBeGreaterThanOrEqual(1);
    expect(hour.process.current.rss).toBeGreaterThan(0);
    // The access log of the probe's requests, the reads of the admin API left out of it.
    expect(logs.lines.map((line) => line.text).join("\n")).toContain("/contract-probe/7");
    expect(logs.lines.every((line) => line.level !== null && line.time !== null)).toBe(true);
    const after = adminLogsSchema.parse(
      (await get(`/admin/v1/logs?q=contract-probe&after=${logs.last}`)).body,
    );
    expect(after.lines).toEqual([]);
  });

  it("lists its processes in the shape the console reads, with the description of their code (revision 12)", async () => {
    const meta = adminMetaSchema.parse((await get("/admin/v1/meta")).body);
    // Its first sign of life is written as the app starts, without the start waiting for it.
    const listed = await vi.waitFor(async () => {
      const read = adminInstancesSchema.parse((await get("/admin/v1/instances")).body);
      expect(read.instances.map((instance) => instance.id)).toContain(meta.instance?.id);
      return read;
    });
    const mine = listed.instances.find((instance) => instance.id === meta.instance?.id);

    expect(mine).toMatchObject({ app: IDENTITY.id, commit: meta.commit, running: true });
    expect(mine?.description?.workflows.map((workflow) => workflow.slug)).toContain(
      "contract-probe",
    );
  });

  it("serves the revision the platform knows, with every feature it reads", async () => {
    const meta = adminMetaSchema.parse((await get("/admin/v1/meta")).body);
    const active = adminWorkflowsSchema.parse(
      (await get("/admin/v1/workflows?counts=active")).body,
    );
    const engine = adminEngineSchema.parse((await get("/admin/v1/engine")).body);
    const run = adminRunSchema.parse((await get(`/admin/v1/runs/${runId}`)).body);

    expect(meta.revision).toBe(29);
    // `people` and `test.as` too: someone signs in to the APIs of this project. It is said here, and
    // not by a test of the project: one made before revision 26 takes the people, and lists neither.
    // `simulate` is listed only by an app where an extension registered a simulator: none here.
    expect(meta.features).toEqual(ADMIN_FEATURES.filter((feature) => feature !== "simulate"));
    expect(meta.app).toEqual({ id: IDENTITY.id });
    // The project of check-project runs on a branch, or a commit checked out: never a production.
    expect(meta.branch === null || typeof meta.branch === "string").toBe(true);
    // The tests do not run in production: the test mode is open.
    expect(meta.test).toBe(true);
    expect(meta.startedAt).toEqual(expect.any(String));
    expect(meta.instance).toEqual({ id: expect.any(String) });
    // Read with git where the project is in a repository with a commit: none otherwise.
    expect(meta.commit === null || /^[0-9a-f]{40}$/.test(meta.commit ?? "")).toBe(true);
    expect(engine.overdue.workflows).toEqual(expect.any(Array));
    const probe = active.workflows.find((workflow) => workflow.slug === "contract-probe");
    // Its failing step is skipped: the run did not fail.
    expect(probe).toHaveProperty("lastFailedAt", null);
    expect(probe).toMatchObject({ counts: "active", runs: { waiting: 1 } });
    expect(probe?.recent?.runs).toBeGreaterThanOrEqual(1);
    expect(engine.openWaits).toBeGreaterThanOrEqual(1);
    expect(run.now).toEqual(expect.any(String));
    expect(run.steps.map((step) => [step.key, step.role, step.error?.message ?? null])).toEqual([
      ["label", "step", null],
      ["flaky", "step", "the carrier answered 500"],
      ["paid", "wait", null],
    ]);
  });

  it("describes, reads and writes the tables of the code in the shape the console reads (revision 6)", async () => {
    const described = adminTablesSchema.parse((await get("/admin/v1/tables")).body);
    // The tests do not run in production: the data may be written.
    expect(described.writes).toBe(true);
    expect(described.tables.map((table) => table.name)).toEqual(
      expect.arrayContaining(["gadgets", "orders", "products"]),
    );
    const gadgets = described.tables.find((table) => table.name === "gadgets");
    expect(gadgets?.primaryKey).toEqual(["id"]);
    // Revision 15: what deleting the row it points at does, `no action` as the code says nothing.
    expect(gadgets?.foreignKeys).toEqual([
      { columns: ["parent_id"], table: "gadgets", foreignColumns: ["id"], onDelete: "no action" },
    ]);
    // Revision 7: an enum of the definition gives its values, a column without any gives none.
    const orders = described.tables.find((table) => table.name === "orders");
    const status = orders?.columns.find((column) => column.name === "status");
    expect(status?.values).toEqual(["pending", "confirmed", "rejected"]);
    expect(gadgets?.columns.find((column) => column.name === "title")).not.toHaveProperty("values");
    // A column the code marks private is said so by the route (#1035); the others say nothing.
    expect(gadgets?.columns.find((column) => column.name === "weight")?.private).toBe(true);
    expect(gadgets?.columns.find((column) => column.name === "title")?.private).toBeFalsy();

    const title = `contract-probe-${randomUUID()}`;
    const added = adminRowSchema.parse(
      (
        await asAdmin(app, "post", "/admin/v1/tables/gadgets/rows")
          .send({ values: { title, weight: "2.5", spec: { size: "M" } } })
          .expect(201)
      ).body,
    );
    expect(added.row).toMatchObject({ title, active: true, spec: { size: "M" } });
    const filter = JSON.stringify([{ column: "title", op: "eq", value: title }]);
    const found = adminRowsSchema.parse(
      (await get(`/admin/v1/tables/gadgets/rows?filter=${encodeURIComponent(filter)}`)).body,
    );
    expect(found).toEqual({ rows: [added.row], total: 1 });
    const changed = adminRowSchema.parse(
      (
        await asAdmin(app, "patch", "/admin/v1/tables/gadgets/rows")
          .send({ key: { id: added.row.id }, values: { active: false } })
          .expect(200)
      ).body,
    );
    expect(changed.row).toMatchObject({ title, active: false });
    const deleted = adminDeletedSchema.parse(
      (
        await asAdmin(app, "delete", "/admin/v1/tables/gadgets/rows")
          .send({ keys: [{ id: added.row.id }] })
          .expect(200)
      ).body,
    );
    expect(deleted).toEqual({ deleted: 1 });
  });

  it("adds rows by the hundred and reads them by a list of values, in the shape the console reads (revision 15)", async () => {
    const titles = [`contract-probe-${randomUUID()}`, `contract-probe-${randomUUID()}`];
    const added = adminInsertedRowsSchema.parse(
      (
        await asAdmin(app, "post", "/admin/v1/tables/gadgets/rows/batch")
          .send({ rows: titles.map((title) => ({ title })) })
          .expect(201)
      ).body,
    );
    expect(added.rows.map((row) => row.title)).toEqual(titles);
    const ids = added.rows.map((row) => row.id);
    const filter = JSON.stringify([{ column: "id", op: "in", value: ids }]);
    const found = adminRowsSchema.parse(
      (await get(`/admin/v1/tables/gadgets/rows?filter=${encodeURIComponent(filter)}`)).body,
    );
    expect(found.total).toBe(2);
    await asAdmin(app, "delete", "/admin/v1/tables/gadgets/rows")
      .send({ keys: ids.map((id) => ({ id })) })
      .expect(200);
  });

  it("says which app it is, and the workflows it runs as the definition has them", async () => {
    const described = adminAppSchema.parse((await get("/admin/v1/app")).body);
    const expected = EXPECTED[IDENTITY.id];

    expect(expected).toBeDefined();
    expect(described).toMatchObject({
      id: IDENTITY.id,
      port: expected?.port,
      serves: expected?.serves,
    });
    for (const workflow of expected?.workflows ?? []) {
      expect(described.workflows).toContainEqual(expect.objectContaining(workflow));
    }
    const slugs = described.workflows.map((workflow) => workflow.slug);
    for (const slug of expected?.elsewhere ?? []) {
      expect(slugs).not.toContain(slug);
    }
    // Its documentation as the decorator gives it; its module, the NestJS module of the test that
    // declares it.
    expect(described.workflows).toContainEqual(
      expect.objectContaining({
        slug: "contract-probe",
        description: "# Sonde\n\nUne étape, un *échec* passé, une attente.",
        module: "ProbeModule",
      }),
    );
  });

  it("acts on the runs and the workflows in the shape the console reads (revision 10)", async () => {
    const send = (method: "put" | "post", path: string, body: object = {}) =>
      asAdmin(app, method, path).send(body);
    const engine = app.get<Engine>(ENGINE);
    const id = await engine.trigger("contract-probe", { order: 41 });

    const paused = adminRunActedSchema.parse(
      (await send("post", `/admin/v1/runs/${id}/pause`).expect(200)).body,
    );
    expect(paused).toEqual({ id, status: "paused", stopping: false });
    const resumed = adminRunActedSchema.parse(
      (await send("post", `/admin/v1/runs/${id}/resume`).expect(200)).body,
    );
    expect(resumed.status).toBe("pending");
    const relaunched = adminRunRelaunchedSchema.parse(
      (await send("post", `/admin/v1/runs/${id}/relaunch`).expect(201)).body,
    );
    expect(relaunched.id).not.toBe(id);
    for (const run of [id, relaunched.id]) {
      const cancelled = adminRunActedSchema.parse(
        (await send("post", `/admin/v1/runs/${run}/cancel`).expect(200)).body,
      );
      expect(cancelled.status).toBe("cancelled");
    }

    const cut = adminWorkflowEnabledSchema.parse(
      (
        await send("put", "/admin/v1/workflows/contract-probe/enabled", {
          enabled: false,
        }).expect(200)
      ).body,
    );
    expect(cut).toEqual({ slug: "contract-probe", enabled: false });
    await send("put", "/admin/v1/workflows/contract-probe/enabled", { enabled: true }).expect(200);
  });

  // Last: a simulator stays registered for the rest of the file.
  it("lists `simulate` once an extension registered a simulator, and not before (revision 28)", async () => {
    const before = adminMetaSchema.parse((await get("/admin/v1/meta")).body);
    expect(before.features).not.toContain("simulate");
    app.get(SimulationRegistry).register("contract-probe", async () => ({ rows: [] }));
    const after = adminMetaSchema.parse((await get("/admin/v1/meta")).body);
    expect(after.features).toEqual([...before.features, "simulate"]);
  });
});
