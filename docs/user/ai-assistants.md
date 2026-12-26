# Working with an AI assistant

The tool has an MCP server, `neithly-studio-mcp`, that lets an AI assistant (Claude, the agent of your
editor) read your projects: their applications, workflows, routes, runs and logs. By default it only reads,
with the rights of the account you give it.

## What the assistant can read

| Tool                | What it gives                                                       |
| ------------------- | ------------------------------------------------------------------- |
| `list_projects`     | The projects, with their applications and their environments        |
| `list_applications` | The applications of a project                                       |
| `list_workflows`    | The workflows an environment runs, and how many runs are active     |
| `list_routes`       | The routes of the application (the system ones when asked)          |
| `list_runs`         | The runs of an environment, by workflow or status, a page at a time |
| `get_run`           | One run, with its steps, what each returned, and its error          |
| `read_logs`         | The last lines an API wrote, by level, words or run                 |
| `search_packages`   | The npm packages that match a text                                  |
| `get_package`       | The page of a package: licence, install scripts, flags, readme      |

## Set it up

1. In the repository of the tool, build the server: `pnpm --filter @repo/mcp build`.
2. In **Account > API keys**, make a key (**Read and write** is the default; **Read only** if the assistant should only read) and copy
   its text: it is shown once, and the tool keeps no copy. A key opens the whole API of the tool with
   your rights, not only the MCP server, so keep it as secret as a password.
3. Tell your assistant to start it. For Claude Code:

```bash
claude mcp add neithly-studio \
  --env NEITHLY_STUDIO_URL=http://localhost:8080/api \
  --env NEITHLY_STUDIO_API_KEY=nsk_… \
  -- node /path/to/repository/packages/mcp/dist/neithly-studio-mcp.js
```

`NEITHLY_STUDIO_URL` is the address of the console followed by `/api`. The key has the rights of your account, or
those of a Reader when it is read only; it never manages people or other keys. Revoke it in the
same menu when you stop using it: it stops working at once.

![Making an API key](images/en/connect-an-ai-assistant-key.webp)

Keep the key out of files you commit.

## Letting it act

By default the assistant only reads. Set `NEITHLY_STUDIO_ALLOW_WRITES=true` in the same environment to give
it the tools that act. Those on runs and workflows are the same actions as the buttons of a run (the
others are below):

| Tool                   | What it does                                            |
| ---------------------- | ------------------------------------------------------- |
| `cancel_run`           | Cancels a run (a run in flight finishes its step first) |
| `pause_run`            | Pauses a run                                            |
| `resume_run`           | Resumes a paused run                                    |
| `retry_run`            | Retries a failed run from the step that failed          |
| `relaunch_run`         | Starts a new run with the same input                    |
| `set_workflow_enabled` | Cuts a workflow (no new run) or lets it go on again     |

The key must be of a Developer or an Admin account, and not read only: a Reader is refused by the tool, whatever the
assistant asks. These actions change a running environment, so give them only to an assistant you
trust with it.

## Writing code

With writes allowed, the assistant works on the code as you do in the editor: it changes files on a
branch as drafts, then commits them. It may work on any branch except those of a protected
environment, which the tool refuses.

| Tool                                                         | What it does                                                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_branches`, `list_files`, `list_directory`, `read_file` | Read the repository (`read_file` gives the draft first)                                                                                     |
| `list_drafts`, `read_index`                                  | What is not committed yet; the elements and the problems of a branch                                                                        |
| `write_file`                                                 | Creates or replaces a file; TypeScript is formatted, then checked                                                                           |
| `move_file`, `delete_file`                                   | Moves or deletes a file, as drafts; a delete cleans the imports                                                                             |
| `commit_changes`                                             | Runs the checks (40 s at most; `skipChecks` skips them), then commits                                                                       |
| `list_extensions`, `preview_extension`, `add_extension`      | The extensions of a branch; what adding one brings along; adding it as drafts, never committed, never past a conflict an extension declares |
| `create_branch`, `compare_branches`, `merge_branches`        | Branches; a merge runs the checks and asks before a risky migration; writing a table already says what its change may do to the rows        |

Each `write_file` answers with the problems the checks of the editor find, so the assistant can
correct them. Code that cannot even be parsed is refused, and nothing is saved. `read_index` also warns about a module that nothing imports. Neither `write_file`
nor `read_index` checks types or imports: run the checks of the branch for that.

A commit and a merge also stop on the errors of the editor (an effect outside a step, for example) in
the files they bring, and only those: the errors of a file nobody touched never block. The warnings
come back in the answer without stopping anything, and `skipChecks` goes on anyway.

`read_index` gives the access of each HTTP route (key, user or public), and a commit warns when a
controller it brings leaves a route public that was guarded, for instance when `@ForKey()` is taken off by
hand: public stays a choice, but the assistant is told.

## Creating elements

The same generators as the **new workflow / event / function / table** windows of the editor: all
the files are written together, as drafts.

| Tool              | What it creates                                                     |
| ----------------- | ------------------------------------------------------------------- |
| `create_table`    | A table, its columns and relations (by the name of the other table) |
| `create_event`    | An event and its payload                                            |
| `create_function` | A function, for steps that several workflows share                  |
| `create_workflow` | A workflow started by a request (with its route), an event or time  |

A workflow started by a request must say who may call its route: `key` (the application's key),
`user` (a signed-in user) or `public`. There is no default, so a route is never left open by
omission.

Then the assistant fills the steps of a workflow with `write_file` and commits.

## Building, checking and trying a project

With writes allowed, a project can be built without the console. These act with the rights of the
key, and the test mode runs on Dev alone, never on Staging, Production or a protected environment.
`call_route` and `send_event` act for real on the data of Dev.

| Tool                       | What it does                                                         |
| -------------------------- | -------------------------------------------------------------------- |
| `create_project`           | A project, its applications, its environments and its repository     |
| `create_application`       | One more API, as drafts of a branch                                  |
| `create_module`            | A module for a folder, imported by the one above                     |
| `run_checks`, `run_tests`  | Starts the checks or the tests of a branch                           |
| `list_jobs`, `get_job`     | The jobs, and one with what each step wrote (also when reading only) |
| `get_dev`                  | What Dev runs and how its applications are (also when reading only)  |
| `deploy_dev`               | Deploys Dev again                                                    |
| `call_route`, `send_event` | Calls a route or emits an event on Dev, with its test mode           |
| `read_rows`                | Rows of a table (also when reading only)                             |

`create_table` also takes `unique` on a column and `indexes` over several; `edit_table` adds a
column, a uniqueness or an index to a table that exists, and `create_workflows` creates several
workflows in one call. `edit_route` changes a controller as the organigram of a route does: it adds a
route (one that lists, reads, adds, changes or deletes a row of a table, the five of a table, or an
empty one), documents it for Swagger, adds a block to it or removes it. A simple route answers with its
own code; use a workflow for several steps, a pause, retries or a history of runs.

`write_file` does not check types unless asked: with `check: true` it runs the checks of the branch
with its drafts and gives their output. It also reports a workflow that reads the clock or draws a
random value through a helper.

## Behind a proxy

When a proxy guards the tool (Cloudflare Access, for one), give the headers it asks for in
`NEITHLY_STUDIO_HEADERS`, a JSON object: `{"CF-Access-Client-Id": "…", "CF-Access-Client-Secret": "…"}`.
The server sends them with every call and never prints them. Keep them as secret as the key.

## The guide

Ask your assistant to read the guide first: the MCP resource `neithly-studio://guide/build-an-app`, or the
tool `get_guide` for assistants that show tools only. It holds the layout of a project, the steps to
follow, the conventions of workflows and tables with examples, and what the checks of the editor
reject.
