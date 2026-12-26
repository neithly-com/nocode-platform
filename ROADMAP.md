# Roadmap

Where Neithly Studio stands and where it is going. This page is a direction, not a promise: there
are no dates, and the order can change with what users report. Ideas and votes are welcome on the
[Discord server](https://discord.gg/fVkY9T5tPs) or in an
[issue](https://github.com/neithly-com/neithly-studio/issues).

Each item says what changes for someone who uses the tool. The decisions behind them are in
[docs/decisions](docs/decisions), and the full design in [docs/nocode/design.md](docs/nocode/design.md).

| Section                                 | Means                                          |
| --------------------------------------- | ---------------------------------------------- |
| [In progress](#in-progress)             | The release being built                        |
| [Next](#next)                           | The release after it                           |
| [Planned](#planned)                     | Later releases, and work not yet placed in one |
| [Ideas](#ideas)                         | Not decided: to discuss before any work starts |
| [Recently released](#recently-released) | What the last versions brought                 |

Each release has a [milestone](https://github.com/neithly-com/neithly-studio/milestones) with its issues.

## In progress

### [Release 1: extensions, permissions and packages](https://github.com/neithly-com/neithly-studio/milestone/1)

- **Packages from npm** added to a project from the editor.
- **Simple API routes** without a workflow, documented in Swagger and edited from the visual views.
- **Permissions** in the generated applications: roles, rights per table, scopes, profiles and named
  permissions.
- **More room for extensions**: their own screens, what they depend on, their icons and banners, a
  signed list of the official ones, and the existing extensions moved to the new format.
- **A new SDK for extension authors**: one typed way to write routes, tables, settings, screens,
  events and workflows, with one command to start, check and publish. Also translations, and a
  notice when an extension is no longer maintained.

## Next

### [Release 2: web applications](https://github.com/neithly-com/neithly-studio/milestone/2)

- **Front applications in React and Vite**, with a live preview of each branch and pages built on a
  drag-and-drop canvas.
- **Sign-in with Google, Discord and GitHub** in the generated applications.
- An **S3 extension** to store files.
- **Table types**, and a mark for the columns that hold personal data.
- **Lighter code in generated projects**, converted automatically from today's.
- **Soft deletion**, chosen table by table, with restore.
- The **editor and the console in two processes**, so that one does not slow the other down.

## Planned

### [Release 3: webhooks and a modular tool](https://github.com/neithly-com/neithly-studio/milestone/3)

- **One way of writing generated code**: the previous one is removed.
- A **Webhooks page**, for incoming and outgoing calls, with replay, and an immediate answer for HTTP
  triggers.
- **Simple alerts** and an **e-mail extension**.
- **Extensions that add to the tool itself**, and screens from community extensions, with a warning
  when you add one.
- **Settings presets** reused across workflows and routes, and a project menu that follows what the
  project holds.

### [Release 4: monitoring](https://github.com/neithly-com/neithly-studio/milestone/4)

- In the tool: the **logs** of the applications collected and kept, **checks of their public
  addresses**, and basic monitoring.
- As extensions: advanced monitoring, **incidents**, traffic and a **status page**.

### [Release 5: sharing and production](https://github.com/neithly-com/neithly-studio/milestone/5)

- **Private extensions** and **project templates** with default extensions.
- An **admin app in each project**: users, roles, export and deletion of personal data.
- **Protected updates of the tool**: the new version tried on a copy first, checks after the
  switch, encrypted backups every night, and an alert when the tool stops answering.
- **Rollback in one click**, test data, **Docker files** to deploy, configurable backups and a workflow
  engine that holds heavy loads.
- A **project created from an existing database**.
- Extensions for **Discord bots**, **feature flags** and a **secrets vault**.

### [Release 6: AI assistant](https://github.com/neithly-com/neithly-studio/milestone/6)

- **An assistant** inside the tool, an explanation of a failed run or incident, **interactive
  guides**, then several conversations at once.

### Later, not in a release yet

- **Extensions that build on npm packages**, or that work on a table you already have.
- **Passkeys** to confirm serious actions.
- **Linking a remote repository without an access token**, and linking a hosted application to the
  tool more simply.
- **An activity table in each project** (who did what).
- **Secondary environments** copied from a main one.
- **More in the editor**: commit history and undo, utility steps (round, variable, max), and
  middlewares before or after routes and workflows.
- **Ratings and download counts** of the extensions.
- **Installation tests** on real machines and servers.
- **A performance comparison** of the workflow engine with similar tools.
- **Stricter lint rules** on the code of the tool.

## Ideas

These need a discussion before anything is built. Comments are welcome.

- **More application types**: Express, Next.js, discord.js, Flutter.
- **Internal applications** that are deployed but not exposed to the internet: how the tool reaches
  their admin API, and what the console shows for them.
- **A showcase website** with the latest documentation and examples, and a **public read-only demo**
  kept busy by scripts that simulate real activity.
- **Data**: import of data from another tool, search indexing, AI features (vectors, RAG).
- **Nodes and graphs that depend on the type of application**.
- A **mobile target**, and **error handlers** for workflows.

## Recently released

- **Accounts and roles**, invitations, passkeys, sign-in with GitHub, and access project by project.
- **The editor**: a real code editor, reworked flowchart and stack views, richer steps, workflows that
  launch workflows, and tables with arrays, constraints and indexes.
- **Branches merged from the editor**, instead of merge requests
  ([ADR 0048](docs/decisions/0048-branch-merges.md)), and a page to fix a refused migration.
- **Extensions and their marketplace** ([ADR 0051](docs/decisions/0051-extensions-v2.md)): FastAPI,
  Django and Go applications beside NestJS, and modules such as sign-in.
- **Signed-in users and roles** in generated applications.
- **A new console**: project pages and groups, database screens, a guide inside the tool, a desktop
  application and an MCP server.
- **One Docker image**, for x86-64 and ARM, updated from the console.
