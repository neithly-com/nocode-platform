# Commands

## In your project

| Command                              | Does                                                                |
| ------------------------------------ | ------------------------------------------------------------------- |
| `pnpm bootstrap`                     | Writes the `.env` files, starts PostgreSQL and Valkey, migrates     |
| `pnpm dev`                           | Runs the applications, restarted on each change                     |
| `pnpm infra:up`                      | Starts PostgreSQL and Valkey                                        |
| `pnpm infra:down`                    | Stops them                                                          |
| `pnpm db:seed`                       | Writes the sample data while the tables are empty                   |
| `pnpm db:seed --reset`               | Empties every table first. Never in production                      |
| `pnpm --filter @repo/db db:generate` | Writes the migration of a change of the tables                      |
| `pnpm --filter @repo/db db:migrate`  | Applies the migrations                                              |
| `pnpm format`                        | Formats the code                                                    |
| `pnpm format:check`                  | Checks the format                                                   |
| `pnpm lint`                          | Lints the root scripts; `pnpm turbo run lint` lints everything      |
| `pnpm typecheck`                     | Checks the types of the root; `pnpm turbo run typecheck` checks all |
| `pnpm turbo run test`                | Runs the tests                                                      |

## From the repository of the tool

`--root <folder>` points at your project.

| Command                                                           | Does                                                                                    |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `pnpm neithly-studio check`                                       | Lists the problems of the code                                                          |
| `pnpm neithly-studio check --env <name>`                          | Compares the code with a running environment                                            |
| `pnpm neithly-studio extension init <folder> --id <owner>/<name>` | Starts an extension; `--model screens`, `nodes` or `sign-in` chooses what to start from |
| `pnpm neithly-studio extension build <folder>`                    | Writes the plans of an extension                                                        |
| `pnpm neithly-studio extension check <folder>`                    | Says what is missing before publishing it                                               |
