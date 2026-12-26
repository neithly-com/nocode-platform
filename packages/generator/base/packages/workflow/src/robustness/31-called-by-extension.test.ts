import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { WorkflowContext } from "../context";
import { WorkflowError } from "../errors";
import { defineWorkflow, type WorkflowDefinition } from "../registry";
import { step, stepAwareDb, transaction } from "../steps";
import { recordEffect, testEvent } from "../testing/fixtures";
import { useHarness, waitUntil } from "../testing/harness";

// An extension runs a workflow of the project in its own transaction and waits for the answer:
// the row of the workflow and what the extension writes commit together, or not at all.

const t = useHarness();
const db = stepAwareDb(t.db);

const newPerson = (
  run: (input: { email: string; name: string }) => Promise<unknown> = async () => 1,
) =>
  defineWorkflow({
    slug: "new-person",
    trigger: { type: "http" },
    input: z.object({ email: z.string(), name: z.string() }),
    run: async (ctx, input) => {
      await run(input);
      return ctx.step("add", async (info) => {
        await recordEffect(ctx.db, `person:${input.email}`, info.idempotencyKey);
        return { id: input.email };
      });
    },
  });

async function engineWith(workflow: WorkflowDefinition<unknown> = newPerson()) {
  return t.engine({ workflows: [workflow], roles: false });
}

describe("a workflow of the project called by an extension", () => {
  it("gives the answer, and commits with the transaction of the extension", async () => {
    const engine = await engineWith();

    const out = await t.db.transaction(async (tx) => {
      const answer = await engine.callWorkflow<{ id: string }>(
        "new-person",
        { email: "a@x.io", name: "A" },
        { tx },
      );
      await recordEffect(tx, `password:${answer.id}`);
      return answer;
    });

    expect(out).toEqual({ id: "a@x.io" });
    expect(await t.effectsOf("person:a@x.io")).toHaveLength(1);
    expect(await t.effectsOf("password:a@x.io")).toHaveLength(1);
  });

  it("leaves no row when the extension fails after it, nor a run in the journal", async () => {
    const engine = await engineWith();

    await expect(
      t.db.transaction(async (tx) => {
        await engine.callWorkflow("new-person", { email: "b@x.io", name: "B" }, { tx });
        throw new Error("password refused");
      }),
    ).rejects.toThrow("password refused");

    expect(await t.effectsOf("person:b@x.io")).toHaveLength(0);
    expect(await t.allRuns()).toEqual([]);
  });

  it("leaves what the extension wrote undone when the workflow refuses", async () => {
    const engine = await engineWith(
      newPerson(async () => {
        throw new WorkflowError(409, "Already known");
      }),
    );

    await expect(
      t.db.transaction(async (tx) => {
        await recordEffect(tx, "before");
        await engine.callWorkflow("new-person", { email: "c@x.io", name: "C" }, { tx });
      }),
    ).rejects.toMatchObject({ status: 409 });

    expect(await t.effectsOf("before")).toHaveLength(0);
  });

  it("undoes a failed block of the workflow alone, and the caller may go on", async () => {
    const workflow = defineWorkflow({
      slug: "new-person",
      trigger: { type: "http" },
      input: z.object({ email: z.string() }),
      run: async () => {
        await transaction("try-row", async () => {
          await step("w", async () => recordEffect(db, "inside"));
          throw new Error("nope");
        }).catch(() => undefined);
        return { id: "done" };
      },
    });
    const engine = await engineWith(workflow);

    await t.db.transaction(async (tx) => {
      await recordEffect(tx, "kept");
      await engine.callWorkflow("new-person", { email: "d@x.io" }, { tx });
    });

    expect(await t.effectsOf("kept")).toHaveLength(1);
    expect(await t.effectsOf("inside")).toHaveLength(0);
  });

  it("refuses a field the workflow does not declare, before anything runs", async () => {
    let ran = false;
    const engine = await engineWith(
      newPerson(async () => {
        ran = true;
      }),
    );

    await expect(
      t.db.transaction((tx) =>
        engine.callWorkflow("new-person", { email: "e@x.io", name: "E", role: "admin" }, { tx }),
      ),
    ).rejects.toMatchObject({ status: 422, message: expect.stringContaining("role") });

    expect(ran).toBe(false);
  });

  it("keeps its input nowhere in the tables of the engine", async () => {
    const engine = await engineWith();

    await t.db.transaction((tx) =>
      engine.callWorkflow("new-person", { email: "secret-f@x.io", name: "F" }, { tx }),
    );

    const { rows: tables } = await t.db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'wf'`,
    );
    expect(tables.length).toBeGreaterThan(0);
    for (const { table_name } of tables) {
      const { rows } = await t.db.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier("wf")}.${sql.identifier(table_name)} x where x::text like '%secret-f@x.io%'`,
      );
      expect(rows[0]?.n, table_name).toBe(0);
    }
    expect(await t.allRuns()).toEqual([]);
  });

  it("refuses a workflow that runs one at a time: its turn would end before the commit", async () => {
    const workflow = defineWorkflow({
      slug: "serial",
      trigger: { type: "http" },
      input: z.object({}),
      oneAtATime: true,
      run: async () => 1,
    });
    const engine = await engineWith(workflow);

    await expect(
      t.db.transaction((tx) => engine.callWorkflow("serial", {}, { tx })),
    ).rejects.toThrow("one at a time");

    const { rows } = await t.db.execute<{ n: number }>(
      sql`select count(*)::int as n from wf.turns`,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("undoes the writes of a step that failed half way, even when the extension catches the error", async () => {
    const workflow = defineWorkflow({
      slug: "half",
      trigger: { type: "http" },
      input: z.object({}),
      run: async (ctx) => {
        await ctx.step("one", async () => recordEffect(ctx.db, "half-way"));
        await ctx.step("two", async () => {
          throw new Error("boom");
        });
      },
    });
    const engine = await engineWith(workflow);

    await t.db.transaction(async (tx) => {
      await recordEffect(tx, "extension");
      await engine.callWorkflow("half", {}, { tx }).catch(() => undefined);
    });

    expect(await t.effectsOf("extension")).toHaveLength(1);
    expect(await t.effectsOf("half-way")).toHaveLength(0);
  });

  it("does not hang when as many sign-ups as the pool has connections run at once", async () => {
    // The pool of the tests has 10 connections, and each caller holds one for its transaction: a
    // call that asked the pool for another one (its counters) would wait for a caller that waits
    // for it (#1966).
    const engine = await engineWith();
    const callers = 12;
    const gate = Promise.withResolvers<void>();
    let inside = 0;

    const all = Promise.all(
      Array.from({ length: callers }, (_, n) =>
        t.db.transaction(async (tx) => {
          inside += 1;
          if (inside >= 10) {
            gate.resolve();
          }
          // Every connection of the pool is held before any call starts.
          await gate.promise;
          return engine.callWorkflow("new-person", { email: `p${n}@x.io`, name: "P" }, { tx });
        }),
      ),
    );

    const outcome = await Promise.race([
      all.then(() => "done"),
      new Promise((resolve) => setTimeout(resolve, 8000, "hung")),
    ]);

    expect(outcome).toBe("done");
  });

  it("counts a call that failed, though its transaction rolled back", async () => {
    const engine = await engineWith(
      newPerson(async () => {
        throw new WorkflowError(409, "Already known");
      }),
    );

    await t.db
      .transaction((tx) =>
        engine.callWorkflow("new-person", { email: "g@x.io", name: "G" }, { tx }),
      )
      .catch(() => undefined);

    // Written once the pool has a connection to spare, so a moment after the call (#1966).
    await waitUntil("the refusal to be counted", async () => {
      const { rows } = await t.db.execute<{ refused: number }>(
        sql`select coalesce(sum(refused), 0)::int as refused from wf.sync_counts where slug = 'new-person'`,
      );
      return rows[0]?.refused === 1;
    });
  });

  describe("what a workflow of the project may not do while the extension waits", () => {
    const calling = (slug: string, run: (ctx: WorkflowContext) => Promise<unknown>) =>
      defineWorkflow({ slug, trigger: { type: "http" }, input: z.object({}), run });

    it("refuses to sleep or to wait for an event: a request cannot wait", async () => {
      for (const [slug, wait] of [
        ["sleeps", (ctx: WorkflowContext) => ctx.sleep("s", "1s")],
        ["waits", (ctx: WorkflowContext) => ctx.waitFor("w", "x", { timeout: "1s" })],
      ] as const) {
        const engine = await engineWith(calling(slug, wait));

        await expect(
          t.db.transaction((tx) => engine.callWorkflow(slug, {}, { tx })),
        ).rejects.toThrow("needs a durable workflow");
      }
    });

    it("rolls back an emission and a launch with the transaction", async () => {
      const engine = await t.engine({
        workflows: [
          calling("starter", async (ctx) => {
            await ctx.emit("person.added", { id: 1 });
            await ctx.launch("other", {});
          }),
          calling("other", async () => undefined),
        ],
        events: [testEvent("person.added")],
        roles: false,
      });

      await expect(
        t.db.transaction(async (tx) => {
          await engine.callWorkflow("starter", {}, { tx });
          throw new Error("password refused");
        }),
      ).rejects.toThrow("password refused");

      expect(await t.occurrencesOf("person.added")).toHaveLength(0);
      expect(await t.allRuns()).toEqual([]);
    });

    it("keeps them when the transaction commits", async () => {
      const engine = await t.engine({
        workflows: [
          calling("starter", async (ctx) => {
            await ctx.emit("person.added", { id: 1 });
            await ctx.launch("other", {});
          }),
          calling("other", async () => undefined),
        ],
        events: [testEvent("person.added")],
        roles: false,
      });

      await t.db.transaction((tx) => engine.callWorkflow("starter", {}, { tx }));

      expect(await t.occurrencesOf("person.added")).toHaveLength(1);
      expect(await t.allRuns()).toHaveLength(1);
    });
  });

  it("fails for an unknown workflow", async () => {
    const engine = await engineWith();

    await expect(
      t.db.transaction((tx) => engine.callWorkflow("nobody", {}, { tx })),
    ).rejects.toThrow("Unknown workflow: nobody");
  });
});
