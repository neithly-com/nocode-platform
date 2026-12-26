# Visual editor

Draw a workflow as a flowchart or a stack. Both are read from the code and written back to it: the tool changes only the lines concerned, and keeps your comments and formatting.

## Views

A workflow opens in its flowchart, until you choose another view. Code with no visual form shows as a **Code** node, kept as it is. Its drawer is a TypeScript editor that flags errors before anything is written.

![The flowchart of a workflow with a condition and a wait](images/en/visual-editor-flowchart.webp)

Functions have the same views, to read only: pick a step by its name in the column on the left. A part opens its line in the [Code view](code-view.md). Controllers can also be changed there: see [Routes](routes.md).

## Edit a node

- **Click** a node to open its drawer, **right-click** it for **Open**, **Rename**, **See in the code** or **Delete**.
- A red or amber mark flags an error or a warning; the top bar counts those of the whole branch, and some have a button that mends them.
- Renaming a step renames everywhere it is read (the values, the conditions, the list of a **For each**, the return). Changing the **Table** of a step that is named after its table renames it too; a name you wrote yourself stays.
- A step in a **For each** can read the current item of the loop, beside the input and the earlier steps.
- A step has a **Documentation** field, kept as `//` comments above it in the code.

![A node and its drawer](images/en/visual-editor-drawer.webp)

When an edit is refused, the tool says why: usually a name already taken, a value used further down, or code that exists only in the Code view.

## Move nodes

- **Right-click** a node, then **Put in a block**, to surround it with a new Transaction, Try or Group.
- For several nodes: click the first, hold Shift and click the last, then right-click one of them. They must follow each other.
- **Take out of save** puts a node just after its block. **Take the block off, keep the nodes** removes a Transaction, a Try or a Group without what it holds.
- **Drag** a node after a short press, in the flowchart or the stack: a line shows where it goes. A red line means it cannot go there, with the reason beside it: often, another node uses its result, and the two move together. Escape gives up.
- **Ctrl Z** takes back the last change, **Ctrl Shift Z** makes it again.

## Values

A value of a step is one of three:

| Kind            | What you give                |
| --------------- | ---------------------------- |
| **Reference**   | A name the code has there    |
| **Fixed value** | A text, a number…            |
| **Expression**  | Code that computes the value |

In the list of references, names of another type than expected come last, greyed. A field of the input that cannot go to the field asked (a plain text for a date column, the whole input for a text) is refused with a sentence, picked or typed; a day or a date and time goes to a date column as it is.

In an **Expression**, the list also offers the names of a package installed in the project (with its name beside them) and of its own files. Picking one writes the name in the expression and its `import` line at the top of the file, with the value.

## Conditions

The condition of an **If** has two sides, **Form** and **As code**.

- The form lists comparisons joined by _and_ or _or_.
- _Is equal to_ with **Nothing (null)** on the right reads as _is empty_ in the title of the node, and a line under the comparison says so until the right side is given.
- A new If has no condition: it is always true.
- Groups nest three deep at most. Drag the grip of a condition or a group to move it.
- Anything else (a call, a sum) stays **As code**.

## Database steps

The drawer starts with the **Table**.

- **Where**: _and_ or _or_ is chosen once per level, in **Joined by**. Groups nest three deep.
- **Insert a row**: a red block lists the required columns the row does not give yet, since the database refuses the row without them. The step wears a red mark that names each of them. **Add these values** puts each of them in the form, reading the input field of the same name when there is one; a column with no such field is written as `undefined`, and the code does not compile until you choose its value.
- **Aggregate a column** gives the **Sum**, **Average**, **Minimum** or **Maximum** of a column of numbers.
- **Add a computed column**: **Advanced** takes an expression (`first_name || ' ' || last_name`, `total_cents * 2`) with `+ - * / %`, `||`, `lower`, `upper`, `concat`, `coalesce`, `length`, `abs`, `round`, `year`, `month`, `day`, `days_between` and `add_days`.

## Extension steps

A step that runs a node of an extension has the name and the icon of that node. Its drawer is a **Form** of what the node asks, with **Required** beside the fields you must give; **Code** shows the call instead.

## What starts a workflow

The **Settings** tab shows it, under **Started by**: **HTTP request**, **Event** or **Schedule**. Changing the kind of start
rewrites the input of the workflow and adds its route (`POST /<name>`) or removes it: you are asked
first when a route or an input is lost. A start written otherwise is changed in the **Code** view.
