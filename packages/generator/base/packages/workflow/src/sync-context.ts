import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { type CallProblem, isRefusal, KEPT_PROBLEMS, problemOf } from "./call-problems";
import { CallsInFlight } from "./calls-in-flight";
import { encode } from "./codec";
import { replayingConflicts } from "./conflicts";
import type {
  Duration,
  RollbackOptions,
  StepInfo,
  StepOptions,
  TryBlock,
  WaitOptions,
  WorkflowContext,
  WorkflowDb,
} from "./context";
import { currentStep, type EngineContext, inPlace } from "./current";
import { toMilliseconds } from "./duration";
import type { EngineLogger } from "./engine";
import {
  isFinal,
  leftRunning,
  notInTransaction,
  swallowedStatement,
  WorkflowError,
} from "./errors";
import type { CommitKey } from "./idempotency";
import { MAX_STEPS_OF_RUN, StepLimitReached } from "./limits";
import type { Registry, WorkflowDefinition } from "./registry";
import type { Block, PendingUndo } from "./runner";
import type { Store } from "./store";
import { type HeldTurn, type RequestTurns, turnOf } from "./turns";

export interface SyncDeps {
  store: Store;
  registry: Registry;
  logger: EngineLogger;
  requestTurns: RequestTurns;
  /** The trace of the request under way, kept with a call that does not succeed. */
  traceId?: (() => string | undefined) | undefined;
}

/** What one call of a workflow shares between its contexts. */
interface Call {
  deps: SyncDeps;
  /** Where the workflow writes: the store of the engine, or the transaction lent to the call. */
  store: Store;
  id: string;
  seen: Set<string>;
  undos: PendingUndo[];
  blocks: Block[];
  /** The emissions already made by a step, which its next attempt must not make again. */
  emitted: Set<string>;
  /** A misuse of the engine: thrown again at each call, and the call fails on it, caught or not. */
  fatal?: Error;
  /** The key of the step whose function runs: no other may start meanwhile. */
  stepping?: string | undefined;
  /** The transaction block that is open: nothing written outside of it may start meanwhile. */
  transaction?: TransactionBlock | undefined;
  /** Its turn, when its workflow runs one at a time. */
  turn?: HeldTurn | undefined;
  /** Its steps, and its emissions and launches outside of them, against `maxSteps`. */
  done: number;
  maxSteps: number;
  /** Ends a call that reached its limit, while the code of the workflow waits forever. */
  stop: (error: Error) => void;
  /** Marks the idempotency key of the request in the transaction of a block. */
  commitKey?: CommitKey | undefined;
}

interface RunningStep {
  key: string;
  /** The transaction of a transactional step. */
  tx?: WorkflowDb;
  /** What numbers its emissions, in this attempt. A transactional step has none: they roll back. */
  emissions?: Map<string, number>;
}

const runningStep = new AsyncLocalStorage<RunningStep>();

interface TransactionBlock {
  key: string;
  /** Ends the block on the step limit, while its code waits forever. */
  limit: PromiseWithResolvers<never>;
  /** None until it is open in the database. */
  tx?: WorkflowDb;
  /** Its steps and its emissions that have not ended. */
  calls: CallsInFlight;
}

/** The block the calling code was written in, which `Call.transaction` is checked against. */
const enclosingBlock = new AsyncLocalStorage<TransactionBlock>();

/**
 * The same workflow code, run in the request: nothing is recorded, and nothing resumes it if the
 * process dies. There is no replay here, so a JavaScript `finally` is the right one.
 */
class SynchronousContext implements EngineContext {
  private readonly call: Call;
  private readonly store: Store;
  private readonly prefix: string;
  private readonly scopes = new Map<string, SynchronousContext>();
  /** How many times each workflow was launched from here, outside a step: what numbers the keys. */
  private readonly launches = new Map<string, number>();

  constructor(call: Call, prefix: string) {
    this.call = call;
    this.store = call.store;
    this.prefix = prefix;
  }

  get db(): WorkflowDb {
    return runningStep.getStore()?.tx ?? enclosingBlock.getStore()?.tx ?? this.store.db;
  }

  scope(path: string): WorkflowContext {
    let scoped = this.scopes.get(path);
    if (!scoped) {
      scoped = new SynchronousContext(this.call, this.key(path));
      this.scopes.set(path, scoped);
    }
    return scoped;
  }

  private key(id: string) {
    return this.prefix ? `${this.prefix}.${id}` : id;
  }

  /** A misuse of the engine: the workflow may catch it, the call fails on it all the same. */
  private misuse(error: Error): never {
    this.call.fatal ??= error;
    throw error;
  }

  private assertFine() {
    if (this.call.fatal) {
      throw this.call.fatal;
    }
  }

  /** The turn lost, a workflow that fails undoes what it did all the same. */
  private assertItsTurn(key: string) {
    if (!key.startsWith("undo:")) {
      this.call.turn?.assertHeld();
    }
  }

  /** Counts what a loop does; undoing is not counted, so that it can undo. */
  private count(key: string) {
    if (key.startsWith("undo:")) {
      return;
    }
    if (this.call.done >= this.call.maxSteps) {
      throw new StepLimitReached(this.call.maxSteps);
    }
    this.call.done += 1;
  }

  /**
   * The limit never comes back to the code of the workflow: a `catch` in its loop would go round
   * without end. In a transaction block, the block is rejected from outside, and rolled back.
   */
  private async limited<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof StepLimitReached && !runningStep.getStore()) {
        const block = enclosingBlock.getStore();
        if (block) {
          block.limit.reject(error);
        } else {
          this.call.stop(error);
        }
        return new Promise<never>(() => undefined);
      }
      throw error;
    }
  }

  private assertOutsideStep(method: string) {
    if (runningStep.getStore()) {
      this.misuse(new Error(`ctx.${method} cannot be called inside a step`));
    }
  }

  private assertOutsideTransaction(method: string) {
    const block = enclosingBlock.getStore();
    if (block) {
      this.misuse(notInTransaction(`${method}()`, block.key));
    }
  }

  /** As in a run: nothing started beside a block, or left running by it, writes in the wrong place. */
  private assertInOpenBlock(what: string) {
    const open = this.call.transaction;
    const written = enclosingBlock.getStore();
    if (open !== written) {
      const { key } = (open ?? written)!;
      this.misuse(
        new Error(
          open
            ? `${what} started while the transaction ${key} ran: await each step, one at a time`
            : `${what} started after the end of the transaction ${key} it is in: await each step`,
        ),
      );
    }
  }

  /** As in a run: a call the block it is in must not end before. */
  private inFlight<T>(call: () => Promise<T>): Promise<T> {
    const block = runningStep.getStore() ? undefined : enclosingBlock.getStore();
    return block ? block.calls.track(call()) : call();
  }

  private enter(method: string, id: string) {
    this.assertFine();
    this.assertOutsideStep(method);
    const key = this.key(id);
    this.assertItsTurn(key);
    if (this.call.stepping) {
      this.misuse(
        new Error(
          `${key} started while the step ${this.call.stepping} ran: await each step, one at a time`,
        ),
      );
    }
    if (this.call.seen.has(key)) {
      this.misuse(new Error(`The id ${key} is used twice in this run: use ctx.scope in a loop`));
    }
    this.assertInOpenBlock(key);
    this.count(key);
    this.call.seen.add(key);
    return key;
  }

  /** Postgres answers the commit of an aborted transaction with a rollback, and no error. */
  private async assertNotAborted(tx: WorkflowDb) {
    try {
      await tx.execute(sql`select 1`);
    } catch (error) {
      throw swallowedStatement(error) ?? error;
    }
  }

  private attempt<T>(
    key: string,
    fn: (info: StepInfo) => Promise<T>,
    info: StepInfo,
    transactional: boolean | undefined,
  ): Promise<T> {
    if (!transactional) {
      return runningStep.run({ key, emissions: new Map() }, () =>
        currentStep.run({ info }, () => fn(info)),
      );
    }
    // In a block, a savepoint of its transaction: the step that fails is undone alone.
    const inBlock = enclosingBlock.getStore()?.tx;
    const db = inBlock ?? this.store.db;
    const run = () =>
      db.transaction(async (tx) => {
        const output = await runningStep.run({ key, tx }, () =>
          currentStep.run({ info, tx }, () => fn(info)),
        );
        await this.assertNotAborted(tx);
        // Thrown before the commit, what the step wrote is undone with it.
        this.assertItsTurn(key);
        return output;
      });
    // In a block, the whole block runs again, not this step alone.
    return inBlock ? run() : replayingConflicts(this.call.deps.logger, key, run);
  }

  step<T>(
    id: string,
    fn: (info: StepInfo) => Promise<T>,
    options: StepOptions<T> = {},
  ): Promise<T> {
    return this.limited(() => this.inFlight(() => this.runStep(id, fn, options)));
  }

  private async runStep<T>(
    id: string,
    fn: (info: StepInfo) => Promise<T>,
    options: StepOptions<T>,
  ): Promise<T> {
    const key = this.enter("step", id);
    const idempotencyKey = `${this.call.id}:${key}`;
    const { backoff = "1s", onFailure, undo } = options;
    // In a block, a step joins its transaction, and is tried once: as in a run.
    const inBlock = enclosingBlock.getStore() !== undefined;
    const attempts = inBlock ? 1 : (options.attempts ?? 1);
    const transactional = inBlock || options.transactional;
    for (let attempt = 1; ; attempt += 1) {
      try {
        this.call.stepping = key;
        let output: T;
        try {
          output = await this.attempt(key, fn, { idempotencyKey, attempt }, transactional);
        } finally {
          this.call.stepping = undefined;
        }
        this.assertFine();
        if (undo) {
          this.call.undos.push({ key, run: (ctx) => undo(ctx, output) });
        }
        return output;
      } catch (error) {
        if (attempt < attempts && !isFinal(error)) {
          await delay(toMilliseconds(backoff) * 2 ** (attempt - 1));
        } else if (onFailure?.action === "skip") {
          return onFailure.value;
        } else {
          throw error;
        }
      }
    }
  }

  transaction<T>(id: string, work: (ctx: EngineContext) => Promise<T>): Promise<T> {
    return this.limited(() => this.runTransaction(id, work));
  }

  private async runTransaction<T>(
    id: string,
    work: (ctx: EngineContext) => Promise<T>,
  ): Promise<T> {
    this.assertFine();
    this.assertOutsideTransaction("transaction");
    const key = this.enter("transaction", id);
    const undosFrom = this.call.undos.length;
    const limit = Promise.withResolvers<never>();
    const block: TransactionBlock = { key, calls: new CallsInFlight(), limit };
    // Open before anything is awaited: what starts beside it meanwhile is refused.
    this.call.transaction = block;
    const seen = new Set(this.call.seen);
    const { done } = this.call;
    const run = () =>
      this.store.transaction(async (tx) => {
        block.tx = tx;
        try {
          const ran = enclosingBlock.run(block, () => work(this.scope(id) as SynchronousContext));
          const output = await Promise.race([ran, block.limit.promise]);
          await this.leaveNothingRunning(block);
          await this.assertNotAborted(tx);
          this.assertItsTurn(key);
          await this.call.commitKey?.(tx);
          return output;
        } catch (error) {
          await this.leaveNothingRunning(block);
          throw error;
        }
      });
    try {
      return await replayingConflicts(this.call.deps.logger, key, run, () => {
        // As if the block had not run: its keys are free again.
        this.call.seen = new Set(seen);
        this.call.done = done;
        this.call.undos.splice(undosFrom);
        this.scopes.delete(id);
      });
    } catch (error) {
      // Rolled back, its steps did nothing: there is nothing to undo.
      this.call.undos.splice(undosFrom);
      throw error;
    } finally {
      this.call.transaction = undefined;
    }
  }

  /** Before the commit, or the rollback: a step the block did not await would write after it. */
  private async leaveNothingRunning(block: TransactionBlock) {
    if (block.calls.some) {
      this.call.fatal ??= leftRunning(block.key);
      await block.calls.ended();
    }
    this.assertFine();
  }

  private async refuse(method: string): Promise<never> {
    this.assertOutsideTransaction(method);
    throw new Error(`ctx.${method} needs a durable workflow: a request cannot wait`);
  }

  sleep(_id: string, _duration: Duration): Promise<void> {
    return this.refuse("sleep");
  }

  waitFor<T>(_id: string, _event: string, _options: WaitOptions): Promise<T | null> {
    return this.refuse("waitFor");
  }

  emit(event: string, payload: unknown): Promise<void> {
    return this.limited(() => this.inFlight(() => this.runEmit(event, payload)));
  }

  private async runEmit(event: string, payload: unknown): Promise<void> {
    this.assertFine();
    const encoded = this.call.deps.registry.encodePayload(event, payload);
    const step = runningStep.getStore();
    if (!step) {
      this.assertInOpenBlock(`The emission of ${event}`);
      this.count(this.prefix);
    }
    if (!step?.emissions) {
      await this.store.insertOccurrence(this.db, event, encoded);
      return;
    }
    const rank = step.emissions.get(event) ?? 0;
    step.emissions.set(event, rank + 1);
    const key = `${step.key}.emit:${event}#${rank}`;
    if (!this.call.emitted.has(key)) {
      await this.store.insertOccurrence(this.db, event, encoded);
      this.call.emitted.add(key);
    }
  }

  launch(workflow: string, input: unknown): Promise<void> {
    return this.limited(() => this.runLaunch(workflow, input));
  }

  private async runLaunch(workflow: string, input: unknown): Promise<void> {
    this.assertFine();
    // Refused here, in the request that launches: a bad input fails it, nothing starts.
    this.call.deps.registry.latest(workflow).input.parse(input);
    const step = runningStep.getStore();
    if (step?.tx) throw new Error("launch() is not for a transactional step: emit an event");
    this.assertOutsideTransaction("launch");
    if (!step) {
      this.count(this.prefix);
    }
    const name = `launch:${workflow}`;
    const ranks = step?.emissions ?? this.launches;
    const rank = ranks.get(name) ?? 0;
    ranks.set(name, rank + 1);
    const key = `${step?.key ?? this.key(name)}.${name}#${rank}`;
    // A step retried in the same request does not start it twice. The run is due at once: the
    // catch-up task wakes it, a request holding no wake-up queue to do it itself.
    if (!this.call.emitted.has(key)) {
      await this.store.createRun(workflow, encode(input));
      this.call.emitted.add(key);
    }
  }

  try<T>(id: string, block: TryBlock<T>): Promise<T> {
    return this.limited(() => this.runTry(id, block));
  }

  private async runTry<T>(id: string, block: TryBlock<T>): Promise<T> {
    this.enter("try", id);
    const { blocks, undos } = this.call;
    const current: Block = { undosFrom: undos.length, catching: false };
    blocks.push(current);
    try {
      try {
        return await block.steps(this.scope(`${id}.try`));
      } catch (error) {
        if (!block.catch) {
          throw error;
        }
        current.catching = true;
        return await block.catch(this.scope(`${id}.catch`), error);
      }
    } finally {
      blocks.pop();
      await block.finally?.(this.scope(`${id}.finally`));
    }
  }

  async rollback({ scope = "block" }: RollbackOptions = {}): Promise<void> {
    this.assertFine();
    this.assertOutsideStep("rollback");
    this.assertOutsideTransaction("rollback");
    const block = this.call.blocks.at(-1);
    if (!block?.catching) {
      this.misuse(new Error("ctx.rollback belongs in the catch of a ctx.try"));
    }
    await this.undoFrom(scope === "run" ? 0 : block.undosFrom);
  }

  undoMark(): number {
    return this.call.undos.length;
  }

  /** The rollback of `rollback()`: the catch it is in is the workflow's own. */
  async undoTo(index: number): Promise<void> {
    this.assertFine();
    this.assertOutsideStep("rollback");
    this.assertOutsideTransaction("rollback");
    await this.undoFrom(index);
  }

  /** The latest first. An undo that fails is reported, and stops nothing. */
  async undoFrom(index: number) {
    const { undos, deps } = this.call;
    // Taken off first, as the steps of an undo put their own undos on the list: never run, these
    // are dropped after.
    const pending = undos.splice(index);
    for (const { key, run } of pending.toReversed()) {
      try {
        const ctx = new SynchronousContext(this.call, `undo:${key}`);
        await inPlace(ctx, () => run(ctx));
      } catch (error) {
        deps.logger.warn({ err: error, stepKey: key }, "A step could not be undone");
      }
    }
    undos.splice(index);
  }
}

/** Runs a workflow in the request, and gives what it returns or throws what it throws. */
export async function runSync<Output>(
  deps: SyncDeps,
  workflow: WorkflowDefinition<Output>,
  input: unknown,
  onRun?: () => void,
  commitKey?: CommitKey,
  lent?: { tx: WorkflowDb; exact: boolean },
): Promise<Output> {
  if (lent?.exact) {
    refuseUndeclared(workflow, input);
  }
  const parsed = workflow.input.parse(input);
  const turn = turnOf(workflow, parsed);
  // From here the call is counted by its end: a refusal before is for `countStopped`.
  const call = (held?: HeldTurn) => {
    onRun?.();
    return runCall(deps, workflow, parsed, held, commitKey, lent?.tx);
  };
  return turn === undefined ? call() : deps.requestTurns.run(turn, call);
}

async function runCall<Output>(
  deps: SyncDeps,
  workflow: WorkflowDefinition<Output>,
  parsed: unknown,
  turn?: HeldTurn,
  commitKey?: CommitKey,
  tx?: WorkflowDb,
): Promise<Output> {
  const limit = Promise.withResolvers<never>();
  const call: Call = {
    deps,
    store: tx ? deps.store.within(tx) : deps.store,
    id: randomUUID(),
    seen: new Set(),
    undos: [],
    blocks: [],
    emitted: new Set(),
    turn,
    done: 0,
    maxSteps: workflow.maxSteps ?? MAX_STEPS_OF_RUN,
    stop: limit.reject,
    commitKey,
  };
  const context = new SynchronousContext(call, "");
  try {
    const output = await Promise.race([
      inPlace(context, () => workflow.run(context, parsed as never)),
      limit.promise,
    ]);
    if (call.fatal) {
      throw call.fatal;
    }
    await settled(call, countEnd(deps, workflow.slug));
    return output;
  } catch (error) {
    if (workflow.rollbackOnFailure) {
      await context.undoFrom(0);
    }
    // An error of the engine the workflow caught is what the call fails on.
    const thrown = call.fatal ?? error;
    const problem = problemOf(thrown);
    await settled(
      call,
      countEnd(deps, workflow.slug, problem).then(() => keepProblem(deps, workflow.slug, problem)),
    );
    throw thrown;
  }
}

/**
 * The counters are written on the pool of the engine. A call over a lent transaction is made by a
 * caller that holds a connection of that pool, so waiting for another one would hang when every
 * connection is held by such a caller (#1966): the write is left to go on by itself, queued until a
 * connection is free. Best effort already, it never throws. As a result, a failed call is counted a
 * moment after it throws, not before.
 */
async function settled(call: Call, write: Promise<void>) {
  if (call.store === call.deps.store) {
    await write;
  }
}

/**
 * A workflow an extension calls takes the fields it declares and no other: a schema strips what it
 * does not know, which would hide that a caller sent a `role` the workflow never asked for.
 * Refused before anything runs. Only an object schema declares fields; any other is left to itself.
 */
function refuseUndeclared(workflow: WorkflowDefinition, input: unknown) {
  const schema = workflow.input;
  if (!(schema instanceof z.ZodObject) || typeof input !== "object" || input === null) {
    return;
  }
  const declared = new Set(Object.keys(schema.shape));
  const extra = Object.keys(input).filter((key) => !declared.has(key));
  if (extra.length > 0) {
    throw new WorkflowError(
      422,
      `The workflow ${workflow.slug} does not take: ${extra.join(", ")}. It takes: ${[...declared].join(", ")}.`,
    );
  }
}

/**
 * Counts a call of a route answered before its workflow ran (a key missing, a body its schema
 * refuses, no turn), as the call that threw it would be.
 */
export async function countStoppedCall(deps: SyncDeps, slug: string, problem: CallProblem) {
  await countEnd(deps, slug, problem);
  await keepProblem(deps, slug, problem);
}

/**
 * A call records nothing, but its end is counted by slug and by 5 minutes, for the statistics
 * (revision 22), a refusal apart from a failure (revision 25). Best effort: a counter that cannot
 * be written never fails the call.
 */
async function countEnd(deps: SyncDeps, slug: string, problem?: CallProblem) {
  const refused = problem && isRefusal(problem) ? 1 : 0;
  const failed = problem && !refused ? 1 : 0;
  const completed = problem ? 0 : 1;
  try {
    await deps.store.db.execute(sql`
      insert into wf.sync_counts (slug, at, completed, failed, refused)
      values (${slug}, to_timestamp(floor(extract(epoch from now()) / 300) * 300), ${completed}, ${failed}, ${refused})
      on conflict (slug, at) do update
        set completed = wf.sync_counts.completed + excluded.completed,
            failed = wf.sync_counts.failed + excluded.failed,
            refused = wf.sync_counts.refused + excluded.refused
    `);
  } catch (error) {
    deps.logger.warn({ err: error, slug }, "A workflow run in the request could not be counted");
  }
}

/**
 * Keeps why a call was refused or failed (revision 25), and drops those of its workflow past
 * `KEPT_PROBLEMS`, refusals first: anyone can have a call refused, a missing key is enough, and
 * such calls must not push the failures out. Best effort, as the counter is.
 */
async function keepProblem(deps: SyncDeps, slug: string, { status, message }: CallProblem) {
  try {
    await deps.store.db.execute(sql`
      insert into wf.sync_failures (slug, at, status, message, trace_id)
      values (${slug}, clock_timestamp(), ${status}, ${message}, ${deps.traceId?.() ?? null})
    `);
    // A statement of its own, which sees the row just written: ranked with the others, a refusal
    // that comes after KEPT_PROBLEMS failures is the one dropped.
    await deps.store.db.execute(sql`
      delete from wf.sync_failures where id in (
        select id from wf.sync_failures where slug = ${slug}
        order by (status not between 400 and 499) desc, at desc, id desc
        offset ${KEPT_PROBLEMS}
      )
    `);
  } catch (error) {
    deps.logger.warn(
      { err: error, slug },
      "The cause of a workflow run in the request could not be kept",
    );
  }
}
