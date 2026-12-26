import {
  type ArgumentsHost,
  Body,
  Catch,
  Controller,
  Delete,
  type ExceptionFilter,
  Get,
  HttpCode,
  HttpException,
  Logger,
  Param,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";

import { CommandError } from "#src/command";
import { DevUnavailable } from "#src/dev/dev-backends";
import { HINT_NAME, MIGRATION_KINDS } from "#src/migrations/migration-hints";
import { InvalidRequest } from "#src/names";
import { RegistryUnavailable } from "#src/packages/registry";
import { Conflict, NotFound, RemoteFailure, TooLarge } from "#src/repository";
import { SecretGuard } from "#src/secret";
import { WorkspacesService } from "#src/workspaces.service";

type ProblemResponse = {
  status(code: number): ProblemResponse;
  type(value: string): ProblemResponse;
  json(body: object): void;
};

/** The errors of the workspaces as problems: a status, a title, and what failed. */
@Catch()
export class WorkspaceErrors implements ExceptionFilter {
  private readonly logger = new Logger(WorkspaceErrors.name);

  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<ProblemResponse>();
    const problem = (status: number, title: string, extra: object = {}) =>
      response
        .status(status)
        .type("application/problem+json")
        .json({ ...extra, status, title });
    if (error instanceof HttpException) {
      // The validation errors keep their details.
      const body = error.getResponse();
      return typeof body === "string"
        ? problem(error.getStatus(), body)
        : problem(error.getStatus(), (body as { title?: string }).title ?? error.message, body);
    }
    if (error instanceof InvalidRequest) return problem(400, error.message);
    if (error instanceof NotFound) {
      return problem(404, error.message, error.code ? { code: error.code } : {});
    }
    if (error instanceof Conflict) {
      return problem(409, error.message, {
        code: error.code,
        ...(error.paths ? { paths: error.paths } : {}),
      });
    }
    if (error instanceof TooLarge) return problem(413, error.message);
    if (error instanceof RegistryUnavailable) {
      return problem(502, error.message, { code: "registry_unavailable" });
    }
    if (error instanceof DevUnavailable) {
      return problem(503, error.message, { code: "dev_unavailable" });
    }
    if (error instanceof RemoteFailure)
      return problem(502, error.message, {
        reason: error.reason,
        ...(error.said ? { said: error.said } : {}),
      });
    if (error instanceof CommandError && error.reason === "timeout")
      return problem(504, error.message);
    this.logger.error(error);
    return problem(500, "Unexpected error");
  }
}

const remoteSchema = z.object({
  url: z.string().min(1).max(2048),
  token: z.string().min(1).max(4096).optional(),
});

const recoverSchema = z.object({
  head: z.string().regex(/^[0-9a-f]{40}$/),
  token: z.string().min(1).max(4096).optional(),
});

const createSchema = z.object({
  defaultBranch: z.string().min(1).max(200),
  remote: remoteSchema.optional(),
});

const branchSchema = z.object({
  name: z.string().min(1).max(200),
  from: z.string().min(1).max(200),
  token: z.string().min(1).max(4096).optional(),
});

const readSchema = z.object({
  branch: z.string().min(1).max(200),
  path: z.string().max(1024).default(""),
});

/**
 * A branch to download as a zip, and the folder its files go in, which the API names after the
 * project: never read by git as an option, nor as a path out of the archive's folder.
 */
const archiveSchema = z.object({
  branch: z.string().min(1).max(200),
  prefix: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/),
});

/** A file of a branch, or of a commit given (the code a version started with, ADR 0022). */
const fileSchema = readSchema.extend({
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
});

const indexSchema = z.object({ branch: z.string().min(1).max(200) });

/** At most 20 shas, full or abbreviated, separated by commas. */
const commitDatesSchema = z.object({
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

const versionHistorySchema = indexSchema.extend({ slug: z.string().min(1).max(200) });

const versionSourceSchema = indexSchema.extend({
  slug: z.string().min(1).max(200),
  version: z.coerce.number().int().min(1),
});

const changeSchema = z.object({
  path: z.string().min(1).max(1024),
  // A text of 2 MB, or the base64 of 2 MB of bytes, a third longer: the API checks which.
  content: z
    .string()
    .max(4 * Math.ceil((2 * 1024 * 1024) / 3))
    .nullable(),
  encoding: z.enum(["utf-8", "base64"]).default("utf-8"),
});

const commitSchema = z.object({
  branch: z.string().min(1).max(200),
  parent: z.string().length(40).nullable(),
  message: z.string().trim().min(1).max(10_000),
  author: z.object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().min(3).max(320),
  }),
  changes: z.array(changeSchema).min(1).max(1000),
  token: z.string().min(1).max(4096).optional(),
});

/** The remote to link, and a commit to push with it on the main branch. */
const linkSchema = remoteSchema.extend({
  commit: commitSchema.pick({ message: true, author: true, changes: true }).optional(),
});

const searchSchema = z.object({
  branch: z.string().min(1).max(200),
  query: z.string().min(1).max(200),
  caseSensitive: z.boolean().default(false),
  wholeWord: z.boolean().default(false),
  regex: z.boolean().default(false),
  drafts: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        content: z
          .string()
          .max(2 * 1024 * 1024)
          .nullable(),
      }),
    )
    .max(1000)
    .default([]),
});

const statusSchema = z.object({
  branch: z.string().min(1).max(200),
  paths: z.array(z.string().min(1).max(1024)).max(1000),
});

const columnName = z.string().min(1).max(63);
const fixSchema = z.discriminatedUnion("action", [
  z.object({
    table: columnName,
    column: columnName,
    action: z.literal("value"),
    value: z.string().max(10_000),
  }),
  z.object({ table: columnName, column: columnName, action: z.literal("optional") }),
  z.object({ table: columnName, column: columnName, action: z.literal("undo") }),
]);

const entitySchema = z.array(z.string().regex(HINT_NAME)).min(1).max(3);
const hintSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("rename"),
    kind: z.enum(MIGRATION_KINDS),
    from: entitySchema,
    to: entitySchema,
  }),
  z.object({ type: z.literal("create"), kind: z.enum(MIGRATION_KINDS), entity: entitySchema }),
]);

const mergeSchema = z.object({
  branch: z.string().min(1).max(200),
  path: z.string().min(1).max(1024),
  base: z.string().length(40),
  content: z.string().max(2 * 1024 * 1024),
});

const MAX_TEXT = 2 * 1024 * 1024;
const mergeTextsSchema = z.object({
  ours: z.string().max(MAX_TEXT),
  ancestor: z.string().max(MAX_TEXT),
  theirs: z.string().max(MAX_TEXT),
  /** What names the two sides in the conflict marks; a line, short. */
  labels: z
    .object({
      ours: z
        .string()
        .min(1)
        .max(100)
        .regex(/^[^\r\n]+$/),
      theirs: z
        .string()
        .min(1)
        .max(100)
        .regex(/^[^\r\n]+$/),
    })
    .optional(),
});

const commitId = z.string().regex(/^[0-9a-f]{40}$/);

/**
 * A branch to delete, at the head the page showed. `unmerged`: with the commits no other branch
 * has, which go with it.
 */
const branchDeletionSchema = z.object({
  name: z.string().min(1).max(200),
  expected: commitId,
  unmerged: z.boolean().default(false),
  token: z.string().min(1).max(4096).optional(),
});

const mergedBranchesSchema = z.object({
  source: z.string().min(1).max(200),
  target: z.string().min(1).max(200),
});

const conflictSchema = mergedBranchesSchema.extend({ path: z.string().min(1).max(1000) });

/**
 * Two branches: what merging the source into the target would do (ADR 0029); or, given the commits
 * both were at, what their merge brought. No `targetCommit` beside `sourceCommit`: the target was
 * absent.
 */
const comparisonSchema = mergedBranchesSchema
  .extend({ sourceCommit: commitId.optional(), targetCommit: commitId.optional() })
  .refine((query) => query.targetCommit === undefined || query.sourceCommit !== undefined, {
    message: "targetCommit goes with sourceCommit",
    path: ["targetCommit"],
  });

/**
 * A branch merged into another, on the heads the page showed (null: the target is absent), by the
 * person who merges; the token pushes the target when the project has a remote.
 */
const branchMergeSchema = mergedBranchesSchema.extend({
  expected: z.object({ source: commitId, target: commitId.nullable() }),
  message: z.string().trim().min(1).max(10_000),
  author: z.object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().min(3).max(320),
  }),
  token: z.string().min(1).max(4096).optional(),
});

/**
 * The conflicts of a merge settled (K27): each file as the source or the target has it, deleted if
 * that branch deleted it, or a text.
 */
const conflictResolutionSchema = branchMergeSchema.extend({
  expected: z.object({ source: commitId, target: commitId }),
  files: z
    .array(
      z.union([
        z.strictObject({
          path: z.string().min(1).max(1000),
          keep: z.enum(["source", "target"]),
        }),
        z.strictObject({ path: z.string().min(1).max(1000), content: z.string() }),
      ]),
    )
    .max(1000),
});

const toolFilesSchema = z
  .array(z.object({ path: z.string().min(1).max(1000), content: z.string() }))
  .min(1)
  .max(5000);

/** How the commits of the tool's code are known: their author, and their subjects. */
const toolMarksSchema = indexSchema.extend({
  email: z.string().min(3).max(320),
  subjects: z.array(z.string().min(1).max(200)).min(1).max(10),
});

/** What the tool adds to a branch, as it wrote it, with how its commits of code are known. */
const toolAdditionsSchema = toolMarksSchema.extend({
  author: branchMergeSchema.shape.author,
  files: z
    .array(toolFilesSchema.element.extend({ before: z.string().optional() }))
    .min(1)
    .max(5000),
});

/** What the tool writes today for a project, over the last commit of its code (K2). */
const toolCodeSchema = z.object({
  branch: z.string().min(1).max(200),
  commit: commitId,
  apps: z.array(z.string().min(1).max(200)).max(1000),
  files: toolFilesSchema,
  model: z.object({ app: z.string().min(1).max(200), files: toolFilesSchema }).optional(),
  message: branchMergeSchema.shape.message,
  /** Of the commit that says what the tool wrote last, when the last one does not hold it all. */
  baseMessage: branchMergeSchema.shape.message,
  author: branchMergeSchema.shape.author,
});

const toolCodeMergeSchema = z.object({ head: commitId, base: commitId, update: commitId });

const toolCodeConflictSchema = toolCodeMergeSchema.extend(conflictSchema.shape);

/** The branch that brings it up to date. `label`: how git's marks name the side of the tool. */
const toolCodeBranchSchema = toolCodeMergeSchema.extend({
  branch: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  files: conflictResolutionSchema.shape.files,
  message: branchMergeSchema.shape.message,
  author: branchMergeSchema.shape.author,
  token: z.string().min(1).max(4096).optional(),
});

const jobSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("checks"),
    branch: z.string().min(1).max(200),
    // The drafts of the branch, checked over its head, as a commit of them would be.
    drafts: z
      .object({ savedAt: z.iso.datetime(), changes: z.array(changeSchema).min(1).max(1000) })
      .optional(),
  }),
  // The tests of the branch, run as a CI would run them.
  z.object({ kind: z.literal("tests"), branch: z.string().min(1).max(200) }),
  // The migrations drizzle-kit writes, committed on the branch by the author given.
  z.object({
    kind: z.literal("migrations"),
    branch: z.string().min(1).max(200),
    name: z
      .string()
      .regex(/^[a-z0-9_-]{1,50}$/)
      .optional(),
    message: z.string().trim().min(1).max(10_000),
    author: z.object({
      name: z.string().trim().min(1).max(200),
      email: z.string().trim().min(3).max(320),
    }),
    token: z.string().min(1).max(4096).optional(),
    // The answers to drizzle-kit's questions, given to it as an argument: names only, checked.
    hints: z.array(hintSchema).max(200).optional(),
    // Puts migrations in conflict in a row first, in a commit of its own with this message.
    repair: z.object({ message: z.string().trim().min(1).max(10_000) }).optional(),
    // Removes the migrations that block Dev first, all of them, in a commit of its own.
    remove: z
      .object({
        message: z.string().trim().min(1).max(10_000),
        migrations: z.array(z.string().min(1).max(255)).min(1).max(1000),
      })
      .optional(),
    // Corrects the columns Dev would refuse, one fix each (ADR 0087), in a commit of its own.
    fix: z
      .object({
        message: z.string().trim().min(1).max(10_000),
        fixes: z.array(fixSchema).max(500),
        undoAll: z.boolean().optional(),
      })
      .optional(),
  }),
  // pnpm-lock.yaml written again from the manifests of the branch, committed by the author given.
  z.object({
    kind: z.literal("lockfile"),
    branch: z.string().min(1).max(200),
    message: z.string().trim().min(1).max(10_000),
    author: z.object({
      name: z.string().trim().min(1).max(200),
      email: z.string().trim().min(3).max(320),
    }),
    token: z.string().min(1).max(4096).optional(),
  }),
]);
const draftChange = z.object({
  path: z.string().min(1).max(1000),
  content: z.string().max(2_100_000).nullable(),
});
const previewPackagesSchema = z.object({
  branch: z.string().min(1).max(200),
  /** The drafts of the manifests and the lockfile, which the change is worked out over. */
  drafts: z.array(draftChange).max(500),
  action: z.enum(["add", "update", "remove"]),
  name: z.string().min(1).max(214),
  alias: z.string().min(1).max(214).optional(),
  version: z.string().max(64).optional(),
  target: z.string().min(1).max(200),
  dev: z.boolean().optional(),
  allowScripts: z.array(z.string().min(1).max(214)).max(200).optional(),
});
const verifyPackagesSchema = z.object({
  branch: z.string().min(1).max(200),
  drafts: z.array(draftChange).max(500),
});
const jobsQuery = z.object({
  branch: z.string().min(1).max(200).optional(),
  kind: z.enum(["checks", "tests", "dev", "migrations", "lockfile", "install"]).optional(),
});

const devSchema = z.object({
  branch: z.string().min(1).max(200),
  // Deployed though the migration of the branch could not be written: asked by hand.
  anyway: z.boolean().default(false),
  // Pushes the branch, when the repository lacks it and has a remote.
  token: z.string().min(1).max(4096).optional(),
  // An admin key as the generated APIs take it: visible ASCII, no space.
  apps: z
    .array(
      z.object({
        id: z.string().min(1).max(50),
        adminKey: z.string().regex(/^[!-~]{32,512}$/),
      }),
    )
    .max(12),
  // What a person gave Dev (ADR 0084): those the tool sets win over them.
  variables: z
    .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,199}$/), z.string().max(8192))
    .default({}),
});

const tokenSchema = z.object({ token: z.string().min(1).max(4096).optional() });

/**
 * The closed list of actions the API may ask for a project's workspace. Nothing here runs a
 * command the API chooses: every action is a fixed sequence of git commands.
 */
@Controller("v1/projects/:projectId")
@UseGuards(SecretGuard)
@UseFilters(WorkspaceErrors)
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Put("workspace")
  @HttpCode(201)
  createWorkspace(
    @Param("projectId") projectId: string,
    @Body({ schema: createSchema }) body: z.output<typeof createSchema>,
  ) {
    return this.workspaces.create(projectId, body);
  }

  @Get("workspace")
  describeWorkspace(@Param("projectId") projectId: string) {
    return this.workspaces.describe(projectId);
  }

  @Delete("workspace")
  @HttpCode(204)
  async deleteWorkspace(@Param("projectId") projectId: string) {
    await this.workspaces.delete(projectId);
  }

  @Post("branches")
  @HttpCode(201)
  createBranch(
    @Param("projectId") projectId: string,
    @Body({ schema: branchSchema }) body: z.output<typeof branchSchema>,
  ) {
    return this.workspaces.createBranch(projectId, body);
  }

  /** Brings a history kept by a fetch (a rewritten remote) back as a branch. */
  @Post("rewritten/recover")
  @HttpCode(201)
  recoverRewritten(
    @Param("projectId") projectId: string,
    @Body({ schema: recoverSchema }) body: z.output<typeof recoverSchema>,
  ) {
    return this.workspaces.recoverRewritten(projectId, body);
  }

  /** The commits a branch has and no other does: what its deletion would lose. */
  @Get("own-commits")
  readOwnCommits(
    @Param("projectId") projectId: string,
    @Query({ schema: indexSchema }) query: z.output<typeof indexSchema>,
  ) {
    return this.workspaces.ownCommits(projectId, query.branch);
  }

  /** Deletes a branch, on the remote first when the project has one. */
  @Post("branch-deletions")
  @HttpCode(200)
  deleteBranch(
    @Param("projectId") projectId: string,
    @Body({ schema: branchDeletionSchema }) body: z.output<typeof branchDeletionSchema>,
  ) {
    return this.workspaces.deleteBranch(projectId, body);
  }

  @Get("tree")
  readTree(
    @Param("projectId") projectId: string,
    @Query({ schema: readSchema }) query: z.output<typeof readSchema>,
  ) {
    return this.workspaces.tree(projectId, query.branch, query.path);
  }

  @Get("files")
  readFiles(
    @Param("projectId") projectId: string,
    @Query({ schema: indexSchema }) query: z.output<typeof indexSchema>,
  ) {
    return this.workspaces.files(projectId, query.branch);
  }

  @Get("index")
  readIndex(
    @Param("projectId") projectId: string,
    @Query({ schema: indexSchema }) query: z.output<typeof indexSchema>,
  ) {
    return this.workspaces.index(projectId, query.branch);
  }

  @Get("version-history")
  readVersionHistory(
    @Param("projectId") projectId: string,
    @Query({ schema: versionHistorySchema }) query: z.output<typeof versionHistorySchema>,
  ) {
    return this.workspaces.versionHistory(projectId, query.branch, query.slug);
  }

  @Get("version-source")
  readVersionSource(
    @Param("projectId") projectId: string,
    @Query({ schema: versionSourceSchema }) query: z.output<typeof versionSourceSchema>,
  ) {
    return this.workspaces.versionSource(projectId, query.branch, query.slug, query.version);
  }

  /** When the commits given were made, by full sha; those the repository lacks left out. */
  @Get("commit-dates")
  readCommitDates(
    @Param("projectId") projectId: string,
    @Query({ schema: commitDatesSchema }) query: z.output<typeof commitDatesSchema>,
  ) {
    return this.workspaces.commitDates(projectId, query.shas);
  }

  @Get("file")
  readFile(
    @Param("projectId") projectId: string,
    @Query({ schema: fileSchema }) query: z.output<typeof fileSchema>,
  ) {
    return this.workspaces.file(projectId, query.branch, query.path, query.commit);
  }

  /** The bytes of a file, in base64, for the console to show an image or download a file. */
  @Get("raw")
  readRaw(
    @Param("projectId") projectId: string,
    @Query({ schema: readSchema }) query: z.output<typeof readSchema>,
  ) {
    return this.workspaces.raw(projectId, query.branch, query.path);
  }

  /** The committed files of a branch as a zip, in base64: the code of a project with no remote. */
  @Get("archive")
  readArchive(
    @Param("projectId") projectId: string,
    @Query({ schema: archiveSchema }) query: z.output<typeof archiveSchema>,
  ) {
    return this.workspaces.archive(projectId, query.branch, query.prefix);
  }

  @Post("commits")
  @HttpCode(201)
  commit(
    @Param("projectId") projectId: string,
    @Body({ schema: commitSchema }) body: z.output<typeof commitSchema>,
  ) {
    return this.workspaces.commit(projectId, body);
  }

  /** The lines of the text files of a branch that match, its drafts in place of their files. */
  @Post("search")
  @HttpCode(200)
  search(
    @Param("projectId") projectId: string,
    @Body({ schema: searchSchema }) body: z.output<typeof searchSchema>,
  ) {
    return this.workspaces.search(projectId, body);
  }

  /** The blob of each path at the head of a branch: which drafts the branch went past. */
  @Post("status")
  @HttpCode(200)
  readStatus(
    @Param("projectId") projectId: string,
    @Body({ schema: statusSchema }) body: z.output<typeof statusSchema>,
  ) {
    return this.workspaces.status(projectId, body);
  }

  /** A draft merged with the file at the head of its branch, conflicts marked. */
  @Post("merges")
  @HttpCode(200)
  merge(
    @Param("projectId") projectId: string,
    @Body({ schema: mergeSchema }) body: z.output<typeof mergeSchema>,
  ) {
    return this.workspaces.merge(projectId, body);
  }

  /** Two texts typed over the same one, merged as git does, conflicts marked (ADR 0034). */
  @Post("merges/texts")
  @HttpCode(200)
  mergeTexts(
    @Param("projectId") projectId: string,
    @Body({ schema: mergeTextsSchema }) body: z.output<typeof mergeTextsSchema>,
  ) {
    return this.workspaces.mergeTexts(projectId, body);
  }

  /**
   * What merging a branch into another would do, and the commits, files and migrations it would
   * bring: what a merge request shows before it merges (ADR 0029), and after, at its commits.
   */
  @Get("comparison")
  compare(
    @Param("projectId") projectId: string,
    @Query({ schema: comparisonSchema }) query: z.output<typeof comparisonSchema>,
  ) {
    return this.workspaces.compare(projectId, query);
  }

  /** The migration that does not apply in Dev, and those to remove for the next ones to go. */
  @Get("migrations/blocking")
  blockingMigrations(
    @Param("projectId") projectId: string,
    @Query({ schema: indexSchema }) query: z.output<typeof indexSchema>,
  ) {
    return this.workspaces.blockingMigrations(projectId, query.branch);
  }

  /** What Dev would refuse of the migrations it has not applied: tried on its rows, undone. */
  @Get("migrations/trial")
  tryMigrations(
    @Param("projectId") projectId: string,
    @Query({ schema: indexSchema }) query: z.output<typeof indexSchema>,
  ) {
    return this.workspaces.tryPendingMigrations(projectId, query.branch);
  }

  /** Whether the migrations apply once merged: replayed on an empty database. */
  @Get("migration-check")
  checkMigrations(
    @Param("projectId") projectId: string,
    @Query({ schema: mergedBranchesSchema }) query: z.output<typeof mergedBranchesSchema>,
  ) {
    return this.workspaces.checkMigrations(projectId, query);
  }

  /** The files that conflict when a branch is merged into another: none when it merges. */
  @Get("conflicts")
  conflicts(
    @Param("projectId") projectId: string,
    @Query({ schema: mergedBranchesSchema }) query: z.output<typeof mergedBranchesSchema>,
  ) {
    return this.workspaces.conflicts(projectId, query);
  }

  /** One of them: its text in each branch, and both put together with git's marks. */
  @Get("conflicts/file")
  conflict(
    @Param("projectId") projectId: string,
    @Query({ schema: conflictSchema }) query: z.output<typeof conflictSchema>,
  ) {
    return this.workspaces.conflict(projectId, query);
  }

  /** Settles them by a merge commit of the target on the source, which is pushed. */
  @Post("conflict-resolutions")
  @HttpCode(201)
  resolveConflicts(
    @Param("projectId") projectId: string,
    @Body({ schema: conflictResolutionSchema }) body: z.output<typeof conflictResolutionSchema>,
  ) {
    return this.workspaces.resolveConflicts(projectId, body);
  }

  /** The last commit of the tool's code a branch has, and the applications it had there (K2). */
  @Post("tool-code/search")
  @HttpCode(200)
  toolCode(
    @Param("projectId") projectId: string,
    @Body({ schema: toolMarksSchema }) body: z.output<typeof toolMarksSchema>,
  ) {
    return this.workspaces.toolCode(projectId, body);
  }

  /** What the tool adds to a branch, kept for the next update of its code. */
  @Post("tool-code/additions")
  @HttpCode(204)
  async recordToolAdditions(
    @Param("projectId") projectId: string,
    @Body({ schema: toolAdditionsSchema }) body: z.output<typeof toolAdditionsSchema>,
  ) {
    await this.workspaces.recordToolAdditions(projectId, body);
  }

  /** What bringing it up to date would change, and what would conflict: no branch moves. */
  @Post("tool-code")
  @HttpCode(200)
  prepareToolCode(
    @Param("projectId") projectId: string,
    @Body({ schema: toolCodeSchema }) body: z.output<typeof toolCodeSchema>,
  ) {
    return this.workspaces.prepareToolCode(projectId, body);
  }

  /** A file both the project and the tool changed: its two texts, and both put together. */
  @Get("tool-code/conflict")
  toolCodeConflict(
    @Param("projectId") projectId: string,
    @Query({ schema: toolCodeConflictSchema }) query: z.output<typeof toolCodeConflictSchema>,
  ) {
    return this.workspaces.toolCodeConflict(projectId, query);
  }

  /** Makes the branch that brings it up to date, its conflicts settled, and pushes it. */
  @Post("tool-code/branches")
  @HttpCode(201)
  updateToolCode(
    @Param("projectId") projectId: string,
    @Body({ schema: toolCodeBranchSchema }) body: z.output<typeof toolCodeBranchSchema>,
  ) {
    return this.workspaces.updateToolCode(projectId, body);
  }

  /** Merges a branch into another: a fast-forward, or a merge commit; then the target is pushed. */
  @Post("branch-merges")
  @HttpCode(201)
  mergeBranches(
    @Param("projectId") projectId: string,
    @Body({ schema: branchMergeSchema }) body: z.output<typeof branchMergeSchema>,
  ) {
    return this.workspaces.mergeBranches(projectId, body);
  }

  /**
   * Starts a job in the background, the checks or the migrations of a branch: 202, and the job
   * to follow.
   */
  @Post("jobs")
  @HttpCode(202)
  startJob(
    @Param("projectId") projectId: string,
    @Body({ schema: jobSchema }) body: z.output<typeof jobSchema>,
  ) {
    switch (body.kind) {
      case "checks":
        return this.workspaces.startChecks(projectId, body);
      case "tests":
        return this.workspaces.startTests(projectId, body);
      case "migrations":
        return this.workspaces.startMigrations(projectId, body);
      case "lockfile":
        return this.workspaces.startLockfile(projectId, body);
    }
  }

  /**
   * The files a package change writes, as drafts (ADR 0089): the manifest, the lockfile and the
   * decisions on install scripts, worked out over the drafts of the branch and committed by no one.
   */
  @Post("packages/preview")
  previewPackages(
    @Param("projectId") projectId: string,
    @Body({ schema: previewPackagesSchema }) body: z.output<typeof previewPackagesSchema>,
  ) {
    return this.workspaces.previewPackages(projectId, body);
  }

  /** Whether the lockfile of the drafts is the one their manifests ask: a commit may carry it. */
  @Post("packages/verify")
  verifyPackages(
    @Param("projectId") projectId: string,
    @Body({ schema: verifyPackagesSchema }) body: z.output<typeof verifyPackagesSchema>,
  ) {
    return this.workspaces.verifyPackages(projectId, body);
  }

  /** The lockfile and the script decisions worked out again over the drafts that are left. */
  @Post("packages/relock")
  relockPackages(
    @Param("projectId") projectId: string,
    @Body({ schema: verifyPackagesSchema }) body: z.output<typeof verifyPackagesSchema>,
  ) {
    return this.workspaces.relockPackages(projectId, body);
  }

  /** The latest jobs of a project, of a branch if asked, the latest first. */
  @Get("jobs")
  listJobs(
    @Param("projectId") projectId: string,
    @Query({ schema: jobsQuery }) query: z.output<typeof jobsQuery>,
  ) {
    return this.workspaces.jobs(projectId, query.branch, query.kind);
  }

  @Get("jobs/:jobId")
  readJob(@Param("projectId") projectId: string, @Param("jobId") jobId: string) {
    return this.workspaces.job(projectId, jobId);
  }

  /**
   * Deploys the Dev of a project, its branch and the key of each application given: 202, the
   * port of each application, and the job to follow. Each deploy gives them all again.
   */
  @Put("dev")
  @HttpCode(202)
  deployDev(
    @Param("projectId") projectId: string,
    @Body({ schema: devSchema }) body: z.output<typeof devSchema>,
  ) {
    return this.workspaces.deployDev(projectId, body);
  }

  @Get("dev")
  describeDev(@Param("projectId") projectId: string) {
    return this.workspaces.describeDev(projectId);
  }

  /** Stops the Dev of a project and removes its folders, its database and its Valkey user. */
  @Delete("dev")
  @HttpCode(204)
  async deleteDev(@Param("projectId") projectId: string) {
    await this.workspaces.deleteDev(projectId);
  }

  @Post("fetch")
  @HttpCode(200)
  fetch(
    @Param("projectId") projectId: string,
    @Body({ schema: tokenSchema }) body: z.output<typeof tokenSchema>,
  ) {
    return this.workspaces.fetch(projectId, body.token);
  }

  /** Answers 204 when the remote answers with the token, a remote failure otherwise. */
  @Post("remote/check")
  @HttpCode(204)
  async checkRemote(
    @Param("projectId") projectId: string,
    @Body({ schema: tokenSchema }) body: z.output<typeof tokenSchema>,
  ) {
    await this.workspaces.checkRemote(projectId, body.token);
  }

  /** The commits the remote has that the project does not, by branch; nothing is moved. */
  @Post("remote/ahead")
  @HttpCode(200)
  remoteAhead(
    @Param("projectId") projectId: string,
    @Body({ schema: tokenSchema }) body: z.output<typeof tokenSchema>,
  ) {
    return this.workspaces.remoteAhead(projectId, body.token);
  }

  @Put("remote")
  linkRemote(
    @Param("projectId") projectId: string,
    @Body({ schema: linkSchema }) body: z.output<typeof linkSchema>,
  ) {
    return this.workspaces.linkRemote(projectId, body);
  }

  @Delete("remote")
  unlinkRemote(@Param("projectId") projectId: string) {
    return this.workspaces.unlinkRemote(projectId);
  }
}
