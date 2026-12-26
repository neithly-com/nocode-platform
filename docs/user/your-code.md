# Working on the code yourself

A project is a TypeScript monorepo like any other. The tool reads it, and never needs to be the one
who wrote it.

## Run it

You need Node 26, pnpm 12 and Docker.

```bash
pnpm install
pnpm bootstrap
pnpm dev
```

`pnpm bootstrap` writes the `.env` files, starts PostgreSQL and Valkey in Docker and applies the
migrations; run it again at any time, it keeps what exists. The other days, `pnpm infra:up` then
`pnpm dev` are enough.

PostgreSQL uses port 5432 and Valkey 6379: run `pnpm infra:down` in one project before starting
another.

<<<<<<< HEAD
Each API serves its OpenAPI documentation at `/swagger`; in production, only the admin key opens it ([environments](environments.md)). In the editor, the **Documentation** tab of a route shows what its method says of itself there (`@ApiOperation`, `@ApiQuery`, `@ApiParam`, `@ApiResponse`) beside a preview of what Swagger shows; its summary, description, inputs and responses are written there, the description in Markdown with the bar of a workflow's documentation. **New route…** asks first whether the route is _simple_ (its own code answers: it lists, reads, adds, changes or deletes a row, or the five routes of a table; _Access_ is public, the key of the API, or a signed-in user (with roles) where the application has a sign-in, and applies to the five routes too; without a choice the key of the API guards the route; the secret columns of a table are never read nor written by its routes, a request writes only the other columns, and making such a table public is refused) or _with a workflow_ (several steps, a resume after a stop, a wait, retries, a history of runs), which opens the creation of a workflow. The chart of a route is the one of a workflow: a part opens the same drawer, Shift and a click choose several, a right click puts them in a block, a drag moves them and Ctrl Z takes the last change back. In a simple route, the **+** of the chart is the menu of a workflow, without what needs a durable run (a pause, a wait, an event sent, a lock, a step of a function, a node, a group): it adds a block (read rows, read, count, add up, add, add or update, update or delete a row, run a workflow, call an address, a block of code, a condition, a loop or a transaction); a transaction is `this.db.transaction(async (tx) => { … })`, drawn as a block that holds blocks, and what is put in it is written through `tx` (a transaction or a workflow run is not offered there; a code block added there is yours: use `tx` in it). The right-click **Put in a block** offers a Transaction around chosen blocks and writes their queries through `tx`, and taking the transaction off puts them back on `this.db`; a drag that would make a block enter or leave a transaction is refused, as the block would keep the wrong connection; a chosen block opens the form of its query in the drawer, as in a workflow (table, conditions, order, limit, name, no retries or delays), and is deleted from there. The **Settings** tab of a route holds what is not its code: its method and path, who may call it (public, the key of the API, or a signed-in user with roles), the status of its answer, and the red bin that removes the route. Each is written in the controller (the guard and `@HttpCode` above the method, the verb and path in its decorator); a path that leaves the controller, changes the `:parameters` or is already taken is refused, and so is a route under a guard of its class. A block that is the value of a `return` (`return await this.workflows.run(…)`) is first put in a variable, which the route then returns, when a gesture such as a drag needs it apart; a workflow run is refused in a transaction, as it is not undone with it. What the editor cannot read stays in the Code view.
=======

Each API serves its OpenAPI documentation at `/swagger`; in production, only the admin key opens it ([environments](environments.md)). See [Routes](routes.md).

> > > > > > > origin/dev

## Where things are

| Folder              | Content                                                   |
| ------------------- | --------------------------------------------------------- |
| `apps/<app>`        | The applications: a folder per module, with its workflows |
| `packages/db`       | The tables (`src/tables`), their migrations, the seed     |
| `packages/workflow` | The workflow engine                                       |
| `packages/<module>` | What several APIs share                                   |

## Conventions

The tool knows an element by the end of its file name: `.workflow.ts`, `.function.ts`, `.event.ts`,
`.table.ts`. A workflow, a function or an event must also be declared in a `*.module.ts`, and a table
exported by `packages/db/src/schema.ts`. The editor does it for what it creates, and the Problems
panel points out what is missing.

### A private column

A column that holds a secret (a password hash, a token) is wrapped in `privateColumn`, imported
from `@repo/db` (`../private-column` inside `packages/db`; a module takes it from `@repo/extension-sdk`):

```ts
password_hash: privateColumn(text().notNull()),
```

The Database page hides it by default. A reader of the tool is never given what it holds. (The password hash of Basic Auth is stronger still: see **Secret columns** below.) For everyone else, and for your own routes, it is a way of display, not of protection: the column is still read, written and exported as any other (an API route decides who sees it). In the form view of a table, the **Private** option writes or takes off the `privateColumn(…)` for you.

### Secret columns of a module

A module can name the columns of its tables that nobody may read through the tool, whatever their role: the Database page, the API of the tool, the rows a write answers with and the MCP never give them, and any sort or filter on them is refused. The password hash of Basic Auth is one. The manifest says them, by the file of the table and the key of each column (`"secretColumns": { "src/users.table.ts": ["passwordHash"] }`), and the lock of the project keeps them, so that a project that added the module before this rule is protected without adding it again. Your own routes and workflows still read the column: only the tool is kept from it.
