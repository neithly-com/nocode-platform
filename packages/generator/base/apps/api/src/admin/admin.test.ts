import { randomUUID } from "node:crypto";

import { ForbiddenException, type INestApplication, Module } from "@nestjs/common";
import { createDb, type Db } from "@repo/db";
import { defineEvent, emit, type Engine, sleep, Step } from "@repo/workflow";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ADMIN_DB, ADMIN_POOL } from "#src/admin/admin.module";
import { DB } from "#src/database";
import { type ApiEnv, ENV } from "#src/env";
import { IDENTITY } from "#src/identity";
import { INSTANCE } from "#src/instance";
import { ADMIN_TEST_KEY, asAdmin, startApp } from "#src/testing";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { ENGINE, Workflows, WorkflowsModule } from "#src/workflows/workflows.module";

const pinged = defineEvent("admin-probe.pinged", z.object({ order: z.int() }));
const charge = defineEvent("admin-probe.charge", z.object({ order: z.int() }));
const charged = defineEvent("admin-probe.charged", z.object({ order: z.int() }));

/** A step that gives a date and a bigint, then a long sleep: the run stays asleep. */
@Workflow({
  slug: "admin-probe-ship",
  trigger: { type: "event", event: pinged.name },
  input: pinged.schema,
})
class ShipWorkflow implements WorkflowRun<{ order: number }> {
  async run(input: { order: number }) {
    await this.label(input);
    await sleep("1h", { key: "nap" });
  }

  /** The journal shows what it takes: the input. */
  @Step()
  async label(_input: { order: number }) {
    return { at: new Date("2026-01-02T03:04:05.000Z"), id: 10n };
  }
}

/** An emission, then a step that fails: a row of each role, and an error to summarise. */
@Workflow({
  slug: "admin-probe-charge",
  trigger: { type: "event", event: charge.name },
  input: charge.schema,
  emits: [charged.name, charged.name],
})
class ChargeWorkflow implements WorkflowRun<{ order: number }> {
  async run(input: { order: number }) {
    await emit(charged, { order: input.order });
    await this.charge();
  }

  @Step()
  async charge(): Promise<never> {
    throw new Error("card declined");
  }
}

/** Run in the request of its route: the engine keeps no run of it. */
@Workflow({
  slug: "admin-probe-quote",
  name: "Chiffrer",
  description: "# Chiffrer\n\nLe *prix* d'une commande.",
  trigger: { type: "http" },
  route: { method: "POST", path: "/admin-probe/quote" },
  input: z.object({}),
})
class QuoteWorkflow implements WorkflowRun<object, number> {
  async run() {
    return 1;
  }
}

/** Started by the clock: the admin API must say when, or the console shows a schedule with no time. */
@Workflow({
  slug: "admin-probe-nightly",
  name: "Nightly",
  trigger: { type: "cron", schedule: "0 6 * * *", timezone: "Europe/Paris" },
  input: z.object({}),
})
class NightlyWorkflow implements WorkflowRun<object, number> {
  async run() {
    return 1;
  }
}

/**
 * Named as the root module of an app: the workflows it declares are filed in no module. A class of
 * its own, beside the real one, which declares no workflow.
 */
@Module({
  imports: [WorkflowsModule.forFeature({ events: [pinged, charge, charged] })],
  providers: [ShipWorkflow, ChargeWorkflow, NightlyWorkflow],
})
class AppModule {}

/** A module of the app: the admin API files its workflows under its name. */
@Module({ providers: [QuoteWorkflow] })
class OrdersQuotesModule {}

describe("the admin API", () => {
  let app: INestApplication;
  let runId: string;
  let failedId: string;

  /** With the key of the tests, or another one. */
  const get = (path: string, key?: string) => asAdmin(app, "get", path, key);
  /** With no key at all. */
  const anonymous = (path: string) => request(app.getHttpServer()).get(path);

  beforeAll(async () => {
    app = await startApp({
      env: { ADMIN_API_KEY: ADMIN_TEST_KEY },
      imports: [AppModule, OrdersQuotesModule],
    });
    // What an earlier pass on this database left of the probes: the counts start from nothing.
    const db = app.get<Db>(DB);
    await db.execute(
      sql`delete from wf.runs where workflow_id in (select id from wf.workflows where slug like 'admin-probe-%')`,
    );
    await db.execute(
      sql`delete from wf.event_occurrences where event_id in (select id from wf.events where name like 'admin-probe.%')`,
    );
    const engine = app.get<Engine>(ENGINE);
    await engine.sync();
    // Run by hand, so that no worker of the tests decides when it moves.
    runId = await engine.trigger("admin-probe-ship", { order: 7 }, { idempotencyKey: "order-7" });
    await engine.execute(runId);
    failedId = await engine.trigger("admin-probe-charge", { order: 9 });
    await engine.execute(failedId);
    // A run that an event starts: it knows the emission.
    await engine.emit(pinged.name, { order: 8 });
    await engine.dispatchOnce();
  });

  afterAll(async () => {
    await app.close();
  });

  it("refuses a request without the key, or with another one", async () => {
    await anonymous("/admin/v1/runs").expect(401);
    await get("/admin/v1/runs", "another-key-of-the-admin-api-entirely").expect(401);
    await get(`/admin/v1/runs/${runId}`, "").expect(401);
    await anonymous("/admin/v1/app").expect(401);
    await get("/admin/v1/app", "another-key-of-the-admin-api-entirely").expect(401);
    // Revision 8: the statistics too, before their window is even read.
    await anonymous("/admin/v1/stats/runs?from=2026-01-01T00:00:00Z").expect(401);
    await anonymous("/admin/v1/stats/errors").expect(401);
  });

  it("describes the app: which one, its workflows, what starts them, what they emit and wait for", async () => {
    const { body } = await get("/admin/v1/app").expect(200);

    expect(body).toMatchObject({
      id: IDENTITY.id,
      port: IDENTITY.port,
      serves: { root: IDENTITY.serves.root, modules: [...IDENTITY.serves.modules] },
    });
    expect(body.workflows).toContainEqual({
      slug: "admin-probe-charge",
      name: "admin-probe-charge",
      version: 1,
      // No documentation, and declared by the root module: in no module.
      description: null,
      module: null,
      inRequest: false,
      versions: [
        {
          version: 1,
          trigger: { type: "event", event: charge.name },
          // Once, though the decorator says it twice.
          emits: [charged.name],
          waits: [],
        },
      ],
    });
    expect(body.workflows).toContainEqual({
      slug: "admin-probe-quote",
      name: "Chiffrer",
      version: 1,
      // Its documentation as the decorator gives it; its module, the one that declares it.
      description: "# Chiffrer\n\nLe *prix* d'une commande.",
      module: "OrdersQuotesModule",
      inRequest: true,
      versions: [
        {
          version: 1,
          trigger: { type: "http", method: "POST", path: "/admin-probe/quote" },
          emits: [],
          waits: [],
        },
      ],
    });
    // The response schema keeps the schedule and the time zone: a scheduled workflow said the
    // same through the API as in the description of the app.
    expect(body.workflows).toContainEqual(
      expect.objectContaining({
        slug: "admin-probe-nightly",
        versions: [
          expect.objectContaining({
            trigger: { type: "cron", schedule: "0 6 * * *", timezone: "Europe/Paris" },
          }),
        ],
      }),
    );
    expect(body.events).toContainEqual({ name: charged.name, label: null });
    // Names, never what an input or an event holds.
    expect(JSON.stringify(body)).not.toMatch(/"(?:input|schema|payload|order)"/);
  });

  it("lists this process among those of the project, with its commit and what its code does", async () => {
    const { body: described } = await get("/admin/v1/app").expect(200);
    // Its first sign of life is written as the app starts, without the start waiting for it.
    const body = await vi.waitFor(async () => {
      const { body: read } = await get("/admin/v1/instances").expect(200);
      expect(read.instances.map((instance: { id: string }) => instance.id)).toContain(INSTANCE.id);
      return read;
    });

    expect(Date.parse(body.now)).toEqual(expect.any(Number));
    expect(body.instances).toContainEqual({
      id: INSTANCE.id,
      app: IDENTITY.id,
      commit: expect.toSatisfy((value: unknown) => value === null || typeof value === "string"),
      // The description of its code, written once it started: what GET /app says.
      description: described,
      startedAt: expect.any(String),
      seenAt: expect.any(String),
      running: true,
    });
    await anonymous("/admin/v1/instances").expect(401);
  });

  it("lists the workflows of the project, with their versions and their runs by status", async () => {
    const { body } = await get("/admin/v1/workflows").expect(200);
    const ship = body.workflows.find(
      (workflow: { slug: string }) => workflow.slug === "admin-probe-ship",
    );

    expect(ship).toMatchObject({
      enabled: true,
      currentVersion: 1,
      versions: [{ version: 1, status: "active", trigger: "event" }],
    });
    expect(ship.runs.sleeping).toBeGreaterThanOrEqual(1);
  });

  it("lists the runs of a workflow a page at a time, the most recent first", async () => {
    const { body } = await get("/admin/v1/runs?workflow=admin-probe-ship&limit=1").expect(200);
    const next = (await get(`/admin/v1/runs?workflow=admin-probe-ship&after=${body.next}`)).body;
    const pages = [...body.runs, ...next.runs];

    // Two runs made a few milliseconds apart: the clock of Postgres may go back between them, so
    // their order is not what is checked here, but that the pages take them both, once.
    expect(pages.map((run: { id: string }) => run.id)).toContain(runId);
    expect(new Set(pages.map((run: { id: string }) => run.id)).size).toBe(2);
    expect(Date.parse(pages[0].createdAt)).toBeGreaterThanOrEqual(Date.parse(pages[1].createdAt));
    expect(next.next).toBeNull();
  });

  it("reads a run and its timeline", async () => {
    const { body } = await get(`/admin/v1/runs/${runId}`).expect(200);

    expect(body).toMatchObject({ id: runId, workflow: "admin-probe-ship", input: { order: 7 } });
    expect(
      body.steps.map((step: { key: string; status: string }) => [step.key, step.status]),
    ).toEqual([
      ["label", "completed"],
      ["nap", "pending"],
    ]);
    expect(Number.isNaN(Date.parse(body.wakeAt))).toBe(false);
  });

  it("reads a step, with what it gave as plain JSON", async () => {
    const { body } = await get(`/admin/v1/runs/${runId}/steps/label`).expect(200);

    expect(body).toMatchObject({
      key: "label",
      input: { order: 7 },
      output: { at: "2026-01-02T03:04:05.000Z", id: "10" },
    });
  });

  it("says its revision, what it adds, its limits and the clock of Postgres", async () => {
    const { body } = await get("/admin/v1/meta").expect(200);

    // These apart: listed only where someone signs in to the APIs.
    const features = body.features.filter(
      (name: string) => name !== "people" && name !== "test.as",
    );
    expect({ ...body, features }).toEqual({
      api: "admin",
      version: 1,
      revision: 29,
      features: [
        "meta",
        "workflows.counts",
        "runs.detail",
        "engine",
        "meta.app",
        "app",
        "workflows.lastFailedAt",
        "engine.overdue.workflows",
        "runs.filters",
        "runs.facets",
        "meta.branch",
        "test",
        "tables",
        "tables.values",
        "stats",
        "metrics",
        "logs",
        "meta.instance",
        "actions",
        "meta.commit",
        "instances",
        "runs.blocked",
        "versions.unfinished",
        "rows.in",
        "rows.batch",
        "tables.onDelete",
        "runs.retries",
        "runs.relaunch",
        "runs.turn",
        "steps.interruptions",
        "explicit",
        "runs",
        "workflows",
        "variables",
        "stats.requests",
        "tables.private",
        "rows.groups",
        "calls",
        "rows.duplicates",
      ],
      limits: { runs: 100, steps: 2000 },
      now: expect.any(String),
      app: { id: IDENTITY.id },
      branch: expect.toSatisfy((value: unknown) => value === null || typeof value === "string"),
      // In development, the commit checked out, or none outside a repository.
      commit: expect.toSatisfy(
        (value: unknown) =>
          value === null || (typeof value === "string" && /^[0-9a-f]{40}$/.test(value)),
      ),
      // Outside production: the test mode is open.
      test: true,
      // This process, as its telemetry names it.
      startedAt: INSTANCE.startedAt.toISOString(),
      instance: { id: INSTANCE.id },
    });
    expect(Math.abs(Date.parse(body.now) - Date.now())).toBeLessThan(60_000);
  });

  it("says which of the variables asked for it has no value, and nothing of any value", async () => {
    vi.stubEnv("ADMIN_PROBE_SET", "secret-value-of-the-probe");
    vi.stubEnv("ADMIN_PROBE_EMPTY", "");
    try {
      const { body } = await get(
        "/admin/v1/variables?names=ADMIN_PROBE_SET,ADMIN_PROBE_EMPTY,ADMIN_PROBE_ABSENT",
      ).expect(200);

      // In the order asked; a name that is set is not answered, nor anything it holds.
      expect(body).toEqual({ missing: ["ADMIN_PROBE_EMPTY", "ADMIN_PROBE_ABSENT"] });
      expect(JSON.stringify(body)).not.toContain("secret-value-of-the-probe");
      await anonymous("/admin/v1/variables?names=ADMIN_PROBE_SET").expect(401);
      // Asked nothing, or what is no name: refused, never the environment of the process listed.
      await get("/admin/v1/variables").expect(400);
      await get("/admin/v1/variables?names=").expect(400);
      await get("/admin/v1/variables?names=NOT%20A%20NAME").expect(400);
      await get(`/admin/v1/variables?names=${"A,".repeat(201)}`).expect(400);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("counts the active runs only, and what happened in the last 24 hours", async () => {
    const { body } = await get("/admin/v1/workflows?counts=active").expect(200);
    const byslug = (slug: string) =>
      body.workflows.find((workflow: { slug: string }) => workflow.slug === slug);

    expect(byslug("admin-probe-ship")).toMatchObject({
      counts: "active",
      recent: { hours: 24, runs: 2, failed: 0 },
    });
    // The run triggered by hand sleeps; the one the event started waits for a worker.
    expect(byslug("admin-probe-ship").runs).toEqual({ sleeping: 1, pending: 1 });
    // A failed run is finished: it is in `recent`, not in the active counts.
    expect(byslug("admin-probe-charge").runs).toEqual({});
    expect(byslug("admin-probe-charge").recent).toMatchObject({ runs: 1, failed: 1 });
    expect(typeof byslug("admin-probe-charge").lastRunAt).toBe("string");
    // When one last failed; never for a workflow none of whose runs failed.
    expect(byslug("admin-probe-charge").lastFailedAt).toEqual(
      (await get(`/admin/v1/runs/${failedId}`).expect(200)).body.finishedAt,
    );
    expect(byslug("admin-probe-ship").lastFailedAt).toBeNull();
    await get("/admin/v1/workflows?counts=some").expect(400);
  });

  it("gives with a run its key, its trigger, the clock, and the error and role of each step", async () => {
    const ship = (await get(`/admin/v1/runs/${runId}`).expect(200)).body;
    const failed = (await get(`/admin/v1/runs/${failedId}`).expect(200)).body;
    const runs = (await get("/admin/v1/runs?workflow=admin-probe-ship").expect(200)).body.runs;
    const started = (
      await get(`/admin/v1/runs/${runs.find((run: { id: string }) => run.id !== runId).id}`)
    ).body;

    expect(ship).toMatchObject({
      // As the engine keeps it: under its workflow.
      idempotencyKey: "admin-probe-ship:order-7",
      trigger: null,
      leaseOwner: null,
      now: expect.any(String),
    });
    expect(ship.steps.map((step: { role: string }) => step.role)).toEqual(["step", "sleep"]);
    expect(failed.steps).toEqual([
      expect.objectContaining({ role: "emit", status: "completed", error: null }),
      expect.objectContaining({
        key: "charge",
        role: "step",
        status: "failed",
        error: { name: "Error", message: "card declined" },
      }),
    ]);
    expect(started.trigger).toEqual({
      occurrenceId: expect.any(String),
      event: "admin-probe.pinged",
      at: expect.any(String),
    });
    const step = (await get(`/admin/v1/runs/${failedId}/steps/charge`).expect(200)).body;
    expect(step.role).toBe("step");
  });

  it("reads an emission, whose key the URL carries encoded", async () => {
    const failed = (await get(`/admin/v1/runs/${failedId}`).expect(200)).body;
    const { key } = failed.steps.find((step: { role: string }) => step.role === "emit");
    // An emission is numbered after a `#`, which a URL takes for a fragment unless encoded.
    expect(key).toMatch(/#\d+$/);

    const { body } = await get(
      `/admin/v1/runs/${failedId}/steps/${encodeURIComponent(key)}`,
    ).expect(200);

    expect(body).toMatchObject({ key, role: "emit", status: "completed" });
  });

  it("says how the engine is doing", async () => {
    const { body } = await get("/admin/v1/engine").expect(200);

    // Other files of the tests share the database: the route is checked for its shape here, and
    // each count for its value in packages/workflow/src/admin.test.ts, whose tests start from
    // empty tables.
    expect(body).toEqual({
      now: expect.any(String),
      outbox: { pending: expect.any(Number), oldest: expect.toBeOneOf([null, expect.any(String)]) },
      overdue: expect.objectContaining({
        seconds: 5,
        runs: expect.any(Number),
        workflows: expect.any(Array),
      }),
      leases: { running: expect.any(Number), expired: expect.any(Number) },
      workers: expect.any(Array),
      openWaits: expect.any(Number),
    });
  });

  it("counts the workers by worker, not by claim", async () => {
    const db = app.get<Db>(DB);
    // Two runs that one worker holds, each under a claim of its own.
    await db.execute(
      sql`update wf.runs set status = 'running', lease_owner = 'worker-probe:' || gen_random_uuid(), lease_until = now() + interval '1 minute' where workflow_id in (select id from wf.workflows where slug = 'admin-probe-ship')`,
    );
    const { body } = await get("/admin/v1/engine").expect(200);
    await db.execute(
      sql`update wf.runs set status = 'sleeping', lease_owner = null, lease_until = null where workflow_id in (select id from wf.workflows where slug = 'admin-probe-ship')`,
    );

    expect(body.workers).toContainEqual({ worker: "worker-probe", running: 2 });
  });

  it("reads through a pool of its own: three connections, read only, a statement stopped after 4 s", async () => {
    const db = app.get<Db>(ADMIN_DB);
    // The engine runs no role in the tests: nothing else reads while the request does.
    const admin = vi.spyOn(db.$client, "query");
    const engine = vi.spyOn(app.get<Db>(DB).$client, "query");
    try {
      await get("/admin/v1/engine").expect(200);
      // One statement for the engine, three for the workflows: the pool serves each at once.
      expect(admin).toHaveBeenCalledTimes(1);
      await get("/admin/v1/workflows?counts=active").expect(200);
      expect(admin).toHaveBeenCalledTimes(4);
      expect(engine).not.toHaveBeenCalled();
    } finally {
      admin.mockRestore();
      engine.mockRestore();
    }

    expect(db.$client.options.max).toBe(3);
    const { rows } = await db.execute<{ timeout: string; readOnly: string }>(
      sql`select current_setting('statement_timeout') as timeout, current_setting('default_transaction_read_only') as "readOnly"`,
    );

    expect(rows[0]).toEqual({ timeout: "4s", readOnly: "on" });
    await expect(
      db.execute(sql`update wf.workflows set enabled = enabled where false`),
    ).rejects.toMatchObject({ cause: { code: "25006" } });
  });

  it("keeps its pool read only and its timeout whatever the URL of the database carries", async () => {
    // A hosted Postgres often adds options to the URL, which pg reads over what is given beside.
    const url = new URL(app.get<ApiEnv>(ENV).DATABASE_URL);
    url.searchParams.set("options", "-c search_path=public");
    url.searchParams.set("statement_timeout", "0");
    const db = createDb(url.toString(), undefined, ADMIN_POOL);
    try {
      const { rows } = await db.execute<{ timeout: string; readOnly: string; path: string }>(
        sql`select current_setting('statement_timeout') as timeout, current_setting('default_transaction_read_only') as "readOnly", current_setting('search_path') as path`,
      );

      expect(rows[0]).toEqual({ timeout: "4s", readOnly: "on", path: "public" });
    } finally {
      await db.$client.end();
    }
  });

  it("answers 404 for what does not exist, and 400 for what is no id or no limit", async () => {
    await get(`/admin/v1/runs/${randomUUID()}`).expect(404);
    await get(`/admin/v1/runs/${runId}/steps/nothing`).expect(404);
    await get("/admin/v1/runs/not-an-id").expect(400);
    await get("/admin/v1/runs?limit=0").expect(400);
    await get("/admin/v1/runs?status=asleep").expect(400);
    await get("/admin/v1/runs?status=failed,asleep").expect(400);
    await get("/admin/v1/runs?from=yesterday").expect(400);
    await get("/admin/v1/runs?sort=name").expect(400);
    await get("/admin/v1/runs/facets?minDuration=-1").expect(400);
  });

  it("filters the runs by several workflows and statuses, and counts their facets", async () => {
    const { body } = await get(
      "/admin/v1/runs?workflow=admin-probe-ship,nothing&status=sleeping,failed,completed&sort=duration&order=asc",
    ).expect(200);
    const facets = (await get("/admin/v1/runs/facets?workflow=admin-probe-ship").expect(200)).body;

    expect(body.runs.length).toBeGreaterThanOrEqual(1);
    expect(
      body.runs.every((run: { workflow: string }) => run.workflow === "admin-probe-ship"),
    ).toBe(true);
    expect(facets.workflow["admin-probe-ship"]).toBeGreaterThanOrEqual(1);
    expect(Object.keys(facets)).toEqual(["status", "workflow", "version"]);
  });

  it("gives the statistics of a window: runs by bucket, durations, slowest steps, errors", async () => {
    // One reading of the clock: two would make the window a millisecond longer, a 14th bucket.
    const now = Date.now();
    const from = new Date(now - 60 * 60_000).toISOString();
    const to = new Date(now + 5 * 60_000).toISOString();
    const window = `from=${from}&to=${to}&workflow=admin-probe-ship,admin-probe-charge`;
    const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

    const runs = (await get(`/admin/v1/stats/runs?${window}&bucket=5m`).expect(200)).body;
    const durations = (await get(`/admin/v1/stats/durations?${window}`).expect(200)).body;
    const steps = (await get(`/admin/v1/stats/steps?${window}`).expect(200)).body;
    const errors = (await get(`/admin/v1/stats/errors?${window}&limit=5`).expect(200)).body;

    expect(runs).toMatchObject({ from, to, bucket: "5m" });
    expect(runs.buckets).toHaveLength(13);
    const of = (slug: string) =>
      runs.workflows.find((workflow: { slug: string }) => workflow.slug === slug);
    // The runs of ship sleep for an hour; the one of charge failed.
    expect(sum(of("admin-probe-ship").unfinished)).toBeGreaterThanOrEqual(2);
    expect(sum(of("admin-probe-charge").failed)).toBeGreaterThanOrEqual(1);
    // By the hour, by default.
    expect(durations).toMatchObject({ bucket: "1h", buckets: [from, expect.any(String)] });
    expect(durations.overall.runs).toBeGreaterThanOrEqual(1);
    expect(durations.overall.active.p50).toBeLessThanOrEqual(durations.overall.total.p50);
    expect(steps.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ workflow: "admin-probe-ship", step: "label" }),
        expect.objectContaining({ workflow: "admin-probe-charge", step: "charge" }),
      ]),
    );
    // A sleep and an emission are not steps of the code.
    expect(steps.steps.map((step: { step: string }) => step.step)).not.toContain("nap");
    expect(steps.steps.some((step: { step: string }) => step.step.includes("emit:"))).toBe(false);
    expect(errors.errors[0]).toMatchObject({
      workflow: "admin-probe-charge",
      step: "charge",
      name: "Error",
      message: "card declined",
    });
    expect(sum(errors.errors[0].series)).toBe(errors.errors[0].runs);
  });

  it("refuses a window it cannot count: no start, an end before it, too many buckets", async () => {
    const now = new Date().toISOString();
    const monthAgo = new Date(Date.now() - 30 * 24 * 3_600_000).toISOString();

    await get("/admin/v1/stats/runs").expect(400);
    await get(`/admin/v1/stats/runs?from=${now}&bucket=2h`).expect(400);
    await get(`/admin/v1/stats/errors?from=${now}&limit=0`).expect(400);
    const late = await get(`/admin/v1/stats/durations?from=${now}&to=${monthAgo}`).expect(400);
    const many = await get(`/admin/v1/stats/runs?from=${monthAgo}&bucket=5m`).expect(400);

    expect(late.body.message).toMatch(/ends before it starts/);
    expect(many.body.message).toMatch(/At most 750 buckets/);
    await get(`/admin/v1/stats/steps?from=${monthAgo}`).expect(200);
  });
});

describe("the calls of the workflows run in the request", () => {
  let app: INestApplication;

  @Workflow({
    slug: "admin-probe-refuse",
    trigger: { type: "http" },
    route: { method: "POST", path: "/admin-probe/refuse" },
    input: z.object({}),
  })
  class RefuseWorkflow implements WorkflowRun<object> {
    async run(): Promise<never> {
      // Of Nest, as a service the workflow calls may throw it.
      throw new ForbiddenException("Members only");
    }
  }

  @Module({ providers: [RefuseWorkflow] })
  class MembersModule {}

  beforeAll(async () => {
    app = await startApp({
      env: { ADMIN_API_KEY: ADMIN_TEST_KEY },
      imports: [MembersModule],
    });
    const db = app.get<Db>(DB);
    await db.execute(sql`delete from wf.sync_counts where slug = 'admin-probe-refuse'`);
    await db.execute(sql`delete from wf.sync_failures where slug = 'admin-probe-refuse'`);
  });

  afterAll(async () => {
    await app.close();
  });

  it("counts a refusal apart, and says why, to who has the key", async () => {
    await expect(app.get(Workflows).run(RefuseWorkflow, {})).rejects.toThrow(ForbiddenException);

    const { body } = await asAdmin(app, "get", "/admin/v1/calls").expect(200);
    expect(body.hours).toBe(24);
    expect(
      body.workflows.find((workflow: { slug: string }) => workflow.slug === "admin-probe-refuse"),
    ).toEqual({
      slug: "admin-probe-refuse",
      completed: 0,
      refused: 1,
      failed: 0,
      lastProblem: { at: expect.any(String), status: 403 },
      lastFailedAt: null,
    });
    const path = "/admin/v1/calls/problems?workflow=admin-probe-refuse";
    expect((await asAdmin(app, "get", path).expect(200)).body).toEqual({
      problems: [
        {
          id: expect.any(String),
          at: expect.any(String),
          status: 403,
          message: "Members only",
          traceId: null,
        },
      ],
    });

    await request(app.getHttpServer()).get("/admin/v1/calls").expect(401);
    await request(app.getHttpServer()).get(path).expect(401);
    await asAdmin(app, "get", "/admin/v1/calls/problems").expect(400);
  });
});

describe("the admin API without ADMIN_API_KEY", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startApp({ env: { ADMIN_API_KEY: "" } });
  });

  afterAll(async () => {
    await app.close();
  });

  it("is closed: it answers as a route that does not exist, key or not", async () => {
    const unknown = await request(app.getHttpServer()).get("/admin/v1/nothing-here").expect(404);
    const closed = await request(app.getHttpServer()).get("/admin/v1/runs").expect(404);
    await asAdmin(app, "get", "/admin/v1/app").expect(404);
    await asAdmin(app, "get", "/admin/v1/workflows").expect(404);

    expect(closed.body).toEqual({ ...unknown.body, message: "Cannot GET /admin/v1/runs" });
  });
});
