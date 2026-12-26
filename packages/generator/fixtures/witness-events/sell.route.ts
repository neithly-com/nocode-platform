import { route } from "@neithly-com/sdk";
import { z } from "zod";

import ticketSold from "./ticket-sold.event";

export default route.post(
  "/sell",
  { access: "public", body: { seat: z.string(), price: z.number() } },
  async ({ body, emit }) => {
    await emit(ticketSold, body);
    return { sold: body.seat };
  },
);
