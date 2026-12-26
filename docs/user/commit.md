# Commit and merge

Your changes stay drafts until you commit them. Commits and merges are signed with your account.

## Commit your changes

1. Open **Changes** and tick what goes into the commit.
2. Say what you changed in a few words (a type such as `feat:` or `fix:` only where the project asks for one), read the warnings, then commit.

![The commit window](images/en/first-project-commit.webp)

> After the commit, the checks run in the background and Dev is deployed again.

If the branch changed under a draft, merge it in the editor first.

## Warnings before a commit

The window warns about a needed file you did not tick, TypeScript errors (in every ticked file, opened or not), a [new version](workflows.md#versions) of a workflow, and data of Dev that would be lost, changed or refused: the last one needs a box checked to confirm. While the packages are not installed (a draft changes a `package.json`, or the branch is still installing, or failed to), no TypeScript error is listed: the checks of the commit install them first, then check the code. If the TypeScript server was closed after a long pause, the window connects to it again by itself; when it cannot (the project already holds three TypeScript sessions, in anyone's editor tabs, or the packages are not installed), the box under the message says why and offers **Retry**.

It also warns of a possible secret: an environment file that gives a value to a key or a password, a private key, a password in an address, a password or token written in plain text, a signed token (JWT), or a key of a known service (AWS, GitHub, Stripe, Slack, Google, Anthropic, OpenAI). Tests, examples, compose files and addresses of your own machine are left alone. The warning gives the file and the line, never the value; untick the file, or check the box to commit anyway. A file that the project's `.gitignore` leaves out, and that is not in the repository yet, is never committed: discard its draft.

## Run the tests

At the top of the editor, **Activity** gathers what runs or has passed on the branch: checks, tests, packages, database migration, deployment of Dev. What fails or waits for you keeps a badge.

The line of the tests runs the tests of the branch. They run on what is committed, not on drafts, on an empty database made for the run and removed after it.

When something fails, "See the details" opens on the step that failed, where the tool says why it stopped.

Where the tool has no database to give them, tests that need one say "Tests without database": this does not mean your code is wrong.

## Manage branches

The branch menu above the files creates, downloads (as a zip, while the project has no remote) and deletes branches. The default branch and those of the environments cannot be deleted.

## Merge branches

1. In the branch menu, choose **Merge into another branch…** and pick the target. The dialog proposes Dev's branch; from that branch, Staging's; otherwise the default branch.
2. If both branches changed the same files, **Settle the conflicts**: keep one side or write the text. It is saved as one commit.
3. If the last checks of the branch failed, or a migration does not apply, an amber block says so and the button reads **Merge anyway**: it is a warning, the merge stays yours. The same goes for a migration the merge brings that may fail on the rows already there or lose data (a column, a table or a whole schema deleted, the workflow engine's included): the block lists each change, in red and with a red button when data is lost.
   If the two branches are each right alone but contradict each other once merged (an extension that needs one the other branch removed), another amber block says so, with two buttons: **Put back** the removed extension, or **Remove … too**, which first brings the target branch into yours, then writes the removal. Both write drafts on your branch: read them in the editor and commit them. If both branches changed the same lines, nothing is written and you settle the conflicts first.
   If the branch still holds conflict marks (an extension update that met a change of yours leaves them in the files, as `<<<<<<< Today` … `>>>>>>> Update of the extension and its version`), a red block lists those files and the merge is refused: **Settle the conflicts** opens the first file on that branch. The marks would break the code of the target.
4. Merge. For the protected branch of an environment, type the name of the environment.

![The merge window, warning of a migration](images/en/commit-merge.webp)

With a remote, the tool fetches first and pushes the result. If a branch moved meanwhile, the merge is refused and you check again.
