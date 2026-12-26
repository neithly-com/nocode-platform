import { describe, expect, it } from "vitest";

import { WorkflowError } from "./errors";
import {
  emit,
  group,
  MASK,
  masked,
  rollback,
  sleep,
  Step,
  step,
  stepAwareDb,
  stepInfo,
  waitFor,
  WorkflowFunction,
} from "./steps";
import { recordEffect, testEvent, testWorkflow } from "./testing/fixtures";
import { useHarness } from "./testing/harness";

// A workflow written as plain code: its steps are methods decorated `@Step`, the rest
// of the engine is imported, and `run(input)` has no `ctx`, as a Nest module calls it.

const t = useHarness();

/** A workflow whose code is the method `run` of a class. */
function workflowOf(slug: string, make: () => { run(input: unknown): Promise<unknown> }) {
  return testWorkflow(slug, async (_ctx, input) => make().run(input));
}

const keysOf = async (runId: string) => (await t.stepsOf(runId)).map((row) => row.stepKey);

describe("a step written as a method", () => {
  it("is a step under the name of the method, replayed without running again", async () => {
    const calls = { reserve: 0, charge: 0 };
    class Checkout {
      async run() {
        const reserved = await this.reserve(2);
        await sleep("1ms");
        return this.charge(reserved);
      }

      @Step()
      async reserve(quantity: number) {
        calls.reserve += 1;
        return { quantity };
      }

      @Step({ attempts: 2 })
      async charge(reserved: { quantity: number }) {
        calls.charge += 1;
        return reserved.quantity * 10;
      }
    }
    const workflow = workflowOf("methods-checkout", () => new Checkout());
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");
    await t.waitUntilDue(runId);
    expect(await engine.execute(runId)).toBe("completed");

    expect(calls).toEqual({ reserve: 1, charge: 1 });
    expect(await keysOf(runId)).toEqual(["charge", "reserve", "sleep"]);
    expect((await t.runOf(runId)).output).toBe(20);
  });

  it("numbers a key that comes back, and takes one from the arguments when told", async () => {
    class Picking {
      async run() {
        for (const sku of ["a", "b"]) {
          await this.log(sku);
          await this.pick(sku);
        }
        await step("now", () => 1);
        await step("now", () => 2);
      }

      @Step()
      async log(sku: string) {
        return sku;
      }

      @Step({ key: (sku: string) => `pick[${sku}]` })
      async pick(sku: string) {
        return sku;
      }
    }
    const workflow = workflowOf("methods-picking", () => new Picking());
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    await t.waitForRun(runId, "completed");
    expect(await keysOf(runId)).toEqual(["log", "log#2", "now", "now#2", "pick[a]", "pick[b]"]);
  });

  it("is a method as any other outside of a run, and inside a step that calls it", async () => {
    class Nested {
      async run() {
        return this.outer();
      }

      @Step()
      async outer() {
        return (await this.inner()) + 1;
      }

      @Step()
      async inner() {
        return 1;
      }
    }
    expect(await new Nested().inner()).toBe(1);

    const workflow = workflowOf("methods-nested", () => new Nested());
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    expect((await t.waitForRun(runId, "completed")).output).toBe(2);
    expect(await keysOf(runId)).toEqual(["outer"]);
  });

  it("keeps its this when passed around, and gives its idempotency key to stepInfo", async () => {
    class Keyed {
      async run() {
        // oxlint-disable-next-line typescript/unbound-method -- passed around is what this tests
        return Promise.resolve("x").then(this.call);
      }

      @Step()
      async call(value: string) {
        return `${value}:${stepInfo().idempotencyKey}`;
      }
    }
    const workflow = workflowOf("methods-keyed", () => new Keyed());
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    expect((await t.waitForRun(runId, "completed")).output).toBe(`x:${runId}:call`);
    expect(() => stepInfo()).toThrow("inside a step");
  });

  it("shows its arguments in the journal, secrets masked, or what input chooses, or nothing", async () => {
    class Shown {
      async run() {
        await this.login({ user: "ana", password: "hunter2", nested: { apiKey: "k", ok: true } });
        await this.pay({ id: 1, card: "4242" });
        await this.hide("x");
      }

      @Step()
      async login(_credentials: object) {
        return "in";
      }

      @Step({ input: (order: { id: number }) => ({ id: order.id }) })
      async pay(_order: { id: number; card: string }) {
        return "paid";
      }

      @Step({ input: false })
      async hide(_value: string) {
        return "hidden";
      }
    }
    const workflow = workflowOf("methods-shown", () => new Shown());
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    await t.waitForRun(runId, "completed");
    expect((await t.stepOf(runId, "login")).input).toEqual({
      user: "ana",
      password: MASK,
      nested: { apiKey: MASK, ok: true },
    });
    expect((await t.stepOf(runId, "pay")).input).toEqual({ id: 1 });
    expect((await t.stepOf(runId, "hide")).input ?? null).toBeNull();
  });

  it("is undone by the method undo names, given its output then its arguments", async () => {
    const refunds: unknown[] = [];
    class Paying {
      async run() {
        await this.charge(30);
        await this.ship();
      }

      @Step({ undo: "refund" })
      async charge(amount: number) {
        return { id: "ch_1", amount };
      }

      @Step()
      async refund(charge: { id: string }, amount: number) {
        refunds.push([charge.id, amount]);
        return "refunded";
      }

      @Step()
      async ship(): Promise<never> {
        throw new Error("No carrier");
      }
    }
    const workflow = workflowOf("methods-paying", () => new Paying());
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    const run = await t.waitForRun(runId, "failed");
    expect(run.error).toMatchObject({ message: "No carrier" });
    expect(refunds).toEqual([["ch_1", 30]]);
    expect((await t.stepOf(runId, "undo:charge.refund")).status).toBe("completed");
  });

  it("keys the steps of a function under its slug", async () => {
    @WorkflowFunction({ slug: "invoices" })
    class Invoices {
      @Step()
      async send(id: number) {
        return `sent ${id}`;
      }
    }
    class Billing {
      constructor(private readonly invoices: Invoices) {}

      async run() {
        return this.invoices.send(7);
      }
    }
    const workflow = workflowOf("methods-billing", () => new Billing(new Invoices()));
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    expect((await t.waitForRun(runId, "completed")).output).toBe("sent 7");
    expect(await keysOf(runId)).toEqual(["invoices.send"]);
  });

  it("writes in the transaction of its step through stepAwareDb: a failure leaves nothing", async () => {
    const db = stepAwareDb(t.db);
    class Ledger {
      async run() {
        await this.write("kept");
        await this.writeThenFail("lost");
      }

      @Step({ transactional: true })
      async write(name: string) {
        await recordEffect(db, name);
        return name;
      }

      @Step({ transactional: true })
      async writeThenFail(name: string): Promise<never> {
        await recordEffect(db, name);
        throw new Error("After the write");
      }
    }
    const workflow = workflowOf("methods-ledger", () => new Ledger());
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    await t.waitForRun(runId, "failed");
    expect(await t.effectsOf("kept")).toHaveLength(1);
    expect(await t.effectsOf("lost")).toHaveLength(0);
  });
});

describe("try, catch and finally in the code of a workflow", () => {
  it("catch sees a failure, never a pause, and finally runs once, at the end", async () => {
    const seen = { caught: [] as string[], finally: 0 };
    class Careful {
      async run() {
        try {
          await sleep("1ms");
          await this.fails();
        } catch (error) {
          seen.caught.push((error as Error).message);
        } finally {
          seen.finally += 1;
          await this.report();
        }
        return "done";
      }

      @Step()
      async fails(): Promise<never> {
        throw new Error("boom");
      }

      @Step()
      async report() {
        return "reported";
      }
    }
    const workflow = workflowOf("methods-careful", () => new Careful());
    const engine = await t.engine({ workflows: [workflow], roles: false });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");
    expect(seen).toEqual({ caught: [], finally: 0 });

    await t.waitUntilDue(runId);
    expect(await engine.execute(runId)).toBe("completed");
    expect(seen).toEqual({ caught: ["boom"], finally: 1 });
    expect((await t.stepOf(runId, "fails")).status).toBe("failed");
    expect((await t.stepOf(runId, "report")).status).toBe("completed");
  });

  it("rollback() undoes the steps of its group only, and of the run with scope run", async () => {
    const undone: string[] = [];
    class Fulfil {
      async run() {
        await this.hold("order");
        for (const sku of ["a", "b"]) {
          await group(`pick[${sku}]`, async () => {
            try {
              await this.hold(sku);
              if (sku === "b") {
                throw new WorkflowError(409, "Out of stock");
              }
            } catch {
              await rollback();
            }
          });
        }
        try {
          throw new Error("Then everything");
        } catch {
          await rollback({ scope: "run" });
        }
        return "done";
      }

      @Step({ undo: "release" })
      async hold(what: string) {
        return what;
      }

      @Step()
      async release(what: string) {
        undone.push(what);
      }
    }
    const workflow = workflowOf("methods-fulfil", () => new Fulfil());
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    await t.waitForRun(runId, "completed");
    // b by its group; then a and the order, the latest first.
    expect(undone).toEqual(["b", "a", "order"]);
    expect(await keysOf(runId)).toContain("undo:pick[b].hold.release");
  });

  it("fails the run on a misuse of the engine, even when the workflow catches it", async () => {
    class Hurried {
      async run() {
        try {
          await Promise.all([this.first(), this.second()]);
        } catch {
          // Swallowed: the run fails all the same.
        }
        return "went on";
      }

      @Step()
      async first() {
        return 1;
      }

      @Step()
      async second() {
        return 2;
      }
    }
    const workflow = workflowOf("methods-hurried", () => new Hurried());
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    const run = await t.waitForRun(runId, "failed");
    expect(run.error).toMatchObject({ message: expect.stringContaining("one at a time") });
  });

  it("fails the run on a key used twice, even when the workflow catches it", async () => {
    class Twice {
      async run() {
        await this.pick("a");
        try {
          await this.pick("a");
        } catch {
          // Swallowed: the run fails all the same.
        }
        return "went on";
      }

      @Step({ key: (sku: string) => `pick[${sku}]` })
      async pick(sku: string) {
        return sku;
      }
    }
    const workflow = workflowOf("methods-twice", () => new Twice());
    const engine = await t.engine({ workflows: [workflow] });
    const runId = await engine.trigger(workflow.slug, {});

    const run = await t.waitForRun(runId, "failed");
    expect(run.error).toMatchObject({ message: expect.stringContaining("used twice") });
  });
});

describe("the primitives imported", () => {
  it("wait for an event by its definition, under wait:<event>, and emit one", async () => {
    const delivered = testEvent("order.delivered");
    const shipped = testEvent("order.shipped");
    class Waiting {
      async run() {
        await emit(shipped, { order: 1 });
        return waitFor(delivered, { timeout: "1h" });
      }
    }
    const workflow = workflowOf("methods-waiting", () => new Waiting());
    const engine = await t.engine({
      workflows: [workflow],
      events: [delivered, shipped],
      roles: false,
    });
    const runId = await engine.trigger(workflow.slug, {});

    expect(await engine.execute(runId)).toBe("suspended");
    expect(await t.occurrencesOf("order.shipped")).toHaveLength(1);
    await engine.emit("order.delivered", { order: 1 });
    await engine.dispatchOnce();
    expect(await engine.execute(runId)).toBe("completed");

    expect((await t.runOf(runId)).output).toEqual({ order: 1 });
    expect(await keysOf(runId)).toContain("wait:order_delivered");
  });

  it("refuse to run outside of a workflow", () => {
    expect(() => sleep("1s")).toThrow("by the code of a workflow");
  });

  it("take no undo for a step written in place: what undoes a step is a method", () => {
    // @ts-expect-error -- an undo is the method that @Step({ undo }) names.
    const options: Parameters<typeof step>[2] = { attempts: 2, undo: async () => undefined };

    expect(options).toMatchObject({ attempts: 2 });
  });

  it("run in a request too, where a pause is refused", async () => {
    class Quote {
      async run() {
        return this.price(3);
      }

      @Step()
      async price(quantity: number) {
        return quantity * 5;
      }
    }
    class Patient {
      async run() {
        await sleep("1s");
      }
    }
    const engine = await t.engine({ workflows: [], roles: false });

    expect(
      await engine.runSync(
        workflowOf("methods-quote", () => new Quote()),
        {},
      ),
    ).toBe(15);
    await expect(
      engine.runSync(
        workflowOf("methods-patient", () => new Patient()),
        {},
      ),
    ).rejects.toThrow("needs a durable workflow");
  });
});

describe("what the journal shows of an argument", () => {
  it("masks the keys that name a secret, at any depth, and keeps the rest", () => {
    const date = new Date("2026-11-22T00:00:00Z");
    expect(
      masked({ token: "t", list: [{ Authorization: "Bearer x", id: 1 }], at: date, apiKey: "k" }),
    ).toEqual({ token: MASK, list: [{ Authorization: MASK, id: 1 }], at: date, apiKey: MASK });
    const loop: Record<string, unknown> = { id: 1 };
    loop.self = loop;
    expect(masked(loop)).toEqual({ id: 1, self: "[circular]" });
  });

  it("shows an address without its query, its fragment or its credentials", () => {
    expect(
      masked({
        url: "https://user:pass@shop.test/hooks/paid?key=a-secret#at",
        list: ["http://shop.test/a?b=c", "HTTPS://Shop.test/x"],
        note: "see https://shop.test/?key=a-secret (or https://shop.test).",
      }),
    ).toEqual({
      url: "https://shop.test/hooks/paid",
      list: ["http://shop.test/a", "https://shop.test/x"],
      // In the text of a message too, whose words stay.
      note: "see https://shop.test/ (or https://shop.test).",
    });
    expect(masked("https://shop.test/x then https://eve:pass@shop.test/y")).toBe(
      "https://shop.test/x then https://shop.test/y",
    );
    expect(masked("https://shop.test/x?key=a secret")).toBe("https://shop.test/x");
    expect(masked("https://[broken?key=a-secret")).toBe("https://[broken");
  });
});
