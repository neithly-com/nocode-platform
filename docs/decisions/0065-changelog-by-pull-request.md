# 0065. The changelog of a release by pull request

Date: 22 December 2026. Status: accepted, built (the setting of GitHub it needs is ticked by hand by the
owner).

## Context

`scripts/release.ts` made the tag and the GitHub Release, then wrote `CHANGELOG.md` straight to `dev`.
The rules of `dev` take a change only from the merge queue, and the token of a workflow may not bypass
them. The first release would have stopped there: announced, but without its image and its installers,
whose jobs need that one (#1088).

## Decision

1. **A pull request brings the changelog to `dev`**, from the branch `task/release-changelog`. It passes
   `gate` and the reviewer as any other (ADR 0063).
2. **A job of its own** makes it (`scripts/release-changelog.ts`), after the release and beside the
   image and the installers. Nothing needs it: its failure is seen, and holds nothing back.
3. **It adds every release the file lacks**, read from the GitHub Releases, not only the last one. A
   failure is made up for by the next release, and one pull request is enough for several.
4. **The CI is started by name** (`workflow_dispatch` of `ci.yml`). GitHub holds the runs of a pull
   request opened with the token of a workflow until someone approves them, and `gate` would wait. It
   makes an exception for a run asked for by name, whose checks are on the same commit.
5. **The script does not merge.** The approval and auto-merge stay with the reviewer and the agent that
   called it.

## Rejected

- **Letting GitHub Actions bypass the rules of `dev`.** Any workflow could then write to `dev`.
- **A personal token, or a GitHub App, for the pull request.** Its CI would start by itself, but a
  secret that can write to the repository would have to be kept and renewed, for one file.
- **No `CHANGELOG.md`**, the GitHub Releases being enough. It is what someone reads offline, or in a
  copy of the repository.
- **The changelog in the promotion.** A promotion carries no change of its own.

## Consequences

- The setting "Allow GitHub Actions to create and approve pull requests" must be ticked. Without it the
  branch is pushed, the job fails and its message gives the link that opens the pull request.
- A CI started by name has no base to compare with, so it runs every job for one Markdown file.
- The changelog of `main` is one release behind its GitHub Releases, as before.

## Revised on 25 December 2026: a line per pull request

The notes had a line per commit. For the first release (2,300 commits), that made notes that GitHub
refuses for their length, and lines that only their author understood.

- **A line is now a pull request**, by its title, whose type decides the section. A pull request titled
  `refactor`, `test`, `ci` or `chore` is not in the notes, even with a `fix` among its commits. One
  whose title has no type keeps a line per commit.
- **The documentation has no section**: most of it is about the repository, and a feature brings its
  guide.
- **A commit that breaks something is still listed**, whatever the title of its pull request.

Rejected: keeping a line per commit and showing only the first ones. What is cut would be chosen by
order, not by what matters.
