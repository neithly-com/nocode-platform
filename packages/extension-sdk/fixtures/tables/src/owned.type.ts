import { column, tableType } from "@neithly-com/sdk/table";

import { people } from "./people";

export const owned = tableType("Belongs to a person", {
  unique: false,
  columns: { owner: column("Owner", people.link()) },
});
