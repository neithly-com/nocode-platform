import { secret, table } from "@neithly-com/sdk/table";
import { text } from "drizzle-orm/pg-core";

import { people } from "./people";

export const passwords = table("passwords", {
  person: people.link().primaryKey(),
  hash: secret(text().notNull()),
});
