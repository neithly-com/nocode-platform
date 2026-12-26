import { secret, table } from "@neithly-com/sdk/table";
import { text, uuid } from "drizzle-orm/pg-core";

export const users = table("users", {
  id: uuid().primaryKey().defaultRandom(),
  email: text().notNull().unique(),
  passwordHash: secret(text().notNull()),
});
