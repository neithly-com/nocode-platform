import { Inject, Injectable, Logger } from "@nestjs/common";
import { LOCK_FILE } from "@repo/extensions/apply";
import { lockBreaks, lockProblems } from "@repo/extensions/dependencies";
import { type Lock, readLock } from "@repo/extensions/lock";
import {
  hasConflictMarks,
  type mergeMergeRequestSchema,
  type resolveConflictsSchema,
} from "@repo/schemas";
import type { z } from "zod";

import { bestEffort, inBackground } from "#src/projects/background";
import { BranchCommits } from "#src/projects/branches/branch-commits.service";
import { DraftsService } from "#src/projects/branches/drafts.service";
import { DevService } from "#src/projects/dev/dev.service";
import type { CommitAuthor } from "#src/projects/repository/commit-author";
import { ExecutorClient, ExecutorError, isMissing } from "#src/projects/repository/executor-client";
import { RepositoryService } from "#src/projects/repository/repository.service";

/** The pushes the server turned down or the branch it moved on: the tool takes its branches. */
const REMOTE_REFUSALS = new Set(["remote_moved", "remote_refused", "remote_workflows"]);

/**
 * Merging one branch into another from the editor (ADR 0048), through git, with or without a
 * remote: the target is pushed when there is one. No request is kept: a pull request is the host's
 * business. The same comparison, conflicts and merge as ADR 0029 made for a request, asked by the
 * two branches.
 */
@Injectable()
export class BranchMergesService {
  private readonly logger = new Logger(BranchMergesService.name);

  constructor(
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
    @Inject(DevService) private readonly dev: DevService,
    @Inject(DraftsService) private readonly drafts: DraftsService,
  ) {}

  /** The branches as the remote has them now, when there is one: a project without it is local. */
  private async fresh(projectId: string) {
    await this.repositories.existing(projectId);
    try {
      await this.repositories.fetch(projectId);
    } catch (error) {
      if (!(error instanceof ExecutorError && error.problem === "no_remote")) {
        throw error;
      }
    }
  }

  /** What merging `source` into `target` would do and bring: commits, files, migrations. */
  async compare(projectId: string, source: string, target: string) {
    await this.fresh(projectId);
    return this.neverApplied(
      projectId,
      target,
      await this.executor.compare(projectId, source, target),
    );
  }

  /**
   * A migration the target rewrites is not « rewritten after it was applied » when Dev never
   * applied it: its deploy failed there, and the guide says to correct it where it is (test of
   * 2026-12-23, P1). Only when no other environment may have applied it either.
   */
  private async neverApplied<
    T extends { migrations?: { path: string; warnings: { kind: string }[] }[] },
  >(projectId: string, target: string, comparison: T): Promise<T> {
    const rewritten = (comparison.migrations ?? []).filter((one) =>
      one.warnings.some((warning) => warning.kind === "migration_rewritten"),
    );
    if (rewritten.length === 0) return comparison;
    // What Dev says is a help: when it cannot be read, the warning stays, as before.
    const blocking = await this.drafts.blockingMigrations(projectId, target).catch(() => undefined);
    if (blocking === undefined) return comparison;
    if (blocking.heldBy !== null || blocking.migrations.length === 0) return comparison;
    const never = new Set(
      blocking.migrations.map((name) => `packages/db/migrations/${name}/migration.sql`),
    );
    return {
      ...comparison,
      migrations: (comparison.migrations ?? []).filter(
        (one) =>
          !(
            never.has(one.path) &&
            one.warnings.every((warning) => warning.kind === "migration_rewritten")
          ),
      ),
    };
  }

  /** Whether the migrations apply once merged: a warning, which refuses nothing. */
  async checkMigrations(projectId: string, source: string, target: string) {
    await this.fresh(projectId);
    return this.executor.checkMigrations(projectId, source, target);
  }

  async conflicts(projectId: string, source: string, target: string) {
    await this.fresh(projectId);
    return this.executor.conflicts(projectId, source, target);
  }

  async conflict(projectId: string, source: string, target: string, path: string) {
    await this.repositories.existing(projectId);
    return this.executor.conflict(projectId, source, target, path);
  }

  /**
   * Settles the conflicts by a merge commit of the target on the source, on the heads the page
   * showed: the merge is then a fast-forward. Not on the branch of a protected environment, which
   * takes its changes by a merge alone, nor with a text git's marks are left in.
   */
  async resolve(
    projectId: string,
    source: string,
    target: string,
    body: z.output<typeof resolveConflictsSchema>,
    author: CommitAuthor,
  ) {
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, source);
    const marked = body.files.filter(
      (file) => "content" in file && hasConflictMarks(file.content, source, target),
    );
    if (marked.length > 0) {
      throw new ExecutorError(
        409,
        "merge_conflict",
        "Conflict marks are left",
        marked.map((file) => file.path),
      );
    }
    let resolved;
    try {
      resolved = await this.repositories.resolveConflicts(projectId, {
        source,
        target,
        expected: body.expected,
        message: `Merge branch '${target}' into ${source}\n`,
        author,
        files: body.files,
      });
    } catch (error) {
      await this.refetchAfter(projectId, error);
      throw error;
    }
    await this.branchCommits.follow(projectId, {
      branch: source,
      commit: resolved.commit,
      paths: body.files.map((file) => file.path),
    });
    return { branch: resolved.branch, commit: resolved.commit };
  }

  /**
   * Merges `source` into `target` on the heads the page showed: a fast-forward, else a merge commit
   * by the person who merges, then the target pushed when there is a remote. The target gets its
   * lockfile and its migration when the merge calls for them, is then checked, and is deployed
   * again when Dev runs it, as after a commit. Refused for tables whose
   * migration is missing.
   */
  async merge(
    projectId: string,
    source: string,
    target: string,
    body: z.output<typeof mergeMergeRequestSchema>,
    author: CommitAuthor,
    viaKey = false,
  ) {
    await this.repositories.existing(projectId);
    // A promotion is a person's act, confirmed by typing the environment's name in the console. A
    // key stands for a script or an assistant (ADR 0050): whatever its role, it never moves the
    // branch of a protected environment, as it cannot write there.
    if (viaKey) await this.branchCommits.refuseProtected(projectId, target);
    const comparison = await this.executor.compare(projectId, source, target);
    this.branchCommits.refuseMarked(comparison);
    const unwritten = await this.branchCommits.refuseUnwritten(projectId, comparison);
    let merged;
    try {
      merged = await this.repositories.mergeBranches(projectId, {
        source,
        target,
        expected: body.expected,
        // As git names a merge: conventions of commit titles leave such a title alone.
        message: `Merge branch '${source}' into ${target}\n`,
        author,
      });
    } catch (error) {
      await this.refetchAfter(projectId, error);
      throw error;
    }
    // What the merge brought, as a commit would have: a module merged in brings manifests the
    // lockfile of the target lacks, and tables whose migration the comparison did not see missing
    // (test of 2026-12-22, G6 and G7). Not on the branch of a protected environment, which the tool
    // never commits to: its changes come with their lockfile and migration from the branch merged.
    if (!(await this.branchCommits.isProtected(projectId, target))) {
      // Over the files the comparison lists, nothing is known of the rest: both are asked for.
      const { items, total } = comparison.files;
      await this.branchCommits.settle(projectId, {
        branch: target,
        commit: merged.commit,
        paths: items.flatMap((file) => (file.from ? [file.path, file.from] : [file.path])),
        migrate: unwritten || total > items.length,
      });
    }
    inBackground(this.logger, `Checks of ${projectId} on ${target} not started`, () =>
      this.executor.startChecks(projectId, target),
    );
    this.dev.inBackground(projectId, () => this.dev.redeploy(projectId, { branch: target }));
    return { commit: merged.commit, method: merged.method };
  }

  /**
   * What the extensions of the two branches say against each other once merged (ADR 0091): the lock
   * files are put together as git would, from their last commit in common, and judged as a whole,
   * before anything is merged. A warning: the person may merge all the same.
   */
  async checkExtensions(projectId: string, source: string, target: string) {
    await this.fresh(projectId);
    const {
      base,
      source: from,
      target: into,
    } = await this.executor.compare(projectId, source, target);
    if (into.head === null) return { problems: [], conflict: false, fixes: [] };
    const lockAt = async (branch: string, commit: string | null) => {
      if (commit === null) return "";
      try {
        return (await this.executor.file(projectId, branch, LOCK_FILE, commit)).content ?? "";
      } catch (error) {
        if (isMissing(error)) return "";
        throw error;
      }
    };
    const [theirs, ours, ancestor] = await Promise.all([
      lockAt(source, from.head),
      lockAt(target, into.head),
      lockAt(target, base),
    ]);
    // Only one side moved, or both the same: no merge of texts to make.
    let merged = ours;
    if (ours === ancestor) merged = theirs;
    else if (theirs !== ancestor && theirs !== ours) {
      const result = await this.executor.mergeTexts(projectId, { ours, ancestor, theirs });
      if (result.conflicts > 0) return { problems: [], conflict: true, fixes: [] };
      merged = result.content;
    }
    if (merged === "") return { problems: [], conflict: false, fixes: [] };
    try {
      const lock = readLock(merged);
      return {
        problems: lockProblems(lock),
        conflict: false,
        fixes: this.fixes(lock, ancestor, theirs),
      };
    } catch (error) {
      // A lock a person broke by hand, or one a newer tool wrote: said, not a failure of the dialog.
      this.logger.warn(`Extensions of ${projectId} not checked: ${String(error)}`);
      return {
        problems: [`${LOCK_FILE} cannot be read once both branches are merged`],
        conflict: false,
        fixes: [],
      };
    }
  }

  /**
   * What the dialog can offer for each requirement a missing extension breaks: put back the
   * extension the source branch removed since the last commit in common, when it gives what is
   * lacking. Removing the one that needs it is offered whatever the case.
   */
  private fixes(merged: Lock, ancestor: string, theirs: string) {
    const was = readLock(ancestor === "" ? undefined : ancestor).extensions;
    const source = readLock(theirs === "" ? undefined : theirs).extensions;
    const removed = Object.entries(was).filter(([key]) => !(key in source));
    return lockBreaks(merged).map(({ broken, lacks }) => {
      const given = removed.find(([key, locked]) =>
        "extension" in lacks
          ? key === lacks.extension.replace("/", "--")
          : (locked.provides ?? []).includes(lacks.capability),
      );
      const slugOf = (id: string) => id.split("/").pop() ?? id;
      return {
        broken: { key: broken, name: broken.replace("--", "/") },
        lacks: "extension" in lacks ? lacks.extension : lacks.capability,
        keep: given
          ? {
              id: given[1].id,
              slug: slugOf(given[1].id),
              name: given[1].id,
              apps: given[1].apps,
            }
          : null,
      };
    });
  }

  private async refetchAfter(projectId: string, error: unknown) {
    if (error instanceof ExecutorError && REMOTE_REFUSALS.has(error.problem)) {
      await bestEffort(this.logger, `Branches of ${projectId} not fetched`, () =>
        this.repositories.fetch(projectId),
      );
    }
  }
}
