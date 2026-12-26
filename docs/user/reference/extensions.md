# Extension SDK

What an extension is written with: `@neithly-com/sdk`, under the MIT license (`@repo/extension-sdk` is the same, by the name it has in a project). `extension.ts` is the only file required; each contribution is in a file found by the end of its name, exported by default.

## Contributions

| Function          | File            | Adds                                                                                                                                           |
| ----------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineExtension` | `extension.ts`  | The extension: `id`, `name`, `version`                                                                                                         |
| `defineRoute`     | `*.route.ts`    | A route                                                                                                                                        |
| `defineProvider`  | `*.provider.ts` | A way to sign users in (`kind: "auth"`), the role of a person (`kind: "roles"`), or a service lent to the other extensions (`kind: "service"`) |
| `defineNode`      | `*.node.ts`     | A node of the editor                                                                                                                           |
| `defineTable`     | `*.table.ts`    | A table                                                                                                                                        |
| `defineHook`      | `*.hook.ts`     | Code plugged into a hook point                                                                                                                 |
| `defineCheck`     | `*.check.ts`    | A check of the rules the extension keeps in the project, run with the checks of the project and shown with its problems                        |
| `privateColumn`   |                 | A column the console hides by default                                                                                                          |

## Settings asked at install

| Function                            | Asks for                                     |
| ----------------------------------- | -------------------------------------------- |
| `setting.boolean()`                 | Yes or no. May change which files are copied |
| `setting.choice([...])`             | One of a list. Same                          |
| `setting.string({ env })`           | A text, in the variable `env`                |
| `setting.number({ env })`           | A number, in the variable `env`              |
| `setting.secret({ env, generate })` | A secret, in the variable `env`              |

`target(kind)`, in `include`, copies files only into applications of that kind.

## Fields of a route

| Field        | Effect                                                  |
| ------------ | ------------------------------------------------------- |
| `method`     | `GET`, `POST`, `PUT`, `PATCH` or `DELETE`               |
| `path`       | The path, starting with `/`                             |
| `summary`    | One line, shown in the console and the OpenAPI document |
| `access`     | `public`, `key`, `user` or `{ role }`                   |
| `input`      | Zod schemas of `body`, `query`, `params`, `headers`     |
| `output`     | The body of each answer by status                       |
| `rateLimit`  | `{ requests, seconds }` by caller address, then a 429   |
| `enabled`    | Mounts the route only when the settings say so          |
| `middleware` | Run in order before `handle`                            |
| `handle`     | Answers `{ status, body, headers }`                     |

## Short functions

The same extension, in functions that say their name first and give the editor the types. They make what the functions above make, which still work.

> An extension that uses them needs `"engines": { "neithly-studio": ">=2026.12.26" }` in `extension.json`: an older Neithly Studio has none of them.

| Function                                          | Import from              | Same as                                                                             |
| ------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| `route.get`, `.post`, `.put`, `.patch`, `.delete` | `@neithly-com/sdk`       | `defineRoute`                                                                       |
| `node(name, options, handler)`                    | `@neithly-com/sdk`       | `defineNode`                                                                        |
| `field(name, schema)`                             | `@neithly-com/sdk`       | A field of a node, and its name                                                     |
| `table(name, columns)`                            | `@neithly-com/sdk/table` | `defineTable`                                                                       |
| `secret(column)`                                  | `@neithly-com/sdk/table` | `privateColumn`                                                                     |
| `toggle(name)`, `choice(name, [...])`             | `@neithly-com/sdk`       | `setting.boolean`, `setting.choice`                                                 |
| `text(name)`, `number(name)`, `generated(name)`   | `@neithly-com/sdk`       | `setting.string`, `setting.number`, `setting.secret`; the variable is named for you |

```ts
import { error, route } from "@neithly-com/sdk";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { orders } from "./orders.table";

export default route.get(
  "/orders/:id",
  { access: "user", output: { id: z.string(), total: z.number() }, errors: [404], limit: "60/min" },
  async ({ params, db }) => {
    const [order] = await db.select().from(orders).where(eq(orders.id, params.id));
    if (!order) throw error(404, "No such order");
    return order;
  },
);
```

- The handler is given `body`, `query`, `params`, `headers`, `request`, `user`, `settings`, `db` and `error`. That of a node is given `input`, `caller`, `settings` and `db`.
- `throw error(status, message, { code })` answers `{ message, code }`. Without `code`, it is that of the status: `not_found`.
- What the route gives back is checked and cut to `output`. `status` changes its status, 200 without it.
- `return reply(status, body, headers)` answers with another status, 200 to 399, or with headers. Its body is cut to `output` too.
- `errors` lists the statuses it throws, for the OpenAPI document.
- `table("users", …)` is `basic_auth_users` in the project: the name of the extension is put before it at install. `permissions.tables` names it whole.
- A node without `category` is listed under the name of the extension.
- `settings` takes its types from `neithly.d.ts`, a file beside `extension.ts` that stays with the author: it is not copied into the projects.
- A route written for `user` keeps asking for a user: opened to a key instead when it is installed, it answers 401.
- `settings` also holds what is kept in a variable. A variable that is missing, or a secret shorter than asked, fails the call that reads it.
- `access` is `public`, `key` or `user`, never a role: you cannot know the roles of a project. Whoever installs the extension can ask for one, route by route.

## Events

An extension sends events, and the workflows of the project start on them or wait for them.

```ts
// src/payment-received.event.ts
import { event } from "@repo/extension-sdk";
import { z } from "zod";

export default event("Payment received", { orderId: z.string(), amount: z.number() });
```

```ts
// src/webhook.route.ts
import { route } from "@repo/extension-sdk";
import { z } from "zod";

import paymentReceived from "./payment-received.event";

export default route.post(
  "/webhook",
  { access: "public", body: { orderId: z.string(), amount: z.number() } },
  async ({ body, emit }) => {
    await emit(paymentReceived, body);
    return { received: true };
  },
);
```

> It needs `"engines": { "neithly-studio": ">=2026.12.27" }`, and lists its events in `permissions.events`: `["payment-received"]`.

- The event is named by its file: `acme--stripe.payment-received` in the project. Its text can change at any time.
- The file says the whole content of the event, and imports no other file of the extension. It is 50 KB at most.
- `emit` returns once the event is recorded, and throws when it could not be: send it last, so that the caller tries again. Each call starts the workflows once more.
- In a step of a workflow, the event of a node is recorded with that step.
- Its content is kept in the database of the project: send an id rather than a whole record.
- An event never changes in a way that breaks the workflows on it. An optional field may be added. A field removed, renamed, of another type or newly required is a new event, in a new file: the update is refused otherwise.
- An event the new version no longer sends stays in the project, in the `kept/` folder of the package, as long as a file of the application uses it.
- The application needs the workflow engine: the install says so when it has none.

The code of the project imports it from the list of its extensions:

```ts
import { stripePaymentReceivedEvent } from "#src/extensions";
```

## Services of the project

An extension asks the project to send an e-mail or to keep a file, without knowing who does it. Whoever installs it chooses, once for every extension: another extension, or their own code.

> An extension that asks for a service, or answers one, needs `"engines": { "neithly-studio": ">=2026.12.28" }`, and names it in `permissions.asks` or `permissions.answers`.

| Service  | What it does                                                                                    |
| -------- | ----------------------------------------------------------------------------------------------- |
| `email`  | `send({ to, subject, text, html? })`                                                            |
| `files`  | `save(path, content)`, `read(path)`, `link(path, { expires })` for `7d` at most, `remove(path)` |
| `notify` | `send({ to, text })`, by SMS or push: `to` is the id of a person                                |
| `ai`     | `ask(question, { context, output })`: a text, or the fields of `output`                         |

```ts
// src/receipt.route.ts
import { email, files, route } from "@neithly-com/sdk";
import { z } from "zod";

import { pdfOf } from "./pdf";

export default route.post(
  "/orders/:id/receipt",
  { access: "key", body: { to: z.email() } },
  async ({ params, body }) => {
    await files.save(`receipts/${params.id}.pdf`, await pdfOf(params.id));
    const link = await files.link(`receipts/${params.id}.pdf`, { expires: "7d" });
    await email.send({ to: body.to, subject: "Your receipt", text: link });
    return { sent: true };
  },
);
```

- When nobody answers, the extension installs with a warning, and each call throws a 503 whose code is `service_missing`. `email.available` tells it beforehand, for an extension that can do without.
- When who answers fails, their error reaches your code. A call that returns has succeeded.
- The project agrees to each service your extension asks for, as it is added and when an update asks for one more. Until then a call throws a 503 whose code is `service_not_allowed`, and `available` is false.
- An extension sees its own files only: two of them may save `logo.png`. In the project, `files` becomes `projectFiles.of("acme--stripe")`: the tool writes it, you never do.
- `files.read` throws a 404, `file_missing`, for a file that is not there. A path has no `..`.
- The sender of an e-mail, and the model `ai` asks, are the choice of the project.

A `*.answer.ts` file answers a service, with all its functions:

```ts
// src/smtp.answer.ts
import { email } from "@neithly-com/sdk";

import { transport } from "./transport";

export default email.answer({
  async send({ to, subject, text, html }, { settings }) {
    await transport(settings).sendMail({ from: settings.from, to, subject, text, html });
  },
});
```

| `answer` of | Functions, and what each is given                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `email`     | `send({ to, subject, text, html })`                                                                                               |
| `files`     | `save({ path, content })`, `read({ path })` gives bytes or `null`, `link({ path, seconds })` gives an address, `remove({ path })` |
| `notify`    | `send({ to, text })`                                                                                                              |
| `ai`        | `ask({ question, context, output })`: `output` is a JSON Schema the reply has to match, or nothing for a text                     |

- Each function is given `settings`, `db` and `emit` after its input.
- Throw when it could not be done: never return as if it had.
- In a project, the same writing goes in `src/email.answer.ts` of the application, which imports from `@repo/extension-sdk`.

## Providers, services and the person who calls

- `kind: "roles"` answers which role a person has (`roleOf`, and `setRole` to give one). The Permissions extension is the one that does.
- `kind: "service"` lends an object to the other extensions, under the key of its folder (`neithly-com--profiles`). An extension reads one with `context.use("neithly-com--profiles")`, and only if it declared that extension in `requires` or `integrates`.
- `context.use` gives `undefined` only for an extension that is not installed. For one that is installed and not declared, or whose service failed, it throws, and the application does not start while a declared service cannot be built: a right is never opened by a failure.
- `context.caller` is the person who called the route that started the run (`id` and `role`), read only. It is empty for an event, a schedule or a run that resumed.

## Checks of an extension

A `*.check.ts` file exports `defineCheck({ name, run })`. `run` receives the project, which it can only read (`read(path)` and `list(prefix)` from the root), and returns the problems it finds: `{ file, path?, message }`. The tool never runs it. The checks of a branch do, with the code of the project and a time limit, and the problems appear in the list of the problems of the project with the others.

## Hook points

| `at`                   | What it does                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.request@1`        | A function before each request: it may answer in place of the route                                                                                                                                                               |
| `nestjs.imports@1`     | Imports a NestJS module into the application                                                                                                                                                                                      |
| `api.roles@1`          | The role of a person: the `roles` provider that the guards ask                                                                                                                                                                    |
| `api.services@1`       | A service lent to the other extensions: the `service` provider                                                                                                                                                                    |
| `api.person-created@1` | Called when the application makes a person, again after a deletion included: clear what the extension kept under that id, so that a person made again takes nothing back. If it throws, the person is not made and the call fails |
| `api.simulation@1`     | Answers the simulation of Dev: given a role, some profiles and maybe a person, tells what they could do, with the extension's own rules; it reads, never writes                                                                   |

## Testing

| Function, in `@neithly-com/sdk/testing`    | Calls                               |
| ------------------------------------------ | ----------------------------------- |
| `callRoute(route, request, context)`       | A route, with its checks, no server |
| `authenticate(provider, headers, context)` | A provider: who is calling          |
| `callHook(hook, request, context)`         | A hook at `api.request@1`           |

`callRoute` and the others take `answers` in their context, such as `[email.answer({ send })]`: nobody answers in a test without it.

The README of the package, `packages/extension-sdk/README.md`, has the examples.
