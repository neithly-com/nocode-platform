import { randomUUID } from "node:crypto";

import type { AnyRelations } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Redis } from "ioredis";
import type { Pool } from "pg";

import { BackgroundLoop } from "./background-loop";
import { problemOfAnswer } from "./call-problems";
import { decode, encode } from "./codec";
import type { WorkflowDb } from "./context";
import { Dispatcher } from "./dispatcher";
import type { Faults } from "./faults";
import { type CommitKey, Idempotency } from "./idempotency";
import { createRegistry, type EventDefinition, type WorkflowDefinition } from "./registry";
import { DEFAULT_RETENTION_DAYS, purgeExpired } from "./retention";
import { executeRun, type RunnerDeps } from "./runner";
import { createSchedules, scheduledOf, unscheduledOf } from "./schedules";
import { type RunRow, Store } from "./store";
import { countStoppedCall, runSync } from "./sync-context";
import type { TestTools } from "./test-tools";
import { RequestTurns } from "./turns";
import { createWakeQueue, wakeJobOf, type WakeUp } from "./wake";

/** Nest's Logger and pino have this shape. */
export interface EngineLogger {
  warn(context: object, message: string): void;
}

export interface EngineOptions {
  /** The engine takes its connection for LISTEN from its pool. */
  db: NodePgDatabase<AnyRelations> & { $client: Pool };
  connection: Redis;
  /**
   * The app the engine runs in, when several share the database: its runs wake through a queue
   * of its own. Whatever the app, the engine takes only the runs of its workflows.
   */
  app?: string;
  workflows: readonly WorkflowDefinition[];
  events?: readonly EventDefinition[];
  /** Who holds the leases. A new identifier by default. */
  workerId?: string;
  /** How many runs the worker executes at once. 5 by default. */
  concurrency?: number;
  /** 30 s by default. */
  leaseMs?: number;
  /** A third of the lease by default. */
  heartbeatMs?: number;
  /** How often the catch-up task looks for due runs and expired leases. 1 s by default. */
  catchUpIntervalMs?: number;
  /** How often the dispatcher looks for emissions, without being notified. 5 s by default. */
  sweepIntervalMs?: number;
  /** How often the schedules in Valkey are checked against the code. 30 s by default. */
  scheduleSyncIntervalMs?: number;
  /**
   * How long a finished run, its steps and the events are kept. 90 days by default, 0 for ever.
   */
  retentionDays?: number;
  /** How often what is older is deleted. Every hour by default. */
  retentionIntervalMs?: number;
  /** The largest output of a step, encoded, in bytes. 256 KiB by default. */
  maxOutputBytes?: number;
  logger?: EngineLogger;
  /**
   * The trace of the request under way, as its telemetry names it: kept with a call that was
   * refused or that failed, so that its lines of the log are found. None by default.
   */
  traceId?: () => string | undefined;
  /** Interruptions injected by the tests. */
  faults?: Faults;
  /** The tools of the test mode: where it is open, in development by default. */
  testTools?: TestTools;
}

/** What may run in this process. All of it by default. */
export interface EngineRoles {
  worker?: boolean;
  dispatcher?: boolean;
  catchUp?: boolean;
}

export type ExecutionOutcome =
  /** Held by another worker, not due yet, or finished: nothing was done. */
  | "not-claimed"
  | "completed"
  | "failed"
  /** Asleep or waiting, with the lease given back. */
  | "suspended"
  /** Its workflow runs one at a time, and it is not its turn: the run before wakes it. */
  | "not-its-turn"
  /** Paused or cancelled from the admin API: stopped before a step, the lease given back. */
  | "stopped"
  /** The lease was lost during the execution: its writes were rejected. */
  | "lease-lost"
  /** A crash, simulated, or the database gone: the lease stays until it expires. */
  | "crashed";

/** What the test mode does to a run, in development: on a run of a workflow of this engine. */
export interface EngineTestMode {
  readonly tools: TestTools;
  /**
   * Lets a run stopped at a breakpoint go on; `step`: until its next step only. False for a run
   * that is not paused.
   */
  resume(runId: string, options?: { step?: boolean }): Promise<boolean>;
  /** Ends now the sleep, the wait or the delay before a retry of a run. False if it has none. */
  advance(runId: string): Promise<boolean>;
}

/**
 * Why an action of the admin API on a run does not happen, in English as its other answers: 404
 * for a run, or a workflow, of another app; 409 for one the action does not apply to.
 */
export class RunActionError extends Error {
  // Not a parameter property: Node runs this code as it is, its types stripped only.
  readonly status: 404 | 409;

  constructor(status: 404 | 409, message: string) {
    super(message);
    this.name = "RunActionError";
    this.status = status;
  }
}

/** A run as an action leaves it: `stopping` while its step in flight finishes. */
export interface RunActed {
  status: RunRow["status"];
  stopping: boolean;
}

/**
 * What the operator does to the runs of this engine's workflows from the admin API.
 * An action already done changes nothing, and gives the run as it is. Each throws a
 * RunActionError where it does not apply.
 */
export interface EngineActions {
  /** Nothing is undone. A run in flight finishes its step first. */
  cancel(runId: string): Promise<RunActed>;
  /** A run in flight finishes its step first. */
  pause(runId: string): Promise<RunActed>;
  /** A run stopped at a breakpoint of the test mode goes past it, as the test mode lets it go on. */
  resume(runId: string): Promise<RunActed>;
  /** A failed run, from its step that failed, with all its attempts. */
  retry(runId: string): Promise<RunActed>;
  /** A new run of its workflow, at its current version, with the same input. Gives its id. */
  relaunch(runId: string): Promise<string>;
  /** Cuts a workflow, or lets it take new runs again. Not a workflow of a route. */
  setEnabled(slug: string, enabled: boolean): Promise<boolean>;
}

export interface Engine {
  readonly workerId: string;
  /** Whether a run is of a workflow, at a version, that this engine has the code for. */
  owns(runId: string): Promise<boolean>;
  /** The tools of the test mode, when the engine was made with them. */
  readonly test?: EngineTestMode;
  readonly actions: EngineActions;
  /** Records the workflows and the events of the code. Safe to run from several processes. */
  sync(): Promise<void>;
  start(roles?: EngineRoles): Promise<void>;
  stop(): Promise<void>;
  /** Creates a run and wakes it. Returns its id. */
  trigger(slug: string, input: unknown, options?: { idempotencyKey?: string }): Promise<string>;
  /** Records an emission and notifies the dispatcher. Returns the id of the occurrence. */
  emit(event: string, payload: unknown): Promise<string>;
  /**
   * Claims a run and executes it as far as it can go: what a wake-up does, the clock of Postgres
   * alone telling whether the run is due.
   */
  execute(runId: string): Promise<ExecutionOutcome>;
  /**
   * Runs a workflow in the request: not recorded, and not resumed if the process dies. With an
   * idempotency key, a request that comes back with it is not run again: it gets the answer of the
   * first, and `onReplay` is called before. `scope` says who sends the key: the same key of another
   * sender is another key.
   */
  runSync<Output>(
    workflow: WorkflowDefinition<Output>,
    input: unknown,
    options?: {
      idempotencyKey?: string;
      scope?: string;
      onReplay?: () => void;
      /** Called as the workflow starts: from there, the call is counted. */
      onRun?: () => void;
    },
  ): Promise<Output>;
  /**
   * What an extension does to run a workflow of the project, by its slug, and wait for what it
   * returns: in the request, in the transaction `tx` it is lent, so that what the workflow writes
   * and what the extension writes commit together or not at all (ADR 0100). Nothing is recorded,
   * the input is kept nowhere, and a field the workflow does not declare is refused (422).
   */
  callWorkflow<Output = unknown>(
    slug: string,
    input: unknown,
    options: { tx: WorkflowDb; onRun?: () => void },
  ): Promise<Output>;
  /**
   * Counts and keeps a call of a route that was answered `status` before its workflow ran, as
   * those the workflow refuses are.
   */
  countStopped(slug: string, status: number, message: string): Promise<void>;
  /** Distributes the emissions not yet dispatched, and returns how many. */
  dispatchOnce(): Promise<number>;
  /** Wakes the due runs and those whose lease has expired, and returns how many. */
  catchUpOnce(): Promise<number>;
}

/**
 * What one pass of the catch-up task sends: at most this many due runs, and this many expired
 * leases. Also how many wake-ups may wait in the queue before it sends more: with the workers
 * down, the queue must not grow by a job per run per pass.
 */
const CATCH_UP_BATCH = 500;

/** How long an idempotency key is kept: as long as a client may retry. */
const IDEMPOTENCY_KEY_TTL_MS = 24 * 60 * 60 * 1000;

/** How long a request waits for the call that holds its key, before it is told to come back. */
const IDEMPOTENCY_WAIT_MS = 10_000;

const consoleLogger: EngineLogger = {
  warn: (context, message) => console.warn(message, context),
};

/** During an outage, BullMQ reports each attempt to reconnect: what is reported once is enough. */
function createOutageReporter(connection: Redis, logger: EngineLogger) {
  let reported = false;
  const onReady = () => {
    reported = false;
  };
  connection.on("ready", onReady);
  return {
    failure: (message: string) => (error: Error) => {
      const down = connection.status !== "ready";
      if (!down || !reported) {
        logger.warn({ err: error }, message);
      }
      reported = down;
    },
    dispose: () => connection.off("ready", onReady),
  };
}

export function createEngine(options: EngineOptions): Engine {
  const { db, connection, workflows, events = [], faults, logger = consoleLogger } = options;
  const workerId = options.workerId ?? `worker-${randomUUID()}`;
  const leaseMs = options.leaseMs ?? 30_000;

  // Its kept versions are workflows of their own, with the same slug.
  const store = new Store(db, workerId, leaseMs, workflows);
  const registry = createRegistry(workflows, events);
  const wakeJob = wakeJobOf(options.app);
  const wakeQueue = createWakeQueue(connection, wakeJob);
  const outages = createOutageReporter(connection, logger);
  wakeQueue.queue.on("error", outages.failure("The wake-up queue failed"));

  /**
   * A wake-up that is not sent is not lost: the run is due in Postgres. Sent together, as the
   * timeouts then expire together: a Valkey that stops answering costs one, not one per run.
   */
  async function wake(wakeUps: WakeUp[]) {
    const results = await Promise.allSettled(wakeUps.map((wakeUp) => wakeQueue.wake(wakeUp)));
    const failures = results.filter((result) => result.status === "rejected");
    const [firstFailure] = failures;
    if (firstFailure) {
      logger.warn(
        { err: firstFailure.reason, failures: failures.length },
        "Wake-ups could not be sent: catch-up will send them",
      );
    }
    return results.length - failures.length;
  }

  // Half of a lease, so that a request still waits when the turn of a dead process ends.
  const requestTurns = new RequestTurns(store, logger, {
    leaseMs: Math.floor(leaseMs / 2),
    waitMs: leaseMs,
  });
  const syncDeps = { store, registry, logger, requestTurns, traceId: options.traceId };

  const idempotency = new Idempotency(store, logger, {
    ttlMs: IDEMPOTENCY_KEY_TTL_MS,
    leaseMs: Math.floor(leaseMs / 2),
    waitMs: IDEMPOTENCY_WAIT_MS,
  });

  const runnerDeps: RunnerDeps = {
    store,
    registry,
    faults,
    logger,
    wake,
    heartbeatMs: options.heartbeatMs ?? Math.floor(leaseMs / 3),
    maxOutputBytes: options.maxOutputBytes ?? 256 * 1024,
    testTools: options.testTools,
  };

  const dispatcher = new Dispatcher({
    store,
    pool: db.$client,
    faults,
    logger,
    sweepIntervalMs: options.sweepIntervalMs ?? 5000,
    wake,
  });

  async function catchUpOnce() {
    const blocked = await store.blockAbsent(CATCH_UP_BATCH);
    if (blocked.length > 0) {
      logger.warn(
        { runs: blocked },
        "No process alive has the code of the version of these runs: they are blocked",
      );
    }
    // Those whose turn came and whom nobody woke: the run before was cancelled, or its worker died
    // as it ended. Due from now on, they are in what follows.
    await store.wakeNextInLine(CATCH_UP_BATCH);
    // Housekeeping: its failure must not stop the runs from being woken.
    await store
      .deleteExpiredKeys(CATCH_UP_BATCH)
      .catch((error: unknown) =>
        logger.warn({ err: error }, "The expired idempotency keys could not be deleted"),
      );
    if ((await wakeQueue.backlog()) >= CATCH_UP_BATCH) {
      return 0;
    }
    return wake(await store.dueRuns(CATCH_UP_BATCH));
  }

  const catchUp = new BackgroundLoop(
    options.catchUpIntervalMs ?? 1000,
    catchUpOnce,
    (error) => logger.warn({ err: error }, "The catch-up task is failing, and keeps trying"),
    () => logger.warn({}, "The catch-up task has recovered"),
  );

  // Of the role of the catch-up, the other housekeeping. A batch a pass, so that a stop never
  // waits for a long backlog.
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const retention = new BackgroundLoop(
    options.retentionIntervalMs ?? 60 * 60 * 1000,
    async () => {
      if (await purgeExpired(db, retentionDays, CATCH_UP_BATCH)) {
        retention.kick();
      }
    },
    (error) => logger.warn({ err: error }, "The old runs could not be deleted"),
  );

  let worker: ReturnType<typeof wakeJob.createWorker> | undefined;
  let schedules: ReturnType<typeof createSchedules> | undefined;

  async function owns(runId: string) {
    const identity = await store.workflowOf(runId);
    return (
      identity !== undefined && registry.workflow(identity.slug, identity.version) !== undefined
    );
  }

  const tools = options.testTools;
  const test: EngineTestMode | undefined = tools && {
    tools,
    async resume(runId, { step = false } = {}) {
      const key = await store.pausedAt(runId);
      if (key === undefined) {
        return false;
      }
      // Before the run is due: its replay may start at once, and must pass this step.
      tools.letGo(runId, key, { step });
      const wakeUp = await store.unpause(runId);
      if (!wakeUp) {
        tools.forget(runId, key);
        return false;
      }
      await wake([wakeUp]);
      return true;
    },
    async advance(runId) {
      const wakeUp = await store.advance(runId);
      if (!wakeUp) {
        return false;
      }
      await wake([wakeUp]);
      return true;
    },
  };

  async function trigger(
    slug: string,
    input: unknown,
    idempotencyKey?: string,
    relaunchOf?: string,
  ) {
    registry.latest(slug).input.parse(input);
    const wakeUp = await store.createRun(slug, encode(input), idempotencyKey, relaunchOf);
    await faults?.at({ point: "before-enqueue", runId: wakeUp.runId });
    await wake([wakeUp]);
    return wakeUp.runId;
  }

  /** A run of a workflow of this engine, whatever its version: what an action may touch. */
  async function ownRun(runId: string) {
    const identity = await store.workflowOf(runId);
    if (!identity || !workflows.some((workflow) => workflow.slug === identity.slug)) {
      throw new RunActionError(404, "No run of a workflow of this app with this id");
    }
    return identity;
  }

  /** The run an action did not change: as it is if that is what was asked, refused otherwise. */
  async function asIs(
    runId: string,
    wanted: RunRow["status"],
    refusal: (status: string) => string,
  ) {
    const state = await store.runState(runId);
    if (!state) {
      throw new RunActionError(404, "No run of a workflow of this app with this id");
    }
    if (state.status !== wanted) {
      throw new RunActionError(409, refusal(state.status));
    }
    return state;
  }

  const actions: EngineActions = {
    async cancel(runId) {
      await ownRun(runId);
      return (
        (await store.cancelRun(runId)) ??
        asIs(runId, "cancelled", (status) => `The run is ${status}: it cannot be cancelled`)
      );
    },

    async pause(runId) {
      await ownRun(runId);
      return (
        (await store.pauseRun(runId)) ??
        asIs(runId, "paused", (status) => `The run is ${status}: it cannot be paused`)
      );
    },

    async resume(runId) {
      await ownRun(runId);
      if (test && (await test.resume(runId))) {
        return { status: "pending", stopping: false };
      }
      const resumed = await store.resumeRun(runId);
      if (!resumed) {
        const state = await store.runState(runId);
        throw new RunActionError(409, `The run is ${state?.status ?? "gone"}, not paused`);
      }
      if (resumed.status === "pending") {
        await wake([{ runId, dueAt: resumed.dueAt }]);
      }
      return { status: resumed.status, stopping: resumed.stopping };
    },

    async retry(runId) {
      const { slug, version } = await ownRun(runId);
      if (!registry.workflow(slug, version)) {
        throw new RunActionError(
          409,
          `This app no longer has the code of version ${version} of ${slug}: relaunch the run`,
        );
      }
      const retried = await store.retryRun(runId);
      if (retried === "handled") {
        throw new RunActionError(
          409,
          "The run handled its failure (a catch, a finally or a compensation ran): relaunch it",
        );
      }
      if (retried === "not-failed") {
        const state = await store.runState(runId);
        throw new RunActionError(
          409,
          `The run is ${state?.status ?? "gone"}: only a failed run is retried`,
        );
      }
      await wake([retried]);
      return { status: "pending", stopping: false };
    },

    async relaunch(runId) {
      const { slug } = await ownRun(runId);
      if ((await store.workflowEnabled(slug)) === false) {
        throw new RunActionError(409, `The workflow ${slug} is disabled`);
      }
      // Its current version runs in the requests of its route: a run of it here would run it
      // outside of any request, which no code of the app expects.
      if (registry.latest(slug).trigger.type === "http") {
        throw new RunActionError(
          409,
          `${slug} now runs in the requests of its route: call the route`,
        );
      }
      // The new run keeps the one it relaunches: each run says the other (J38).
      return trigger(slug, decode(await store.inputOf(runId)), undefined, runId);
    },

    async setEnabled(slug, enabled) {
      if (!workflows.some((workflow) => workflow.slug === slug)) {
        throw new RunActionError(404, `This app runs no workflow ${slug}`);
      }
      if (registry.latest(slug).trigger.type === "http") {
        throw new RunActionError(
          409,
          `${slug} runs in the requests of its route, and is not disabled: remove its route`,
        );
      }
      const set = await store.setEnabled(slug, enabled);
      if (set === undefined) {
        throw new RunActionError(404, `This app runs no workflow ${slug}`);
      }
      return set;
    },
  };

  return {
    workerId,
    owns,
    ...(test && { test }),
    actions,

    sync: () => store.sync(workflows, events),

    async start(roles = {}) {
      if (roles.worker ?? true) {
        worker = wakeJob.createWorker(
          connection,
          async ({ runId, dueAt }) => {
            await executeRun(runnerDeps, runId, dueAt);
          },
          { concurrency: options.concurrency ?? 5 },
        );
        // Without a listener, an error of the worker would end the process.
        worker.on("error", outages.failure("The wake-up worker failed"));
        worker.on("failed", (job, error) => {
          logger.warn({ err: error, runId: job?.data.runId }, "A wake-up failed");
        });
        schedules = createSchedules({
          connection,
          app: options.app,
          scheduled: scheduledOf(workflows),
          trigger: (slug, idempotencyKey) => trigger(slug, {}, idempotencyKey),
          logger,
          onQueueError: outages.failure("The schedule queue failed"),
          intervalMs: options.scheduleSyncIntervalMs ?? 30_000,
        });
        schedules.start();
        const unscheduled = unscheduledOf(workflows);
        if (unscheduled.length > 0) {
          logger.warn(
            { workflows: unscheduled },
            "A cron trigger without a schedule: nothing starts these workflows",
          );
        }
      }
      if (roles.dispatcher ?? true) {
        await dispatcher.start();
      }
      if (roles.catchUp ?? true) {
        catchUp.start();
        if (retentionDays > 0) {
          retention.start();
        }
      }
    },

    async stop() {
      await Promise.all([
        // Before the wait for the steps in flight: an app asked to stop may be killed meanwhile.
        store
          .announceStop()
          .catch((error: unknown) => logger.warn({ err: error }, "The stop could not be recorded")),
        catchUp.stop(),
        retention.stop(),
        dispatcher.stop(),
        schedules?.stop(),
      ]);
      // Without Valkey, the loop of the worker is waiting for it, and would never end.
      await worker?.close(connection.status !== "ready");
      await wakeQueue.queue.close();
      outages.dispose();
    },

    trigger: (slug, input, triggerOptions = {}) =>
      trigger(slug, input, triggerOptions.idempotencyKey),

    // Async: a payload the schema refuses must reject, not throw at the call.
    async emit(event, payload) {
      return store.insertOccurrence(store.db, event, registry.encodePayload(event, payload));
    },

    execute: (runId) => executeRun(runnerDeps, runId),
    runSync: (workflow, input, { idempotencyKey, scope, onReplay, onRun } = {}) => {
      const run = (commit?: CommitKey) => runSync(syncDeps, workflow, input, onRun, commit);
      return idempotencyKey === undefined
        ? run()
        : idempotency.run(workflow.slug, idempotencyKey, input, run, {
            ...(onReplay ? { onReplay } : {}),
            ...(scope === undefined ? {} : { scope }),
          });
    },
    callWorkflow: async (slug, input, { tx, onRun }) => {
      const workflow = registry.latest(slug) as WorkflowDefinition<never>;
      // The turn is released when the call returns, before the caller's transaction commits: it
      // would guarantee nothing, and it writes its value (taken from the input) in `wf.turns`.
      if (workflow.oneAtATime !== undefined && workflow.oneAtATime !== false) {
        throw new Error(
          `The workflow ${slug} runs one at a time: an extension cannot call it in its transaction`,
        );
      }
      // A savepoint around the whole call: a step outside a `transaction` block that fails half
      // way leaves nothing, even if the extension catches the error and commits its own work.
      return tx.transaction((inner) =>
        runSync(syncDeps, workflow, input, onRun, undefined, { tx: inner, exact: true }),
      );
    },
    countStopped: (slug, status, message) =>
      countStoppedCall(syncDeps, slug, problemOfAnswer(status, message)),
    dispatchOnce: () => dispatcher.dispatchOnce(),
    catchUpOnce,
  };
}
