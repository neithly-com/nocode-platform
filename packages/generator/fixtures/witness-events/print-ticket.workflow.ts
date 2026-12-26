import { workflow } from "@neithly-com/sdk";

import { letGo, say } from "./say";
import ticketPrinted from "./ticket-printed.event";
import ticketSold from "./ticket-sold.event";

export default workflow(
  "Print the ticket",
  { on: ticketSold },
  async ({ input, step, sleep, emit }) => {
    await step("Reserve the seat", () => say(`reserved ${input.seat}`));
    await step(
      "Print it on paper",
      async ({ idempotencyKey }) => {
        await say(`printing ${idempotencyKey}`);
        await letGo();
        await say("printed");
      },
      { key: "print" },
    );
    await sleep("5s");
    await step("Tell the project", async () => {
      await say("told");
      await emit(ticketPrinted, { seat: input.seat });
    });
  },
);
