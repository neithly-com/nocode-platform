// Copied into the API of the project once the extension that sends an event is added to it.
import { type INestApplication, Module } from "@nestjs/common";
import { type Engine, Step } from "@repo/workflow";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { z } from "zod";

import { ticketsTicketPrintedEvent, ticketsTicketSoldEvent } from "#src/extensions";
import { startApp } from "#src/testing";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { ENGINE, WORKFLOW_CATALOG, type WorkflowCatalog } from "#src/workflows/workflows.module";

type Sold = z.output<typeof ticketsTicketSoldEvent.schema>;
const seats: string[] = [];
const printed: string[] = [];

/** As the editor writes a workflow that starts on an event, with that of the extension. */
@Workflow({
  slug: "witness-print-ticket",
  trigger: { type: "event", event: ticketsTicketSoldEvent.name },
  input: ticketsTicketSoldEvent.schema,
})
class PrintTicketWorkflow implements WorkflowRun<Sold> {
  async run(input: Sold) {
    await this.print(input.seat, input.price);
  }

  @Step()
  async print(seat: string, price: number) {
    seats.push(`${seat}: ${price.toFixed(2)}`);
  }
}

/** On an event that a workflow of the extension sends in a step. */
@Workflow({
  slug: "witness-file-ticket",
  trigger: { type: "event", event: ticketsTicketPrintedEvent.name },
  input: ticketsTicketPrintedEvent.schema,
})
class FileTicketWorkflow implements WorkflowRun<{ seat: string }> {
  async run(input: { seat: string }) {
    await this.file(input.seat);
  }

  @Step()
  async file(seat: string) {
    printed.push(seat);
  }
}

@Module({ providers: [PrintTicketWorkflow, FileTicketWorkflow] })
class PrintModule {}

let app: INestApplication;
beforeAll(async () => {
  app = await startApp({ imports: [PrintModule] });
  const engine = app.get<Engine>(ENGINE);
  await engine.sync();
  await engine.start();
});
afterAll(() => app.close());

it("declares the event of an extension to the engine, under the name of the extension", () => {
  const { events } = app.get<WorkflowCatalog>(WORKFLOW_CATALOG);
  expect(events.map((event) => event.name)).toContain("nocode--tickets.ticket-sold");
});

it("starts a workflow of the project from a route of the extension, with what it sent", async () => {
  await request(app.getHttpServer())
    .post("/sell")
    .send({ seat: "B12", price: 9.5 })
    .expect(({ status }) => expect([200, 201]).toContain(status));
  await expect.poll(() => seats, { timeout: 15_000 }).toEqual(["B12: 9.50"]);
});

it("finds the workflows of the extension, filed under its name, with what starts them", () => {
  const { descriptions } = app.get<WorkflowCatalog>(WORKFLOW_CATALOG);
  const own = [...descriptions].filter(([{ slug }]) => slug.startsWith("nocode--tickets--"));
  expect(
    own.map(([{ slug, name, trigger }, { module }]) => ({ slug, name, trigger, module })),
  ).toEqual(
    //
    expect.arrayContaining([
      {
        slug: "nocode--tickets--print-ticket",
        name: "Print the ticket",
        trigger: { type: "event", event: "nocode--tickets.ticket-sold" },
        module: "nocode--tickets",
      },
      {
        slug: "nocode--tickets--count-seats",
        name: "Count the seats",
        trigger: { type: "cron", schedule: "* * * * *" },
        module: "nocode--tickets",
      },
    ]),
  );
});

it("runs a workflow of the extension, whose step sends an event to the project, once", async () => {
  await expect.poll(() => printed, { timeout: 30_000 }).toEqual(["B12"]);
}, 35_000);
