import {
  createEvent,
  createFunction,
  createTable,
  createWorkflow,
  NEW_COLUMN_TYPES,
  NEW_FIELD_TYPES,
  NEW_ROUTE_ACCESSES,
  NEW_ROUTE_METHODS,
} from "@repo/element-index";
import WORDS from "@repo/element-index/words.json" with { type: "json" };

/** A workflow written by hand with the conventions below; the tests read it with the checks of the editor. */
export const EXAMPLE_WORKFLOW = `import { Inject } from "@nestjs/common";
import { type Db, ordersTable } from "@repo/db";
import { emit, sleep, Step, waitFor, WorkflowError } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";
import { eq } from "drizzle-orm";
import type { z } from "zod";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { orderShippedEvent } from "#src/orders/events/order-shipped.event";
import { Workflow, type WorkflowRun } from "#src/workflows/workflow.decorator";
import { WORKFLOW_DB } from "#src/workflows/workflows.module";

type Input = z.output<typeof orderPaidEvent.schema>;

@Workflow({
  slug: "ship-order",
  name: "Ship order",
  version: 1,
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
  emits: ["order.shipped"],
})
export class ShipOrderWorkflow implements WorkflowRun<Input> {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: Input) {
    // Everything with an effect, or that changes between two runs, is a step.
    const label = await this.label(input.order_id);
    await sleep("2h", { key: "pickupWindow" });
    const delivered = await waitFor(orderShippedEvent, {
      match: { order_id: input.order_id },
      timeout: "10d",
    });
    if (delivered === null) throw new WorkflowError(504, "Never delivered");
    await this.complete(input.order_id, label.body.id);
  }

  @Step({ attempts: 3, backoff: "10s" })
  async label(orderId: string) {
    return httpRequest({
      method: "POST",
      url: "https://carrier.example/labels",
      body: { order: orderId },
    });
  }

  @Step({ transactional: true })
  async complete(orderId: string, label: string) {
    await this.db.update(ordersTable).set({ status: "shipped", label }).where(eq(ordersTable.id, orderId));
    await emit(orderShippedEvent, { order_id: orderId });
  }
}
`;

const MODULE = `import { Module } from "@nestjs/common";

@Module({
  providers: [],
})
export class OrdersModule {}
`;

const files = (creation: { files: { path: string; text: string }[] } | { refused: string }) => {
  if ("refused" in creation) throw new Error(creation.refused);
  return creation.files;
};

const fence = (path: string, text: string) => `\`${path}\`\n\n\`\`\`ts\n${text.trimEnd()}\n\`\`\``;

/** What the generators write, taken from the generators themselves so that it cannot drift. */
function generated() {
  const module = { path: "apps/api/src/orders/orders.module.ts", text: MODULE };
  const workflow = files(
    createWorkflow(
      {
        folder: "apps/api/src/orders",
        slug: "ship-order",
        name: "Ship order",
        trigger: { type: "http", method: "POST", path: "/orders/:id/ship" },
      },
      module,
      {
        path: "apps/api/src/orders/orders.controller.ts",
        className: "OrdersController",
        listed: false,
        text: undefined,
      },
    ),
  );
  const event = files(
    createEvent(
      {
        folder: "apps/api/src/orders",
        name: "order.shipped",
        fields: [{ name: "order_id", type: "uuid" }],
      },
      module,
    ),
  );
  const fn = files(
    createFunction({ folder: "apps/api/src/orders", slug: "send-reminders" }, module),
  );
  const table = files(
    createTable(
      { name: "shipments", columns: [{ name: "carrier", type: "string" }] },
      { path: "packages/db/src/schema.ts", text: `export * from "@repo/workflow/tables";\n` },
    ),
  );
  const first = (list: { path: string; text: string }[]) => list[0]!;
  return { workflow: first(workflow), event: first(event), fn: first(fn), table: first(table) };
}

/** The rules the editor's checks enforce, in the sentences it shows (English, with `<name>` for a value). */
function checks() {
  const sentences = (node: unknown): string[] =>
    typeof node === "string"
      ? [node]
      : node && typeof node === "object"
        ? Object.values(node).flatMap(sentences)
        : [];
  return sentences((WORDS as { problem?: unknown }).problem)
    .map((sentence) => `- ${sentence.replaceAll(/\{\{(\w+)\}\}/g, "<$1>")}`)
    .join("\n");
}

/**
 * The guide the assistant reads to build an app (ADR 0050), served as the MCP resource
 * `neithly-studio://guide/build-an-app` and by the tool `get_guide`, for the clients that do not show
 * resources. What can be generated is: the examples are what the generators of the editor write,
 * the lists of types are those of the generators, the rules are the sentences of the checks.
 */
export function buildGuide() {
  const made = generated();
  return `# Building an app with Neithly Studio

You work on a **project**: a git repository with applications in \`apps/<application>/src\`, tables in
\`packages/db/src/tables\`, and the workflows, events and functions of each application. Every
write you make is a **draft** of a **branch**; nothing is live until you commit, and the project's
environments run committed code. The editor's own checks read every file you write.

## The loop

0. For a new project: \`create_project\` with every API it needs (it brings the database and the engine).
1. \`list_projects\`, then \`list_branches\`. Work on a branch of your own: \`create_branch\` from the
   default branch (name it \`mcp/<topic>\`). A branch an environment runs as protected refuses writes.
2. \`read_index\` shows what the project holds: workflows (with their steps), events, functions, tables,
   routes, and the **problems** of the code. \`list_files\`, \`list_directory\` and \`read_file\` read the code.
3. Make elements with \`create_table\`, \`create_event\`, \`create_function\`, \`create_workflow\`, and \`create_module\` for a folder of its own (\`create_workflows\` for several at once): they write
   the file and everything that must list it (module, controller, schema) as the editor does. Do not
   write these boilerplate files by hand.
4. Fill the steps of a workflow, or change any file, with \`write_file\` (the whole text of the file).
   TypeScript is formatted for you. **Read the \`problems\` of the answer and fix them** by writing the file
   again: they are the exact messages of the editor.
5. \`commit_changes\` (the drafts of the branch, with a conventional message such as \`feat: add the
   shipments table\`). Committing a table also writes its migration.
6. \`read_index\` again: its problems must be empty or understood. \`compare_branches\`, then
   \`merge_branches\` into the branch the owner names. Dev runs the branch its environment follows (\`branch\`
   in \`list_projects\`, \`dev\` unless changed): merge there to try your work.
7. \`get_dev\` says what Dev runs and why an application stopped; \`deploy_dev\` deploys it again.
   \`call_route\` and \`send_event\` try the code on Dev, \`read_rows\` shows what it wrote;
   \`list_runs\`, \`get_run\`, \`read_logs\` tell how it ran.

## Files and names

- A file's suffix says what it is: \`*.workflow.ts\`, \`*.event.ts\`, \`*.function.ts\`, \`*.table.ts\`,
  \`*.module.ts\`. Imports use \`#src/<path under src>\` with no extension, and \`@repo/db\`,
  \`@repo/workflow\`, \`@repo/workflow/runtime\` for the rest.
- A workflow: one class decorated with \`@Workflow({...})\`, whose \`run(input)\` is ordinary code and whose
  \`@Step()\` methods are the steps. Its class is listed in \`providers\` of a module; its HTTP route is a
  method of the controller of that module (the generator writes both).
  One started on a schedule (\`cron\` trigger) has no route and its \`input\` stays empty.
- Names: slugs and branches use lowercase words and dashes; events are \`words.separated.by.dots\`; tables
  and columns are \`snake_case\`.

## Modules

Nest loads only what a module imports. The elements made by \`create_*\` go in the nearest
\`*.module.ts\` above their folder. A module you write yourself runs only once another module lists
its class in \`imports\`, up to \`apps/<application>/src/app.module.ts\`; \`read_index\` warns about the
ones nothing imports.

## What a route takes and gives

The input of an HTTP workflow is the \`z.object\` exported above its class: the body for POST, PUT and
PATCH, the query for the other methods, and the parameters of the path as fields of it. Fill that
object with the fields the route takes. The route runs the workflow within the request: what \`run\`
returns is the answer, \`throw new WorkflowError(404, "message")\` answers that status, and \`sleep\` and
\`waitFor\` are refused (use an event trigger for work that waits).

## Who may call a route

Every HTTP workflow is created with an \`access\`, which you choose: \`key\` (the API key of the
application: the console proposes it, and it writes \`@ForKey()\` on the route), \`user\` (a signed-in user
of the app, \`@ForUser()\`, optionally with roles) or \`public\` (anyone, no key at all). A route with no
\`@ForKey()\` or \`@ForUser()\` is public. Take \`key\` unless the route is meant for anyone on the internet
(a sign-up form, a public catalogue). \`call_route\` always adds the key of the application itself, so a
public route works through it exactly like a protected one: do not take its success for proof that the
route is closed. \`read_index\` gives the \`access\` of each HTTP workflow, and \`commit_changes\` warns when a controller
leaves a route public that was guarded: a route taken out of \`@ForKey()\` by hand is open to anyone.
When the project has the Permissions extension, the roles a route may name are those of its rules file
(\`packages/neithly-com--permissions/data/permissions.json\`), not \`ROLES\`: the project check says a route that
asks for a role the file lacks. Never give a role to a person or change the rights from here.

## Two requests at once

A workflow that reads a value, decides, then writes (a limit of three loans per member, the last copy
of a book) lets two simultaneous requests both pass. Put the whole read and write in a \`transaction\`
that begins by taking its turn on the value that decides (it is the console's « Wait for its turn » block):

\`\`\`ts
import { lock, transaction, Workflow, WorkflowError } from "@repo/workflow";

// in run(input):
await transaction("borrow", async () => {
  await lock("members", input.member_id); // one request at a time for this member
  const open = await this.countOpenLoans(input.member_id);
  if (open >= 3) throw new WorkflowError(409, "Already has 3 books");
  await this.insertLoan(input);
});
\`\`\`

\`lock(scope, value)\` names what the value is of (\`members\`) and is shared by every workflow that locks
the same kind of value. A request that waits over 10 seconds is refused with a 409.

## A route or a workflow

A **simple route** answers with its own code, in the controller of its module: it lists, reads, adds,
changes or deletes a row of a table, or calls a function. Make one with \`edit_route\` (\`new-route\`
with \`does\`, \`crud\` for the five routes of a table), document it for Swagger (\`document\`,
\`document-input\`, \`document-response\`) and give it blocks (\`add-block\`). Use a **workflow**
(\`create_workflow\` with an HTTP trigger) as soon as the work has several steps that must not be done
twice, a pause or a wait, retries, or a history of runs to read. A route that starts as a read and grows
steps becomes a workflow: write the workflow, and have the route run it.

## Constraints of a table

\`create_table\` writes the columns (\`optional\`, \`default\`, \`unique\`, relations) and, with
\`indexes\`, a uniqueness or an index over several columns. On a table that exists, use
\`edit_table\`.

## A migration Dev refuses

Giving a table with rows a required column with no default (or making a column required, changing its
type, adding a unique constraint) makes the migration fail on Dev: Dev keeps its previous version and
its data and stays blocked, and each new commit stays behind the failing migration. Prevent it: write the
column optional, or with a default, from the start; \`write_file\`, \`edit_table\` and \`commit_changes\` list such a change
in \`migrationWarnings\` as soon as the table is written (they stop nothing); \`merge_branches\` warns of such a migration and refuses
it until \`acceptMigrationWarnings\` is given. If Dev is already blocked, make the way out in the console,
on the page « Fix the migration » of the Dev environment (it undoes the change to the table, or gives a
value to the rows), or edit the failing \`migration.sql\` yourself with \`write_file\` (add the default or a
backfill), commit and merge again. A second change to the table does not unblock Dev: the first
migration still fails.

## Checking the work

\`write_file\` and \`read_index\` read each file as the editor does: they check neither the types nor the
imports. \`write_file\` with \`check: true\`, or \`run_checks\` (\`drafts: true\` before a commit) does, as a job: call \`get_job\` until it has
ended, and fix what a failed step wrote. Then deploy and try the routes.

## What the generators write

Generated by the same functions the editor's "new element" windows call. **Start from these.**

${fence(made.workflow.path, made.workflow.text)}

${fence(made.event.path, made.event.text)}

${fence(made.fn.path, made.fn.text)}

${fence(made.table.path, made.table.text)}

Column types of \`create_table\`: ${NEW_COLUMN_TYPES.join(", ")}.
Field types of an event: ${Object.keys(NEW_FIELD_TYPES).join(", ")}.
HTTP methods of a workflow route: ${NEW_ROUTE_METHODS.join(", ")}; access: ${NEW_ROUTE_ACCESSES.join(", ")} (\`key\` asks the API key of the application, \`user\` a signed-in user, whom the workflow reads as \`currentUser\`).

## Writing a workflow

${fence("apps/api/src/orders/ship-order.workflow.ts", EXAMPLE_WORKFLOW)}

The rules, which the checks enforce:

1. **Every effect goes in a step.** After a crash \`run\` is replayed from its start; only steps are
   recorded and not done again. Reading the clock (\`Date.now()\`, \`new Date()\`), drawing a random number,
   calling a service or the database all belong in a \`@Step\` method.
2. **A step may run twice** (the process can stop after the effect and before the record): give a service
   the idempotency key (\`stepInfo().idempotencyKey\`), or make a step that only writes the project's own
   database \`@Step({ transactional: true })\`.
3. **One step at a time**, always with \`await\`; no \`Promise.all\` of steps.
4. A step's settings: \`attempts\` (default 1), \`backoff\` (delay before the second attempt, doubling),
   \`transactional\`, \`onFailure: { action: "skip", value }\`, \`undo: "<method>"\` (the method that undoes it).
5. Pauses and waits cost no process: \`sleep("2h", { key })\`, \`waitFor(event, { match, timeout, key })\` (\`timeout\`
   required; it returns \`null\` when it ran out). Durations are \`500ms\`, \`5s\`, \`10m\`, \`2h\`, \`7d\`.
6. \`emit(event, content)\` emits an event: list it in \`emits\`; \`waits\` lists the events it waits for.
   \`group(name, fn)\` and \`rollback()\` undo the completed steps of a group (or of the run).
   \`transaction(name, async () => { … })\` runs its steps in one database transaction: if one fails, nothing
   they wrote or emitted is kept. It holds no pause, wait, launch, rollback or other transaction.
7. Refuse a request with \`throw new WorkflowError(404, "message")\`.
8. Two runs that read a row, decide, then write it can decide on the same value: set the workflow to run
   one at a time (the checks warn about it).
9. **Versions**: a durable run keeps the code it started with. Adding a step at the end is safe; removing
   or moving a step makes a new version, and the commit keeps the old code beside the workflow
   (\`<workflow>.v<N>.workflow.ts\`). Do not delete those files while runs use them.

## What the checks say

The \`problems\` returned by \`write_file\` and \`read_index\` use these sentences (\`<name>\` is the value found):

${checks()}
`;
}
