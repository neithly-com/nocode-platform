import { randomUUID } from "node:crypto";

import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { describe, expect, it } from "vitest";

import {
  ADMIN_FEATURES,
  ADMIN_REVISION,
  createAdmin as adminOf,
  MAX_STEPS,
  StatWindowError,
} from "./admin";
import { beatInstance } from "./instances";
import { MASK } from "./steps";
import { wfEventOccurrences } from "./tables";
import { testEvent, testWorkflow } from "./testing/fixtures";
import { useHarness } from "./testing/harness";

const t = useHarness();

/** A step that gives a date and a bigint, then a long sleep: the run stays asleep. */
const ship = testWorkflow("ship", async (ctx, input) => {
  const label = await ctx.step(
    "label",
    async () => ({ at: new Date("2026-01-02T03:04:05.000Z"), id: 10n }),
    { input: () => input },
  );
  await ctx.sleep("nap", "1h");
  return label;
});
const other = testWorkflow("other", async () => 1);
const paid = testEvent("order.paid");
const awaitPayment = testWorkflow("await-payment", (ctx) =>
  ctx.waitFor("paid", "order.paid", { match: { orderId: 1 }, timeout: "1h" }),
);

async function engine() {
  return t.engine({ workflows: [ship, other, awaitPayment], events: [paid], roles: false });
}

/** The admin API of the app `api`. */
const createAdmin = (db: typeof t.db) => adminOf(db, { app: { id: "api" } });

/** Puts a run in the state a test reads, by the clock of Postgres. */
async function setRun(id: string, columns: SQL) {
  await t.db.execute(sql`update wf.runs set ${columns} where id = ${id}`);
}

describe("the reads of the admin API", () => {
  it("lists the processes of every app, with their commit, their code and whether they still run", async () => {
    const description = { id: "worker", workflows: [] };
    await beatInstance(t.db, {
      id: "0190a3c0-0000-7000-8000-00000000000a",
      app: "worker",
      commit: "4e1f0c2",
      description,
    });

    const { now, instances } = await createAdmin(t.db).instances();

    expect(now).toEqual(expect.any(Date));
    expect(instances).toEqual([
      {
        id: "0190a3c0-0000-7000-8000-00000000000a",
        app: "worker",
        commit: "4e1f0c2",
        description,
        startedAt: expect.any(Date),
        seenAt: expect.any(Date),
        running: true,
      },
    ]);
  });

  it("says its revision, what each revision adds, and which app answers", async () => {
    const meta = await adminOf(t.db, { app: { id: "shipping" } }).meta();

    expect(meta).toEqual({
      api: "admin",
      version: 1,
      revision: 28,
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
      ],
      limits: { runs: 100, steps: MAX_STEPS },
      now: expect.any(Date),
      app: { id: "shipping" },
      branch: null,
      commit: null,
      test: false,
      startedAt: expect.any(Date),
      instance: { id: expect.stringMatching(/^[0-9a-f-]{36}$/) },
    });
    expect([ADMIN_REVISION, ADMIN_FEATURES.length]).toEqual([28, 38]);
    // The access of a person, only in a project people sign in to.
    expect(
      (await adminOf(t.db, { app: { id: "shipping" }, people: true }).meta()).features,
    ).toEqual([...ADMIN_FEATURES, "people", "test.as"]);
    // The commit the app runs, as it was told at its start.
    expect(
      (await adminOf(t.db, { app: { id: "shipping" }, commit: "4e1f0c2a9b" }).meta()).commit,
    ).toBe("4e1f0c2a9b");
    // The process the app gives, as its telemetry names it: its id and its start.
    const instance = { id: "instance-1", startedAt: new Date("2026-01-02T03:04:05.000Z") };
    expect(await adminOf(t.db, { app: { id: "shipping" }, instance }).meta()).toMatchObject({
      instance: { id: "instance-1" },
      startedAt: instance.startedAt,
    });
    // The test mode an app opens in development.
    expect((await adminOf(t.db, { app: { id: "shipping" }, test: true }).meta()).test).toBe(true);
    // The branch the app gives, as its start read it.
    expect(
      (await adminOf(t.db, { app: { id: "shipping" }, branch: "feature/notify" }).meta()).branch,
    ).toBe("feature/notify");
  });

  it("lists the workflows, their versions and their runs by status", async () => {
    const wf = await engine();
    const asleep = await wf.trigger(ship.slug, { order: 1 });
    await wf.trigger(ship.slug, { order: 2 });
    await wf.trigger(other.slug, {});
    await wf.execute(asleep);

    const workflows = await createAdmin(t.db).workflows();

    expect(workflows.map((workflow) => workflow.slug)).toEqual(["await-payment", "other", "ship"]);
    expect(workflows.find((workflow) => workflow.slug === "ship")).toMatchObject({
      enabled: true,
      currentVersion: 1,
      versions: [{ version: 1, status: "active", trigger: "cron" }],
      runs: { pending: 1, sleeping: 1 },
    });
    expect(workflows.find((workflow) => workflow.slug === "await-payment")?.runs).toEqual({});
  });

  it("pages the runs, the most recent first", async () => {
    const wf = await engine();
    const ids = [];
    for (const order of [1, 2, 3]) {
      ids.push(await wf.trigger(ship.slug, { order }));
    }
    const admin = createAdmin(t.db);

    const first = await admin.runs({ limit: 2 });
    const second = await admin.runs({ limit: 2, after: first.next ?? undefined });

    expect(first.runs.map((run) => run.id)).toEqual([ids[2], ids[1]]);
    expect(first.next).toBe(ids[1]);
    expect(second.runs.map((run) => run.id)).toEqual([ids[0]]);
    expect(second.next).toBeNull();
    expect(first.runs[0]).toMatchObject({ workflow: "ship", version: 1, status: "pending" });
  });

  it("filters the runs by workflow and by status", async () => {
    const wf = await engine();
    const asleep = await wf.trigger(ship.slug, {});
    await wf.trigger(ship.slug, {});
    const elsewhere = await wf.trigger(other.slug, {});
    await wf.execute(asleep);
    const admin = createAdmin(t.db);

    expect((await admin.runs({ workflow: other.slug, limit: 10 })).runs.map((r) => r.id)).toEqual([
      elsewhere,
    ]);
    expect((await admin.runs({ status: "sleeping", limit: 10 })).runs.map((r) => r.id)).toEqual([
      asleep,
    ]);
    expect((await admin.runs({ workflow: "nothing", limit: 10 })).runs).toEqual([]);
  });

  /** Three runs a minute apart and more: one of ship running, one of other done, one failed. */
  async function threeRuns() {
    const wf = await engine();
    const running = await wf.trigger(ship.slug, { order: 1 });
    const done = await wf.trigger(other.slug, { customer: "Zoé Martin" });
    const failed = await wf.trigger(other.slug, { customer: "Ali 100%" });
    await setRun(running, sql`status = 'running', created_at = now() - interval '2 hours'`);
    await setRun(
      done,
      sql`status = 'completed', created_at = now() - interval '30 minutes', finished_at = now() - interval '30 minutes' + interval '5 seconds'`,
    );
    await setRun(
      failed,
      sql`status = 'failed', created_at = now() - interval '10 minutes', finished_at = now() - interval '10 minutes' + interval '200 milliseconds', error = '{"name":"Error","message":"The carrier answered 500"}'::jsonb`,
    );
    const admin = createAdmin(t.db);
    const ids = async (filter: Omit<Parameters<typeof admin.runs>[0], "limit">) =>
      (await admin.runs({ limit: 10, ...filter })).runs.map((run) => run.id);
    return { wf, admin, ids, running, done, failed };
  }

  it("filters the runs by several workflows and statuses, a version, a period and a duration", async () => {
    const { ids, running, done, failed } = await threeRuns();
    const hourAgo = new Date(Date.now() - 60 * 60_000);

    expect(await ids({ workflow: [ship.slug, other.slug] })).toEqual([failed, done, running]);
    expect(await ids({ status: ["running", "failed"] })).toEqual([failed, running]);
    expect(await ids({ version: 1 })).toEqual([failed, done, running]);
    expect(await ids({ version: 2 })).toEqual([]);
    expect(await ids({ from: hourAgo })).toEqual([failed, done]);
    expect(await ids({ to: hourAgo })).toEqual([running]);
    // From its start to its end, or to now: the running one has lasted two hours.
    expect(await ids({ minDuration: 1000, maxDuration: 10_000 })).toEqual([done]);
    expect(await ids({ minDuration: 60 * 60_000 })).toEqual([running]);
  });

  it("finds the words of an error and of an input, whatever their case, a % as itself", async () => {
    const { ids, done, failed } = await threeRuns();

    expect(await ids({ error: "CARRIER answered" })).toEqual([failed]);
    expect(await ids({ input: "zoé" })).toEqual([done]);
    expect(await ids({ input: "100%" })).toEqual([failed]);
    expect(await ids({ input: "1_0" })).toEqual([]);
  });

  it("keeps the runs that have a step of a key", async () => {
    const wf = await engine();
    const labelled = await wf.trigger(ship.slug, {});
    await wf.execute(labelled);
    await wf.trigger(ship.slug, {});
    const admin = createAdmin(t.db);

    expect((await admin.runs({ step: "label", limit: 10 })).runs.map((run) => run.id)).toEqual([
      labelled,
    ]);
    expect((await admin.runs({ step: "nothing", limit: 10 })).runs).toEqual([]);
  });

  it("sorts by duration or by start, either way, and pages on by what it sorts by", async () => {
    const { admin, running, done, failed } = await threeRuns();
    const page = (sort: "createdAt" | "duration", order: "asc" | "desc", after?: string) =>
      admin.runs({ sort, order, limit: 2, after });

    const longest = await page("duration", "desc");
    const rest = await page("duration", "desc", longest.next ?? undefined);
    const shortest = await page("duration", "asc");
    const longer = await page("duration", "asc", shortest.next ?? undefined);
    const oldest = await page("createdAt", "asc");
    const later = await page("createdAt", "asc", oldest.next ?? undefined);

    expect(longest.runs.map((run) => run.id)).toEqual([running, done]);
    expect(rest.runs.map((run) => run.id)).toEqual([failed]);
    expect(rest.next).toBeNull();
    // 200 milliseconds, 5 seconds, then the running one, two hours so far.
    expect(shortest.runs.map((run) => run.id)).toEqual([failed, done]);
    expect(shortest.next).toBe(done);
    expect(longer.runs.map((run) => run.id)).toEqual([running]);
    expect(longer.next).toBeNull();
    expect(oldest.runs.map((run) => run.id)).toEqual([running, done]);
    expect(later.runs.map((run) => run.id)).toEqual([failed]);
  });

  it("counts the runs of a filter by status, workflow and version, each without its own condition", async () => {
    const { admin } = await threeRuns();

    expect(await admin.facets({ status: ["failed"] })).toEqual({
      status: { running: 1, completed: 1, failed: 1 },
      workflow: { other: 1 },
      version: { "1": 1 },
    });
    expect(await admin.facets({ workflow: other.slug })).toEqual({
      status: { completed: 1, failed: 1 },
      workflow: { ship: 1, other: 2 },
      version: { "1": 2 },
    });
  });

  it("reads a run and its timeline, without what the steps hold", async () => {
    const wf = await engine();
    const id = await wf.trigger(ship.slug, { order: 7 });
    await wf.execute(id);

    const run = await createAdmin(t.db).run(id);

    expect(run).toMatchObject({ id, workflow: "ship", status: "sleeping", input: { order: 7 } });
    expect(run?.wakeAt).toBeInstanceOf(Date);
    expect(run?.steps.map((step) => [step.key, step.kind, step.status, step.attempts])).toEqual([
      ["label", "step", "completed", 1],
      ["nap", "sleep", "pending", 0],
    ]);
    expect(run?.steps[0]).not.toHaveProperty("output");
    expect(run?.truncated).toBe(false);
  });

  it("gives the first steps of a long timeline, and says when it leaves some out", async () => {
    const wf = await engine();
    const id = await wf.trigger(other.slug, {});
    const addSteps = (from: number, to: number) =>
      t.db.execute(sql`
        insert into wf.steps (run_id, step_key, kind, status)
        select ${id}, 's' || g, 'step', 'completed' from generate_series(${from}::int, ${to}::int) g
      `);
    const admin = createAdmin(t.db);

    await addSteps(1, MAX_STEPS);
    const whole = await admin.run(id);
    await addSteps(MAX_STEPS + 1, MAX_STEPS + 1);
    const cut = await admin.run(id);

    expect([whole?.steps.length, whole?.truncated]).toEqual([MAX_STEPS, false]);
    expect([cut?.steps.length, cut?.truncated]).toEqual([MAX_STEPS, true]);
  });

  it("reads one step, with what it worked on and what it gave, as plain JSON", async () => {
    const wf = await engine();
    const id = await wf.trigger(ship.slug, { order: 7 });
    await wf.execute(id);

    const step = await createAdmin(t.db).step(id, "label");

    expect(step).toMatchObject({
      key: "label",
      status: "completed",
      input: { order: 7 },
      output: { at: "2026-01-02T03:04:05.000Z", id: "10" },
      error: null,
      event: null,
    });
  });

  // The input is kept whole, for a replay: the admin API masks it for whoever reads.
  it("shows no secret of an input or a payload, and finds no run by one", async () => {
    const wf = await engine();
    const given = { email: "ada@example.com", password: 'hu"nter2 hunter2' };
    const id = await wf.trigger(ship.slug, given);
    await wf.execute(id);
    await wf.emit(paid.name, { orderId: 1, apiKey: "sk-1234" });
    const admin = createAdmin(t.db);
    const found = async (input: string) =>
      (await admin.runs({ input, limit: 10 })).runs.map((run) => run.id);

    expect((await admin.run(id))?.input).toEqual({ email: "ada@example.com", password: MASK });
    expect((await admin.step(id, "label"))?.input).toEqual({
      email: "ada@example.com",
      password: MASK,
    });
    expect((await admin.emissions({ limit: 10 })).emissions[0]?.payload).toEqual({
      orderId: 1,
      apiKey: MASK,
    });
    expect(await found("ada@")).toEqual([id]);
    expect(await found("hunter2")).toEqual([]);
  });

  it("finds no run by a secret of any type, nor by what an address hides", async () => {
    const wf = await engine();
    const given = {
      email: "ada@example.com",
      token: 424242,
      callback: "https://bob:letmein@example.com/hook?key=abc123#frag",
      mirror: 'https://bob:open"sesame@example.org/feed',
      secretsOfTheShop: { inner: "deep-value" },
      message: "Open https://example.net/reset?code=xyz789\nor https://eve:pass1@example.net/help",
    };
    const id = await wf.trigger(ship.slug, given);
    const admin = createAdmin(t.db);
    const found = async (input: string) =>
      (await admin.runs({ input, limit: 10 })).runs.map((run) => run.id);

    expect(await found("example.com/hook")).toEqual([id]);
    expect(await found("example.org/feed")).toEqual([id]);
    expect(await found("Open https://example.net/reset")).toEqual([id]);
    const secrets = ["424242", "sesame", "letmein", "abc123", "frag", "deep-value"];
    for (const hidden of [...secrets, "xyz789", "pass1"]) {
      expect(await found(hidden)).toEqual([]);
    }
  });

  it("reads a wait with its event and what the payload must hold", async () => {
    const wf = await engine();
    const id = await wf.trigger(awaitPayment.slug, {});
    await wf.execute(id);

    const step = await createAdmin(t.db).step(id, "paid");

    expect(step).toMatchObject({ kind: "wait", status: "pending", event: "order.paid" });
    expect(step?.match).toEqual({ orderId: 1 });
  });

  it("finds no run and no step that does not exist", async () => {
    const wf = await engine();
    const id = await wf.trigger(other.slug, {});
    const admin = createAdmin(t.db);

    expect(await admin.run(randomUUID())).toBeUndefined();
    expect(await admin.step(id, "nothing")).toBeUndefined();
  });

  it("counts the failures of the last 24 hours by when they failed, not when they started", async () => {
    const wf = await engine();
    const lately = await wf.trigger(other.slug, {});
    const before = await wf.trigger(other.slug, {});
    await wf.trigger(other.slug, {});
    // Woken after a day of sleep, it failed a minute ago.
    await setRun(
      lately,
      sql`status = 'failed', created_at = now() - interval '25 hours', finished_at = now() - interval '1 minute'`,
    );
    await setRun(
      before,
      sql`status = 'failed', created_at = now() - interval '26 hours', finished_at = now() - interval '25 hours'`,
    );

    const workflows = await createAdmin(t.db).workflows({ counts: "active" });

    expect(workflows.find((workflow) => workflow.slug === other.slug)).toMatchObject({
      runs: { pending: 1 },
      recent: { hours: 24, runs: 1, failed: 1 },
    });
  });

  it("says when a run of each workflow last failed, however long ago, and never for none", async () => {
    const wf = await engine();
    const [lately, before, completed] = [
      await wf.trigger(other.slug, {}),
      await wf.trigger(other.slug, {}),
      await wf.trigger(other.slug, {}),
    ];
    await wf.trigger(ship.slug, {});
    await setRun(lately, sql`status = 'failed', finished_at = now() - interval '3 days'`);
    await setRun(before, sql`status = 'failed', finished_at = now() - interval '40 days'`);
    // Finished later than both, but it did not fail.
    await setRun(completed, sql`status = 'completed', finished_at = now()`);

    const workflows = await createAdmin(t.db).workflows({ counts: "active" });

    expect(workflows.find((workflow) => workflow.slug === other.slug)?.lastFailedAt).toEqual(
      (await t.runOf(lately)).finishedAt,
    );
    expect(workflows.find((workflow) => workflow.slug === ship.slug)?.lastFailedAt).toBeNull();
    expect(
      workflows.find((workflow) => workflow.slug === awaitPayment.slug)?.lastFailedAt,
    ).toBeNull();
  });

  it("says how the engine is doing, each count on the rows it stands for", async () => {
    const wf = await engine();
    // A wait an emission answered, then one still open.
    const answered = await wf.trigger(awaitPayment.slug, {});
    await wf.execute(answered);
    await wf.emit(paid.name, { orderId: 1 });
    await wf.dispatchOnce();
    await wf.execute(answered);
    await wf.execute(await wf.trigger(awaitPayment.slug, {}));
    // Recorded as a table trigger does: no dispatcher has handled it.
    await t.insertSilently(paid.name, { orderId: 2 });
    // Asleep, then due a minute ago (overdue), and a second ago (within the catch-up's margin).
    const late = await wf.trigger(ship.slug, {});
    const onTime = await wf.trigger(ship.slug, {});
    await wf.execute(late);
    await wf.execute(onTime);
    await setRun(late, sql`wake_at = now() - interval '1 minute'`);
    await setRun(onTime, sql`wake_at = now() - interval '1 second'`);
    // Held by two workers, one lease of which ran out a minute ago.
    for (const [owner, until] of [
      ["w:1", sql`now() - interval '1 minute'`],
      ["w:2", sql`now() + interval '1 minute'`],
      ["x:1", sql`now() + interval '1 minute'`],
    ] as const) {
      await setRun(
        await wf.trigger(other.slug, {}),
        sql`status = 'running', lease_owner = ${owner}, lease_until = ${until}`,
      );
    }

    const state = await createAdmin(t.db).engine();

    const [silent] = await t.db
      .select({ createdAt: wfEventOccurrences.createdAt })
      .from(wfEventOccurrences)
      .where(sql`${wfEventOccurrences.payload} = ${JSON.stringify({ orderId: 2 })}::jsonb`);
    expect(state).toEqual({
      now: expect.any(Date),
      outbox: { pending: 1, oldest: silent?.createdAt },
      overdue: {
        seconds: 5,
        runs: 1,
        oldest: (await t.runOf(late)).wakeAt,
        workflows: [{ slug: ship.slug, runs: 1, oldest: (await t.runOf(late)).wakeAt }],
      },
      leases: { running: 3, expired: 1 },
      workers: [
        { worker: "w", running: 2 },
        { worker: "x", running: 1 },
      ],
      openWaits: 1,
    });
  });

  it("splits the overdue runs by workflow, every workflow, the oldest first, adding up", async () => {
    // More workflows than the list of the workers keeps: none is left out.
    const many = Array.from({ length: 55 }, (_, index) =>
      testWorkflow(`late-${String(index).padStart(2, "0")}`, async () => 1),
    );
    const wf = await t.engine({ workflows: many, roles: false });
    const ids: string[] = [];
    for (const [index, workflow] of many.entries()) {
      for (let run = 0; run <= index % 3; run += 1) {
        const id = await wf.trigger(workflow.slug, {});
        ids.push(id);
        // The later the workflow, the longer overdue: the list comes out in reverse.
        await setRun(id, sql`wake_at = now() - make_interval(mins => ${index + 1}::int)`);
      }
    }

    const { overdue } = await createAdmin(t.db).engine();

    expect(overdue.workflows.map((workflow) => workflow.slug)).toEqual(
      many.map((workflow) => workflow.slug).toReversed(),
    );
    // One run, two or three by the rank of the workflow: 19 + 2 × 18 + 3 × 18.
    expect(overdue.runs).toBe(109);
    expect(overdue.workflows.reduce((sum, workflow) => sum + workflow.runs, 0)).toBe(overdue.runs);
    expect(overdue.workflows.at(-1)).toMatchObject({ slug: "late-00", runs: 1 });
    // The run created last, the one of the workflow overdue the longest.
    expect(overdue.oldest).toEqual((await t.runOf(ids.at(-1) ?? "")).wakeAt);
    expect(overdue.workflows[0]?.oldest).toEqual(overdue.oldest);
  });

  it("tells an emission from a step, whether the workflow or one of its steps emitted it", async () => {
    const emitting = testWorkflow("emitting", async (ctx) => {
      await ctx.emit(paid.name, { orderId: 1 });
      await ctx.step("notify", async () => {
        await ctx.emit(paid.name, { orderId: 2 });
        return "sent";
      });
      return "done";
    });
    const wf = await t.engine({ workflows: [emitting], events: [paid], roles: false });
    const id = await wf.trigger(emitting.slug, {});
    await wf.execute(id);
    const admin = createAdmin(t.db);

    const steps = (await admin.run(id))?.steps ?? [];

    expect(Object.fromEntries(steps.map((step) => [step.key, [step.kind, step.role]]))).toEqual({
      "emit:order.paid#0": ["step", "emit"],
      notify: ["step", "step"],
      "notify.emit:order.paid#0": ["step", "emit"],
    });
    expect((await admin.step(id, "emit:order.paid#0"))?.role).toBe("emit");
    expect((await admin.step(id, "notify.emit:order.paid#0"))?.role).toBe("emit");
  });

  it("gives the retries of a run, each with the steps it started again as they were (J31)", async () => {
    let fails = true;
    const workflow = testWorkflow("charge", async (ctx) =>
      ctx.step("charge", async () => {
        if (fails) {
          throw new Error("card declined");
        }
        return 1;
      }),
    );
    const wf = await t.engine({ workflows: [workflow], roles: false });
    const admin = createAdmin(t.db);
    const id = await wf.trigger(workflow.slug, {});
    await wf.execute(id);
    const failed = await admin.run(id);
    fails = false;
    await wf.actions.retry(id);
    await wf.execute(id);
    const run = await admin.run(id);

    expect(failed?.retries).toEqual([]);
    expect(run?.retries).toEqual([
      {
        at: expect.any(Date),
        steps: [
          {
            key: "charge",
            attempts: 1,
            startedAt: expect.any(Date),
            finishedAt: expect.any(Date),
            error: { name: "Error", message: "card declined" },
          },
        ],
      },
    ]);
    expect(run?.steps).toEqual([expect.objectContaining({ key: "charge", status: "completed" })]);
  });

  it("gives the run a run relaunches, and the runs that relaunch it (J38)", async () => {
    const workflow = testWorkflow("echo", (ctx, input) => ctx.step("echo", async () => input));
    const wf = await t.engine({ workflows: [workflow], roles: false });
    const admin = createAdmin(t.db);
    const first = await wf.trigger(workflow.slug, { order: 7 });
    await wf.execute(first);
    const second = await wf.actions.relaunch(first);
    await wf.execute(second);
    const third = await wf.actions.relaunch(first);

    const origin = await admin.run(first);
    expect(origin?.relaunchOf).toBeNull();
    // The clock of Postgres in Docker may step back: the order is not asked of it here.
    expect(origin?.relaunches).toHaveLength(2);
    expect(origin?.relaunches).toEqual(
      expect.arrayContaining([
        { id: second, status: "completed", createdAt: expect.any(Date) },
        { id: third, status: "pending", createdAt: expect.any(Date) },
      ]),
    );
    const relaunched = await admin.run(second);
    expect(relaunched?.relaunchOf).toBe(first);
    expect(relaunched?.relaunches).toEqual([]);
  });

  it("gives the turn a run waits for, and the run that has it (K19)", async () => {
    const workflow = {
      ...testWorkflow("booking", (ctx) => ctx.sleep("nap", "1h")),
      oneAtATime: "item",
    };
    const wf = await t.engine({ workflows: [workflow], roles: false });
    const admin = createAdmin(t.db);
    const first = await wf.trigger(workflow.slug, { item: "van" });
    const second = await wf.trigger(workflow.slug, { item: "van" });
    // Nothing is known of its turn before a worker reads its input.
    expect((await admin.run(second))?.turn).toBeNull();
    await wf.execute(first);
    await wf.execute(second);

    expect(await admin.run(second)).toMatchObject({
      status: "pending",
      turn: {
        value: '"van"',
        behind: { id: first, status: "sleeping", createdAt: expect.any(Date) },
      },
    });
    // The one whose turn it is waits for nothing, asleep as it is.
    expect((await admin.run(first))?.turn).toBeNull();
    // A request holds the turn: it is not a run.
    await t.db.execute(sql`update wf.turns set holder = ${randomUUID()}, until = now()`);
    expect((await admin.run(second))?.turn).toEqual({ value: '"van"', behind: null });
    // Its turn now, or that of nobody: it waits for a worker, as any other run.
    await t.db.execute(sql`update wf.turns set holder = ${second}, until = null`);
    expect((await admin.run(second))?.turn).toBeNull();
    await t.db.execute(sql`delete from wf.turns`);
    expect((await admin.run(second))?.turn).toBeNull();
  });

  it("gives the worker that holds a running run, and a compensation as one", async () => {
    const gate = t.gate();
    const held = testWorkflow("held", async (ctx) => {
      await ctx.step("hold", async () => {
        await gate.hold();
        return 1;
      });
    });
    const refunded = testWorkflow("refunded", async (ctx) => {
      await ctx.step("charge", async () => 1, { undo: async () => undefined });
      await ctx.step("ship", async () => {
        throw new Error("no truck");
      });
    });
    const wf = await t.engine({ workflows: [held, refunded], roles: false });
    const admin = createAdmin(t.db);
    const running = await wf.trigger(held.slug, {});
    const execution = wf.execute(running);
    await gate.reached;

    const holding = await admin.run(running);
    const { workers } = await admin.engine();
    gate.release();
    await execution;
    const failed = await wf.trigger(refunded.slug, {});
    await wf.execute(failed);
    const steps = (await admin.run(failed))?.steps ?? [];

    expect(holding).toMatchObject({ status: "running", leaseUntil: expect.any(Date) });
    // A lease is `<worker>:<claim>`.
    expect(holding?.leaseOwner?.split(":")[0]).toBe(wf.workerId);
    expect(workers).toEqual([{ worker: wf.workerId, running: 1 }]);
    expect(Object.fromEntries(steps.map((step) => [step.key, [step.role, step.status]]))).toEqual({
      charge: ["step", "completed"],
      ship: ["step", "failed"],
      "undo:charge": ["undo", "completed"],
    });
  });
});

/** The clock of Postgres, which the runs of a test are dated by. */
async function clock() {
  const { rows } = await t.db.execute<{ now: string }>(sql`select now() as now`);
  return new Date(rows[0]!.now);
}

const minutes = (count: number) => count * 60_000;

/** A row of the journal, dated by the clock of Postgres: `times` gives its start and its end. */
async function addStep(runId: string, key: string, kind: string, status: string, times: SQL) {
  await t.db.execute(
    sql`insert into wf.steps (run_id, step_key, kind, status, started_at, finished_at) values (${runId}, ${key}, ${kind}, ${status}, ${times})`,
  );
}

describe("the statistics of the admin API (revision 8)", () => {
  it("counts the runs started in each bucket, by workflow and by how they ended so far", async () => {
    const wf = await engine();
    const [running, done, failed, cancelled, before] = [
      await wf.trigger(ship.slug, { order: 1 }),
      await wf.trigger(other.slug, {}),
      await wf.trigger(other.slug, {}),
      await wf.trigger(other.slug, {}),
      await wf.trigger(other.slug, {}),
    ];
    await setRun(running, sql`status = 'sleeping', created_at = now() - interval '150 minutes'`);
    await setRun(
      done,
      sql`status = 'completed', created_at = now() - interval '90 minutes', finished_at = now()`,
    );
    await setRun(
      failed,
      sql`status = 'failed', created_at = now() - interval '10 minutes', finished_at = now()`,
    );
    await setRun(
      cancelled,
      sql`status = 'cancelled', created_at = now() - interval '100 minutes', finished_at = now()`,
    );
    // Started before the window: not counted, even though it ended in it.
    await setRun(
      before,
      sql`status = 'completed', created_at = now() - interval '5 hours', finished_at = now()`,
    );
    const now = await clock();
    const from = new Date(now.getTime() - minutes(180));
    const to = new Date(now.getTime() + minutes(1));
    const admin = createAdmin(t.db);

    const stats = await admin.runStats({ from, to, bucket: "1h" });
    const shipOnly = await admin.runStats({ from, to, bucket: "1h", workflow: [ship.slug] });

    expect(stats).toEqual({
      from,
      to,
      bucket: "1h",
      // From `from`, an hour each, the last one cut by `to`.
      buckets: [0, 60, 120, 180].map((at) => new Date(from.getTime() + minutes(at))),
      workflows: [
        {
          slug: other.slug,
          completed: [0, 1, 0, 0],
          failed: [0, 0, 1, 0],
          cancelled: [0, 1, 0, 0],
          unfinished: [0, 0, 0, 0],
          refused: [0, 0, 0, 0],
        },
        {
          slug: ship.slug,
          completed: [0, 0, 0, 0],
          failed: [0, 0, 0, 0],
          cancelled: [0, 0, 0, 0],
          unfinished: [1, 0, 0, 0],
          refused: [0, 0, 0, 0],
        },
      ],
    });
    expect(shipOnly.workflows.map((workflow) => workflow.slug)).toEqual([ship.slug]);
  });

  it("ends a window now, by the clock of Postgres, when it is given no end", async () => {
    const now = await clock();
    const from = new Date(now.getTime() - minutes(30));

    const stats = await createAdmin(t.db).runStats({ from, bucket: "5m" });

    // Now again by Postgres, a moment later (its clock can step back a little in Docker).
    expect(Math.abs(stats.to.getTime() - now.getTime())).toBeLessThan(minutes(1));
    expect(stats.buckets.length).toBe(
      Math.ceil((stats.to.getTime() - from.getTime()) / minutes(5)),
    );
    expect(stats.workflows).toEqual([]);
  });

  it("refuses a window that ends before it starts, or that holds too many buckets", async () => {
    const admin = createAdmin(t.db);
    const now = await clock();
    const monthAgo = new Date(now.getTime() - 30 * 24 * minutes(60));

    await expect(
      admin.runStats({ from: now, to: new Date(now.getTime() - 1), bucket: "1h" }),
    ).rejects.toThrow(StatWindowError);
    await expect(admin.durationStats({ from: now, to: now, bucket: "1h" })).rejects.toThrow(
      StatWindowError,
    );
    // 8 640 buckets of 5 minutes in 30 days: too many. By the hour, 720 fit.
    await expect(admin.errorStats({ from: monthAgo, to: now, bucket: "5m" })).rejects.toThrow(
      /At most 750 buckets/,
    );
    expect((await admin.runStats({ from: monthAgo, to: now, bucket: "1h" })).buckets).toHaveLength(
      720,
    );
    await expect(admin.stepStats({ from: now, to: new Date(now.getTime() - 1) })).rejects.toThrow(
      StatWindowError,
    );
  });

  it("gives the percentiles of how long the ended runs lasted, in all and without their pauses", async () => {
    const wf = await engine();
    const slept = await wf.trigger(ship.slug, { order: 1 });
    const quick = await wf.trigger(other.slug, {});
    const running = await wf.trigger(other.slug, {});
    // Ten minutes, eight of them asleep. The instants stay away from the edges of the buckets,
    // as the clock moves between two statements.
    await setRun(
      slept,
      sql`status = 'completed', created_at = now() - interval '52 minutes', finished_at = now() - interval '42 minutes'`,
    );
    await addStep(
      slept,
      "nap",
      "sleep",
      "completed",
      sql`now() - interval '51 minutes', now() - interval '43 minutes'`,
    );
    await addStep(
      slept,
      "label",
      "step",
      "completed",
      sql`now() - interval '52 minutes', now() - interval '51 minutes'`,
    );
    // Failed after four seconds, without a pause.
    await setRun(
      quick,
      sql`status = 'failed', created_at = now() - interval '33 minutes', finished_at = now() - interval '33 minutes' + interval '4 seconds'`,
    );
    // Not ended: no duration yet.
    await setRun(running, sql`status = 'running', created_at = now() - interval '20 minutes'`);
    const now = await clock();
    const from = new Date(now.getTime() - minutes(60));

    const stats = await createAdmin(t.db).durationStats({
      from,
      to: new Date(now.getTime() + minutes(1)),
      bucket: "5m",
    });

    expect(stats.buckets).toHaveLength(13);
    expect(stats.runs).toEqual([0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    expect([stats.total.p50[1], stats.active.p50[1], stats.active.p99[1]]).toEqual([
      minutes(10),
      minutes(2),
      minutes(2),
    ]);
    expect([stats.total.p95[5], stats.active.p95[5]]).toEqual([4000, 4000]);
    // An empty bucket has no percentile, rather than a zero.
    expect([stats.total.p50[0], stats.active.p99[0]]).toEqual([null, null]);
    // Over the window: between the two runs, interpolated.
    expect(stats.overall).toEqual({
      runs: 2,
      total: { p50: (minutes(10) + 4000) / 2, p95: 570_200, p99: 594_040 },
      active: { p50: (minutes(2) + 4000) / 2, p95: 114_200, p99: 118_840 },
    });
  });

  it("counts a pause that never ended up to the end of its run", async () => {
    const wf = await engine();
    const given = await wf.trigger(other.slug, {});
    // Failed after twenty minutes, while it waited for ten of them: fixed instants, exact.
    await setRun(
      given,
      sql`status = 'failed', created_at = '2026-01-01T10:00:00Z', finished_at = '2026-01-01T10:20:00Z'`,
    );
    await addStep(given, "paid", "wait", "pending", sql`'2026-01-01T10:10:00Z', null`);

    const { overall } = await createAdmin(t.db).durationStats({
      from: new Date("2026-01-01T09:30:00Z"),
      to: new Date("2026-01-01T11:00:00Z"),
      bucket: "1h",
    });

    expect([overall.total.p50, overall.active.p50]).toEqual([minutes(20), minutes(10)]);
  });

  it("ranks the steps of the code by their 95th percentile, each once whatever its repetitions", async () => {
    const wf = await engine();
    const first = await wf.trigger(ship.slug, { order: 1 });
    const second = await wf.trigger(ship.slug, { order: 2 });
    const quick = await wf.trigger(other.slug, {});
    const old = await wf.trigger(other.slug, {});
    await setRun(first, sql`status = 'completed', created_at = now() - interval '30 minutes'`);
    await setRun(second, sql`status = 'failed', created_at = now() - interval '20 minutes'`);
    await setRun(quick, sql`status = 'completed', created_at = now() - interval '10 minutes'`);
    // Started before the window: its steps are not counted.
    await setRun(old, sql`status = 'completed', created_at = now() - interval '3 hours'`);
    const at = (start: number, seconds: number) =>
      sql`now() - make_interval(mins => ${start}), now() - make_interval(mins => ${start}) + make_interval(secs => ${seconds})`;
    await addStep(first, "label", "step", "completed", at(30, 2));
    // A repetition of the same step of the code.
    await addStep(first, "label#2", "step", "completed", at(29, 4));
    await addStep(second, "label", "step", "failed", at(20, 6));
    // Neither a sleep, nor a compensation, nor an emission, nor a step that has not ended.
    await addStep(first, "nap", "sleep", "completed", at(28, 600));
    await addStep(second, "undo:label", "step", "completed", at(19, 900));
    await addStep(second, "label.emit:order.paid#0", "step", "completed", at(19, 900));
    await addStep(quick, "call", "step", "running", sql`now() - interval '10 minutes', null`);
    await addStep(quick, "sum", "step", "completed", at(10, 1));
    await addStep(old, "sum", "step", "completed", at(180, 3600));
    const now = await clock();
    const admin = createAdmin(t.db);
    const window = { from: new Date(now.getTime() - minutes(60)), to: now };

    const { steps } = await admin.stepStats(window);
    const limited = await admin.stepStats({ ...window, limit: 1, workflow: [other.slug] });

    expect(steps).toEqual([
      {
        workflow: ship.slug,
        step: "label",
        count: 3,
        runs: 2,
        p50: 4000,
        p95: 5800,
        p99: 5960,
        max: 6000,
      },
      {
        workflow: other.slug,
        step: "sum",
        count: 1,
        runs: 1,
        p50: 1000,
        p95: 1000,
        p99: 1000,
        max: 1000,
      },
    ]);
    expect(limited.steps.map((step) => step.step)).toEqual(["sum"]);
  });

  it("groups the failures of a window by workflow, step and error, with their count per bucket", async () => {
    const wf = await engine();
    const runs = await Promise.all(
      Array.from({ length: 5 }, (_, order) => wf.trigger(other.slug, { order })),
    );
    const [early, late, slept, apart, outside] = runs as [string, string, string, string, string];
    const failure = (finished: number, message: string) =>
      sql`status = 'failed', created_at = now() - make_interval(mins => ${finished + 1}), finished_at = now() - make_interval(mins => ${finished}), error = ${JSON.stringify({ name: "Error", message })}::jsonb`;
    // Away from the edges of the buckets, as the clock moves between two statements.
    await setRun(early, failure(52, "The carrier answered 500"));
    await setRun(late, failure(3, "The carrier answered 500"));
    // Started a day before, it failed in the window: counted by when it failed.
    await setRun(
      slept,
      sql`status = 'failed', created_at = now() - interval '1 day', finished_at = now() - interval '7 minutes', error = '{"name":"Error","message":"The carrier answered 500"}'::jsonb`,
    );
    // Failed outside any step: no step to name.
    await setRun(apart, failure(40, "Out of stock"));
    await setRun(outside, failure(120, "The carrier answered 500"));
    for (const id of [early, late, slept]) {
      await addStep(
        id,
        "call#2",
        "step",
        "failed",
        sql`now() - interval '2 hours', now() - interval '2 hours'`,
      );
    }
    // A compensation that failed too is not the step that failed.
    await addStep(late, "undo:call", "step", "failed", sql`now(), now()`);
    const now = await clock();
    const from = new Date(now.getTime() - minutes(60));
    const admin = createAdmin(t.db);

    const stats = await admin.errorStats({ from, to: now, bucket: "1h", limit: 10 });
    const first = await admin.errorStats({ from, to: now, bucket: "5m", limit: 1 });

    expect(stats).toMatchObject({ failed: 4, groups: 2, buckets: [from] });
    expect(stats.errors).toEqual([
      {
        workflow: other.slug,
        step: "call",
        name: "Error",
        message: "The carrier answered 500",
        runs: 3,
        first: expect.any(Date),
        last: expect.any(Date),
        series: [3],
      },
      {
        workflow: other.slug,
        step: null,
        name: "Error",
        message: "Out of stock",
        runs: 1,
        first: expect.any(Date),
        last: expect.any(Date),
        series: [1],
      },
    ]);
    // From the first failure, 52 minutes ago, to the last, 3 minutes ago.
    const { first: earliest, last: latest } = stats.errors[0]!;
    expect(Math.round((latest!.getTime() - earliest!.getTime()) / minutes(1))).toBe(49);
    expect(first.errors).toHaveLength(1);
    expect(first.groups).toBe(2);
    // By 5 minutes from an hour ago: 52 minutes ago in the second, 7 and 3 minutes ago in the
    // last two.
    expect(first.errors[0]!.series).toEqual([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  });

  it("groups two failures whose messages differ only after their first 300 characters", async () => {
    const wf = await engine();
    const runs = await Promise.all(
      Array.from({ length: 3 }, (_, order) => wf.trigger(other.slug, { order })),
    );
    const head = "The carrier refused the parcel: ".padEnd(300, "x");
    const messages = [`${head} (order 1)`, `${head} (order 2)`, `y${head.slice(1)}`];
    for (const [index, id] of runs.entries()) {
      await setRun(
        id,
        sql`status = 'failed', created_at = now() - interval '11 minutes', finished_at = now() - interval '10 minutes', error = ${JSON.stringify({ name: "Error", message: messages[index] })}::jsonb`,
      );
    }
    const now = await clock();
    const admin = createAdmin(t.db);

    const stats = await admin.errorStats({
      from: new Date(now.getTime() - minutes(60)),
      to: now,
      bucket: "1h",
      limit: 10,
    });

    expect(stats).toMatchObject({ failed: 3, groups: 2 });
    // The two that differ after 300 characters together, under those 300 characters.
    expect(stats.errors.map(({ message, runs }) => ({ message, runs }))).toEqual([
      { message: head, runs: 2 },
      { message: messages[2], runs: 1 },
    ]);
  });
});

describe("the list of the runs of every workflow", () => {
  /** The SQL `runs` sends to Postgres for `filter`, with its parameters. */
  async function queryOf(filter: Parameters<ReturnType<typeof createAdmin>["runs"]>[0]) {
    const sent: { query: string; params: unknown[] }[] = [];
    const watched = drizzle({
      client: t.db.$client,
      logger: { logQuery: (query, params) => sent.push({ query, params }) },
    });
    await createAdmin(watched as unknown as typeof t.db).runs(filter);
    const query = sent.find((entry) => / from "wf"\."runs"/.test(entry.query));
    if (!query) throw new Error("runs sent no query on wf.runs");
    return query;
  }

  interface PlanNode {
    "Node Type": string;
    "Relation Name"?: string;
    "Index Name"?: string;
    Plans?: PlanNode[];
  }
  const nodesOf = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodesOf)];

  /** The plan of a query, the sequential scans set aside: the table is nearly empty here. */
  async function planOf({ query, params }: { query: string; params: unknown[] }) {
    const client = await t.db.$client.connect();
    try {
      await client.query("begin");
      await client.query("set local enable_seqscan = off");
      const { rows } = await client.query<{ "QUERY PLAN": unknown }>(
        `explain (format json) ${query}`,
        params,
      );
      return (rows[0]!["QUERY PLAN"] as { Plan: PlanNode }[])[0]!.Plan;
    } finally {
      await client.query("rollback");
      client.release();
    }
  }

  // The index on (created_at desc, id desc) gives the order and the next page: without it,
  // Postgres sorts every run of the app at each page.
  it("reads its order off an index, a page and the next one, with no sort", async () => {
    const runs = await (await engine()).trigger("other", {});
    const first = await planOf(await queryOf({ limit: 20 }));
    const next = await planOf(await queryOf({ limit: 20, after: runs }));
    for (const plan of [first, next]) {
      const nodes = nodesOf(plan);
      // The next page finds where the last one ended by its id, through the primary key.
      const scan = nodes.find(
        (node) => node["Relation Name"] === "runs" && /created_at/.test(node["Index Name"] ?? ""),
      );
      expect(scan?.["Node Type"]).toMatch(/^Index (Only )?Scan$/);
      expect(nodes.map((node) => node["Node Type"])).not.toContain("Sort");
    }
  });
});
