# Writing the screens of an extension

For authors of official extensions (ADR 0090). A screen is plain JSON in `screens/*.screen.json`; the
tool draws it, nothing of yours runs in the console.

## Texts

Write a key, and put the words in one file per language:

```json
// screens/permissions.screen.json
{
  "ui": 1,
  "id": "permissions",
  "title": { "key": "title" },
  "at": "ui.project-page@1",
  "body": [{ "type": "heading", "text": { "key": "rights.heading" } }]
}
```

```json
// locales/en.json (required)          // locales/fr.json (optional)
{ "title": "Permissions",              { "title": "Permissions",
  "rights": { "heading": "Rights" } }    "rights": { "heading": "Droits" } }
```

- `rights.heading` is the same key whether the file nests it or writes `"rights.heading"`.
- The console shows the language of the person, else English. A key with no text shows nothing.
- A text written directly (`"title": "Permissions"`) is one language, English by preference. The
  older `{ "en": "…", "fr": "…" }` still works.
- `neithly-studio extension check` fails on a key missing from `locales/en.json` and names the file
  and the key; a key missing from another language is a warning.
- The language files are signed with the screens: change one, and the extension must be signed again.
- The tool also says a text of an extension that brings no screen (the warning of its removal, by
  key): its `locales/*.json` are read whatever the registry says, being plain strings and never
  markup. A file that cannot be read is a problem of that extension, named by its path.

## In the editor

`neithly-studio extension init <folder> --id <owner/name>` (its model `screens`) writes an example that passes `check`: a
screen, the document it edits, `locales/en.json` and `fr.json` with the same keys, and
`screens/screen.schema.json` (kept out of the plans: it is for your editor). Start from it.

## Preview on your machine

`neithly-studio extension preview [<folder>]` serves the screens of a folder at `http://127.0.0.1:4300`
(the next free port if it is taken) and redraws them within a second of a change. The page is the
console's own `ScreenBody`, built apart (`apps/web`, `pnpm --filter @repo/web build:preview`, entry
`preview.html`) and carried, gzipped, in the single file of the command (`packages/cli/build.ts`,
0.85 MB). Only its network is replaced (`apps/web/src/preview/adapter.ts`): the routes the screens
call are answered from the folder, example data and made-up counts. A route the adapter does not
know answers 501 and the page says so; `preview.test.tsx` fails when a screen calls one it lacks.
The server listens on 127.0.0.1 only, refuses any other `Host`, serves nothing outside the page,
and writes nothing: what you type stays in the page.

Start a screen with `"$schema": "../node_modules/…/screen.schema.json"` (the file
`packages/extensions/screen.schema.json`, kept equal to the format by a test): an editor then
completes and checks the file as you write it. `check` says each problem with its line and path,
for example `screens/p.screen.json: line 8: body.1.label: Invalid input`.

## A grid of rights (`table`, `choice`)

```json
{
  "type": "table",
  "rows": { "tool": "tables" },
  "rowTitle": { "key": "table" },
  "columns": [
    {
      "type": "column",
      "each": { "document": "permissions.json", "path": "roles", "key": "id", "title": "name" },
      "cells": [
        {
          "type": "field",
          "document": "permissions.json",
          "path": "rules.{row}.{column}.{field}",
          "key": "read",
          "label": { "key": "read" },
          "control": "choice",
          "icon": "eye",
          "extend": { "at": "permissions#matrix.cell@1" },
          "options": [
            { "value": "none", "label": { "key": "none" }, "state": "none" },
            { "value": "denied", "label": { "key": "denied" }, "state": "denied" },
            { "value": "allow", "label": { "key": "allow" }, "tone": "success" }
          ]
        }
      ]
    },
    { "type": "slot", "at": "permissions#matrix.column@1" }
  ]
}
```

- **Rows** come from the tables of the project (`{ "tool": "tables" }`) or from an array of a
  document. **Columns** are written in the screen, made one per element of an array (`each`), or
  brought by other extensions to a `slot`: their screen has `column` components, and their cells
  read and write the data of their own extension.
- In a cell path: `{row}` and `{column}` are the keys of the cell and `{field}` is the `key` of the
  field, so a right is stored as `rules.<table>.<role or profile id>.<action>`. A cell always
  writes one value (`allow`, `denied`, `none`, or a scope), never a list.
- `extend` opens a slot in the menu of the icon: a screen there holds `choice-group` components, a
  second choice written in the document of the extension that brought it (the scope). The mark of the
  option it has chosen shows on the icon.
- A `column` may have `extend: { "at": "permissions#matrix.row@1" }`: a slot opened once per cell, before
  its icons. A screen there holds a `choice` field or a `choice-group` (the scope of the whole row),
  written in the document of the extension that brought it, its option's mark shown on its button.
- `when: { "extension": "profiles" }` on a component, a field or an option shows it only where that
  extension (its folder) is installed. A value already saved that is no longer offered is still
  shown on its cell, with "no longer offered".
- `search: true` on a table adds a search over the titles of its rows. `heat: { "scale": [{ "max",
  "tone", "label",
  "icon"? }] }` draws each cell as one tinted block instead of its fields: the strongest
  `weight` (0 to 100, on the options of its fields) picks the first step whose `max` is not below it,
  and the scale is the legend. Give each step an `icon` (`eye`, `plus`, `pencil`, `trash`, `check`,
  `circle`, `minus`), drawn in its cells and its legend, so that the tint is not the only sign.
- `layout: "table"` on a `list` draws its items as the rows of a table: the fields of an item side by
  side, their `label` written once as the header of their column (and kept as the accessible name of
  each field), the remove button at the end of the row. The default, `stack`, shows each item as a
  line of labelled fields. `add.position: "top"` puts the add button above the list, at the right;
  the default, `bottom`, puts it under the rows.
- `each.extension` or `rows.extension` reads, read only, a document of another extension, and only
  one that declares `"shared": true` in its `*.document.json`; otherwise the grid says so and shows
  no columns. Every extension writes only in its own `data/`.
- In a `list`, `add.default` may hold `{ "$generate": "id" }`: an identifier made once when the row is
  added, kept for good.

## Cards nested by a parent (`tree`)

```json
{
  "type": "tree",
  "document": "permissions.json",
  "path": "roles",
  "id": "id",
  "parent": "parent",
  "card": {
    "title": "name",
    "subtitle": "about",
    "badges": [{ "when": "system", "text": { "key": "badge.system" } }],
    "count": { "table": "auth_users", "column": "role" }
  },
  "apart": {
    "when": "default",
    "label": { "key": "tree.apart" },
    "badge": { "key": "badge.default" }
  },
  "actions": ["rename", "add", "remove"],
  "add": { "label": { "key": "role.add" }, "default": { "name": "New role" } },
  "movable": true,
  "detail": [
    {
      "type": "field",
      "path": "{node}.about",
      "label": { "key": "about" },
      "control": "text",
      "document": "permissions.json"
    }
  ]
}
```

- The rows of an array of a document, each one a card nested under the card its `parent` names. A
  `parent` that names nothing puts the card at the top.
- `movable`: drag a card (after a short press) under another, or use "Place under…" in its menu.
  The places are the tool's: never under itself, under what is under it, or under a card kept apart.
  A move writes the `parent` field, a draft of the branch like any other write.
- `apart`: rows whose field `when` is `true`, or the row whose id a field of the root names
  (`"id": "defaultRole"`), leave the tree and show below it under the label (the
  default role). They cannot take a card, nor be moved.
- `actions`: `rename` (the `title` field), `add` (a child, from `add.default`, with an identifier
  made by the tool when it has none) and `remove` (what was under it goes up one place). The tool does
  them; the extension runs nothing.
- `lock`: a field of the row; rows where it is `true` are neither moved nor removed (the system
  role). The card kept apart is never removed.
- `removeAlso`: paths removed with the card in the same document, `*` standing for any key and
  `{id}` for the card (`"rules.*.{id}"`): its rules go with it, in the same draft.
- `menu`: more entries in the menu of a card, each opening a `dialog` or a `drawer` of the screen
  (`{ "label", "tone", "opens" }`); the body of that dialog reaches the card with `{node}`.
- `card.count`: "9 people on Dev" under the name of the card: the rows of a table of the project's
  code whose `column` holds the id of the card, counted on Dev (a page of one row, read only). A
  card says nothing while Dev cannot count, never a zero it does not know.
- `apart.badge`: a badge on the card kept apart ("default").
- The tree is drawn as the accepted mockup: the line at the left of the cards under another, "Place
  under…" and the add button above it, the list switch before the tree.
- `detail`: fields shown beside the tree for the card chosen, `{node}` being its place in the array.
- A reader sees the tree and has no drag and no menu.

## Tabs, buttons, menus, dialogs, drawers

- `tabs`: `{ "label", "tabs": [{ "id", "label", "body": [...] }] }`, one body shown at a time.
- `dialog` and `drawer`: `{ "id", "title", "body": [...] }`, drawn only while opened, by a `button`
  (`{ "label", "tone", "opens": "<id>" }`), an entry of a `menu` (`{ "label", "items": [{ "label",
  "tone", "opens" }] }`) or an entry of the menu of a tree card. A dialog may have `confirm:
  { "label", "tone", "does": "close" | "remove-node" }`: the tool's own actions, never code of the
  extension. `remove-node` removes the tree card the dialog was opened from. A reader has the
  buttons and menus disabled.
- A `field` with `"control": "multiselect"` and `"choices": { "extension"?, "document", "path",
  "key", "title" }` picks several among the elements of an array of a document (another extension's
  only if it declares it `shared`); the value is the array of the keys, in the field's own
  document. A key saved that is no longer among the choices is still shown.
- `{ "$generate": "id", "prefix": "r_" }` makes the prefix and a short random id once, when a row is
  added.

## A hidden extension and "Restore"

An extension the tool does not draw (not official, withdrawn, changed after it was signed) stays
in the menu with a warning, and its page (`/screens/<extension>/hidden`) says why. For one that
was changed, `POST /projects/:projectId/extension-screens/restore` (`{ branch, extension }`) writes
the signed files of its version (`hidden[].version`, from the lock) as drafts of the branch, never
a commit, and marks the extra signed-kind files deleted. The bytes come from the copy of the
extension the tool holds (`EXTENSIONS_DIR`), and a file is written only if its hash is the one the
registry signs: the registry decides what is official, the store only carries the files. Without a
registry, a copy of that version or a matching file, it answers 404 and writes nothing. A registry
past its `validUntil` still vouches for what is shown, but not for a restore: that waits for a fresh
one. The highest `sequence` accepted is kept in `extension-registry-sequence`, beside the
extensions directory (`/data` in the image), so that a restart does not let an older signed registry
back; if the file cannot be written the tool says so in its log and keeps the number in memory. The
registry, the lock and the files are read by their own keys, so a folder or version named
`constructor` is unknown, not an error.

## Writing a screen in TypeScript

`@repo/extension-sdk/screens` builds the JSON above from code, with the names of the documents
checked by the compiler. Both forms give the same screen; `*.screen.json` stays accepted.

```ts
import {
  boolean,
  byColumn,
  byRow,
  choice,
  column,
  data,
  grid,
  list,
  project,
  record,
  screen,
  shape,
  string,
} from "@repo/extension-sdk/screens";

// The file `permissions.json` of the extension: its shape gives the first content and the names.
const permissions = data("permissions", {
  roles: list(shape({ id: string(), name: string(), system: boolean() })),
  rules: record(byRow, record(byColumn, shape({ read: string() }))),
});

const read = choice(
  "Read",
  { icon: "eye", value: ({ row, column }) => permissions.rules[row][column].read },
  {
    none: { name: "No rule", state: "none" },
    granted: { name: "Allowed", tone: "success", weight: 25 },
  },
);

export default screen("Permissions", { at: "project", width: "wide" }, [
  grid(project.tables, { rowTitle: "Table" }, [
    column(permissions.roles, { badges: { system: "System" } }, [read]),
  ]),
]);
```

- Texts are written as they are shown, in the language of the author; `locales/<language>.json`
  translates them by their text.
- `column(list, options, cells)` takes `key` and `title` (fields of the row that hold text) when the
  rows have no `id` and `name`; `badges` and `bypass` name fields that hold a yes or no.
- `grid` and `heatmap` take the tables of the project (`project.tables`) or a list with `id` and `name`.
- `section(title, { description, tone }, children)` and `columns([[...], [...]], { widths: [2, 1] })`.
- `extend(slot, { title, rank }, body)` is a screen that fills a slot another extension opened.
- `screenFiles(name, definition)` gives the files the tool reads: the screen and one
  `<id>.document.json` for each document it uses.
- Every component of the format can be written this way: `tree(list, { title, detail: (node) => [...] })`
  (cards nested by a `parent` field, with `removeAlso`, `apart`, `lock`, `menu`), `rowList(list, { item })`
  (rows of fields, `layout: "table"`), `picker`, `simulate`, `button`, `menu`, `dialog`, `drawer`,
  `stack({ columns, panel }, children)`, `iff`, `cards`, `multiselect`, `selectFrom` and `choiceGroup`.
  A new row's id is `generated("p_")`; `byId` and `every` write the `{id}` and `*` of `removeAlso`;
  `both` is a place with named fields and values by row, column or field.
- The screens of the permissions extensions (PRs 23 to 26 of the extensions repository) are written again
  in `packages/extension-sdk/src/screens/fixtures/ts/`, and `pr-screens.test.ts` checks that each gives
  the console the same screen as the JSON written by hand (`fixtures/pr/`, with their English texts). What
  the format here does not know yet (`table.usedBy`, `simulate.choose`) is written by the SDK and dropped
  by the schema, as it is from the hand-written JSON: the test lists those keys, so it fails the day
  the format learns them and the list has to shrink.

## Layout and project options

- `width: "wide"` on a screen gives its page all the width of the content, for a table with many
  columns; the default (`form`) is a narrow column.
- `tabs.extend.at` names a slot: each screen another extension plugs there adds one tab after the
  tabs of the component, titled by that screen's own title.
- `stack` takes `columns` (1 to 3, a grid), `widths` (one share per column: `[2, 1]` makes the first
  twice as wide, from the medium width up) and `panel` (drawn as a card). `section` is a titled
  block with an optional `description` and a `tone` (`neutral` by default) that colors its edge. `if` shows its children
  only where a document holds the value asked at a path (`document`, `path`, `equals`).
- A `field` of control `cards` shows its options as cards to choose from (label and hint).
- `rows: { "tool": "tables" }` leaves out the tables an extension brings (those whose code lives in
  `packages/<owner>--<name>/`); `extensionTables: true` brings them back.
- A `select` field may read its options from the project: `from: { "tool": "tables" }`, or
  `from: { "tool": "columns", "table": "<path of the field that holds the table>" }`. A saved name
  that the database no longer has stays in the list, so that nothing is dropped unsaid.
- A column made by `each` says its `badge` (a path of the element) or, when that gives none, the
  `badge` of the column, the same for every element (« profile »). Its `badges` entries are shown
  where the element holds `true` at `when`, or where its key is the value at `keyAt` in the root of
  the same document (the default role); one of the two, never both.
- `rows: { document, path, key, title, subtitle }` draws under each title one muted line: the
  non-empty texts at the paths of `subtitle` joined by `·`. An entry may carry a `text` with
  `{value}` to say a word before its value (`table {value}`).
- A table lists, under its own `legend`, the corner marks that other extensions give to its icons
  through a `choice-group`, once each, with the label of the option that carries them.
- A `choice` option with `state: "denied"` draws its icon in a muted red, and its tooltip and its
  name for a screen reader say « refused »: the colour is never the only sign.
- A column made by `each` may carry `startsGroup`, which draws a line before it, where roles end and
  profiles begin, and
  `bypass: { when, text, with? }` replaces its cells with a sentence where the element holds `true` at
  `when` (a role that passes every rule); `with` names a field of the root of the same document that
  must hold `true` too (`adminBypass`), so that switching the option off draws the cells again.

- A `tree` with `views: true` offers a switch between the tree and a flat list of the same cards.

## Choosing a row (`picker`)

`{ "type": "picker", "name", "label", "placeholder"?, "rows": { "table", "label", "value"? } }` is a
search among the rows of a table of the app (a person among its users), read on Dev as the database
pages read them: the same right, and a column that is secret or private can neither name the rows
nor be searched (the tool refuses it, as `private_column`). What is chosen (the `value` column,
`id` by default) is written in **no document**: a person looked at is not a setting. It is kept in
the address of the page, `?<name>=<value>`, and read by the components that name the picker:
`simulate` takes its person from it with `"personFrom": "<name>"`. The picker asks the route for
`columns=<value>,<label>` and the tool gives those two and no other (the application is not given the
list: it is cut in the tool); a secret or private column named there is refused, not left out. On
a Local environment, which the browser reads itself, the list is not applied.

## Simulation (`simulate`)

`{ "type": "simulate", "title", "roles", "profiles"?, "person"? }` declares a screen that asks what
a role and some profiles could do on Dev. The lists come from documents, as `choices` do. The tool
never runs anything of the extension: the app of Dev does, through a simulator the extension's
module registers (`SimulationRegistry.register(extension, simulator)`), which counts with its own
`can()`. An extension that cannot import the app's registry plugs into the hook point
`api.simulation@1` instead (`defineHook({ at: "api.simulation@1", run(input, context) })`, `input` being
`{ role, profiles, person?, signal }`): the app registers a simulator that calls the hook, and cuts its
answer to the same closed schema. The route is `POST /admin/v1/simulate/:extension` (revision 28, listed as `simulate` by an
app that has a simulator), open only where `ADMIN_SIMULATION=on` (Dev) or in development, behind the
admin key. What comes back is cut by a closed schema: per table, a count (`exact`, `approximate`,
`too-long`, `depends`), `visible` and `total` as numbers, and `yes`/`no`/`depends` per action.
`depends` is for what turns on the person (their own rows, their group's): a role and profiles do
not say. The app stops counting after 8 s and the tool says so; Dev is never held longer. The rules
counted are those that run on Dev: `draftChanges` says how many files of the extension's `data/` are
changed in the branch and not deployed yet.

The screen has two columns, as its accepted mockup: who (role, profiles, person) and a note that Dev
is read only on the left, the table on the right ("12 of 340", and yes / no / depends in words).
Give the screen `"width": "wide"`, or the two columns share the 720 px of a form. The cost of each
table of that mockup is drawn as soon as a row of the result has a `cost`.

**One person.** With `personFrom`, `"roleFrom": { "table", "user", "value" }` and
`"profilesFrom": { ... }` read the person's role (the first row) and profiles on Dev, as the rows of
`table` whose `user` column is the person, asking for the `value` column only (the right of the
database pages, so a secret column is refused). The role and profile selectors are then not shown and
the simulation is the person's. A simulator can also tell, per table, `from: { read?, create?,
update?, delete? }` (`"role"`, or the id of the profile that grants it) and `refused: [actions the role
turns down]`: the console then draws a "Comes from" column, naming a profile by the label of its
`profiles` list. Both fields are optional, like `cost`, and the result schema stays closed.

**A user or a group.** `"choose": { "person": { "label", "rows" }, "group"?: { "when", "label", "rows" } }`
puts a two-position switch "User | Group" above the list under "Who?" (`rows` is a `picker`'s, a
table of Dev with its label and value columns); `group` is drawn only while the extension its `when`
names is installed. A group sends `group` in the body of the route and `input.group` to the simulator.
With a user the counts are exact. With a group a simulator can tell `count: "at-most"` (the rows of
the members, which the group does not settle) and the table's `scopes: { read?, create?, update?,
delete?: "group" | "own" }`. With nobody chosen a right the role and profiles do not settle is
never told in a sentence: the console draws the scope's mark (triangle for the group, square for
their own rows) and the total (`▲ of 340`), with the explanation in a tooltip and in the accessible
name. `count: "depends"` is what an older simulator still says; it reads as the same mark.

**Scenarios.** `"scenarios": { "document": "scenarios.json", "path": "scenarios" }` on the `simulate`
component keeps answers to replay. The document is one per extension, in `data/` and declared as any
document; the array at `path` holds, in the order they were made, `{ "id", "name", "role",
"profiles": [], "person"?, "expect": { "table", "read"?, "create"?, "update"?, "delete"? } }`, each
answer `yes`, `no` or `depends`. A person is kept by their id only, never their name or e-mail
(a document is versioned in the project). "Add" keeps the role, profiles and person now chosen and the
answers of the table picked; "Replay" runs each scenario on Dev, one after the other, and says for each
action `expected "yes", got "no"`. Nothing is written by a replay, and the list is written as a draft. When the screen has a `picker` named by `personFrom`, a scenario whose person is no longer in that picker's table on Dev says so ("This person no longer exists"): its answers may differ for that reason. A lookup that fails says nothing.

**Cost.** A simulator that measures it gives each row `cost: { index: "used" | "none" | "unknown", ms }`
(the generated app's `withCost(db, query, count)`, `admin/simulation/cost.ts`): `ms` is how long
the count took, and `index` whether an index can serve the filtered query, told with `explain`
(which runs nothing; a plan with no index is planned again with whole-table reads off, for the
transaction only, because Postgres reads a small table whole even where an index exists). A simulator
that does not call it leaves `cost` out, and the console draws no "Cost" column. The field is optional:
an app of revision 28 without it still answers, and a tool older than this field refuses an app that
sends it (the result schema is closed).

## Signing the registry

Only the owner signs, on their own machine, with a private key that never leaves it: not in the
repository, not in a chat, not in an environment variable. `node scripts/registry.ts` (Node only, any
system) makes the key and signs; it reads the key from a file, never from an argument.

```powershell
# Once. Makes the key pair: the private key goes to a new file (never over one), the public key is printed.
node scripts/registry.ts key --out D:\keys\neithly-registry.key

# At each release of an extension that has screens, from a clean copy of the repository
# (`git config core.autocrlf false`: the files must be signed as they are committed, with LF).
node scripts/registry.ts sign --key D:\keys\neithly-registry.key --out registry.json `
  --previous registry.json --add neithly-com--permissions@1.0.0=packages\neithly-com--permissions --days 90
```

`--add <key>@<version>=<folder>` signs the screen, document and language files of the package folder
(`packages/<key>`, the folder an installed extension has in a project) and replaces that version;
`--previous` keeps the extensions and revocations of the last registry and raises its sequence by one;
`--repository <key>=<owner/repository>:<number>` notes the repository of an extension already added and the
number GitHub gives it (`gh api repos/<owner>/<repository> --jq .id`), which the tool compares; `--revoke <key|key@version>` stops one being official. The output is the file the tool reads,
`{ payload, signature }`, and the command prints the public key that verifies it. A file with Windows
line ends is refused: the tool hashes the text as the project holds it, and every screen would be hidden.
`archive` is asked by the format but the tool decides by the screen hashes alone and does not check it
yet: the script writes the hash of the signed list.

The public key is in the code of the tool (`packages/extensions/src/official-key.ts`), and an installation
needs no setting: about every hour it reads `registry.json` beside the index of the marketplace
(`EXTENSION_REGISTRY_URL`, `off` to read nothing), checks the signature, and keeps the copy as
`extension-registry.json` beside `EXTENSIONS_DIR`. A read that fails, does not check out or has a lower
sequence never replaces the kept copy. With no copy yet, `EXTENSION_REGISTRY_BUNDLED` (the registry that
comes with the image, once one is signed) is used. `EXTENSION_REGISTRY_FILE` reads one file and nothing
else (no fetch, no kept copy); `EXTENSION_REGISTRY_KEY` replaces the key (tests). To publish: put the
signed `registry.json` at the root of `neithly-studio-registry`; its Index Action serves it. A lost
private key means a new pair, a new public key in the tool and a new release.
