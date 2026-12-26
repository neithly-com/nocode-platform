import { snakeCase, text, uuid } from "drizzle-orm/pg-core";

export const teamsTable = snakeCase.table("teams", {
  id: uuid().primaryKey().defaultRandom(),
  libelle: text().notNull(),
});
