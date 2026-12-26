# 0096. Writing an extension in short functions

Date: 26 December 2026. Status: accepted (writing approved on 25 December 2026)
(feature #1849). Completes 0051 and 0068.

## Context

An extension was written with one `define…()` per file, each given a large object. Its author typed
by hand what the tool could know: the variable of a setting, the shape of an error, the type of the
database and of the settings. The SDK itself was three files, one of them of more than 500 lines.

## Decision

- **One function per thing, its name first**: `route.post("/auth/login", { … }, handler)`,
  `node("Hash a password", { … }, handler)`, `table("users", { … })`,
  `toggle("Let people sign up")`. What does not depend on the call is imported; the handler is given
  only what does.
- **They make the objects `define…()` makes.** What runs a route or a node does not know which
  writing it came from, and the extensions already published keep working unchanged. `define…()`
  stays.
- **Sign-in, hooks and checks the same way**: `signIn("Email and password", handler)`,
  `hook.beforeRequest`, `hook.personCreated`, `hook.nestModule(module)` and
  `check("Rules point to existing roles", handler)`. `signIn` makes an `auth` provider and its name
  becomes the plan's, in lower case (`email-and-password`); a hook is named by what it is for, and the
  point (`api.request@1`) is the tool's to know; a check says each fault with `problem(file, message)`
  rather than returning a list. `build` reads the text of these calls as it reads the others.
- **The types come from the code.** `body`, `params`, `input` and `output` are typed by what the
  file says. `settings` is typed by `extension.ts`, through one file of the author's folder
  (`neithly.d.ts`, which fills `Register`), and `db` by the import of a table. In a project,
  where several extensions are compiled together, `settings` is left loose: `neithly.d.ts` is not
  copied there.
- **An error is thrown**, `throw error(404, "No such order")`, and answers with a message and a code
  that stays when the message changes. **What a route gives back is checked** against its `output`
  and cut to it: a column that is not in it never leaves.
- **A route asks for no role** (#1973): `access` is `public`, `key` or `user`. An author cannot know
  the names of the roles of a project, so a route that asked for `admin` would refuse everybody
  where the role is called otherwise. The developer may ask for one in the project, route by route,
  and `defineRoute` still takes one, for the extensions already published.
- **Another extension is imported by its id** (#1972):
  `import { sendMail } from "#extensions/neithly-com/mail"`, and `optional()` takes the same text.
  Not built yet: #1857.
- **A folder per subject** in `packages/extension-sdk/src`, with the function an author calls beside
  what runs it. What needs a package a project may lack is an entry of its own (`./table` needs
  Drizzle, `./nestjs` needs Nest), and is copied only where that package is.

```mermaid
flowchart LR
  subgraph before[Before]
    A1["defineRoute({ method, path, handle })"] --> O1[Route object] --> R1[Runtime]
  end
  subgraph after[After]
    A2["route.post(path, options, handler)"] --> O2[Same route object]
    A3["defineRoute({ … })"] --> O2
    O2 --> R2[Same runtime]
  end
```

## Rejected

- The method and the path in one text, `route("POST /auth/login")`: nothing completes it.
- Chained calls (`route.post().body().handle()`) and classes with decorators: longer to read, and
  each step is one more thing to know.
- `@neithly/mail` for the import of another extension: it is not its id, and it is the name of a
  package of npm, which could belong to somebody else.
- Types written by a command at each change: one more thing to run, wrong until it is run again.

## Consequences

- The runtime of a project loses `src/runtime.ts`, `src/nestjs.ts` and `src/openapi.ts` at the next
  change of its extensions: the tool removes them, since they would no longer compile.
- The tool reads sources without running them: `build`, the install and the editor read both
  writings, and make the same plan of the same extension.
- Two things change in a file as it enters a project: `table("users")` takes its whole name,
  `basic_auth_users`, and `@neithly-com/sdk`, the name an author installs the SDK by, becomes
  `@repo/extension-sdk`, the copy the project has. An alias of the package was rejected: the
  applications bundle `@repo/*` only, and would look for the other name once running.
- The lock says how to read the settings kept in a variable (`variables`, version 5 of the lock). An
  extension in the older writing has none, and its lock does not change.
- An extension in the new writing does not run on an older tool: its `engines` has to say so, which
  `extension check` asks.
