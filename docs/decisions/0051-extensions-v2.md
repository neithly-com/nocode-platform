# 0051. Extensions v2: one manifest, a JSON plan and a marketplace

Date: 20 December 2026. Status: accepted (#764, epic #762). Builds on ADR 0036 (extensions) and
ADR 0032 (kinds of application); supersedes the idea of #659. How a workflow calls a node, and
how the runtime of the extensions reaches a project, are replaced by ADR 0068 (built in part). ADR 0069
checks the user and the role of a route against the table of the people of the project. ADR 0076
names the points where an extension plugs in, and replaces the shape of the `hook` operation. ADR 0091 replaces "no dependencies between extensions in v1": an extension may now need, exclude or adapt to others.

## Context

ADR 0036 gave every extension one format, `extension.json`, with one type so far, `app-kind`,
which writes nothing into a project. The next type, `module`, adds whole blocks to a project:
tables, routes, nodes of the visual editor, an authentication provider. It needs a way to change
the repository of a project, to show that change first, to update it over code the person may have
edited, and to remove it. Extensions also need a place where anyone can publish them.

## Decision

### One manifest for every kind

- **Manifest 2**: `manifest: 2`, `kind` (was `type`), `id` as `owner/name` (the owner of the
  GitHub repository), `name`, `version` (SemVer, the tag of its release), `description`,
  `engines.nocode` (the oldest version of the tool that can install it), `engines.plan`, `targets` (the
  kinds of application it can be added to), `settings`, `permissions`, then a block named after
  the kind (`appKind`, `module`).
- **Manifest 1 is still read**, and converted in memory to manifest 2, so the rest of the code has
  one shape. A manifest newer than the tool is refused.
- **The official extensions live together** in `neithly-com/nocode-platform-extensions`: the
  marketplace lists each with the repository and the path of its folder.
- **An extension is known by its owner and its name**, in the instance and in a project: its key
  `owner--name` (`neithly-com--basic-auth`, the owner in lowercase) is its folder in the instance,
  its id in the API, its package in a project (`packages/neithly-com--basic-auth`, named
  `@repo/neithly-com--basic-auth`), its entry in the lock file and its branches. GitHub allows no
  two dashes in a row in an owner, and the id of an extension none in its name, so a key reads back
  as one owner and one name; a slash would make it a path. Two extensions of one name from two
  owners are two extensions. A manifest 1 says no owner: its key takes that of its repository. One
  imported before keeps its folder, named after its name alone; it is read by its key all the
  same.
- **The short id of a kind of application stays** what an application names in its `package.json`
  (`"nocode": { "kind": "fastapi" }`): `neithly-com/fastapi` brings the kind `fastapi`. So the
  import refuses a kind whose name another extension brings already (`kind_taken`), and a project
  refuses a module whose name another module of it has: its tables, variables and routes carry
  that name.
- **`engines.nocode` is checked at the import**, which is also how a new version comes: written
  `>=2026.12.20`, the versions of the tool being dates, compared as dates. A tool too old refuses
  it (`tool_too_old`) and says the version it needs. A tool built from its source has no version
  and takes it. An old tool is not stuck with nothing: the API reads the manifest of up to ten
  earlier tags, newest first, and offers the first it accepts (`compatible` of the sources), for
  an import and for an update; only the manifest is read, since GitHub allows 60 unsigned
  requests an hour. With none, the refusal stands.

### How an extension presents itself

- **Fields**: `description` (one sentence), `categories`, `keywords`, `author`, `license` (an SPDX
  id), `repository`, `homepage`.
- **Files**, named in the manifest and relative to its folder: `icon` (a square SVG, or a PNG of 256
  pixels, at most 100 KB), `banner` (PNG, JPEG or WebP of 1280 × 320, at most 500 KB, optional), `screenshots` (optional), `docs.readme`,
  `docs.changelog` and `docs.locales` (`README.fr.md`…, shown in the language of the console).
- The marketplace shows a card (icon, name, description, author, badge, installs) and a page
  (banner, the README rendered, screenshots, changelog, and what the plan does).
- `check` refuses an extension without a description, an icon, a README or a license, and images
  of the wrong format, size or weight. The author is not known, so a SVG is refused when it holds a
  script, an embedded document, an event handler, an animated link or an address outside the file
  (`packages/extensions/src/images.ts`); the API serves an installed extension's images itself,
  from the first bytes, with `nosniff` and a sandbox policy, and only if they pass the same rules.

### Settings

- Five types: `boolean`, `choice`, `string`, `number`, `secret`, each with labels in English and
  French.
- **Only `boolean` and `choice` change the plan**, 32 combinations at most for a version. Strings,
  numbers and secrets become environment variables. A secret can be generated at install and is
  never written in the repository.

### The plan is the reference format

- A plan is a JSON file, `plans/<key>.json`, one per combination of the plan settings, the key
  being the settings sorted by name (`registration=true,session=token`). Its operations come from a closed list: `files`, `dependency`,
  `table`, `route`, `provider`, `node`, `workflow`, `env`, `hook`. An unknown one is refused.
- **An author writes the plan by hand or builds it with the SDK**; the tool does not know which.
  The tool never runs the code of an extension to install it: it applies the plan.
- **A module writes only in its own package**, `packages/<key>` of the project, named
  `@repo/<key>` because the apps of a generated project bundle only `@repo/*` imports, for now.
  No path of a plan leaves it. The rest of the project is linked to the package through files the
  tool owns whole and writes again at each change, never merged: a list per application,
  `apps/<app>/src/extensions.ts`, imported once in its `app.module.ts`
  (`ExtensionsModule.forRoot`); `packages/db/src/extensions.ts` for the tables; the runtime of
  the routes copied into `packages/extension-sdk` (`@repo/extension-sdk`) on first need.
- Table names and environment variables carry the prefix of the extension (`basic_auth_users`,
  `BASIC_AUTH_SECRET`), and so do its enums and its indexes, which every table of the schema shares.
- `packages/db/src/extensions.ts` names each export of a table file (#1969), `users as basicAuthUsers`:
  with `export *`, two extensions with `users` stopped the migrations, and a default export was left
  out. The names are read in the files, not kept in the lock. An extension already in a project keeps
  the names its enums and indexes have in the database.

### Installing, updating, removing

- The tool applies a plan in a branch `ext/<key>` (the next free name when taken) of the project's repository; the
  person merges it like any branch (ADR 0048). `nocode.extensions.json`, at the root of the
  project, keeps the version, settings, applications and plan of each extension.
- **The console never shows "modes"**: "Add to…" lists the applications, those of a kind outside
  `targets` greyed out with the reason, then a preview of the plan (files, dependencies, tables,
  routes, variables, permissions, conflicts) before anything is written.
- **An update diffs the two plans and merges the files three ways**: the base is the file of the
  installed version, read again from its release. A conflict stays in the branch, solved in the
  editor.
- **Removing keeps the tables and their rows** by default: their declaration moves to
  `packages/db/src/kept/<name>/`, so drizzle-kit generates no `DROP`. "Delete everything" removes
  them, after the person types the name of the extension.
- **No dependencies between extensions in v1 (replaced by ADR 0091).** Two modules meet through a contract of the base
  (a provider kind), never through each other.

### The SDK

- An extension is a TypeScript package laid out as its author likes. `extension.ts`, at its root,
  is the only required file: `defineExtension` with the id, the settings, and `include` / `exclude`
  patterns with their conditions on the settings or the target.
- **Contributions are found by the suffix of their file, anywhere**: `*.table.ts` (`defineTable`),
  `*.route.ts` (`defineRoute`), `*.provider.ts` (`defineProvider`, of a kind such as `auth`),
  `*.node.ts` (`defineNode`), and the `*.workflow.ts`, `*.function.ts`, `*.event.ts` the element
  index already reads. Any other file is free code, copied as is.
- Routes and providers do not depend on a framework: an adapter of the base mounts them.
- **A node runs as a step of a workflow.** The element index reads each `*.node.ts` of a module's
  package (`export default defineNode({ … })`: its name in both languages, its category, its icon,
  the fields of its input), and the add menu of the visual editor offers it in a group of its
  category. It writes a step `return runExtensionNode("<owner>--<name>", "<file>", { … })`, each
  field of the input given an empty value of its type. `src/extensions.ts` of the app lists the
  nodes by the name of their file and exports `runExtensionNode`, which checks the input, and the
  output when the node declares one, so that the journal keeps what the step says it gives; the
  services the module lends to the routes are lent to the nodes as it starts.
- **A route says its contract**, and the adapter enforces it: `input` (`body`, `query`, `params`,
  `headers` in Zod, validated before the handler, a 400 otherwise), `output` by HTTP status,
  `summary` (shown in the OpenAPI document and the console), `access` (`public`, `key`, `user` or
  `role`), `rateLimit`, `enabled(settings)`, `middleware`. The handler's types are inferred from
  them.
- **The person can override a route after install**: its path, its access and its rate limit. The
  overrides are kept apart, in `nocode.extensions.json`, never in the package's files, so an update
  keeps them.
- Decorators may come later, as sugar over the same `define…()` calls.

### The marketplace

- A public registration repository: a pull request adds `registry/<owner>/<name>.json` (the
  repository and the path); an Action checks it; an hourly Action rebuilds `index.json` from the
  releases (versions, commit SHA, SHA-256 of the archive, targets, permissions, badges, revoked
  versions), served by GitHub Pages. Actions cost nothing on a public repository.
- "Verified" is given by hand, for a range of versions. Import by URL stays, marked "not listed".
- The API reads `index.json` (`MARKETPLACE_URL`) at most every quarter of an hour and keeps the
  last good one while the registry is down (`GET /marketplace`, marked `stale`). Each extension
  says the version this tool should install: the newest not revoked whose `engines.nocode` it
  accepts. The console installs it as an import would, from the tag of that release. The README
  and changelog of a version are read through the API (`GET /marketplace/{key}/docs`), only from
  the files of its release on raw.githubusercontent.com. An installed extension the registry does
  not list is marked "not listed"; one whose version it revoked is flagged on its card and panel.
  `installs` stays empty: the tool counts nothing.
- `nocode extension check`, for every kind: level 1 static (schemas, paths, prefixes, permissions
  against the code), level 2 a build in a witness project, level 3 the extension's own tests.
- `nocode extension init | build | check` is in the CLI. `build` runs `extension.ts` in a sandbox
  with the SDK of the CLI, its types stripped by Node: it may import the SDK only, so that it runs
  without the extension's packages installed. The other files are read, not run: a route's method
  and path, a table's name, a provider's kind and name, a node's category are written as strings,
  or `build` says it cannot read them. Level 1 compares the plans written with those `build`
  writes, and every table, route and variable of a plan with the permissions. Levels 2 and 3, and
  the move of the app kinds' `contract.py` to level 2, come later.
- A name a version no longer has (a table, a column, a variable, a setting) is never renamed by the
  tool (#1970): nothing in the code tells a rename from a removal, and a field that says it
  (`renamedFrom`) was refused by the owner. The add of an update lists those names as the project
  has them, beside the changelog of the versions gone through; the person renames when the migration
  is written. `check` compares with the version before in git and refuses a name the changelog does
  not explain.

### Security

- Installing runs no third-party code in the tool; the archive is pinned by commit SHA and SHA-256;
  `pnpm install` keeps the rules of the project (no install scripts, no version younger than a day).
- Once installed, the code of a module runs with the rights of the application. Permissions are
  declared and shown, compared to the code by `check`, and every update arrives as a branch with
  its diff.

## Rejected

- Plans computed by running the extension's code in the tool: third-party code in the tool.
- Patches anywhere in the project: every update would risk breaking code it does not own.
- "Detaching" a modified module instead of merging: it would stop receiving security fixes.
- One repository per official extension: the three kinds of application share their scripts and
  their CI.
- Imposed folders in an extension (`auth/`, `routes/`): an extension is mostly free code.

## Consequences

- The generated NestJS apps import the list of their extensions; the tool adds that import to an
  existing app the first time a module is added to it.
- The plan settings bound the number of plans: a setting that would need more becomes a variable.
- The design and its steps are in epic #762.

## Who generates a secret (2026-12-22)

A repository never holds a secret, so `generate` is applied where the application runs, not at the
install: the lock file records the length, Dev derives the value from the admin key of the
environment (stable from one start to the next, and the same in every application), and
`pnpm bootstrap` makes it for Local. Staging and Production are set by the person. For a project
whose lock predates the length, Dev reads it from the imported manifest; Local needs the module
installed or updated again, or the value written by hand. That is final: `pnpm bootstrap` runs in the
project, without the tool or its manifests, and writing the length into old locks would take a commit
in every project for a value one line of `.env` gives.

## The routes of a module are in the document of the API (2026-12-23)

A module's routes are mounted on the HTTP adapter of the app, so no Nest controller names them and
`SwaggerModule` left them out of the OpenAPI document. The console reads that document for its
Routes tab, which therefore showed none of the routes of Basic Auth (`/auth/login`, …) though they
answered.

`ExtensionsModule` now lists them: `openApiPaths()` of its service (`packages/extension-sdk/src/openapi.ts`)
writes each mounted route (its overrides applied, an option that is off left out) with its summary,
parameters, body, answers by status and the security its access asks (`bearer` for a user or a role,
`api-key` for the key). `createOpenApiDocument` of the app merges them, finding the service by its
name (`Symbol.for("nocode.extension-users")`) as the guard does, so that a project with no extension
imports nothing; a path a controller already has keeps the controller's methods.

- **Existing projects** keep working and listing what they listed: nothing changes until they take
  both halves. `app.setup.ts` comes with "Update the code of the tool"; the runtime of the SDK
  (`packages/extension-sdk`) is copied by the tool each time a module is installed, updated or
  given overrides. An old `app.setup.ts` ignores the new method, and an old runtime has none for a
  new `app.setup.ts` to call (`openApiPaths?.()`): the routes stay unlisted as before, never wrong.
- The tag is not set: the console files a route under its module by the first tag of its operation,
  which is a workflow's module. The extension's name on a route comes from its lock (`ExtensionTag`).

## Revision of 23 December 2026: who a rate limit counts, behind a proxy

A route's rate limit counts the address of the caller. Behind a reverse proxy, that was the proxy's:
one limit for every visitor. A generated app now trusts `X-Forwarded-For` from a proxy of its own
machine or private network (Express `trust proxy`: `loopback, linklocal, uniquelocal`), and from no
public address. A client that reaches the app directly from a private network is believed about its
own address. Behind a proxy of a public address, every visitor is still counted as one.

Rejected: trusting every proxy, which lets any caller name itself; a variable to set, which a
deployment would leave unset.
