# @repo/extension-sdk

What an extension is written with (ADR 0051), and what runs it once installed in an application.

- `@repo/extension-sdk`: `defineExtension` (`extension.ts`, the only file required), `setting`,
  `target`, and one `define…()` per contribution, each in a file found by its suffix:
  `defineRoute` (`*.route.ts`), `defineProvider` (`*.provider.ts`), `defineNode` (`*.node.ts`),
  `defineTable` (`*.table.ts`), `defineHook` (`*.hook.ts`). Any other file is free code.
- `@repo/extension-sdk/nestjs`: `ExtensionsModule.forRoot(EXTENSIONS, { services })`, which the tool
  imports in the `app.module.ts` of an application when it installs a first extension there.

- `@repo/extension-sdk/workflow`: what gives the events and the workflows of an extension to the engine of the application
  (ADR 0097). The list the tool writes, `src/extensions.ts`, is the only one to import it, and hands it the
  parts of the engine: this package never depends on `@repo/workflow`, which a project may not have.
- `@repo/extension-sdk/reading`: what the text of a workflow means, the time of `every` and the key of a
  step, for the application that runs it and for the tool that only reads it.
- `@repo/extension-sdk/table`: `table` and `secret`, `users`, `tableType` and `column`, apart because they
  need Drizzle.
- `@repo/extension-sdk/table-types`: `linked` and `tableTypes`, what a project says of its tables with.

`src` has a folder per subject (`route`, `node`, `event`, `table`, `settings`, `provider`, `hook`, `check`,
`extension`), with the function an author calls beside what runs it, and `nestjs` for what mounts it all.

The short functions (ADR 0096) make the same objects as `define…()`: `route.post(…)`, `node(…)`,
`table(…)`, `toggle(…)`, `signIn(…)`, `roles(…)`, `hook.beforeRequest(…)`, `check(…)`. `fixtures/author` is an extension written with them: `typecheck` checks its
types, and `src/editor.test.ts` what the editor offers in it. `settings` is typed there by
`neithly.d.ts`, which an author writes once.

```ts
// src/login.route.ts
import { defineRoute } from "@repo/extension-sdk";
import { z } from "zod";

export default defineRoute({
  method: "POST",
  path: "/auth/login",
  summary: "Signs a user in",
  access: "public",
  input: { body: z.object({ email: z.email(), password: z.string().min(1) }) },
  rateLimit: { requests: 10, seconds: 60 },
  async handle({ body, services }) {
    // ...
    return { status: 200, body: { token: "..." } };
  },
});
```

A route says its whole contract, and the runtime (`src/route/run-route.ts`) keeps it whatever the framework:

| Field        | What the runtime does                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| `access`     | `public`; `key`, the `x-api-key` of the app (`API_KEY`); `user` or `{ role }`, asked of the auth providers |
| `input`      | `body`, `query`, `params`, `headers` validated by their Zod schema, a 400 that says where otherwise        |
| `rateLimit`  | Requests per window by caller address, a 429 with `retry-after` past it                                    |
| `enabled`    | Mounted only when the settings say so                                                                      |
| `middleware` | Run in order before the handler; each may answer itself                                                    |
| `output`     | The body of each answer by status: documentation and types                                                 |

An auth provider gives the `id` of the user, and a `name` to show if it has one. In an application with a
table of the people (`auth_users`, ADR 0069), the role of a user is the one that table holds, whatever
`roles` the provider gives, and a blocked person is refused.

The person can override the path, the access and the rate limit of a route after install
(`overrides`, by `METHOD /path`): the tool keeps them in `neithly-studio.extensions.json`, never in the files
of the extension, so an update keeps them.

A handler that throws answers a 500 that says nothing of its inside. The rate limit counts in the
process: an application on several instances counts on each.

## The tables of the project

An extension works on the tables the project has, whatever their columns are called (ADR 0100). It says
what it needs; whoever installs it says which columns those are:

```ts
import { column, table, users } from "@neithly-com/sdk/table";
import { boolean, text } from "drizzle-orm/pg-core";

export const people = users.with({
  email: column("E-mail", text(), { unique: true, ignoreCase: true }),
  blocked: column("Blocked account", boolean(), { optional: true }),
});

const person = await people.find(db, { email }); // person.id, person.name, person.email
export const passwords = table("passwords", { person: people.link().primaryKey() });
```

- `find` takes the id or one unique column. An empty value, two values or an optional column linked to
  nothing throws, as does a value two rows have: it never gives any row of the table. An id of the wrong
  form is that of nobody; writing one in a column that points at a row throws.
- `list` takes values and a limit, `update` an id and values, `has` says whether an optional column is
  linked. Reading a row while a required column is linked to nothing throws `NotLinked`. `people.columns.email` and `people.table` are for a query of your own.
- An id is a text, whatever its type is in the project, and a value may be `null`: a table that had rows has
  some with nothing in a new column. `name` may be several columns: it is only read.
- `link()` makes a column that points at the row, and goes with it. With `{ onDelete: "set null" }` the row
  of your table stays and points at nothing. Nothing else: an extension never stops the project from
  deleting a row of its own. A column emptied that way must stay optional: `extension check` refuses it with
  `notNull()` or in a primary key, where PostgreSQL would refuse to delete the person.
- Give the transaction in place of `db`, and all of it is in the transaction.

An extension brings a type of its own with `tableType("Groups", { unique: true, columns: { … } })`, for one
table of the project, or with `unique: false` for as many as it wants (`.tables()`). Two extensions may each
bring a type of the same name: they are two types, told apart by the extension. Each is alone in a file that
names it, `src/groups.type.ts`.

The tool reads what is asked without running it, so it is written there in full: a label as a string, a
column of Drizzle with nothing after it (`text()`, not `text().notNull()`), options that are `true`. It writes
the key of the extension after them as it installs.

Ask for a type before you make a table of your own. What the project may already hold, or wants to show
and edit (people, groups, products), is a type: the project keeps its table, or lets the tool create one.
Make a table with `table()` for what only your extension knows, such as a password or the state of a sync.

A test gives tables that stand for those of a project, by the names the extension asks with:

```ts
import { testTables } from "@neithly-com/sdk/table/testing";

testTables({ users: { table: clients, id: "id", columns: { email: "courriel" } } });
```

Who adds the extension chooses the table of each type and the column that answers each request, or has the tool make them. The answers are in `packages/db/src/table-types.ts` of the project. Removing the extension takes them out and leaves the columns; a table of yours that is kept gets a plain foreign key in place of `people.link()`.

## Roles and services between extensions

- `defineProvider({ kind: "roles", roleOf, roleRefOf?, setRole? })` (hook point `api.roles@1`) answers which role a person has; the Permissions extension is the one that does.
- `defineProvider({ kind: "service", name, build(context) })` (hook point `api.services@1`) lends the object it builds to the other extensions, under the key of its folder.
- `context.use("neithly-com--profiles")` reads a service. `undefined` means the extension is not installed; an extension that is installed and not in `requires` or `integrates`, or whose service failed, throws, so a failure never reads as "no limit". The application does not start while a service another extension declares cannot be built.
- `context.caller` is the person of the route that started the run (`id`, `role`), `undefined` for an event, a schedule or a resumed run. Never take the person from the input of a block.

## Calling a node

The list the tool writes in an application, `src/extensions.ts`, exports the nodes of each extension
as functions (`nodeCalls`), typed by their `defineNode` (ADR 0068). A step of a workflow calls one:

```ts
import { BasicAuth } from "#src/extensions";

const { hash } = await BasicAuth.hashPassword({ password: input.password });
```

The object is the name of the extension, the function that of the file of the node
(`hash-password.node.ts`). `runExtensionNode(extension, node, input)` runs the same by their names,
for the code written before.

The step has a form of the fields of `input`. `fields` gives them a name in the language of the reader;
without it, a field shows its own name. Its keys are those of the input, or it does not compile:

```ts
input: z.object({ password: z.string().min(10) }),
fields: { password: { label: { en: "Password", fr: "Mot de passe" } } },
```

A tool older than `fields` refuses it at the type check of the project: an extension that uses it says in its
`engines.neithly-studio` the first version of the tool that has it.

## Sending an event

`event(name, content)` in a `*.event.ts` file is an event of the extension, and the `emit` a handler is given
sends it to the engine of the application (ADR 0097), under the key of the extension and the name of
the file: `acme--stripe.payment-received`. Only its own events: `emit` throws on another one. A test
finds what was sent in the `emitted` of its context.

```ts
import paymentReceived from "./payment-received.event";

export default route.post("/webhook", { access: "public", body }, async ({ body, emit }) => {
  await emit(paymentReceived, body);
  return { received: true };
});
```

## Bringing a workflow

`workflow(name, { on }, handler)` in a `*.workflow.ts` file is a workflow of the extension, which the engine of
the application runs (ADR 0097): `run-workflow.ts` makes it a class with the `@Workflow` of the application, known as
`acme--stripe--thank-customer`. The tool refuses to install one yet: an update has to keep the code
of the runs under way first (#1940).

```ts
import paymentReceived from "./payment-received.event";

export default workflow(
  "Thank the customer",
  { on: paymentReceived },
  async ({ input, step, sleep }) => {
    await step("Send the receipt", () => sendReceipt(input.orderId), { attempts: 3 });
    await sleep("7d");
  },
);
```

- `{ every: "day at 8:00", timezone: "Europe/Paris" }` in place of `on` starts it at a time, in UTC without
  `timezone`. Also `"minute"`, `"15 minutes"` (a divisor of 60), `"hour"`, `"monday at 8:00"`, `"month on 1 at 8:00"`.
- A run goes on after a restart: its code runs again from the top, past the steps already done. So `db` works
  in a step only, and throws elsewhere.
- A step is known by a key made from its name. To change that name later, keep the former key beside it:
  `{ key: "send-the-receipt" }`. Two names that make one key are refused.
- The work of a step is given `idempotencyKey`, the same at each attempt, to pass to the service it calls.

## Hooking into the application

What no other contribution reaches goes through a hook point of the application, by its name and its
version (ADR 0076):

- `api.request@1` calls a function before each request, to a route of the application or of an
  extension. It answers in place of the route, or gives nothing and lets the request go on.
- `nestjs.imports@1` imports a NestJS module, whose guards, interceptors, middleware and start-up
  code then work for the whole application. Prefer `api.request@1` when it is enough: it says what
  the extension does, and knows no framework.

```ts
// src/maintenance.hook.ts
import { defineHook } from "@repo/extension-sdk";

export default defineHook({
  at: "api.request@1",
  run: ({ method }, { env }) =>
    env.MAINTENANCE_ON === "true" && method !== "GET"
      ? { status: 503, body: { message: "Back in a moment" } }
      : undefined,
});
```

```ts
// src/audit.hook.ts
import { defineHook } from "@repo/extension-sdk";

import { AuditModule } from "./audit.module";

export default defineHook({ at: "nestjs.imports@1", module: AuditModule });
```

- `at` is written as a string: `neithly-studio extension build` reads it without running the file.
- Extensions at one point come in the order of their keys (`owner--name`); `order: "first"` or
  `"last"` puts one before or after the others.
- The manifest names the point in `permissions.hooks`, and asks in `engines["neithly-studio"]` for a version of
  the tool that has it: `neithly-studio extension check` says which.
- A function at `api.request@1` is given the method, the path, the headers and the address of the
  caller, not the body, and the same `env`, `settings` and `services` as a route. When it throws, the
  request gets a 500 and the log names the extension.
- The path is the one the application finds the route by, without a slash at its end. Its case is that
  of the client, and a route answers whatever the case: compare it with `path.toLowerCase()`, or
  `/Orders` passes a hook that guards `/orders`.
- It never sees what the tool needs: the admin API (`/admin/v1`) and `GET /health`. While an extension
  is at this point, no other route of the application answers under `/admin/v1`. Nor does it see the
  documentation of the API (`/docs`, `/docs-json`), which is served before any of this.
- A module at `nestjs.imports@1` may import `@nestjs/common` and `@nestjs/core`, which the project gives it. It is not
  given the settings nor the services of a route: it reads its variables in `process.env`, and
  `include` picks another file by setting.

## Testing an extension

`@repo/extension-sdk/testing` calls a route, a provider or a hook at `api.request@1` (`callHook`) as an application would, with no server:
its input validated, its access asked, its middleware and rate limit run, with the variables, the
settings and the services the test gives.

```ts
import { callRoute, authenticate } from "@repo/extension-sdk/testing";

const answer = await callRoute(
  login,
  { body: { email: "ada@example.com", password: "correct horse battery" } },
  { env: { BASIC_AUTH_SECRET: "s".repeat(32) }, services: { db } },
);
// A route of access `user`: `{ user: { id: "u1" } }`, or the auth providers that tell who calls.
const user = await authenticate(basic, { authorization: `Bearer ${token}` }, { env });
```

To test the whole extension, with no project, `testExtension` finds its routes by their suffix as the
tool does (from the folder the tests run in, or `root`), and answers calls to them:

```ts
import { testExtension } from "@repo/extension-sdk/testing";

import extension from "./extension";

const app = await testExtension(extension, { services: { db }, settings: { tokenTtl: 60 } });
const answer = await app.post("/auth/login", { email: "ada@example.com", password: "wrong" });
// answer.status is 401. `app.as({ id: "u1", roles: ["admin"] }).get("/admin")` calls as that user.
```

The access, the rate limit (kept across the calls), the check of the input and of the output run as
in an application. A secret the tool generates is there with a fixed value, and a variable is read
from `env`. What the extension sends as events cannot be read yet (#1856).

A route its settings leave out answers 404. Pass the same `RateLimiter` to several calls to see
its rate limit at work.

- `@repo/extension-sdk/screens`: the screens of an extension written in TypeScript (`screen`, `data`,
  `grid`, `heatmap`, `section`, `columns`, `extend`) and built into the `*.screen.json` the tool reads.
  See `docs/dev/extension-screens.md`.
