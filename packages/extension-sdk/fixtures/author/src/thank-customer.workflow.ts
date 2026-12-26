import { workflow } from "@neithly-com/sdk";

import paymentReceived from "./payment-received.event";

const sendReceipt = async (orderId: string, idempotencyKey: string) => ({
  sent: `${orderId} ${idempotencyKey}`,
});

export default workflow(
  "Thank the customer",
  { on: paymentReceived },
  async ({ input, step, sleep }) => {
    const receipt = await step(
      "Send the receipt",
      ({ idempotencyKey }) => sendReceipt(input.orderId, idempotencyKey),
      { attempts: 3 },
    );
    await sleep("7d");
    await step("Ask for a review", () => receipt.sent, { key: "ask-review" });
  },
);
