# 0106. A database for the test project of an extension, without Docker

Date: 26 December 2026. Status: accepted (the diagram below approved by the owner on 26 December 2026), built, not published. Completes 0105.

## Context

`extension dev` (0105) refused an extension with tables: the test project had no database, and `pnpm bootstrap` of a project with the database piece asks Docker for one. Most official extensions have tables, and an author should not need Docker to try theirs.

## Decision

- **The project has the database piece** when the extension, or one it requires, makes a table. The piece is not added later: an extension that gains its first table asks for the hidden folder to be deleted.
- **Postgres 18.6, the version of the tool**, from the binaries of the npm packages `@embedded-postgres/<os>-<cpu>`, fetched once into a cache of the machine (`~/.cache/neithly-studio`, `NEITHLY_STUDIO_CACHE`). `scripts/infra-local.ts` fetches them through the same code (`@repo/cli/postgres-binaries`).
- **Its data is in `<folder>/.neithly-studio/postgres`**, on a free port from 54329, started by the command and stopped with it (Ctrl+C). The data stays for the next run.
- **Roles as in `docker/postgres/init`**: `app_rw` owns the database `app`, `app_ro` reads it. They are made with the `pg` of the project, so nothing else is bundled into the command.
- **The `.env` files** of `packages/db` and of each application come from their `.env.example`, with the database and the keys filled in: what `pnpm bootstrap` writes, without its Docker step, which is not run.
- **The tables follow the extension.** The first time, and when a file of `packages/db` changes, `drizzle-kit push --force` makes them in the test database. No migration file: the database is the author's throwaway.

## Diagram

```mermaid
flowchart LR
  cmd["extension dev / check"] --> cache["cache of the machine: Postgres 18.6 (fetched once, npm)"]
  cache --> pg["Postgres on 127.0.0.1:54329+<br/>data in .neithly-studio/postgres"]
  cmd -->|"roles app_rw / app_ro (pg of the project)"| pg
  cmd -->|".env files with DATABASE_URL"| project["test project"]
  cmd -->|"drizzle-kit push when tables change"| pg
  project --> pg
```

## Rejected

- **Docker required**: an author without it could not try an extension with tables.
- **An in-memory database (PGlite)**: another version of Postgres than the tool's, and roles that behave differently.
- **A migration per change**: `generate` asks questions on a rename, which a loop that installs at each save cannot answer.

## Consequences

- The first run downloads about 60 MB on Linux, 110 MB on Windows, and the packages of macOS are larger (about 340 MB unpacked).
- The command needs `npm` and `tar`, which come with Node and with the systems it runs on.
- As root (a container), Postgres runs as the user `nobody`: it refuses root.
