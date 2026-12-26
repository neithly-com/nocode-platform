import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import { contextOf } from "../extension/installed";
import { defineNode, defineRoute, event, type ExtensionEvent, field, node, route } from "../index";
import { runNode } from "../node/run-node";
import { callRoute, type Emitted } from "../testing";
import { engineEvent, senderOf } from "../workflow";
import { lendSender } from "./emit";

const paymentReceived = event("Payment received", { orderId: z.string(), amount: z.number() });
const refunded = event("Refunded", { orderId: z.string() });

describe("an event of an extension", () => {
  it("has the name shown and a schema of its fields", () => {
    expect(paymentReceived.name).toEqual({ en: "Payment received", fr: "Payment received" });
    expect(paymentReceived.schema.parse({ orderId: "o1", amount: 3 })).toEqual({
      orderId: "o1",
      amount: 3,
    });
    expect(paymentReceived.schema.safeParse({ orderId: "o1" }).success).toBe(false);
  });

  it("takes a whole schema when fields are not enough", () => {
    const either = event(
      "Either",
      z.union([z.object({ a: z.string() }), z.object({ b: z.int() })]),
    );
    expect(either.schema.safeParse({ b: 1 }).success).toBe(true);
  });

  it("is declared to the engine under its key, with its text and its schema", () => {
    const declared = engineEvent("acme--stripe.payment-received", paymentReceived);
    expect(declared).toEqual({
      name: "acme--stripe.payment-received",
      source: "custom",
      schema: paymentReceived.schema,
      description: "Payment received",
    });
    expectTypeOf<z.output<typeof declared.schema>>().toEqualTypeOf<{
      orderId: string;
      amount: number;
    }>();
  });
});

describe("emit", () => {
  const stripe = {
    slug: "acme--stripe",
    settings: {},
    events: { "payment-received": paymentReceived },
  };
  const sent: unknown[] = [];
  const lend = () => {
    sent.length = 0;
    lendSender(async (name, content) => sent.push([name, content]));
  };

  it("sends under the key of the extension and the name of the file", async () => {
    lend();
    await contextOf(stripe, {}).emit(paymentReceived, { orderId: "o1", amount: 3 });
    expect(sent).toEqual([["acme--stripe.payment-received", { orderId: "o1", amount: 3 }]]);
  });

  it("is given to a node, in both writings", async () => {
    lend();
    const input = { orderId: "o1", amount: 3 };
    const short = node(
      "Pay",
      { input: { orderId: field("Order", z.string()), amount: field("Amount", z.number()) } },
      async ({ input, emit }) => emit(paymentReceived, input),
    );
    const long = defineNode({
      name: { en: "Pay", fr: "Payer" },
      category: "pay",
      input: z.object({ orderId: z.string(), amount: z.number() }),
      run: (given, { emit }) => emit(paymentReceived, given),
    });
    const installed = { ...stripe, nodes: { short, long } };
    await runNode([installed], "acme--stripe", "short", input, {});
    await runNode([installed], "acme--stripe", "long", input, {});
    expect(sent).toHaveLength(2);
  });

  it("refuses the event of another, naming it", async () => {
    lend();
    await expect(contextOf(stripe, {}).emit(refunded, { orderId: "o1" })).rejects.toThrow(
      /acme--stripe sends an event it does not have \(Refunded\)/,
    );
    expect(sent).toEqual([]);
  });

  it("fails when the event could not be recorded, or there is no engine", async () => {
    lendSender(async () => {
      throw new Error("no database");
    });
    const { emit } = contextOf(stripe, {});
    await expect(emit(paymentReceived, { orderId: "o1", amount: 3 })).rejects.toThrow(
      "no database",
    );
    lendSender(undefined);
    await expect(emit(paymentReceived, { orderId: "o1", amount: 3 })).rejects.toThrow(
      /no workflow engine/,
    );
  });

  it("takes the content the event says, and no other", () => {
    const { emit } = contextOf(stripe, {});
    expectTypeOf(emit<typeof paymentReceived.schema>)
      .parameter(1)
      .toEqualTypeOf<{ orderId: string; amount: number }>();
    expectTypeOf(paymentReceived).toExtend<ExtensionEvent>();
  });
});

describe("the engine an event goes to", () => {
  const outside = () => {
    throw new Error("emit() is called by the code of a workflow, while it runs");
  };

  it("is the run around the call when there is one, once", async () => {
    const direct: string[] = [];
    const inRun: string[] = [];
    const send = senderOf(async (name) => inRun.push(name), {
      emit: async (name) => direct.push(name),
    });
    await send("a.b", {});
    expect([inRun, direct]).toEqual([["a.b"], []]);
  });

  it("is the engine itself outside of a run", async () => {
    const direct: unknown[] = [];
    await senderOf(outside, { emit: async (...given) => direct.push(given) })("a.b", { a: 1 });
    expect(direct).toEqual([["a.b", { a: 1 }]]);
  });

  it("never sends a second time what the run refused", async () => {
    const direct: string[] = [];
    const send = senderOf(
      async () => {
        throw new Error("a.b was not emitted: the chain is too long");
      },
      { emit: async (name) => direct.push(name) },
    );
    await expect(send("a.b", {})).rejects.toThrow("too long");
    expect(direct).toEqual([]);
  });
});

describe("the events of a test", () => {
  const webhook = route.post(
    "/stripe/webhook",
    { access: "public", body: { orderId: z.string(), amount: z.number() } },
    async ({ body, emit }) => {
      await emit(paymentReceived, body);
      return { received: true };
    },
  );

  it("are seen in the order they are sent", async () => {
    const emitted: Emitted[] = [];
    const body = { orderId: "o1", amount: 3 };
    expect(await callRoute(webhook, { body }, { emitted })).toMatchObject({ status: 200 });
    expect(emitted).toEqual([{ event: paymentReceived, content: body }]);
  });

  it("are refused as the engine would when their content is not theirs", async () => {
    const wrong = defineRoute({
      method: "POST",
      path: "/wrong",
      access: "public",
      handle: async ({ emit }) => {
        await emit(paymentReceived, { orderId: "o1" } as never);
        return { status: 204 };
      },
    });
    await expect(callRoute(wrong)).rejects.toThrow(/amount/);
  });
});
