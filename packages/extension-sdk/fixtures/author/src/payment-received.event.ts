import { event } from "@neithly-com/sdk";
import { z } from "zod";

export default event("Payment received", { orderId: z.string(), amount: z.number() });
