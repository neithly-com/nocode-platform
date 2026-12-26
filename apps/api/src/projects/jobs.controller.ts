import {
  applyDecorators,
  Body,
  Controller,
  Inject,
  Param,
  Query,
  UseFilters,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import {
  jobSchema,
  type JobsQuery,
  jobsQuerySchema,
  jobsSchema,
  repositoryErrorSchema,
  type StartChecks,
  startChecksSchema,
  type StartTests,
  startTestsSchema,
} from "@repo/schemas";
import { z } from "zod";

import { DraftsService } from "#src/projects/branches/drafts.service";
import { ExecutorClient, ExecutorErrorFilter } from "#src/projects/repository/executor-client";
import { RepositoryService } from "#src/projects/repository/repository.service";
import { Route } from "#src/routes/route";

const projectParams = z.object({ projectId: z.uuid() });
const jobParams = projectParams.extend({ jobId: z.uuid() });

type ProjectParams = z.output<typeof projectParams>;
type JobParams = z.output<typeof jobParams>;

const error = repositoryErrorSchema;

const OnTheJobs = () =>
  applyDecorators(
    ApiParam({ name: "projectId", required: true, schema: { type: "string", format: "uuid" } }),
    ApiBadRequestResponse({
      description: "A body or a query that is invalid",
      standardSchema: error,
    }),
    ApiNotFoundResponse({
      description: "No such project, repository, branch or job",
      standardSchema: error,
    }),
    ApiServiceUnavailableResponse({
      description: "The executor does not answer",
      standardSchema: error,
    }),
  );

/**
 * The jobs of the executor on the branches of a project: their checks, the CI of the tool (ADR
 * 0019), which every commit starts. The executor keeps the latest ones until it restarts.
 */
@ApiTags("projects")
@UseFilters(ExecutorErrorFilter)
@Controller("projects/:projectId/repository")
export class JobsController {
  constructor(
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(ExecutorClient) private readonly executor: ExecutorClient,
    @Inject(DraftsService) private readonly drafts: DraftsService,
  ) {}

  @Route.post("checks", { returns: { schema: jobSchema, id: "Job", status: 202 } })
  @OnTheJobs()
  async startChecks(
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Body({ schema: startChecksSchema }) body: StartChecks,
  ) {
    return this.drafts.startChecks(projectId, body);
  }

  /** The tests of a branch, as they are committed: a job like the checks, 202 and the job to follow. */
  @Route.post("tests", { returns: { schema: jobSchema, status: 202 } })
  @OnTheJobs()
  async startTests(
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Body({ schema: startTestsSchema }) body: StartTests,
  ) {
    await this.repositories.existing(projectId);
    return this.executor.startTests(projectId, body.branch);
  }

  @Route.get("jobs", { returns: { schema: jobsSchema, id: "Jobs" } })
  @OnTheJobs()
  async listJobs(
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Query({ schema: jobsQuerySchema }) query: JobsQuery,
  ) {
    await this.repositories.existing(projectId);
    return this.executor.jobs(projectId, query.branch, query.kind);
  }

  @Route.get("jobs/:jobId", { returns: { schema: jobSchema } })
  @ApiParam({ name: "jobId", required: true, schema: { type: "string", format: "uuid" } })
  @OnTheJobs()
  async readJob(@Param({ schema: jobParams }) { projectId, jobId }: JobParams) {
    await this.repositories.existing(projectId);
    return this.executor.job(projectId, jobId);
  }
}
