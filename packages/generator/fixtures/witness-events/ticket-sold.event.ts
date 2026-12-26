// An extension that sends an event (ADR 0097), which check-project adds to an application that has
// the engine: this event, the route that sends it, and a workflow of the project it starts.
import { event } from "@neithly-com/sdk";
import { z } from "zod";

export default event("Ticket sold", { seat: z.string(), price: z.number() });
