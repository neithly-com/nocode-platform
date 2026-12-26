# 0076. Hook points: where an extension plugs into an application

Date: 22 December 2026. Status: accepted, built (#1204): the points have a name, the
wiring of NestJS is behind its kind, an operation without a point is refused, and `hook` works with
`nestjs.imports@1` and `api.request@1`. It replaces in ADR 0051 the shape of the `hook` operation and the way
an application is linked to its extensions, and completes ADR 0032 (a kind says what it can do). ADR 0097
gives the `workflow` operation its point, and plans `workflow.events@1`.

## Context

ADR 0051 promises that every contribution of an extension plugs into a known point of the project,
and gives plans an operation for it, `hook`. Before this record:

- **`hook` is accepted and ignored.** `plan.ts` checks its shape; `apply.ts` never reads it. It is
  not in the lock file nor in the preview, the SDK cannot build one, and `check` refuses a plan that
  has one written by hand, as it is not what `extension.ts` builds. `workflow` has the same defect:
  its files are copied, and nothing registers them.
- **What does work is written for NestJS.** Routes, `auth` providers and nodes reach an application
  through `src/extensions.ts`, and one edit of `app.module.ts`. An application without that file is
  refused with "only a NestJS API takes a module", a sentence of the core and not of the kind.
- **Two extensions can take the same route.** Nothing compares them; the first one mounted answers.

More types of extension will come, which add behavior or change what is there. Each would add its own
case to `apply.ts`.

## Decision

### A hook point is a named, versioned place, declared by what owns it

`<owner>.<place>@<version>`. A **kind of application** declares those of its applications in its
`AppKind`; the **base of the generator** declares those of the whole project. A declaration says:

| Field                      | What it says                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `id`                       | `api.request@1`                                                                                                                  |
| `operation`                | The operation that reaches it: `route`, `provider`, `node`, `table`, `hook`                                                      |
| `provider`                 | For the operation `provider`, the kind of provider it takes                                                                      |
| `since`                    | For `hook`: the first version of the tool that has it                                                                            |
| `dependencies`, `tsconfig` | For `hook`: the packages of the framework and the TypeScript configuration its files need, given to the package of the extension |

A prefix says how far a contract goes: `api.*` names nothing of the framework, `nestjs.*` is NestJS
itself, `db.*` and `workflow.*` belong to the project.

| Point               | Declared by | Reached by        | Since               |
| ------------------- | ----------- | ----------------- | ------------------- |
| `api.routes@1`      | `nestjs`    | `route`           | exists, gets a name |
| `api.auth@1`        | `nestjs`    | `provider` `auth` | exists, gets a name |
| `workflow.nodes@1`  | `nestjs`    | `node`            | exists, gets a name |
| `db.tables@1`       | the base    | `table`           | exists, gets a name |
| `nestjs.imports@1`  | `nestjs`    | `hook`            | new                 |
| `api.request@1`     | `nestjs`    | `hook`            | new                 |
| `workflow.events@1` | `nestjs`    | `event`           | added by ADR 0097   |
| `workflow.call@1`   | `nestjs`    | `call`            | added by ADR 0097   |

- **`nestjs.imports@1`** takes a NestJS module, in `module` in place of `run`: its guards, interceptors and start-up code come with
  it. It can change anything in the application, and the preview says so. It gives no right that
  the code of an extension lacks today (ADR 0051, Security): it makes it visible. ADR 0051 wrote
  this example `api.imports@1`; the new name does not suggest that it works elsewhere.
- **`api.request@1`** takes a function called before each request, for the routes of the application
  and of the extensions. It lets the request go on, or answers in its place. It never sees the
  admin API (`/admin/v1`) nor a reading of `/health`: an extension must not cut the application off
  from the tool, nor have it restarted. If it throws, that request gets a 500 and the log names the
  extension. `POST /health` and `/health/visits` may be routes of the project: it sees them. While
  an extension is at this point, only the controllers of `admin/v1` answer under `/admin/v1`: a route
  such as `/:tenant/v1/orders` would run there unseen, so it answers a 404. The path it is given is
  the one the application finds the route by, and it is not given the body, which a route validates.

**An operation is applied or refused, never ignored.** Each operation that links something needs a
point the application has; otherwise the preview says which is missing and nothing is written.
`workflow` is therefore refused until a point takes it.

A point that has its own operation is reached by that one only: `hook` at `api.routes@1` is refused,
since the preview and the permissions need the method and the path.

### What an author writes

One more suffix, `*.hook.ts`, found anywhere as the others are:

```ts
export default defineHook({
  at: "api.request@1",
  run: (request, context) => { … },
});
```

`build` reads `at` as a string and writes `{ "op": "hook", "at": "api.request@1", "file":
"src/audit.hook.ts" }`. The operation takes **`file`, in place of `import` and `from`**: one shape for
every contribution, with the checks they have already (the file is copied, its suffix is right). A
tool from before this record requires `import` and `from`, so it refuses the plan rather than
dropping the hook in silence. The manifest lists its points in `permissions.hooks`, and `check`
requires `engines.nocode` to be at least the first version of the tool that has them.

### How the tool applies it

A kind also gives its **socket**: the code that writes the list of an application and links it. The
socket of `nestjs` is what `apply.ts` holds today, moved: `src/extensions.ts`, and the single
`ExtensionsModule.forRoot(…)` of `app.module.ts`. `apply.ts` asks the kind and names no framework.
The lock file keeps no kind for its applications, all of them NestJS so far: the second socket will
have to record it.

- `src/extensions.ts`, which the tool owns and writes whole, gets the hooks beside the routes.
- `ExtensionsModule` reads them there: the modules join its own imports; the functions of
  `api.request@1` become one middleware, after the one that logs the requests. NestJS registers middleware before it calls the start-up
  hook in which the routes of extensions are mounted, so theirs are covered too (read in
  `@nestjs/core` 12.3.2; a test will hold it).
- **`app.module.ts` does not change**, in new projects or existing ones, since `forRoot` receives
  the whole list already. The runtime is written again on each change (ADR 0068), so an existing
  project gets the new points with its next install.

### Order and conflicts

- At one point, extensions run in the order of their keys (`owner--name`), as today. A hook may ask
  for `order: "first"` or `"last"`; the key decides among equals. The preview shows the order when
  several extensions share a point. The person cannot change it in this version.
- Every point above takes several extensions. A point that can take only one will say so in its
  declaration, and the second install will be refused, naming the first. No code before the first
  such point.
- Two extensions of one application with the same route are refused, naming both: the paths the
  person gave count, the names of the parameters, the
  case and a slash at the end do not (`/users/:id` and `/users/:slug`). A path is
  changed on the extension already there, then the other is added.

### Updating and removing

- The lock file keeps the hooks of each extension. An install, an update or a removal writes the
  list again from it: a removed extension leaves no line behind. Its tables are kept as in ADR 0051.
- The preview of an update says the points added and removed, among its warnings.
- A lock file that holds a hook is `version: 2`. An older tool refuses it, where it would otherwise
  drop the hooks when writing it back.
- **Versions**: an optional addition keeps the number; anything that could break an extension makes
  `@2`, and `@1` stays beside it as long as a version listed in the marketplace uses it. A project
  carries its own copy of the runtime, so updating the tool breaks nothing already installed.

### Other languages

**Hook points serve TypeScript.** A hook is a TypeScript export that the application imports, so
Python (FastAPI, Django) or Go cannot use it. This record does not change that.

| Application                  | With this record                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| NestJS                       | All the points above                                                                                  |
| Vite                         | TypeScript, but no point: declared with the front applications, when they need one                    |
| FastAPI, Django, Go          | No point. Adding a module is refused before anything is written                                       |
| Another TypeScript framework | None until its kind brings points and a socket. Not built here: today only the core can hold a socket |

An `api.*` contract names no framework, so another **TypeScript** API could offer it. It is no
promise for other languages. For those, the direction noted on 20 December (an extension that runs
as an HTTP service) needs a record of its own.

## Examples

### Basic Auth: nothing to publish again

| In its plan today                                         | Point              |
| --------------------------------------------------------- | ------------------ |
| `POST /auth/login`, `POST /auth/register`, `GET /auth/me` | `api.routes@1`     |
| `basic`, provider of kind `auth`                          | `api.auth@1`       |
| `hash-password`, `verify-password`                        | `workflow.nodes@1` |
| `basic_auth_users`                                        | `db.tables@1`      |

Its plan and its code stay as they are. A later version could block an address after too many failed
sign-ins with one `*.hook.ts` at `api.request@1`.

### A type that does not exist: a "connector" (Stripe)

It receives the calls of Stripe and turns them into events that start workflows.

| It needs                                          | Point               | To do in the tool                                                                               |
| ------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------- |
| Receive the call                                  | `api.routes@1`      | nothing                                                                                         |
| Its key and secret                                | (`env` operation)   | nothing                                                                                         |
| Declare the event "payment received", and send it | `workflow.events@1` | a new point: one declaration, one case in the socket of `nestjs`, the engine lent to extensions |

Install, preview, update, removal and conflicts need no change: they work on points. What remains is
the list of the types of extension, still closed: opening it is a separate change, where a type will
say which points it may use. The example also shows a gap to settle with the connector: Stripe signs
the raw body of its call, and `api.routes@1` gives only the parsed one.

## What breaks, and how to migrate

| Who                                                                 | What happens                                                                                                                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Basic Auth, GitHub Auth, every version                              | Nothing. Neither has a `hook` nor a `workflow` operation, in the tags v1.1.0 to v1.3.0 or on `main`, and the marketplace lists only these two    |
| A project with an extension                                         | Nothing to do. Its list is written again at the next change                                                                                      |
| An extension imported by URL, with a `hook` or `workflow` operation | Refused at the next install, where it was ignored. The author moves the export to a `*.hook.ts` and runs `nocode extension build`. None is known |
| Two extensions already installed with one route                     | They keep running; the next change asks to give one another path                                                                                 |

## Steps

1. **Name the points, and let the kind hold the wiring** (#1205, built). The declarations, the socket of `nestjs`
   moved out of `apply.ts`, an operation without a point refused, two equal routes refused. The files
   written for Basic Auth and GitHub Auth stay identical.
2. **Make `hook` work, with `nestjs.imports@1`** (#1206, built). `defineHook`, `build`, `check`, permissions, lock
   file, install, update, removal, and one line in the preview (mockup first). Tested with a witness
   extension in a generated project.
3. **`api.request@1`** (#1207, built). The first point that changes a behavior without knowing the framework.

Steps 1 and 2 are the smallest useful part. Not included: opening the list of the types of extension, a socket brought by an
extension, `workflow.events@1`, points for Vite.

## Rejected

- **Removing `hook`** until it is needed: the owner chose to build it.
- **An event bus** where an extension registers itself by a string as it starts: simpler to write,
  but the tool could not show, before installing, what an extension touches, nor its order.
- **Patches or markers in the files of the project**: already rejected by ADR 0051; an update would
  break on code the person edited.
- **A point for everything at once** (start-up, errors, each step of a workflow): each is a contract
  to keep for years. One is added when an extension needs it.

## Consequences

- A new type of extension reuses the points there are, or adds one in one place.
- A module at `nestjs.imports@1` gets neither the settings nor the services lent to routes: Nest
  builds it before they exist. It reads its variables in the environment.
- Each point is a public contract: it needs a test in a generated project, and a page for authors.
- The core still holds the socket of NestJS. It is one file, no longer spread over `apply.ts`.

## Decision diagram

Approved by the owner on 22 December 2026.

```mermaid
flowchart TB
  classDef removed fill:#fde2e1,stroke:#c0392b,color:#1f2328
  classDef added fill:#dcf5e3,stroke:#1a7f37,color:#1f2328
  classDef same fill:#f3f4f6,stroke:#8c959f,color:#1f2328
  subgraph before["BEFORE"]
    direction LR
    b1["Extension"]:::same -->|"routes, sign-in,<br/>nodes, tables"| b2["4 fixed<br/>connections"]:::same --> b3["The application"]:::same
    b1 -->|"any other<br/>connection"| b4["Accepted, but<br/>nothing is connected"]:::removed
  end
  subgraph after["AFTER"]
    direction LR
    a1["Extension"]:::same -->|"the same 4"| a2["The 4 points<br/>of today"]:::same --> a3["The application"]:::same
    a1 -->|"new"| a4["Point: each request<br/>Point: NestJS module"]:::added --> a3
    a1 -->|"no such point"| a5["Install refused,<br/>with the reason"]:::added
  end
  before ~~~ after
  style before fill:#ffffff,stroke:#8c959f
  style after fill:#ffffff,stroke:#8c959f
```
