import { event } from "@neithly/sdk";
import { z } from "zod";

export default event("Payment received", { orderId: z.string(), amount: z.number() });
