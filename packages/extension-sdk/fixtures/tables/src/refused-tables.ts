/* oxlint-disable no-dupe-keys -- a second table of people is one of the refusals */
import { column, type Db, tableType, users } from "@neithly-com/sdk/table";
import { text } from "drizzle-orm/pg-core";

import { linked, tableTypes } from "../../../src/table/table-types";
import { users as accounts } from "../../author/src/users.table";
import { owned } from "./owned.type";
import { people } from "./people";

declare const db: Db;

/** What an extension must not be able to ask of a table: `typecheck` fails on a line that compiles. */
export const refused = [
  // @ts-expect-error -- not unique: it may be several people
  () => people.find(db, { blocked: true }),
  // @ts-expect-error -- nothing asked: it would be anybody
  () => people.find(db, {}),
  // @ts-expect-error -- two questions at once
  () => people.find(db, { id: "1", email: "a@b.fr" }),
  // @ts-expect-error -- a name the extension did not give
  () => people.find(db, { courriel: "a@b.fr" }),
  // @ts-expect-error -- a value that may be missing
  (email: string | undefined) => people.find(db, { email }),
  // @ts-expect-error -- no limit
  () => people.list(db, {}),
  // @ts-expect-error -- the name may be several columns: it is only read
  () => people.update(db, "1", { name: "Lea Morel" }),
  // @ts-expect-error -- the id does not change
  () => people.update(db, "1", { id: "2" }),
  // @ts-expect-error -- a value of another kind
  () => people.update(db, "1", { blocked: "yes" }),
  // @ts-expect-error -- `email` is always linked
  () => people.has("email"),
  // @ts-expect-error -- a column of a table that had rows may be empty
  async () => (await people.find(db, { id: "1" }))?.email.length,
  // @ts-expect-error -- a type for several tables has no single one
  () => owned.find(db, { id: "1" }),
  // @ts-expect-error -- it would stop the project from deleting a person
  () => people.link({ onDelete: "restrict" }),
  // @ts-expect-error -- a name the type keeps
  () => users.with({ name: column("Name", text()) }),
  // @ts-expect-error -- one table or several has to be said
  () => tableType("Groups", { columns: { label: column("Name", text()) } }),
  // @ts-expect-error -- a column the table does not have
  () => linked(accounts, { id: "id", name: ["surname"] }),
  () =>
    tableTypes({
      users: linked(accounts, { id: "id" }),
      // @ts-expect-error -- two tables of people
      users: linked(accounts, { id: "id" }),
    }),
];
