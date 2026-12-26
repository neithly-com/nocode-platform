import { column, users } from "@neithly-com/sdk/table";
import { boolean, text } from "drizzle-orm/pg-core";

export const people = users.with({
  email: column("E-mail", text(), { unique: true, ignoreCase: true }),
  blocked: column("Blocked account", boolean(), { optional: true }),
});
