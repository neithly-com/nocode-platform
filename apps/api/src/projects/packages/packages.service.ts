import { Inject, Injectable } from "@nestjs/common";
import type { ChangePackage } from "@repo/schemas";

import { BranchCommits } from "#src/projects/branches/branch-commits.service";
import { DraftsService } from "#src/projects/branches/drafts.service";
import { ExecutorClient } from "#src/projects/repository/executor-client";
import { RepositoryService } from "#src/projects/repository/repository.service";
import { refuse } from "#src/refusals";

/** The packages of a project (ADR 0089): read in the registry, changed as drafts. */
@Injectable()
export class PackagesService {
  constructor(
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(BranchCommits) private readonly branchCommits: BranchCommits,
    @Inject(DraftsService) private readonly drafts: DraftsService,
  ) {}

  async search(text: string) {
    return { hits: await this.executor.searchPackages(text) };
  }

  async popular(frameworks: readonly string[]) {
    return { hits: await this.executor.popularPackages(frameworks) };
  }

  logo(name: string) {
    return this.executor.packageLogo(name);
  }

  avatar(name: string, maintainer: string) {
    return this.executor.packageAvatar(name, maintainer);
  }

  downloads(name: string) {
    return this.executor.packageDownloads(name);
  }

  details(name: string, version: string | undefined) {
    return this.executor.packageDetails(name, version);
  }

  /**
   * Adds, updates or removes a package as drafts of the branch (ADR 0089): the manifest, the lockfile
   * and the decision on install scripts, worked out over the drafts already there. Nothing is
   * committed: the person commits when they choose, and gives up the change by giving up its drafts.
   * An install script runs only when an admin allowed that package here, and none runs now.
   */
  async change(projectId: string, body: ChangePackage, { admin }: { admin: boolean }) {
    if ((body.allowScripts?.length ?? 0) > 0 && !admin) {
      throw refuse.forbidden(
        "admin_only_scripts",
        "Only an admin can allow the install script of a package",
      );
    }
    await this.repositories.existing(projectId);
    await this.branchCommits.refuseProtected(projectId, body.branch);
    const held = await this.drafts.packageDrafts(projectId, body.branch);
    const preview = await this.executor.previewPackages(projectId, {
      ...body,
      drafts: held.map(({ path, content }) => ({ path, content })),
    });
    if (preview.files.length === 0) {
      return { drafts: [], installed: preview.installed, restored: false };
    }
    // The files are those of the branch, and no draft of a package file is left out of them: the
    // change is undone, and its drafts go instead of being saved as copies of the commit.
    const paths = new Set(preview.files.map((file) => file.path));
    if (preview.restored && held.every((draft) => paths.has(draft.path))) {
      await this.drafts.discardPackageDrafts(projectId, body.branch);
      return { drafts: [], installed: preview.installed, restored: true };
    }
    return {
      drafts: await this.drafts.savePackageFiles(projectId, body.branch, preview.files, held),
      installed: preview.installed,
      restored: false,
    };
  }
}
