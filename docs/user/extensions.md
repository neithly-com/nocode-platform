# Extensions

An extension teaches the tool something new: another kind of application (FastAPI), or code to add to your applications. It is installed once for the whole instance, and every project can use it.

## Extensions of your instance

**Extensions**, at the bottom of the sidebar, shows each one as a card; a card opens the page of the extension (documentation, versions, applications that use it, removal).

![The extensions installed](images/en/extensions-installed.webp)

The tool comes with none: NestJS and Vite are its own. The official extensions are in `neithly-com/neithly-studio-extensions`.

## Install from the marketplace

**Discover** lists the public registry `neithly-com/neithly-studio-registry`. Search by word, or by who stands behind an extension (official, verified, community).

1. Open an extension to read what it asks for (tables, routes, variables, addresses).
2. Choose **Install**. It takes the newest version your tool accepts; when the newest needs a newer tool, the page says so. The button then shows a ring and **Installing 1.1.0…**, the page and the card of the extension say "Installing…" wherever you open them, and the work goes on if you leave the page. If it fails, the button says **Try again**.

The page puts what it says on the left and, on the right, what the tool knows: version and date, type, author, licence, the tool it needs, links (website, repository, issues, release notes) and how many versions came out each month. On a narrow window, that column goes under the text. It never lists the projects that use the extension: the **Applications** tab does, only those you can reach.

The **Versions** tab lists every version of a listed extension, grouped by major version, with a search and a box to show the pre-releases. Each row says its date, whether it is the installed or the latest one, whether it carries a known flaw, and how big a jump it is (major, minor or patch). Press a row to read its release notes, what it asks of other extensions and of the tool. The latest version has a main button; an older one offers **Go back to** it, after a question, because going back can remove what a newer version added. A version the registry revoked offers no button at all.

The **Dependencies** tab says what the extension gives, then what it needs as a table: the name (press it to open that extension), the range asked, the version the project has and a state (present or missing) when a project is open, then what it does not go with and what it adapts to.

A version the registry revokes is marked on its card, and its page asks you to update it.

## An extension that is not maintained

Its author, or the registry when the author no longer answers, can say that an extension is **unmaintained**, with a sentence and the extension to use instead. Then:

- its card in **Discover** is a little dimmer, goes after the others and carries an amber **Unmaintained** chip with the one to use instead; **Hide unmaintained extensions** takes them off the list, and the search still finds them;
- the same chip is on its card among the installed ones, and its page opens with a notice that says who said it and when, what they wrote, and how many applications of the project use it, with a button to the extension to use instead;
- adding it to a project shows the notice first. **See** the other extension is the main button; **Add anyway** stays.

If another extension of the project needs it, its page says which one, and that removing it would block that one: remove that one first, or replace it. An extension you add that needs an unmaintained one shows the amber mark next to it in the list of what is added, and in its **Dependencies** tab.

Nothing is blocked or removed: an unmaintained extension keeps working, and the projects that use it do not change. It only gets no more fixes.

A small dashed chip, **No release for 14 months** or **No version fits this tool**, is only a hint the tool sees by itself. It declares nothing and changes neither the order nor the notice. The state is read from the registry each time you open the page: if the registry does not answer, nothing is shown rather than guessed. Authors: see [Write your own](extensions.md#write-your-own).

## Import from GitHub

Only an admin installs, updates and uninstalls extensions. Anyone who writes adds an installed module to
their projects.

1. Choose **Import an extension** and give a public GitHub repository, at its latest version or one you choose.
2. Pick an extension in the list (each is named by its folder, such as `app-kinds/fastapi`), then install it.

> An imported extension is marked **Not listed**: nobody checked it.

An extension is known by its owner and its name (`neithly-com/basic-auth`). One that needs a newer tool, or brings an application type whose name another one has, cannot be installed: the list says why, and offers an earlier version when one works.

## Add a module to a project

A module adds code to the applications of a kind (NestJS), such as routes, tables or a way to sign in.

![The window that adds a module to a project](images/en/extensions-add-module.webp)

1. With the project open, open the module and choose **Add to the applications of** the project.
2. The window goes by steps, each there only when it has something to ask. **Where to add it**: a warning comes first for an extension that is not official (its code runs in your application, with your data and secrets: add it only if you trust its author, and read its code through the link). Then pick the branch (a protected branch is greyed: it receives no module, update or setting) and the applications. **Names that disappear**, when an update loses some (see [below](extensions.md#names-an-update-no-longer-has)). **Settings**, when the module has some. **Tables**, when the module brings some: name the table and give each column the name it will have in the database, with its type beside it (with several tables, each is a section folded by a chevron, the first open); only the names in the database change, so the extension keeps working, and an update keeps yours. **Services**, when the module asks for some (see [below](extensions.md#services-an-extension-asks-for)). **What it brings**: what the module would write, by kind (what it plugs into, tables, routes, variables, packages), each kind folded by a chevron once the list is long.
3. The tool adds the files as drafts of the branch you picked. It commits nothing: read the changes in the editor, then commit them like any other change. If a file it writes was saved in the meantime, from another tab for instance, nothing is written: start again.

Before writing, the last step shows the files, tables, routes and variables. **Plugs into** says what else of the application the module reaches, and which modules come before or after it there:

| It plugs into                | What it can do                                        |
| ---------------------------- | ----------------------------------------------------- |
| **Every request of the API** | Answer in place of your routes                        |
| A **NestJS module**          | Change anything in the API: add only a trusted author |

| The module is refused when…                           | What to do                                                                                      |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| It plugs into something the application does not have | Nothing is written                                                                              |
| Another module already answers one of its routes      | Give that route another path from **Routes** of the module already there, merge, then add yours |

The code goes to `packages/`. Once merged, its tables and routes wear a tag with its name.

The nodes a module brings are called from the code of a workflow as typed functions, by the name of the module: `BasicAuth.hashPassword({ password })`, with `import { BasicAuth } from "#src/extensions"`. The tool writes that file and `packages/extension-sdk` again on each change of an extension: do not edit them. Steps that still call `runExtensionNode(…)`, the older form, are turned into these functions in the same branch when the tool can tell they mean the same; the others keep working as they are.

## Names an update no longer has

A new version may remove or rename a table, a column, a variable or a setting. The update then has the step **Names that disappear**:

- **What the tool finds**: each name of your project that the new version no longer has, and what is lost if you do nothing. A name you gave yourself stays, so it is not listed.
- **Notes from the author**: their changelog for each version between yours and the new one. The newest is open; a closed one that speaks of a listed name says which. When they wrote nothing, a link leads to their repository.

The tool renames nothing for you. For a table or a column that was renamed, choose **Rename of…** when the tool writes the migration: the rows are kept. For a variable, copy its value under the new name in each environment.

## Services an extension asks for

An extension can ask the project to send an e-mail, keep a file, notify a person or question an AI model. It never knows who does it: the project chooses once, for all its extensions, and agrees to each of them.

| Where                                         | What you do there                                                                                                                                                                       |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The **Services** step, when you add or update | Each service has a switch, on at the start: confirming the window is your agreement. One the new version asks for the first time comes first, marked **New**. One you refused stays off |
| **Settings** of the extension's page          | The same switches for one extension, with its applications and its settings, written as drafts of the branch once what they change is shown                                             |
| **Project settings**, then **Services**       | Every service asked for on a branch: who answers, and which extensions may use it. Each choice is written as a draft at once                                                            |

- **Who answers** is an extension of the branch that can (one that sends e-mails, for instance), **Code of the project**, or **No one**. With the code of the project, the tool adds a file to fill in, such as `apps/api/src/email.answer.ts`, once.
- A service you refuse, or that no one answers, does not stop the add: each call fails with a message that points to the setting. An extension answers only in the applications it was added to.
- An extension added in another way than the window, by an assistant for instance, waits for your agreement.
- Removing the extension that answers a service names those that use it.
- When the branch has an older version than the tool, only the services change in **Settings**: update the extension on the branch to change the rest. To take it out of a single application, remove it, then add it to the others.

## Extensions that need or exclude each other

An extension can say what it needs, what it does not go with, and what it adapts to. The dialog shows the result before anything is written:

| The extension says…       | What happens                                                                                                                                                         |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| It **needs** another one  | The other is added with it, in a version that suits both. The dialog lists them all (a dependency of a dependency is added too, down to two levels)                  |
| It needs **a capability** | A capability is a service such as `auth.user@1`. If one extension already gives it on the branch, it is used; if several can, you pick one in the dialog             |
| It **does not go with** X | Nothing is added while X is on the branch. An author's own incompatibility with an official extension is refused. Otherwise read the reason and tick the box to pass |
| It **adapts to** X        | Nothing is required: it works better when X is there, and the dialog says so                                                                                         |

- An extension is never replaced by an older version to satisfy another: the dialog says which one stands in the way.
- Everything is written as one set, all or none: if one of them cannot be added, nothing is.
- An extension the instance does not have yet is imported first from its dialog, then added again.
- Removing an extension another one needs is refused. The dialog names those and can remove them together.
- The tools of an assistant (MCP) never pass an incompatibility an author declared.

## Change or remove a module

| You want to…                  | How                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Update or change the settings | Settings alone: the **Settings** tab of its page. An update: open the module again, on the branch that has it. Your changes are kept; where both changed the same lines, conflict markers are left for you to settle. The update reads the version installed from GitHub: when GitHub does not give it, the update is refused and nothing is written. Commit all the files of a new version together: the lock file alone is refused. |
| Change its **Routes**         | Path, who may call (anyone, the key of the API, a signed-in user) and rate limit, as drafts of the branch. A blank field keeps what the module says                                                                                                                                                                                                                                                                                   |
| **Remove from** the project   | Drafts of the branch take its package away, with the extensions that need it if you ask. Tables stay with their rows, unless you tick the box and type the name                                                                                                                                                                                                                                                                       |

- The settings of a module are the same in the whole project. When you add it to a second application with another choice, the box says what changes in the first one.
- An update raises an npm package that only the module uses. A package your code uses too keeps your version. If the module needs another major version, adding or updating it is refused: change the version in your project first.
- A path another module has is refused.
- A rate limit counts each caller apart: behind a proxy of the same private network, the caller is the one the proxy names in `X-Forwarded-For`.
- An event of the module that the new version no longer sends stays as long as a file of the application uses it: the preview names those files. A version that would break the workflows on an event is refused.
- Route changes live in `neithly-studio.extensions.json`. An update keeps them, except for a route the new version no longer has.
- Before removing, the box lists the steps that still call the module, with their files. Change them, or the branch no longer passes its checks.
- Removing a module also takes out of each application the npm packages only that module brought. A package that another module of the application needs, or that the code of the application still imports, stays, and the box says so.

## Update or uninstall an extension

- **Update** installs a newer version from its repository. Applications already made keep their code. When the new version leaves what another extension of the project expects, the box says which extensions are updated with it before anything is written, and lets you stay on the version you have. When no release of that other extension accepts the new one yet, the update is refused, with the reason, and nothing is written.
- **Uninstall** is refused while an application uses it, or while a branch of a project still has the module (the message names the project and its branches: remove it there first). The tools it downloaded (Python, uv…) go with it, unless another extension uses them.
- An application whose extension is not installed is named by its family only, and Dev does not start it. Import the extension again.

## Write your own

```bash
pnpm neithly-studio extension init <folder> --id <owner>/<name> [--model screens|nodes|sign-in]
pnpm neithly-studio extension build <folder>
pnpm neithly-studio extension check <folder>
```

To see the screens of your extension while you write them, run `pnpm neithly-studio extension preview <folder>` and open the address it prints (on your machine only). The page redraws when you save a file, lists the missing texts of each language, and writes nothing in your folder. Counts and simulations come from made-up data; the screen of a third-party extension is never shown in the tool itself.

A `LICENSE` file at the root of your module is copied into each project that adds it, so that its
notice goes with your code.

`build` writes its plans from `extension.ts`, and the `settings` of `extension.json` with them (the labels you wrote there stay); it removes a plan that `extension.ts` no longer builds. An extension that asks for a permission its manifest does not name, or that uses `dependencies` (say `requires` instead), is refused at the import. An extension says its relations in `extension.json`: `provides` (capabilities it gives), `requires` (an extension, with a version range such as `^1.2.0`, or a capability), `conflicts` (with a reason in English and French) and `integrates` (what it adapts to, never required); each takes up to ten entries. It may also say what the person reads before removing it, `removal: { title, text }`: each is a text written on the spot, a key of its `locales/<language>.json` files (the way to write it) or `{ "en": …, "fr": … }`. The tool copies the sentences into the lock at install and shows them in an amber block of the removal dialog, in the language of the console, else English. `removal.list` adds the table of what closes, read from a plain `.json` file of the extension's `data/` folder: `document` (its name), `path` (down the file, each `*` taking every key of the object at that level, five levels at most), `when` (conditions that must all hold: `$` is the value matched, any other path starts at the root of the file), and one to four `columns`, each a `title` with either `capture` (the key matched at the n-th `*`, from 1, or `value`; `lookup` reads an id as a name in a list of the file) or the same `text` on every row. It shows up to 200 rows. A third-party extension may declare itself incompatible with an official one: the registry reviews it. `check` says what is missing before you publish: a description, a license, a README, an icon (a square SVG or a 256 × 256 PNG of at most 100 KB; `init` writes a grey one to replace, and an example screen with its texts in English and French) and, if it names one, a banner (1280 × 320 PNG, JPEG or WebP of at most 500 KB), a SVG with a script or an outside address being refused, plans out of date, a permission not declared, something it plugs into that its applications do not have, or that the version of the tool it asks for does not have yet.

To say that your extension is no longer maintained, add this to its `extension.json` in a new release (remove it in a later one to say it is back):

```json
"maintenance": { "status": "unmaintained", "message": "Use Magic Link.", "replacedBy": "bob/magic-link", "since": "2026-12-24" }
```

Only `status` is required. `replacedBy` is the `<owner>/<name>` of another extension. If you do not answer, the registry's maintainers can write the same block in your entry of `neithly-studio-registry`, by a public pull request; theirs wins, and it is lifted by removing it.

### Move an extension to another account

The id of an extension (`owner/name`) never changes once it is published, even when its repository moves to another account, a person's or an organization's, or when the account is renamed. The registry holds the link from the id to the repository, and the tool follows that link, not the name of the account. Tell the maintainers before you rename your account or transfer the repository, so that the link changes first: until it does, it still names the old repository. To move yours:

1. Move or transfer the repository on GitHub, and keep `id` in `extension.json` as it is.
2. Open an issue in `neithly-studio-registry` saying the id and the new repository. The maintainers review it and change `repository` in `registry/<owner>/<name>.json`; only they can.
3. Tag a release in the new repository. Instances update from there; one installed from the old repository switches to the new one at its next update.

An extension that is not in the registry is imported from a repository of its owner, as before.

## Screens of official extensions

An official extension can bring its own pages and options.

- Its pages appear in the menu of the project, in the group **Extensions**; its options appear in the page of the extension that opened a place for them, tagged "From" and its name.
- What you change there is kept as a change of your branch, in the `data/` folder of the extension's package, like any other change: you commit it, or not. An update of the extension never overwrites that folder, and removing the extension keeps it.
- Its pages wear the small tag **Extension** in the menu. In the tree of roles, each card says how many people of Dev have that role.
- The tool draws the screen itself from a description. No code of the extension runs in the console.
- An extension that is not official, or whose files were edited after it was signed, shows no screen. It stays in the menu with a warning, and its page says why. If the files were edited, **Restore the official version** puts the signed files back as changes of your branch (never a commit); its screens show again once they match what was signed.
