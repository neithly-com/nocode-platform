import type { DynamicModule, Type } from "@nestjs/common";
import { z } from "zod";

import { eventKey, nameOfEvent } from "../event/emit";
import { contextOf, type InstalledExtension } from "../extension/installed";
import { givenBy } from "../extension/register";
import { lentServices } from "../node/run-node";
import { cronOfEvery, stepKey } from "./reading";
import type { ExtensionWorkflow, RunStep, SleepDuration, StepRun } from "./workflow";

/** What the application gives of its engine to run a workflow, as its own workflows import it. */
export type WorkflowParts = {
  /** The decorator of `src/workflows`: the engine finds the classes that have it. */
  Workflow: (options: {
    slug: string;
    name: string;
    trigger:
      | { type: "event"; event: string }
      | { type: "cron"; schedule: string; timezone?: string };
    input: z.ZodType;
  }) => ClassDecorator;
  step: <T>(
    key: string,
    work: (run: StepRun) => T | Promise<T>,
    options?: { attempts?: number },
  ) => Promise<T>;
  sleep: (duration: SleepDuration) => Promise<void>;
  /** The step around the call: it throws where there is none. */
  stepInfo: () => StepRun;
};

/** The name the engine knows a workflow of an extension under: `acme--stripe--thank-customer`. */
export const workflowKey = (extension: string, name: string) => `${extension}--${name}`;

/** The steps of one run: their keys, and two names that would take the same refused. */
function stepsOf(parts: WorkflowParts): RunStep {
  // The engine keeps the sleeps of the run under that key.
  const names = new Map([["sleep", "sleep()"]]);
  return async (name, work, { key, attempts } = {}) => {
    const own = key ?? stepKey(name);
    if (own === "" || own !== stepKey(own)) {
      throw new Error(
        `The step "${name}" needs a key in lowercase words joined by dashes: { key: "send-the-receipt" }`,
      );
    }
    const other = names.get(own);
    // The engine would number the second as the first met again, and mix them up once one goes.
    if (other !== undefined && other !== name) {
      throw new Error(`The steps "${other}" and "${name}" have the same key, ${own}`);
    }
    names.set(own, name);
    return parts.step(own, work, attempts === undefined ? {} : { attempts });
  };
}

/**
 * The database in a workflow, within a step only: the code around the steps runs again each time
 * the run goes on, and would write again.
 */
function inSteps<Db>(db: Db, stepInfo: WorkflowParts["stepInfo"]): Db {
  if (typeof db !== "object" || db === null) return db;
  return new Proxy(db, {
    get(target, property) {
      try {
        stepInfo();
      } catch {
        throw new Error(
          "db is used in a step of a workflow only: what is around the steps runs again each time the run goes on",
        );
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
}

function startOf(extension: InstalledExtension, name: string, { start }: ExtensionWorkflow) {
  if ("on" in start) {
    const event = nameOfEvent(extension, start.on);
    if (event === undefined) {
      throw new Error(
        `The workflow ${name} of ${extension.slug} starts on an event it does not have (${start.on.name.en}): export it by default from a *.event.ts of the extension`,
      );
    }
    return {
      trigger: { type: "event" as const, event: eventKey(extension.slug, event) },
      input: start.on.schema,
    };
  }
  const schedule = cronOfEvery(start.every);
  if (schedule === undefined) {
    throw new Error(
      `The workflow ${name} of ${extension.slug} starts every "${start.every}", which is not a time it can start at: "day at 8:00"`,
    );
  }
  const { timezone } = start;
  return {
    trigger: {
      type: "cron" as const,
      schedule,
      ...(timezone === undefined ? {} : { timezone }),
    },
    // A schedule gives nothing.
    input: z.object({}),
  };
}

/** A workflow as the engine of the application runs its own: a class with its `@Workflow`. */
function classOf(
  extension: InstalledExtension,
  name: string,
  workflow: ExtensionWorkflow,
  parts: WorkflowParts,
): Type {
  class ExtensionWorkflowRun {
    async run(input: unknown) {
      const given = givenBy(contextOf(extension, lentServices()));
      return workflow.run({
        ...given,
        db: inSteps(given.db, parts.stepInfo),
        input,
        step: stepsOf(parts),
        sleep: (duration) => parts.sleep(duration),
      });
    }
  }
  parts.Workflow({
    slug: workflowKey(extension.slug, name),
    name: workflow.name.en,
    ...startOf(extension, name, workflow),
  })(ExtensionWorkflowRun);
  return ExtensionWorkflowRun;
}

/**
 * The workflows of one extension, by the name of their file, in a module named after it: the
 * application files its workflows by module.
 */
export function workflowsModule(
  extension: InstalledExtension,
  workflows: Readonly<Record<string, ExtensionWorkflow>>,
  parts: WorkflowParts,
): DynamicModule {
  const module = class {};
  Object.defineProperty(module, "name", { value: extension.slug });
  return {
    module,
    providers: Object.entries(workflows).map(([name, each]) =>
      classOf(extension, name, each, parts),
    ),
  };
}
