import { z } from "zod";

import { say } from "./say";
import { secretFindingSchema } from "./secrets";

// The git repository of a project, which the executor holds (ADR 0020), as the API and the pages
// share it.

const datetime = z.iso.datetime({ offset: true });

const commitSha = z.string().regex(/^[0-9a-f]{40}$/, { error: () => say("common.commit") });

/**
 * A branch name the executor takes: letters, digits, `.`, `_`, `-`, and `/` between parts, none
 * starting with `.` or `-` nor ending with `.lock`, no `..`, no `.` at the end. The same rule as
 * apps/executor's.
 */
export const branchNameSchema = z
  .string()
  .trim()
  .min(1, { error: () => say("branch.required") })
  .max(200, { error: () => say("common.maxCharacters", { max: "200" }) })
  .regex(/^[A-Za-z0-9._/-]+$/, { error: () => say("branch.characters") })
  .refine(
    (name) =>
      !name.includes("..") &&
      !name.endsWith(".") &&
      name
        .split("/")
        .every(
          (part) =>
            part.length > 0 &&
            !part.startsWith(".") &&
            !part.startsWith("-") &&
            !part.endsWith(".lock"),
        ),
    { error: () => say("branch.parts") },
  );

/** The address of a remote: https, without credentials, which the token carries instead. */
export const remoteUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (url) => {
      try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" && !parsed.username && !parsed.password;
      } catch {
        return false;
      }
    },
    { error: () => say("url.remote") },
  );

/** A token that reads and pushes the remote; it never comes back from the API. */
export const repositoryTokenSchema = z
  .string()
  .trim()
  .min(1, { error: () => say("remote.token") })
  .max(4096);

export const remoteSchema = z.object({
  url: remoteUrlSchema,
  /** None for a public repository read without a token (it cannot be pushed to). */
  token: repositoryTokenSchema.optional(),
  /** The CI to add to the code pushed to this empty remote. */
  ci: z.enum(["github", "gitlab"]).optional(),
});

/**
 * The branches a new project works on, and who follows each (`FIXED_ENVIRONMENTS`, which a test
 * holds to this): never its main branch, that Production follows. Protected, Production would
 * leave the editor of the new project read only (test of 2026-12-15, L7).
 */
const WORKING_BRANCHES: ReadonlyMap<string, "branch.workingDev" | "branch.workingStaging"> =
  new Map([
    ["dev", "branch.workingDev"],
    ["staging", "branch.workingStaging"],
  ]);

/**
 * How a project gets its repository: `empty`, a new monorepo committed by the platform, pushed to
 * `remote` if one is given (it must be empty); `remote`, the repository at `remote` as it is.
 */
export const createRepositorySchema = z
  .object({
    start: z.enum(["empty", "remote"]),
    /** The branch of the first commit; a repository that exists keeps its own. */
    defaultBranch: branchNameSchema.default("main"),
    remote: remoteSchema.optional(),
  })
  .refine((body) => body.start === "empty" || body.remote !== undefined, {
    error: () => say("remote.address"),
    path: ["remote"],
  })
  .refine((body) => body.start === "remote" || !WORKING_BRANCHES.has(body.defaultBranch), {
    error: ({ input }) => {
      const { defaultBranch } = input as { defaultBranch: string };
      return say(WORKING_BRANCHES.get(defaultBranch)!, { name: defaultBranch });
    },
    path: ["defaultBranch"],
  });

export const replaceTokenSchema = z.object({ token: repositoryTokenSchema });

export const newBranchSchema = z.object({ name: branchNameSchema, from: branchNameSchema });

/** A history a fetch kept, brought back as a branch: by its head. */
export const recoverHistorySchema = z.object({ head: z.string().regex(/^[0-9a-f]{40}$/) });

export const repositoryBranchSchema = z.object({ name: z.string(), head: z.string() });

/** A branch made by the platform: pushed when the project has a remote. */
export const createdBranchSchema = repositoryBranchSchema.extend({ pushed: z.boolean() });

/** A commit of a branch, as a list of them shows it. */
const branchCommitSchema = z.object({
  sha: z.string(),
  parents: z.array(z.string()),
  author: z.object({ name: z.string(), email: z.string() }),
  date: datetime,
  subject: z.string(),
});

/** The branch whose protection at the host is asked. */
export const branchProtectionQuerySchema = z.object({ branch: branchNameSchema });

/**
 * Whether a branch is protected by its host, asked of its API (#570, ADR 0057). `unknown`: the host
 * answered, but not what was asked (its token lacks the right, the repository is not visible);
 * `unsupported`: a host whose protection the tool does not read; `no_remote`: no remote to ask.
 */
export const branchProtectionSchema = z.object({
  branch: z.string(),
  state: z.enum(["protected", "unprotected", "unknown", "unsupported", "no_remote"]),
  /** Why it is `unknown`, in a few words. */
  reason: z.string().optional(),
});

/** What deleting a branch would take with it, read before it is asked for. */
export const branchDeletionSchema = z.object({
  branch: z.string(),
  head: z.string(),
  /** The commits no other branch has, the newest first: the first 50, and how many. */
  commits: z.object({ total: z.int(), items: z.array(branchCommitSchema) }),
  /** The drafts kept on it: they stay, as those of any branch that is gone (ADR 0019). */
  drafts: z.int(),
});

/**
 * A branch to delete, at the head the page showed. `unmerged`: with the commits no other branch
 * has, which are lost.
 */
export const deleteBranchSchema = z.object({
  name: branchNameSchema,
  expected: commitSha,
  unmerged: z.boolean().default(false),
});

/** A branch deleted: on the remote too when the project has one. */
export const deletedBranchSchema = repositoryBranchSchema.extend({ pushed: z.boolean() });

/** The longest regular expression the titles of commits can be held to. */
export const MAX_COMMIT_PATTERN = 200;

const compiles = (pattern: string) => {
  try {
    // Built only for the error it throws on a pattern that does not read.
    void new RegExp(pattern, "u");
    return true;
  } catch {
    return false;
  }
};

/**
 * The convention the titles of the commits of a project follow (ADR 0020): none, Conventional
 * Commits, or a regular expression of JavaScript its title matches.
 */
export const commitConventionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("conventional") }),
  z.object({
    kind: z.literal("pattern"),
    // Not trimmed: a space it ends with is part of what it asks.
    pattern: z
      .string()
      .min(1, { error: () => say("commit.pattern") })
      .max(MAX_COMMIT_PATTERN, {
        error: () => say("common.maxCharacters", { max: MAX_COMMIT_PATTERN }),
      })
      .refine(compiles, { error: () => say("commit.patternUnreadable") }),
  }),
]);

/** `type(portée)!: description`, the type in lower case, the scope and the `!` optional. */
const CONVENTIONAL_TITLE = /^[a-z]+(?:\([^()\r\n]+\))?!?: \S/;

/** The first line of a commit message: what the convention holds. */
export const commitTitleOf = (message: string) => message.trim().split(/\r?\n/, 1)[0] ?? "";

/**
 * What is wrong with the title of `message` under `convention`, in a sentence; nothing when it
 * follows it. The commits the tool writes itself (its migrations) are not held to it.
 */
export function commitTitleProblem(
  message: string,
  convention: CommitConvention,
): string | undefined {
  const title = commitTitleOf(message);
  if (convention.kind === "conventional") {
    return CONVENTIONAL_TITLE.test(title) ? undefined : say("commit.conventional");
  }
  if (convention.kind === "pattern") {
    return new RegExp(convention.pattern, "u").test(title)
      ? undefined
      : say("commit.followsPattern", { pattern: convention.pattern });
  }
  return undefined;
}

/**
 * What serves the remote of a project (ADR 0029): a host whose merge requests the tool mirrors,
 * or `git`, a git server with none, for which the tool keeps its own.
 */
export const REPOSITORY_HOSTS = ["github", "gitlab", "gitea", "forgejo", "git"] as const;

export const repositoryHostSchema = z.enum(REPOSITORY_HOSTS);

export type RepositoryHost = z.infer<typeof repositoryHostSchema>;

/** The host of a remote, chosen by hand, or `auto`: recognized again, from its address or API. */
export const repositoryHostChoiceSchema = z.object({
  host: z.enum([...REPOSITORY_HOSTS, "auto"]),
});

export const repositorySchema = z.object({
  /** Null: the project has no repository yet, and every other field is null. */
  createdAt: datetime.nullable(),
  /** Null while the code lives in the executor only. */
  remote: z
    .object({
      url: z.string(),
      /** The last 4 characters of the token; null without one. */
      tokenHint: z.string().nullable(),
      tokenSetAt: datetime.nullable(),
      /** What serves it: null until it is recognized, which may fail while it cannot be reached. */
      host: z.object({ kind: repositoryHostSchema, chosen: z.boolean() }).nullable(),
    })
    .nullable(),
  fetchedAt: datetime.nullable(),
  /** The convention of the titles of its commits; none without a repository. */
  commitConvention: commitConventionSchema,
  /** What the executor holds; null when it does not answer. */
  workspace: z
    .object({ defaultBranch: z.string(), branches: z.array(repositoryBranchSchema) })
    .nullable(),
});

/**
 * Whether the remote answers with the token kept: `auth`, it refuses it; `unreachable`, it does
 * not answer; `failed`, another refusal. Asked of the remote when the page asks it, never kept.
 */
export const repositoryConnectionSchema = z.object({
  state: z.enum(["connected", "auth", "unreachable", "failed"]),
  checkedAt: datetime,
});

export type RepositoryConnection = z.infer<typeof repositoryConnectionSchema>;

/**
 * What the remote has that the project does not, by branch (the commits someone pushed from outside
 * the tool): `none` with no remote, `unreachable` when it does not answer: neither is an error, the
 * page only shows no badge. Kept for a minute, not asked of the remote at each reading.
 */
export const repositoryRemoteStateSchema = z.object({
  state: z.enum(["none", "connected", "unreachable"]),
  checkedAt: datetime,
  /**
   * `ahead`: the commits of the remote the branch lacks. `lost`: the commits of the branch the
   * remote lacks, which a fetch would drop (its history was rewritten): the tool keeps them (`kept`)
   * but says so before.
   */
  branches: z.array(
    z.object({
      name: z.string(),
      ahead: z.number().int().nonnegative(),
      lost: z.number().int().nonnegative(),
    }),
  ),
  /** The histories a fetch replaced and kept, newest first: commits no branch has any more. */
  kept: z.array(
    z.object({
      branch: z.string(),
      head: z.string(),
      commits: z.number().int().nonnegative(),
      keptAt: datetime,
    }),
  ),
});

export type RepositoryRemoteState = z.infer<typeof repositoryRemoteStateSchema>;

/** Commits by their sha, full or abbreviated, at most 20, separated by commas. */
export const commitDatesQuerySchema = z.object({
  shas: z
    .string()
    .max(20 * 41)
    .transform((value) => value.split(",").filter(Boolean))
    .pipe(
      z
        .array(z.string().regex(/^[0-9a-f]{7,40}$/))
        .min(1)
        .max(20),
    ),
});

/** When each commit the repository has was made, by its full sha; the others are left out. */
export const commitDatesSchema = z.object({ dates: z.record(z.string(), datetime) });

/** A folder or a file on a branch: the root is the empty path. */
export const repositoryPathQuerySchema = z.object({
  branch: branchNameSchema,
  path: z.string().max(1024).default(""),
});

/**
 * A file the editor reads: of a branch, or of one of its commits (the code a version of a
 * workflow started with, ADR 0022).
 */
export const repositoryFileQuerySchema = repositoryPathQuerySchema.extend({
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/, { error: () => say("common.commit") })
    .optional(),
});

/** A branch whose committed files the console downloads as a zip (« Télécharger le code »). */
export const repositoryArchiveQuerySchema = z.object({ branch: branchNameSchema });

/** A file whose bytes the console reads: an image to show, or a file to download. */
export const repositoryRawQuerySchema = repositoryPathQuerySchema.extend({
  /** As a file to save, even an image, rather than to show. */
  download: z.enum(["1"]).optional(),
  /**
   * The blob the console read, which the route does not use: it gives each version of a file an
   * address of its own, as a page keeps an image by its address whatever its cache headers say.
   */
  sha: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
});

export const repositoryTreeSchema = z.object({
  branch: z.string(),
  path: z.string(),
  /** Folders first, then by name. */
  entries: z.array(
    z.object({
      name: z.string(),
      path: z.string(),
      type: z.enum(["folder", "file", "symlink", "submodule"]),
      /** A file's size in bytes; null for the others. */
      size: z.int().nullable(),
    }),
  ),
});

/**
 * The paths of every file of a branch, never under `node_modules`, for the palette (ADR 0020);
 * `truncated` past 20,000.
 */
export const repositoryFilesSchema = z.object({
  branch: z.string(),
  paths: z.array(z.string()),
  truncated: z.boolean(),
});

export const repositoryFileSchema = z.object({
  branch: z.string(),
  path: z.string(),
  sha: z.string(),
  size: z.int(),
  /** The commit it was read at. */
  commit: z.string(),
  /** `binary`: not UTF-8 text, or with a NUL byte; its content is null. */
  encoding: z.enum(["utf-8", "binary"]),
  content: z.string().nullable(),
});

/** What failed with the repository, for the page to say it. */
export const REPOSITORY_PROBLEMS = [
  /**
   * The executor does not answer, or refuses the platform (its secret); or the API's formatter
   * does not answer.
   */
  "executor_unavailable",
  /** The remote refused the token. */
  "remote_auth",
  "remote_unreachable",
  "remote_failed",
  /** The remote moved since the last fetch. */
  "remote_moved",
  "remote_not_empty",
  "has_remote",
  "no_remote",
  "workspace_exists",
  /** The npm registry of the installation does not answer (ADR 0089). */
  "registry_unavailable",
  "branch_exists",
  /** The branch moved since the change was made. */
  "branch_moved",
  "not_found",
  "invalid",
  "too_large",
  /** The branch changed a draft's file since it started: merge it first. */
  "draft_stale",
  /** A draft still holds conflict markers. */
  "draft_conflicts",
  /** A draft is a file the `.gitignore` of the project leaves out, and the branch does not track. */
  "draft_ignored",
  /** A draft looks like it holds a secret: `findings` say where; sent again with `acceptSecrets`. */
  "secrets_found",
  /** The branch is the one of a protected environment: read only in the tool. */
  "branch_protected",
  /** The default branch is never deleted: the repository starts from it. */
  "default_branch",
  /** An environment runs the branch: it changes branch first. */
  "branch_of_environment",
  /** The branch has commits no other branch has: deleted only when told so. */
  "branch_not_merged",
  /** The history of the migrations is not as the tool knows it: it repairs none of it. */
  "migrations_unreadable",
  /** The migrations that block Dev are not those asked to go, or a deploy may be applying them. */
  "migrations_changed",
  "fix_refused",
  /** An environment the tool does not deploy may have applied a migration asked to go. */
  "migrations_elsewhere",
  /** The title of a commit does not follow the convention of the project. */
  "commit_convention",
  /** A file a draft would create is on the branch already, or has a draft. */
  "file_exists",
  /** The draft a text was typed over was saved since, elsewhere: another tab, or someone else. */
  "draft_changed",
  /** The executor has no Postgres or no Valkey to make the bases of Dev in. */
  "dev_unavailable",
  /** Merging conflicts, in the files of `paths` (ADR 0029). */
  "merge_conflict",
  /** Two branches with no commit in common: never merged. */
  "unrelated_histories",
  /** The target has every commit of the source: nothing to merge. */
  "up_to_date",
  /** The remote refused a push: a protected branch, a hook. */
  "remote_refused",
  /** The token may not write the workflow files of GitHub Actions. */
  "remote_workflows",
  /** The migration of the last change of the tables of the source is being written: wait for it. */
  "migration_writing",
  /** It could not be written, and the target is the branch of a protected environment. */
  "migration_unwritten",
  /** The source still holds conflict marks (an update of an extension): settle them first. */
  "conflict_marks_left",
  /** The formatter cannot read the code: `said` is why, in its own words. */
  "unformatted",
  /** Code nested too deep for the formatter. */
  "too_nested",
  /** The formatter did not start, or did not answer in time. */
  "formatter_unavailable",
] as const;

export const repositoryProblemSchema = z.enum(REPOSITORY_PROBLEMS);

export const repositoryErrorSchema = z.object({
  statusCode: z.int(),
  problem: repositoryProblemSchema,
  message: z.string(),
  /** The files a merge conflicts in (`merge_conflict`). */
  paths: z.array(z.string()).optional(),
  /**
   * The words of another, shown as they are: of the host that refused (`host_forbidden`,
   * `host_refused`, ADR 0029), or of the formatter (`unformatted`). Of `commit_convention`, the
   * regular expression of the project, when it has one.
   */
  said: z.string().optional(),
  /** Where a commit looks like it holds a secret (`secrets_found`). */
  findings: z.array(secretFindingSchema).optional(),
});

export type Repository = z.infer<typeof repositorySchema>;
export type CommitConvention = z.output<typeof commitConventionSchema>;
export type RepositoryTree = z.infer<typeof repositoryTreeSchema>;
export type RepositoryFiles = z.infer<typeof repositoryFilesSchema>;
export type GoneDraftBranches = z.infer<typeof goneDraftBranchesSchema>;
export type RepositoryFile = z.infer<typeof repositoryFileSchema>;
export type RepositoryProblem = z.infer<typeof repositoryProblemSchema>;

/**
 * A path in the repository, as the executor takes it: relative, with `/`, no `.` or `..` part, no
 * `.git`, no control character, nothing git would read as an option.
 */
export const repositoryPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) => {
      const parts = path.split("/");
      return (
        !path.includes("\\") &&
        // oxlint-disable-next-line no-control-regex -- control characters are what it refuses
        !/[\u0000-\u001f\u007f]/.test(path) &&
        !path.startsWith("-") &&
        parts.every((part) => part !== "" && part !== "." && part !== ".." && part !== ".git")
      );
    },
    { error: () => say("path.format") },
  );

const objectIdSchema = z.string().regex(/^[0-9a-f]{40}$/, { error: () => say("common.commit") });

/** The text a draft holds at most: the most the editor reads of a file. */
export const MAX_DRAFT_LENGTH = 2 * 1024 * 1024;

/**
 * A file of the editor to format as its project does (ADR 0019): after a visual edit, the
 * editor writes the file as the formatter leaves it, with the settings of the branch. Only a
 * TypeScript file: the editor edits only workflows visually.
 */
export const formatFileSchema = z.object({
  branch: branchNameSchema,
  path: repositoryPathSchema.refine((path) => path.endsWith(".ts"), {
    error: () => say("path.typescript"),
  }),
  content: z.string().max(MAX_DRAFT_LENGTH, { error: () => say("common.maxSize") }),
});

export const formattedFileSchema = z.object({ content: z.string() });

/** A name of the database an answer to drizzle-kit may hold: HINT_NAME of the executor. */
const sqlNameSchema = z.string().regex(/^[A-Za-z0-9_]{1,63}$/);

/**
 * How a draft holds its file: `utf-8`, its text, or `base64`, the bytes of a binary file (an
 * image replaced in the editor), as many as a text holds at most.
 */
export const draftEncodingSchema = z.enum(["utf-8", "base64"]);

/** How many bytes a base64 text holds, read from its length: four letters hold three bytes. */
export const bytesOfBase64 = (base64: string) =>
  (base64.length / 4) * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

/** The base64 of `MAX_DRAFT_LENGTH` bytes: the longest content of a binary draft. */
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_DRAFT_LENGTH / 3);

/**
 * The draft a text was typed over, by the `updatedAt` the tool gave it; null: over no draft, the
 * file as the branch has it. A save that says it is refused (`draft_changed`) when the draft is
 * no longer that one: another tab, or someone else, saved it since, and the last save would win
 * over a text the editor never showed. A draft gone since (committed, given up elsewhere) is made
 * again: the text typed is kept. Left out, the last save wins.
 */
const previousDraftSchema = datetime.nullable().optional();

/**
 * A draft saved as it is typed: its text, or its bytes in base64 (null: the file is deleted), and
 * where it started.
 */
/** A tab of the console, as it names itself to the drafts it saves. */
export const draftEditorSchema = z.string().min(1).max(64);

/**
 * A column the tool renamed in the file of a table, by its names in the database: what drizzle-kit
 * asks when one goes and another comes (gardening test of 2026-12-15, L4).
 */
export const columnRenameSchema = z.object({
  table: sqlNameSchema,
  from: sqlNameSchema,
  to: sqlNameSchema,
});

export const saveDraftSchema = z
  .object({
    branch: branchNameSchema,
    path: repositoryPathSchema,
    content: z
      .string()
      .max(MAX_BASE64_LENGTH, { error: () => say("common.maxSize") })
      .nullable(),
    encoding: draftEncodingSchema.default("utf-8"),
    /** The commit of the branch the file was read at. */
    base: objectIdSchema,
    /** The file's blob at `base`; null for a new file. */
    baseSha: objectIdSchema.nullable(),
    previous: previousDraftSchema,
    /**
     * The text of the draft it was typed over (`previous`), for the server to merge with what was
     * saved since, as git does, instead of refusing the save (ADR 0034). A text file only; with
     * none, a draft saved since still refuses the save.
     */
    ancestor: z.string().max(MAX_BASE64_LENGTH).optional(),
    /**
     * The tab it is typed in, an id the console makes for each one: another tab that opens the
     * file is told it is being edited elsewhere (ADR 0019).
     */
    savedBy: draftEditorSchema.optional(),
    /** The columns renamed since the last save: the draft keeps them with those before. */
    renames: z.array(columnRenameSchema).max(200).default([]),
  })
  .superRefine((draft, context) => {
    if (draft.content === null) return;
    const issue = (message: string) =>
      context.addIssue({ code: "custom", message, path: ["content"] });
    if (draft.encoding === "utf-8") {
      if (draft.content.length > MAX_DRAFT_LENGTH) issue(say("common.maxSize"));
    } else if (draft.content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(draft.content)) {
      // A plain class, never a repeated group: a regular expression on megabytes stays linear.
      issue(say("common.base64"));
    } else if (bytesOfBase64(draft.content) > MAX_DRAFT_LENGTH) {
      issue(say("common.maxSize"));
    }
  });

/**
 * The most drafts saved together: an element writes a few, a module those of the controllers it
 * takes over, an assistant the files of one change. Their size is bounded apart: the API reads
 * their body under the limit of one draft (`MAX_BODY`), and a longer body gets 413.
 */
export const MAX_DRAFTS_TOGETHER = 50;

/** A piece of a project (ADR 0025) to add to a branch: the database, the workflow engine, or the signed-in users (ADR 0069). */
export const addPieceSchema = z.object({
  branch: branchNameSchema,
  piece: z.enum(["database", "engine", "users"]),
});

/** The files whose drafts add it; none where the branch has it. */
export const addedPieceSchema = z.object({ files: z.array(z.string()) });

/**
 * Drafts saved together, all or none: a new element and the files that list it. A draft with no
 * `baseSha` creates its file, which neither the branch nor another draft may have, unless it says
 * the draft it was written over (`previous`): it then writes again a draft that adds its file, a
 * module « En faire un module » made and not committed yet.
 */
export const saveDraftsSchema = z.object({
  branch: branchNameSchema,
  drafts: z
    .array(
      z.object({
        path: repositoryPathSchema,
        content: z.string().max(MAX_DRAFT_LENGTH, { error: () => say("common.maxSize") }),
        base: objectIdSchema,
        baseSha: objectIdSchema.nullable(),
        previous: previousDraftSchema,
      }),
    )
    .min(1)
    .max(MAX_DRAFTS_TOGETHER, { error: () => say("files.tooMany", { max: MAX_DRAFTS_TOGETHER }) })
    .refine((drafts) => new Set(drafts.map((draft) => draft.path)).size === drafts.length, {
      error: () => say("files.once"),
    }),
});

export const draftRefSchema = z.object({ branch: branchNameSchema, path: repositoryPathSchema });

/**
 * The most files a move rewrites the imports of, besides the file moved: their texts together
 * stay under the limit of a body (`MAX_BODY`), a longer body gets 413.
 */
export const MAX_REWRITES = 200;

/**
 * Files whose imports an editor wrote again for a change of another file, saved with it, all or
 * none, each from what it was read at.
 */
const rewritesSchema = z
  .array(
    z.object({
      path: repositoryPathSchema,
      content: z.string().max(MAX_DRAFT_LENGTH, { error: () => say("common.maxSize") }),
      base: objectIdSchema,
      baseSha: objectIdSchema.nullable(),
    }),
  )
  .max(MAX_REWRITES, { error: () => say("files.tooMany", { max: MAX_REWRITES }) })
  .default([]);

/**
 * A file moved or renamed in the editor (F-deplacer), as drafts: `to` gets the text of `from`,
 * which is deleted. The same move the other way undoes it.
 */
export const moveDraftSchema = z
  .object({
    branch: branchNameSchema,
    from: repositoryPathSchema,
    to: repositoryPathSchema,
    /**
     * The text `to` gets in place of the one of `from`: its imports named from its new place.
     * None, the text moves as it is; a binary file has no text to give.
     */
    content: z
      .string()
      .max(MAX_DRAFT_LENGTH, { error: () => say("common.maxSize") })
      .optional(),
    /**
     * The other files whose imports name the file moved, named again at its new place: saved
     * with the move, all or none, each from what it was read at. One that comes back to the text
     * the branch has at its head, as the same move the other way makes it, has no draft any more.
     */
    rewrites: rewritesSchema,
  })
  .refine((move) => move.from !== move.to, { error: () => say("path.other"), path: ["to"] })
  .refine(
    ({ from, to, rewrites }) => {
      const paths = rewrites.map((rewrite) => rewrite.path);
      return new Set([from, to, ...paths]).size === paths.length + 2;
    },
    { error: () => say("files.onceMoved"), path: ["rewrites"] },
  );

/**
 * A file deleted in the editor as a draft (F-deplacer, the owner's ask of 2026-12-09), with what
 * creating its element wrote in other files taken out of them, as the editor wrote them again:
 * all or none. A deletion the other way is « Garder le fichier ».
 */
export const deleteFileSchema = z
  .object({
    branch: branchNameSchema,
    path: repositoryPathSchema,
    /**
     * The other files that listed it, without it: saved with the deletion, each from what it was
     * read at. One that comes back to the text the branch has at its head has no draft any more.
     */
    rewrites: rewritesSchema,
    /**
     * Other files the deletion leaves with nothing of their own, deleted with it: a controller
     * whose last route ran the workflow of the file (first pass of the staging test of
     * 2026-12-13).
     */
    deletes: z
      .array(repositoryPathSchema)
      .max(MAX_REWRITES, { error: () => say("files.tooMany", { max: MAX_REWRITES }) })
      .default([]),
  })
  .refine(
    ({ path, rewrites, deletes }) => {
      const paths = [...rewrites.map((rewrite) => rewrite.path), ...deletes];
      return new Set([path, ...paths]).size === paths.length + 1;
    },
    { error: () => say("files.onceDeleted"), path: ["rewrites"] },
  );

export const draftKindSchema = z.enum(["added", "modified", "deleted"]);

export const draftSummarySchema = z.object({
  path: z.string(),
  kind: draftKindSchema,
  encoding: draftEncodingSchema,
  base: z.string(),
  baseSha: z.string().nullable(),
  updatedAt: datetime,
  /** The tab whose typing saved it last; null when something else wrote it. */
  savedBy: z.string().nullable(),
  /** The branch changed the file since the draft started: merge it before committing. */
  stale: z.boolean(),
  /** It still holds the markers of a conflict a merge left. */
  conflicted: z.boolean(),
});

export const draftsSchema = z.object({
  branch: z.string(),
  /** The commit the branch is at. */
  head: z.string(),
  /** By path. */
  drafts: z.array(draftSummarySchema),
});

export const draftSchema = z.object({
  branch: z.string(),
  path: z.string(),
  content: z.string().nullable(),
  encoding: draftEncodingSchema,
  base: z.string(),
  baseSha: z.string().nullable(),
  updatedAt: datetime,
  /** The tab whose typing saved it last; null when something else wrote it. */
  savedBy: z.string().nullable(),
  /**
   * The person who typed that save, told by the read of a draft alone; null when nobody typed it,
   * or their account is gone.
   */
  savedByName: z.string().nullable().optional(),
  /** Whether that person is the one reading: two accounts may bear one name. */
  savedByMe: z.boolean().optional(),
  /** The columns renamed in it, told to drizzle-kit once it is committed. */
  renames: z.array(columnRenameSchema),
});

/**
 * The branches that drafts are kept on and that the repository no longer has (ADR 0019): deleted,
 * or renamed elsewhere. Their drafts are listed apart, to move to a branch or give up.
 */
export const goneDraftBranchesSchema = z.object({
  /** By name. */
  branches: z.array(
    z.object({
      branch: z.string(),
      /** How many files it has a draft of. */
      files: z.int(),
      /** When the last of them was saved. */
      updatedAt: datetime,
    }),
  ),
});

/** Moves every draft of a branch to another one, which the repository has. */
export const rebranchDraftsSchema = z
  .object({ from: branchNameSchema, to: branchNameSchema })
  .refine((body) => body.from !== body.to, {
    error: () => say("branch.otherThanDrafts"),
    path: ["to"],
  });

/** How many drafts moved. */
export const rebranchedDraftsSchema = z.object({ moved: z.int() });

/** The drafts saved together, in the order given. */
export const savedDraftsSchema = z.object({ drafts: z.array(draftSchema) });

/**
 * The drafts of the two paths of a move, null where the file is now as the branch has it: `from`
 * when only a draft added it, `to` when the move put back the file the branch has there. Those
 * of the files whose imports it rewrote, in the order given, null for one back to its file.
 */
export const movedDraftsSchema = z.object({
  from: draftSchema.nullable(),
  to: draftSchema.nullable(),
  rewritten: z.array(z.object({ path: z.string(), draft: draftSchema.nullable() })),
});

/**
 * The draft of a file deleted, null when only a draft added it and that draft is given up; those
 * of the files that listed it, in the order given, null for one back to its file.
 */
export const deletedFileSchema = z.object({
  file: draftSchema.nullable(),
  rewritten: z.array(z.object({ path: z.string(), draft: draftSchema.nullable() })),
  /** The other files deleted with it (`deletes`), each as `file` is. */
  deleted: z.array(z.object({ path: z.string(), draft: draftSchema.nullable() })),
});

/** What a merge did to a draft: its conflicts, or that the branch had deleted the file. */
export const mergedDraftSchema = z.object({
  conflicts: z.int(),
  /** The branch deleted the file since: the draft now creates it again. */
  deleted: z.boolean(),
  draft: draftSchema,
});

/** The marker a merge of the executor leaves where both sides changed the same lines. */
export const CONFLICT_MARKER = "<<<<<<< Your draft";
/** The mark of a draft merged before the tool spoke English, still to settle. */
const CONFLICT_MARKERS = [CONFLICT_MARKER, "<<<<<<< Votre brouillon"];

/** Whether a draft still has conflicts to settle. */
export const draftConflicts = (text: string) =>
  CONFLICT_MARKERS.some((marker) => text.includes(marker)) ||
  // The labels a merge of an extension's update gives its two sides are its own (#1462).
  (/^<<<<<<< .+$/m.test(text) && /^>>>>>>> .+$/m.test(text));

export const commitDraftsSchema = z.object({
  branch: branchNameSchema,
  message: z
    .string()
    .trim()
    .min(1, { error: () => say("commit.message") })
    .max(10_000, { error: () => say("common.maxCharacters", { max: "10 000" }) }),
  /** The drafts to commit, by path: the others stay. */
  paths: z
    .array(repositoryPathSchema)
    .min(1, { error: () => say("commit.files") })
    .max(1000),
  /** Commit though a draft looks like it holds a secret: after the warning, when it is none. */
  acceptSecrets: z.boolean().optional(),
});

export const committedSchema = z.object({
  branch: z.string(),
  commit: z.string(),
  parent: z.string().nullable(),
  pushed: z.boolean(),
  /** The drafts the commit took, now gone. */
  committed: z.array(z.string()),
});

export type Draft = z.infer<typeof draftSchema>;
export type DraftSummary = z.infer<typeof draftSummarySchema>;

/**
 * A search in the files of a branch (Ctrl Maj F in the editor), its drafts in place of their
 * files: a text as it is, or a regular expression of JavaScript.
 */
export const repositorySearchSchema = z.object({
  branch: branchNameSchema,
  query: z
    .string()
    .min(1, { error: () => say("search.text") })
    .max(200, { error: () => say("common.maxCharacters", { max: "200" }) }),
  /** « Aa »: the case counts. */
  caseSensitive: z.boolean().default(false),
  /** « ab »: only a whole word, which letters, digits, `_` and `$` continue. */
  wholeWord: z.boolean().default(false),
  /** « .* »: a regular expression of JavaScript. */
  regex: z.boolean().default(false),
});

export const repositorySearchResultSchema = z.object({
  branch: z.string(),
  /** The commit read. */
  head: z.string(),
  /** By path, those with a line that matches. */
  files: z.array(
    z.object({
      path: z.string(),
      /** The text searched is the file's draft. */
      draft: z.boolean(),
      lines: z.array(
        z.object({
          /** From 1. */
          line: z.int(),
          /** The line, or a part of it around its first match when it is long. */
          text: z.string(),
          /** Where `text` starts in the line, in UTF-16 units: 0 unless the line was cut. */
          offset: z.int(),
          /** The matches in `text`, in UTF-16 units, `to` excluded. */
          ranges: z.array(z.object({ from: z.int(), to: z.int() })),
        }),
      ),
    }),
  ),
  /** The lines found. */
  total: z.int(),
  /** The search stopped at its limit of lines, with more left. */
  truncated: z.boolean(),
  /** Some files were not read: too large, or past the most a search reads. */
  partial: z.boolean(),
  /** The search ran out of time (a regular expression that backtracks): nothing is shown. */
  timedOut: z.boolean(),
});

export type RepositorySearch = z.infer<typeof repositorySearchSchema>;
export type RepositorySearchResult = z.infer<typeof repositorySearchResultSchema>;

/**
 * What a job does, step after step. The checks: the folder of the branch, its install, its
 * checks. A deploy of Dev: the same folder and install, the build, its database and Valkey, its
 * migrations, then the start of its applications. The lockfile: the folder, the versions pnpm
 * resolves, then their commit.
 */
export const JOB_STEPS = [
  "checkout",
  "install",
  "checks",
  "tests",
  "build",
  "database",
  "migrate",
  "start",
  "generate",
  "lock",
  "commit",
] as const;

export const jobStepSchema = z.object({
  name: z.enum(JOB_STEPS),
  status: z.enum(["pending", "running", "passed", "failed", "skipped"]),
  startedAt: datetime.nullable(),
  endedAt: datetime.nullable(),
  exitCode: z.int().nullable(),
  /** The end of what it wrote: enough to see why it failed. */
  output: z.string(),
});

/** What drizzle-kit may ask whether it was renamed, as it names them (drizzle-kit 1.0 RC). */
export const MIGRATION_KINDS = [
  "schema",
  "role",
  "table",
  "enum",
  "sequence",
  "view",
  "column",
  "default",
  "policy",
  "check",
  "index",
  "unique",
  "primary_key",
  "foreign key",
] as const;

/**
 * A thing of the schema, as drizzle-kit names it: its schema, its table, its name, as many as its
 * kind has. The names an answer may hold only: it reaches drizzle-kit as an argument through a
 * shell.
 */
const schemaEntitySchema = z.array(sqlNameSchema).min(1).max(3);

/** One answer to drizzle-kit: the new thing is the old one renamed, or a new one. */
export const migrationHintSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("rename"),
    kind: z.enum(MIGRATION_KINDS),
    from: schemaEntitySchema,
    to: schemaEntitySchema,
  }),
  z.object({
    type: z.literal("create"),
    kind: z.enum(MIGRATION_KINDS),
    entity: schemaEntitySchema,
  }),
]);

/**
 * A question drizzle-kit left: is this new thing a rename, and of which of the things of its kind
 * gone (`from`, none for a kind other than a table or a column)? Answered new, they are dropped.
 */
export const migrationQuestionSchema = z.object({
  kind: z.enum(MIGRATION_KINDS),
  entity: schemaEntitySchema,
  from: z.array(schemaEntitySchema),
});

/**
 * What a statement of a migration may do to the rows already there: fail on a table that has some
 * (a column added NOT NULL without a default, NOT NULL set, a type changed), or lose them (a
 * column or a table dropped). drizzle-kit warns of them on a push only, never on `generate`.
 */
export const MIGRATION_WARNING_KINDS = [
  "not_null_without_default",
  "set_not_null",
  "type_change",
  "drop_column",
  "drop_table",
  "drop_schema",
  "add_check",
  "add_unique",
  "rows_rewritten",
  /** A migration both branches have, whose text the merge changes: the target may have applied it. */
  "migration_rewritten",
] as const;

/** One of them, in a migration file of the branch: its table, and its column but for a table. */
export const migrationWarningSchema = z.object({
  kind: z.enum(MIGRATION_WARNING_KINDS),
  /** The file of the migration, from the root of the repository. */
  path: z.string(),
  table: z.string(),
  column: z.string().optional(),
  /** The name of the check or the unique constraint added. */
  constraint: z.string().optional(),
});

/**
 * A job of the executor on a branch: its checks (ADR 0019), a deploy of Dev (ADR 0020), or what the
 * tool writes and commits after a commit: its migrations, its lockfile.
 */
export const jobSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["checks", "tests", "dev", "migrations", "lockfile", "install"]),
  branch: z.string(),
  /** The commit it checks; null until it is read. */
  commit: z.string().nullable(),
  status: z.enum(["queued", "running", "passed", "failed"]),
  createdAt: datetime,
  startedAt: datetime.nullable(),
  endedAt: datetime.nullable(),
  steps: z.array(jobStepSchema),
  /**
   * A checks job of the drafts of its branch over its commit: how many, and when the latest of them
   * was saved. None: the commit alone.
   */
  drafts: z.object({ count: z.int(), savedAt: datetime }).optional(),
  /**
   * A checks job: what the checks the extensions bring found (ADR 0092), each with the file of the
   * project it speaks of. Absent when they found nothing, or did not run.
   */
  problems: z
    .array(z.object({ file: z.string(), path: z.string().optional(), message: z.string() }))
    .optional(),
  /** A migrations job: the answers drizzle-kit was given, when it was given some. */
  hints: z.array(migrationHintSchema).optional(),
  /** A migrations job drizzle-kit stopped on a rename it could not tell: what it asked. */
  questions: z.array(migrationQuestionSchema).optional(),
  /**
   * The last migrations job of a branch, which wrote none: its migration came since, by a merge or a
   * push from elsewhere. What it asked is answered (test of 2026-12-16, Q1).
   */
  settled: z.literal(true).optional(),
  /** A migrations job that committed a migration: what its statements may do to the rows there. */
  warnings: z.array(migrationWarningSchema).optional(),
  /**
   * A deploy of Dev not made, the version before kept running: the migration of its branch could not
   * be written, and its code reads what the database does not have.
   */
  held: z.literal("migration").optional(),
});

/** An application of Dev, as the executor runs it (ADR 0020). */
export const devApplicationSchema = z.object({
  applicationId: z.uuid(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(["running", "restarting", "stopped"]),
  /** How many times it started again after a stop it did not ask for. */
  restarts: z.int(),
  /** Its last stop was for the memory it took, over the most an application of Dev may (1 GB). */
  stoppedFor: z.literal("memory").optional(),
  startedAt: datetime.nullable(),
  /** The end of what it wrote: its logs, its last start included. */
  output: z.string(),
});

/** The Dev of a project: the commit it runs, its latest deploy, and each of its applications. */
export const devStateSchema = z.object({
  branch: z.string(),
  /** The head of its branch in the repository; null while the branch is not there yet. */
  head: z.string().nullable(),
  /** The commit Dev runs, and since when; null before its first deploy. */
  commit: z.string().nullable(),
  deployedAt: datetime.nullable(),
  /** Its latest deploy, as the executor keeps it until it restarts. */
  job: jobSchema.nullable(),
  applications: z.array(devApplicationSchema),
});

/**
 * Dev deployed again by hand. `anyway`: even though the migration of its branch could not be
 * written, for who was told so. Without it, the answer is a deploy `held`, which tells it.
 */
export const deployDevSchema = z.object({ anyway: z.boolean().default(false) }).prefault({});

/** The latest jobs, the latest first: kept by the executor until it restarts. */
export const jobsSchema = z.object({ jobs: z.array(jobSchema) });

/** The tests of a branch, as they are committed (ADR 0042). */
export const startTestsSchema = z.object({ branch: branchNameSchema });

export const startChecksSchema = z.object({
  branch: branchNameSchema,
  /**
   * The drafts of the branch over its head, as a commit of them would be: what « Vérifier » checks
   * (the owner, 2026-12-13). Not asked, or with no draft: the commit alone, as after a commit.
   */
  drafts: z.boolean().default(false),
});

/**
 * What a person decides for a column Dev would refuse (ADR 0087). `value` fills the rows there
 * (a column required); `optional` makes it optional, and empties the rows of a foreign key that
 * name nothing; `undo` puts it back as the last version Dev ran had it.
 */
export const migrationFixSchema = z.discriminatedUnion("action", [
  z.object({
    table: z.string().min(1).max(63),
    column: z.string().min(1).max(1000),
    action: z.literal("value"),
    value: z.string().max(10_000),
  }),
  z.object({
    table: z.string().min(1).max(63),
    column: z.string().min(1).max(1000),
    action: z.literal("optional"),
  }),
  z.object({
    table: z.string().min(1).max(63),
    column: z.string().min(1).max(1000),
    action: z.literal("undo"),
  }),
]);

/** Why Dev would refuse a column, and for how many rows. */
export const migrationBlockerSchema = z.discriminatedUnion("kind", [
  z.object({
    /** `required`: no value on rows that are there; `reference`: a foreign key they break; `type`: values the new type cannot read. */
    kind: z.enum(["required", "reference", "type"]),
    /** The folder-file of the migration that asks for it. */
    migration: z.string(),
    table: z.string(),
    column: z.string(),
    /** Its type in Postgres: `text`, `integer`, `timestamp with time zone`… */
    type: z.string(),
    /** The values of the column when it is a list of values. */
    choices: z.array(z.string()).optional(),
    /** A required column that is also a foreign key: no value settles it, a row must exist. */
    references: z.literal(true).optional(),
    tableRows: z.number().int(),
    rows: z.number().int(),
  }),
  /**
   * A unique column, or group of columns, that rows already break: how many rows hold a value
   * another holds too, never a value. Only undoing the change settles it: the tool never picks
   * which row stays.
   */
  z.object({
    kind: z.literal("duplicate"),
    migration: z.string(),
    table: z.string(),
    /** The columns joined by ", ": what a fix names it by. */
    column: z.string(),
    columns: z.array(z.string()),
    /** The uniqueness takes `Ann` and `ann` for one value. */
    ignoreCase: z.literal(true).optional(),
    tableRows: z.number().int(),
    rows: z.number().int(),
  }),
  /** Refused for a reason none of the fixes settles: only undoing the migration does. */
  z.object({
    kind: z.literal("other"),
    migration: z.string(),
    table: z.string().nullable(),
    message: z.string(),
  }),
]);

/**
 * What Dev would refuse of the migrations it has not applied, tried on its rows in a transaction
 * that is rolled back (ADR 0087). `untried`: it could not tell, and ran nothing.
 */
export const migrationTrialSchema = z.object({
  /** The migrations Dev has not applied, by their folders. */
  pending: z.array(z.string()),
  /** The environment that may have applied one of them: they are not fixed then. */
  heldBy: z.string().nullable(),
  trial: z.discriminatedUnion("state", [
    z.object({ state: z.literal("none") }),
    z.object({ state: z.literal("passed") }),
    z.object({ state: z.literal("blocked"), blockers: z.array(migrationBlockerSchema) }),
    z.object({
      state: z.literal("untried"),
      reason: z.enum(["hand_written", "outside_transaction", "busy", "too_long"]),
      migration: z.string(),
    }),
  ]),
});

/**
 * The migration of a branch written again: with the answers to the questions drizzle-kit left,
 * those of the migration before them included; none, to run it again as it was.
 */
export const startMigrationsSchema = z.object({
  branch: branchNameSchema,
  hints: z.array(migrationHintSchema).max(200).default([]),
  /**
   * Puts the migrations of two branches in a row first, in a commit of its own: those drizzle-kit
   * finds in conflict, and writes no other after. Their SQL does not change.
   */
  repair: z.boolean().default(false),
  /**
   * Removes these migrations first, by their folders, in a commit of its own: all those that block
   * Dev (`blockingMigrationsSchema`), as the person saw them.
   */
  remove: z.array(z.string().min(1).max(255)).min(1).max(1000).optional(),
  /**
   * Corrects the columns Dev would refuse (`migrationTrialSchema`), then writes the migration
   * again: one fix for each column the trial found, as the person chose, or `undoAll`.
   */
  fix: z
    .object({ fixes: z.array(migrationFixSchema).max(500), undoAll: z.boolean().default(false) })
    .optional(),
});

/**
 * The migration of a branch that does not apply in its Dev, and the ones to remove for the next to
 * go: itself, and those after it that Dev has not applied either. While it is there, no commit
 * reaches Dev: it goes before the next ones (test of 2026-12-15, L6).
 */
export const blockingMigrationsSchema = z.object({
  /** Its folder; null when none blocks Dev. */
  failed: z.string().nullable(),
  /** By their folders, the oldest first. */
  migrations: z.array(z.string()),
  /**
   * The environment that may have applied one of them, by its name: it runs a branch that has it,
   * and the tool does not deploy it. They are not removed then.
   */
  heldBy: z.string().nullable(),
});

/** The lockfile of a branch written again: the registry did not answer the first time. */
export const startLockfileSchema = z.object({ branch: branchNameSchema });

export const jobsQuerySchema = z.object({
  branch: branchNameSchema.optional(),
  /** The jobs of a kind: the checks when none is asked. */
  kind: jobSchema.shape.kind.optional(),
});

export type Job = z.infer<typeof jobSchema>;
export type MigrationHint = z.infer<typeof migrationHintSchema>;
export type ColumnRename = z.infer<typeof columnRenameSchema>;
export type BlockingMigrations = z.infer<typeof blockingMigrationsSchema>;
export type MigrationFix = z.infer<typeof migrationFixSchema>;
export type MigrationBlocker = z.infer<typeof migrationBlockerSchema>;
export type MigrationTrial = z.infer<typeof migrationTrialSchema>;
export type DevState = z.infer<typeof devStateSchema>;

/** A commit as the executor names it. */
/**
 * What merging a branch into another would do (ADR 0029): `fast_forward` (the target takes the
 * source's commit), `merge` (a merge commit), `conflicts` (in the files of `conflicts`),
 * `up_to_date` (the target has it all), `absent` (the merge makes the target), `unrelated` (no
 * commit in common: never merged).
 */
export const mergeStateSchema = z.enum([
  "fast_forward",
  "merge",
  "conflicts",
  "up_to_date",
  "absent",
  "unrelated",
]);

/** Two branches compared, as a merge request shows them before it merges. */
export const branchComparisonSchema = z.object({
  source: z.object({ name: z.string(), head: z.string() }),
  /** Its head is null while it is absent. */
  target: z.object({ name: z.string(), head: z.string().nullable() }),
  /** Their last commit in common; null for an absent target or unrelated histories. */
  base: z.string().nullable(),
  state: mergeStateSchema,
  conflicts: z.array(z.string()),
  /** The commits of the source the target lacks, the newest first: the first 250, and how many. */
  commits: z.object({
    total: z.int(),
    items: z.array(branchCommitSchema),
  }),
  /** The files changed since their last commit in common: the first 1,000, and how many. */
  files: z.object({
    total: z.int(),
    items: z.array(
      z.object({
        path: z.string(),
        status: z.enum(["added", "modified", "deleted", "renamed"]),
        /** Where a renamed file was. */
        from: z.string().optional(),
      }),
    ),
  }),
  /** The migrations the target lacks, with what they may do to its rows (J33). */
  migrations: z.array(
    z.object({
      path: z.string(),
      warnings: z.array(migrationWarningSchema),
      /** Over 2 MB, or not text: listed, not read. */
      unread: z.literal(true).optional(),
    }),
  ),
  /**
   * The migration of the last change of the tables of the source is not among them: the tool is
   * `writing` it, or could not (`failed`, a rename to settle for example). Merged, the code would
   * read what the database of the target does not have (test of 2026-12-16, N1).
   */
  unwritten: z.enum(["writing", "failed"]).optional(),
  /**
   * The files the source changed that still hold conflict marks, as an update of an extension
   * leaves them where it met a hand edit. The merge is refused while there are some (#1462).
   */
  marked: z.array(z.string()).optional(),
});

/**
 * What the extensions of the two branches would contradict once merged (ADR 0091): two branches
 * right each on its own can need what the other removed or updated. A warning, which refuses no
 * merge; `conflict` when git cannot put the two lock files together (the merge asks to settle it).
 */
export const extensionCheckSchema = z.object({
  problems: z.array(z.string()),
  conflict: z.boolean(),
  /**
   * What the merge dialog offers to settle a missing extension (mockup 7): the extension that
   * cannot work, what it lacks, and the extension the source branch removed that would give it back
   * (`keep`, with the applications it was in), when there is one.
   */
  fixes: z.array(
    z.object({
      broken: z.object({ key: z.string(), name: z.string() }),
      lacks: z.string(),
      keep: z
        .object({
          id: z.string(),
          slug: z.string(),
          name: z.string(),
          apps: z.array(z.string()),
        })
        .nullable(),
    }),
  ),
});
export type ExtensionCheck = z.infer<typeof extensionCheckSchema>;

/**
 * Whether the migrations apply once the request is merged, replayed on an empty database (K29):
 * `failed` names the first that does not, and what Postgres said. `on: "target"`: on a database of
 * the target; `new`: only on a new database, where the dates order them otherwise. `unknown`: those
 * of the target do not replay themselves, one was not read, or they take too long. `none`: the
 * merge brings no migration.
 */
export const migrationCheckSchema = z.object({
  state: z.enum(["none", "passed", "failed", "unknown"]),
  on: z.enum(["target", "new"]).optional(),
  path: z.string().optional(),
  message: z.string().optional(),
});

/**
 * A merge on the heads the page showed: if either branch moved since, it is refused and the page
 * reads them again. `target: null` makes an absent target.
 */
export const mergeMergeRequestSchema = z.object({
  expected: z.object({ source: commitSha, target: commitSha.nullable() }),
});

/** The two branches of a merge: what is merged and where (ADR 0048). */
export const branchPairSchema = z.object({
  source: branchNameSchema,
  target: branchNameSchema,
});

/** A merge of `source` into `target`, done: the commit the target is at, and how it got there. */
export const branchMergeSchema = z.object({
  commit: z.string(),
  method: z.enum(["fast_forward", "merge_commit", "created"]),
});

/** What a branch made of a file in conflict: `binary` is not text, or too large to show. */
export const conflictSideSchema = z.enum(["text", "binary", "absent"]);

/**
 * The files two branches both changed, which git does not merge (K27): each settled on the source,
 * as one of the branches has it or as a text. `settles: false`: not the matter of one file (a folder
 * in place of a file, a file renamed twice), which is settled on a developer's machine.
 */
export const mergeConflictsSchema = z.object({
  source: z.object({ name: z.string(), head: z.string() }),
  target: z.object({ name: z.string(), head: z.string() }),
  files: z.array(
    z.object({
      path: z.string(),
      /** In the commit both branches come from. */
      base: conflictSideSchema,
      source: conflictSideSchema,
      target: conflictSideSchema,
      settles: z.boolean(),
      /** The same while its three texts are: what was chosen for it holds while a branch moves. */
      revision: z.string(),
    }),
  ),
});

/**
 * One of them, with its texts: null where it is absent, or not text. `merged`: both put together,
 * with git's marks around what differs; null when one has no text.
 */
export const mergeConflictSchema = z.object({
  path: z.string(),
  base: z.string().nullable(),
  source: z.string().nullable(),
  target: z.string().nullable(),
  merged: z.string().nullable(),
});

/** The conflicts of a request settled, every one, on the heads the page showed. */
export const resolveConflictsSchema = z.object({
  expected: z.object({ source: commitSha, target: commitSha }),
  files: z
    .array(
      z.union([
        z.strictObject({ path: repositoryPathSchema, keep: z.enum(["source", "target"]) }),
        z.strictObject({
          path: repositoryPathSchema,
          content: z.string().max(MAX_DRAFT_LENGTH, { error: () => say("common.maxSize") }),
        }),
      ]),
    )
    .min(1)
    .max(1000),
});

/** The merge commit of the target on the source that settles them. */
export const resolvedConflictsSchema = z.object({ branch: z.string(), commit: z.string() });

/** Whether a text still has the marks git put around what two branches changed. */
export function hasConflictMarks(text: string, source: string, target: string) {
  const marks = new Set([`<<<<<<< ${source}`, `>>>>>>> ${target}`]);
  return text.split(/\r?\n/).some((line) => marks.has(line));
}

/** The name of the tool's side in the conflicts of an update of its code, git's marks included. */
export const TOOL_SIDE = "tool";

/**
 * The code the tool wrote in a project, against what it writes today (ADR 0030, K2): what an update
 * of a branch would change, what both changed and is to be settled first. `foreign`: the tool did
 * not write the repository, there is nothing to bring up to date. `merge`: what the update merges,
 * null when there is nothing to take; given back as it is.
 */
export const toolCodeSchema = z.object({
  state: z.enum(["foreign", "up_to_date", "outdated"]),
  branch: z.string(),
  head: z.string(),
  /** When the tool last wrote its code in the branch (its starter, or the update merged); null in a repository it did not write. */
  since: datetime.nullable(),
  merge: z.object({ base: z.string(), update: z.string() }).nullable(),
  files: branchComparisonSchema.shape.files,
  conflicts: mergeConflictsSchema.shape.files,
});

const toolCodeMergeSchema = z.object({
  branch: branchNameSchema,
  head: commitSha,
  base: commitSha,
  update: commitSha,
});

export const toolCodeConflictQuerySchema = toolCodeMergeSchema.extend({
  path: repositoryPathSchema,
});

/** The update of a branch, on the head the page showed, each file in conflict settled. */
export const updateToolCodeSchema = toolCodeMergeSchema.extend({
  files: z.array(resolveConflictsSchema.shape.files.element).max(1000),
});

/** The branch of the update, made at the commit given. */
export const updatedToolCodeSchema = z.object({
  branch: z.string(),
  commit: z.string(),
});

export type ToolCode = z.infer<typeof toolCodeSchema>;
export type MergeConflicts = z.infer<typeof mergeConflictsSchema>;
export type MergeConflict = z.infer<typeof mergeConflictSchema>;
export type MigrationCheck = z.infer<typeof migrationCheckSchema>;
export type BranchDeletion = z.infer<typeof branchDeletionSchema>;
export type BranchProtection = z.infer<typeof branchProtectionSchema>;
export type BranchComparison = z.infer<typeof branchComparisonSchema>;
