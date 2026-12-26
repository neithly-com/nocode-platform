// Copied into the app `shipping` of the project that check-project creates: the second API of
// the boutique, which serves orders/shipping. The shop is not running here: what it emits, the
// test emits.
import { randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { type Db, wfEventOccurrences, wfEvents, wfRuns, wfSteps, wfWorkflows } from "@repo/db";
import type { Engine } from "@repo/workflow";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DB } from "#src/database";
import { startApp } from "#src/testing";
import { ENGINE, WORKFLOW_CATALOG, type WorkflowCatalog } from "#src/workflows/workflows.module";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

describe("the app shipping, next to the shop", () => {
  let app: INestApplication;
  let db: Db;
  let engine: Engine;

  beforeAll(async () => {
    app = await startApp();
    db = app.get<Db>(DB);
    engine = app.get<Engine>(ENGINE);
    await engine.sync();
    await engine.start();
  });

  afterAll(async () => {
    await app.close();
  });

  // The extension check-project adds to both applications has its workflows in each (ADR 0097).
  it("knows the workflows of its modules and of its extension, and the events they use", () => {
    const catalog = app.get<WorkflowCatalog>(WORKFLOW_CATALOG);

    const slugs: string[] = [...catalog.definitions.values()].map((workflow) => workflow.slug);
    expect(slugs.toSorted()).toEqual([
      "nocode--tickets--count-seats",
      "nocode--tickets--print-ticket",
      "ship-order",
    ]);
    expect(catalog.events.map((event) => event.name).toSorted()).toEqual([
      "nocode--tickets.ticket-printed",
      "nocode--tickets.ticket-sold",
      "order.created",
      "order.delivered",
      "shipping.failed",
    ]);
  });

  it("ships an order of the shop, with the block of billing from its package", async () => {
    const orderId = randomUUID();

    // What create-order emits, in the other app.
    await engine.emit("order.created", {
      order_id: orderId,
      product_id: randomUUID(),
      quantity: 1,
    });

    // The emission starts fulfill-order too, which waits for the shop: only ship-order runs here.
    // It may wait behind the runs the tests of the shop left: their orders are shipped too.
    const run = await vi.waitFor(
      async () => {
        const [row] = await db
          .select({ id: wfRuns.id, status: wfRuns.status })
          .from(wfRuns)
          .innerJoin(wfWorkflows, eq(wfWorkflows.id, wfRuns.workflowId))
          .where(
            and(eq(wfWorkflows.slug, "ship-order"), sql`${wfRuns.input}->>'order_id' = ${orderId}`),
          );
        expect(row?.status).toBe("completed");
        return row!;
      },
      { timeout: 50_000, interval: 100 },
    );
    const [invoice] = await db
      .select()
      .from(wfSteps)
      .where(and(eq(wfSteps.runId, run.id), eq(wfSteps.stepKey, "invoice")));
    expect(invoice?.output).toEqual({ invoice_url: `https://invoices.example/${orderId}/1` });
    // The carrier does not answer: the catch tells it, and the run ends.
    const failed = await db
      .select({ payload: wfEventOccurrences.payload })
      .from(wfEventOccurrences)
      .innerJoin(wfEvents, eq(wfEvents.id, wfEventOccurrences.eventId))
      .where(and(eq(wfEvents.name, "shipping.failed"), eq(wfEventOccurrences.sourceRunId, run.id)));
    expect(failed).toEqual([{ payload: { order_id: orderId } }]);
  });
});
