# 0090. Screens of official extensions, described as data

Date: 24 December 2026. Status: accepted, being built. Built: the format of a screen, its reading over a branch and its
changes, the signed registry, the page and the menu group of the console, a value written back as a
draft. Not yet: the declarations of documents and their schemas, the rule of the API that a screen
writes only its own documents, the restore action, the simulation. Complements 0051 and 0076.

## Context

An extension can bring tables, routes, nodes and hooks (0051, 0076), but no screen of its own. The
first real case is the permissions: four extensions (the base, the scope, the profiles, the named
permissions) share one screen, where each one adds its tabs, columns and fields. Official extensions
only for now, with a door left open to others that is not built.

The console is one static SPA shared by every project and served from one origin, with the session
of the person. Extension code runs only in the generated application, never in the tool.

## Decision

- **A screen is data, not code.** An extension describes its screens in files found by suffix, as
  its tables and routes are. They are plain JSON, `*.screen.json`, because the tool reads them
  without running anything (`*.document.json` and `*.slot.json` follow). The console reads them
  from the head of the branch plus its uncommitted changes, validates them with zod, and draws them
  with a closed, versioned vocabulary of components (`ui@1`). No extension code runs in the console.
  `engines.ui` and `permissions.screens` are added to the manifest.
- **Texts by key, one file per language.** A text of a screen is a key into the language files of
  the extension, `{ "key": "rights.title" }`, read in `locales/<language>.json` (flat or nested,
  plain text only, 200 characters at most). Adding a language is one more file. A plain string is
  also a text, written on the spot in one language (English by preference), and the older
  `{ "en": …, "fr": … }` is still read, so no extension breaks. The console takes the language of the
  person, else English, and never shows a raw key: a key with no text shows nothing. `check` makes a
  key missing from `locales/en.json` an error and one missing from another language a warning. The
  language files are hashed in the signed registry with the screens, so a text edited by hand
  hides the extension like an edited screen. The same rule is for the other texts of an extension
  (manifest, settings, blocks, slots) as each of them is read; only screens are built now.
- **Slots.** The tool offers versioned slots (`ui.project-page@1`, `ui.element-tab@1`,
  `ui.block-panel@1`, `ui.settings@1`) and an extension can open its own in a screen
  (`tabs.tab@1`, `matrix.column@1`, `settings.section@1`, …). A contribution says `at:
  "<extension>#<slot>@1"` and a `rank`; a slot is `multiple` or `single`. Depth is one level. A
  version `@1` stays available one year after `@2`. A contribution is never ignored silently.
- **Documents.** A `*.document.ts` declares a file, its zod schema and its default, stored in
  `packages/<key>/data/*.json`. The project owns that folder: an update never overwrites or merges
  it, a removal keeps it. A screen writes only the documents of its own extension, at a fixed path,
  with limits on size and depth. No `secret` type exists in a document.
- **The screen has no right of its own.** Each action is an API call under the session and the role
  of the person. Level 1 reads declared project metadata and writes own documents. Level 2, for
  official extensions only, may count rows of Dev (the simulation, last to build).
- **"Official" is checked by the tool, never claimed by the extension.** A registry of official
  extensions is signed with Ed25519 (private key kept offline by the owner, public key in the code of
  the tool), with a sequence number that only increases and a date of validity. It holds the SHA-256
  of each archive and of each screen file, and a revocation list. The instance recomputes the hash of
  the files as they are in the changes on every read, and never trusts a flag in the repository. A
  modified official screen is hidden, with an action to restore the official version. A contribution
  shows only if both its author and its host are official. `EXTENSION_SCREENS=official` (default) is
  the single switch that would open the door to others.
- **A stale registry** shows "not rechecked" and grants no new right; it never grants more.
- **Adding an extension commits nothing**: it writes its files in the changes of the branch the
  developer chooses (0020, 0025). The screen exists as soon as the files do and goes with them.
- **The tool writes the code of an access condition** (`@ForUser({ when: [...] })`); an extension
  declares only a type of condition, its value, and its evaluator in the application. A route that
  cites a condition of a removed extension refuses everyone.
- **The MCP and the assistant** get tools derived from the same documents and screens. They add no
  power: what the MCP can do today (0050) stays. The tool computes the badges (MCP, MCP read-only,
  assistant); an author cannot claim one. What stays forbidden to an AI: giving a role or changing
  Admin, reading or writing secrets, touching Staging and Production.

```mermaid
flowchart LR
  subgraph Project["Project repository (branch + uncommitted changes)"]
    S["*.screen.ts / *.slot.ts / *.document.ts"]
    D["packages/&lt;key&gt;/data/*.json"]
  end
  subgraph Tool["Neithly Studio"]
    R["Reader: validate with zod"]
    V{"Official? hash of the files<br/>vs the signed registry"}
    C["Console draws ui@1 components"]
    A["API: actions under the person's role"]
  end
  S --> R --> V
  V -- yes --> C
  V -- no / modified --> H["Hidden, restore offered"]
  C -- own documents only --> A --> D
```

## Rejected

- **Extension React code loaded in the console**: same origin and session as the tool, a supply-chain
  risk, and a compiled package the project would have to hold.
- **A page in a sandboxed frame**: the right door for others later (no `allow-same-origin`, a
  message bridge on the same actions and rights), not built now. A separate origin does not suit
  Cloudflare Access, which refuses ports.
- **A hard-coded list of official repositories**: forgeable by a fork, and a change of the list is a
  release of the tool.

## Consequences

- Official extensions can bring a screen without a release of the tool, and the tool never runs
  their code. The cost is a vocabulary to keep stable (`ui@1`) and a registry to sign.
- The real signing key is made and kept by the owner; tests and development use a test key.
- The display in the console follows the mockups the owner approves
  (`maquettes/ecrans-extensions/`); the simulation follows
  the process diagram the owner approved.

## Simulation

A `simulate` component asks what a role and some profiles could do. The count runs on the rows of
Dev, by the code of the extension in the app (revision 28 of the admin API, `simulate/:extension`,
read only, Dev only, official extensions only: the signed screen is the declaration). Points
settled with the owner's choice of a real database:

- What turns on a person (their own rows, their group's) cannot be counted from a role and profiles:
  it is answered `depends`, and a person may be given as an option.
- The screen says the rules counted are those running on Dev, and how many draft files of the
  extension are not deployed yet.
- A count is bounded in time (8 s in the app, a little more in the tool): the answer says `too-long`
  or `approximate`, never holds Dev.
- The answer is cut by a closed schema: numbers and a few words, never a row or a value.

### Diagram: the simulation

```mermaid
flowchart TD
  A["Console: a screen with a simulate component<br/>role and profiles chosen, Dev only"] --> B["Tool API: POST extension-screens/simulate<br/>official extension? screen holds a simulation?"]
  B -->|"admin key of Dev, read only"| C["App of Dev: POST /admin/v1/simulate/:extension<br/>(revision 28, ADMIN_SIMULATION=on)"]
  C --> D["The simulator the extension registered<br/>runs its own can() on the rows of Dev, 8 s at most"]
  D -->|"numbers and closed words only"| E["Tool relays it, checked again by a closed schema"]
  E --> F["Console draws visible / total, four actions,<br/>and says which rules were counted"]
```

### Diagram: before and after

```mermaid
flowchart LR
  subgraph Before
    X1["Extension: plans, nodes, settings"] --> X2["Tool draws only its own screens"]
  end
  subgraph After
    Y1["Official extension: *.screen.json, *.document.json, locales"] -->|"signed registry, hashes recomputed"| Y2["Tool reads them from the branch and its drafts"]
    Y2 --> Y3["Console draws them with ui@1, no extension code runs"]
    Y3 -->|"documents as drafts of the branch, never a commit"| Y1
  end
```

## Choosing a row, and the scenarios

Two choices made on 24 Dec 2026, with the coordinator for the owner:

- A `picker` gives a screen a row of a table of the app (a person). Its value lives in the address
  of the page, never in a document, so a look at a person leaves no draft on the branch; the console
  reads the rows on Dev with the right of the database pages, and a secret or private column can
  neither label nor search. Rejected: a `select` field that writes the person into a draft.
- Scenarios of a simulation will be one `scenarios.json` per extension, in its `data/` folder, with a
  stable order and an id per scenario so that a diff stays readable; it holds the id of a person,
  never a name or an e-mail. Rejected: one file per scenario. Built (`scenarios` of `simulate`); saying
  when that person no longer exists is a follow-up.

## The sequence of the registry is kept in a file

The highest `sequence` of the registry accepted is kept in `extension-registry-sequence`, in the
directory that holds `EXTENSIONS_DIR` (`/data` in the image), written whole then moved into place.
A file, not a table: nothing else needs a database for it, and it spares a migration. A file that
cannot be read or is not a number gives no registry (nothing official) until it is put right; one
that cannot be written is logged and the number stays in memory. That directory must be writable
outside the image too, else a restart forgets the number.

## The registry reaches each installation by itself (#1787)

The public key is the default of the tool and the signed registry is read from the site of the
registration repository, about hourly, kept on disk and checked on each read. Validity: 180 days,
renewed by the owner with the same command (a reminder a month before the end). A registry past its
date or that never came only hides the screens: the tool works without them. A revocation is known
at the next read, so the validity weighs only on an installation that can never reach the site.
Left for later: the copy of the registry in the image (#1896); the reminder before the end is an Action of the registration repository (neithly-studio-registry#7). Rejected: a setting to make by hand on each installation (nobody would), and the registry only in the
image (a revocation would wait for a release).

```mermaid
flowchart LR
  O["Owner, offline key: registry.ts sign"] -->|registry.json committed| R["neithly-studio-registry: Pages, beside index.json"]
  R -->|"read about hourly"| T["Installation: check signature and sequence"]
  T -->|"checks out"| K["Kept copy on disk"]
  I["Copy in the image"] -.->|"no copy yet"| K
  K --> S["Screens: official or hidden"]
```
