import { createHash, randomUUID } from "node:crypto";

import { and, asc, eq, inArray, isNull, or, type SQL, sql, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";

import type { Json } from "./codec";
import type { WorkflowDb } from "./context";
import { alive, INSTANCE_RUNNING_MS, keepsVersion } from "./instances";
import type { EventDefinition, WorkflowDefinition } from "./registry";
import {
  wfEventOccurrences,
  wfEvents,
  wfIdempotencyKeys,
  wfRuns,
  wfSteps,
  wfWorkflows,
  wfWorkflowVersions,
} from "./tables";
import type { StoredResponse } from "./tables/idempotency-keys";
import type { Turn } from "./turns";
import type { WakeUp } from "./wake";

export type RunRow = typeof wfRuns.$inferSelect;
export type StepRow = typeof wfSteps.$inferSelect;
/** A key of a workflow run in a request. */
export interface KeyName {
  slug: string;
  /** Who sends it; empty when nothing says who. */
  scope: string;
  key: string;
}

/** What taking a key found. */
export type KeyClaim =
  | { kind: "claimed" }
  | { kind: "gone" }
  | { kind: "running"; requestHash: string }
  /** Its writes are committed and no answer is kept yet; `lapsed`: none ever will be. */
  | { kind: "committed"; requestHash: string; lapsed: boolean }
  | { kind: "done"; requestHash: string; response: StoredResponse };

export type ClaimedRun = RunRow & { leaseOwner: string };

/** The channel the dispatcher listens on. */
export const EMISSIONS_CHANNEL = "wf_emissions";

/**
 * The clock of every decision. Not `now()`: that is the start of the transaction, and a step in
 * the transaction of its checkpoint may have been running for longer than its lease.
 */
const CLOCK = sql`clock_timestamp()`;

/** The statuses of a run that is not over. */
const UNFINISHED_STATUSES = [
  "pending",
  "running",
  "sleeping",
  "waiting",
  "paused",
  "blocked",
] as const;

/**
 * The steps a retry of a failed run starts again: those that failed with no `catch` or `finally`
 * around them that ran a step. None (`undefined`) when the run handled its failure: a
 * compensation ran, or every step that failed was handled. Their effects took place: the step done
 * again after them would find the data half undone. A step handled earlier in the run stays as it
 * is: done again, it would change the path the run took. Keys are scoped by their block:
 * `<try>.try.<step>`, `<try>.catch.<step>`, `<try>.finally.<step>`.
 */
export function retriedSteps(keys: readonly string[], failed: readonly string[]) {
  if (keys.some((key) => key.startsWith("undo:"))) {
    return undefined;
  }
  const handlers = keys.flatMap((key) =>
    [...key.matchAll(/\.(?:catch|finally)\./g)].map(({ index }) => key.slice(0, index)),
  );
  const unhandled = failed.filter(
    (step) => !handlers.some((block) => step.startsWith(`${block}.try.`)),
  );
  return failed.length > 0 && unhandled.length === 0 ? undefined : unhandled;
}

/** Once per statement: an index can compare with a sub-select, not with a volatile function. */
const STATEMENT_CLOCK = sql`(select clock_timestamp())`;

/** Orders text by code unit, the same in every process whatever its locale. */
/** The idempotency key of a run `launch` started holds the run that launched it: its one group. */
const LAUNCHED_BY = String.raw`^[^:]+:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(?:.*\.)?launch:`;

/** The run that started this one, by an emission or a `launch`: null if neither did. */
function parentOfRun(runId: SQL): SQL {
  return sql`(
    select coalesce(o.source_run_id, substring(r.idempotency_key from ${LAUNCHED_BY})::uuid)
    from wf.runs r
    left join wf.event_occurrences o on o.id = r.trigger_occurrence_id
    where r.id = ${runId}
  )`;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One definition for what the catch-up task wakes and what a claim accepts. A claim that blocks
 * on a row lock keeps the time it started with: at worst it refuses, and the next catch-up wakes
 * the run again. The statuses are literals: Postgres cannot prove a partial index from a parameter.
 */
const DUE = sql`${wfRuns.status} in ('pending', 'sleeping', 'waiting') and ${wfRuns.wakeAt} <= ${STATEMENT_CLOCK}`;
const LEASE_EXPIRED = sql`${wfRuns.status} = 'running' and ${wfRuns.leaseUntil} <= ${STATEMENT_CLOCK}`;

/**
 * The statuses of a run its worker holds: `running`, and those the admin API gives a run in
 * flight, which keeps its lease until its step is recorded. A run paused or cancelled
 * whose worker died needs no one: its lease is not taken over, as `LEASE_EXPIRED` says.
 */
const HELD_STATUSES = ["running", "paused", "cancelled"] as const;

/**
 * Whether processes write themselves in `wf.instances` and none of those alive keeps the code of
 * a version. With no process written, nothing says the version is absent.
 */
function absentVersion(slug: SQL, version: SQL): SQL {
  return sql`exists (select 1 from wf.instances i where ${alive(sql`i.seen_at`)})
    and not exists (
      select 1 from wf.instances i
      where ${alive(sql`i.seen_at`)} and ${keepsVersion(sql`i.description`, slug, version)}
    )`;
}

/** Stopped from the admin API: what the worker writes after it does not change it back. */
const STOPPED = sql`${wfRuns.status} in ('paused', 'cancelled')`;

/**
 * Whether the worker of a run still holds it, its step in flight not finished. The time of the
 * statement: every expression of an update reads it the same.
 */
const LEASE_HELD = sql<boolean>`(${wfRuns.leaseOwner} is not null and ${wfRuns.leaseUntil} > statement_timestamp())`;

/** What an action of the admin API gives back: the run as it now is. */
const ACTED = { status: wfRuns.status, stopping: sql<boolean>`(${STOPPED} and ${LEASE_HELD})` };

/**
 * Whether someone has the turn of a row `t` of `wf.turns`: a run until it is over, its step in
 * flight included when it was cancelled during it; the call of a request for the time it renews.
 */
const TURN_HELD = sql`(case when t.until is not null then t.until > ${CLOCK} else exists (
    select 1 from wf.runs h
    where h.id = t.holder
      and (h.status in (${sql.raw(UNFINISHED_STATUSES.map((status) => `'${status}'`).join(", "))})
        or coalesce(h.lease_until > ${CLOCK}, false))
  ) end)`;

function clockPlus(milliseconds: number): SQL {
  return sql`${CLOCK} + ${milliseconds}::double precision * interval '1 millisecond'`;
}

/**
 * A `wake_at` as a wake-up carries it (`WakeUp.dueAt`): in UTC whatever the session, and to the
 * microsecond, as the claim compares it for equality. A `Date` would lose the microseconds.
 */
function dueAtOf(wakeAt: SQLWrapper): SQL<string> {
  return sql<string>`to_char(${wakeAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/**
 * The rule of `waitFor`: an emission `o` answers a wait if it came since the start of the run,
 * before the timeout, and contains the match. `settleWait` and `releaseWaits` must agree, or an
 * emission could be seen by neither. Parameters, not a fixed fragment: `settleWait` passes the
 * values of one wait so that the indexes of `o` apply, the dispatcher the columns of all waits.
 */
function answersWait(sinceStart: SQL, timeout: SQL, matches: SQL): SQL {
  return sql`${sinceStart} and o.created_at <= ${timeout} and ${matches}`;
}

/**
 * "Since the start of the run": by the order of the emissions, which the clock of Postgres cannot
 * upset when it goes back. A run older than that order has no `emissions_after`: `created_at`
 * judges it. The timeout stays on the clock: going back, it makes an emission look earlier, so it
 * may take one late by the size of the step, never miss one in time.
 *
 * In three forms of the one rule: the place of one run, known (`settleWait`, on the index of
 * `seq`), unknown, or the columns of each run (`releaseWaits`).
 */
function cameSinceStart(run: { emissionsAfter: SQL | number | null; createdAt: SQL }): SQL {
  if (typeof run.emissionsAfter === "number") {
    return sql`o.seq > ${run.emissionsAfter}`;
  }
  if (run.emissionsAfter === null) {
    return sql`o.created_at >= ${run.createdAt}`;
  }
  return sql`(case when ${run.emissionsAfter} is null then o.created_at >= ${run.createdAt}
    else o.seq > ${run.emissionsAfter} end)`;
}

/**
 * The last `seq` given to an emission, committed or not: an emission recorded after this reading
 * gets a larger one. A sequence reads in constant time, where `max(seq)` would need an index.
 */
const LAST_EMISSION = sql`coalesce(pg_sequence_last_value(pg_get_serial_sequence('wf.event_occurrences', 'seq')::regclass), 0)`;

/** An emission releases one wait per run at most. */
function notConsumed(runId: SQLWrapper | string, occurrenceId: SQLWrapper | string): SQL {
  return sql`not exists (
    select 1 from wf.steps used
    where used.run_id = ${runId} and used.matched_occurrence_id = ${occurrenceId}
  )`;
}

/** What a wait becomes once an emission answers it. */
function releasedBy(occurrenceId: string) {
  return {
    status: "completed" as const,
    matchedOccurrenceId: occurrenceId,
    output: sql`(select ${wfEventOccurrences.payload} from ${wfEventOccurrences} where ${wfEventOccurrences.id} = ${occurrenceId})`,
    finishedAt: CLOCK,
  };
}

function stepIs(runId: string, stepKey: string) {
  return and(eq(wfSteps.runId, runId), eq(wfSteps.stepKey, stepKey));
}

/** The row of a statement that always returns one: without it, the engine is wrong. */
function single<T>(rows: T[]): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error("The statement returned no row");
  }
  return row;
}

/** The checkpoint found that its worker no longer holds the lease. */
export class LeaseLost extends Error {
  constructor() {
    super("The lease of the run was lost");
    this.name = "LeaseLost";
  }
}

/**
 * A workflow that takes no new run: cut in the console, or one the engine never recorded. Told
 * apart from a fault: whoever asked for the run is answered why, not a 500.
 */
export class WorkflowUnavailable extends Error {
  constructor(slug: string) {
    super(`Workflow ${slug} is unknown or disabled`);
    this.name = "WorkflowUnavailable";
  }
}

const FINAL_STEP_STATUSES = new Set<StepRow["status"]>(["completed", "failed", "skipped"]);

export interface StepWrite {
  status: StepRow["status"];
  kind?: StepRow["kind"];
  attempts?: number;
  interruptions?: number;
  output?: Json;
  error?: Json;
  /** What the journal shows of what the step works on. */
  input?: Json | undefined;
  /** The step is due in that long, counted by Postgres from this write. */
  wakeInMs?: number;
  /** The function of the step ran in the transaction of this write. */
  startedWithTransaction?: boolean;
}

/** What `writeStepHeld` can write: the step of a function, started or done. */
export type HeldStepWrite = Pick<
  StepWrite,
  "status" | "attempts" | "interruptions" | "output" | "error" | "input"
>;

/**
 * Every statement of the engine. A write of a worker that goes with others takes a transaction in
 * which the caller has already passed `guard`: the run row is locked first, the step row after
 * it. A single-statement write carries its own condition (`holdsLease`). The dispatcher holds no
 * lease: `releaseWaits` locks the runs itself, in the same order.
 */
export class Store {
  readonly db: WorkflowDb;
  private readonly workerId: string;
  private readonly leaseMs: number;
  /**
   * The runs this engine has the code for: of its workflows, at one of its versions. Another app
   * may share the database: what it runs is due in Postgres all the same, and its own catch-up
   * wakes it. A run of a version no app has the code for any more is left alone: woken, it would
   * not be claimed, stay due, and fill every batch of the catch-up before the runs it can take.
   */
  private readonly own: SQL<boolean>;

  constructor(
    db: WorkflowDb,
    workerId: string,
    leaseMs: number,
    workflows: readonly Pick<WorkflowDefinition, "slug" | "version">[],
  ) {
    this.db = db;
    this.workerId = workerId;
    this.leaseMs = leaseMs;
    const slugs = workflows.map((workflow) => workflow.slug);
    const versions = workflows.map((workflow) => workflow.version);
    this.own = sql<boolean>`(workflow_id, version) in (
      select w.id, k.version
      from unnest(${sql.param(slugs)}::text[], ${sql.param(versions)}::int[]) k(slug, version)
      join wf.workflows w using (slug)
    )`;
  }

  transaction<T>(work: (tx: WorkflowDb) => Promise<T>): Promise<T> {
    return this.db.transaction(work);
  }

  /**
   * The same store over a transaction of the caller: what a workflow run in it writes commits or
   * rolls back with that transaction, and its own transactions are savepoints of it. A copy rather
   * than a second constructor, so that the filter of the workflows it owns is built once.
   */
  within(tx: WorkflowDb): Store {
    const copy = Object.create(this) as Store;
    Object.defineProperty(copy, "db", { value: tx });
    return copy;
  }

  // The catalog.

  /**
   * Mirrors the code. In a fixed order, as several processes may do it at once: by code unit,
   * as `localeCompare` would follow the locale of each process.
   */
  async sync(workflows: readonly WorkflowDefinition[], events: readonly EventDefinition[]) {
    await this.transaction(async (tx) => {
      for (const event of events.toSorted((a, b) => byText(a.name, b.name))) {
        const values = {
          source: event.source,
          payloadSchema: z.toJSONSchema(event.schema, { unrepresentable: "any" }) as Json,
          description: event.description,
        };
        await tx
          .insert(wfEvents)
          .values({ name: event.name, ...values })
          .onConflictDoUpdate({ target: wfEvents.name, set: values });
      }
      const ordered = workflows.toSorted((a, b) => byText(a.slug, b.slug) || a.version - b.version);
      for (const workflow of ordered) {
        await this.syncWorkflow(tx, workflow);
      }
    });
  }

  private async syncWorkflow(tx: WorkflowDb, workflow: WorkflowDefinition) {
    const { id: workflowId } = single(
      await tx
        .insert(wfWorkflows)
        .values({ slug: workflow.slug, name: workflow.name, currentVersion: workflow.version })
        .onConflictDoUpdate({
          target: wfWorkflows.slug,
          // Only ever up: an instance of former code that starts late in a rolling
          // deploy does not give the new runs back to an older version. Versions come in
          // ascending order, so the highest of the code is written last; the HTTP version of a
          // workflow that was durable is its highest too.
          set: {
            name: workflow.name,
            currentVersion: sql`greatest(${wfWorkflows.currentVersion}, excluded.current_version)`,
            updatedAt: CLOCK,
          },
        })
        .returning({ id: wfWorkflows.id }),
    );
    const version = {
      definition: workflow.definition as Json,
      hash: createHash("sha256")
        .update(JSON.stringify([workflow.definition, workflow.trigger]))
        .digest("hex"),
      triggerType: workflow.trigger.type,
      triggerEventId:
        workflow.trigger.type === "event" ? await this.eventId(tx, workflow.trigger.event) : null,
    };
    await tx
      .insert(wfWorkflowVersions)
      .values({ workflowId, version: workflow.version, status: "active", ...version })
      .onConflictDoUpdate({
        target: [wfWorkflowVersions.workflowId, wfWorkflowVersions.version],
        set: version,
      });
  }

  private async eventId(tx: WorkflowDb, name: string): Promise<string> {
    const [event] = await tx
      .select({ id: wfEvents.id })
      .from(wfEvents)
      .where(eq(wfEvents.name, name));
    if (!event) {
      throw new Error(`Unknown event: ${name}`);
    }
    return event.id;
  }

  // Runs.

  /**
   * A new run is due at once: the catch-up task sees it, should its wake-up never arrive. Its
   * `emissions_after` marks where its `waitFor` starts looking.
   */
  async createRun(
    slug: string,
    input: Json,
    idempotencyKey?: string,
    relaunchOf?: string,
  ): Promise<WakeUp> {
    // The column is unique across workflows, and a key belongs to one of them.
    const key = idempotencyKey === undefined ? null : `${slug}:${idempotencyKey}`;
    const { rows } = await this.db.execute<{ id: string; due_at: string }>(sql`
      insert into wf.runs
        (workflow_id, version, status, input, idempotency_key, wake_at, emissions_after,
          relaunch_of)
      select id, current_version, 'pending', ${JSON.stringify(input)}::jsonb, ${key}, ${CLOCK},
        ${LAST_EMISSION}, ${relaunchOf ?? null}::uuid
      from wf.workflows where slug = ${slug} and enabled
      on conflict (idempotency_key) do nothing
      returning id, ${dueAtOf(sql`wake_at`)} as due_at
    `);
    if (rows[0]) {
      return { runId: rows[0].id, dueAt: rows[0].due_at };
    }
    const [existing] = key
      ? await this.db.select({ id: wfRuns.id }).from(wfRuns).where(eq(wfRuns.idempotencyKey, key))
      : [];
    if (!existing) {
      throw new WorkflowUnavailable(slug);
    }
    // Without `dueAt`: it may have gone to sleep since, and only the clock can tell.
    return { runId: existing.id };
  }

  /** What a run was started with, as stored: « Relancer avec la même entrée ». */
  async inputOf(runId: string) {
    const row = single(
      await this.db.select({ input: wfRuns.input }).from(wfRuns).where(eq(wfRuns.id, runId)),
    );
    return row.input;
  }

  async workflowOf(runId: string) {
    const [row] = await this.db
      .select({ slug: wfWorkflows.slug, version: wfRuns.version })
      .from(wfRuns)
      .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
      .where(eq(wfRuns.id, runId));
    return row;
  }

  /**
   * Blocks a run due, or whose lease has expired, when its version is in the code of no process
   * alive: no worker would ever take it. Gives whether it was blocked.
   */
  async block(runId: string): Promise<boolean> {
    const { rows } = await this.db.execute<{ id: string }>(sql`
      update wf.runs r set status = 'blocked', lease_owner = null, lease_until = null
      from wf.workflows w
      where r.id = ${runId} and w.id = r.workflow_id
        and ((r.status in ('pending', 'sleeping', 'waiting') and r.wake_at <= ${CLOCK})
          or (r.status = 'running' and r.lease_until <= ${CLOCK}))
        and ${absentVersion(sql`w.slug`, sql`r.version`)}
      returning r.id
    `);
    return rows.length > 0;
  }

  /**
   * Blocks the runs `dueRuns` leaves out that no process will ever take: those whose version is
   * in the code of none alive. Nothing else reaches them, as a run is only woken where its code is.
   *
   * Due for as long as a process may go unseen and still run: an app that restarts writes itself
   * again well before, and its runs do not go through `blocked` at each deploy. Never a version of
   * this engine, which may not have written itself yet. A run locked by someone else is left to
   * the next pass: waiting for it here, in no order, could deadlock with `releaseWaits`.
   */
  async blockAbsent(limit: number): Promise<{ id: string; slug: string; version: number }[]> {
    const since = sql`(select clock_timestamp() - make_interval(secs => ${INSTANCE_RUNNING_MS / 1000}))`;
    const { rows } = await this.db.execute<{ id: string; slug: string; version: number }>(sql`
      update wf.runs r set status = 'blocked', lease_owner = null, lease_until = null
      from (
        select d.id, w.slug
        from wf.runs d
        join wf.workflows w on w.id = d.workflow_id
        where ((d.status in ('pending', 'sleeping', 'waiting') and d.wake_at <= ${since})
            or (d.status = 'running' and d.lease_until <= ${since}))
          and not ${this.own}
          and ${absentVersion(sql`w.slug`, sql`d.version`)}
        limit ${limit}
        for no key update of d skip locked
      ) absent
      where r.id = absent.id
      returning r.id, absent.slug, r.version
    `);
    return rows;
  }

  /**
   * Takes a run that is due, or whose lease has expired. Of two workers, one gets it. The lease
   * names this claim and not only the worker: a later execution in this same process must make
   * the writes of the previous one fail.
   *
   * With the `dueAt` of a wake-up, a run whose `wake_at` is still that one is due too: the clock
   * reached it once, and it may since have gone back, as that of a virtual machine set right by
   * its host. A run that went to sleep or waited since has another `wake_at`, which the clock
   * judges. An expired lease is never taken on the word of a wake-up: only the clock tells.
   */
  async claim(runId: string, dueAt?: string): Promise<ClaimedRun | undefined> {
    const stillDue =
      dueAt === undefined
        ? undefined
        : sql`${wfRuns.status} in ('pending', 'sleeping', 'waiting') and ${wfRuns.wakeAt} = ${dueAt}::timestamptz`;
    const [run] = await this.db
      .update(wfRuns)
      .set({
        status: "running",
        leaseOwner: `${this.workerId}:${randomUUID()}`,
        leaseUntil: clockPlus(this.leaseMs),
        wakeAt: null,
        // One still `running` was cut; another suspended since, so it went on.
        cuts: sql`case when ${wfRuns.status} = 'running' then ${wfRuns.cuts} + 1 else 0 end`,
      })
      .where(and(eq(wfRuns.id, runId), or(DUE, LEASE_EXPIRED, stillDue)))
      .returning();
    return run as ClaimedRun | undefined;
  }

  /**
   * The worker still holds the run. Paused or cancelled from the admin API, it holds it until its
   * step in flight is recorded, and gives it back before the next one.
   */
  private holdsLease(runId: string, leaseOwner: string) {
    return and(
      eq(wfRuns.id, runId),
      inArray(wfRuns.status, HELD_STATUSES),
      eq(wfRuns.leaseOwner, leaseOwner),
      sql`${wfRuns.leaseUntil} > ${CLOCK}`,
    );
  }

  /**
   * This process is about to stop, and says so: the cut of the runs it still holds will not count
   * against them. One that ends before the process does keeps the credit, which costs one more
   * resume at most.
   */
  async announceStop() {
    await this.db
      .update(wfRuns)
      .set({ cuts: sql`${wfRuns.cuts} - 1` })
      .where(
        and(
          eq(wfRuns.status, "running"),
          sql`starts_with(${wfRuns.leaseOwner}, ${`${this.workerId}:`})`,
        ),
      );
  }

  /** A run cut before recorded something: it goes on. The caller has passed `guard`. */
  async forgetCuts(tx: WorkflowDb, runId: string) {
    await tx.update(wfRuns).set({ cuts: 0 }).where(eq(wfRuns.id, runId));
  }

  /** Whether the lease was still held, and is now renewed. */
  async renewLease(runId: string, leaseOwner: string): Promise<boolean> {
    const held = await this.db
      .update(wfRuns)
      .set({ leaseUntil: clockPlus(this.leaseMs) })
      .where(this.holdsLease(runId, leaseOwner))
      .returning({ id: wfRuns.id });
    return held.length > 0;
  }

  /**
   * The guard against zombies: checks the lease and locks the run row until commit. It comes
   * before the writes of a checkpoint, but after the function of a transactional step: taken
   * earlier, the lock would block the heartbeat for as long as the step runs.
   */
  async guard(tx: WorkflowDb, runId: string, leaseOwner: string): Promise<RunRow["status"]> {
    const [held] = await tx
      .select({ status: wfRuns.status })
      .from(wfRuns)
      .where(this.holdsLease(runId, leaseOwner))
      .for("no key update");
    if (!held) {
      throw new LeaseLost();
    }
    return held.status;
  }

  /** Gives back the lease of a run paused or cancelled from the admin API, before its next step. */
  async release(tx: WorkflowDb, runId: string) {
    await tx
      .update(wfRuns)
      .set({ wakeAt: null, leaseOwner: null, leaseUntil: null })
      .where(eq(wfRuns.id, runId));
  }

  // Turns: the workflows whose runs go one at a time.

  /**
   * Takes the turn of a line, or keeps it. The row of the line is locked before this looks at who
   * has it: in one statement, the status of the holder would be read as it was before the wait for
   * that lock, and a run that took the turn meanwhile could look over.
   */
  private async takeTurn(
    tx: WorkflowDb,
    { slug, value }: Turn,
    holder: string,
    until: SQL | null,
  ): Promise<boolean> {
    for (;;) {
      const { rows: added } = await tx.execute<{ slug: string }>(sql`
        insert into wf.turns (slug, value, holder, until)
        values (${slug}, ${value}, ${holder}::uuid, ${until})
        on conflict (slug, value) do nothing
        returning slug
      `);
      if (added.length > 0) {
        return true;
      }
      const { rows: there } = await tx.execute<{ slug: string }>(
        sql`select slug from wf.turns where slug = ${slug} and value = ${value} for update`,
      );
      // Given back in between: the line is there to take again.
      if (there.length > 0) {
        const { rows: taken } = await tx.execute<{ slug: string }>(sql`
          update wf.turns t set holder = ${holder}::uuid, until = ${until}
          where t.slug = ${slug} and t.value = ${value}
            and (t.holder = ${holder}::uuid or not ${TURN_HELD})
          returning t.slug
        `);
        return taken.length > 0;
      }
    }
  }

  /**
   * Whether it is the turn of a run just claimed, which it then keeps until it is over. If not, the
   * run is given back with no time to be due: the one before wakes it. Those that wait go in the
   * order they were created, before a run that just came.
   */
  async takeRunTurn(run: ClaimedRun, turn: Turn): Promise<boolean> {
    return this.transaction(async (tx) => {
      const { rows: ahead } = await tx.execute<{ id: string }>(sql`
        select o.id from wf.runs o
        where o.workflow_id = ${run.workflowId} and o.turn_key = ${turn.value}
          and o.status = 'pending'
          and (o.created_at, o.id) < (select r.created_at, r.id from wf.runs r where r.id = ${run.id})
          -- The run whose turn it is keeps it, whoever came back before it: a failed run retried.
          and not exists (
            select 1 from wf.turns t
            where t.slug = ${turn.slug} and t.value = ${turn.value} and t.holder = ${run.id}
          )
        limit 1
      `);
      if (ahead.length === 0 && (await this.takeTurn(tx, turn, run.id, null))) {
        return true;
      }
      await this.guard(tx, run.id, run.leaseOwner);
      await tx
        .update(wfRuns)
        .set({
          // Paused or cancelled since it was claimed, it stays so.
          status: sql`case when ${STOPPED} then ${wfRuns.status} else 'pending' end`,
          turnKey: turn.value,
          wakeAt: null,
          leaseOwner: null,
          leaseUntil: null,
        })
        .where(eq(wfRuns.id, run.id));
      return false;
    });
  }

  /** Gives back the turn of a run that is over, and makes the next of its line due. */
  async passTurn(runId: string, { slug, value }: Turn): Promise<WakeUp[]> {
    await this.db.execute(sql`
      delete from wf.turns
      where slug = ${slug} and value = ${value} and holder = ${runId}::uuid and until is null
    `);
    return this.wakeNextInLine(1, sql`w.slug = ${slug} and r.turn_key = ${value}`);
  }

  /**
   * Makes due the first run of each line where nobody has the turn. The catch-up task asks it for
   * all of them: the run before may have been cancelled, or its worker may have died as it ended. A
   * run already due is left alone, with those behind it.
   */
  async wakeNextInLine(limit: number, line: SQL = sql`true`): Promise<WakeUp[]> {
    const { rows } = await this.db.execute<{ id: string; due_at: string }>(sql`
      update wf.runs set wake_at = ${CLOCK}
      where status = 'pending' and wake_at is null and id in (
        select first.id from (
          select distinct on (r.workflow_id, r.turn_key) r.id, r.turn_key, r.wake_at, w.slug
          from wf.runs r join wf.workflows w on w.id = r.workflow_id
          where r.status = 'pending' and r.turn_key is not null and ${line} and ${this.own}
          order by r.workflow_id, r.turn_key, r.created_at, r.id
        ) first
        where first.wake_at is null and not exists (
          select 1 from wf.turns t
          where t.slug = first.slug and t.value = first.turn_key and ${TURN_HELD}
        )
        limit ${limit}
      )
      returning id, ${dueAtOf(sql`wake_at`)} as due_at
    `);
    return rows.map((row) => ({ runId: row.id, dueAt: row.due_at }));
  }

  /** Takes the turn of a line for the call of a request, for `leaseMs` unless it is renewed. */
  takeRequestTurn(turn: Turn, holder: string, leaseMs: number): Promise<boolean> {
    return this.transaction((tx) => this.takeTurn(tx, turn, holder, clockPlus(leaseMs)));
  }

  /** Whether the call of a request still had its turn, now renewed. */
  async renewRequestTurn({ slug, value }: Turn, holder: string, leaseMs: number) {
    const { rows } = await this.db.execute<{ slug: string }>(sql`
      update wf.turns set until = ${clockPlus(leaseMs)}
      where slug = ${slug} and value = ${value} and holder = ${holder}::uuid and until > ${CLOCK}
      returning slug
    `);
    return rows.length > 0;
  }

  async releaseRequestTurn({ slug, value }: Turn, holder: string) {
    await this.db.execute(
      sql`delete from wf.turns where slug = ${slug} and value = ${value} and holder = ${holder}::uuid`,
    );
  }

  // The idempotency keys of the workflows run in a request.

  /**
   * Takes the key for the call `holder`: free, expired, or held by a call whose lease is over (the
   * input, and so its hash, then become those of the new call). Else says what holds it: a call that
   * runs, or the answer it gave.
   */
  async claimKey(
    key: KeyName,
    requestHash: string,
    holder: string,
    leaseMs: number,
    ttlMs: number,
  ): Promise<KeyClaim> {
    const { rows } = await this.db.execute<{ slug: string }>(sql`
      insert into wf.idempotency_keys
        (slug, scope, key, request_hash, state, holder, until, expires_at)
      values (${key.slug}, ${key.scope}, ${key.key}, ${requestHash}, 'running', ${holder}::uuid,
        ${clockPlus(leaseMs)}, ${clockPlus(ttlMs)})
      on conflict (slug, scope, key) do update
        set request_hash = excluded.request_hash, state = 'running', holder = excluded.holder,
          until = excluded.until, response = null, created_at = ${CLOCK},
          expires_at = excluded.expires_at
        where wf.idempotency_keys.expires_at <= ${CLOCK}
          or (wf.idempotency_keys.state = 'running' and wf.idempotency_keys.until <= ${CLOCK})
      returning slug
    `);
    if (rows.length > 0) {
      return { kind: "claimed" };
    }
    const [row] = await this.db
      .select({
        requestHash: wfIdempotencyKeys.requestHash,
        state: wfIdempotencyKeys.state,
        response: wfIdempotencyKeys.response,
        lapsed: sql<boolean>`coalesce(${wfIdempotencyKeys.until} <= ${CLOCK}, true)`,
      })
      .from(wfIdempotencyKeys)
      .where(
        and(
          eq(wfIdempotencyKeys.slug, key.slug),
          eq(wfIdempotencyKeys.scope, key.scope),
          eq(wfIdempotencyKeys.key, key.key),
        ),
      );
    // Deleted between the two statements: ask again.
    if (!row) {
      return { kind: "gone" };
    }
    if (row.state === "committed") {
      return { kind: "committed", requestHash: row.requestHash, lapsed: row.lapsed };
    }
    return row.state === "done" && row.response
      ? { kind: "done", requestHash: row.requestHash, response: row.response }
      : { kind: "running", requestHash: row.requestHash };
  }

  /** Whether the call still held the key, now renewed. */
  async renewKey({ slug, scope, key }: KeyName, holder: string, leaseMs: number) {
    const { rows } = await this.db.execute<{ slug: string }>(sql`
      update wf.idempotency_keys set until = ${clockPlus(leaseMs)}
      where slug = ${slug} and scope = ${scope} and key = ${key} and holder = ${holder}::uuid
        and state in ('running', 'committed')
      returning slug
    `);
    return rows.length > 0;
  }

  /**
   * Marks the key in the transaction of the writes of its call: both are kept, or neither. A call
   * whose process dies before runs again; one that dies after is not run twice. False when the key
   * is no longer the call's, whose writes must then not be kept.
   */
  async commitKey(tx: WorkflowDb, { slug, scope, key }: KeyName, holder: string) {
    const { rows } = await tx.execute<{ slug: string }>(sql`
      update wf.idempotency_keys set state = 'committed'
      where slug = ${slug} and scope = ${scope} and key = ${key} and holder = ${holder}::uuid
        and state in ('running', 'committed')
      returning slug
    `);
    return rows.length > 0;
  }

  /** Keeps the answer under the key, for those that come back with it. */
  async finishKey({ slug, scope, key }: KeyName, holder: string, response: StoredResponse) {
    await this.db
      .update(wfIdempotencyKeys)
      .set({ state: "done", response, until: null })
      .where(
        and(
          eq(wfIdempotencyKeys.slug, slug),
          eq(wfIdempotencyKeys.scope, scope),
          eq(wfIdempotencyKeys.key, key),
          sql`${wfIdempotencyKeys.holder} = ${holder}::uuid`,
        ),
      );
  }

  /** Frees the key, when the call failed in a way that asking again could mend. */
  async releaseKey({ slug, scope, key }: KeyName, holder: string) {
    // A call that wrote keeps its key: run again, it would write twice. Nobody waits for it.
    await this.db.execute(sql`
      update wf.idempotency_keys set until = ${CLOCK}
      where slug = ${slug} and scope = ${scope} and key = ${key} and holder = ${holder}::uuid
        and state = 'committed'
    `);
    await this.db.execute(
      sql`delete from wf.idempotency_keys
        where slug = ${slug} and scope = ${scope} and key = ${key} and holder = ${holder}::uuid
          and state = 'running'`,
    );
  }

  /** Deletes the keys whose time is over, at most `limit`. */
  async deleteExpiredKeys(limit: number) {
    // Counted in SQL: the raw result of `execute` is a result or a list of them, depending on the
    // driver's mode, and neither shape types `rowCount` for every driver.
    const result = await this.db.execute(sql`
      with gone as (
        delete from wf.idempotency_keys where (slug, scope, key) in (
          select slug, scope, key from wf.idempotency_keys where expires_at <= ${CLOCK} limit ${limit}
        ) returning 1
      )
      select count(*)::int as count from gone
    `);
    const [first] = Array.isArray(result) ? result : [result];
    return Number(first?.rows?.[0]?.count ?? 0);
  }

  /** Gives the run back until its step `stepKey` is due. */
  async suspend(tx: WorkflowDb, runId: string, status: "sleeping" | "waiting", stepKey: string) {
    // Paused or cancelled while its step ran, it stays so, and nothing wakes it.
    await tx
      .update(wfRuns)
      .set({
        status: sql`case when ${STOPPED} then ${wfRuns.status} else ${status} end`,
        wakeAt: sql`case when ${STOPPED} then null else (select ${wfSteps.wakeAt} from ${wfSteps} where ${wfSteps.runId} = ${runId} and ${wfSteps.stepKey} = ${stepKey}) end`,
        leaseOwner: null,
        leaseUntil: null,
      })
      .where(eq(wfRuns.id, runId));
  }

  // The test mode, in development only.

  /**
   * Stops the run before its step `stepKey`, at a breakpoint: the step `pending` with no time to
   * be due, which tells it from a retry, and the run `paused` until it is let go on.
   */
  async pause(tx: WorkflowDb, runId: string, stepKey: string, input: Json | undefined) {
    await this.writeStep(tx, runId, stepKey, { status: "pending", input });
    await tx.update(wfSteps).set({ wakeAt: null }).where(stepIs(runId, stepKey));
    await tx
      .update(wfRuns)
      .set({ status: "paused", wakeAt: null, leaseOwner: null, leaseUntil: null })
      .where(eq(wfRuns.id, runId));
  }

  /** The step a paused run stopped before; none for a run that is not paused. */
  async pausedAt(runId: string): Promise<string | undefined> {
    const [row] = await this.db
      .select({ stepKey: wfSteps.stepKey })
      .from(wfSteps)
      .innerJoin(wfRuns, eq(wfRuns.id, wfSteps.runId))
      .where(
        and(
          eq(wfSteps.runId, runId),
          eq(wfRuns.status, "paused"),
          eq(wfSteps.kind, "step"),
          eq(wfSteps.status, "pending"),
          isNull(wfSteps.wakeAt),
        ),
      );
    return row?.stepKey;
  }

  /** Makes a paused run due at once. None for a run that is not paused. */
  async unpause(runId: string): Promise<WakeUp | undefined> {
    const [row] = await this.db
      .update(wfRuns)
      .set({ status: "pending", wakeAt: CLOCK })
      .where(and(eq(wfRuns.id, runId), eq(wfRuns.status, "paused")))
      .returning({ dueAt: dueAtOf(wfRuns.wakeAt) });
    return row && { runId, dueAt: row.dueAt };
  }

  /**
   * Ends now the sleep, the wait or the delay before a retry of a run, as if its time had come:
   * « Avancer le temps ». A wait ends as it times out. None for a run that is not asleep or
   * waiting, or already due.
   */
  async advance(runId: string): Promise<WakeUp | undefined> {
    return this.transaction(async (tx) => {
      const [row] = await tx
        .update(wfRuns)
        .set({ wakeAt: CLOCK })
        .where(
          and(
            eq(wfRuns.id, runId),
            inArray(wfRuns.status, ["sleeping", "waiting"]),
            sql`${wfRuns.wakeAt} > ${CLOCK}`,
          ),
        )
        .returning({ dueAt: dueAtOf(wfRuns.wakeAt) });
      if (!row) {
        return undefined;
      }
      // After the run: its step is due no later than the run is claimed.
      await tx
        .update(wfSteps)
        .set({
          wakeAt: CLOCK,
          // Read before the update: the time it was to wake. A retry delay is not kept.
          plannedWakeAt: sql`case when ${wfSteps.kind} <> 'step' then ${wfSteps.wakeAt} end`,
        })
        .where(
          and(
            eq(wfSteps.runId, runId),
            eq(wfSteps.status, "pending"),
            sql`${wfSteps.wakeAt} > ${CLOCK}`,
          ),
        );
      return { runId, dueAt: row.dueAt };
    });
  }

  private async finishRun(
    runId: string,
    leaseOwner: string,
    values: { status: "completed"; output: Json } | { status: "failed"; error: Json },
  ): Promise<boolean> {
    const finished = await this.db
      .update(wfRuns)
      .set({ ...values, finishedAt: CLOCK, leaseOwner: null, leaseUntil: null })
      .where(this.holdsLease(runId, leaseOwner))
      .returning({ id: wfRuns.id });
    return finished.length > 0;
  }

  completeRun(runId: string, leaseOwner: string, output: Json) {
    return this.finishRun(runId, leaseOwner, { status: "completed", output });
  }

  failRun(runId: string, leaseOwner: string, error: Json) {
    return this.finishRun(runId, leaseOwner, { status: "failed", error });
  }

  // The actions of the admin API. Each is one statement, on the row a worker's guard
  // locks: one waits for the other, and Postgres reads the row again once it has it.

  /** The run as an action finds it, when it changes nothing; none for a run that is not there. */
  async runState(runId: string) {
    const [row] = await this.db.select(ACTED).from(wfRuns).where(eq(wfRuns.id, runId));
    return row;
  }

  /**
   * Cancels a run that is not over. Nothing is undone. A run in flight finishes its step first,
   * and gives its lease back before the next one.
   */
  async cancelRun(runId: string) {
    const [row] = await this.db
      .update(wfRuns)
      .set({ status: "cancelled", wakeAt: null, finishedAt: CLOCK })
      .where(and(eq(wfRuns.id, runId), inArray(wfRuns.status, UNFINISHED_STATUSES)))
      .returning(ACTED);
    return row;
  }

  /** Pauses a run that waits for its turn, sleeps, waits or runs: then, after its step in flight. */
  async pauseRun(runId: string) {
    const [row] = await this.db
      .update(wfRuns)
      .set({ status: "paused", wakeAt: null })
      .where(
        and(
          eq(wfRuns.id, runId),
          inArray(wfRuns.status, ["pending", "running", "sleeping", "waiting"]),
        ),
      )
      .returning(ACTED);
    return row;
  }

  /**
   * Resumes a paused run. One whose step in flight has not finished goes on as if nothing had
   * happened: woken now, a second worker would do the step again. One that waited to try a step
   * again keeps that time: a replay tries a pending step at once, its delay is held by the run's
   * `wake_at` alone. Any other is due at once, and replayed: its sleep goes on until its time,
   * its wait looks for what came during the pause.
   */
  async resumeRun(runId: string) {
    // The time of the step to try again, still to come; a breakpoint's step has none.
    const retryAt = sql`(select ${wfSteps.wakeAt} from ${wfSteps} where ${wfSteps.runId} = ${wfRuns.id} and ${wfSteps.kind} = 'step' and ${wfSteps.status} = 'pending' and ${wfSteps.wakeAt} > ${CLOCK} order by ${wfSteps.wakeAt} desc limit 1)`;
    const [row] = await this.db
      .update(wfRuns)
      .set({
        status: sql`case when ${LEASE_HELD} then 'running' when ${retryAt} is not null then 'sleeping' else 'pending' end`,
        wakeAt: sql`case when ${LEASE_HELD} then null else coalesce(${retryAt}, ${CLOCK}) end`,
        leaseOwner: sql`case when ${LEASE_HELD} then ${wfRuns.leaseOwner} end`,
        leaseUntil: sql`case when ${LEASE_HELD} then ${wfRuns.leaseUntil} end`,
      })
      .where(and(eq(wfRuns.id, runId), eq(wfRuns.status, "paused")))
      .returning({ ...ACTED, dueAt: dueAtOf(wfRuns.wakeAt) });
    return row;
  }

  /**
   * Makes a failed run due again, from its step that failed: that step's row goes, and it starts
   * again with all its attempts; the steps that succeeded are read, not done again. Refused for a
   * run that handled its failure (`retriedSteps`). The rows it deletes are kept on the run as they
   * were (`retries`): their attempts and their error are what an operator reads after.
   */
  async retryRun(runId: string): Promise<WakeUp | "not-failed" | "handled"> {
    return this.transaction(async (tx) => {
      const [run] = await tx
        .select({ status: wfRuns.status })
        .from(wfRuns)
        .where(eq(wfRuns.id, runId))
        .for("no key update");
      if (run?.status !== "failed") {
        return "not-failed";
      }
      const steps = await tx
        .select({
          key: wfSteps.stepKey,
          kind: wfSteps.kind,
          status: wfSteps.status,
          attempts: wfSteps.attempts,
          startedAt: wfSteps.startedAt,
          finishedAt: wfSteps.finishedAt,
          errorName: sql<string | null>`${wfSteps.error}->>'name'`,
          errorMessage: sql<string | null>`left(${wfSteps.error}->>'message', 300)`,
          caughtIn: sql<string | null>`${wfSteps.error}->>'caughtIn'`,
        })
        .from(wfSteps)
        .where(eq(wfSteps.runId, runId));
      const retried = retriedSteps(
        steps.map((step) => step.key),
        steps
          // Done again, a step whose failure was caught in a transaction block that committed would
          // write outside of it.
          .filter((step) => step.kind === "step" && step.status === "failed" && !step.caughtIn)
          .map((step) => step.key),
      );
      if (!retried) {
        return "handled";
      }
      if (retried.length > 0) {
        await tx
          .delete(wfSteps)
          .where(and(eq(wfSteps.runId, runId), inArray(wfSteps.stepKey, retried)));
      }
      const before = steps
        .filter((step) => retried.includes(step.key))
        .map(({ key, attempts, startedAt, finishedAt, errorName, errorMessage }) => ({
          key,
          attempts,
          startedAt: startedAt?.toISOString() ?? null,
          finishedAt: finishedAt?.toISOString() ?? null,
          error:
            errorName === null && errorMessage === null
              ? null
              : { name: errorName, message: errorMessage },
        }));
      const row = single(
        await tx
          .update(wfRuns)
          .set({
            status: "pending",
            output: null,
            error: null,
            finishedAt: null,
            wakeAt: CLOCK,
            leaseOwner: null,
            leaseUntil: null,
            retries: sql`coalesce(${wfRuns.retries}, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', ${CLOCK}, 'steps', ${JSON.stringify(before)}::jsonb))`,
          })
          .where(eq(wfRuns.id, runId))
          .returning({ dueAt: dueAtOf(wfRuns.wakeAt) }),
      );
      return { runId, dueAt: row.dueAt };
    });
  }

  /** Whether a workflow takes new runs. None for a slug the database does not know. */
  async workflowEnabled(slug: string) {
    const [row] = await this.db
      .select({ enabled: wfWorkflows.enabled })
      .from(wfWorkflows)
      .where(eq(wfWorkflows.slug, slug));
    return row?.enabled;
  }

  /** Cuts a workflow, or lets it take new runs again. None for a slug the database does not know. */
  async setEnabled(slug: string, enabled: boolean) {
    const [row] = await this.db
      .update(wfWorkflows)
      .set({ enabled, updatedAt: CLOCK })
      .where(eq(wfWorkflows.slug, slug))
      .returning({ enabled: wfWorkflows.enabled });
    return row?.enabled;
  }

  /**
   * What the catch-up task has to wake: runs that are due, and runs left by a dead worker, of
   * this engine's workflows. A union, not an `or`: each branch reads its own partial index.
   */
  async dueRuns(limit: number): Promise<WakeUp[]> {
    const { rows } = await this.db.execute<{ id: string; due_at: string | null }>(sql`
      (select id, ${dueAtOf(sql`wake_at`)} as due_at from wf.runs
       where ${DUE} and ${this.own} order by wake_at limit ${limit})
      union all
      (select id, null from wf.runs
       where ${LEASE_EXPIRED} and ${this.own} order by lease_until limit ${limit})
    `);
    return rows.map((row) => ({ runId: row.id, dueAt: row.due_at ?? undefined }));
  }

  // Steps.

  async loadSteps(runId: string): Promise<StepRow[]> {
    return this.db.select().from(wfSteps).where(eq(wfSteps.runId, runId));
  }

  /**
   * What `guard` then `writeStep` do in a transaction, in one statement: the write of a step of
   * the journal for a run whose lease is held, with the row of the run locked until the commit. A
   * single statement is atomic, so this is the same guarantee for one round trip instead of four
   * (begin, guard, write, commit).
   *
   * It writes nothing, and returns nothing, when the lease is lost, or, with `onlyRunning`, when
   * the run is not `running` (paused or cancelled from the admin API). The caller then takes the
   * long way (`guard`, in a transaction) to know which, and to give the lease back.
   */
  async writeStepHeld(
    runId: string,
    leaseOwner: string,
    stepKey: string,
    write: HeldStepWrite,
    { onlyRunning = false }: { onlyRunning?: boolean } = {},
  ): Promise<StepRow | undefined> {
    const final = FINAL_STEP_STATUSES.has(write.status);
    // Typed: an untyped literal or parameter in the list of a `select` would be text.
    const json = (value: Json | undefined) =>
      value === undefined || value === null
        ? sql`null::jsonb`
        : sql`${JSON.stringify(value)}::jsonb`;
    // Only what the caller gives is updated on a conflict, as in `writeStep`.
    const set = {
      status: write.status,
      ...(write.attempts !== undefined && { attempts: write.attempts }),
      ...(write.interruptions !== undefined && { interruptions: write.interruptions }),
      ...(write.input !== undefined && { input: write.input }),
      ...(write.output !== undefined && { output: write.output }),
      ...(write.error !== undefined && { error: write.error }),
      ...(final && { finishedAt: CLOCK }),
    };
    // The columns of the table, in its order.
    const held = sql`select ${runId}::uuid, ${stepKey}::text, 'step'::text, ${write.status}::text,
      ${write.attempts ?? 0}::int, ${write.interruptions ?? 0}::int, ${json(write.input)},
      ${json(write.output)}, ${json(write.error)}, null::timestamptz, null::timestamptz, null::uuid,
      null::jsonb,
      null::uuid, ${CLOCK}, ${final ? CLOCK : sql`null::timestamptz`}
      from ${wfRuns}
      where ${this.holdsLease(runId, leaseOwner)}
      ${onlyRunning ? sql`and ${wfRuns.status} = 'running'` : sql``}
      for no key update`;
    const [row] = await this.db
      .insert(wfSteps)
      .select(held)
      .onConflictDoUpdate({ target: [wfSteps.runId, wfSteps.stepKey], set })
      .returning();
    return row;
  }

  /**
   * Creates or updates the row of a step. `started_at` stays that of the first write, unless
   * `startedWithTransaction` replaces it with the start of this transaction.
   */
  async writeStep(tx: WorkflowDb, runId: string, stepKey: string, write: StepWrite) {
    const { kind = "step", wakeInMs, startedWithTransaction, ...columns } = write;
    const values = {
      ...columns,
      ...(wakeInMs !== undefined && { wakeAt: clockPlus(wakeInMs) }),
      ...(FINAL_STEP_STATUSES.has(columns.status) && { finishedAt: CLOCK }),
      // Display data, not a temporal decision: BEGIN is the moment the function started.
      ...(startedWithTransaction && { startedAt: sql`now()` }),
    };
    return single(
      await tx
        .insert(wfSteps)
        .values({ runId, stepKey, kind, startedAt: CLOCK, ...values })
        .onConflictDoUpdate({ target: [wfSteps.runId, wfSteps.stepKey], set: values })
        .returning(),
    );
  }

  /** Ends a sleep, or a wait out of time, once due. Nothing if it is not: Postgres decides. */
  async finishIfDue(tx: WorkflowDb, runId: string, stepKey: string) {
    const [row] = await tx
      .update(wfSteps)
      .set({ status: "completed", output: null, finishedAt: CLOCK })
      .where(
        and(
          stepIs(runId, stepKey),
          eq(wfSteps.status, "pending"),
          sql`${wfSteps.wakeAt} <= ${CLOCK}`,
        ),
      )
      .returning();
    return row;
  }

  // Waits.

  async registerWait(
    tx: WorkflowDb,
    runId: string,
    stepKey: string,
    wait: { event: string; match: Json | undefined; timeoutMs: number },
  ) {
    const eventId = await this.eventId(tx, wait.event);
    await tx.insert(wfSteps).values({
      runId,
      stepKey,
      kind: "wait",
      status: "pending",
      eventId,
      match: wait.match ?? null,
      wakeAt: clockPlus(wait.timeoutMs),
      startedAt: CLOCK,
    });
  }

  /**
   * Settles a wait if it can be: released in the meantime by the dispatcher, released by an
   * emission already there, or out of time. Nothing if it must go on waiting. Its row is
   * registered before this looks, so an emission is either seen here or by the dispatcher.
   * The caller holds the run row (`guard`); this takes the step row after it.
   */
  async settleWait(tx: WorkflowDb, runId: string, stepKey: string): Promise<StepRow | undefined> {
    const row = single(await tx.select().from(wfSteps).where(stepIs(runId, stepKey)).for("update"));
    if (row.status === "completed") {
      return row;
    }
    // The place of the run in the order is a number, read first, so that the index on
    // (event_id, seq) applies. The timestamps stay sub-selects: read through Date columns, they
    // would lose their microseconds, and an emission of the same millisecond would fall on the
    // wrong side.
    const [run] = await tx
      .select({ emissionsAfter: wfRuns.emissionsAfter })
      .from(wfRuns)
      .where(eq(wfRuns.id, runId));
    const { rows } = await tx.execute<{ id: string }>(sql`
      select o.id
      from wf.event_occurrences o
      where o.event_id = ${row.eventId}
        and ${answersWait(
          cameSinceStart({
            emissionsAfter: run?.emissionsAfter ?? null,
            createdAt: sql`(select created_at from wf.runs where id = ${runId})`,
          }),
          sql`(select wake_at from wf.steps where run_id = ${runId} and step_key = ${stepKey})`,
          row.match === null ? sql`true` : sql`o.payload @> ${JSON.stringify(row.match)}::jsonb`,
        )}
        and ${notConsumed(runId, sql`o.id`)}
      order by o.seq
      limit 1
    `);
    if (rows[0]) {
      return single(
        await tx
          .update(wfSteps)
          .set(releasedBy(rows[0].id))
          .where(stepIs(runId, stepKey))
          .returning(),
      );
    }
    return this.finishIfDue(tx, runId, stepKey);
  }

  // Emissions.

  /**
   * In the transaction of the caller, if it has one; the notification leaves when it commits.
   * Stamped on the clock, not with the default `now()`: a transactional step that opened its
   * transaction before a run began would otherwise emit "before" that run, for its `waitFor`.
   */
  async insertOccurrence(
    db: WorkflowDb,
    event: string,
    payload: Json,
    source?: { runId: string; stepKey: string },
  ): Promise<string> {
    const { rows } = await db.execute<{ id: string }>(sql`
      insert into wf.event_occurrences (event_id, payload, source_run_id, source_step_key, created_at)
      select id, ${JSON.stringify(payload)}::jsonb, ${source?.runId ?? null}::uuid, ${source?.stepKey ?? null}::text, ${CLOCK}
      from wf.events where name = ${event}
      returning id, pg_notify(${EMISSIONS_CHANNEL}, '')
    `);
    if (!rows[0]) {
      throw new Error(`Unknown event: ${event}`);
    }
    return rows[0].id;
  }

  /**
   * The workflows of the runs that an event or a `launch` started on the way to this run, the first
   * first: empty for a run neither started. Read no further than `limit`. A launched run says its
   * parent in its idempotency key, `<slug>:<parent run>:<step>.launch:…` (`launch` in `runner.ts`).
   */
  async eventChainOf(db: WorkflowDb, runId: string, limit: number) {
    const { rows } = await db.execute<{ slug: string }>(sql`
      with recursive chain (run_id, parent_id, depth) as (
        select ${runId}::uuid, ${parentOfRun(sql`${runId}::uuid`)}, 0
        union all
        select c.parent_id, ${parentOfRun(sql`c.parent_id`)}, c.depth + 1
        from chain c
        where c.parent_id is not null and c.depth < ${limit}
      )
      select w.slug from chain c
      join wf.runs r on r.id = c.run_id
      join wf.workflows w on w.id = r.workflow_id
      where (c.parent_id is not null or r.trigger_occurrence_id is not null) and c.depth < ${limit}
      order by c.depth desc
    `);
    return rows.map((row) => row.slug);
  }

  /** Whether an emission of the event would start a run. */
  async startsRuns(db: WorkflowDb, event: string) {
    const { rows } = await db.execute<{ found: boolean }>(sql`
      select exists (
        select 1 from wf.events e
        join wf.workflow_versions v on v.trigger_event_id = e.id and v.status = 'active'
        join wf.workflows w on w.id = v.workflow_id and w.current_version = v.version and w.enabled
        where e.name = ${event}
      ) as found
    `);
    return rows[0]?.found === true;
  }

  /**
   * The oldest emission not dispatched, locked; another dispatcher moves on to the next. Oldest by
   * `seq`, as a wait finds its emissions: `created_at` goes back with the clock of Postgres, and
   * two successive waits would get two emissions the other way round. Not
   * `for update`: a wait that consumes this emission needs a key share on it for its foreign
   * key, with the row of its run locked, which is what the dispatcher would be waiting for.
   */
  async lockNextOccurrence(tx: WorkflowDb) {
    const [occurrence] = await tx
      .select({ id: wfEventOccurrences.id })
      .from(wfEventOccurrences)
      .where(sql`${wfEventOccurrences.dispatchedAt} is null`)
      .orderBy(asc(wfEventOccurrences.seq))
      .limit(1)
      .for("no key update", { skipLocked: true });
    return occurrence?.id;
  }

  /**
   * The runs of the workflows subscribed to an emission, once each whatever happens. Gives those
   * of this engine to wake: the others are due, for the catch-up of their app.
   */
  async createSubscribedRuns(tx: WorkflowDb, occurrenceId: string): Promise<WakeUp[]> {
    const { rows } = await tx.execute<{ id: string; own: boolean; due_at: string }>(sql`
      insert into wf.runs
        (workflow_id, version, status, input, trigger_occurrence_id, idempotency_key, wake_at, created_at, emissions_after)
      select w.id, w.current_version, 'pending', o.payload, o.id, o.id::text || ':' || w.id::text, ${CLOCK}, ${CLOCK},
        ${LAST_EMISSION}
      from wf.event_occurrences o
      join wf.workflow_versions v on v.trigger_event_id = o.event_id and v.status = 'active'
      join wf.workflows w on w.id = v.workflow_id and w.current_version = v.version and w.enabled
      where o.id = ${occurrenceId}
      on conflict (idempotency_key) do nothing
      returning id, ${this.own} as own, ${dueAtOf(sql`wake_at`)} as due_at
    `);
    return rows.filter((row) => row.own).map((row) => ({ runId: row.id, dueAt: row.due_at }));
  }

  /**
   * Releases the waits an emission answers, one per run. The runs are locked first, in order, as
   * a worker does in its guard, so that the two cannot deadlock. Gives the runs to wake, those of
   * this engine: the others are due, for the catch-up of their app.
   */
  async releaseWaits(tx: WorkflowDb, occurrenceId: string): Promise<WakeUp[]> {
    const { rows: waits } = await tx.execute<{ run_id: string; step_key: string }>(sql`
      select distinct on (s.run_id) s.run_id, s.step_key
      from wf.event_occurrences o
      join wf.steps s on s.event_id = o.event_id
      join wf.runs r on r.id = s.run_id
      where o.id = ${occurrenceId}
        and s.kind = 'wait' and s.status = 'pending'
        and r.status in ('running', 'waiting', 'blocked')
        and ${answersWait(
          cameSinceStart({ emissionsAfter: sql`r.emissions_after`, createdAt: sql`r.created_at` }),
          sql`s.wake_at`,
          sql`(s.match is null or o.payload @> s.match)`,
        )}
      order by s.run_id, s.started_at, s.step_key
    `);
    if (waits.length === 0) {
      return [];
    }
    const runIds = waits.map((wait) => wait.run_id);
    const stepKeys = waits.map((wait) => wait.step_key);
    await tx
      .select({ id: wfRuns.id })
      .from(wfRuns)
      .where(inArray(wfRuns.id, runIds))
      .orderBy(asc(wfRuns.id))
      .for("no key update");

    const released = await tx
      .update(wfSteps)
      .set(releasedBy(occurrenceId))
      .where(
        and(
          sql`(${wfSteps.runId}, ${wfSteps.stepKey}) in (select * from unnest(${sql.param(runIds)}::uuid[], ${sql.param(stepKeys)}::text[]))`,
          eq(wfSteps.status, "pending"),
          // Already consumed by this run, when its waitFor found it first.
          notConsumed(wfSteps.runId, occurrenceId),
        ),
      )
      .returning({ runId: wfSteps.runId });

    // A run still `running` is about to settle its wait, and looks under this same lock.
    const woken = await tx
      .update(wfRuns)
      .set({ wakeAt: CLOCK })
      .where(
        and(
          inArray(
            wfRuns.id,
            released.map((step) => step.runId),
          ),
          eq(wfRuns.status, "waiting"),
        ),
      )
      .returning({ id: wfRuns.id, own: this.own, dueAt: dueAtOf(wfRuns.wakeAt) });
    return woken.filter((run) => run.own).map((run) => ({ runId: run.id, dueAt: run.dueAt }));
  }

  async markDispatched(tx: WorkflowDb, occurrenceId: string) {
    await tx
      .update(wfEventOccurrences)
      .set({ dispatchedAt: CLOCK })
      .where(eq(wfEventOccurrences.id, occurrenceId));
  }
}
