# @repo/generator

Turns a no-code definition (`packages/definition`) into a whole TypeScript monorepo, laid out like a
project written by hand, which does not depend on the platform.

```bash
pnpm --filter @repo/generator generate <folder of the definition> <folder of the project>
```

pnpm runs the commands in `packages/generator`: give absolute paths.

The command validates the definition, generates the monorepo, formatted, and merges it into the folder
of the project (created if it does not exist) with what the user changed there. It touches neither the
database nor git. In the folder of the project, the first time: `pnpm install` then `pnpm bootstrap`,
which creates the first migration; after a regeneration: `pnpm install`, then
`pnpm --filter @repo/db db:generate` if a table changed. What it must know of the previous generation
(the versions of the workflows, the content of each generated file) stays next to the definition, in
`generation.json`: never in the project.

## The base of the monorepos

`base/` contains all that a generated monorepo has without depending on the definition: the
configuration of pnpm, Turborepo, TypeScript, oxlint and oxfmt, the Docker for development, the GitHub
CI, `pnpm bootstrap`, the model of a Nest API and its tests, and the packages `db`, `env`, `logger`,
`queue` and `workflow`. It belongs to the platform: nothing in it comes from another template, and it
is changed directly here.

- **`base/apps/api` is the model of the applications of type `api`**: it is copied to `apps/<id>` for
  each application of that type, with `{{APP_NAME}}` (its `id`, also the name of its package) and
  `{{APP_PORT}}` (its `port`, 3000 by default). Its `package.json` receives the packages of the shared
  modules it imports.
- **The engine of the generated applications is a copy of their own,** in `base/packages/workflow`,
  with its robustness tests. The generator removes these tests from users' projects, with what only they
  read (their configuration, `.env.example`): so `pnpm bootstrap` writes no `packages/workflow/.env`
  there. `check-project` keeps them and runs them. This engine evolves apart from that of the platform.
  It also holds what the generated code uses: `defineBlock`, `httpRequest`, `shownUrl` and `toResponse`
  (`@repo/workflow/runtime`).
- **Two files change their name on the way out:** `gitignore` and `oxlint-config.ts`, which would
  otherwise apply to the platform.
- **`{{PROJECT_NAME}}` and `{{PROJECT_TITLE}}`** receive the name of the project (`name` in
  `project.json`).
- **Formatting happens in memory,** with the `.oxfmtrc.json` of the base: nothing needs to be installed
  in the project to generate it.

### The core and the pieces

A project starts from a core, and the rest comes in pieces (ADR 0025): an API, the database, the engine,
and the people who sign in with their roles (`users`, ADR 0069), which a project gets only when asked.
`src/pieces.ts` says which paths of `base/` come with a piece; any other path is the core's. In a file that
several pieces share, comments on lines of their own hold the share of each:

```ts
// piece:engine
"wf.steps",
// end piece:engine
```

`piece:api|database` is for a project with either, `piece:!engine` for one without it. These lines are never
written in a project. JSON takes no comments: `JSON_SHARES` says what goes, and the catalog of
`pnpm-workspace.yaml` keeps only the versions a package uses.

- `projectFiles(title, { pieces, apps })` gives a project of any shape. An application brings the `api`
  piece alone: no database, queue or workflow engine unless `pieces` names them. Its admin API then
  answers `meta` (with `explicit` among its features, ADR 0032), `app`, the metrics, the logs and the
  variables, and its health has no probe. `generateMonorepo` (from a definition) keeps all the pieces but `users` unless
  `options.pieces` says otherwise: a project that has them keeps them.
- `pieceFiles(title, piece, has, apps)` gives what a piece adds to a project: the files it lacks, and the
  shared ones with what they were (`before`), from which their writer merges them.

A file that only one piece needs is listed in `PATHS` with its owners (`!engine` for a file that only a
project without the engine has); the lean admin API of an API with no engine is `admin/process/lean-admin.ts`.

## What is written

Each application has its folder in `apps/`. An application serves the modules its document lists
(`apps/<id>.json`), with their submodules; the application that lists none serves the root and the rest.
In an application, the code is laid out by module: a module is a folder, and a submodule a folder in a
folder.

```
apps/api/src/                    the main application
├─ app.module.ts                 imports the modules of the application, with what the root has
├─ app.controller.ts             the routes of the root
├─ events/<event>.event.ts       the events of the root
├─ workflows/
│  ├─ <id>.workflow.ts           the workflows of the root
│  ├─ workflows.module.ts        the engine, which discovers the workflows of the modules (base)
│  └─ workflow.decorator.ts      @Workflow and WorkflowRun (base)
├─ identity.ts                   which application it is: its id, its port, what it serves
├─ orders/                       the module orders
│  ├─ orders.module.ts           its workflows as providers, its events by forFeature
│  ├─ orders.controller.ts       one route per HTTP workflow of the module
│  ├─ events/
│  │  └─ order-created.event.ts  one event per file
│  ├─ workflows/
│  │  └─ create-order.workflow.ts one @Workflow class per file, and its older versions
│  │                             (create-order.v1.workflow.ts)
│  └─ blocks/                    its custom blocks, written by hand
└─ …
apps/shipping/src/               another application, which serves orders/shipping
└─ orders/shipping/…             laid out the same way, in its parent
packages/orders/src/             what several applications use from the module orders
├─ events/order-created.event.ts
└─ blocks/                       its blocks, written by hand
packages/db/src/
├─ schema.ts                     the tables, and those of the engine
└─ tables/<table>.table.ts       one Drizzle table per document, flat: the database is shared
```

The suffix of a file says what it contains (ADR 0020): `.workflow.ts`, `.event.ts`, `.table.ts`. The
index of elements reads it. Each module keeps its workflows in `workflows/` and its events in `events/`
(ADR 0020, revised on 22 November 2026).

**What only one application uses stays in that application; what several use goes in the package of its
module** (`@repo/orders`, `@repo/orders-shipping` for a submodule, `@repo/shared` for the root). An event
is used by the application of its module, and by those with a workflow that it starts, that emits it or
waits for it; a block, by the application of its module and by those that call it. The tables all stay in
`packages/db`. Each module declares to the engine of its application its own events, and those of the
modules of other applications that its workflows emit, wait for or are started by: `createEngine` refuses
a workflow whose application does not declare the event that starts it.

**Each application has its engine, which only takes the runs of its workflows**, woken through its own
queue (`wf-wake-<id>`). The slug of a workflow is unique in the project: the engine knows the runs of its
application by their slug and their version. An event goes from one application to another through the
database: the dispatcher that handles it creates the runs of all the applications, wakes its own, and the
catch-up of the others wakes theirs (within a second). The migrations are applied as one application at a
time starts, under a Postgres lock. The tests of the applications run one after the other: they share the
test database.

**Workflows are Nest classes.** Each one is decorated with `@Workflow({ slug, trigger, input })` and
implements `run(input)`, its code, whose steps are `@Step` methods; its module declares it in its
`providers`, and it can receive services by injection (`@Inject`). As it starts, the engine discovers the
`@Workflow` classes of the modules the application imports, and the events they declare with
`WorkflowsModule.forFeature({ events })`: there is no list to keep. A controller runs a workflow with
`this.workflows.run(CreateOrderWorkflow, body)`. The events stay constants (`defineEvent`), one file each.

The decorator also says what the workflow does seen from outside, for the admin API
(`GET /admin/v1/app`): its documentation (`description`, the Markdown of the definition), the module that
holds it (`module`, nothing at the root), the route of its HTTP trigger (`route`), the events its steps
emit (`emits`) and those they wait for (`waits`), at any depth, each once. The engine does not receive
them: its trigger and its code stay what they are. `identity.ts`, written for each application, says its
`id`, the port of its document and the modules it serves (`root` for the main application).

Some names are taken. A module is not called `admin`, `app`, `database`, `env`, `health`, `logger` or
`valkey` at the root (`app.module.ts` already imports these modules), nor `workflows`, `events` or
`blocks` at any level. Two modules that would give the same class (`shop-items` and `shop/items`) are
refused, as are a shared module whose package would have the name of a package of the project (`db`,
`queue`, `workflow`…) and an application with the name of the project. A workflow does not answer a route
of the base: `GET /health`, `/docs`, `/docs-json` or `/docs-yaml`, whatever the case and a trailing slash
(another method on these paths is accepted), nor any route under `/admin`, whatever its method: it is the
admin API of each API, described in the README of its model. An HTTP workflow does not have the name of a
method of the base either (`check-health` would give `checkHealth`, already the operation of `/health`;
`admin-list-runs` or `admin-test-start-run` would give those of the admin API and its test mode). These
refusals come together, each with its document; those of the shared packages come once the others are gone.

## Regenerate: the three-way merge

Users may change the generated code: the next generation keeps their changes. For each file, it compares
three versions: the base (what the previous generation wrote, kept by the platform in `generation.json`),
the file as the project left it, and the new generation. It is the merge of
`git merge-file`.

| The project…                                                 | The generation…        | Result                                       |
| ------------------------------------------------------------ | ---------------------- | -------------------------------------------- |
| did not touch the file                                       | changes it             | New version                                  |
| changed it                                                   | does not change it     | Nothing moves                                |
| changed it                                                   | changes it elsewhere   | Both changes                                 |
| changed it                                                   | changes the same lines | Conflict markers, file reported              |
| deleted it                                                   | does not change it     | It stays deleted                             |
| deleted it                                                   | changes it             | It stays deleted, and this is reported       |
| did not touch the file                                       | no longer writes it    | Deleted: a removed workflow leaves nothing   |
| changed it                                                   | no longer writes it    | Kept, and reported                           |
| has a file written by hand at the same path                  | writes a new one       | Merged as two additions: conflict reported   |
| has a folder where the generation has a file, or the reverse | writes there           | Nothing is overwritten, and this is reported |

What the generation never wrote (the blocks, the tests written by hand) is not touched. The command lists
what needs a look and exits with an error; `generation.json` moves forward all the same: the project has
the result, markers included, and the next generation starts from this one. It is written at once (a
renamed `.next`): an interrupted generation leaves the previous one whole. A file the generation could not
write, because the project has a folder in its place or a file in the place of its folder, keeps its
previous base, or none: a new file is written by the next generation once the place is free, and a file the
project replaced stays removed (reported if the generation changes it). A project folder that is missing or
empty receives everything, as at the first generation; the versions of the workflows stay, for the runs in
progress. The fixes of the base, such as a change of the engine, arrive the same way.

## Update the tool's code in a project

A project made in the tool has no JSON definition: its repository is the reference (ADR 0019).
`toolFiles(title, applications, options, pieces)` gives all the files the tool writes for it today, its
starter monorepo and each of its applications with its port, for the pieces the project has: an update
brings no other. The API compares them with the last commit of the tool
in the repository, and opens a merge request (ADR 0030). What changes in `base/` therefore reaches existing
projects: a file moved or renamed here is a file deleted and another added there, where what the developer
had changed in it becomes a conflict.

## How a definition becomes code

The code is ordinary (ADR 0023): each step that has an effect is a `@Step` method of the class, which
`run(input)` calls; the rest of the engine is imported from `@repo/workflow`.

```mermaid
flowchart LR
  D["A step of the JSON"] --> Q{"Where?"}
  Q -->|"in a transaction"| T["A statement of the transaction's method"]
  Q -->|"elsewhere"| S["A @Step method, named by its id"]
  S --> O["attempts, backoff, onFailure, undo, transactional"]
```

- **A method takes what it uses from the code of `run`**: the input, the value of earlier steps, the item
  of a loop. Its arguments are typed: `Input`, `StepOutput<CheckoutWorkflow, "reserve">` for what a step
  returned.
- **A `transaction` is a `@Step({ transactional: true })` method.** What it writes is returned for the
  next steps. **A write on its own** (`db.insert`, `db.update`, `db.delete`) is one too: it goes with the record of its
  step, only once.
- **The database of the steps is `WORKFLOW_DB`**, injected: in a transactional step, it is the transaction
  of the step.
- **An `undo` is a method `<id>Undo`**, named by `@Step({ undo })`: it receives what the step returned,
  then what it took, and its steps are methods, under `undo:<key of the step>`.
- **A loop takes its items from a method `<id>Items`**, which types its item; each turn has its `group`,
  named `<id>[<index>]`, when its steps record something. A loop whose steps do not read the item names it
  `_<as>`.
- **A `try` is an ordinary `try`, in a `group` with its id**: a `rollback` in its `catch` undoes the steps
  it attempted.
- **In a durable workflow, an expression that decides an `if` or a loop is recorded**: a small step
  `step(id, …)` for an `if`, the method `<id>Items` for a loop. On replay, it keeps its value.
- **What may be `null` is read with `?.`**: a `db.get` without `or_fail`, an expired `wait_for`, a step
  skipped with `null`, and what a skipped transaction would have written, which is `null`.
- **A reference becomes an access:** under the first segment, an index (`0`, `12`) reads an item of an
  array, and any other key, even one that starts with a digit (`3ds`, `01`), a property:
  `label.body.3ds.0` gives `label.body["3ds"][0]`.
- **A condition on `null` becomes `isNull` or `isNotNull`**: `{ "col": null }` and
  `{ "col": { "ne": null } }`, because `= NULL` and `<> NULL` are never true in SQL.
- **The names the generator chooses have a capital letter** (`productsTable`, `Input`, `labelUndo`,
  `roundsItems`): the `id`s of the steps and the loop variables, in snake_case, cannot hide them. The names
  without a capital that it imports, receives or gives to the class (`input`, `z`, `eq`, `sql`, `step`,
  `sleep`, `emit`, `group`, `rollback`, `run`, `db`…) are refused by the validation as the name of a step or
  of a loop variable.

**The journal shows what each step works on** (`steps.input`): what its method takes, with the keys that
name a secret hidden (`token`, `password`, `secret`, `apiKey`, `authorization`, `cookie`), and an address
without its query, its fragment or its credentials. The `headers` of a call are written in its method: the
journal does not show them.

An input comes from the path if its name is in it (`/orders/:id`), otherwise from the body (`POST`, `PUT`,
`PATCH`) or the query (`GET`, `DELETE`), where numbers and booleans are converted. In a response, an optional
field (an optional column or input, a field that is `null` by default, an output that a `code` step may
leave out) may be `null` or absent: a request that leaves out an optional input that the response returns
gets a valid response, not a 500.

A route without a parameter answers before a route with one that could take it (`/orders/latest` before
`/orders/:id`, `/health` before `/:slug`), whatever the order of the workflows and the modules: each
application is created with `routeResolutionStrategy: "specificity"` (`APP_OPTIONS`, in `app.setup.ts` of
the base).

## The versions

At each generation, each workflow is compared with that of the previous one.

| Change                                                                                        | Result                                                                     |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Add a step at the end, change a duration, values, `retry`…                                    | Same version: a run in progress can go on                                  |
| Remove, move or replace a step; change its `op`, `table`, `block` or `event`                  | New version, the old one stays in the code                                 |
| Add a step inside a block                                                                     | New version: on replay, it would go before the next ones                   |
| Change the condition of an `if` or the items of a loop, except from one expression to another | New version: on replay, the run would take another branch                  |
| Remove a workflow, then create it again with the same `id`                                    | New version, after the last one: the database has the runs of the old ones |
| Read after a transaction a value it did not return                                            | New version: its runs in progress did not keep it                          |
| Change the trigger of a durable workflow, even to HTTP                                        | New version: its runs in progress keep the old one                         |
| A workflow that was HTTP at the previous generation, even if now durable                      | Never a version: no run lasts                                              |
| Event: anything other than adding an optional field, even removed then put back               | Refused                                                                    |
| Remove an event, a block or a table that an old version uses                                  | Refused, on the removed document: the old version would no longer compile  |

An event removed from the definition stays in `generation.json` forever, in its last shape: what was
emitted may still wait in the database of the deployed project. Put back with the same `id`, even several
generations later, it only returns in a shape that can read what was emitted (the same, or with more
optional fields); any other shape is refused.

The old version stays in the same module, as a class apart: `FulfillOrderWorkflowV1`, in
`fulfill-order.v1.ts`. A workflow whose `id` ends like it (`fulfill-order-v1`) keeps its own class,
`FulfillOrderV1Workflow`.

## Check the generated code

```bash
pnpm --filter @repo/generator check-project [--keep]
```

Generates the whole monorepo of the boutique and the definitions of `fixtures/operations` (one document per
element) in `../neithly-studio-check-project`, with a second API (`fixtures/shipping.json`) that serves
`orders/shipping`, then starts it as its user would: `pnpm install`, `pnpm bootstrap`, and the full check
with the tests of the engine, `fixtures/boutique.test.ts` and `fixtures/shipping.test.ts`. It generates
three times, as a user who regenerates: first with the old version of `job-versioned`
(`fixtures/job-versioned.before.json`); then, after changes by hand, with the version that breaks, and the
merge must keep them without a conflict; last from the same definition, which must change nothing. It then
adds what users write by hand: the block `fixtures/send-invoice.ts` in `packages/billing`, which `blocks`
must find with its module and describe as the definition does, and the tests. The tool then adds an extension
that sends an event (`fixtures/witness-events`, ADR 0097), and a workflow of the project starts on it. The
extension has workflows of its own, in both applications: once built, `src/check-restarts.ts` kills them
during a step, then during a sleep, and the run has to go on where it was; a time has to start one run, not two.

Before that, it checks the small projects in `../neithly-studio-check-small`: the core alone, then the core with the
database and one table, then an API alone. To this one it adds an extension that hooks into it
(`fixtures/witness`, ADR 0076) as the tool would, checks the project again, and removes it.

The project has its own containers, on ports 55432 and 56379: the infrastructure of the platform keeps
running. It takes a few minutes; the CI runs it on each pull request that changes the generator, the
definition, the extensions or the contract of the admin API. The folder is deleted at
the end, except with `--keep` or after a failure; the next command started from the same checkout deletes it
anyway.

Only one check runs at a time on the machine, whatever the checkout: a lock in the temporary folder
(`neithly-studio-check-project-boutique.lock`), taken over if its process is dead. It refuses, without touching
anything, if Docker does not respond or if the containers of the Docker project `boutique` belong to another
checkout: run it there, or `docker compose -p boutique down -v`.

## Custom blocks

```bash
pnpm --filter @repo/generator blocks <folder of the project> <folder of the definition>
```

Imports each `.ts` file of the `blocks/` folders of the applications and of the packages of shared modules,
except their tests (`*.test.ts`), and writes `blocks/<id>.json`, with the module of its folder (or of its
package): the editor builds its form without running the code of the project. The input is described as a step
gives it: a field with a default value is not required. A date is described as a `date-time` string; what JSON
Schema cannot say (a `bigint`), as any value. The same `id` in two folders is refused before any import: the
command names the folders and exits with an error without writing anything. The version of a document goes up
when the name, the input or the output of the block changes. The project must be installed (`pnpm install`): a
block imports `zod` and `@repo/workflow/runtime` from the project.

## Limits

- An old version stays in the code forever: removing it once no run uses it any more (`draining`, `retired`)
  requires reading the database of the deployed project.
- Removing a column that an old version writes or filters on, or changing the inputs of a block it calls, is
  not refused: the error only appears at the `typecheck` of the project. Only removing an event, a block or a
  table is.
- The automatic events of the tables (`orders.created`…) are not generated.
- An expression that is not TypeScript stops the generation, at formatting, with the generated file it is in;
  a type error appears at the `typecheck` of the project, in the generated code.
- A block written by hand does not move by itself: when a second application calls it, move it to the package
  of its module.
- The test database of a developer keeps the runs that one application creates for another: they run during the
  next tests of the latter.

## The files

| File in `src/`     | Role                                                           |
| ------------------ | -------------------------------------------------------------- |
| `generate.ts`      | The whole: validates, compares, lists the files                |
| `layout.ts`        | Where each thing goes, and the names already taken             |
| `monorepo.ts`      | The base, and the model copied for each app                    |
| `assembly.ts`      | The modules, `app.module.ts`, `schema.ts`…                     |
| `workflow.ts`      | The `@Workflow` class of a workflow, or of an old version kept |
| `controller.ts`    | The controller of a module, and the file of an event           |
| `fields.ts`        | The Drizzle tables and the Zod schemas                         |
| `source.ts`        | The values of the definition written as code, and the imports  |
| `names.ts`         | The names of variables, classes and files                      |
| `compare.ts`       | What breaks the runs in progress                               |
| `read.ts`          | The reading of the documents                                   |
| `project.ts`       | The three-way merge into a project, and the formatting         |
| `blocks.ts`        | The custom blocks: their folders, their files, their document  |
| `check-project.ts` | The check in a real project                                    |
| `pieces.ts`        | The core and the pieces of a project: paths, shares, needs     |
| `cli.ts`           | The commands                                                   |
| `loader.ts`        | The imports without an extension, for the commands             |
