# 0097. Events and workflows brought by an extension

Date: 26 December 2026. Status: accepted, step 1 (events) built (#1938), steps 2 and 3 not yet
(#1939, #1940; task #1856, feature #1849).

The owner approved the writing on the author's side on 25 December 2026, and the diagram below on
26 December 2026. This record lifts the refusal of the
`workflow` operation in ADR 0076, plans `workflow.events@1`, which that record left for later, and
completes ADR 0022 (versions of a workflow) and ADR 0096 (short writing of extensions).

## Context

An extension brings routes, nodes, tables and hooks. It cannot bring an event nor a workflow: the
plan has a `workflow` operation, but no application has a point that takes it, so the install is
refused (`missingHookPoints`). An extension such as Stripe needs both: a call of Stripe becomes an
event that the workflows of the project can start on, and the extension may have a workflow of its own.

The writing was approved on 25 December 2026 and does not change here:

```ts
// src/payment-received.event.ts
import { event } from "@neithly-com/sdk";
import { z } from "zod";

export default event("Payment received", { orderId: z.string(), amount: z.number() });
```

```ts
// src/thank-customer.workflow.ts
import { workflow } from "@neithly-com/sdk";

import paymentReceived from "./payment-received.event";
import { sendReceipt } from "./send-receipt";

export default workflow(
  "Thank the customer",
  { on: paymentReceived },
  async ({ input, step, sleep }) => {
    await step("Send the receipt", () => sendReceipt(input.orderId), { attempts: 3 });
    await sleep("7d");
  },
);
```

A route or a node sends it with `await emit(paymentReceived, body)`. A workflow at a fixed time says
`every: "day at 8:00"` in place of `on`.

Three things are open: what the engine knows these by, since the names above are only displayed; how
they reach the engine of a project; and what happens to the runs under way when the extension is
updated.

## Decision

### The engine of the project runs them

There is no second engine. An event and a workflow of an extension become a `defineEvent` and a
workflow of the engine of the generated project (ADR 0016), beside its own. Resuming after a restart,
retries, the limits (ADR 0082), the retention (ADR 0085), the admin API and the switch that turns a
workflow off then apply to them with no code of their own.

### Names: the file for the engine, the text for people

| Thing    | Known by the engine as          | Comes from                                      |
| -------- | ------------------------------- | ----------------------------------------------- |
| Event    | `acme--stripe.payment-received` | the key of the extension, then that of its file |
| Workflow | `acme--stripe--thank-customer`  | the same                                        |
| Step     | `send-the-receipt`              | its displayed name, or `key` when it has one    |

- **An event and a workflow are named by their file**, as a node is (ADR 0068): the displayed text
  can change at any time. The key of the extension holds its owner (ADR 0051), so the extension of
  another author never takes over the runs of this one. `build` refuses two files of one name, and a
  name that is not made of lowercase words and dashes.
- **A step has no file.** Its key is made from its displayed name, which is a plain string in the
  code. To change the text later, the author keeps the key beside it:

  ```ts
  await step("Email the receipt", () => sendReceipt(input.orderId), {
    key: "send-the-receipt",
    attempts: 3,
  });
  ```

  `check` compares each workflow with the last version published. When a key is gone and another
  has come in its place, it says so and gives the `key` to paste. An author who does not listen puts no
  run in danger: the change is then a breaking one, and the old code is kept (below).

- `build` refuses a step whose name is not a plain string, and two different names that make one
  key. The same step met again in a loop is numbered by the engine, as today (`send-the-receipt#2`).

### Two hook points, and what the plan says

`workflow.events@1` takes the new operation `event`, and `workflow.definitions@1` takes `workflow`. The
kind `nestjs` declares both, with what they need of the project, which a kind alone cannot tell: the
socket reads whether the application has the engine, and whether that engine knows schedules when a
workflow has `every` (`servesSchedules`). Otherwise the install is refused, and says to add the engine or to update
the code of the tool.

```json
{ "op": "event", "file": "src/payment-received.event.ts", "label": "Payment received" }
{ "op": "workflow", "file": "src/thank-customer.workflow.ts", "label": "Thank the customer",
  "on": "payment-received" }
```

- A scheduled one has `every` and `timezone` in place of `on`. The preview can then say what starts by itself
  before anything is installed, and the manifest lists both in `permissions.events` and
  `permissions.workflows`.
- `*.event.ts` leaves the `workflow` operation, and `*.function.ts` with it: a function is free code.
- `engines` must name the first version of the tool that has these points.

### A workflow of the project called by an extension

Settled on 26 December 2026 with ADR 0100 (the people of the project), which is the first to need it: Basic
Auth and GitHub Auth run the workflow « New person » of the project, in the request and in their own
transaction (`engine.callWorkflow(slug, input, { tx })`), and wait for its answer.

```mermaid
flowchart LR
  subgraph before["BEFORE"]
    direction LR
    b1["Extension"] -->|"emits an event"| b2["Workflows of the project<br/>start later, apart"]
  end
  subgraph after["AFTER"]
    direction LR
    a1["Extension, in its transaction"] ==>|"calls by slug,<br/>waits for the answer"| a2["Workflow of the project,<br/>in the same transaction"]
    a2 ==>|"its answer"| a1
  end
  before ~~~ after
```

- **A new operation `call`**, `{ "op": "call", "workflow": "new-person" }`, announced by `permissions.workflows` and
  taken by the point `workflow.call@1`, first in the tool version 2026.12.27, so that an older tool does not offer the extension.
- **The lock** records it in `calls` and goes to version 8, which a tool from before refuses rather than drop.
- **The same refusal as events**: an application with no engine, or whose engine does not have `callWorkflow` yet
  (the code of the tool is older), is refused at the add, and the message says to add the engine or to update the
  code of the tool. An API with no engine keeps Basic Auth 1.
- **The engine side** refuses a field the workflow does not declare, a workflow that runs one at a time, `sleep`
  and `waitFor`; it runs the call in a savepoint, and writes nothing in `wf`.

### How they reach the engine

The tool writes them in `src/extensions.ts` of the application, the file it owns whole:

- **One module per extension**, named after it, holds its workflows, each made into a class with the
  `@Workflow` of the application, and its events, given to `WorkflowsModule.forFeature`. The engine
  finds them there as it finds those of the project.
- **`app.module.ts` and the engine do not change**, in new projects or existing ones:
  `ExtensionsModule.forRoot(EXTENSIONS, …)` receives them in the list it has already.
- What binds them is an entry of its own of the runtime, `./workflow`. As built, it imports nothing of the
  engine: `src/extensions.ts` hands it `WorkflowsModule`, `ENGINE` and `emit`. It is then copied in every project
  and compiles in those without the engine, where the first design had it left out of them.
- **One constant per event** is exported for the code of the project:
  `import { stripePaymentReceivedEvent } from "#src/extensions"`. A workflow of the project starts on it as
  on its own events (`event: stripePaymentReceivedEvent.name`, `input: stripePaymentReceivedEvent.schema`),
  or waits for it. The element index reads the event in the package of the extension, as it does a node,
  so the event is among the triggers in the editor, under the name of its extension.

`emit`, `on` and the constant all find the name of an event from the object the author exported. An
extension uses only its own events in this version. Those of another extension come with `public.ts`
(#1857), by the same means. It never names an event of the project, which it cannot know.

### What a handler is given

- **`emit`** in a step, or in a node called by a step, is recorded with that step. In a workflow outside
  of a step, it is done once. Anywhere else (a route), it returns once the event is
  recorded in Postgres, and throws if it could not be: the route then answers an error, and a caller
  such as Stripe calls again. It is not in one transaction with what the route wrote before, so an
  author sends the event last. **Each emission gives a run**: a call that Stripe sends again because
  the answer was late gives a second one. The guide shows how a first step records the id of the call in a
  table of the extension, with its own `idempotencyKey`, and stops when the id is there under
  another key. Under the same key, it is the step itself, started again after a cut: it goes on. A key on `emit`, which would
  cover the workflows of the project too, is #1883.
- **`step`** gives its function `idempotencyKey` and `attempt`, to pass to the service called.
- **`db`** in a workflow works inside a step only. Outside, it throws: that code runs again at each
  resume, and would write again.
- **`every`** is a closed list, typed: `"5 minutes"` (a divisor of 60), `"hour"`, `"day at 8:00"`,
  `"monday at 8:00"`, `"month on 1 at 8:00"`. It becomes the cron expression of ADR 0077. `timezone` is `UTC`
  when left out, and the preview shows it.

### Updating: a run ends with the code it started with

The rule of ADR 0022 holds, and **the tool sets the version, not the author**. The project is the
right place to decide: it may skip versions of the extension, and may have edited its files.

1. At an update, the tool compares each workflow of the branch as it is, edits of the person
   included, with the result of the three-way merge. The element index learns to read `workflow(…)` as it
   reads a class, and `compareVersions` then says what breaks a run: a step removed, moved or changed,
   a wait changed, a condition changed.
2. A compatible change, a displayed text included, keeps the version: the runs under way go on.
3. Otherwise the version goes up by one, and the old code stays in
   `packages/<key>/kept/thank-customer.v1/`: the workflow and the files of the package it
   imports, but its tables and events, which it goes on importing from the package. The number is in the lock, not in the code, so `keepVersion` gets a second form for it.
4. **In doubt, it is breaking**: when the tool cannot follow the code (`step` handed to another function), or
   when a file changed that the workflow uses outside of a step, since that code runs again at each resume.
5. A workflow that the new release no longer has, or whose file was renamed, is kept at its last version with
   nothing to start it: its runs end, and no new one is created.
6. The same comparison is made at the commit of a file edited by hand in the project, the resolution of a
   conflict left by the merge included: the version is decided on what is committed. The checks of the
   project make it too, for a commit made outside of the tool.

The element index reads no node nor workflow in `kept/`, so that they are not offered twice. It reads the events a
release dropped (below), to name the triggers that still use one, and the editor does not offer them.

**Tables are not kept twice.** Old code reads the current tables of the extension. When a release removes a
column that kept code reads, the type check of the branch fails before the merge, and the preview has
said which workflow is kept. The person waits for its runs to end, or cancels them, then removes the kept
code.

The lock file keeps, for each workflow, its version and the versions kept, and `src/extensions.ts`
gives them to the engine.

**An event never changes in a breaking way.** To compare two of them without running their code, the
file of an event says its whole content: `build` and the install refuse one that imports another file of the
package. The engine reads the content of an event again, with its
schema, each time a run it started resumes, in the workflows of the project too. So an optional field may be added,
and nothing else: a field removed, renamed, of another type or newly required is a new event, in a
new file. `check` refuses such a release against the last one published, and the tool refuses to install
it over the version of the project. An event the new release no longer has stays declared, its
file moved to `kept/`, as long as kept code or the code of the project names it, old versions of its
workflows included. The preview names the workflows of the project that start on it or wait for it.

### Removing

- The preview names the files of the project that use its events, as it does for its nodes: they no longer
  type check without it.
- Its runs that are not over become "blocked: version missing", as for any code that goes (ADR 0022).
  Nothing is deleted.
- **The lock keeps the last number of each workflow**, in a list of its own (`workflowVersions`), by the key of the
  extension, whether tables are kept or not, and when an update drops the workflow and its kept code is removed. The engine only ever raises the current version in the
  database: an extension added again at version 1 would have its new runs created at version 2, with no
  code to run them. Added again, it takes the next number. The blocked runs do not go on with it: they are
  cancelled, or go on if the commit of the removal is reverted, which brings back the code and its number.
- The lock takes a version of its own as long as it has an event, a workflow or such a number, so that an older tool
  refuses it rather than dropping them: `version: 6`, since #1852 takes 5 for the new writing.

### Several applications

An extension installed on two applications of a project has one workflow, which both can run, as two
processes of one application do. An event gives it one run, since a run is unique per emission and
workflow. A schedule must give one too: the key of an occurrence is made of the workflow and its time,
the same in both. A test will hold it.

## Rejected

- **A key written on every step**, `step("send-the-receipt", "Send the receipt", …)`: it changes the
  approved writing, for a case that most steps never meet.
- **The place of a step as its key**: adding a step above would give each one the result of another.
- **A file that records the keys**, written by `build`: it cannot tell a text that changed from a step
  replaced by another, and has to ask the author anyway.
- **The version written by the author**: forgotten once, it replays new code over old runs, and
  a mail or a payment may go twice.
- **Keeping only the old workflow file**, as for the workflows of a project: the functions it imports
  belong to a third party, and change with it in the same update.
- **An engine inside the SDK**: two journals, two screens, and guarantees to prove twice.
- **A list of its own given to `forRoot`**: every existing project would need its `app.module.ts` edited.

## Consequences

- Published extensions are untouched: none has an `event` or a `workflow` operation.
- `settings` are read again when a run resumes: a run may see a setting change between two steps.
- The content of an event is kept in the database for the duration of ADR 0085, personal data
  included. The guide for authors says to send an id rather than a whole record.
- Kept code takes room in the project until its runs are over. Removing it is suggested, never done
  alone, as ADR 0022 says.
- Not included: `waitFor` in an extension (#1881), a schedule the person changes after the install (#1882), a
  key on `emit` (#1883), starting on an event of another extension (#1857), running a workflow in `testExtension` (#1858).

## Steps

Each is a pull request, once #1851 and #1852 are in `dev`:

1. **Events**: the point, `emit` in routes and nodes, the constants, the triggers of the editor, and at an update the
   refusal of a breaking shape and the events kept.
2. **Reading and running workflows**: `on` and `every`, the keys of the steps, the preview (mockup first for its new
   lines). Tested in a generated project whose process is killed during a step and during a sleep. The tool does
   not declare `workflow.definitions@1` yet, so every install of one is still refused, a plan written by hand
   included.
3. **Updates and removals**: versions, kept code, `check` against the last version published, then the
   point is declared.

## Decision diagram

Approved by the owner on 26 December 2026.

```mermaid
flowchart TB
  classDef removed fill:#fde2e1,stroke:#c0392b,color:#1f2328
  classDef added fill:#dcf5e3,stroke:#1a7f37,color:#1f2328
  classDef same fill:#f3f4f6,stroke:#8c959f,color:#1f2328
  subgraph before["BEFORE"]
    direction LR
    b1["Stripe extension"]:::same -->|"routes, nodes, tables"| b2["The application"]:::same
    b1 -->|"event or workflow"| b3["Install refused"]:::removed
  end
  subgraph after["AFTER"]
    direction LR
    a1["Stripe extension"]:::same -->|"routes, nodes, tables"| a2["The application"]:::same
    a1 -->|"event<br/>Payment received"| a3["Among the triggers<br/>of the project"]:::added --> a2
    a1 -->|"workflow<br/>Thank the customer"| a4["In the same engine as<br/>the workflows of the project"]:::added --> a2
  end
  before ~~~ after
  style before fill:#ffffff,stroke:#8c959f
  style after fill:#ffffff,stroke:#8c959f
```

```mermaid
flowchart TB
  classDef auto fill:#ddf4ff,stroke:#0969da,color:#1f2328
  classDef you fill:#fff1c2,stroke:#9a6700,color:#1f2328
  classDef stop fill:#fde2e1,stroke:#c0392b,color:#1f2328
  subgraph run["WHILE THE APPLICATION RUNS"]
    direction LR
    r1["Stripe calls the route of the extension"]:::auto --> r2{"Is the event<br/>recorded?"}:::auto
    r2 -->|"no"| r3["The route answers an error:<br/>Stripe calls again"]:::stop
    r2 -->|"yes"| r4["The workflows on it start:<br/>the extension's and the project's"]:::auto
    r4 --> r5["Step Send the receipt,<br/>then a wait of 7 days"]:::auto
    r5 -->|"the application restarts"| r6["The workflow goes on from there,<br/>no finished step done again"]:::auto
  end
  subgraph update["WHEN THE EXTENSION IS UPDATED"]
    direction LR
    u1["The person updates it"]:::you --> u2{"Did the steps<br/>change?"}:::auto
    u2 -->|"no, or only the<br/>text displayed"| u3["The runs under way go on"]:::auto
    u2 -->|"yes"| u4["The old code is kept for them,<br/>new runs take the new code"]:::auto
  end
  run ~~~ update
  style run fill:#ffffff,stroke:#8c959f
  style update fill:#ffffff,stroke:#8c959f
```
