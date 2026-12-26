import "reflect-metadata";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { DynamicModule } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";

import { event, route } from "../index";
import { ExtensionsModule, type InstalledExtension } from "../nestjs";
import { type EngineEvent, engineEvent, eventsModule } from "./index";

const ENGINE = Symbol("ENGINE");
const sent: unknown[] = [];
const declared: string[] = [];

/** The engine of an application, as `src/workflows` gives it. */
class WorkflowsModule {
  static forFeature({ events }: { events: readonly EngineEvent[] }): DynamicModule {
    declared.push(...events.map(({ name }) => name));
    return { module: class {} };
  }
}
const workflows: DynamicModule = {
  module: WorkflowsModule,
  global: true,
  providers: [
    {
      provide: ENGINE,
      useValue: { emit: async (name: string, content: unknown) => sent.push([name, content]) },
    },
  ],
  exports: [ENGINE],
};

const paid = event("Payment received", { orderId: z.string() });
const webhook = route.post(
  "/webhook",
  { access: "public", body: { orderId: z.string() } },
  async ({ body, emit }) => {
    await emit(paid, body);
    return { received: true };
  },
);

/** As the code of a workflow gives it: outside of a run, it refuses at once. */
const emit = () => {
  throw new Error("emit() is called by the code of a workflow, while it runs");
};

it("declares the events of the extensions to the engine, which a route then sends", async () => {
  const constant = engineEvent("acme--stripe.payment-received", paid);
  const list: InstalledExtension[] = [
    {
      slug: "acme--stripe",
      settings: {},
      routes: [webhook],
      events: { "payment-received": paid },
      modules: [eventsModule([constant], { WorkflowsModule, ENGINE, emit })],
    },
  ];
  const module = await Test.createTestingModule({
    imports: [workflows, ExtensionsModule.forRoot(list)],
  }).compile();
  const app = module.createNestApplication();
  await app.init();
  onTestFinished(() => app.close());

  await request(app.getHttpServer()).post("/webhook").send({ orderId: "o1" }).expect(200);

  expect(declared).toEqual(["acme--stripe.payment-received"]);
  expect(sent).toEqual([["acme--stripe.payment-received", { orderId: "o1" }]]);
});

it("knows a call outside of a run by the words of the engine of a generated project", () => {
  const steps = readFileSync(
    join(import.meta.dirname, "../../../generator/base/packages/workflow/src/steps.ts"),
    "utf8",
  );
  expect(steps).toContain("is called by the code of a workflow");
});
