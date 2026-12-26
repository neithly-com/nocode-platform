# 0087. Fixing the migration that Dev refuses, by trying it on its rows

Date: 23 December 2026. Status: accepted, built. The diagram was shown to the owner with the mockup
of the page (H4); the choices below are those of that mockup.

## Context

The deploy of Dev applies the migrations it has not applied in one transaction, on the rows that
are there. The first column they refuse stops it, and nothing says which others would. Adding a
required `phone` to a table of 50 clients fails; "Remove this migration…" then lets the tool write
the same migration again from the table file, which fails the same way. A person fixed one column,
deployed, met the next, and lost ten minutes each time (test of 23 December, H4).

## Decision

A page, **Fix the migration**, finds every column Dev would refuse at once and has the person
choose, for each, what to do. It does so by trying the migrations Dev has not applied on Dev's own
rows, in a transaction that is always rolled back:

- the statements run in order, each after a savepoint; a refusal rolls back to its savepoint and the
  trial goes on, so all the blocking columns are found in one pass (required column on rows with no
  value, foreign key broken by some rows, type the values cannot become), with the rows each one
  refuses; a statement that fails only because an earlier refusal left something undone is not
  reported again;
- it runs as the role of the project, on its database, as a deploy does: what it finds is what
  the deploy would meet. It is never kept: the transaction ends in `ROLLBACK`;
- the locks it takes are short: 3 s of waiting for one, 30 s in all. Past them, or while a deploy
  runs, it says Dev is busy and tried nothing;
- a migration written by hand (`drizzle-kit generate --custom`) or holding a statement a transaction
  cannot hold (`CREATE INDEX CONCURRENTLY`, `VACUUM`…) is not tried and nothing of it runs: the
  page says it cannot try, never that it passes.

Each column gets one of three fixes. All of them are written on the branch that is merged, never in
Dev's database:

| Fix              | Written as                                                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Give a value     | In the SQL of the migration the tool writes again: `ADD COLUMN … DEFAULT <value>` followed by `DROP DEFAULT`, or an `UPDATE` before `SET NOT NULL`. The column keeps no default. The value is typed for the type of the column, and checked before anything is committed. |
| Make optional    | `.notNull()` taken off in the table file. On a foreign key, the rows that name nothing are set to NULL by an `UPDATE` before the constraint; the page says how many lose their value, and that is never the choice made for the person.                                   |
| Undo this change | The column goes back as the last version Dev ran had it (a column Dev never had goes), changing that column's declaration only: the other changes of the file stay.                                                                                                       |

**Undo the migration** puts every table file back as that version had it. In both cases the
migrations Dev has not applied are removed, in the commit of the table files, and drizzle-kit
writes the migration again from the corrected tables.

```mermaid
flowchart TB
  subgraph Before
    direction TB
    B1["Deploy of Dev applies the pending migrations"] -->|"first refusal"| B2["Job failed: one column named"]
    B2 -->|"Remove this migration"| B3["The tool writes the same migration again"]
    B3 --> B1
  end
  subgraph After
    direction TB
    A1["Merge, or a failed deploy"] --> A2["Trial on Dev's rows<br/>savepoint per statement, always ROLLBACK"]
    A2 -->|"all blocking columns"| A3["Page: a fix per column"]
    A3 -->|"values, optional, undo"| A4["Commit on the branch:<br/>table files corrected, pending migrations removed"]
    A4 --> A5["drizzle-kit writes the migration again,<br/>the values go into its SQL"]
    A5 --> A6["Checks, deploy"]
  end
```

The API relays `GET migrations/trial` and takes `fix` in the migrations job (`POST migrations`). It
refuses a fix when another environment may have applied one of the pending migrations, as removal
does. A fix must answer every blocking column the trial finds at that moment, or the call is
refused as changed (`migrations_changed`); a value no row could take is refused before anything is
committed (`fix_refused`).

### Amendment: a unique column that rows already break (26 December 2026, #1957)

Adding an extension checks no row: the duplicates a unique column meets are met where the unique
index is created, by the migration, and the trial finds them there. It lists one more kind of
blocker, `duplicate`, for a unique constraint (`ADD CONSTRAINT … UNIQUE`) or a `CREATE UNIQUE INDEX`
(a group of columns, or `lower()` for `ignoreCase`) that Postgres refuses with 23505:

- the problem counts the rows that hold a value another row holds too, compared as the index does
  (an empty value is shared with none, unless the index says `NULLS NOT DISTINCT`); no value of a
  row leaves the database, since it can be a client's e-mail;
- the only fix is **Undo this change**: the tool never picks which row stays. In the table file it
  takes the uniqueness off (the `.unique()` of the column, or the index of the table), and puts back
  the case-sensitive one Dev had when the change was to ignore case;
- **See the rows** opens the table of Dev kept to those rows with a new filter of the admin API,
  `duplicate` (revision 29, feature `rows.duplicates`): its value is none, or
  `{ "with": [other columns of the uniqueness], "ignoreCase": true }`. It is one query inside the
  database, so 2 rows and 430 are reached the same way, and the address holds column names only.
  An older project keeps the count and shows no link.

```mermaid
flowchart LR
  subgraph Before
    B1["Trial"] -->|"unique index refused"| B2["Message of Postgres only"]
  end
  subgraph After
    A1["Trial"] -->|"unique index refused (23505)"| A2["Line: N rows share their value<br/>no value shown"]
    A2 -->|"See the rows"| A3["Database of Dev, filter duplicate (revision 29)"]
    A2 -->|"Undo this change"| A4["Uniqueness taken off the table file"]
  end
```

A uniqueness refused twice over the same columns (a plain one and one without case) is one line, undone together. Limits, kept in issue #2025: a name of a column with a comma is not read in a unique group, and a group that mixes
`lower()` with a plain column undoes as one index only if the table file declares it as one.

## Rejected

- **A copy of the database.** Heavy for a big Dev, stale by the time it is used, and a second place
  that holds the person's data. The transaction sees the real rows and leaves nothing.
- **`.default(value)` in the table file for "Give a value".** It fills the rows, but the column
  keeps a default nobody asked for, and a date or a unique id cannot be a default of the forms. The
  value is a fact about the rows that are there.
- **Reading the SQL to guess what fails.** It cannot know the rows. Only the database does.
- **Editing the migration the deploy refused.** Table files are the source of the tool's
  migrations; the pending ones are removed and written again from them, as "Remove this migration"
  already did, so the history of snapshots stays consistent.

## Consequences

- The first refusal no longer hides the others; the second deploy no longer fails on the same
  migration.
- A fix that writes data into the SQL (a value, emptied rows) runs on Staging and Production too,
  on rows that may differ. The migration warning names those statements, and the page says it.
- The trial holds short locks on Dev's tables. It is asked for by a person on a page, not run in
  the background.
- A trial that finds nothing does not promise the deploy will pass: a trigger, a concurrent write
  or a statement it does not try can still fail it.
- Limits: a new table the migration creates is not undone by "Undo the migration" (no row needs
  it); the target of a foreign key is not named on the page.
