# Interface conventions

Every page and control of the console follows these rules, so that the same thing looks and
behaves the same everywhere. They apply to new and changed code; an existing page that differs is
brought in line by a task of its own, not in passing. A pattern that none of them covers is asked
before it is built, then added here.

The [README of the console](../../apps/web/README.md) says how pages load, fail and validate their
forms; this guide says how they look and respond.

## Pages

- The user guide is read as a documentation site: its contents and search at the left (a drawer on a
  phone), the page in the 720 px column, its sections at the right, previous and next under it
  (`components/guide/`).
- The contents of the guide have a tab per part (Documentation, Guides, Reference) above the search.
  A part is cut into groups with an icon, folded but the one of the page read; their pages hang from
  a hairline, the one read with a bar in the accent colour. The reference has no group: each page has
  its icon. A long title wraps. The search lists what it finds page by page, with the part of each
  page, two lines of each passage, and how many there are.
- A screenshot of the guide takes the width of the text, never more than half its size in pixels,
  and opens whole over the page once pressed (`components/guide/guide-image.tsx`).
- A list page has three rows, each aligned on one grid: the title, the search (it takes the free
  width) and the views; then the filters, as chips, as on the runs page; then the data (table,
  cards or anything else). The runs page is the model, and `ListHead` and `SearchField`
  (`components/list-head.tsx`) draw it for every list: Projects, Workflows, Events, Flow, Runs. The
  title stays through loading, error and empty states, which each say their own sentence under it.
  The filters are always `FacetMenu` chips (single or several values), never a select, a group of
  toggle chips or a "Show all" button: each chip has its own cross. The views switch beside the
  search is a default-size `Segmented`, as tall as the search and the action.
- Above a list, every control is 30 px tall (the default size: search, chips, views, actions), in
  every list and toolbar of a list, and the title and the icons sit on the same middle line as the
  controls beside them. 24 px is only for the controls inside the rows and the header of a dense
  table. There is no third height, but for a list set in a line of text ("Linked by [and]"): `compact` on `Select` and `Combobox`, 24 px with a mouse and 44 px under a finger. A page title is a line of 30 px with a mouse, controls beside it
  or not, so that it does not move from one page to the next.
- A log of who did what and when (the activity of the accounts, later that of a project) is `ActivityTable` (`components/accounts/activity-table.tsx`) under a `ListHead`: a search, `FacetMenu` chips and a count of the lines that match, then a table of 30 px rows whose headers sort and whose pages go by `offset`. The server searches, filters and sorts the whole log; the query stays in the address.
- An extensions list with nothing in it, or a catalogue that does not answer, says it with
  `StateBlock` (`components/load-state.tsx`): an icon, a title, one sentence and the ways out. A
  server of someone else that does not answer is not the viewer's mistake: grey, not red.
- A list whose items are compared on the same facts (the list view of Projects) is one table: a
  column per fact, so that states line up, a row per group with its name and count, a word and an
  icon per state and a dash where there is nothing. Below 64rem of the page, each row wraps and
  every state names itself (`components/project-table.tsx`).
- A console page whose environment gives it nothing to read shows one card under its title,
  `OutageCard` (`components/environment-outage.tsx`), from `outageOf` (`lib/environment.ts`). There
  are four states, each with one word and one icon wherever it is said (badge, cell, card):
  deploying, offline, unreadable, no application. A page never writes its own sentence for them.
  "Try again" only where it can change something (offline).
- An environment that answers but whose code declares no workflow is not an outage: the Workflows,
  Flow, Events and Runs pages say in their middle what the page needs and where the first workflow is
  made (`NoWorkflowState`, `components/no-workflow-state.tsx`).
- Every page that is not a list or a dashboard has one width, `PageBody width="form"` (720 px), and
  is centred beside the sidebar. A form in a tab of a wide page (an application's settings, an
  extension's tabs) takes the same column (`pageColumn.form`): a form is never stuck to the left. The exception is the settings tab of an installed extension, which the owner approved aligned to the left under the tabs (mockups R1 to R3): its form shares the left edge of the tabs and the title.
- A settings page is cut into cards, one per subject (identity, appearance, branch…), each with its
  title; a toggle with its explanation is a bordered row, the switch on the right. A text that only
  says what everyone knows (what an identifier is) is left out.
- The main action of a list ("New project") sits right of the search, never in the top bar.
- A detail opened from a list is a side panel. A list whose items have no detail says so; it does
  not open nothing. The exception is an extension, whose detail is long (documentation, images,
  versions): it is a page of its own, with an address and tabs (the owner's choice, R15 of the
  21 Dec feedback).
- Every panel that can change size is resized by dragging its border, and keeps its size.
- A page that waits for a setup (Local not linked, a project with no repository) shows that setup
  alone, centred in the page, with no page title; the dashboard of Local shows its steps, its other
  pages the way to it (`LocalGated`).

## Controls

- Every control is the console's own (`src/components/ui`): no tooltip, menu or select left to the
  browser. A tooltip, a popover and a menu are styled, and a popover points to what opened it.
- A choice in a list that grows with the project (events, tables, columns, workflows,
  applications, folders, the types of application with their description) is a `Combobox` (`components/ui/combobox.tsx`): the field is a search bar,
  the whole list when it is empty. A short fixed list (a role, a unit, an HTTP method) stays a
  `Select`. A branch is always a `BranchSelect` (`components/branch-select.tsx`), the list of the
  editor's branch menu; never a `Select` of branch names.
- Several choices among a list that grows with the project (the columns of an index, the values to keep, the applications of an extension) are a `MultiCombobox` (`components/ui/multi-combobox.tsx`): a search bar whose picks are chips, movable when their order means something. A list of loose boxes to tick is for a few fixed options, never for names of the code.
- The projects of a person or of an invitation are a list of boxes under a search (`components/people/access-fields.tsx`): whoever gives access must see what is given and what is not.
- An action the viewer may never do is not shown (their own removal, a project to create when they are not an admin). One that is only blocked for now stays, disabled, and says why.
- A reader sees all that a page holds and nothing that writes: a button, a menu entry, a hint or a card that only serves to write goes in `WritersOnly` (`components/writers-only.tsx`), or asks `useCanWrite` (`lib/rights.ts`); a field stays, disabled, for its value. The chip "Read only" of the header says it once for the page (`ReadOnlyMark`): no page repeats it. A new control that writes adds its line to `read-only.test.tsx`.
- The options of one thing that are on or off (a column: optional, unique, private) are one field of
  tags (`components/column-options.tsx`), not a row of boxes: a tag that is there is on, its cross
  turns it off, and a list offers the others. One that cannot go with those on is greyed there with
  why, in a few words; one that does not apply is not listed. In a table, the tags alone and a « + »,
  with no field around them.
- A block that needs several fields (a rule, a constraint, an index) appears at once when its button is clicked, with all its fields; nothing is written while it is incomplete. It is given up with a red trash icon button. A check written in code is a code block over `value`, without `(value) =>`, that completes `value`.
- A window that creates something has no help text under its fields, and no box that lists what it
  writes. A field the viewer must fill carries the **Required** tag (`RequiredLabel`). A text stays
  only when it says what cannot be guessed (what else is added to the project). An error is said
  under its field, once, never before something is typed or sent. The buttons sit 24 px under the
  last field (`DialogActions className="mt-2"`).
- A dialog is never taller than the screen: its content scrolls inside it, and its buttons
  (`DialogActions`, `components/ui/dialog.tsx`) stay stuck to its bottom edge, so "Create" is never out
  of reach on a laptop screen. Every dialog is a `DialogShell` with `p-5`.
- Deleting or removing is a red trash icon button (`IconButton`), never a cross, and never with a
  "Cancel" beside it.
- What can be undone from the page happens at once, with no question: a toast says what was done and
  offers **Undo** for 8 seconds (a step deleted from a workflow).
- What cannot be undone (deleting, discarding a change) asks for confirmation first
  (`confirm-deletion.tsx` to delete, in two steps with its name; `typed-confirmation.tsx` for another
  action on a protected place, one dialog with its name to type). Every such dialog is built on
  `components/confirmation.tsx`: a heading with the icon of its risk and what it concerns in a chip
  (`ConfirmHeading`), then its consequences in coloured blocks (`Consequence`: red what is lost,
  amber what to check, green what stays, grey a note), then its buttons (`ConfirmActions`): never a
  wall of sentences. The heading and the buttons keep 24 px from the blocks, set once in the base.
- Replacing a draft saved elsewhere is asked like a deletion, and offers the way that loses nothing
  (merge) before it, in the notice and in the dialog (`saved-elsewhere.tsx`).
- A problem to put right before going on, in a drawer or a form (the required columns an insert lacks), is the `error` `Consequence`: the red block of a dialog with its circle, a sentence, the names as code chips and one button that opens what is left to fill, empty and marked, never a made-up value (`components/organigram/missing-columns.tsx`). Never a line of amber text.
- The files of a commit are grouped by folder, each one folded or open by a chevron at the right
  of its row (no word beside it, as in the elements), and a file with errors says how many; the
  errors are listed under the message with their file and line (`commit-files.tsx`,
  `commit-checks.tsx`).
- A read-only item shows a lock badge "readonly", not a sentence: the items of a list keep one
  height.
- Back and Forward move one screen at a time. Showing another object (a table, a tab, an opened
  run, event, extension or file) adds a history entry; typing in a filter, a search or a sort
  replaces the entry of the same screen (`replace: true`).
- Conditions joined by and or or (the condition of an If, the filters of the rows of a table) are
  drawn by `ConditionBlocks` (`components/ui/condition-blocks.tsx`): groups that nest, a grip to
  drag, a trash to remove; the fields of one condition are the caller's.
- A value among a closed list (an enum) is a chip (`ValueChip`), and one to choose among at most
  eight is a group of `ToggleChip` (`ChoiceChips`). What an extension brought into a project wears
  the tag of that extension (`ExtensionTag`).
- A field that must be given, in a form built from what an extension declares, wears the word "Required"
  at the right of its name (`tag` of `ValueEditor`); no sentence under it says the same.
- A segmented switch between two views (form / code) takes the full width of its panel, and so
  does the choice of a setting in the drawer of a step ("If the step fails again", "No row");
  any other switch keeps its own size.
- A right click on a row of a table, a node or an item of a list opens the same menu as its "⋯"
  button.
- Dragging starts after a short press, 200 ms, so that a click is never taken for a drag
  (`usePressToDrag`, `lib/press-to-drag.ts`).
- A part dragged in the flowchart or the stack is faded where it was, a line shows where it would go
  and its block is lit. Where it cannot go, the line is red and the reason follows the pointer;
  dropped there, nothing changes. A finger scrolls the view instead, and has the menu.
- The errors and warnings of the editor are never banners above a file: the header counts those of
  the branch (`ProblemsMenu`, `components/problems/`), and its dialog lists them by file, the open
  one first, each file folding, each line a way to the place, with its fix as a button.
- A problem of the server (the disk almost full) is counted there in the editor, and elsewhere is a
  mark in the top bar with the same dialog (`components/disk/`). Only a full disk, which loses what
  is typed, is a banner on every page: it stays at the top, and `--header-h` counts its height, so
  that nothing that fills the screen scrolls because of it.
- A message about something that ended (saved, failed) is a toast at the bottom right, which can be
  closed. A banner is only for a state that lasts, and has a close button when it can be ignored.
- An icon says what it does in a tooltip, `IconButton` or `Tooltip` (`components/ui/tooltip.tsx`), never
  in a native `title`, which cannot be styled and never shows on a touch screen. The lint (`react/forbid-dom-props`)
  refuses a `title` on any HTML element. The one exception is `CutText` (`components/ui/cut-text.tsx`): a text
  cut with an ellipsis, or a name that a test or a screen reader reads from its `title`, keeps its whole
  value there, which the layout check of the e2e looks for and a tooltip does not give. A popover opened
  from a button points at it with a notch (`PopoverPopup`, `NOTCH_CLASS`).
- Code is in colour wherever it is shown: the editors, the search results, the fenced blocks of a
  Markdown text (by their language), the JSON of a log line (`CodeTokens`). Chart lines that tell
  series apart take `theme.series`, never a status colour, which would say an outcome.
  A component owns the state of its notice and shows it with `useToast(key, toast)` (`lib/toasts.ts`);
  closing the toast, by hand or after 8 s (15 s for a failure), calls its `onClose`. Its region
  (`Toasts`) is a polite live region that is always in the page, so what is said in it is read as it
  comes: a notice that must be heard goes there, not in a region made with its text.
- A refusal (4xx) is amber and has its own count, never red nor in a count of failures. A screen that
  counts failures or starts adds the runs and the calls of the routes with `failuresOf` and `startedOf`
  (`lib/runs/calls.ts`, ADR 0074), never `recent.failed` alone.
- What acts on a whole panel is the `action` of its `Panel`, at the end of the line of its heading.
- A button says what it does: "Open test mode", not "Test".
- The « ? » of the header opens the section of the user guide about the page (`HELP_OF` in
  `components/guide/help-button.tsx`). A new page adds its line there. It sits at the right of the
  last crumb, never among the badges.
- The bar is never empty: a page with no parent (Projects, People, Account) shows its name alone,
  as the last crumb.
- In the editor, the jobs of the branch that ask nothing (running, passed, never run) are one badge,
  "Activity · n", that counts what runs and keeps one width; pressed, it lists them, and a row
  unfolds what acts on it (`ActivityMenu`, `components/activity-menu.tsx`). A job that failed or
  waits for the user keeps a badge of its own; from two of them on a bar narrower than 80rem, those
  badges show their icon alone; from three of them, on a bar narrower than 110rem too.
- A pane beside the explorer lays itself out by its own width (container queries, `@container`),
  never by that of the window: its side column goes under when it is narrow.
- The header holds the state badges, then what acts, then the discreet download of the desktop
  application (`DesktopDownloadButton`), which only a browser shows. Local has no badge in a
  browser (it is greyed in the switch); the application says when it is not linked.
- The icon of the app is one file, `apps/web/public/app-icon.png` (the tab, the sidebar, the
  home screen), copied to `apps/desktop/build/icon.png`. It is provisional: replace both.

## Status and colors

- One icon and one color per status, from one map, everywhere: lists, badges, charts. A status
  still loading shows a spinning icon, never the last one known. A job of the tool (a deployment,
  the checks, the tests) wears the icon of the run status of its outcome (`JobStatusIcon`), never an
  icon and a color of its own. A term and its value in a `<dl>` is a `Fact` (`components/ui/fact.tsx`).
- A page that lists consequences or conflicts puts the risk first, in a warning `Consequence`, and
  folds the detail in `<details>` cards (`Summary`), closed until opened. A conflicting file is a card
  with a status chip: an icon and a word, never a color alone (`conflict-files.tsx`).
- An image chosen by the user (a banner, an icon) is a field with a preview, a button to choose or
  replace it and one to remove it, and its limits said beside it (`project-image-field.tsx`); a
  refused file is said under the field, before anything is sent.
- The environments: Local green, Dev blue, Staging amber, Production pink or purple.
- Code, logs, events and charts are colored. A block of code is highlighted, never plain gray.

## Words

Texts follow the [translation guide](translations.md): never in the code, a whole sentence per key,
English and French together.
