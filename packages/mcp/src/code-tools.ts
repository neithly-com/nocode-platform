import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { ApiError, type Api } from "#src/api";
import { deletionPlan } from "#src/deletion";
import {
  CHECK_WAIT_MS,
  checkDrafts,
  editorProblemsOf,
  gateOnChecks,
  openedRoutesOf,
  type DraftRead,
  type FileRead,
  hiddenEffectsOf,
  migrationNote,
  orMissing,
  problemsOf,
  readShown,
  repository,
  tableChangesOf,
} from "#src/files";
import { unloadedModules } from "#src/modules";
import { respond } from "#src/respond";

const projectId = z.uuid().describe("The id of the project, from list_projects");
const branch = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._/-]+$/)
  .describe("The name of a branch, from list_branches");
// A path of the repository: relative, with no `..`, as the API checks it again.
const path = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => !value.startsWith("/") && !value.split("/").includes(".."), {
    message: "A path of the repository is relative and has no `..`",
  })
  .describe(
    "A path from the root of the repository, e.g. apps/api/src/orders/ship-order.workflow.ts",
  );
const text = z.string().max(2_000_000);

/**
 * Whether a path is an environment file (`.env`, `.env.local`, …), which holds secrets and must
 * never be committed: `.env.example` holds names and dummy values only, and is allowed.
 */
const isEnvFile = (file: string) =>
  /^\.env(?:\..+)?$/i.test(file.split("/").at(-1)!) && !file.endsWith(".env.example");

/** Refuses a write to an environment file, as the project's rules do not let one into a commit. */
function refuseEnvFile(file: string) {
  if (isEnvFile(file)) {
    throw new ApiError(
      `${file} is an environment file: it is not written through this tool, and secrets never go into a commit. Set the value as a variable of the environment in the console; .env.example may hold names and dummy values.`,
    );
  }
}

/** Refuses a path inside `node_modules`: the packages are installed, never written by hand (C11). */
function refuseInstalledPackage(file: string) {
  if (file.split("/").includes("node_modules")) {
    throw new ApiError(
      `${file} is inside node_modules: packages are installed from package.json, not written as files.`,
    );
  }
}

/**
 * The tools that read and write the code of a project (ADR 0050), as the explorer and the editor
 * do: a write is a draft of a branch, formatted by the project's formatter and read again by the
 * parser of the editor, whose problems come back with it; a commit takes the drafts to the branch.
 * A protected branch refuses them (409 `branch_protected`), as in the editor.
 */
export function registerCodeTools(server: McpServer, api: Api, { writes }: { writes: boolean }) {
  function read(
    name: string,
    description: string,
    shape: z.ZodRawShape,
    run: (input: never) => Promise<unknown>,
  ) {
    server.registerTool(
      name,
      {
        description,
        inputSchema: shape,
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      (input) => respond(() => run(input as never)),
    );
  }
  function write(
    name: string,
    description: string,
    shape: z.ZodRawShape,
    run: (input: never) => Promise<unknown>,
  ) {
    if (!writes) return;
    server.registerTool(
      name,
      {
        description: `${description} Changes the code of the project: needs the role Developer or Admin.`,
        inputSchema: shape,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      (input) => respond(() => run(input as never)),
    );
  }

  read(
    "list_branches",
    "Lists the branches of the repository of a project, each with the commit it is at, and its default branch. Example: {projectId}.",
    { projectId },
    async ({ projectId: project }: { projectId: string }) => {
      const repo = (await api.get(repository(project))) as {
        workspace: { defaultBranch: string; branches: unknown[] } | null;
      };
      return (
        repo.workspace ?? {
          problem: "The project has no repository yet, or the executor does not answer",
        }
      );
    },
  );
  read(
    "list_files",
    'Lists the path of every file of a branch (never node_modules), as committed. Example: {projectId, branch: "main"}.',
    { projectId, branch },
    ({ projectId: project, branch: name }: { projectId: string; branch: string }) =>
      api.get(`${repository(project)}/files`, { branch: name }),
  );
  read(
    "list_directory",
    'Lists the folders and files directly under a path of a branch; the root when `path` is left out. Example: {projectId, branch: "main", path: "apps/api/src"}.',
    { projectId, branch, path: path.optional() },
    ({
      projectId: project,
      branch: name,
      path: at,
    }: {
      projectId: string;
      branch: string;
      path?: string;
    }) => api.get(`${repository(project)}/tree`, { branch: name, path: at }),
  );
  read(
    "read_file",
    'Reads a file of a branch as the editor shows it: the draft if one was saved and not committed yet, else the committed text. Example: {projectId, branch: "main", path: "apps/api/src/orders/orders.table.ts"}.',
    { projectId, branch, path },
    async ({
      projectId: project,
      branch: name,
      path: at,
    }: {
      projectId: string;
      branch: string;
      path: string;
    }) => {
      const draft = await orMissing<DraftRead>(
        api.get(`${repository(project)}/drafts/file`, { branch: name, path: at }),
      );
      if (draft && draft.content !== null) {
        return { path: at, from: "draft", encoding: draft.encoding, content: draft.content };
      }
      if (draft) return { path: at, from: "draft", deleted: true };
      const file = (await api.get(`${repository(project)}/file`, {
        branch: name,
        path: at,
      })) as FileRead;
      return {
        path: at,
        from: "commit",
        commit: file.commit,
        encoding: file.encoding,
        content: file.content,
      };
    },
  );
  read(
    "list_drafts",
    "Lists the files changed on a branch and not committed yet (added, modified, deleted), and whether each is behind its branch or holds conflicts. Example: {projectId, branch}.",
    { projectId, branch },
    ({ projectId: project, branch: name }: { projectId: string; branch: string }) =>
      api.get(`${repository(project)}/drafts`, { branch: name }),
  );
  read(
    "read_index",
    "Reads what the code of a branch holds as the editor understands it: its workflows (with their steps), functions, events and tables, its routes (each HTTP workflow with its `access`: key, user or public), and the problems found in the code (each with the file, the place and the sentence the editor shows), and the modules no other module imports. It reads the files as committed, not your uncommitted drafts: commit first, or run_checks with `drafts: true`, to see the problems of what you wrote. Use it after a commit to check the project. Example: {projectId, branch}.",
    { projectId, branch },
    async ({ projectId: project, branch: name }: { projectId: string; branch: string }) => {
      const index = (await api.get(`${repository(project)}/index`, { branch: name })) as {
        problems?: unknown[];
      };
      const unloaded = await unloadedModules(api, project, name);
      return { ...index, problems: [...(index.problems ?? []), ...unloaded] };
    },
  );
  read(
    "compare_branches",
    'Compares two branches before a merge: the commits and files `source` has that `target` lacks, the files that would conflict, and whether it is a fast-forward. Example: {projectId, source: "feature/x", target: "main"}.',
    { projectId, source: branch, target: branch },
    ({
      projectId: project,
      source,
      target,
    }: {
      projectId: string;
      source: string;
      target: string;
    }) => api.get(`/projects/${project}/branch-merges/comparison`, { source, target }),
  );

  write(
    "write_file",
    'Writes a file on a branch, as a draft (create it, or replace its whole text). TypeScript is formatted by the project\'s formatter first; a file the formatter cannot parse is refused with the formatter\'s exact message and nothing is saved. The editor\'s own checks then read it: the answer lists their problems (errors and warnings, with the place), which you must fix by writing the file again. `problems` does not include type errors nor unresolved imports: pass `check: true` (on the last file of a change) to run the checks of the branch with its drafts and get their output, which takes up to 45 s. Writing a table also lists in `migrationWarnings` what its change may do to the rows already there (a required column with no default, a column dropped, a type changed, a unique constraint added): it stops nothing, so fix them before the commit. Nothing is committed: call commit_changes. Example: {projectId, branch: "feature/x", path: "apps/api/src/orders/orders.table.ts", content: "…"}.',
    {
      projectId,
      branch,
      path,
      content: text,
      check: z.boolean().optional().describe("Also run the types, lint and tests, with the drafts"),
    },
    async ({
      projectId: project,
      branch: name,
      path: at,
      content,
      check = false,
    }: {
      projectId: string;
      branch: string;
      path: string;
      content: string;
      check?: boolean;
    }) => {
      refuseEnvFile(at);
      refuseInstalledPackage(at);
      // Taken now: what the save itself takes counts in the time a client waits.
      const deadline = Date.now() + CHECK_WAIT_MS;
      let body = content;
      if (at.endsWith(".ts")) {
        body = (
          (await api.send("POST", `${repository(project)}/format`, {
            branch: name,
            path: at,
            content,
          })) as { content: string }
        ).content;
      }
      const repo = (await api.get(repository(project))) as {
        workspace: { branches: { name: string; head: string }[] } | null;
      };
      const head = repo.workspace?.branches.find((item) => item.name === name)?.head;
      if (!head)
        throw new ApiError(`The branch ${name} does not exist: create it with create_branch`);
      const committed = await orMissing<FileRead>(
        api.get(`${repository(project)}/file`, { branch: name, path: at }),
      );
      const draft = await orMissing<DraftRead>(
        api.get(`${repository(project)}/drafts/file`, { branch: name, path: at }),
      );
      await api.send("PUT", `${repository(project)}/drafts`, {
        branch: name,
        path: at,
        content: body,
        encoding: "utf-8",
        base: head,
        baseSha: committed?.sha ?? null,
        ...(draft ? { previous: draft.updatedAt } : {}),
      });
      // The draft is saved by now: a check that cannot run is said beside it, never instead.
      const unchecked = (error: unknown) => {
        if (!(error instanceof ApiError)) throw error;
        return { error: error.message };
      };
      const hidden = await hiddenEffectsOf(api, project, name, at, body).catch(unchecked);
      return {
        saved: true,
        branch: name,
        path: at,
        formatted: body !== content,
        problems: [...problemsOf(at, body), ...(Array.isArray(hidden) ? hidden : [])],
        ...migrationNote(await tableChangesOf(api, project, name, [{ path: at, next: body }])),
        ...(Array.isArray(hidden) ? {} : { importsNotChecked: hidden.error }),
        ...(check
          ? { checks: await checkDrafts(api, project, name, { deadline }).catch(unchecked) }
          : { typesChecked: false }),
      };
    },
  );
  write(
    "move_file",
    "Moves or renames a file of a branch, as drafts. It does not rewrite the imports of the other files: read_index and write_file them. Example: {projectId, branch, from, to}.",
    { projectId, branch, from: path, to: path },
    ({
      projectId: project,
      branch: name,
      from,
      to,
    }: {
      projectId: string;
      branch: string;
      from: string;
      to: string;
    }) => {
      refuseEnvFile(to);
      refuseInstalledPackage(to);
      return api.send("POST", `${repository(project)}/drafts/move`, { branch: name, from, to });
    },
  );
  write(
    "delete_file",
    "Deletes a file of a branch, as a draft; deleting a file only added by a draft gives the draft up. As the console does, it also takes the deleted file out of the other files that name it (a module that imports the workflow, a controller that runs it), and deletes a controller it leaves empty: the answer lists them as `rewritten` and `deleted`, and `mentions` lists the lines that still name the file, to fix by hand. Example: {projectId, branch, path}.",
    { projectId, branch, path },
    async ({
      projectId: project,
      branch: name,
      path: at,
    }: {
      projectId: string;
      branch: string;
      path: string;
    }) => {
      const plan = await deletionPlan(api, project, name, at);
      const answer = (await api.send("POST", `${repository(project)}/drafts/delete`, {
        branch: name,
        path: at,
        rewrites: plan.rewrites,
        ...(plan.deletes.length > 0 && { deletes: plan.deletes }),
      })) as Record<string, unknown>;
      return {
        ...answer,
        undone: plan.undone,
        mentions: plan.mentions,
        ...(plan.complete
          ? {}
          : {
              warning:
                "The search did not read every file, so `mentions` may be incomplete: run run_checks to find the imports left.",
            }),
      };
    },
  );
  write(
    "commit_changes",
    'Commits drafts of a branch (all of them, or the `paths` given), with the account as the author, and pushes the branch when the project has a remote. Refused if a draft is behind its branch or holds conflicts, if a draft is a file the .gitignore of the project leaves out (not tracked yet), or if a draft looks like it holds a secret (an environment file with a key, a private key, a key of a known service): the answer says where, and the commit goes through only if the call is made again with `acceptSecrets: true`, when they are not secrets; otherwise discard the draft and use a variable of the environment. Before it commits, the checks of the drafts (types, lint, tests) run, up to 40 s: if they fail, nothing is committed and their errors come back; pass `skipChecks: true` to commit anyway. Errors of the editor in the files to commit (as write_file lists them, e.g. an effect outside a step) stop it too, and warnings come back in `problems`, among them a route that is public (no `@ForKey()` or `@ForUser()`) and was not. The same `migrationWarnings` as write_file come back for the tables it commits (they stop nothing). Checks that do not end in time, or an install that fails, do not stop the commit: the answer says `checks.status` is `not_verified`. Committing a table also writes its migration, in a second commit (`chore: database migration`) a few seconds later: the answer does not hold it, and merge_branches called at once answers 409 until it is written, so wait about 5 s (or call get_job / list_branches) before merging. Example: {projectId, branch, message: "feat: add the orders table"}.',
    {
      projectId,
      branch,
      message: z.string().trim().min(1).max(10_000),
      paths: z.array(path).min(1).max(1000).optional(),
      skipChecks: z.boolean().optional().describe("Commit without running the checks first"),
      acceptSecrets: z
        .boolean()
        .optional()
        .describe("Commit though a draft looks like it holds a secret, once checked it is none"),
    },
    async ({
      projectId: project,
      branch: name,
      message,
      paths,
      skipChecks = false,
      acceptSecrets = false,
    }: {
      projectId: string;
      branch: string;
      message: string;
      paths?: string[];
      skipChecks?: boolean;
      acceptSecrets?: boolean;
    }) => {
      const author = await authorOf(api);
      const files =
        paths ??
        (
          (await api.get(`${repository(project)}/drafts`, { branch: name })) as {
            drafts: { path: string }[];
          }
        ).drafts.map((draft) => draft.path);
      if (files.length === 0) throw new ApiError(`The branch ${name} has no draft to commit`);
      const editor = await editorProblemsOf(api, project, name, files, { committed: false });
      if (editor.errors.length > 0 && !skipChecks) {
        throw new ApiError(
          `Not committed: the editor finds errors in the files to commit: ${JSON.stringify(editor.errors)}. Fix them with write_file, then call again (skipChecks: true commits anyway).`,
        );
      }
      const checks = skipChecks
        ? undefined
        : await gateOnChecks(api, project, name, { drafts: true, doing: "committed" });
      const problems = [
        ...editor.errors,
        ...editor.warnings,
        ...(await openedRoutesOf(api, project, name, files)),
      ];
      const tableFiles = files.filter((file) => file.endsWith(".table.ts"));
      const dataChanges =
        tableFiles.length === 0
          ? []
          : await tableChangesOf(
              api,
              project,
              name,
              await Promise.all(
                tableFiles.map(async (path) => ({
                  path,
                  next: (await readShown(api, project, name, path))?.text,
                })),
              ),
            );
      const made = (await api.send("POST", `${repository(project)}/commits`, {
        branch: name,
        message,
        author,
        paths: files,
        ...(acceptSecrets && { acceptSecrets }),
      })) as object;
      const commit = {
        ...made,
        ...(problems.length > 0 ? { problems } : {}),
        ...migrationNote(dataChanges),
      };
      if (!checks || checks.status === "passed" || !checks.running)
        return checks ? { ...commit, checks } : commit;
      // The job of the drafts cannot end well now: its drafts are committed, and it would fail on
      // "Nothing to commit". The commit is checked instead, by a job to follow.
      try {
        const job = (await api.send("POST", `${repository(project)}/checks`, {
          branch: name,
          drafts: false,
        })) as { id: string };
        return {
          ...commit,
          checks: {
            status: "not_verified",
            jobId: job.id,
            reason: `The checks did not end in time: get_job ${job.id} gives them for the commit`,
          },
        };
      } catch {
        // The commit is made: an error here would have it made twice.
        return {
          ...commit,
          checks: {
            status: "not_verified",
            reason: "The checks did not end in time; run_checks gives them for the commit",
          },
        };
      }
    },
  );
  write(
    "create_branch",
    'Creates a branch from another one, pushed when the project has a remote. Example: {projectId, name: "mcp/orders", from: "main"}.',
    { projectId, name: branch, from: branch },
    ({ projectId: project, name, from }: { projectId: string; name: string; from: string }) =>
      api.send("POST", `${repository(project)}/branches`, { name, from }),
  );
  write(
    "merge_branches",
    'Merges `source` into `target` through git. Refused when the two conflict (see compare_branches) or when `target` is the branch of a protected environment. Refused too when a file `source` changed still holds conflict marks (an extension update that met a change): the answer lists the files, settle them first. Refused too when the migrations it brings may fail on rows already there (a required column with no default added to a table that has rows, a column dropped, a type changed, a unique constraint added): the answer lists them as the console does, and the merge goes through only if the call is made again with `acceptMigrationWarnings: true`, after the table has been given a default or the data checked. Before it merges, the checks of `source` as committed run, up to 40 s: if they fail, nothing is merged and their errors come back; `skipChecks: true` merges anyway. Checks that do not end in time do not stop it. The errors of the editor in the files it brings (as write_file lists them, e.g. an effect outside a step) stop it too; warnings come back in `problems`. Example: {projectId, source: "mcp/orders", target: "main"}.',
    {
      projectId,
      source: branch,
      target: branch,
      acceptMigrationWarnings: z
        .boolean()
        .optional()
        .describe("Merge although the migrations may fail on rows already there"),
      skipChecks: z.boolean().optional().describe("Merge without running the checks first"),
    },
    async ({
      projectId: project,
      source,
      target,
      acceptMigrationWarnings = false,
      skipChecks = false,
    }: {
      projectId: string;
      source: string;
      target: string;
      acceptMigrationWarnings?: boolean;
      skipChecks?: boolean;
    }) => {
      const comparison = (await api.get(`/projects/${project}/branch-merges/comparison`, {
        source,
        target,
      })) as {
        source: { head: string };
        target: { head: string | null };
        migrations?: { path: string; warnings: unknown[] }[];
        files: { items: { path: string; status: string }[] };
        marked?: string[];
      };
      // The server refuses it too, for every way to merge; said here with the files, before the checks.
      if (comparison.marked !== undefined && comparison.marked.length > 0) {
        throw new ApiError(
          `Not merged: ${source} still holds conflict marks (<<<<<<< … >>>>>>>) in ${comparison.marked.join(", ")}, as an extension update leaves them where it met a change. Settle them with write_file, commit, then merge again.`,
        );
      }
      // The console asks before it merges such a migration; here the call says it again. A
      // deploy of the target fails on them otherwise, and it keeps the version before.
      const warned = (comparison.migrations ?? []).filter((one) => one.warnings.length > 0);
      if (warned.length > 0 && !acceptMigrationWarnings) {
        throw new ApiError(
          `Not merged: these migrations may fail on rows already in the database of ${target}, or lose data: ${JSON.stringify(warned)}. A migration already in the branch is not undone by a later one: to give a new column a default or make it optional, change that migration's own migration.sql (a later DROP NOT NULL still leaves the first one failing), or check the data, then commit again. A migration rewritten after it was applied is listed as migration_rewritten: add a new migration instead. To merge as it is, call merge_branches again with acceptMigrationWarnings: true.`,
        );
      }
      const brought = comparison.files.items
        .filter((file) => file.status !== "deleted")
        .map((file) => file.path);
      const editor = await editorProblemsOf(api, project, source, brought, { committed: true });
      if (editor.errors.length > 0 && !skipChecks) {
        throw new ApiError(
          `Not merged: the editor finds errors in the files ${source} brings: ${JSON.stringify(editor.errors)}. Fix them and commit, then call again (skipChecks: true merges anyway).`,
        );
      }
      const checks = skipChecks
        ? undefined
        : await gateOnChecks(api, project, source, { drafts: false, doing: "merged" });
      const author = await authorOf(api);
      const merged = (await api.send(
        "POST",
        `/projects/${project}/branch-merges?source=${encodeURIComponent(source)}&target=${encodeURIComponent(target)}`,
        {
          expected: { source: comparison.source.head, target: comparison.target.head },
          author,
        },
      )) as object;
      const problems = [...editor.errors, ...editor.warnings];
      if (problems.length > 0) Object.assign(merged, { problems });
      if (!checks) return merged;
      // `running` is for commit_changes, which checks the commit again when it is.
      const { running: _running, ...shown } = checks as typeof checks & { running?: boolean };
      return { ...merged, checks: shown };
    },
  );
}

/** The author of a commit: the account the server is signed in as. */
async function authorOf(api: Api) {
  const session = (await api.get("/session")) as {
    account: { name: string; email: string } | null;
  };
  if (!session.account) {
    throw new ApiError("A commit needs an account to be its author: set NEITHLY_STUDIO_API_KEY");
  }
  return { name: session.account.name, email: session.account.email };
}
