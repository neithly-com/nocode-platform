# Routes

The routes of a controller are drawn and changed in the editor. Pick a route in the column on the left of the controller.

## New route

**New route…** is in the **+** menu of the explorer, in the right-click menu of a folder, and under the list of the routes of a controller. From a folder, the window first asks the **Controller** the route goes in: the one the folder's module lists, or the one to choose when it lists several. **New controller…** makes one (a file name, an optional path prefix and a folder) and lists it in the module with the route in it; it is already chosen when the module lists none. **Route with workflow** stays in the same window: pick a workflow that exists (it says which route it already has, if any), then the method, the path, the answer and who may call it; the new route runs the workflow too, and the first stays. **New workflow** makes the workflow in the same window, with its route in the controller chosen above. Then it asks what answers:

| Choose                    | When                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------- |
| **Simple route**          | Its own code answers: it lists, reads, adds, changes or deletes a row               |
| **Route with a workflow** | Several steps, a wait, retries, a resume after a stop, a history of [runs](runs.md) |

A simple route can also come as the five routes of a table at once.

## Who may call it

**Access** is public, the key of the API, or a signed-in user (with roles) where the application has a sign-in. Without a choice, the key guards the route. See [Access](access.md).

The secret columns of a table are never read nor written by its routes, and such a table cannot be made public.

## Settings

The **Settings** tab of a route holds what is not its code: method and path, who may call it, the status of its answer, and the red bin that removes it. Each is written in the controller.

A path that leaves the controller, changes the `:parameters` or is already taken is refused. Where the class of the controller guards its routes, their access cannot be changed there.

## Change a route

The chart works as the [chart of a workflow](visual-editor.md). In a simple route, **+** offers what needs no run: queries, a call to an address, a workflow to run, code, a condition, a switch, a loop, error handling and a transaction.

What the editor cannot read stays in the [Code view](code-view.md).

## Transactions

A **Transaction** block keeps all its writes, or none. Add it with **+**, or right-click chosen blocks and **Put in a block**.

![A route with a transaction, drawn as a block that holds blocks](images/en/routes-transaction.webp)

| In a transaction                | Rule                                                    |
| ------------------------------- | ------------------------------------------------------- |
| Queries                         | Written through `tx`, the connection of the transaction |
| A code block                    | Yours: use `tx` in it                                   |
| Another transaction, a workflow | Not offered                                             |
| Dragging a block in or out      | Refused: the block would keep the wrong connection      |

A block that is the value of a `return` is first put in a variable, which the route then returns, when a gesture needs it apart. Wrapping a workflow run in a transaction is refused, as it is not undone with it: put it after the transaction.
A call to a method of a service that calls over HTTP itself is warned as well; a call the editor cannot follow, such as a method that calls another one, is not.

## Documentation

The **Documentation** tab of a route holds its summary, description, inputs and responses, with a preview of what Swagger shows. They are written in the code (`@ApiOperation`, `@ApiQuery`, `@ApiParam`, `@ApiResponse`).

![The Documentation tab of a route](images/en/routes-documentation.webp)

The application serves them at `/swagger`; in [production](environments.md), only the admin key opens it.
