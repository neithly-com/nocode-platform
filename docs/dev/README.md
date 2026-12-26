# Developer guide

For people who work on the tool itself. The [user guide](../user/README.md) says what it does.

- [Architecture](architecture.md): the processes, the packages, the data.
- [Tests](tests.md): which ones exist, how to run them, how to find why one fails.
- [Screens of an extension](extension-screens.md): texts by key, `locales/`.
- [Translations](translations.md): the texts, the glossary, how to add a language.
- [Issues](issues.md): epics, features, tasks, and how their status follows the code.
- [Releases](releases.md): the branches, the image, an update in production.
- [Interface](interface.md): how the pages and the controls of the console look and respond.
- [Decisions](../decisions/README.md): why things are as they are, one record per decision, kept
  up to date by the pull request that makes or changes one.
- [AGENTS.md](../../AGENTS.md): the rules, short. Read it before your first change.

## Set up

You need Git 2.36 or later, Docker with Compose, and pnpm 12. pnpm downloads Node 26 by itself.

```bash
pnpm install
pnpm bootstrap
pnpm --filter @repo/web exec playwright install chromium
pnpm turbo run dev
```

`pnpm bootstrap` writes the `.env` files with generated secrets, starts PostgreSQL and Valkey, and
applies the migrations. Run again, it keeps what exists and adds what is new.

| Service          | Address                                       |
| ---------------- | --------------------------------------------- |
| Console          | http://localhost:5173                         |
| API              | http://localhost:3000                         |
| API reference    | http://localhost:3000/docs                    |
| Execution server | http://localhost:3200, called by the API only |

The other days: `pnpm infra:up`, then `pnpm turbo run dev`. PostgreSQL and Valkey take fixed ports,
those of a generated project too: run one at a time.

On Windows, Docker Desktop or Docker Engine in WSL 2 both work. Some tests of the execution server
need Linux: `pnpm test:linux` runs them in a container.

## Commands

| Command                                       | What for                                                        |
| --------------------------------------------- | --------------------------------------------------------------- |
| `pnpm check`                                  | Format, lint, types, tests and build: before each pull request  |
| `pnpm turbo run e2e`                          | The whole tool in real browsers                                 |
| `pnpm turbo run generate`                     | The client of the API and the routes, after a change of the API |
| `pnpm format`                                 | Format everything                                               |
| `pnpm --filter @repo/db db:generate`          | A migration, after a change of the tables                       |
| `pnpm --filter @repo/generator check-project` | Generate a project and check it whole                           |
| `pnpm turbo gen package`                      | A new package                                                   |

## Common changes

**A route of the API.** Write its Zod schemas in `packages/schemas`, the method in a controller of
`apps/api`, with a name no other controller uses: it names the hook of the console. Then run
`pnpm turbo run generate`.

**A table of the tool.** One file in `packages/db/src/tables`, exported by `schema.ts`, then
`db:generate`. Read the SQL. If drizzle-kit asks whether something is renamed, stop and ask.

**A text of the console.** Never in the code: see [Translations](translations.md).

**Something in the generated projects.** Their code is in `packages/generator/base`, a monorepo of
its own. If the change touches the admin API, raise `ADMIN_REVISION`, and have the console say what
an older project lacks. Existing projects receive the change through **Update the code of the
tool**. A project may have only some of the pieces (API, database, engine): a new folder of one
piece goes in the list of `packages/generator/src/pieces.ts`, and its lines in a shared file go
between `piece:` comments, as
[the README of the generator](../../packages/generator/README.md#the-core-and-the-pieces) says.

**A rule on the user's code.** `packages/element-index` reads the code and edits it. It runs in the
browser and on the server: no Node API there.
