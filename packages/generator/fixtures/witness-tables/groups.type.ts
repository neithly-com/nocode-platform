import { column, tableType } from "@neithly-com/sdk/table";
import { text } from "drizzle-orm/pg-core";

export const groups = tableType("Groups", {
  unique: true,
  columns: { label: column("Name", text()) },
});
