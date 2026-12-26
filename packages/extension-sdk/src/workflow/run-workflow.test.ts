import "reflect-metadata";
import type { DynamicModule, Type } from "@nestjs/common";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { InstalledExtension } from "../extension/installed";
import { event, type ExtensionWorkflow, workflow } from "../index";
import { lendToNodes } from "../node/run-node";
import { workflowsModule, type WorkflowParts } from "./run-workflow";

const paid = event("Payment received", { orderId: z.string() });
const EXTENSION: InstalledExtension = {
  slug: "acme--stripe",
  settings: { sender: "shop" },
  events: { "payment-received": paid },
};

/** An engine that runs each step at once, and keeps what it was given. */
function engine() {
  const declared: Parameters<WorkflowParts["Workflow"]>[0][] = [];
  const journal: unknown[] = [];
  let inStep = false;
  const parts: WorkflowParts = {
    Workflow: (options) => {
      declared.push(options);
      return () => {};
    },
    step: async (key, work, options) => {
      journal.push([key, options]);
      inStep = true;
      try {
        return await work({ idempotencyKey: `run:${key}`, attempt: 1 });
      } finally {
        inStep = false;
      }
    },
    sleep: async (duration) => void journal.push(["sleep", duration]),
    stepInfo: () => {
      if (!inStep) throw new Error("stepInfo() is called inside a step");
      return { idempotencyKey: "", attempt: 1 };
    },
  };
  const run = (made: ExtensionWorkflow, input: unknown = {}) => {
    const { providers } = workflowsModule(EXTENSION, { "thank-customer": made }, parts);
    const [Made] = providers as Type<{ run(input: unknown): Promise<unknown> }>[];
    return new Made!().run(input);
  };
  return { parts, declared, journal, run };
}

afterEach(() => lendToNodes({}));

describe("what the engine is told of a workflow", () => {
  const module = (made: ExtensionWorkflow, extension = EXTENSION) => {
    const { parts, declared } = engine();
    const given: DynamicModule = workflowsModule(extension, { "thank-customer": made }, parts);
    return { given, options: declared[0]! };
  };

  it("is named by the extension and by its file, and starts on the event of the extension", () => {
    const { given, options } = module(workflow("Thank the customer", { on: paid }, () => 1));
    expect(options).toMatchObject({
      slug: "acme--stripe--thank-customer",
      name: "Thank the customer",
      trigger: { type: "event", event: "acme--stripe.payment-received" },
    });
    expect(options.input).toBe(paid.schema);
    expect(given.module.name).toBe("acme--stripe");
  });

  it("starts at its time, in its time zone, with nothing given", () => {
    const { options } = module(
      workflow("Clean", { every: "monday at 8:00", timezone: "Europe/Paris" }, () => 1),
    );
    expect(options.trigger).toEqual({
      type: "cron",
      schedule: "0 8 * * 1",
      timezone: "Europe/Paris",
    });
    expect(options.input.safeParse({}).success).toBe(true);
  });

  it("is refused as the application starts on an event of nobody, or at no time", () => {
    const other = event("Payment received", { orderId: z.string() });
    expect(() => module(workflow("Thank", { on: other }, () => 1))).toThrow(
      /thank-customer of acme--stripe starts on an event it does not have/,
    );
    expect(() => module(workflow("Clean", { every: "day at 8:75" }, () => 1))).toThrow(
      /starts every "day at 8:75"/,
    );
  });

  it("gives each workflow a class of its own", () => {
    const made = workflow("Clean", { every: "hour" }, () => 1);
    const { providers } = workflowsModule(EXTENSION, { one: made, two: made }, engine().parts);
    expect(new Set(providers).size).toBe(2);
  });
});

describe("what the code of a workflow is given", () => {
  it("runs its steps under the key of their name, or the one written beside it", async () => {
    const { journal, run } = engine();
    const made = workflow("Thank", { on: paid }, async ({ input, settings, step, sleep }) => {
      const sent = await step(
        "Send the receipt",
        ({ idempotencyKey, attempt }) => [
          settings["sender"],
          input.orderId,
          idempotencyKey,
          attempt,
        ], //
        { attempts: 3 },
      );
      await sleep("7d");
      await step("Email a review", () => 1, { key: "ask-review" });
      return sent;
    });
    expect(await run(made, { orderId: "o1" })).toEqual(["shop", "o1", "run:send-the-receipt", 1]);
    expect(journal).toEqual([
      ["send-the-receipt", { attempts: 3 }],
      ["sleep", "7d"],
      ["ask-review", {}],
    ]);
  });

  it("lets one step come back in a loop, but not two names under one key", async () => {
    const { journal, run } = engine();
    const loop = workflow("Loop", { every: "hour" }, async ({ step }) => {
      for (const each of [1, 2]) await step("Send it", () => each);
    });
    await run(loop);
    expect(journal.map((entry) => (entry as [string])[0])).toEqual(["send-it", "send-it"]);
    const sleeps = workflow("Sleeps", { every: "hour" }, ({ step }) => step("Sleep", () => 1));
    await expect(run(sleeps)).rejects.toThrow('The steps "sleep()" and "Sleep"');
    const two = workflow("Two", { every: "hour" }, async ({ step }) => {
      await step("Send it", () => 1);
      await step("Send it!", () => 2);
    });
    await expect(run(two)).rejects.toThrow(
      'The steps "Send it" and "Send it!" have the same key, send-it',
    );
  });

  it("asks for a key where a name makes none, and refuses one the engine would read as its own", async () => {
    const { run } = engine();
    const named = (name: string, key?: string) =>
      run(
        workflow("W", { every: "hour" }, ({ step }) =>
          step(name, () => 1, { ...(key && { key }) }),
        ),
      ); //
    await expect(named("発送")).rejects.toThrow('The step "発送" needs a key');
    expect(await named("発送", "ship")).toBe(1);
    await expect(named("Ship", "undo:ship")).rejects.toThrow("needs a key");
  });

  it("reads the database in a step, and refuses it around the steps", async () => {
    class Db {
      #rows = ["a"];
      all() {
        return this.#rows;
      }
    }
    lendToNodes({ db: new Db() });
    const { run } = engine();
    const read = (db: unknown) => (db as Db).all();
    const within = workflow("In", { every: "hour" }, ({ db, step }) =>
      step("Read", () => read(db)),
    );
    expect(await run(within)).toEqual(["a"]);
    const around = workflow("Out", { every: "hour" }, ({ db }) => read(db));
    await expect(run(around)).rejects.toThrow("db is used in a step of a workflow only");
  });
});
