import { field, node, route } from "@neithly-com/sdk";
import { z } from "zod";

import paymentReceived from "./payment-received.event";
import "./users.table";

/** What an extension must not be able to write: `typecheck` fails on a line that compiles. */
export const refused = [
  // @ts-expect-error -- a setting the extension does not have
  route.get("/a", { access: "public" }, ({ settings }) => settings.unknown),
  // @ts-expect-error -- a table is asked through a request, not as a field
  route.get("/a", { access: "public" }, ({ db }) => db.users),
  // @ts-expect-error -- a name the path does not have
  route.get("/a/:id", { access: "public" }, ({ params }) => params.name),
  // @ts-expect-error -- nobody is signed in on a public route
  route.get("/a", { access: "public" }, ({ user }) => user.id),
  // @ts-expect-error -- a role: the author does not know those of the project
  route.get("/a", { access: { role: "admin" } }, () => 1),
  // @ts-expect-error -- a field of the output is missing
  route.get("/a", { access: "public", output: { id: z.string() } }, () => ({})),
  // @ts-expect-error -- a limit without its window
  route.get("/a", { access: "public", limit: "10" }, () => 1),
  // @ts-expect-error -- the path does not start with /
  route.get("a", { access: "public" }, () => 1),
  // @ts-expect-error -- a field without its name
  node("Hash", { input: { password: z.string() } }, () => 1),
  // @ts-expect-error -- a field the input does not have
  node("Hash", { input: { a: field("A", z.string()) } }, ({ input }) => input.b),
  // @ts-expect-error -- a field the event needs is missing
  route.get("/a", { access: "public" }, ({ emit }) => emit(paymentReceived, { orderId: "1" })),
  // @ts-expect-error -- an event goes by the object its file exports, not by a name
  route.get("/a", { access: "public" }, ({ emit }) => emit("payment-received", {})),
];
