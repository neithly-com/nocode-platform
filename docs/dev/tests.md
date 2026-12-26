# Tests

| Kind                  | Where                                            | Needs                         |
| --------------------- | ------------------------------------------------ | ----------------------------- |
| Units                 | `*.test.ts` beside the code                      | Nothing                       |
| API, engine, executor | `apps/api`, `apps/executor`                      | `pnpm infra:up` (or `:local`) |
| Console               | `apps/web`, in Chromium, the API replaced by MSW | Playwright's Chromium         |
| End to end            | `apps/e2e`, in Chromium, WebKit and Firefox      | `pnpm infra:up`, a build      |
| Generated project     | `check-project`                                  | Docker, several minutes       |
| Linux only            | `pnpm test:linux`                                | `pnpm infra:up`               |
| Desktop application   | `apps/desktop/launch`, Playwright for Electron   | The Electron binary, a screen |

Without Docker (a cloud session, a machine without it), `pnpm infra:local` starts the same Postgres and
Valkey from binaries, on the same ports, with the same roles and databases: Postgres of the version of
`docker/postgres/Dockerfile`, fetched once from npm into `.infra/` unless it is on the `PATH`, and
`valkey-server` or `redis-server` from the `PATH`. It needs `psql` the first time, to make the roles.
`pnpm infra:local down` stops them; their data stays in `.infra/` until it is deleted. Then migrate the
database of the tests: `pnpm --filter @repo/db db:migrate:test`.

Tests use a database of their own, the one of dev with `_test`. Never run the e2e tests and the API
tests at the same time: they share it.

One file, or one test:

```bash
pnpm --filter @repo/web exec vitest run src/editor.test.tsx -t "commits"
pnpm --filter @repo/e2e exec playwright test layout.spec.ts --project desktop
```

## The desktop application

`pnpm --filter @repo/desktop test` runs the units. `pnpm --filter @repo/desktop test:launch` starts
the real application against a tool made of a few lines of Node: it needs the Electron binary
(`node apps/desktop/node_modules/electron/install.js`, once) and a screen (`xvfb-run -a` on Linux
without one). With `DESKTOP_PACKAGED=1` it starts the application that `pnpm --filter @repo/desktop dist`
unpacked in `release/`, as an installer would put it on the disk. `desktop.yml` does this on Windows,
macOS and Linux for each pull request that touches `apps/desktop`, and keeps the installers as
artifacts of the run.

To try an installer by hand (Windows), download `installers-windows-latest` from the run of
`desktop.yml` of the pull request, then:

1. Start the tool (installation guide, step 2), run the `.exe` and accept the SmartScreen warning
   (**More info**, **Run anyway**): the installers are not signed.
2. Open the application: the console of `http://localhost:8080` shows. Stop the tool and restart the
   application: the page that asks for the address shows, naming the one that failed.
3. Type another address (a server of yours): the console shows, and still does after a restart.
4. Click a link to another website in the console: it opens in your browser, not in the window.
5. Start the application twice: the first window comes forward. **File → Change the server…** asks
   for the address again. Uninstall it from the settings of Windows.

## In the CI

`.github/workflows/ci.yml` runs `pnpm check` split in jobs, in parallel:

- `ci`: the format, then lint, typecheck, test and build of every workspace but the tests of the
  console;
- `web-tests`: the tests of the console, in three parts (`--shard`);
- `e2e`: the end-to-end tests, in six parts; `bootstrap` and `images`: a fresh clone and the image.
  The three wait for `ci`;
- `generated-project`: a generated project, installed and typechecked;
- `check-project`: the whole check of the generated projects, with the tests of the workflow engine;
- `gate`: waits for all of the above and fails if one failed or was cancelled (a skipped one is
  fine). It is the check the merge queue of `dev` requires: requiring `ci` alone let a pull request
  through while the other jobs were still running or red.

The queue also requires `reviewer-approval`, which is not a job of the CI but a status that
`.github/workflows/review.yml` writes: green when the reviewer approved the last commit of the pull
request (ADR 0063). A commit pushed after the review has none, and waits for a second pass.
`.github/workflows/sign-review.yml` then posts that verdict again as the GitHub App of the agents,
`eunbi-the-ferret[bot]`, so that GitHub shows an approval by another account than the author (ADR 0073).
It runs from `main` only, with the key of the environment `eunbi`.

In the merge queue of `dev`, only `ci`, `web-tests` and `generated-project` run: `e2e`, `bootstrap`,
`images` and `check-project` already ran on the pull request, and repeating them for every entry
saturated the runners.

Each job keeps the cache of turbo (`.turbo/cache`) between the runs of a pull request, and starts a
new pull request from that of `dev`: a task whose inputs did not change replays its logs instead of
running. Before it is saved, the cache keeps only what the job used (`scripts/turbo-cache.ts`).

A first job, `changes` (`scripts/ci-changes.ts`), asks turbo which tasks the pull request affects:
`web-tests` and `e2e` run only when they can see the change. `images` runs when something the image is
made of changes: the API, the console or the executor and their packages (tests apart), the supervisor,
the updater, the user guide, the `Dockerfile` and the files it copies. `bootstrap` runs when
`pnpm bootstrap` can see the change: its script, `docker/`, an `.env.example`, or `@repo/db`,
`@repo/queue` and their packages. A new `COPY` of the `Dockerfile`, or a new file that the bootstrap
reads, goes in the lists of the script. `generated-project` and `check-project` run when the generator,
the definition, the extensions (`packages/extensions`, `packages/extension-sdk`) or the contract of
the admin API (`packages/schemas/src/admin.ts`) changes. A change of
the CI, of `package.json`, of the catalog or of the lockfile runs everything. On `dev`, `ci`,
`web-tests` and `generated-project` run, to fill the cache, unless the merge queue already passed that
very commit: the job `queue-tested` (`scripts/queue-tested.ts`) looks for a green run of this workflow
on the branch the queue made for the commit, and finding one skips those three, which the queue ran
on the same merge. Any other push (a commit the queue did not make, a run still going or red, a lookup
that fails) runs everything. `check-project` always runs on `dev`, to check together the pull requests
that passed apart: the queue never runs it. The cache that a skipped run does not save is the price:
the queue saves its own on a branch that pull requests cannot read. On `main`, everything runs.

The browsers of `web-tests` and `e2e` come with `.github/actions/install-browsers`. Their system
libraries are Ubuntu packages: when the mirror of the runner does not bring them in 5 minutes, the
action takes them from `archive.ubuntu.com` and says so in a warning on the run.

## The test plan

[The plan](../test-plan/README.md) lists each use case under eight conditions: nominal, bounds, invalid
input, dependency down, interruption, concurrency, environment, security. Each row names the test
that covers it, and a test checks that every test file is cited. One row holds one idea, in a
sentence or two: the details stay in the tests.

## Rules

- A fix starts with the test that fails without it. Check that it does fail.
- Test what a person sees or what a caller receives, not how the code is written.
- A test waits for a state, never for a time.
- Do not weaken a test to make it pass. If the expected behaviour changes, say so in the pull
  request.

## When one fails

- **In CI only**: `pnpm test:linux` first. File modes, process groups and symbolic links differ.
- **Only with the others**: something is shared, often the database or the storage of the browser.
- **After a dependency was added**: delete `apps/web/node_modules/.vite/vitest`.
- **The editor e2e under load**: run the file alone before you look for a cause.
