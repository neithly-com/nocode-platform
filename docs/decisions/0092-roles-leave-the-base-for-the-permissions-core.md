# 0092. The roles of an application leave the sign-in base for the Permissions core

Date: 24 December 2026. Status: accepted, built (core, SDK, project check). Changes 0069 on one point: where the roles live. ADR 0100, being built, changes how a role points at a person.

## Context

0069 put the roles of an application in the base: `auth_users.role`, `ROLES` in
`packages/db/src/roles.ts`, `@ForUser({ roles })` and the guard that reads the role at each call.
Every generated project carries them, whether or not it wants permissions.

The owner asked for permissions as official extensions that stay independent but know each other:
a core (**Permissions**: roles, and read / create / modify / delete per table), then **Scope**
(all / group / own), **Profiles** (several per person) and **Named permissions** (`orders.cancel`).
The core must own the roles, so a project that does not install it has none.

These roles are the ones of the generated application. They have nothing to do with the roles of the
tool's own accounts (Admin, Dev, Reader).

## Decision

### Before / after

```mermaid
flowchart LR
  subgraph Before["Before (0069)"]
    C1["Sign-in module"] -->|writes| U1["auth_users: id, email, role, blocked"]
    U1 -->|read at each call| G1["user.guard.ts"]
    R1["ROLES in packages/db/src/roles.ts"] --> G1
  end
  subgraph After["After"]
    C2["Sign-in module"] -->|writes| U2["auth_users: id, email, blocked (role no longer read)"]
    U2 -->|who is signed in| G2["user.guard.ts"]
    G2 -->|asks the provider of api.roles@1| P["Permissions core (extension)"]
    P --- T["permissions_user_roles (who has which role); the roles and rights are files"]
  end
```

- **The base keeps who is signed in** (`auth_users`: id, e-mail, `blocked`). The `role` column and
  `ROLES` stay in the generated base for a project without the core, and are no longer read once the
  core is installed (except by its first copy, below). Removing them from new projects is a later
  step of the generator (#1522).
- **A roles provider on the hook point `api.roles@1`** (ADR 0076) lets the guard ask "which role has
  this person?". Without the core, nothing answers and the column is read as before. With it, the
  core answers.
- **The core owns** `permissions_user_roles` (one row per person: one role per person, as before) and
  `permissions_done` (a marker for the one-time copy). The roles themselves, Admin and User by
  default, are in `data/permissions.json`: there is no `permissions_roles` table.
- **`@ForUser({ roles })` stays**, accepted only when the core is installed. The check of the project
  refuses a route that asks for a role in a project without it; it is never accepted in silence.

### How the core is reached

The core is a **roles provider** (`defineProvider({ kind: "roles", roleOf, setRole })`, hook point
`api.roles@1`), not a token the guard reads: an extension reaches the database only through the
services of its context. The guard asks `roleOf` at each call; the admin API of the tool
(`PATCH /admin/v1/people`) writes through `setRole`. An error of the provider is no role: closed.

### Existing projects

1. `auth_users.role` stays in place and nothing is dropped. Without the core, the guard reads it as
   before, so a project that does not install the core does not change.
2. With the core, at its first start, one transaction makes Admin and the default role and copies each
   `auth_users.role` into `permissions_user_roles`, by name. It runs once, by the start that made
   Admin, so a role taken away later never comes back. No SQL migration is needed, so none is written
   by hand.
3. A person who had no role has the default role (User at the start, never Admin). A person who had
   the role named Admin keeps it, as the system Admin; no one else becomes Admin. A project with no
   Admin after this says so in its log, and the project check says it in the preview. A person whose
   old role is not among the roles of the file keeps a row under an id the file lacks: they have no
   role, which closes, and the log says it, until someone gives them one. The default role is for a
   person with no role, never for one whose role is missing.
4. One case opens a door: a route that already asked for the role named like the default one. The
   project check flags it (A4) before the core is added.
5. Removing the core is refused while tables are protected; its tables stay (`kept/`). The column is
   then read again, with the values it held before: roles given since are lost, which only closes.

### Safety rules (they hold for the four extensions)

- Removing an extension can only close access, never open it.
- A role right that cannot apply (for example Scope removed) stays defined and closed: profiles do not
  fill the gap.
- A project with policies and no core refuses to start.

## Where the rules live: files of the project, not the database

The rules (which roles exist, what each may do on each table) are **files in `data/` of the package
of the extension**, versioned with the project: they go from Dev to Production by a merge, are read
again in a pull request, and are written by the screens "into the changes" of the branch. The
database keeps only what is particular to an environment: **who has which role** (and, for the other
extensions, which profiles, the groups and their members).

**Who changes what.** Only the Admins and the Devs of the tool on the project change what a role or a
profile allows: those are files on a branch, so a Reader cannot (the API refuses the write, not only the
screen). "Admin passes every rule" is only about access to data; it gives no power over the rights.
**A user of the application can give or take away a role or a profile, never change what it allows**,
by the rules below. From the tool, giving a role in an environment stays what it was (ADR 0069,
revision 26): an Admin of the tool, with a confirmation in Production (`@AdminOnly()`).

**Who may give a role: the tree of the roles.** Each role has a `parent` (the id of the role above
it; Admin has none and is the root; a role with none is under Admin). A person gives and takes away the
roles placed strictly below their own, never their own, one above it, or one on another branch.
Giving replaces, so the caller must also be allowed to take away the role the person has (the default
role, which a person has with none, needs no right). The default role stands apart, at the bottom of the tree and outside any branch: everyone starts
there, so a role that can give another one can also move a person from it and back to it, and a role
that gives none cannot give it either. Admin is given by an Admin alone. No one changes
their own role. The last Admin is never taken away. Without a signed-in person, a role is never given.
Scope of a right: the role wins. When it writes a verdict for the table and the action, its scope
applies and the profiles are not read; a deny stays a deny. When the role writes none, the profiles
decide and the scope is the one the profiles write (`profileRules` of `data/scope.json`, by profile
id), never the role's. A profile with no scope rule grants the right and no row. The scopes of several
profiles add up like their rights, so taking a profile away only closes. The core passes `grantedBy`
(the role, or the ids of the profiles whose grant counted) in the question of `permissions.scope@1`.

Nothing is inherited: the tree says who gives what, not what a role allows. Cycles are refused when
the file is read. Deleting a role that has others below it moves them under its parent.
Profiles use the same tree in their own file; a profile can be made available only to some roles
(`availableFor`): a person whose role is not in the list keeps the profile, inactive, with no right,
and the screens say so.

`data/permissions.json` (core), validated by the core before it is written and when it is read.
Every role has a **stable id**, made once and never changed, and a name that can be renamed:

```json
{
  "version": 1,
  "adminBypass": true,
  "defaultRole": "r_user",
  "tables": ["clients", "orders"],
  "roles": [
    { "id": "r_admin", "name": "Admin", "system": true },
    { "id": "r_user", "name": "User" },
    { "id": "r_7k2f", "name": "Manager" }
  ],
  "rules": {
    "clients": { "r_7k2f": { "read": "granted", "create": "granted", "delete": "denied" } },
    "orders": { "r_7k2f": { "read": "granted" } }
  }
}
```

- `tables` lists the **protected** tables: a protected table with no right for a role is refused to
  it; a table that is not listed is not under this rule.
- `rules` is addressed by table, then role id, then action (`rules.clients.r_7k2f.read`), which is
  the path a cell of the rights screen writes. A verdict is `granted` or `denied`; no entry is no
  verdict. A refusal wins over the profiles. Removing a role removes its entries; an id that is no
  role grants nothing and the check of the project says it.
- A right is one of `read`, `create`, `update`, `delete`. A scope, when Scope is installed, is not
  here: `data/scope.json` of that extension holds it, by role **id**.
- `defaultRole` is the id of a role of the file, is never Admin and is never removed without another
  one named. `r_admin` always exists, even if the file leaves it out; `adminBypass: false` makes it
  follow the rules.
- **The database holds ids, never names**: `permissions_user_roles(user_id, role_id)`. A rename
  loses no one in any environment. There is no table of roles or of rights.
- The code of the project keeps a readable **name** (`@ForUser({ roles: ["Manager"] })`); `check`
  reports a name used in the code that no longer exists in the file.
- **Read at start**, after each deploy (a merge restarts the application): no reload in flight. A
  file that is invalid, or missing while the core is installed, makes the application **refuse to
  start**, and the check of the project says why before the merge. Nothing is ever opened by an
  error: the right of a person who cannot be read is none.
- **A role removed from the file** while people still hold it in an environment: they keep their row,
  gain nothing, and, with no role of the file, have no role at all (closed, said in the log): the
  default role is for a person with no row, never a fallback for a missing role.

### Screen slots of the core (`permissions#…`)

`tabs.tab@1` (Named permissions, Overview…), `matrix.column@1` (a column of the rights matrix: one
cell per table and role or profile, each cell a group of four icons as in the mockups),
`person.panel@1` (a section of the panel of a person), `roles.section@1` (a section of "Manage the
roles"), `settings.section@1`.

### One signature for the functions

`scoped(table, user, action = "read"): Promise<SQL>`, `inScope(table, user, action, id):
Promise<boolean>` and `canWrite(table, user, action, values): Promise<boolean>` are exported by the
core only, asynchronous with or without Scope. The core computes `bypass` (Admin and `adminBypass`) and
asks the hook `permissions.scope@1` that Scope fills, with `resolve({ userId, roleName, table,
action, bypass }) => all | none | own(column, userId) | group(column, groups)`. They are made by
`createPermissions(db)`.

## Blocks and functions each extension brings (planned, nothing built but the hook)

A block is a `*.node.ts` of the flowchart editor; a function is exported by the package of the
extension and called in code. Each block reads as the plain call it makes.

| Extension          | Blocks                                                                                                                                                                                       | Functions                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Permissions (core) | "Check a right" (`user`, `table`, `action`, optional `id`; gives `allowed`); "Role of a person" (`userId`; gives `role`); "List the people of a role" (`role`; ids and names); "Give a role" | `hasRole(user, "Manager"): boolean`; `allowed(user, table, action, { id? }): Promise<boolean>`; `scoped(table, user, action = "read"): SQL`                        |
| Scope              | "Group of a person" (`userId`; gives the group ids); "People of my group" (gives ids)                                                                                                        | `scoped` gets narrower (all / group / own); `scopeOf(user, table, action): "all" \| "group" \| "own"`; `inScope(table, user, action, id)`                          |
| Profiles           | "Has a profile" (`user`, `profile`; gives a boolean); "Give a profile"; "Take a profile away"; "List the people of a profile"                                                                | `hasProfile(user, "Seller"): boolean`; `profilesOf(user): string[]`                                                                                                |
| Named permissions  | "Check a permission" (`user`, `permission`, optional `id`; gives `allowed`, or stops the run with a 403 when `required` is on)                                                               | `can("orders.cancel", user, { id? }): Promise<boolean>`; `assertCan(...)` throws a 403; `scopeFor(permission, user): SQL`; `@Requires("orders.cancel")` on a route |

Example, in code and as the same block:

```ts
if (!(await can("orders.cancel", currentUser, { id: orderId }))) throw new ForbiddenException();
const mine = await db.select().from(ordersTable).where(scoped(ordersTable, currentUser));
```

The block "Give a role" (`userId`, `role` or empty to take the role away; gives the role before and
after) follows the tree above, and refuses with a sentence; it runs only in a request, with its caller.
Blocks that give a profile are the business of the Profiles extension and follow its own tree. The
caller of a block always comes from the request, never from its input (0069).

A block that only reads (check, list, role of) is allowed in any workflow; a workflow that has no
caller (event, schedule) is treated as having no rights, so a check there answers "no" and closes.

## Rejected

- **Roles stay in the base, the core only adds rights.** The project would carry roles it never uses, and
  "no core, no roles" would not hold.
- **Drop `auth_users.role` for existing projects at once.** It would break running applications and
  cannot be undone.

## Consequences

- About 40 files touch roles (element-index, mcp, schemas, console, generator, fixtures): five or six
  tasks. Order: the hook and the guard, the core's tables, the migration, the check of the project and
  the editor and the MCP, then the screens.
- Scope, Profiles and Named permissions require the core and adapt to each other (`integrates`, ADR 0091).
- Nothing is merged into `dev` before `main` goes out (PR 854).

## Services between extensions, and one answer per table

**A registry of services.** An extension lends functions to the others with a provider of kind
`service` at `api.services@1` (`defineProvider({ kind: "service", name, build })`). `build` runs once
and its object is lent under the **folder key** of the extension (`neithly-com--profiles`). Another
extension reads it with `context.use(key)`, and only if it declares that extension in `requires` or
`integrates`: not declared gives `undefined`; installed but failed to build **throws**, so that a
decision on a right refuses and never reads a failure as "not installed". `build` may call the others
only when a function is called, not while it builds, so the order of the extensions does not matter.
The services of the application (`db`) are never overridden by an extension.

**One answer per table.** The core lends `access(userId, table, action)`, which gives
`{ allowed: false, reason }` or `{ allowed: true, bypass, grantedBy, scope }`. Blocks, routes and the
free functions (`allowed`, `scoped`, `can`, `@Requires`) all go through it; nothing else combines the
role, the profiles and the scope. The order is the rule: no role, no; the Admin of the application
passes with `adminBypass`; a table the file does not protect is not under it; the verdict of the role
(`rules`) wins, a denial is final; with none, the services of Profiles decide (`grant`) and name the
profiles that grant; the scope of Scope (`scopeOf`, given `grantedBy`) then says which rows, `none`
closing it, and without Scope every row. A service that is installed and throws refuses.

## Absent only when the tool says so, and every doubt closes

An extension is treated as absent only when the tool wrote the list of the installed extensions
with the application: `use(extension)` gives `undefined` for one the list does not hold, throws for
one that is installed and not declared (`requires` or `integrates`), throws when the list is
missing, and throws when the service of one that is declared failed to build. The application does
not start while a service that another extension declares could not be built. The core refuses
(never opens) on any of these, on a service that throws, and on an answer it cannot read (a grant
or a scope of the wrong shape), and says why in the logs. A row outside the scope answers 404 so
as not to reveal that it exists; a missing right answers 403.

## Roles of the editor and the MCP, and the checks of an extension

The editor and the MCP keep the same « Roles » fields: only their source changes, from `ROLES` to
`data/permissions.json` when the project has it. The tool never runs the code of an extension: the
check an extension brings runs with the checks of the project, in the executor, where the code of
the project already runs, and returns problems (file, path, message) that the tool shows with the
others. Any extension may bring one.

The contract (built in the plan; the executor and the console come after, in their own tasks): a
`*.check.ts` file exports `defineCheck({ name, run })`, where `run` reads the project (`read`,
`list`, nothing written) and returns `{ file, path?, message }` problems. The plan has an
`{ op: "check", file }` for each, the lock keeps them in `checks` and becomes version 4 (a tool from
before refuses it, as for the hooks), and no application imports them: they link nothing. The
diagram below was approved by the owner on 24 December.

```mermaid
flowchart LR
  subgraph before[Before]
    A1[Project check, API] --> E1[element-index: reads files, runs no code]
    E1 --> P1[Problems of the tool only]
  end
  subgraph after[After]
    X[Extension: *.check.ts] -->|installed in the project, op check| L[Lock: checks]
    A2[Project check, API] -->|asks| EX[Executor: the code of the project, time limit]
    L --> EX
    EX -->|"{ file, path, message }"| A2
    A2 --> P2[One list of problems]
  end
```

## A person made again takes nothing back

The generated base never deletes an account (the page says to block), but a row can be deleted by
hand, and the sign-in gives the same id at the next call: the person is made again. What the
extensions kept under that id (the role, a profile, a group) would come back with it, Admin included.
The hook point `api.person-created@1` (an extension's `defineHook({ at, run })`) is called by the
guard for a person with no row, BEFORE it makes the row: no call can find the row while the old
rights are still there, and a crash between the two leaves no row to let them back in. Clearing is
idempotent, so two first calls at once both clear. Each extension clears what it kept; every hook
runs, and if any fails there is no row and the call fails, so the next call tries again. The Permissions core clears the role, Profiles and Scope their own rows. The core also
counts only existing people when it keeps the last Admin.

## Removing Scope never opens a row

The core cannot read the files of another extension, and a mark kept in a database would be
missing from a new or restored one. So the mark is versioned with the rules: the install of Scope
writes `"scoped": true` in `data/permissions.json`, in the same changes. With the mark and no Scope
to answer, every right of a protected table closes (Admin excepted), on every database, with a
message in the logs. Taking the mark off accepts that Scope is gone. The check of the project says
Scope installed without the mark, and the mark without Scope. Profiles need no mark: a right a
profile granted is refused when Profiles is absent. The removal preview of the tool lists the
rights that close. The removal of Scope also writes the mark if the file lacks it (a project from
before, or a file edited by hand), and is refused when Permissions is installed and its rules file
cannot be read: it could not close the rights it limited.
