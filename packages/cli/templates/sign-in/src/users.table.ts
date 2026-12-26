import { secret, table } from "@neithly-com/sdk/table";
import { text, timestamp, uuid } from "drizzle-orm/pg-core";

/** `my_extension_users` in the project: the name of the extension is put before it at install. */
export const users = table("users", {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull().unique(),
  passwordHash: secret(text().notNull()),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
