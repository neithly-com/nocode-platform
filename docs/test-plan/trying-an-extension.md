## Trying an extension in a test project (ADR 0105)

| Cond. | Expected                                                                                                             | Status and test                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| N     | `extension dev` makes the test project once, installs the extension in it as the tool does, and keeps it out of git. | covered: `cli/dev.test.ts`                                 |
| N     | A saved file is installed again in the project without installing the packages again.                                | covered: `cli/dev.test.ts`                                 |
| I     | `--set` names a boolean or a choice of the extension, with a value it accepts.                                       | covered: `cli/dev.test.ts`                                 |
| I     | A mistake in `extension.ts` is told with its file and its line.                                                      | covered: `cli/dev.test.ts`                                 |
| D     | An extension it requires that is not beside it nor given with `--with` is refused with the way to give it.           | covered: `cli/dev.test.ts`                                 |
| B     | An extension with tables is refused until the test project has a database (#2061).                                   | covered: `cli/dev.test.ts`                                 |
| S     | The preview, `check` and `build` never read the test project: its packages would be taken for the extension's files. | covered: `cli/dev.test.ts`                                 |
| D     | A bootstrap that fails is told, and tried again the next time (the `.env` of the API is missing).                    | covered: `cli/dev.test.ts`                                 |
| D     | Two folders beside the extension with the id it requires are refused, naming the way out (`--with`).                 | covered: `cli/dev.test.ts`                                 |
| X     | Ctrl+C stops the server of the test project and the watchers; saves in a burst install once, one after the other.    | not covered: needs a real terminal and pnpm, tried by hand |
| E     | Without `pnpm` on the machine, or without the network, the command says which step failed.                           | not covered: the commands are faked in the tests           |
