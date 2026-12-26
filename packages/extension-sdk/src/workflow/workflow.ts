import type { z } from "zod";

import type { ExtensionEvent } from "../event/event";
import { both, type Label } from "../extension/label";
import type { HandlerContext } from "../extension/register";
import type { Weekday } from "./reading";

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
type Hour = Digit | `1${Digit}` | 20 | 21 | 22 | 23;
type MonthDay = Exclude<Digit, 0> | `${1 | 2}${Digit}` | 30 | 31;
type Minutes = 2 | 3 | 4 | 5 | 6 | 10 | 12 | 15 | 20 | 30;

/**
 * When a workflow starts at a fixed time: `"5 minutes"` (a number that divides the hour), `"hour"`,
 * `"day at 8:00"`, `"monday at 8:00"`, `"month on 1 at 8:00"`.
 */
export type Every =
  | "minute"
  | `${Minutes} minutes`
  | "hour"
  // The minutes are any number here: spelled out, they would make a type too large to compile.
  // `build` and the application refuse `8:75`.
  | `${"day" | Weekday | `month on ${MonthDay}`} at ${Hour}:${number}`;

/** How long a workflow sleeps: `"30s"`, `"2h"`, `"7d"`. */
export type SleepDuration = `${number}${"s" | "m" | "h" | "d"}`;

/** What the work of a step is told of itself. */
export type StepRun = {
  /** The same each time this step is tried again: give it to the service called, or keep it. */
  idempotencyKey: string;
  /** 1 the first time. */
  attempt: number;
};

export type StepOptions = {
  /** How many times it is tried, the first included: 1 without it. */
  attempts?: number;
  /**
   * What the runs know it by: made from its name without it (`send-the-receipt`). To change the name
   * shown later, write the former one here.
   */
  key?: string;
};

/**
 * Does something once: `await step("Send the receipt", () => sendReceipt(input.orderId))`. What it
 * gives is recorded, and a run that goes on after a restart takes it from there.
 */
export type RunStep = <T>(
  name: string,
  work: (run: StepRun) => T | Promise<T>,
  options?: StepOptions,
) => Promise<T>;

export type WorkflowHandlerContext<Input> = HandlerContext & {
  /** What the event that started it carries. */
  input: Input;
  step: RunStep;
  /** Waits, for days if need be, without holding anything: `await sleep("7d")`. */
  sleep: (duration: SleepDuration) => Promise<void>;
};

export type EventStart<S extends z.ZodType = z.ZodType> = {
  /** The event of the extension it starts on. */
  on: ExtensionEvent<S>;
};
export type ScheduleStart = {
  /** At a fixed time, in place of `on`: `"day at 8:00"`. */
  every: Every;
  /** The time zone it is read in, `Europe/Paris`: UTC without it. */
  timezone?: string;
};

/** What `workflow()` makes: the application runs it with its own engine. */
export type ExtensionWorkflow = {
  kind: "workflow";
  name: Label;
  start: EventStart | ScheduleStart;
  run: (context: WorkflowHandlerContext<unknown>) => Promise<unknown>;
};

/**
 * A workflow of the extension (`*.workflow.ts`, ADR 0097):
 * `workflow("Thank the customer", { on: paymentReceived }, async ({ input, step, sleep }) => …)`.
 * Its file names it for good (`thank-customer`): the text shown may change. Its code runs again
 * from the top each time it goes on, past the steps already done: what it does to the world goes in a
 * step.
 */
export function workflow<S extends z.ZodType>(
  name: string,
  start: EventStart<S>,
  handler: (context: WorkflowHandlerContext<z.output<S>>) => unknown,
): ExtensionWorkflow;
export function workflow(
  name: string,
  start: ScheduleStart,
  handler: (context: WorkflowHandlerContext<Record<string, never>>) => unknown,
): ExtensionWorkflow;
export function workflow(
  name: string,
  start: EventStart | ScheduleStart,
  handler: (context: never) => unknown,
): ExtensionWorkflow {
  // Its input is what the schema of its event gave: what each form above says of it.
  const run = handler as (context: WorkflowHandlerContext<unknown>) => unknown;
  return { kind: "workflow", name: both(name), start, run: async (context) => run(context) };
}
