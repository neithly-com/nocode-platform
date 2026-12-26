# @repo/workflow

This package runs **durable workflows**: sequences of steps that survive crashes and restarts. If a
worker dies in the middle of a workflow, another one resumes where it stopped, without doing again
what is already finished.

It runs only on Node.

## Example

This workflow prints a label, waits an hour, then waits up to 7 days for the order to be delivered.
Its code is ordinary: the step is a `@Step` method, and the rest of the engine is imported.

```ts
import { defineEvent, defineWorkflow, sleep, Step, stepInfo, waitFor } from "@repo/workflow";

const orderPaid = defineEvent("order.paid", z.object({ orderId: z.int() }));
const orderDelivered = defineEvent("order.delivered", z.object({ orderId: z.int() }));

class ShipOrder {
  async run(input: z.output<typeof orderPaid.schema>) {
    await this.label(input.orderId);
    await sleep("1h", { key: "coolDown" });
    return waitFor(orderDelivered, { match: { orderId: input.orderId }, timeout: "7d" });
  }

  @Step({ attempts: 3, backoff: "1s" })
  async label(orderId: number) {
    return print(orderId, stepInfo().idempotencyKey);
  }
}

const shipOrder = defineWorkflow({
  slug: "ship-order",
  trigger: { type: "event", event: orderPaid.name },
  input: orderPaid.schema,
  // The engine gives its context first: the code of the class does without it.
  run: (_ctx, input) => new ShipOrder().run(input),
});

const engine = createEngine({
  db, // createDb of @repo/db
  connection, // createConnection of @repo/queue
  workflows: [shipOrder],
  events: [orderPaid, orderDelivered],
});
await engine.sync();
await engine.start();
```

```mermaid
flowchart LR
  A(["Event order.paid"]) --> B["Print the label<br/>3 attempts at most"]
  B --> C["Pause for an hour"]
  C --> D{"Delivered<br/>within 7 days?"}
  D -- yes --> E(["Returns the content of the event"])
  D -- no --> F(["Returns null"])
```

To start a workflow by hand: `engine.trigger("ship-order", input)`. To emit an event from the
application: `engine.emit("order.paid", { orderId: 1 })`.

To shut down, call `engine.stop()`, then close `db` and `connection` yourself.

## Write a workflow

`run(input)` is ordinary code, with its `if`s, its loops and its `try`s. What has an effect goes in a
step, which the engine records: on replay, a finished step returns its result without running again.

| Primitive                                 | Effect                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- |
| `@Step(settings)`                         | The method is a step, under its name                                                     |
| `step(key, fn, settings)`                 | A small step written in place: `step("now", () => new Date())`                           |
| `sleep(duration, { key })`                | Pauses the run without holding a worker, under the key `sleep`                           |
| `waitFor(event, { match, timeout, key })` | Waits for an event, under the key `wait:<event>` (dots as `_`); typed by its definition  |
| `emit(event, content)`                    | Emits an event: with the step it is in, or on its own, once                              |
| `launch(slug, input)`                     | Starts a run of another workflow, whatever starts it, and goes on; once per replay       |
| `group(name, fn)`                         | Puts the keys of what it contains under its name, and limits what `rollback` undoes      |
| `transaction(name, fn)`                   | Its steps write together, or not at all; the keys of what it contains are under its name |
| `rollback({ scope })`                     | In a `catch`: undoes the steps of the nearest `group`, or of the run                     |
| `stepInfo()`                              | In a step: its idempotency key and the number of the attempt                             |
| `@WorkflowFunction({ slug })`             | A class shared by workflows: its steps are under its slug                                |
| `stepAwareDb(db)`                         | The database that writes in the transaction of the current transactional step            |

Durations are written `300ms`, `5s`, `10m`, `2h` or `7d`, and go up to `36500d` (a hundred years):
Postgres cannot add much more to a date. The delay between two attempts, which doubles each time,
stops there too.

Settings of `@Step`:

- `attempts`: the number of attempts, 1 by default.
- `backoff`: the delay before the second attempt, 1 s by default. It doubles at each later attempt.
- `transactional`: runs the step in a transaction (see rule 3).
- `onFailure`: what to do once every attempt has failed. By default the error goes up into the
  workflow; `{ action: "skip", value }` continues with `value`.
- `undo`: the name of the method that undoes it, called with the result of the step, then its
  arguments.
- `key`: the key of the step, its name by default; a function of the arguments gives one per call.
- `input`: what the journal shows of what it works on (`steps.input`). By default, its arguments,
  with the keys that name a secret hidden (`token`, `password`, `secret`, `apiKey`, `authorization`,
  `cookie`), and an address without its query, its fragment or its credentials; a function of the
  arguments chooses, `false` shows nothing. The engine only displays it: if the function fails, or if
  the result is too large, the step continues. What is shown stays in the database.

`step` takes `attempts`, `backoff`, `transactional` and `onFailure`; a step that can be undone is a
`@Step` method, with `undo`.

Settings of `waitFor`:

- `timeout`: the longest wait, required.
- `match`: what the content of the event must contain, for example `{ orderId: 1 }`. Each value of
  `match` must be defined, at any depth: otherwise the run fails, because a key set to `undefined`
  would let any content through.
- `key`: its key, `wait:<event>` (dots as `_`) by default.

Outside a run, or called from a step, a `@Step` method is an ordinary method: test it as one.

## In the Nest API

Each application connects its engine in `apps/<id>/src/workflows`: it starts it after the migrations
and stops it cleanly. There, a workflow is a class decorated with `@Workflow`, which its module
declares in its `providers`, and a module declares its events with
`WorkflowsModule.forFeature({ events })`. The engine discovers them as it starts. A controller runs a
workflow within the request with the `Workflows` service: `this.workflows.run(MyWorkflow, input)`.

The class implements `run(input)`, its code, whose steps are `@Step` methods. It receives what it
needs by injection, including `WORKFLOW_DB`: `stepAwareDb(db)`, the database that follows the current
step.

```ts
@Workflow({
  slug: "ship-order",
  trigger: { type: "event", event: orderPaid.name },
  input: orderPaid.schema,
})
export class ShipOrderWorkflow implements WorkflowRun<z.output<typeof orderPaid.schema>> {
  constructor(
    @Inject(Carrier) private readonly carrier: Carrier,
    @Inject(WORKFLOW_DB) private readonly db: Db,
  ) {}

  async run(input: z.output<typeof orderPaid.schema>) {
    const label = await this.label(input.orderId);
    await this.shipped(input.orderId, label.tracking);
  }

  @Step({ attempts: 3 })
  async label(orderId: number) {
    return this.carrier.label(orderId, stepInfo().idempotencyKey);
  }

  @Step({ transactional: true })
  async shipped(orderId: number, tracking: string) {
    await this.db.update(orders).set({ tracking }).where(eq(orders.id, orderId));
  }
}
```

The same workflow can run in two ways:

|                       | Durable (`engine.trigger`, an event) | In the request (`workflows.run`, `engine.runSync`) |
| --------------------- | ------------------------------------ | -------------------------------------------------- |
| Recorded in `wf`      | Yes, each step                       | No                                                 |
| If the process dies   | The run resumes                      | It stops there, and an `undo` in progress is lost  |
| `sleep` and `waitFor` | Yes                                  | Refused: a request cannot wait                     |
| Result                | In the run                           | Returned to the caller                             |

```ts
@Post("orders")
createOrder(@Body({ schema: createOrderInput }) body: CreateOrderInput) {
  return this.workflows.run(CreateOrderWorkflow, body);
}
```

To refuse a request, throw `new WorkflowError(404, "Unknown product")`: the API answers with that
status and that message.

An extension that must run a workflow of the project inside its own transaction (the « New person »
workflow of a sign-in) calls `engine.callWorkflow(slug, input, { tx })`. The workflow runs
in the request, over the transaction `tx`: the rows it writes commit or roll back with the
extension's, its `transaction` blocks are savepoints, and a block that fails is undone alone. Nothing
is recorded in `wf`, so the input (a sign-up) is kept nowhere, and a field the workflow does not
declare is refused with a 422. The whole call is a savepoint of `tx`: if it fails, none of its writes
remain, even when the extension catches the error. A workflow that runs `oneAtATime` is refused: its
turn would end before the caller commits. Its counters are written without waiting, on the pool of the engine, so that callers holding a
connection each cannot hang it (#1966): a failed call is counted a moment after it throws.

A request that may be sent twice (a double click, a client that retries) carries an
`Idempotency-Key` header: the same key with the same input, from the same sender, gives the answer
of the first request and runs nothing again (`engine.runSync(workflow, input, { idempotencyKey })`).
If the process dies while the workflow runs, the next request with the key runs it again, once the
lease of the key is over (15 seconds). What a `transaction` block wrote cannot be written twice: the
key is marked in the transaction of the block, so a call cut before the commit left nothing and runs
again, and a call cut after it is refused with a 409 that says its data was written and its answer
lost. The same goes for a call that fails after its block committed. **Outside of a `transaction`
block, the risk exists**: what the first call wrote or sent before it was cut is done again,
a lone `transactional: true` step included. Put the writes that must not be doubled in one block.

The key is kept 24 hours. A refusal the workflow decided is kept with it; a failure, or a refusal
that says « not now » (408, 425, 429, a request that waited too long for its turn), frees the key.
The same key with other data is a 422, and a request that finds its key still running waits up to
10 seconds, then gets a 409.

A client makes the key when the user starts an action (a click, a form sent), not at each call: two
clicks on the same action share it, and so do the retries of the network. It keeps the key while the
call runs and a few seconds after its answer, and disables the button meanwhile. A new action, or
other data, gets a new key.

A key does not cover two people who act on the same row, each with a key of their own. For that,
make the write itself conditional, so that the second one changes nothing:

```ts
import { and, eq } from "drizzle-orm";

// In a step of the workflow, where the database handle is `this.db`:
@Step({ transactional: true })
async finish(id: string) {
  const changed = await this.db
    .update(sites)
    .set({ status: "done" })
    .where(and(eq(sites.id, id), eq(sites.status, "in-progress")))
    .returning({ id: sites.id });
  if (changed.length === 0) throw new WorkflowError(409, "Already done");
}
```

The 409 is a refusal the workflow decided, so it is kept with the key like any other decided refusal.

To add a row that must exist only once (one account per email), make that column unique: the database refuses the second. Do not do it for a rule of quantity, such as a capacity: read the row it depends on again with a lock (`.for("update")` on the select) in the step that writes, so that the second run waits.

Settings of `@Workflow`, besides its trigger and its input:

- `version`: raise it when a change would break the runs in progress.
- `rollbackOnFailure`: `false` so that a failed run undoes nothing.
- `oneAtATime`: a single run at a time, see [the example](#run-one-at-a-time).

## How long runs are kept

A run that has been over for 90 days is deleted with its steps, and so are the events and the
problems of calls of that age: what they received and gave may hold personal data. The catch-up role
does it every hour. `retentionDays` changes the duration, `0` keeps everything; a generated API reads
it from `RUN_RETENTION_DAYS`. A run that is not over is never deleted, nor an event sent since the
oldest of them started, or since a failed run still kept, which can be retried. Apps that share a database should say the same duration: the shortest one
holds. The statistics go no further back than the runs kept.

## Several applications

The applications of the project share the database, and each one creates its engine with its name
(`app: "shipping"`). Its runs wake up through its own queue (`wf-wake-shipping`), and its engine only
takes the runs of its workflows: an application never runs the code of another.

An event emitted by one application starts the workflows subscribed to it in the others, and unblocks
their waits. The dispatcher that delivers it, whatever its application, creates all the runs and wakes
its own; the catch-up task of the others wakes theirs within a second. Each application declares the
events it emits, waits for, or that start its workflows, even those of another. The slug of a workflow
is unique in the whole project: the engine knows the runs of its application by their slug and their
version. Nothing wakes a run whose version no application has the code of any more: it does not take
the place of the others in the catch-up.

## Examples

### Retry a step that fails

```ts
@Step({ attempts: 3, backoff: "1s" })
async charge(amount: number) {
  return bank.charge(amount, stepInfo().idempotencyKey);
}
```

```mermaid
flowchart LR
  E1["Attempt 1"] -- failure --> W1["Waits 1 s"] --> E2["Attempt 2"] -- failure --> W2["Waits 2 s"] --> E3["Attempt 3"]
  E1 -- success --> S(["Next step"])
  E2 -- success --> S
  E3 -- success --> S
  E3 -- failure --> F(["The error goes up into the workflow"])
```

No worker is held during the wait. After the last failure, the workflow can catch the error with
`try`/`catch`; otherwise, the run fails.

### Wait for an event

```ts
// In the workflow
const delivery = await waitFor(orderDelivered, {
  match: { orderId: input.orderId },
  timeout: "7d",
});
if (delivery === null) {
  await this.alert(input.orderId);
}

// Elsewhere, in the application
await engine.emit("order.delivered", { orderId: 42 });
```

```mermaid
sequenceDiagram
  participant W as Worker
  participant P as Postgres
  participant D as Dispatcher
  participant A as Application
  W->>P: Records the wait and gives the run back
  Note over W: Nothing left in memory
  A->>P: engine.emit("order.delivered")
  P-->>D: Signals a new event
  D->>P: Unblocks the wait
  D->>W: Wakes the run, through Valkey
  W->>P: Takes the run again
  Note over W: waitFor returns the content of the event
```

### Repeat a step in a loop

One `group` per turn puts the keys of that turn under its name.

```ts
for (const [index, user] of input.users.entries()) {
  await group(`notify[${index}]`, () => this.sendMail(user));
}
```

After a crash in the third turn, the first two are not done again:

```mermaid
flowchart LR
  A["notify[0].sendMail<br/>already done"] --> B["notify[1].sendMail<br/>already done"] --> C["notify[2].sendMail<br/>resumes here"]
```

Without `group`, a key that comes back is numbered (`sendMail`, `sendMail#2`): the journal says less
clearly which turn it was.

### Write to the database only once

```ts
// this.db is stepAwareDb(db): the database that follows the current step.
@Step({ transactional: true })
async recordPayment(orderId: number) {
  await this.db.insert(payments).values({ orderId });
  await emit(paymentRecorded, { orderId });
}
```

```mermaid
flowchart LR
  subgraph T["A single transaction"]
    A["Database write"] --> B["Event emitted"] --> C["Result of the step"]
  end
  T --> D{"Committed?"}
  D -- yes --> E(["Everything is recorded"])
  D -- no --> F(["Nothing is recorded,<br/>the step starts again"])
```

In a transactional step, `stepAwareDb(db)` writes in the transaction of the step, with its emitted
events; elsewhere, it is the database itself.

To write several steps together, put them in a block:

```ts
await transaction("validate", async () => {
  await this.validateInvoice(input.invoiceId);
  await this.closeSite(input.siteId);
  await emit(invoiceValidated, { invoiceId: input.invoiceId });
});
```

- Its steps, their rows in the journal and its emissions commit at its end. If one fails, none is
  kept, and the failure goes up from the block: put a `try` around it to handle it.
- Each step is still a step: on replay it gives back its recorded result. A step whose failure is
  caught inside the block is undone alone, and the block goes on.
- A step is tried once in it, whatever its `attempts`: another attempt would keep the transaction
  open. Cut before its end, the block starts again from its beginning.
- A block Postgres refuses because of another transaction runs again as a whole (see [A conflict
  between transactions](#a-conflict-between-transactions)).
- It refuses `sleep`, `waitFor`, `launch`, `rollback` and another `transaction`.
- Await each step in it. One left running when the block ends, or started beside the block, fails the
  run, and nothing of the block is kept.
- A retry of the run does a block that failed again as a whole. A failure caught in a block that
  committed stays as it is.
- Return what the code after it needs. A variable set inside it is lost if the block fails and the
  run is replayed.

It holds a connection and the rows it changed until its end: keep HTTP calls out of it.

### Run one at a time

A workflow that reads ("is this equipment free?"), decides, then writes goes wrong when two runs do it
together: both find it free. A transaction does not change that, since both read before the other has
written.

```ts
@Workflow({
  slug: "book-equipment",
  trigger: { type: "http" },
  input: z.object({ equipmentId: z.string(), from: z.iso.date(), to: z.iso.date() }),
  oneAtATime: "equipmentId",
})
```

- `"equipmentId"`, or `"order.id"` for a field inside another: one run at a time for each value of
  that input field. `true`: one run at a time for the whole workflow.
- A run keeps its turn until it ends, its pauses (`sleep`) and its waits (`waitFor`) included. The
  next ones go in the order they were created.
- The runs whose input does not have the field also go one after the other.
- The queue belongs to one workflow: two workflows that write to the same table do not wait for each
  other.
- In a request, the call waits for its turn. After 30 seconds it is refused with a 409, which says to
  try again in a moment.

A constraint of the table (`unique`) is still safer when it is enough to state the rule.

## Start on a schedule

```ts
trigger: { type: "cron", schedule: "0 6 * * *", timezone: "Europe/Paris" },
input: z.object({}),
```

`schedule` is a cron expression of five fields; `timezone` is `UTC` when left out. The run is given
`{}`, so the input must accept it: the engine refuses to be made otherwise, as with a time zone it
does not know. A `cron` trigger without a `schedule` starts only by hand, and the worker says so in
its log.

The worker of the app keeps one BullMQ job scheduler per scheduled workflow in Valkey, checks them
against the code every 30 s, and each occurrence starts one durable run.

- **No process ran when its time came**: one run when a worker is back, not one per time missed.
- **The run before is not over**: the next starts all the same, unless the workflow runs one at a
  time.
- **The workflow is disabled**: its times pass without a run.
- **A start that fails** (Postgres away): tried 11 times over about a quarter of an hour, then
  dropped.
- **An expression BullMQ cannot read**: a warning names the workflow, which is no longer
  scheduled; the others are.

## What stops a workflow that would never end

Two limits, far above a normal use. A workflow that needs more says so in its settings
(`maxSteps`, `maxEventChain`).

- **10 000 steps in one run** (`maxSteps`), sleeps, waits, blocks, and the emissions and launches
  outside of a step included. Past it, the run fails with `StepLimitReached`, whatever its code
  catches. What it wrote stays written, but for the transaction block it is in; the `undo` of its
  steps run.
- **20 links in a chain** (`maxEventChain`): a run emits an event that starts a run, or launches a
  workflow, whose run does the same. The emission or `launch` that would start the next one fails
  with `EventChainTooLong`, which names the workflows of the chain, and is not tried again. An event
  that starts nothing is not counted. A route called over HTTP starts a chain of its own.

A loop with no step in it at all is not stopped: nothing of the engine runs in it.

## Handle failures

Everything is optional. Without any setting, a failed step stops the run, and nothing is undone.

`onFailure` and `undo` do not answer the same question: `onFailure` says what to do with the step that
just failed, `undo` says how to undo a step that succeeded.

### Skip a step that fails

```ts
@Step({ attempts: 3, onFailure: { action: "skip", value: null } })
async mail(user: User) {
  return sendMail(user);
}
```

After its attempts, the step takes the status `skipped` and the workflow continues with `null`.

### Undo what succeeded

```ts
@Step({ undo: "refund" })
async charge(amount: number) {
  return bank.charge(amount, stepInfo().idempotencyKey);
}

// Called with what charge returned, then its arguments.
@Step({ attempts: 5 })
async refund(charge: Charge) {
  return bank.refund(charge.id, stepInfo().idempotencyKey);
}
```

```mermaid
flowchart LR
  A["charge<br/>succeeds"] --> B["stock<br/>succeeds"] --> C["ship<br/>fails"]
  C --> D["Undoes stock"] --> E["Undoes charge"] --> F(["The run fails"])
```

- Only finished steps are undone, from the latest to the oldest.
- A crash undoes nothing: the run simply resumes.
- An `undo` that fails does not stop the next ones. It stays visible in the journal, under the key
  `undo:<key of the step>`.
- An `undo` may run several times: its effect must be idempotent.
- The method of an `undo` can also be an ordinary method that calls steps.
- The steps of an `undo` are never undone: an `undo` given to one of them does not run.
- With `rollbackOnFailure: false` in `defineWorkflow`, a failed run undoes nothing.

### Choose what to do with `try`, `catch` and `finally`

```ts
await group("shipping", async () => {
  try {
    await this.reserve(order);
    await this.ship(order);
  } catch {
    await rollback();
    await emit(shippingFailed, { orderId: order.id });
  } finally {
    await this.report(order);
  }
});
```

```mermaid
flowchart TD
  S["try"] -- succeeds --> F["finally"]
  S -- fails --> C["catch"]
  C --> F
  F --> N(["Rest of the workflow"])
```

- They are the `try`, `catch` and `finally` of JavaScript. If `catch` catches the failure, the run
  continues and nothing is undone automatically.
- `finally` never runs on a pause or a crash. It runs before the automatic rollback of the run. If it
  fails, its error replaces the previous one.
- `rollback()` undoes the steps of the nearest `group`, here `shipping.reserve` and `shipping.ship`;
  `rollback({ scope: "run" })` undoes those of the whole run. It is only used in a `catch`.
- A `return` in the function of a `group` gives its value to the `group`: the run continues after it.

## A conflict between transactions

Two transactions that lock the same rows in opposite orders end with one refused by Postgres (a
deadlock, or a serialization failure). A transactional step or a `transaction` block that ends so
is rolled back whole, then runs again by itself, five times at most, after a short wait drawn at
random. It does not count as an attempt of the step.

It does not run again once it sent a request with `fetch` or `node:http`, `httpRequest` included:
the other service would get it twice. A call of another kind (SMTP, a socket) is not seen: keep it
out of a transaction. What the function changes in memory is changed again.

## The rules to follow

1. **Every effect goes in a step.** Each time it resumes, `run` starts from the beginning. The finished
   steps return their saved result, but the code outside steps runs again. An external call, a write,
   a date or a random number must therefore be in a step: a `@Step` method, or
   `step("now", () => new Date())`.
2. **A key that comes back in the same place is numbered**: `log`, `log#2`. In a loop, one `group` per
   turn gives clearer keys. A key made from the arguments is not numbered, and must be unique:
   otherwise, the run fails.
3. **A step may run several times**, if a crash comes just after its effect.
   - For an external service, pass it `stepInfo().idempotencyKey`, which stays the same at each
     attempt; `httpRequest` does it by itself.
     A call `httpRequest` makes is tried again after a 5xx, a network failure, a time out, 408, 409,
     425 or 429; another 4xx fails the step at once, whatever its `attempts`.
   - For a database write, use `transactional: true` and write with `stepAwareDb(db)`: the write and
     the record of the step go together, so only once.
4. **One step at a time.** A step called without `await`, or in a `Promise.all`, fails the run.
5. **No `step`, `sleep`, `waitFor`, `group` or `rollback` in a step.** An error of the engine fails the
   run, even when caught: a duplicate key, a step in a step, two steps at once.
6. **No state on `this`**: one workflow class serves all its runs.
7. **`try`, `catch` and `finally` are those of JavaScript.** A pause goes through neither `catch` nor
   `finally`: `finally` runs only at the real end of the block.
8. **Declare each event** in `events`. Otherwise the run fails when it reaches that call; for the event
   that starts a workflow, `createEngine` refuses it.
9. **A step returns simple values**: JSON, `Date`, `BigInt` or `undefined`, 256 KiB at most by default.

`waitFor` also sees the events that arrived since the start of the run, even before it reached the
wait. An event unblocks only one wait per run.

## How it works

Postgres keeps all the state. Valkey (through BullMQ) only wakes the workers: if it is emptied, nothing
is lost.

```mermaid
flowchart TD
  App["Application"] -- "starts a run, emits an event" --> PG[("Postgres<br/>all the state")]
  Dispatcher["Dispatcher"] -- "delivers the events" --> PG
  CatchUp["Catch-up task"] -- "looks for what must go on" --> PG
  Dispatcher -- "wake-up" --> V[("Valkey<br/>only the wake-ups")]
  CatchUp -- "wake-up" --> V
  V -- "wake-up" --> Worker["Worker"]
  Worker -- "reads and records each step" --> PG
```

`engine.start()` starts three roles. Each can run alone, and several processes can run them at the same
time.

- **The worker** runs the workflows. It takes a run for a limited time (a _lease_) and extends it as
  long as it works. If it dies, the lease expires and another worker takes the run. After three cuts in
  a row with nothing recorded between them, the step it was cut in fails, or the run if it was outside
  of a step: a step that freezes the application would freeze it again at each start. A process that
  stops when asked to (`engine.stop()`) is not counted.
- **The dispatcher** delivers the emitted events: it creates the subscribed runs and unblocks the
  waits.
- **The catch-up task** checks in Postgres every second what must go on among the runs of its
  application: finished pauses, expired timeouts, dead workers, lost wake-ups. When a wake-up could
  not be sent, the dispatcher sends no more until its next pass: their runs stay due in Postgres, and
  the catch-up wakes them.

A `oneAtATime` workflow takes its turn before its first step, in `wf.turns`: one row per value, in the
name of the run that has it. A run whose turn it is not goes back to `pending`, with no wake-up: the one
that finishes wakes the next, and the catch-up does it instead if it could not. A request, which has no
run, holds its turn for a time that it extends: if its process dies, the next one goes at most 15
seconds later.

Delays and leases follow only the clock of Postgres, never that of the worker. A wake-up carries the
time at which Postgres made the run due: if that clock then goes back, as that of a virtual machine set
right by its host (under Docker Desktop for instance), the worker still takes the run, without waiting
for the catch-up. Likewise, what arrived "since the start of the run" for `waitFor` is judged by the
order in which Postgres recorded the events, not by their time.

The code of a workflow finds its run through an `AsyncLocalStorage`: the runner sets it around `run`,
and each primitive goes through it to the context of the engine, `ctx`, which records the steps. A
pause (`sleep`, or a `waitFor` that waits) is a promise that never resolves: the runner gives the run
back, and will take it from the beginning when it wakes up.

This is what happens when a worker dies:

```mermaid
sequenceDiagram
  participant A as Worker A
  participant P as Postgres
  participant B as Worker B
  A->>P: Takes the run, with a lease
  A->>P: Records the result of step 1
  Note over A: Crash during step 2
  Note over P: The lease expires
  B->>P: Takes the run again
  P-->>B: Returns the result of step 1
  Note over B: Step 1 is not done again
  B->>P: Records the result of step 2
```

## Where to find what

| File in `src/`       | Role                                                       |
| -------------------- | ---------------------------------------------------------- |
| `engine.ts`          | `createEngine`, the entry point                            |
| `steps.ts`           | `@Step` and the imported primitives                        |
| `current.ts`         | The current run, in an `AsyncLocalStorage`                 |
| `context.ts`         | The context of the engine, `ctx`, which the primitives use |
| `sync-context.ts`    | The `ctx` of a workflow run within a request               |
| `errors.ts`          | `WorkflowError`, a refusal with a status                   |
| `call-problems.ts`   | Why a call run within a request was refused or failed      |
| `registry.ts`        | `defineWorkflow` and `defineEvent`                         |
| `runner.ts`          | The execution and the replay of a run                      |
| `store.ts`           | All the SQL queries                                        |
| `turns.ts`           | The turn of a run, when its workflow runs one at a time    |
| `dispatcher.ts`      | The delivery of events                                     |
| `wake.ts`            | The BullMQ wake-up queue, one per application              |
| `runtime.ts`         | The blocks, the HTTP calls, the responses                  |
| `admin.ts`           | The reads of the admin API                                 |
| `background-loop.ts` | The tasks that run in the background                       |
| `codec.ts`           | The conversion of values for the database                  |
| `duration.ts`        | The conversion of durations                                |
| `faults.ts`          | The failures the tests simulate                            |
| `tables/`            | The Postgres tables, in the schema `wf`                    |

The tables are imported from `@repo/workflow/tables`. Their migrations are in
`packages/db/migrations`.

`admin.ts` (`@repo/workflow/admin`) holds the reads of the admin API: `createAdmin(db, { app })` gives
the workflows and their runs by status, the last failure of each, the runs in pages, a run and its
steps, a step and its values, and the state of the engine, with the late wake-ups of each workflow;
`meta` says which application (`app.id`) answers. It reads only what the engine writes, on its indexes,
and returns the values in plain JSON (`readable`: a date in ISO, a `bigint` in digits), never in the
encoding of a replay. The failures of the last 24 hours are counted at the time of the failure
(`finished_at`), on a partial index of the failed runs alone: a run that slept for days began long
before. The last failure is read at the end of the same index. The late wake-ups per workflow are
counted on the partial index of wake-ups, without a limit: a client divides them among the
applications, and the parts must add up to the total. The runs of all workflows are read in pages on
the index (`created_at desc`, `id desc`), which gives their order and where the next page starts.

`runtime.ts` (`@repo/workflow/runtime`) holds what the workflows and the blocks use: `defineBlock` for a
custom block, `httpRequest` for the call of a step (with its idempotency key), `shownUrl` for the URL of
a call in the journal, without its query, `toResponse` for a JSON response.

- A successful call without a body returns `null`.
- A refused call fails with its status and the start of what the service answered, its first 500
  characters: the response is read only that far, then dropped, which frees its connection. A response
  of several megabytes, or without an end, does not stay in memory, and the call fails as soon as those
  characters have arrived. A response cut on the way shows all that arrived. The read also stops at
  2,004 bytes, enough for 501 characters of one code point each: a script whose characters take several
  (Devanagari, composed emoji) shows fewer.
- A successful call is read up to 8 MiB: beyond that, the read stops, the connection is freed and the
  call fails (`answered 200 with more than 8388608 bytes`); a larger announced length
  (`content-length`) fails it without reading anything, unless the response is compressed. A successful
  response cut on the way fails the call.

An app bundled by Rspack must also declare the external dependencies of this package.
