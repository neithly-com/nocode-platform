import { table } from "@neithly-com/sdk/table";
import { text } from "drizzle-orm/pg-core";

import { groups } from "./groups.type";
import { people } from "./people";

export const members = table("members", {
  person: people.link().primaryKey(),
  group: groups.link().notNull(),
  role: text().notNull(),
});
