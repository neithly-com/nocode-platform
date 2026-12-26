# The editor

The editor works on a branch of the project. Your changes are drafts, saved on the server, until you [commit](commit.md).

## Find your way

The explorer shows the project by its **elements** or by its files. The end of a file name makes it an element:

![The editor: the explorer and a workflow open](images/en/editor-overview.webp)

| File           | Element                              | Views                              |
| -------------- | ------------------------------------ | ---------------------------------- |
| `.workflow.ts` | Workflow                             | Flowchart, Stack, Code             |
| `.function.ts` | Function shared by several workflows | Flowchart, Stack (read only), Code |
| `.event.ts`    | Event                                | Form, Code                         |
| `.table.ts`    | Table of the database                | Form, Code                         |

Right-click a folder or a file to create, rename, move or delete. A function's name becomes `like-this`. **Elements**, under the files, lists them with the drafts; a workflow with several versions is one row, the latest. Click the title of a group (Workflows, Functions…) to fold or unfold it; the choice is kept for the project in this browser, and the group of the open file stays unfolded.

TypeScript needs the packages of the branch. The editor installs them by itself when you open a branch that has none: the status bar says "Installing the branch…", and TypeScript starts as soon as it is done. If the install fails, the bar offers **See the log** and **Try again**; it is not tried again by itself. Someone who can only read never starts an install. The packages of a branch nobody opened for two weeks are removed, and installed again when it is opened. Until the branch is installed, or while a file you have not committed adds a package, an import of a package TypeScript cannot find is not counted as an error: the checks decide once the packages are there. The same holds for a new project or a new application before its first commit: TypeScript reads the `tsconfig.json` that is committed, so while it is only a draft no error of its files is counted or underlined. The first commit brings both, and from then on every error shows.

## Folders

Deleting a folder deletes its files (200 at most) in your changes: nothing leaves the branch before the commit. The window says what it takes out of other files, what still uses it, and which application goes with it. A folder that holds migrations cannot be deleted.

The tool knows an application by the `package.json` of its folder: delete that file, and the application is no longer built nor deployed from that branch.

Git keeps no empty folder: the tool adds an empty `.gitkeep` when a commit deletes the last file of a folder, and removes it when a file comes back.

## Several people on one file

The drafts of a branch are shared by everyone who edits the project.

- Your next save does not overwrite theirs: the tool merges both texts, as git does.
- Only the lines you both changed are conflicts, marked in the file. Settle them before the commit.
- If someone saves after your last save, the editor says who and when. **Merge both** puts the two texts together, and **Take their draft** shows theirs. **Keep my text…** first shows the lines that would disappear from theirs, then replaces it.

## Documentation

The documentation of your project is its `README.md` and the Markdown files of `docs/`.

**New page**, on the home of the editor, creates one in `docs/`. In the preview, a link to another page (`[Install](setup.md)`) opens it in the editor.

## Packages

The **Packages** tab of the explorer searches npm at the top, and lists at the bottom, in the **Installed** block, what each application, shared package and the project root install: the version shown is the one the lockfile resolved, and its tooltip says what was asked and where. With nothing typed in the search, the top lists what npm ranks as most popular for the frameworks of your applications (NestJS, React), without what you already install, with their downloads of the last week; it is npm's own order, not our selection. Each package shows a logo: npm gives none, so it is the picture of the GitHub account that owns the repository the package declares (the organisation of NestJS or React, the author's own picture for a package kept by one person), loaded by the tool so that your browser asks no other site. A package with no repository on GitHub, or when GitHub does not answer, keeps its box. The **Installed** block folds and resizes like **Elements**, and each of its groups (the project root, each application) folds from the chevron at the right of its name. A package installed under another name (an alias such as `"native": "npm:typescript@^7"`, written in the manifest or in a catalog) opens the page of the real package and keeps its alias in view, and updating or removing it keeps the alias (the manifest then says `"native": "npm:typescript@7.0.3"`); its name is read from the lockfile and the manifest, never from a list. A package that does not come from npm (a folder, a link, a git address) says so instead of a page. The information column of a package page gives its version, its licence, the date it was created and the date of its latest publication, then draws its downloads of the last year as npm does: a curve with one point per week, the dates of the week above it and its total beside it (the latest week at rest, the week under the pointer when you move over the curve), then lists its collaborators with their pictures, the first ten and « and n others » past that. A collaborator's picture is the one Gravatar holds for their address: the tool asks for it, so your browser calls no other site and no address is shown; without a picture you get their initials. The downloads come from the public service of npm, through the tool; with a private registry or when npm does not answer it says "No data yet." Click a package to read it where the code is: its readme, its versions, its dependencies and what to watch for (a licence that asks the code using it to be shared, a very recent or deprecated release, a name close to a popular one). When the registry holds no readme for a package (as for `next`, `vite` or `prisma`), the tool reads it from the archive of that version, and a package that has none says so. The readme is drawn as npm draws it, with its badges and logos; images come from their own site and are loaded without telling it which page asks.

![The Packages tab, with a package open beside the installed ones](images/en/packages-page.webp)

Its **Versions** tab is a list grouped by major version, with a search and a box to show the pre-releases. Each row says its date and how big a jump it is, and marks the installed one. The row of a version offers **Switch to** it, or **Go back to** it when it is older (after a question); like the buttons at the bottom, it only adds a draft to your **Changes**. Press a row to open it: it says what that version changes in the dependencies compared with the one installed, the script it runs at install, whether it is deprecated, and links to the releases of its repository, since npm gives no release notes. Like the buttons at the bottom, switching only adds a draft to your **Changes**.

Its **Dependencies** tab lists, as tables, what npm installs with the package, what the project must provide itself (peer dependencies, the optional ones apart) with the version the project has, and a state. Press a name to open that package (a button brings you back); a peer the project lacks has an **Add** button, which adds a draft like the others.

At the bottom, **Install in** picks the application, then **Add** (or **Update**, **Remove**) adds the change to your **Changes** as drafts (package.json, the lockfile and the decision on the install script): nothing is committed until you commit them, all together, and **Cancel this change** gives them all up. While the change runs, the button turns into a ring and says what it does (**Adding to apps/bot…**), the package page wears an "installing" tag, its row in the **Installed** block shows a ring too (a package being added gets its row at once), and a moving bar runs under the buttons: it shows that the work goes on, never how far it is, because npm does not say. After 20 seconds the sentence says it is still going and that you can leave the page. If it fails, **Try again** sends the same change. The package is proposed in the code at once. A package that runs a script when it is installed stays blocked: nothing runs at install, and only an admin can allow it in the tool (a branch pushed from an outside Git is not checked). Before it adds a version with a critical known flaw (it then offers the nearest later version without one), or removes a package that files still import, the page asks you to confirm. An admin can tick **Allow its install script** when adding a package that has one, or later on a package already at that version (the **Update** button then applies it). If you cancel the second of two changes, the first stays. A package you add and then remove before any commit leaves nothing to commit: the drafts are given up and the page says the files are back as committed. A reader cannot change packages, and nor can anyone on a protected branch. The **Security** tab of a package sums up the known flaws of the version shown (a count per severity, or "Not checked" when the registry did not answer, never "safe" by default), lists each flaw with its advisory and a **Switch to** button for the nearest later version without a known flaw, then the install script, the deprecation and the licence.

## Giving up a draft

**Discard the draft** (in the pane, or **Discard this change** in Changes) puts a file back as the branch has it.
For a file that only your drafts add, such as a workflow you just created, it also takes out of the
other files what creating it wrote there: its import, its route, its place in a module. What you
wrote in those files yourself stays.
