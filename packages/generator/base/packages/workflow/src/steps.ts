import { sql } from "drizzle-orm";
import type { z } from "zod";

import type { Duration, StepInfo, StepOptions, WaitOptions, WorkflowContext } from "./context";
import { currentPlace, currentStep, type EngineContext, inPlace, type Place } from "./current";
import { WorkflowBusy } from "./errors";
import type { EventDefinition } from "./registry";

// A workflow written as plain code: its steps are methods decorated `@Step`, and the
// other primitives are imported. Each finds the run it is in through `AsyncLocalStorage`, as the
// runner sets it around the code of the workflow; `ctx` stays what the runner works with.

function here(name: string): Place {
  const place = currentPlace.getStore();
  if (!place) {
    throw new Error(`${name}() is called by the code of a workflow, while it runs`);
  }
  return place;
}

/** A key met again in the same place gets a number: `log`, then `log#2`, `log#3`. */
function numbered(place: Place, base: string) {
  const count = (place.counts.get(base) ?? 0) + 1;
  place.counts.set(base, count);
  return count === 1 ? base : `${base}#${count}`;
}

/**
 * The settings of a step written in place. What undoes a step is a method, that `@Step({ undo })`
 * names: a step that needs one is written as a method.
 */
export type StepInPlaceOptions<T> = Omit<StepOptions<T>, "undo">;

/** A step written in place, for a line that does not deserve a method: `step("now", () => new Date())`. */
export function step<T>(
  key: string,
  fn: (info: StepInfo) => Promise<T> | T,
  options?: StepInPlaceOptions<T>,
): Promise<T> {
  const place = here("step");
  return place.ctx.step(numbered(place, key), async (info) => fn(info), options);
}

/** Puts the run to sleep, without holding a worker. Its key is `sleep`, unless one is given. */
export function sleep(duration: Duration, { key }: { key?: string } = {}): Promise<void> {
  const place = here("sleep");
  return place.ctx.sleep(numbered(place, key ?? "sleep"), duration);
}

type EventRef = string | EventDefinition;

/** What an event carries: typed when the event is given by its definition. */
export type PayloadOf<Event extends EventRef> =
  Event extends EventDefinition<infer Schema> ? z.output<Schema> : unknown;

const nameOf = (event: EventRef) => (typeof event === "string" ? event : event.name);

/**
 * Waits for an event: its payload, or `null` once the timeout has passed. Its key is
 * `wait:<event>` with the dots of the event name written `_`, unless one is given.
 */
export function waitFor<Event extends EventRef>(
  event: Event,
  { key, ...options }: WaitOptions & { key?: string },
): Promise<PayloadOf<Event> | null> {
  const place = here("waitFor");
  const name = nameOf(event);
  return place.ctx.waitFor<PayloadOf<Event>>(
    numbered(place, key ?? `wait:${name.replaceAll(".", "_")}`),
    name,
    options,
  );
}

/** Emits an event: with the step it is in, or on its own, once. */
export function emit<Event extends EventRef>(
  event: Event,
  payload: PayloadOf<Event>,
): Promise<void> {
  return here("emit").ctx.emit(nameOf(event), payload);
}

/**
 * Launches another workflow of the application, by its slug, with its input: its run starts on
 * its own and this one goes on without waiting. It starts whatever starts that workflow otherwise
 * (an event, a route, a schedule), once even if this run is replayed.
 */
export function launch(workflow: string, input: unknown): Promise<void> {
  return here("launch").ctx.launch(workflow, input);
}

/**
 * A named block: the keys of what it holds are under its name, and `rollback()` in it undoes
 * only its own steps. A name that comes back is numbered, as a key is.
 */
export function group<T>(name: string, work: () => Promise<T>): Promise<T> {
  const place = here("group");
  const ctx = place.ctx.scope(numbered(place, name)) as EngineContext;
  return currentPlace.run({ ctx, counts: new Map(), undosFrom: place.ctx.undoMark() }, work);
}

/**
 * A block whose steps write together: their writes, their rows in the journal and the events it
 * emits commit at its end, or none does if it fails. The keys of what it holds are under its name,
 * as for a group. It cannot pause, wait, launch a workflow, roll back or hold another one, and a
 * step is tried once in it, whatever its `attempts`.
 */
export function transaction<T>(name: string, work: () => Promise<T>): Promise<T> {
  const place = here("transaction");
  const undosFrom = place.ctx.undoMark();
  return place.ctx.transaction(numbered(place, name), (ctx) =>
    currentPlace.run({ ctx, counts: new Map(), undosFrom }, work),
  );
}

/** How long a request waits for its turn on a value before it is told to come back. */
const LOCK_WAIT_MS = 10_000;

/** How often it asks again: a lock that is free is taken at once, so this is only the busy case. */
const LOCK_POLL_MS = 15;

/**
 * Waits for its turn on a value, in a transaction block: only one transaction holds the lock of
 * `scope` and `value` at a time, until the block commits or rolls back. A request on another value
 * does not wait. It is the answer to two requests that read the same thing, decide, then both
 * write: lock the value that decides (`item_id`, not the whole workflow) before reading.
 *
 * `scope` names what the value is of (`items`), and is shared by every workflow that locks the
 * same kind of value: two workflows that change the same item exclude each other. A request that
 * waits more than 10 seconds is refused with a 409, a refusal that asks to try again.
 */
export function lock(scope: string, value: unknown): Promise<void> {
  const place = here("lock");
  if (value === undefined || value === null || value === "") {
    throw new Error(`lock("${scope}") needs a value to lock: it got ${String(value)}`);
  }
  // A text or a number is its own name; anything else (an object) by its JSON.
  const written =
    typeof value === "string" || typeof value === "number" || typeof value === "bigint"
      ? String(value)
      : JSON.stringify(value);
  const name = `${scope}:${written}`;
  return place.ctx.step(numbered(place, `lock:${scope}`), async () => {
    const tx = currentStep.getStore()?.tx;
    if (!tx) {
      throw new Error(
        `lock("${scope}") belongs in a transaction block: outside of one it would be let go at once`,
      );
    }
    // A polled try, not a blocking wait: `lock_timeout` is a setting of the whole transaction.
    const deadline = performance.now() + LOCK_WAIT_MS;
    for (;;) {
      const result = await tx.execute<{ taken: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${name}, 0)) as taken`,
      );
      if (result.rows[0]?.taken) {
        return;
      }
      if (performance.now() > deadline) {
        throw new WorkflowBusy(409, `Another request is working on ${name}: try again.`);
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
    }
  });
}

/**
 * In a `catch`: undoes the steps of the innermost group, or of the run outside of any, the latest
 * first. `{ scope: "run" }` undoes those of the whole run.
 */
export function rollback({ scope = "group" }: { scope?: "group" | "run" } = {}): Promise<void> {
  const place = here("rollback");
  return place.ctx.undoTo(scope === "run" ? 0 : place.undosFrom);
}

/** The step whose code runs: its idempotency key, the same at each attempt, and its attempt. */
export function stepInfo(): StepInfo {
  const step = currentStep.getStore();
  if (!step) {
    throw new Error("stepInfo() is called inside a step");
  }
  return step.info;
}

/** What a key that says a secret shows in the journal. */
export const MASK = "••••";

export const SECRET_KEYS = "token|password|passwd|secret|api[-_]?key|authorization|cookie";
const SECRET = new RegExp(SECRET_KEYS, "i");

const ADDRESS = /^https?:\/\//i;

/** An address as the journal shows it: its query, its fragment and its credentials hold tokens. */
function shownAddress(address: string) {
  try {
    const { origin, pathname } = new URL(address);
    return origin + pathname;
  } catch {
    return address.replace(/[?#].*$/s, "");
  }
}

/** An address in a sentence, when it has a query, a fragment or credentials: another stays as said. */
const ADDRESS_WITHIN = /https?:\/\/[^\s"'<>]*[?#@][^\s"'<>]*/gi;

/** A text as the journal shows it: an address alone, a sentence that holds some, or no address. */
function shownText(text: string) {
  if (ADDRESS.test(text) && !/\s/.test(text)) return shownAddress(text);
  // What starts as an address may have a space in its query: all that follows the query goes.
  const cut = ADDRESS.test(text) ? text.replace(/[?#].*$/s, "") : text;
  return cut.replace(ADDRESS_WITHIN, shownAddress);
}

/**
 * A value as the journal may show it: the secrets of its plain objects masked, at any depth, and
 * an address without its query, alone or in the text of a message.
 */
export function masked(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") {
    return shownText(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "[circular]";
  }
  if (Array.isArray(value)) {
    seen.add(value);
    return value.map((item) => masked(item, seen));
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    // A date, a class of its own: as the codec takes it.
    return value;
  }
  seen.add(value);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, SECRET.test(key) ? MASK : masked(item, seen)]),
  );
}

/**
 * What a step written as a method gives, once awaited: `StepOutput<CheckoutWorkflow, "reserve">`, to
 * type what another method takes of it.
 */
export type StepOutput<Class, Name extends keyof Class> = Class[Name] extends (
  ...args: never[]
) => infer Result
  ? Awaited<Result>
  : never;

/** The options of a step written as a method. */
export interface StepMethodOptions<T = unknown> extends Pick<
  StepOptions<T>,
  "attempts" | "backoff" | "transactional" | "onFailure"
> {
  /**
   * Its key: the name of the method by default, numbered when it comes back. A function of the
   * arguments gives one per call, which must then be unique in its place.
   */
  key?: string | ((...args: never[]) => string);
  /** The method that undoes it: given what this step gave, then the arguments of this step. */
  undo?: string;
  /**
   * What the journal shows of what it works on: its arguments by default, their secrets masked;
   * a function of the arguments to choose; `false` for nothing.
   */
  input?: false | ((...args: never[]) => unknown);
}

type Method = (this: unknown, ...args: unknown[]) => unknown;

const FUNCTION_SLUG = Symbol("workflow function");

function slugOf(self: unknown): string | undefined {
  const type = (self as { constructor?: { [FUNCTION_SLUG]?: string } } | undefined)?.constructor;
  return type?.[FUNCTION_SLUG];
}

/** One argument shows as itself, several as their list. */
const shown = (values: unknown[]) =>
  values.length === 0 ? undefined : values.length === 1 ? values[0] : values;

function methodOf(self: unknown, name: string): (...args: unknown[]) => Promise<unknown> {
  const method = (self as Record<string, unknown> | undefined)?.[name];
  if (typeof method !== "function") {
    throw new Error(`The undo ${name} is not a method of the class of this step`);
  }
  return async (...args) => (method as Method).apply(self, args);
}

function asStep(original: Method, name: string, options: StepMethodOptions): Method {
  const { key, undo, input, ...settings } = options;
  return function stepOfMethod(this: unknown, ...args: unknown[]) {
    const place = currentPlace.getStore();
    // Outside of a run, or within a step that calls it: a method as any other.
    if (!place || currentStep.getStore()) {
      return original.apply(this, args);
    }
    const own = typeof key === "function" ? key(...(args as never[])) : (key ?? name);
    const slug = slugOf(this);
    const full = slug === undefined ? own : `${slug}.${own}`;
    // A key a function gives is the step's own: it is not numbered, and must not come back.
    const stepKey = typeof key === "function" ? full : numbered(place, full);
    return place.ctx.step(stepKey, async () => original.apply(this, args), {
      ...settings,
      ...(input !== false && {
        input: () => masked(input ? input(...(args as never[])) : shown(args)),
      }),
      ...(undo !== undefined && {
        undo: (ctx: WorkflowContext, output: unknown) =>
          inPlace(ctx as EngineContext, () => methodOf(this, undo)(output, ...args)),
      }),
    });
  };
}

/** What a decorator of methods is, compiled as Nest does (legacy) or as the standard says. */
export interface MethodDecorator {
  (target: object, name: string | symbol, descriptor: PropertyDescriptor): PropertyDescriptor;
  (value: Method, context: ClassMethodDecoratorContext): Method;
}

/** A step written as a method of a workflow or of a function. */
export function Step(options: StepMethodOptions = {}): MethodDecorator {
  return ((...given: unknown[]) => {
    const [target, second, descriptor] = given;
    if (typeof second === "object" && second !== null && "kind" in second) {
      // Standard decorators: bound to each instance as it is made.
      const context = second as ClassMethodDecoratorContext;
      const name = String(context.name);
      const wrapped = asStep(target as Method, name, options);
      context.addInitializer(function (this: unknown) {
        (this as Record<string, unknown>)[name] = wrapped.bind(this);
      });
      return wrapped;
    }
    // Legacy decorators, as Nest compiles them: bound to the instance on first use, so that
    // `items.map(this.pick)` keeps its `this`.
    const name = String(second);
    const wrapped = asStep((descriptor as PropertyDescriptor).value as Method, name, options);
    return {
      configurable: true,
      enumerable: (descriptor as PropertyDescriptor).enumerable ?? false,
      get(this: object) {
        // The prototype itself, as Nest reads the methods of a class: unbound.
        if (Object.getOwnPropertyDescriptor(this, name)?.get) {
          return wrapped;
        }
        const bound = wrapped.bind(this);
        Object.defineProperty(this, name, {
          value: bound,
          configurable: true,
          writable: true,
          enumerable: false,
        });
        return bound;
      },
    };
  }) as MethodDecorator;
}

/** What a decorator of classes is, compiled as Nest does (legacy) or as the standard says. */
export interface ClassDecorator {
  (target: abstract new (...args: never[]) => unknown, context?: ClassDecoratorContext): void;
}

/**
 * A function shared by workflows: a class whose `@Step` methods are steps, with keys
 * under its slug, `invoices.send`.
 */
export function WorkflowFunction({ slug }: { slug: string }): ClassDecorator {
  return (target) => {
    (target as unknown as Record<symbol, string>)[FUNCTION_SLUG] = slug;
  };
}

/**
 * The database as the code of a workflow sees it: in a transactional step, the transaction of the
 * step, with its emissions; anywhere else, the database itself.
 */
export function stepAwareDb<Db extends object>(db: Db): Db {
  return new Proxy(db, {
    get(target, property) {
      const source = (currentStep.getStore()?.tx ?? target) as Db;
      const value: unknown = Reflect.get(source, property);
      return typeof value === "function" ? (value as Method).bind(source) : value;
    },
  });
}
