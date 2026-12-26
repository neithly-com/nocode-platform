# Code view

Write TypeScript directly, with the help of your project's own tools.

## Completion and errors

Completion, errors and navigation work once the packages of the branch are installed, which the tool does by itself. The **Problems** panel gathers what is wrong. The linter of the project (oxlint) marks its findings about a second after you stop typing; hover one to apply its fix. **Format when saving** is Ctrl S.

![Completion in the Code view](images/en/code-view-completion.webp)

## Editor settings

**Preferences** › **Editor** applies in this browser, to every project (format when saving, linter errors, wrapping, size and colours).

## Python files

Python files of a FastAPI application are coloured, and checked by Pyright, which the extension brings. It waits until the branch is installed, and reads other Python files as committed.

## Link to a line

Click a line number to copy its link; shift-click another number to take the lines between. **Copy the link to this line** is also in the right-click menu.

## Routes of a controller

A controller draws one route at a time: pick it in the column on the left. See [Routes](routes.md).

## Make a folder a module

In the menu of a folder, **Make it a module** writes its NestJS module and lists it in the module above. Its workflows, functions, events and controllers move to it. A route that uses more than the workflows stays where it is. The same goes when you move a file to a folder of another module: the module of its new folder lists it, and the module that listed it does not.
