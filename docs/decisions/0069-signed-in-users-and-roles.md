# 0069. A route can ask for a signed-in user, with roles

Date: 22 December 2026. Status: accepted (#1130). Adds a third access to the two of
ADR 0041, gives ADR 0060 the identity it lacked to scope a key, makes one exception to the read-only
environments of ADR 0024, and changes who answers for a user in ADR 0051 and ADR 0068.
ADR 0100, being built, changes which table holds the people.

## Context

The demo applications showed two gaps in what the tool generates:

- **Nobody is known in a workflow.** A route is public or protected by the key of the application
  (ADR 0041). The sign-in modules (Basic Auth, GitHub Auth) sign people in, but only the routes of
  the modules themselves can ask for a user. A carpooling application had to take the id of the
  student from the body, where anyone can write the id of someone else.
- **Everyone signed in is equal.** A shop needs a manager, a seller and a packer, who may not do the
  same things.

The owner had already asked, for the front applications, for a yes or no protection that any sign-in
method plugs into. The proposal and its mockups were approved on 22 December 2026.

## Decision

### On a route

`Access` has three values: the key, a signed-in user, public. A route that asks for a signed-in user
may also name roles. The controller stays the one place that says it:

```ts
@Post("/orders/:id/ship")
@ForUser({ roles: ["Gérante", "Préparateur"] })
async shipOrder(…, @Caller() currentUser: CurrentUser) {
  return this.workflows.run(ShipOrderWorkflow, { ...body, ...params }, currentUser);
}
```

- `@ForUser()` alone accepts any signed-in person. `roles` accepts any one of those it lists, and is
  typed by the roles of the project: a role that does not exist fails the type check.
- **No sign-in method is named**, in the controller or in the workflow. The guard asks the installed
  modules who calls, and takes the first answer.
- A new route is still written with the key.

### In a workflow

`run(input, currentUser)`: the caller comes beside the input, never in it, so that no request can
give it. `currentUser` has the `id`, the `name` and the `role` of the person; the last two may be
null. `currentUser` is typed: a route that does not give it to a workflow that asks for it fails the
type check.

Only a workflow run in a request has a caller. One started by an event, a schedule or `launch`
(ADR 0059) has none, since its run may start later and start again. It takes the id of the person in
its payload. `launch` names a workflow by a text and the events start one by declaration, which no type
checks: the check of the project reports, as an error, a workflow that asks for a caller and is
started by anything but a route, and a run that would start without one fails before its first step.

### Roles

- **The list is in the code**, `ROLES` in `packages/db/src/roles.ts`.
- **One role per person**, or none. A route may accept several, which covers the person who does two
  jobs.
- **A role opens or closes a whole route.** "Only my own bookings" is a condition of the workflow on
  `currentUser.id`.
- **A role the list no longer has** counts as none: `currentUser.role` is null, `@ForUser()` alone
  still accepts the person, and a route that names roles refuses them.

### Giving a role, blocking a person

- **On Local and Dev**, in the Database page, on the row of the person.
- **On Staging and Production**, protected or closed to writing, where that page only reads: by one action kept to the
  Admins of the tool, which changes the role and blocks or unblocks. It is confirmed, and written in
  the security log. The name of the environment is typed first.

That action is the one exception to ADR 0024. It has a route of its own in the admin API of the
application (a new revision), behind the admin key as the others, which takes the id of a person and
writes `role` and `blocked`, nothing else. `ADMIN_DATA_WRITES` does not open or close it: opening
every table to change one role would be the greater risk. The API of the tool refuses it to anyone
but an Admin. That holds for the calls made through the tool: whoever has the admin key of the
environment, which the person who deploys sets, can call the route directly and give a role. The key
is to be kept as the password of the database is, and the guide says so.

The route is `PATCH /admin/v1/people`, listed as `people` by the projects that have the table
(revision 26). It takes what changes only, so that two admins who change the role and the block of
one person at once undo nothing of each other. The tool keeps the line of its log before it sends the
change: a refusal takes the line back, an answer that got lost leaves it, as the change may have been
made. The line says the id of the person, not their name: it stays 180 days in
the tool, which has no other copy of the people of a project. An API key of the tool cannot do it.

### Trying a route as someone

The test mode calls a route as a person who already signed in to the environment, chosen by name,
without their password. The request goes through the test mode of the admin API (`as`, revision 27),
so it needs its key, and exists only where the test mode is open: never in Staging or Production.
The application gives that one request a word it alone knows, kept in its memory, which no other
request can use.
Sending the header by hand, even with the id of a person, signs no one in. The role and the block are
those of the table, as for any call. The routes of the extensions do not follow it: they still ask
for the token.

A project older than that revision would leave the person out and answer 401: the tool says to
update its code instead.
The test mode finds who lends it a person by a symbol, not by an import of the
guard: its file is the same in every project, so adding the signed-in users to an older one never
merges into it.

### Who does what

| The sign-in module                           | The code of the tool in the project          |
| -------------------------------------------- | -------------------------------------------- |
| Signs people up and in                       | The access of each route                     |
| Makes and checks the token                   | The list of the roles, the role of a person  |
| Says the name, and that the account still is | The refusals, and the caller in the workflow |

### The table of the people

`auth_users`: `id` (the text the module gives, primary key), `provider`, `name`, `role` (null at
first), `blocked` (false at first), `created_at`. A row is made the first time a person calls a route
that asks for a user. The table is not named `users`, which a project often has for itself.

The table, the list of the roles and the guard are a piece (ADR 0025): the first route that asks for
a signed-in user brings them, with one migration that only adds the table. It needs the database and
an API.

### The routes of the extensions

An extension may already ask for a user on its own routes (`access: "user"` or a role, ADR 0051), and
it believed the module alone. Once a project has the table, the runtime applies the same rule there:
the application lends it the check of the person, so a blocked person is refused on every route, and
the role is that of `auth_users`, never one the module says. A project without the table keeps the
behavior of today.

## Security

- **The token holds the id alone.** The role and `blocked` are read in the database at each call, so
  that a role taken away or a person blocked counts from the next call, though the tokens cannot be
  revoked.
- **401** without a token a module recognises. **403** without the role, or for a blocked person.
- **Refused by default.** No module installed, a role the list no longer has, a module that throws,
  a module that cannot be told apart from another, a database that does not answer: none lets the call
  through.
- **No one raises their own role.** A row is made without a role, and signing up takes none. The
  check of a project reports, as an error, a workflow, a function or a controller that writes
  `auth_users`. It is a safety net, not a wall: raw SQL
  escapes it, and so does an extension, whose code is trusted when it is installed.
- **An id belongs to the module that first gave it.** The same id from another module is refused.
- **An account is blocked, not deleted**: a deleted row comes back at the next call, without its role,
  but no longer blocked. The action above deletes nothing. The Database page can, on Local and Dev,
  and the guide says what it does.
- **An idempotency key is scoped by the id of the person** when there is one. Two people who send the
  same key never share an answer, and a retry after signing in again finds the first one.
- The token is never logged, as no header is.

## Compatibility

- Nothing changes in a project that does not choose a signed-in user.
- The choice is offered once the project has the code that passes the caller to a workflow, brought
  by "Update the code of the tool" (ADR 0030).
- The runtime of the extensions also says which module recognised the person. The tool wrote it again
  only with a change of an extension (ADR 0068). It now does so with the piece above too, which brings
  the guard, so that the guard never meets an older one.
- The versions of Basic Auth and GitHub Auth published today work, with no name for the person. Their
  next minor version gives it, and stops recognising a deleted account.
- Changing the sign-in module changes no route and no role, but people get new accounts, whose roles
  are to be given again.

## Set aside

- **The role in the token.** No read of the database, but a role taken away would hold until the
  token ends.
- **Several roles per person.** A second table and a screen to manage them, for a case that naming
  several roles on the route covers.
- **A yes or no switch beside the access.** It would allow a public route that asks for a user. One
  field with three values cannot contradict itself.
- **A route that takes the key or a signed-in user.** Its workflow would have a caller at times. Two
  routes that call the same function each stay simple to check; to look at again if it is asked for.
- **Roles given by the module.** Each module would do it its own way, and changing it would change
  the rules of the application.
- **`currentUser` as a field of the input.** The input is what the request sends: a mistake in a
  schema would let the caller choose who they are.
- **Rights finer than a role** (`orders.refund`). A list of rights per role is one more screen, and
  nothing asked for it needs one.

## Consequences

- Each call of such a route reads one row by its primary key.
- A role is not renamed (#1140): add the new one, give it, then remove the old one. Removing a role
  that a route names is refused.
- Basic Auth does not check that an address belongs to the person. A rule on the address, such as the
  domain of a campus, is only as sure as that.
- Only the NestJS APIs have it. The other targets keep the key and public (#1141).
- Built in steps, each a task of #1130: the code of the projects, the modules, the editor, the roles,
  the test mode ("As", a known person without their password, only where the test mode is open), then
  the two demo applications.
