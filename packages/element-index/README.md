# @repo/element-index

Reads the TypeScript code of a project without running it, says what it contains (its workflows,
functions, events and tables, ADR 0020), and writes the changes a person makes in the visual editor. The
execution server uses it to index a whole branch, and the console to read a file again while it is being
changed: the package does not depend on Node.

```ts
import { combine, indexProject, readFile } from "@repo/element-index";

const index = indexProject([{ path: "apps/api/src/orders/ship-order.workflow.ts", text }]);
// The files of the branch, read one by one, then the drafts over them:
const withDrafts = combine([...branchFiles, readFile(draft.path, draft.text)]);
```

The parser is Lezer (`@lezer/javascript`), that of the code editor: it also reads code that is half
typed.

This page gives the rules. The exact refusals are in `src/words.json`, and each one has its test.

## What it reads

**An element by its suffix**, in any folder: `.workflow.ts` (a `@Workflow` class, or `defineWorkflow`),
`.function.ts` (`@WorkflowFunction`), `.event.ts` (`defineEvent`), `.table.ts` (`snakeCase.table` or
`pgTable`). The `*.module.ts` files say which classes their module registers.

**The columns of a table**: the function each one starts from (`uuid`, `text`, `timestamp`), the values of
a text that lists them (`text({ enum: ["paid", "sent"] })`, or a `pgEnum` of the same file; a list in a
constant stays code), its `mode`, and whether it holds a list (`.array()`). The drawer of a database step
learns from it what a value of the column is.

**The identity of a workflow**, in its decorator or in the object `defineWorkflow` receives: slug, name,
version, trigger, description, and what it declares to emit and wait for. `form` says which of the two it
is.

- The name and the description are a string, or a template without `${}`, with their escapes read as
  JavaScript reads them.
- `rollbackOnFailure` says whether a failed run undoes its steps (missing: yes, as the engine does), and
  `oneAtATime` whether its runs go one by one (`true`, or the path of an input field, ADR 0031).
- One of these written another way (a constant, another escape) is in `asCode`, as written: the writer
  replaces it. One that a shorthand, a method, a `...` or a computed key may give is also in `inCodeOnly`:
  the writer does not touch it.
- `inputOf` is `event` for a workflow started by an event, when its input is the schema of that event and
  when the type `run` gives to its input comes from that schema. Only then can the event be changed
  visually: otherwise tsc would not link the two.
- `input` gives the fields of an input that has a schema of its own.

**The fields of a zod schema** (`schema-fields.ts`), that of an event or of an input: the type of each
field (text, number, boolean, date, list of values, object), whether it is an array, whether it is
optional, its documentation, and its constraints (format, length, pattern, bounds, integer or multiple,
dates, number of items, no duplicates). Another method is a rule in code, named by the function it
receives or by its own name, with its place; a rule that only checks also gives its check and its message.
The fields of an object follow it, flat, with their path (`items[]`). A field of another kind (a union, a
literal, a record) has the type `code` and keeps its zod. An object with a `...` or made again
(`.extend(…)`) has no schema: not all its fields could be read.

**The nodes of the extensions** (`*.node.ts`, ADR 0051), and how each application calls them: its
`src/extensions.ts` exports them as functions (`BasicAuth.hashPassword`, ADR 0068), listed in `calledAs`.
A step that calls one has a `node`, in this form or by `runExtensionNode("…", "…", { … })`, with the fields
it gives. `withTypedNodeCalls` turns the second form into the first, for the calls it can check.

**The events of the extensions** (`*.event.ts` of a package, ADR 0097), under the name the engine knows
(`acme--stripe.payment-received`), and the constant each application has for them, listed in
`constants`. Those in `kept/` are read to name the triggers that still use one, and marked. `eventsOfApp` gives
the events the code of an application may name, its own and those of its extensions.

**What two runs would both do** (`decidedWrites`, ADR 0031): the writes to a table that the workflow
decides from what it read there, in one step or from one to another. It says nothing of what it does not
read: a query written as code, a step of a function in another file. `turnProblems` makes a warning of it
(`read-then-write`), for an HTTP workflow without `oneAtATime`.

**The outline of a workflow**, in the order of its code: each step, sleep, wait, emit, group, transaction,
`try` and rollback, with the key the journal keeps (`shipping.try.label`, `undo:shipping.try.label.cancel_label`,
`survey.*.ask` in a loop); what each step does (an HTTP call, a function, a transaction, code); the
conditions, the loops, the failures (`WorkflowError`) and the response. The rest is code, with its lines.

- A workflow in ordinary code (ADR 0023) reads the same way: a `@Step` method is a step, with the settings
  of its decorator and its `undo`; an injected function (`this.invoices.send(…)`) is a function step; an
  ordinary `try` is a Try without a key.
- Each part has its lines, for the frames of the steps and the breakpoints.
- `resolveWorkflow` adds what only the project knows: the name of an event passed by its definition, and
  the slug of a function.
- A setting written otherwise than as the literal it reads keeps its text in `asCode`.

**The steps that read or write the database** (`database.ts`): a known subset of Drizzle, the forms the
generator writes. A method whose body is one query on the injected database, what it does when no row comes
back, and what it returns. Anything else is code.

**The values of the parts**: what an Emit sends (`payload`), what a wait expects (`match`), the condition of
an If (`test`), what an HTTP step sends (`request`). Each one is a reference (`input.order_id`), a fixed
value or an expression; an object is read field by field, or stays code when it has a `...`, a method or a
computed key. A condition that calls a step or the engine has `calls`, and is read-only in the editor.

**The names a value can read**: `namesAt(text, offset)` gives, in the order of the text, the input of
`run`, the parameters and what the surrounding blocks declare before that place, with the types written on
them; then what the file imports and declares at its own level (`module`), its types apart. A name hides
the same name outside it, as in JavaScript. A step written as a method sees its own parameters and body,
not what `run` declares.

## What it reports

For a file: a slug or an event name that is not written as is, a file whose suffix announces an element it
does not declare. For the project: the same workflow twice in the same version, the same event or table
twice, a trigger that names no event, a `@Workflow` class that no module registers, and a decorator that
does not say what its code emits or waits for.

For a workflow, what the engine cannot see (ADR 0023):

- an error for an effect outside a step in `run` (done again each time it resumes), a state written on
  `this`, a step not awaited or in a `Promise.all`, an unknown `undo`, `rollback()` outside a `catch`,
  `@Step` outside a method, a pause or a wait inside a step;
- a warning for a service called in `run`, a step inside a step, `instanceof` in a `catch` (on replay the
  error is no longer of its class), a write outside a transaction, an HTTP call inside a transaction.

## What it writes

`editWorkflow(path, text, edit)` gives the changes of the text for a visual change (ADR 0019, revised on 25
November 2026), or the reason it refuses. It never throws: an unexpected error of the writer becomes a
refusal. `applyChanges(text, changes)` applies them.

```ts
import { applyChanges, editWorkflow } from "@repo/element-index";

const result = editWorkflow(path, text, { kind: "attempts", at: step.at.from, attempts: 5 });
if ("refused" in result) show(result.refused);
else save(applyChanges(text, result.changes));
```

The start of its place in the outline (`at.from`), read in that same text, names the part. With
`undo: true`, it is the step that undoes it, to which the reader gives the same place.

The writer keeps the indentation of the place, the comments and the rest of the file. The console then has
the API format the whole file, as its project does.

### The changes (`Edit`)

- **Settings**: `attempts`, `backoff` and `on-failure` of a step, `duration` of a sleep, `timeout` of a
  wait, `failure` of a Fail, `scope` of a Rollback. An option without a value goes, and the object goes with
  its last option.
- **`rename`**: the method of a step, its calls and the `undo: "…"` that name it; or the key of a step
  written in place, a group, a transaction, a sleep or a wait.
- **`remove`**: the part, the comments just above it and on its line, the step methods that nothing calls
  any more with what undoes them, and the imported names that nothing reads any more.
- **`insert`**: a new part (`NewPart`) at a place (`PartPlace`): `{ after }` a part, `{ first: "run" }`,
  `{ first, branch }` at the top of a block of a part, created if missing, or `{ last: "run" }`, before the
  return or the failure that ends it. A pause, a wait, a launch and a transaction are refused in a
  transaction, however deep (ADR 0062).
- **The settings of the workflow** (`WorkflowEdit`): `workflow-name`, `workflow-description`,
  `workflow-rollback`, and `workflow-event`, which changes the event, its schema wherever this workflow and
  the types of the file read it, and the imports. The slug does not change: the runs in progress and the
  journal know the workflow by it. Neither does the route: the controller of the module serves it.
- **Values** (`ValueEdit`): the `condition` of an If; a `field` of what an Emit sends, of what a wait
  expects, of the headers or the body of an HTTP step, set, added or removed; the `request` of an HTTP
  step.
- **The constraints of a field** (`constraints`, `edit-schema.ts`): it replays the reader method by method,
  and changes only those whose value changes: a message, a rule in code, the order and the lines stay. A
  new constraint goes after the others, and is written as zod 4 does (`z.email()`, `z.int()`,
  `.positive()`). "No duplicates", which zod does not have, is a `.refine` at the end of the array.
- **The fields of a schema** (`field-*`, `edit-fields.ts`): add, rename, change the type, make an array or
  optional, document, remove. Renaming a field here changes its file only. The console renames it in the
  code that reads it too, with TypeScript (below).
- **The rules in code** (`rule-*`, `edit-rules.ts`): add, change or remove a rule that only checks. One
  that changes the value (`.trim()`, `.transform(…)`) stays for the Code view, because the code after it
  receives what it returns.

### Beyond one file

- `create-workflow.ts`, `create-elements.ts` and `create-module.ts` write a new element where the
  conventions of the project want it, with what its module must declare.
- `delete-file.ts` takes out, with a file, what creating it wrote elsewhere; `move-imports.ts` corrects the
  imports when a file moves, and gives the searches that find who imports a file, or a whole folder.
- `edit-table.ts` changes the columns of a table, and `edit-database.ts` the steps that read or write it.
- `edit-declared.ts` keeps what the decorator declares to emit and wait for in step with the code, and
  `edit-pass.ts` passes to a step method the values of `run` it reads.
- `renamed-readers.ts` writes a place TypeScript refuses once a column or a field is renamed (`{ stock }`
  becomes `{ quantity: stock }`). TypeScript does not link the keys of `.values({ … })` to their column: the
  console asks it what it refuses, and changes those places one by one.
- `column-renames.ts` gives the columns renamed between two texts of a table, by their names in the
  database: the draft keeps them, and the commit answers drizzle-kit with them.
- `compare-versions.ts` says whether the new code can take over the runs in progress of the old one, and
  `keep-version.ts` writes the old version beside the new one when it cannot (ADR 0022).

### What it refuses

It refuses rather than write something wrong, and always says why. The main families:

- the text has changed: a part, a field or a rule is no longer where it was read;
- the code is not what the visual view can write: a part inside another expression, options or an object
  that are not written field by field, a setting given by a constant, a shorthand, a `...` or a computed key;
- the result would be wrong: removing what declares a name read further down, a name already taken where it
  would be read, a duplicate key, a part after a return, a reference to a name unknown at that place, a
  condition that calls a step;
- the value does not hold: a duration or a status the engine would not take, a minimum above the maximum, a
  pattern that is not a regular expression, a header name that `fetch` refuses;
- changing the event of a workflow whose input is not typed from its schema, or when something else in the
  file reads the old event: tsc would not show the mistake;
- changes that overlap, or that would leave more syntax errors in the text than it had.

### Where it is

`edit.ts` holds the types, `applyChanges` and `editWorkflow`, which hands each change to its file, then
passes the result to the guard (`guarded`): `edit-options.ts`, `edit-rename.ts`, `edit-remove.ts`,
`edit-insert.ts`, `edit-values.ts`, `edit-workflow.ts` (with `event-schema.ts`, shared with the reader),
`edit-schema.ts`, `edit-fields.ts`, `edit-rules.ts`. `edit-names.ts` finds free names, `edit-imports.ts`
handles imports, `edit-writer.ts` the text, the lines with their comments, and the checks of what is typed.
`scope.ts` gives the names of a place, to the console and to the writer, which checks each reference there.

## Its words

A refusal and a problem have a key and values (`src/words.json`, `@repo/words`): a server says them in
English, the console in the language it shows.

## Tests

`round-trip.test.ts` generates all the examples of the generator, reads them again, and compares what it
finds with their definition.

`edit-round-trip.test.ts` makes each kind of change on every workflow of the demo and of the generator's
examples, wherever it applies. Read again after the formatter, the outline must have that change and nothing
else, the comments must stay, and no name may be read without its import. A refusal must have an expected
reason, never a failure of the writer.

`edit.test.ts`, `values.test.ts`, `edit-values.test.ts` and `edit-workflow.test.ts` try the other settings,
the other kinds of parts and the refusals one by one. The tests of the corpus take their files from
`test-corpus.ts`.
