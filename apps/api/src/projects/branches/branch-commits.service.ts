import { Inject, Injectable, Logger } from "@nestjs/common";
import { type Db, environmentsTable } from "@repo/db";
import type { BranchComparison, ColumnRename, MigrationHint } from "@repo/schemas";
import { and, eq } from "drizzle-orm";

import { DB } from "#src/database";
import { bestEffort, inBackground } from "#src/projects/background";
import { DevService } from "#src/projects/dev/dev.service";
import { ExecutorClient, ExecutorError } from "#src/projects/repository/executor-client";
import { RepositoryService } from "#src/projects/repository/repository.service";

/**
 * What drizzle-kit reads to write the migrations of a project, laid out as the generator writes
 * it: its schema, the file of each table, and those of the engine, which an update of the tool's
 * code may change. Also what the extensions add (ADR 0051): the tables of a module are in its own
 * package, found by their `.table.ts` suffix, and listed in `packages/db/src/extensions.ts`, with
 * the tables kept after its removal in `packages/db/src/kept/`. Left out, a module added to a
 * project that had its first migration got none: Dev never had its table (test of 2026-12-23, E1).
 */
const SCHEMA_FILES =
  /^packages\/(?:db\/src\/(?:schema\.ts$|extensions\.ts$|tables\/|kept\/)|workflow\/src\/tables\/|[^/]+\/.*\.table\.ts$)/;

/**
 * What pnpm resolves the packages of a project from, and what it resolved: a person who settles a
 * conflict in the lockfile by hand may leave it behind its manifests too.
 */
const PACKAGE_FILES = /(?:^|\/)package\.json$|^pnpm-(?:workspace|lock)\.yaml$/;

/** A column renamed as the answer drizzle-kit takes: the tables of a project are in `public`. */
const hintOf = ({ table, from, to }: ColumnRename): MigrationHint => ({
  type: "rename",
  kind: "column",
  from: ["public", table, from],
  to: ["public", table, to],
});

/** What every commit of the tool on a branch is held to, and what follows it. */
@Injectable()
export class BranchCommits {
  private readonly logger = new Logger(BranchCommits.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(DevService) private readonly dev: DevService,
  ) {}

  /** The name of the protected environment that runs a branch, if one does. */
  private async protectedBy(projectId: string, branch: string) {
    const [environment] = await this.db
      .select({ name: environmentsTable.name })
      .from(environmentsTable)
      .where(
        and(
          eq(environmentsTable.projectId, projectId),
          eq(environmentsTable.branch, branch),
          eq(environmentsTable.protected, true),
        ),
      )
      .limit(1);
    return environment?.name;
  }

  /** Whether a protected environment runs the branch. */
  async isProtected(projectId: string, branch: string) {
    return (await this.protectedBy(projectId, branch)) !== undefined;
  }

  /** A protected environment's branch is read only in the tool: no draft, no merge, no commit. */
  async refuseProtected(projectId: string, branch: string) {
    const environment = await this.protectedBy(projectId, branch);
    if (environment !== undefined) {
      throw new ExecutorError(
        409,
        "branch_protected",
        `The branch ${branch} is the one of ${environment}, which is protected`,
      );
    }
  }

  /**
   * A merge that would bring conflict marks into the target is refused: the code would not parse
   * there, and the format check refuses it afterwards (#1462). The files are listed.
   */
  refuseMarked({ source, marked }: BranchComparison) {
    if (marked === undefined || marked.length === 0) return;
    throw new ExecutorError(
      409,
      "conflict_marks_left",
      `${source.name} still holds conflict marks`,
      marked,
    );
  }

  /**
   * A merge that would bring tables without their migration (test of 2026-12-16, N1): the code
   * would read what the database does not have. It waits while the tool writes it, and is refused
   * for the branch of a protected environment when the tool could not. Elsewhere, says whether it
   * brings one.
   */
  async refuseUnwritten(projectId: string, { source, target, unwritten }: BranchComparison) {
    if (unwritten === undefined) return false;
    const refused = (problem: "migration_writing" | "migration_unwritten", why: string) =>
      new ExecutorError(409, problem, `The migration of the tables of ${source.name} ${why}`);
    if (unwritten === "writing") throw refused("migration_writing", "is being written");
    const environment = await this.protectedBy(projectId, target.name);
    if (environment !== undefined) {
      throw refused("migration_unwritten", `could not be written, and ${environment} is protected`);
    }
    return true;
  }

  /**
   * Writes the migration of the tables of a branch after a commit on it: asked first, and awaited
   * (the executor answers at once with the job queued), it runs before the checks and Dev, which
   * the executor runs one after the other: they read the branch with it. A failure to start it
   * takes nothing from the commit. The columns the tool renamed in what is committed answer
   * drizzle-kit, which would ask whether each is new (test of 2026-12-15, L4).
   */
  async writeMigration(
    projectId: string,
    {
      branch,
      commit,
      renames = [],
    }: { branch: string; commit: string; renames?: ColumnRename[] | undefined },
  ) {
    await bestEffort(this.logger, `Migrations of ${projectId} on ${branch} not started`, () =>
      this.repositories.startMigrations(
        projectId,
        branch,
        `chore: database migration (${commit.slice(0, 7)})`,
        { hints: renames.map(hintOf) },
      ),
    );
  }

  /** Whether a branch of a pnpm project has no lockfile; no when the executor cannot say. */
  private async lacksLockfile(projectId: string, branch: string) {
    let lacks = false;
    await bestEffort(this.logger, `Lockfile of ${projectId} on ${branch} not read`, async () => {
      const paths = ["pnpm-workspace.yaml", "pnpm-lock.yaml"];
      const { files } = await this.executor.status(projectId, { branch, paths });
      const found = new Map(files.map((file) => [file.path, file.sha]));
      lacks = Boolean(found.get(paths[0]!)) && !found.get(paths[1]!);
    });
    return lacks;
  }

  /**
   * What a change of `paths` on a branch asks of the tool before anything runs on it: its lockfile
   * when a manifest moved, then the migration of its tables when a table did, or when `migrate`
   * says one is due (a merge whose tables came without theirs). The migration job writes nothing
   * when drizzle-kit finds nothing to write, so asking again is harmless.
   */
  async settle(
    projectId: string,
    {
      branch,
      commit,
      paths,
      renames,
      migrate = false,
      lockfileChecked = false,
    }: {
      branch: string;
      commit: string;
      paths: string[];
      renames?: ColumnRename[] | undefined;
      migrate?: boolean;
      /** The commit holds a lockfile that was checked against its manifests: none to write after. */
      lockfileChecked?: boolean;
    },
  ) {
    // A project made before the tool wrote its first lockfile has none yet: written by the next
    // commit, whatever it changes.
    if (
      (!lockfileChecked && paths.some((path) => PACKAGE_FILES.test(path))) ||
      (await this.lacksLockfile(projectId, branch))
    ) {
      // First: the install of each job after it, the migration's included, refuses a lockfile that
      // lacks what a manifest asks (test of 2026-12-15, L13 and L14).
      await bestEffort(this.logger, `Lockfile of ${projectId} on ${branch} not started`, () =>
        this.repositories.startLockfile(
          projectId,
          branch,
          `chore: package versions (${commit.slice(0, 7)})`,
        ),
      );
    }
    if (migrate || paths.some((path) => SCHEMA_FILES.test(path))) {
      // Its tables changed: their migration is written and committed by the tool, as the board
      // V3-nouvel-element said.
      await this.writeMigration(projectId, { branch, commit, renames });
    }
  }

  /** A commit of the tool is on a branch: its lockfile, its migration, its checks, and Dev. */
  async follow(
    projectId: string,
    {
      branch,
      commit,
      paths,
      renames,
      lockfileChecked,
    }: {
      branch: string;
      commit: string;
      paths: string[];
      renames?: ColumnRename[];
      lockfileChecked?: boolean;
    },
  ) {
    await this.settle(projectId, { branch, commit, paths, renames, lockfileChecked });
    // The CI of the tool (ADR 0019): the commit is checked in the background; a failure to
    // start it takes nothing from the commit.
    inBackground(this.logger, `Checks of ${projectId} on ${branch} not started`, () =>
      this.executor.startChecks(projectId, branch),
    );
    // Dev deploys each commit on its branch (ADR 0020), in the background as well.
    this.dev.inBackground(projectId, () => this.dev.redeploy(projectId, { branch }));
  }
}
