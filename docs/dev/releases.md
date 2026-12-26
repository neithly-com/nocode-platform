# Releases

| Branch    | What it receives                                             |
| --------- | ------------------------------------------------------------ |
| `dev`     | Every approved pull request, by the merge queue              |
| `staging` | A promotion of `dev`, made as soon as the checklist is green |
| `main`    | A promotion of `staging`, decided by the owner               |

A promotion moves a branch forward to a commit of the one before it, with no change of its own: to
`staging`, a fast-forward push that the CI of `dev` makes at the end of a green run; to `main`, a
pull request.

The rules of the repository (Settings > Rules, [ADR 0063](../decisions/0063-required-review-and-protected-branches.md))
refuse a forced push to `staging` and `main`, and their deletion. `staging` moves forward by a push of
`dev`, a fast-forward. `main` refuses any direct push: its promotion is merged on GitHub, with "Create a
merge commit" (a squash or a rebase would rewrite the commits, and the next promotion would show them
all again).

## Before a promotion

To `staging`, the CI of `dev` goes through this list by itself and promotes as soon as every point
holds; to `main`, the release agent does, then reports and waits for the owner. Anything red stops
both.

1. The CI of `dev` has finished, green, on the commit to promote.
2. `pnpm turbo run e2e` passes: the CI of each pull request ran it. `check-project` passes too if
   `packages/generator` (its engine included) changed since the last one.
3. List the migrations it brings, and say which ones touch existing rows.
4. Say what changes for existing projects: a new `ADMIN_REVISION`, code of the tool to update.

### To `staging`

Nothing to do: the job `promote` ends each green run of the CI on `dev`. It leaves the checklist as a
comment on the promoted commit, then starts what a push to `staging` would: the CI (with the
e2e, for the pull request of the release), the image, the installers and the Roadmap project. The CI of `dev` runs one commit at a time and skips to the newest, so `staging` can receive
several merges at once.

If that job fails before `staging` moved, promote by hand, with the command below. If it moved but
something did not start (`ci.yml`, `image.yml`, `desktop.yml` or `project-status.yml`), start it by
name: `gh api -X POST repos/neithly-com/neithly-studio/actions/workflows/<file>/dispatches -f ref=staging`.
Running the job again works too, but only when no newer run of `dev` waits: it would take its place.

```bash
pnpm promote            # the last commit of dev
pnpm promote <commit>   # another one
pnpm promote --dry-run  # the checklist only, nothing is pushed
```

The command (`scripts/promote.ts`, ADR 0064) waits for the CI of `dev` by itself, up to 90 minutes:
start it once and let it end. It then pushes `staging` and leaves the checklist as a comment on the
promoted commit. If the CI is red, it promotes nothing: fix `dev`, or run the failed jobs again when
an unstable test is the cause, and open an issue for that test.

When the generator changed, it looks for a job `check-project` that passed in that CI. If there is
none, it stops: run `pnpm --filter @repo/generator check-project` on the commit, then
`pnpm promote <commit> --check-project-passed`.

A push by hand is no way around: the rules of `staging` refuse a commit without the status `dev-ci`,
which the CI of `dev` posts when it is green.

## The release

Merging a promotion into `main` makes a release by itself (`.github/workflows/release.yml`): a tag
named by the day (`v2026.12.19`, then `v2026.12.19.2`), a GitHub Release whose notes list the
features, fixes and performance changes it brings. The title of each pull request is a line of the
notes, and its type decides the section: write it for the people who use the tool. Its commits are left
out, except those that break something. The scope gives the area it is listed under
(`AREAS` in `scripts/release.ts`), and a long section folds its areas.

The notes are the section `## Summary` of the pull request of the promotion, followed by a link to
the commits, which are not listed. Whoever prepares that pull request writes it for the people who
use the tool, in English: a sentence on what the release is, a screenshot (with its full address, at
the tag or on `main`), `### What's new` with five to eight things in plain sentences, and
`### Before you update` with what changes for them. No package, script or pull request names. Its
headings are `###`: a `##` one would end it. Without "Before you update", the breaking changes of
the commits follow the summary. Without a summary, the notes list every change.

[ROADMAP.md](../../ROADMAP.md) is brought up to date at the same time, before the owner is asked to
approve: visitors read it on `main`, so a release is the only moment it can change for them. What
the release brings leaves the sections of the work to come for "Recently released", and what started
since moves to "In progress". The change goes through a pull request to `dev`, then `staging`, so
that it is part of the promotion. The Roadmap project says what is done; the order of what comes
next is the choice of the owner.

Three jobs follow, none of which waits for another: the image, the installers of the desktop
application, and the changelog. The last one (`scripts/release-changelog.ts`,
[ADR 0065](../decisions/0065-changelog-by-pull-request.md)) opens a pull request to `dev` from the
branch `task/release-changelog`, with the notes of every release that
[CHANGELOG.md](../../CHANGELOG.md) lacks. It reaches `main` with the next promotion.

- **Merge it** as any other pull request: the reviewer approves it, then auto-merge. Its CI starts by
  itself.
- **It needs a setting**: "Allow GitHub Actions to create and approve pull requests", in Settings >
  Actions > General. Without it the job fails and gives the link that opens the pull request by hand.
- **If a job fails**, use "Re-run failed jobs". "Re-run all jobs" would make a second release. A
  changelog left aside is made up for by the next release.
- **If no job started** (the run says `startup_failure`, with no log), the workflow itself was
  refused, and a run started again would play it as it was at the merge. Fix the file, bring the fix
  to `main`, then run Release by hand (Actions > Release > Run workflow, on `main`) with the number
  of the promotion. It refuses a promotion that has a release already.
- **A promotion whose release failed** is carried by the next one: its notes start after the last
  promotion that has a release (or, if none, after the last merged before `release.yml` was on
  `main`), and its body lists each promotion it carries (`Promotion: #n`).
- **The notes of a very long promotion are cut** to fit the 125,000 characters that GitHub takes in a
  release: each section keeps its first lines and links to the commits of the promotion for the rest.
- **A workflow that calls another** must give each of its jobs at least the `permissions` that the
  called ones ask for, even a job that is skipped: `scripts/workflow-permissions.test.ts` checks it,
  as no pull request runs `release.yml`.

## The packages of npm

`@neithly-com/sdk` (`packages/extension-sdk`) and `neithly-studio` (`packages/cli`) are what an author of an
extension installs ([ADR 0098](../decisions/0098-packages-for-extension-authors.md)). Their `build`
writes each in its `dist`, and the CI packs them, tries them outside of the repository
(`node scripts/npm-packages.ts`) and keeps the two files with its run. **Nothing publishes them yet**: that waits for the
account of the owner on npm ([#1942](https://github.com/neithly-com/neithly-studio/issues/1942)).

Each has a version of its own, in its `package.json`: raise it in the pull request that changes what
an author sees, with `VERSIONS` of `packages/cli/src/versions.ts` (a test compares them).

## The image

The root `Dockerfile` makes one image that holds Caddy, the API, the execution server, PostgreSQL
and Valkey. `apps/supervisor` starts them, and everything that must be kept is in `/data`.

```bash
docker build -t neithly-studio .
docker run --rm -p 127.0.0.1:8080:80 -v neithly-studio-try:/data neithly-studio
```

`.github/workflows/image.yml` publishes it at `ghcr.io/neithly-com/neithly-studio` (ADR 0040): each
release at its tag and at `latest` (called by `release.yml`), each push to `staging`, and a run by hand on `dev`, at
the name of the branch (a merge to `dev` builds no image and no installer: nothing in the CI reads them). The build gets `TOOL_VERSION`, `TOOL_COMMIT` and `TOOL_CHANNEL`, which the API
compares with GitHub to tell a newer version. An image built by hand has none.

The first time, make the package public in its settings at GitHub.

## Migrations

The API applies the pending migrations when it starts, and there is no way back: make a copy of the
database before each update, as the [guide to updates](../user/updates.md#update) says. A new
major version of PostgreSQL does not read the data of the one before: dump, then restore on a new
volume.

## Dependencies

All versions are in the catalog of `pnpm-workspace.yaml`. Renovate proposes the updates, at least a
day after their release. Drizzle stays on its `rc` channel until 1.0.
