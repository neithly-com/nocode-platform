import { describe, expect, it } from "vitest";

import { eventsOfApp } from "./events-of-app";
import { indexProject, withDrafts } from "./project";
import { readFile } from "./read-file";

// The events the extensions of an application send (ADR 0097), as the tool writes them in the
// project: the file of the package, and the constant of `src/extensions.ts`.

const event = (
  path: string,
  content = "{ orderId: z.string(), amount: z.number().optional() }",
) => ({
  path: `packages/acme--stripe/${path}`,
  text: `import { event } from "@repo/extension-sdk";
import { z } from "zod";

export default event("Payment received", ${content});
`,
});
const PAID = event("src/payment-received.event.ts");
const DROPPED = event("kept/payment-refunded.event.ts");
const LIST = {
  path: "apps/api/src/extensions.ts",
  text: `import { type InstalledExtension, nodeRunner } from "@repo/extension-sdk/nestjs";
import { engineEvent, eventsModule } from "@repo/extension-sdk/workflow";
import { emit } from "@repo/workflow";
import { ENGINE, WorkflowsModule } from "#src/workflows/workflows.module";
import acmeStripe0 from "@repo/acme--stripe/src/payment-received.event";
import acmeStripe1 from "@repo/acme--stripe/kept/payment-refunded.event";

const ENGINE_PARTS = { ENGINE, WorkflowsModule, emit };

/** Payment received: sent by acme/stripe. */
export const stripePaymentReceivedEvent = engineEvent("acme--stripe.payment-received", acmeStripe0);
/** Payment refunded: sent by acme/stripe. */
export const stripePaymentRefundedEvent = engineEvent("acme--stripe.payment-refunded", acmeStripe1);

export const EXTENSIONS: InstalledExtension[] = [];
`,
};
const OWN = {
  path: "apps/api/src/orders/order-created.event.ts",
  text: `import { defineEvent } from "@repo/workflow";
import { z } from "zod";
export const orderCreatedEvent = defineEvent("order.created", z.object({ id: z.string() }));
`,
};
const workflow = (constant: string) => ({
  path: "apps/api/src/orders/thank.workflow.ts",
  text: `import { waitFor } from "@repo/workflow";
import type { z } from "zod";
import { stripePaymentReceivedEvent, stripePaymentRefundedEvent } from "#src/extensions";
import { Workflow } from "#src/workflows/workflow.decorator";

@Workflow({
  slug: "thank",
  version: 1,
  trigger: { type: "event", event: ${constant}.name },
  input: ${constant}.schema,
  waits: [stripePaymentRefundedEvent.name],
})
export class ThankWorkflow {
  async run(input: z.output<typeof ${constant}.schema>) {
    await waitFor(stripePaymentRefundedEvent, { timeout: "7d" });
  }
}
`,
});
const MODULE = {
  path: "apps/api/src/orders/orders.module.ts",
  text: `import { Module } from "@nestjs/common";
import { ThankWorkflow } from "#src/orders/thank.workflow";
@Module({ providers: [ThankWorkflow] })
export class OrdersModule {}
`,
};
const PROJECT = [PAID, DROPPED, LIST, OWN, MODULE];

describe("the event of an extension", () => {
  it("is read in its package, under the name the engine knows", () => {
    expect(readFile(PAID.path, PAID.text)).toMatchObject({
      problems: [],
      elements: [
        {
          kind: "event",
          name: "acme--stripe.payment-received",
          extension: "acme--stripe",
          label: { en: "Payment received", fr: "Payment received" },
          fields: ["orderId", "amount"],
          schema: {
            fields: [
              { name: "orderId", type: "text" },
              { name: "amount", optional: true },
            ],
          },
        },
      ],
    });
  });

  it("is read with a whole schema too, and is nothing when written another way", () => {
    const whole = event("src/a.event.ts", "z.object({ id: z.string() })");
    expect(readFile(whole.path, whole.text).elements).toMatchObject([
      { fields: ["id"], schema: { fields: [{ name: "id" }] } },
    ]);
    const other = readFile(whole.path, `export default made();`);
    expect(other).toMatchObject({ elements: [], problems: [] });
    // An `event` of its own is not that of the SDK.
    expect(
      readFile(whole.path, `import { event } from "./own";\nexport default event("A", {});`),
    ).toMatchObject({
      elements: [],
    });
  });

  it("starts a workflow of the project, which may wait for one no longer sent", () => {
    const { elements, problems } = indexProject([
      ...PROJECT,
      workflow("stripePaymentReceivedEvent"),
    ]);
    expect(problems).toEqual([]);
    expect(elements.find((element) => element.kind === "workflow")).toMatchObject({
      trigger: { type: "event", event: "acme--stripe.payment-received" },
      waits: ["acme--stripe.payment-refunded"],
    });
  });

  it("is unknown once the extension is gone", () => {
    const { problems } = indexProject([OWN, MODULE, workflow("stripePaymentReceivedEvent")]);
    expect(problems.map((problem) => problem.code)).toContain("trigger-event-unknown");
  });

  it("is offered in the application that has its extension, with its own, but not once dropped", () => {
    const { elements } = indexProject(PROJECT);
    expect(
      eventsOfApp(elements, "apps/api/src/orders").map(({ name, variable, path }) => ({
        name,
        variable,
        path,
      })),
    ).toEqual([
      {
        name: "acme--stripe.payment-received",
        variable: "stripePaymentReceivedEvent",
        path: "apps/api/src/extensions.ts",
      },
      { name: "order.created", variable: "orderCreatedEvent", path: OWN.path },
    ]);
    expect(eventsOfApp(elements, "apps/other/src/orders")).toEqual([]);
    expect(eventsOfApp(elements, "packages/db")).toEqual([]);
  });

  it("is known as soon as the extension is added as drafts, before the commit", () => {
    const { elements } = indexProject([OWN]);
    const added = withDrafts(
      elements,
      [PAID, LIST].map(({ path, text }) => readFile(path, text)),
    );
    expect(eventsOfApp(added, "apps/api/src").map(({ variable }) => variable)).toEqual([
      "stripePaymentReceivedEvent",
      "orderCreatedEvent",
    ]);
    // And no longer once a draft takes it out of the list of the application.
    const removed = withDrafts(indexProject(PROJECT).elements, [], [LIST.path]);
    expect(eventsOfApp(removed, "apps/api/src").map(({ variable }) => variable)).toEqual([
      "orderCreatedEvent",
    ]);
  });

  it("keeps its constant when a draft changes its file, and names the trigger of a draft", () => {
    const { elements } = indexProject(PROJECT);
    const drafts = [
      readFile(PAID.path, PAID.text.replace("received", "in")),
      readFile(
        "apps/api/src/orders/thank.workflow.ts",
        workflow("stripePaymentReceivedEvent").text,
      ),
    ];
    const shown = withDrafts(elements, drafts);
    expect(shown.find((element) => element.path === PAID.path)).toMatchObject({
      label: { en: "Payment in" },
      constants: [{ app: "api", name: "stripePaymentReceivedEvent" }],
    });
    expect(shown.find((element) => element.kind === "workflow")).toMatchObject({
      trigger: { event: "acme--stripe.payment-received" },
    });
  });
});
