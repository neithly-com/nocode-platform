# 0024. The data of a project, read and written through its admin API

Date: 8 December 2026. Status: accepted (batch 9 of the big test, board F-base-de-donnees). Adds
revisions 6, 7 and 15 of the admin API (`docs/nocode/design.md`, section 7, stage 10). ADR 0069 makes one exception to its
read-only environments: the role of a person, and whether they are blocked.

## Context

The Database page of an environment only shows the engine. The big test asks for three tabs: Data (a
grid per table, filters, a row as a form or in JSON, create, edit, delete), Schema (the tables and
their relations) and Engine (today's page).

The tool never touches the database of a project: it reads its admin API (`/admin/v1`), with the key
of each environment, and Local from the browser (ADR 0020). Until now, that API only reads, on a
read-only pool.

## Decision

### Revision 6: `tables`

- **The tables are those of the code**, which `@repo/db` exports, of the `public` schema only: those
  of the engine (`wf`) are read through the runs, never as rows. A table the code does not declare
  does not exist for the API; neither does a column.
- `GET /admin/v1/tables` describes each table: its columns (name, Postgres type, `NOT NULL`, default
  value, primary key), its primary key, its foreign keys. And says whether writing is open.
- `GET /admin/v1/tables/:table/rows` reads a page (50 rows, 100 at most), sorted by a column then by
  the primary key, with filters (equal, different, less, greater, contains, empty, filled), and the
  number of rows they keep.
- `POST`, `PATCH` and `DELETE` on the same address add a row, change the one a key names, delete
  those that keys name (100 at most). A table without a primary key is read only.
- **Each value is a parameter** converted to the type of its column by Postgres (`$1::uuid`): a
  value is written as in SQL, and a wrong value, a foreign key or a `NOT NULL` are refused in the
  words of Postgres (400). The names come from the code, never from the client.
- **The writes have a pool of their own** (2 connections, 4 s), beside the read-only pool.

### Revision 7: `tables.values`

Added the same day, for the specialised fields of the form of a row (P15 of the big test): a column
whose values the code lists gives them in `values`, and the console enters it through a drop-down
list. The code lists them in two ways: a `pgEnum`, which Postgres keeps and checks, or a
`text({ enum })`, as the generator writes a list of a definition, which only the code knows. For the
second, the admin API does not check a written value: Postgres accepts it, like any text. A project
of revision 6 does not give `values`: the console then enters these columns as text, without asking
it for anything more.

### Revision 15: `rows.in`, `rows.batch`, `tables.onDelete`

Added on 14 December 2026 for the Data tab (gardening test of 13 December, J9 to J11):

- **`rows.in`**: a filter `in`, whose value is a list of 1 to 100 values, each read in the type of
  the column. The console thus reads in one request the rows that a page of another table points to
  (the name of a customer beside their identifier), and counts those that point to rows about to be
  deleted.
- **`tables.onDelete`**: each foreign key says what deleting the row it points to does to its rows,
  as the code declares it (`cascade`, `set null`…, `no action` when it says nothing). The console
  says so before deleting.
- **`rows.batch`**: `POST /admin/v1/tables/:table/rows/batch` adds 1 to 100 rows, all or none, in a
  transaction. One statement per row, so that the refusal says which one ("Row 3: …"): a single
  statement of several rows would not say it.

A project from before revision 15: the tool refuses these requests (424 `outdated`) without sending
them to it, and the console does without them: the identifiers without the name of their row, a
deletion without a count, and adding in batch says to generate the project again.

### Who can write

- **In the project:** writing is open in development, and closed in production or while `NODE_ENV` is
  unset (ADR 0020, revision of 23 December 2026), unless
  `ADMIN_DATA_WRITES=on` opens it (`off` closes it everywhere). Closed, it answers 403. The executor
  opens it for Dev, which runs in production mode.
- **In the tool:** a protected environment is read only ("Read only: protected environment"), even
  if its project opens writing: the API of the tool refuses.

### Outside this decision

The table events (`orders.inserted`…), which the board shows under the grid: they change the engine,
and come with stage 10 of the roadmap.

## Consequences

- The admin key of an environment where writing is open writes its data: keep it like a password of
  the database.
- A project of revision 5 or less has no Data or Schema tabs: the page says to update it.

## Update, 21 December 2026 (interface feedback, lot 2)

- **The Engine tab is gone.** The owner found it useless: the Database page has two tabs, Data and
  Schema. The dashboard keeps its health band (an outbox that waits, late wake-ups), and the admin
  API route that reads the engine stays for other readers; no screen draws it for now. An address
  with `?tab=engine` opens Data.
- The table is changed from "All tables", not from a list over the rows; the heading of the rows
  names it. A table an extension brought wears that extension's tag (`ExtensionTag`), read from the
  extensions of the branch the environment follows.
- **Private columns (revision 23, `tables.private`).** The code marks a column with
  `privateColumn(text().notNull())`, a function around the builder (a builder takes no method, and
  `private` is a reserved word). The admin API says `private: true` on it; the console starts it
  hidden (the column layout's default), and its panel of the columns shows it. The
  project's admin API gives every value under its key; since 23 December 2026 the tool withholds
  them from its readers, with any sort or filter on such a column. The drawer of a
  related row leaves private columns out. The element index reads `privateColumn(…)` as the column
  it wraps, and the edits of the form work inside the call.
- **Secret columns (23 December 2026).** `private` is a display mark that a code may forget, and
  that a reader alone is held to. A module's manifest says `secretColumns` (the file of a table,
  the keys of its columns); the lock records it, and the tool reads the columns of that table in
  the code of the branch the environment runs. It withholds them from every role, in the rows, in
  the answer of a write, and marks them `private` in the tables. A lock from before the field
  gives Basic Auth's `passwordHash` by the tool's own knowledge of that module, so no project has
  to add it again. If the executor cannot be reached the rows are refused (503) rather than given.
  The project's own routes and workflows still read the column.
- **Rows that share their value (revision 29, `rows.duplicates`).** The filter `duplicate` keeps the
  rows whose value in its column, or in its column and those of `value.with`, another row holds
  too: `{ "column": "email", "op": "duplicate", "value": { "with": ["city"], "ignoreCase": true } }`.
  Empty values are shared with none, as a unique index reads them; `ignoreCase` lowers the text
  columns. The condition is a subquery in the database: no value of a row comes out, and `with`
  columns count as read by a filter, so a reader kept from a private column cannot use it. The
  platform asks for `rows.duplicates` only when a request holds it (#1957, ADR 0087).
- **Grouped filters (revision 24, `rows.groups`).** An item of the `filter` list is a filter or a
  group, `{ "any": [...] }` (a row meets one) or `{ "all": [...] }` (all), as the condition of an If
  is built; the list itself is an `all`. At most 5 levels (the 4 of the conditions of an If, and one for a list joined by "or"), 20 items a group. Additive: a list of
  plain filters is read as ever, and the platform asks for `rows.groups` only when a request holds a
  group (an older project is said to need regenerating, as for `in`). The console draws them with
  the blocks of the condition of an If; the address and the saved views keep the same list, and a
  filter with no value yet asks of nothing.
- **The access of a person (revision 26, `people`).** `PATCH /admin/v1/people` changes `role` and
  `blocked` in `auth_users`, whatever `ADMIN_DATA_WRITES` and on a protected environment too: ADR
  0069 says why, and who may.
- A value that points at a row opens it in a drawer (read only, stackable, with "back"), where it
  used to jump to the rows of the other table; "Open the table" keeps that way.
