import { event } from "@neithly-com/sdk";
import { z } from "zod";

export default event("Ticket printed", { seat: z.string() });
