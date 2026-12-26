# 0089. Packages of a project: searched, previewed and changed as drafts

Date: 24 December 2026. Status: accepted, in review. The owner approved the plan and the mockups on
22 and 24 December 2026, and on 24 December the schema of the change as drafts (the person keeps the
control of the commit) (`docs/nocode`-style mockups: the package page opens in the editor's main
pane, as an extension does in VS Code).

## Context

A project is a pnpm monorepo. Adding a library today means editing `package.json` by hand: the
manifests, the lockfile and the choice about install scripts must agree, or the next install fails
(pnpm 12 stops with `ERR_PNPM_IGNORED_BUILDS` on an install script nobody ruled on). A package
can also be hostile: a name close to a popular one, a fresh version, a script that runs at install,
a source that is not the registry.

## Decision

- **A change is drafts, the commit is the person's.** Adding, updating or removing a package writes
  three drafts together on the branch: the manifest (the exact version that was checked, never a
  range), the lockfile, and the decision on install scripts in `pnpm-workspace.yaml`. Nothing is
  committed. They are saved in one call, so they share a date and giving up one gives up all of
  them, the authorization of a script with them. A second change works over the drafts of the
  first. The executor works the files out over the drafts in the folder of the drafts and a pnpm
  that resolves and runs no script.
- **One commit, never a lockfile behind.** When the branch holds a draft of the lockfile, a commit
  takes every package draft together (manifests, workspace file, lockfile) and the API refuses it
  unless the executor shows that the lockfile holds what the manifests ask
  (`pnpm install --frozen-lockfile --lockfile-only`). The tool then writes no second commit for the
  lockfile. The version and the fingerprint checked when the package was added are those of the
  lockfile, so those installed at the commit. A hand edit of a manifest with no lockfile draft keeps
  the earlier behavior: the commit, then the lockfile in a commit of its own.
- **Autocomplete without a commit.** After a change the executor installs the packages, scripts
  left out, in the folder of the drafts, and the editor's TypeScript reads that folder while the
  branch holds a draft of the lockfile (`drafts=packages` on the language server address). The
  package is proposed at once. A drafts folder that could not be installed leaves the drafts good
  and tells it: the editor lacks the package until the commit.
- **Preview before change.** The executor resolves the version, the size, the types, the
  dependencies it adds and the install scripts of the package and of its dependencies, without
  installing anything. The console shows it on the package page, with the readme.
  The readme is the author's text: it is drawn as npm draws it (HTML blocks, badges, tables, coloured
  code) by a Markdown library whose HTML goes through the GitHub allow list (no script, style, frame,
  form or event handler, every `id` prefixed), its links open in a new tab, and its images load over https only,
  without a `Referer`. An image still shows its host the reader's address and the time; a proxy of
  the API would hide it and is left for later (#1642).
- **Install scripts are blocked by default.** Every script found is written as blocked in the
  `permissions` block of `pnpm-workspace.yaml`, in the same commit. Only an admin allows one, per
  package. The generated projects install with `--ignore-scripts` in their image: the preview says so
  for a package that needs its script.
- **Sources.** Only registry packages, named by the rules of npm and a semver version or a known
  tag. Git URLs, `file:`, `link:`, `workspace:` and tarball URLs are refused by the API and the MCP.
  The `.npmrc` of the repository is not read when a change is worked out.
- **The registry is one address for the installation**, set on the server (`NPM_REGISTRY`, http or
  https, the public registry by default), never by a project or a user. The search, the page of a
  package and the work out of a change use only that address: the `.npmrc` of the branch is
  rewritten, in the scratch folder of the drafts (the file is removed first, so a link is never
  followed), keeping the settings that shape the resolution and dropping any registry, proxy,
  certificate or credential, then the line that names the server's address, so a registry or a
  token written there for a scope is neither used nor sent; the installs of the project itself (the
  editor's, the lockfile job) keep its own `.npmrc`: they run as its system user with `--ignore-scripts`, like any of its commands; `.pnpmfile.cjs` is ignored, as it is
  code. A package of a registry of its own is added by hand. What the registry answers is read
  within a limit as it arrives, and a redirect is followed only inside the registry's own host.
- **Roles.** A reader sees the packages. A developer adds, updates and removes. An admin also
  allows install scripts. The server checks it, the console only hides. The same rule holds for a
  commit: one that takes `pnpm-workspace.yaml` is accepted from anyone but an admin only when the
  blocks that decide on install scripts cannot allow one, as plain booleans in plain maps; a new
  allowance, an anchor, an alias, a merge key, another shape, or a file that cannot be read is
  refused. A file already written in a refused form therefore refuses every later commit of a
  non-admin on it, until it is changed back or an admin commits; a softer rule needs an issue of its
  own. No account is no admin. This holds for what is done in the tool (the packages screen, the
  API, the MCP, a commit of the console): a push from an external Git is not checked, and a
  developer already runs code of their own under the project's system user.
- **Known flaws and licences.** The preview shows the advisories of the chosen version and its
  licence. Like npm, a critical flaw does not block: the console asks a confirmation and offers the
  fixed version first. A strong-copyleft licence (GPL, AGPL) or none is flagged. A name close to a
  very popular package, a version under 7 days old, a package with few downloads or a deprecated
  one is flagged too. The minimum release age of pnpm (24 hours) stays, with no exception.
- **Removal.** Before it, the executor lists the files of the branch that still import the package;
  the console asks a confirmation if there are some. A package a generated file needs is `required`
  and cannot be removed. Removing an extension removes the packages only it used.
- **Log.** Until the activity journal of a project exists (#1453), the trace is the commit that the
  person makes, with its author and its date. The journal will
  list them once it exists.
- **Limits.** Not built in this first version: a rate of changes per project and a maximum added
  size. The lock of the branch already runs the changes one after the other.
- **Advisories.** The page asks the bulk audit of the registry for the version shown. A critical
  flaw is a confirmation only, since npm does not block it. A registry that cannot answer says so
  (unknown, not none). The fixed version is not offered: the audit gives the vulnerable range only.
- **Same tools for an AI.** The MCP gets `search_packages`, `add_package`, `update_package` and
  `remove_package`, with the same checks and the same rule: drafts, committed with `commit_changes`. It cannot allow a script: it receives a refusal that says
  who can.
- **Stacked changes and giving up.** Each change is given up with the files of its own call.
  When one is given up while another is pending, the lockfile and the decisions on scripts are
  worked out again over the drafts that are left (`packages/relock` of the executor), so the first
  change keeps a lockfile that holds it and nothing of the second. With no manifest left, the
  lockfile and the decisions go too. The decisions already in the kept `pnpm-workspace.yaml` draft stay; an allowance written in the
  same call as the change given up goes with it, and the script is blocked until an admin allows it
  again. If the work out fails after the give-up, the lockfile still holds both changes: the commit
  refuses it, and giving up a package draft again runs the work out again.
- **Allowing a script later.** A package blocked by an earlier change may be allowed by an admin
  from its page, with the same checkbox, applied to the version in place. Only the packages the
  admin names are decided again. A `remove` takes the entry of the package out of `pnpm-workspace.yaml` once the lockfile no longer holds it (`staleDecisions`).
- **The logo of a package** (#1642, first step) is the avatar of the GitHub owner of the repository the package declares, since npm has no icon. The executor reads it (`packages/logos.ts`): the repository from the small document of the latest version, the owner from the GitHub API, the picture by its account id, at 64 px, and gives it to the console as a `data:` URL, so the browser calls no third-party site. Only two GitHub hosts are asked and never followed to another; the picture is bounded and must be a PNG or JPEG. A miss is a box, never an error. A logo is kept a day, a miss an hour (the API allows 60 unauthenticated requests an hour). Images inside a readme are a later step of the same issue.
- **The collaborators of a package** (#1891): npm gives a name and an address and no picture. The picture is the one Gravatar holds for the address, as npm's own pages show it. The executor asks for it (`apps/executor/src/packages/avatars.ts`) with the SHA-256 of the address only, over a bounded read of a PNG or JPEG that shares its core with the logos (`remote-image.ts`), and the console receives a `data:` URL or null and draws the initials. The address stays on the server (the details of a package give names only), and the browser calls no third-party site. Gravatar is the one other service the tool asks for; with a private registry the collaborators are still listed, with the same pictures, since the address comes from that registry. The downloads are a year of weeks summed by the executor from the days npm counts.
- **The store shared between projects** is decided in ADR 0095.

## Diagram

```mermaid
flowchart TB
  A["The user searches a package and chooses where to install it"]
  B["The executor resolves version, size, scripts and flaws, installs nothing"]
  C["The user confirms; a script stays blocked unless an admin allows it"]
  D["Three drafts: manifest (exact version), lockfile, script decision"]
  E["Packages installed in the folder of the drafts, scripts left out"]
  F["TypeScript reads it: suggestions in the code and in the fields"]
  G["The person commits the three together, or gives them up together"]
  H["The commit is refused if the lockfile is not what the manifests ask"]
  X["npm unreachable or version refused: nothing changes, the message says why"]
  A --> B --> C --> D --> E --> F --> G
  G -.-> H
  B -.-> X
```

## Consequences

- New routes on the API, relayed to new routes of the executor (contract change, `operationId`s
  `searchPackages`, `readPackage`, `changePackage`, which answers with the drafts it wrote).
- **Popular packages (24 Dec).** With no search, the Packages tab lists what npm ranks highest for the
  frameworks of the project (NestJS for an API, React for a web app), `popularPackages`. npm has no
  list of the most popular packages as a whole, only its search by keyword; the executor asks it for
  `keywords:<framework>` with the score weighted for popularity alone, and shows its order and its
  downloads of the last week, with no hand-picked list. Only a framework from a fixed list goes to npm,
  never a project name. The answer is kept an hour in the executor.
- **Versions shown.** The installed list shows the version the lockfile resolved, `catalog:` and
  `workspace:*` read through, the range asked in the tooltip; a package not yet in the lockfile shows
  the range's own version, and says so.
- `pnpm-workspace.yaml` of an existing project is read, never assumed.
- A package that needs its install script works in Dev but not in the image; the preview warns.
- Disk: each project keeps its store for now, and the folder of the drafts holds its own install
  while a package change is pending (hard links to the store, so little more than the links).
