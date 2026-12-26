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

Each API serves its OpenAPI documentation at `/swagger`; in production, only the admin key opens it ([environments](environments.md)). See [Routes](routes.md).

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
