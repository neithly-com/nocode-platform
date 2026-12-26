import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import { type PgAsyncDatabase, snakeCase } from "drizzle-orm/pg-core";

// Read before it is added to: a package that takes only `./table` (`@repo/db`) would not find it.
import type {} from "../index";
import { privateColumn } from "./define-table";

/**
 * The tables of an extension, apart from the rest of the SDK: they need Drizzle, which a project
 * without a database does not have.
 */
declare module "../index" {
  interface Register {
    database: PgAsyncDatabase<NodePgQueryResultHKT>;
  }
}

/**
 * A table: `table("users", { id: uuid().primaryKey().defaultRandom() })`. Its columns are those of
 * Drizzle, named in snake case in the database. The tool puts the name of the extension before that
 * of the table as it installs it (`basic_auth_users`), and of the enums and indexes beside it, so that
 * they meet no other of the project.
 */
export const table = snakeCase.table;

/** A column the console hides by default: `passwordHash: secret(text().notNull())`. */
export const secret = privateColumn;

export { column, self } from "./column";
export { AmbiguousRow, type Db, NotLinked } from "./linked-rows";
export { type Person, tableType, users } from "./types";
