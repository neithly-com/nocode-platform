# 0095. One copy of the packages for every project, read only for them

Date: 24 December 2026. Status: accepted, built in part (the install of a project from the shared
store; the cleanup, the move of existing projects and the backup are tasks of #1688). The owner
approved it on 24 December 2026 after the diagram below.

## Context

Each project has its own pnpm store (`<home>/.pnpm-store`) and each branch folder hardlinks its
`node_modules` from it. For a generated monorepo (393 packages) that is about 558 MB per project:
1.1 GB for 2, 5.6 GB for 10. A store shared with hardlinks does not work between the system users
of the projects: the kernel (`fs.protected_hardlinks=1`) refuses a hardlink to a file of another
user that the linker cannot write, so pnpm copies (1.7 GB for 2 projects). A store everyone can write
would let one project change what another runs. Reflinks need XFS or Btrfs, which many installs
(ext4, Docker Desktop) do not have.

## Decision

Use pnpm's global virtual store (`enableGlobalVirtualStore`): the `node_modules` of a project are
only symbolic links into one store, `<workspaces>/.shared-store`. Measured with pnpm 12.16.1 on
ext4, in a container of the image's Node:

| Projects | Before | After (with a private index of 6 MB each) |
| -------- | ------ | ----------------------------------------- |
| 1        | 558 MB | 568 MB                                    |
| 2        | 1.1 GB | 577 MB                                    |
| 10       | 5.6 GB | 642 MB                                    |

- **Only the tool writes in the store.** A system user of its own (`p_sharedstore`, with the numbers
  that own the folder when the container is made again) fills it. The executor copies from the
  folder of a project into a scratch folder only the files that say what is installed: regular
  `package.json` files (never a link), the lockfile, and the settings of `pnpm-workspace.yaml` that
  the lockfile depends on (packages, catalogs, overrides, package extensions); the store, the
  registry, the hooks and the linker are not a project's to choose. The store user installs the
  lockfile there with `--frozen-lockfile --ignore-scripts --ignore-pnpmfile` and the server's
  registry (`NPM_REGISTRY`), with the default `minimumReleaseAge`: the delay applies where the
  download is. The scratch folder is then removed.
- **The project's user links, offline, from a view.** pnpm writes in the root of the store it is
  given (temporary files, the registry of projects, the SQLite index and its WAL). A project is not
  given the shared root: it gets `<home>/.store-view/v11`, its own folder, with a private copy of
  `index.db` and two links, `files` and `links`, to the shared packages. The private index is a copy of
  `index.snapshot.db`, which the store user makes after each fill (`VACUUM INTO`, a whole copy even
  while the index is in WAL mode; fills run one at a time), and it is made again at each install so
  that it lists what other projects' fills added (#1698). The install is
  `--offline --config.enableGlobalVirtualStore=true --config.minimumReleaseAge=0` (pnpm asks the
  registry for publication dates even offline; the filling install already refused the versions
  younger than the delay). A package that is not in the store fails the install: nothing is
  downloaded by the project. The store is not writable by any project: tested with two users, a
  project can neither write a file of it, nor remove or rename `files` or `links`, nor create in
  `links`, nor touch the index; a forged index only changes the project that forged it.
- **Why not install as the store user in the folder of the project.** It would read what the
  project wrote (`.npmrc`, `file:` and `link:` dependencies, `.pnpmfile.cjs`) and write
  `node_modules` where the project put them: tested, a project that makes `node_modules` a link to
  a folder of the store user gets the install written there. It would need a walk of the tree for links
  before each install, with a race against the project's own commands, and a list of settings forced
  off. The view needs none of this: what the project writes is written by its own user.
- **When the store does not serve, the project's own store does.** An install that resolves
  (`--lockfile-only`; `--no-frozen-lockfile` is first tried frozen through the store, which refuses a
  lockfile that is out of date, so the checks over drafts whose lockfile the preview wrote link from the store, #1924), a lockfile that is not a plain file or is out of
  date, a dependency from a file, a link or a URL that the store user cannot read, a package whose
  allowed install script must run (it is built in a folder the project cannot create in the
  store: tested, the script did not run), a failed link: the install is the project's, with its own
  `.pnpm-store`, as before, and says what is wrong if something is.
- **Mode.** `SHARED_PACKAGES` (`auto`, `on`, `off`; `auto` by default): `auto` is on where the projects have users of
  their own, as in the image; a developer's machine keeps one store per project. Nothing in a
  repository changes: the mode is a command-line setting, and the lockfile is identical with and
  without it (checked).
- **Existing projects, going back.** `node_modules` and `.pnpm-store` are caches of the lockfile. A
  project moves to the store at its next install; its old store goes after a first install from the
  shared one, and its `node_modules` is replaced (#1690). Going back is `SHARED_PACKAGES=off`
  and a reinstall; the shared store is then only disk space.
- **Backup.** The links are relative to the project and absolute to the store: a folder of a
  project copied alone is broken (tested), a restored `/data` holds. The packages are rebuilt from the
  lockfiles, so the backup of the volume leaves out the store, the views and every `node_modules`
  (done in #1691: the updater filters the tar stream of Docker's archive call, which cannot exclude).
- **Cleanup** (done in #1690). `pnpm store prune` removes nothing of `links/` for projects that are
  gone (tested), so once a day, after the inactive branches are swept, the executor reads what the
  projects hold: the links of their `node_modules`, then the links between the packages of the
  store. It removes the folders of `links/` nobody reaches and that are older than a day (a fill
  may have made one that no project linked yet), then the files only the store held (link count 1:
  the folders of `links/` hold the other names of the same files). This differs from the first plan,
  which read the lockfiles: the folder of a package is named by a hash that pnpm computes, not
  by anything a lockfile says. The index is left alone: a package it lists whose files are gone is
  fetched again by the next fill (tried with pnpm 12.16). A read that fails for any reason but a
  missing path stops the cleaning before it removes anything. Every pnpm command of a project that has a view runs with pnpm's check of the dependencies before a script turned off (`verifyDepsBeforeRun`): it would reinstall, replace the links to the view by a copy of each package and fetch them again into the project's own store. The links of a project go through its view, so each is resolved to its real path before the package folder is read; a link of a form the cleaning does not know, or projects installed through the store with no link into it, stop the cleaning before it removes anything and are logged. A folder removed by mistake is
  repaired by the next install: its fill makes the folder again and the link step puts the links
  back (tried, also offline when the files are still there). Installs run together; the cleaning waits
  for them and holds the next ones back, so that it never removes what a fill has just reused.
- **Existing projects** (done in #1690). A project with a `node_modules` made by its own store is
  switched by the next install through the store: pnpm replaces the folder with no question (tried).
  The project's `.pnpm-store` is removed by the daily cleaning, under the project's lock where no
  install of the project runs, once its view exists.

## Open risks

- The files of the store are readable by every project: a package one project installed is visible to
  another. Public registry packages only; a package from a registry of the project's own (its
  `.npmrc`) keeps the project's store.
- A project can fill the disk, through its own folder as today.
- Not tried: the whole image built and started with the executor inside (the install, the
  isolation, the typecheck and the build were tried in a container of the image's Node, as two
  users of the volume).

## Rejected

- A store per project (today).
- A shared store with hardlinks or copies (worse than today, or not isolated).
- Reflinks: XFS or Btrfs only.
- A shared store written by the projects (root mode 1777): it works, and leaves a shared WAL and a
  folder anyone can fill.
- The store user installing in the folder of the project (above).
- A hybrid for packages with scripts (shared plus project store): twice the cases to test.

## Diagram

```mermaid
flowchart LR
  subgraph Before
    A1[project A] --> SA[store A 540 MB]
    B1[project B] --> SB[store B 540 MB]
  end
  subgraph After
    X[store user: install of the lockfile, no script, delay kept] --> S[(shared packages, 540 MB)]
    A2[project A: links 2 MB + private index 6 MB] -.->|read only| S
    B2[project B: links 2 MB + private index 6 MB] -.->|read only| S
  end
```

## Tried in the image

The store was tried in the image built by the CI, with real system users and a project the generator
writes (the boutique fixture, `scripts/image-generated-project.sh`): the store filled from its lockfile
is 596 MB; each project that links from it takes 11 MB (10 projects: 706 MB in all); the same project
with its own store takes 603 MB (10 projects: about 6 GB). From the store, the first project
typechecks, builds its API and runs the tests that need no database, with no link replaced and nothing
fetched into its own store; a project cannot write the store; an own-store install over the links
(what an older image does) works. The replay of the failures (cuts, full disk, cleaning with a Dev
running, going back) found the defects fixed by #1750, #1751 and #1753. Not tried in the image: the
tests that need a database, and the start of Dev; they are checked on staging (#1763). Going back is
`SHARED_PACKAGES=off`.
