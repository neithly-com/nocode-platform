import { lookup } from "node:dns";

import { Module } from "@nestjs/common";

import { ApplicationsService } from "#src/projects/applications.service";
import { BranchCommits } from "#src/projects/branches/branch-commits.service";
import { BranchMergesController } from "#src/projects/branches/branch-merges.controller";
import { BranchMergesService } from "#src/projects/branches/branch-merges.service";
import { BranchProtectionService } from "#src/projects/branches/branch-protection.service";
import { BranchesService } from "#src/projects/branches/branches.service";
import { DraftsController } from "#src/projects/branches/drafts.controller";
import { DraftsService } from "#src/projects/branches/drafts.service";
import { ExtensionDocumentsService } from "#src/projects/branches/extension-documents.service";
import {
  ExtensionRegistryFeed,
  REGISTRY_FETCH,
} from "#src/projects/branches/extension-registry.feed";
import { ExtensionRestoreService } from "#src/projects/branches/extension-restore.service";
import { ExtensionScreensController } from "#src/projects/branches/extension-screens.controller";
import { ExtensionScreensService } from "#src/projects/branches/extension-screens.service";
import { ExtensionSimulationService } from "#src/projects/branches/extension-simulation.service";
import { PiecesService } from "#src/projects/branches/pieces.service";
import { ViewsService } from "#src/projects/branches/views.service";
import { DevVariablesService } from "#src/projects/dev/dev-variables.service";
import { DevController } from "#src/projects/dev/dev.controller";
import { DevService } from "#src/projects/dev/dev.service";
import { LOOKUP } from "#src/projects/environments/addresses";
import { AdminClient } from "#src/projects/environments/admin-client";
import { ConnectionTestsController } from "#src/projects/environments/connection-tests.controller";
import { EnvironmentHealthService } from "#src/projects/environments/environment-health";
import { EnvironmentVariablesService } from "#src/projects/environments/environment-variables.service";
import { HiddenStatsService } from "#src/projects/environments/hidden-stats.service";
import { PeopleAccessController } from "#src/projects/environments/people-access.controller";
import { PeopleAccessService } from "#src/projects/environments/people-access.service";
import { RunActionsController } from "#src/projects/environments/run-actions.controller";
import { SecretColumnsService } from "#src/projects/environments/secret-columns.service";
import { TestModeController } from "#src/projects/environments/test-mode.controller";
import { JobsController } from "#src/projects/jobs.controller";
import { PackagesController } from "#src/projects/packages/packages.controller";
import { PackagesService } from "#src/projects/packages/packages.service";
import { ProjectsController } from "#src/projects/projects.controller";
import { ProjectsService } from "#src/projects/projects.service";
import { ExecutorClient } from "#src/projects/repository/executor-client";
import { Formatter } from "#src/projects/repository/formatter";
import { KeyVault } from "#src/projects/repository/key-vault";
import { LanguageServerRelay } from "#src/projects/repository/language-server.relay";
import { HostClient } from "#src/projects/repository/repository-hosts";
import { RepositoryController } from "#src/projects/repository/repository.controller";
import { RepositoryService } from "#src/projects/repository/repository.service";
import { ToolCodeService } from "#src/projects/repository/tool-code.service";

/**
 * The projects of the platform, their applications and environments, where each environment
 * deploys each application, and the runs those report; the repository of each, which the
 * executor holds.
 */
@Module({
  controllers: [
    ProjectsController,
    ConnectionTestsController,
    RepositoryController,
    ExtensionScreensController,
    DraftsController,
    JobsController,
    DevController,
    TestModeController,
    RunActionsController,
    PeopleAccessController,
    BranchMergesController,
    PackagesController,
  ],
  // The extensions read the applications of each project, to tell which they serve, and ask the
  // executor to remove the tools of those gone.
  exports: [ApplicationsService, BranchCommits, DraftsService, ExecutorClient, RepositoryService],
  providers: [
    ProjectsService,
    ApplicationsService,
    HiddenStatsService,
    ViewsService,
    KeyVault,
    AdminClient,
    EnvironmentHealthService,
    EnvironmentVariablesService,
    SecretColumnsService,
    PeopleAccessService,
    ExecutorClient,
    Formatter,
    RepositoryService,
    HostClient,
    BranchProtectionService,
    BranchCommits,
    BranchesService,
    BranchMergesService,
    ToolCodeService,
    DraftsService,
    ExtensionScreensService,
    ExtensionRegistryFeed,
    { provide: REGISTRY_FETCH, useValue: (url: string, init?: RequestInit) => fetch(url, init) },
    ExtensionDocumentsService,
    ExtensionRestoreService,
    ExtensionSimulationService,
    PiecesService,
    PackagesService,
    DevService,
    DevVariablesService,
    LanguageServerRelay,
    { provide: LOOKUP, useValue: lookup },
  ],
})
export class ProjectsModule {}
