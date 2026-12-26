import { NestFactory } from "@nestjs/core";
import { describe, expect, it } from "vitest";

import { AppModule } from "#src/app.module";
import { createOpenApiDocument } from "#src/app.setup";

/** The answers each route of the projects documents, by operation: the client types its errors from them. */
async function answersOf() {
  // As src/openapi.ts writes the document: the module graph, no service started.
  const app = await NestFactory.create(AppModule, { preview: true, logger: false });
  const document = createOpenApiDocument(app);
  await app.close();
  const answers: Record<string, string[]> = {};
  for (const path of Object.values(document.paths)) {
    for (const operation of Object.values(path)) {
      const { operationId, tags, responses } = operation as {
        operationId?: string;
        tags?: string[];
        responses?: Record<string, unknown>;
      };
      if (operationId && tags?.includes("projects")) {
        answers[operationId] = Object.keys(responses ?? {}).toSorted();
      }
    }
  }
  return answers;
}

describe("the document of the routes of the projects", () => {
  it("says every answer a route gives, not only its success", async () => {
    const relayed = ["200", "400", "404", "409", "424"];
    /** A write relayed: refused too in a protected environment, or by the project (403). */
    const written = (success: string) => [success, "400", "403", "404", "409", "424"];
    /** A route of the test mode, relayed to Dev: refused on Staging and Production (403). */
    const tested = (success: string) => [success, "400", "403", "404", "409", "424"];
    /** An action of the operator, relayed to the API that runs the workflow (ADR 0028). */
    const acted = (success: string) => [success, "400", "404", "409", "424"];
    /** What the executor or the remote may answer, on top of `more`. */
    const repository = (...more: string[]) => [...more, "400", "404", "424", "503"].toSorted();
    /** What the executor may answer of drafts, on top of `more`. */
    const drafts = (...more: string[]) => [...more, "400", "404", "503"].toSorted();

    expect(await answersOf()).toEqual({
      listProjects: ["200"],
      readDev: ["200", "400", "404", "503"],
      readDevVariables: ["200", "400", "404", "503"],
      deployDev: ["202", "400", "404", "503"],
      createProject: ["201", "400", "403", "409"],
      renameProject: ["200", "400", "404", "409"],
      readProjectImage: ["200", "304", "400", "404"],
      setProjectImage: ["200", "400", "404"],
      removeProjectImage: ["200", "400", "404"],
      recordProjectOpened: ["204", "400", "404"],
      deleteProject: ["204", "400", "403", "404", "503"],
      readApplications: ["200", "400", "404"],
      createApplication: ["201", "400", "404", "409", "503"],
      renameApplication: ["200", "400", "404", "409"],
      deleteApplication: ["204", "400", "403", "404", "409"],
      saveEnvironment: ["200", "400", "403", "404", "409", "503"],
      testConnection: ["200", "400", "404"],
      readEnvironmentMeta: relayed,
      listEnvironmentWorkflows: relayed,
      listEnvironmentCalls: relayed,
      listEnvironmentCallProblems: relayed,
      readEnvironmentEngine: relayed,
      listEnvironmentRuns: relayed,
      readEnvironmentRun: relayed,
      readEnvironmentStep: relayed,
      readEnvironmentRunStats: relayed,
      readEnvironmentDurationStats: relayed,
      readEnvironmentStepStats: relayed,
      readEnvironmentErrorStats: relayed,
      readEnvironmentTables: relayed,
      listEnvironmentRows: relayed,
      insertEnvironmentRow: written("201"),
      insertEnvironmentRows: written("201"),
      updateEnvironmentRow: written("200"),
      changePersonAccess: written("200"),
      deleteEnvironmentRows: written("200"),
      readEnvironmentHealth: ["200", "400", "404", "409"],
      readEnvironmentPlan: ["200", "400", "404", "409"],
      readEnvironmentVariables: ["200", "400", "404", "409"],
      readApplicationRoutes: relayed,
      readApplicationDocumentation: relayed,
      readApplicationMetrics: relayed,
      readApplicationLogs: relayed,
      readEnvironmentRunFacets: relayed,
      listTestBreakpoints: tested("200"),
      setTestBreakpoints: tested("200"),
      startTestRun: tested("201"),
      resumeTestRun: tested("204"),
      advanceTestRun: tested("204"),
      listTestEmissions: tested("200"),
      emitTestEvent: tested("201"),
      resetTestDatabase: tested("204"),
      sendTestRequest: tested("200"),
      cancelRun: acted("200"),
      pauseRun: acted("200"),
      resumeRun: acted("200"),
      retryRun: acted("200"),
      relaunchRun: acted("201"),
      setWorkflowEnabled: acted("200"),
      listSavedViews: ["200", "400", "404"],
      createSavedView: ["201", "400", "404", "409"],
      saveView: ["200", "400", "404", "409"],
      deleteSavedView: ["204", "400", "404"],
      listHiddenStats: ["200", "400", "404"],
      hideStats: ["200", "400", "404"],
      showStats: ["200", "400", "404"],
      getRepository: repository("200"),
      createRepository: repository("201", "409"),
      linkRemote: repository("200", "409"),
      unlinkRemote: repository("200", "409"),
      replaceRepositoryToken: repository("200", "409"),
      setRepositoryHost: repository("200", "409"),
      compareBranches: drafts("200", "409", "424"),
      checkBranchExtensions: drafts("200", "409", "424"),
      checkBranchMigrations: drafts("200", "409", "424"),
      listBranchConflicts: drafts("200", "409", "424"),
      getBranchConflict: drafts("200", "409", "424"),
      resolveBranchConflicts: drafts("201", "409", "424"),
      mergeBranches: drafts("200", "409", "424"),
      setCommitConvention: repository("200"),
      readRepositoryConnection: repository("200", "409"),
      readRepositoryRemoteState: repository("200"),
      readCommitDates: repository("200"),
      fetchRepository: repository("200", "409"),
      createRepositoryBranch: repository("201", "409"),
      recoverKeptHistory: repository("201", "409"),
      previewBranchDeletion: repository("200", "409"),
      readBranchProtection: repository("200"),
      deleteRepositoryBranch: repository("200", "409"),
      readToolCode: repository("200"),
      readToolCodeConflict: repository("200"),
      updateToolCode: repository("201", "409"),
      readRepositoryTree: repository("200"),
      readRepositoryFile: repository("200"),
      readRepositoryRaw: repository("200", "304", "413"),
      readRepositoryArchive: repository("200", "413"),
      readRepositoryFiles: repository("200"),
      readElementIndex: repository("200"),
      readVersionHistory: repository("200"),
      readVersionSource: repository("200"),
      formatRepositoryFile: repository("200"),
      listDrafts: drafts("200"),
      readExtensionScreens: drafts("200"),
      writeExtensionDocument: drafts("200", "409"),
      restoreExtensionScreens: drafts("200", "409"),
      simulateExtension: drafts("200", "409"),
      readDraft: drafts("200"),
      saveDraft: drafts("200", "409"),
      saveDrafts: drafts("200", "409"),
      addPiece: drafts("201", "409"),
      moveDraft: drafts("200", "409", "413"),
      deleteRepositoryFile: drafts("200", "409"),
      discardDraft: drafts("204"),
      listGoneDraftBranches: drafts("200"),
      rebranchDrafts: drafts("200", "409"),
      discardBranchDrafts: drafts("204"),
      mergeDraft: drafts("200", "409"),
      searchRepository: drafts("200"),
      commitDrafts: [...drafts("201", "409"), "424"].toSorted(),
      startMigrations: drafts("202", "409"),
      readBlockingMigrations: drafts("200"),
      tryMigrations: drafts("200"),
      startLockfile: drafts("202", "409"),
      searchPackages: ["200", "400", "503"],
      popularPackages: ["200", "400", "503"],
      readPackage: ["200", "400", "404", "503"],
      readPackageLogo: ["200", "400", "503"],
      readPackageAvatar: ["200", "400", "503"],
      readPackageDownloads: ["200", "400", "503"],
      changePackage: ["200", "400", "403", "404", "503"],
      startChecks: drafts("202"),
      startTests: drafts("202"),
      listJobs: drafts("200"),
      readJob: drafts("200"),
    });
  });
});
