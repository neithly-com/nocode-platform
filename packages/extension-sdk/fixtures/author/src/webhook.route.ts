import { route } from "@neithly-com/sdk";
import { z } from "zod";

import paymentReceived from "./payment-received.event";

export default route.post(
  "/webhook",
  { access: "public", body: { orderId: z.string(), amount: z.number() } },
  async ({ body, emit }) => {
    await emit(paymentReceived, body);
    return { received: true };
  },
);
