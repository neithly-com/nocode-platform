# 0105. Trying an extension in a test project while it is written

Date: 26 December 2026. Status: proposed, built, not published; the diagram below waits for the
owner's approval (AGENTS.md, major decisions). Completes 0051 and 0098.

## Context

`extension preview` draws the screens of an extension, and `extension test` runs its routes with no
project. Neither shows the extension where it really lives: installed in a project, among the files
the tool writes there, with its packages, its lock and a running API. An author found a mistake of
that kind only after publishing, or by cloning the tool.

## Decision

- **`neithly-studio extension dev [<folder>]`** makes a test project in `<folder>/.neithly-studio/dev-project`,
  installs the extension in it with the same code as the tool (`planInstallSet`, so the files, the
  lock, the packages and the runtime are the ones a real install writes), then runs the API of that
  project, which restarts by itself when a file changes.
- **A save installs again.** The folder is watched; after 300 ms of quiet the plans are built again
  and installed over the project as an update. Nothing is written when a file did not change, so the
  server restarts once and `pnpm install` runs only when a `package.json` changed.
- **The starter is the tool's own.** The command carries the base of the generator and the files of the
  runtime of the extensions in its single file (like the page of the preview), so an author needs
  neither a clone nor the generator installed. The generator gives its starter unformatted
  (`@repo/generator/starter-raw`): the formatter is a native library, left out of the command.
- **What the extension requires is installed first.** Found in the folders beside it, or given with
  `--with <folder>`; those they require come too. The registry is not read (#2060).
- **The settings a plan is for** are chosen with `--set name=value` (booleans and choices), else their
  defaults.
- **The project is hidden and ignored.** `.neithly-studio` starts with a dot, so `build`, `check` and the
  preview never read it, and it holds its own `.gitignore`.
- **An error names its file and its line.** A mistake in `extension.ts` is told `extension.ts:12 fails:
  …`; a mistake in another file is the problem `build` gives, with its path.

## Diagram

```mermaid
flowchart LR
  subgraph Author["The folder of the author"]
    src["extension.ts, src/, screens…"]
    hidden[".neithly-studio/dev-project"]
  end
  cmd["neithly-studio extension dev"]
  req["extensions it requires (beside, or --with)"] --> cmd
  src -- "watched, 300 ms" --> cmd
  cmd -- "starter of the tool (embedded)" --> hidden
  cmd -- "planInstallSet: files, lock, packages" --> hidden
  hidden --> api["API of the project (nest --watch)"]
  api -- "restarts on each write" --> call["The author's requests"]
```

## Rejected

- **A project the author makes by hand**, with `generate` and `add`: it asks for a clone of the tool,
  which 0098 set out to end.
- **A project in the temporary folder of the machine**: its packages would be installed again each
  time, and the author could not open it to see what was written.
- **Reading the registry for what is required**: needs the signed registry, the network and a
  choice of version; later (#2060).
- **A database in the test project**: an extension with tables is refused for now (#2061).

## Consequences

- The command grows by the base of the generator, 0.35 MB gzipped.
- `@repo/generator` becomes a dependency of the command, through `starter-raw` only.
- Running it needs `pnpm` and the network, as any generated project does.
