import {
  type ArgumentsHost,
  Body,
  Catch,
  Controller,
  Delete,
  type ExceptionFilter,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  SerializeOptions,
  StreamableFile,
  UseFilters,
} from "@nestjs/common";
import {
  ApiBadGatewayResponse,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { APP_KINDS } from "@repo/extensions";
import { ExtensionStore } from "@repo/extensions/store";
import {
  addedExtensionSchema,
  addExtensionSchema,
  appKindsSchema,
  branchNameSchema,
  extensionPreviewSchema,
  extensionRemovalSchema,
  extensionItemSchema,
  extensionSourceQuerySchema,
  extensionSourcesSchema,
  extensionsSchema,
  installExtensionSchema,
  marketplaceDocsQuerySchema,
  marketplaceDocsSchema,
  marketplaceSchema,
  projectExtensionsSchema,
  projectServicesSchema,
  removeProjectExtensionSchema,
  setProjectServicesSchema,
  setRouteOverridesSchema,
} from "@repo/schemas";
import { z } from "zod";

import { ProjectAccess } from "#src/accounts/project-access";
import { AdminRole, type SignedInRequest } from "#src/accounts/signed-in.guard";
import { ExtensionsService } from "#src/extensions/extensions.service";
import { GitHubError } from "#src/extensions/github";
import { MarketplaceService, MarketplaceUnavailable } from "#src/extensions/marketplace.service";
import { ProjectExtensionsService } from "#src/extensions/project-extensions.service";
import { ExecutorErrorFilter } from "#src/projects/repository/executor-client";

const STATUS: Record<GitHubError["problem"], number> = {
  repository_not_found: 404,
  ref_not_found: 404,
  github_unavailable: 502,
  too_large: 413,
};

/** What GitHub could not give is the API's answer: a status, its problem, its message. */
@Catch(GitHubError)
class GitHubErrorFilter implements ExceptionFilter {
  catch(error: GitHubError, host: ArgumentsHost) {
    const response = host
      .switchToHttp()
      .getResponse<{ err?: unknown; status(code: number): { json(body: unknown): void } }>();
    response.err = error;
    const statusCode = STATUS[error.problem];
    response
      .status(statusCode)
      .json({ statusCode, problem: error.problem, message: error.message });
  }
}

/** The registry of the marketplace did not answer, and no earlier list is kept: 502. */
@Catch(MarketplaceUnavailable)
class MarketplaceUnavailableFilter implements ExceptionFilter {
  catch(error: MarketplaceUnavailable, host: ArgumentsHost) {
    const response = host
      .switchToHttp()
      .getResponse<{ err?: unknown; status(code: number): { json(body: unknown): void } }>();
    response.err = error;
    response.status(502).json({
      statusCode: 502,
      problem: "marketplace_unavailable",
      message: `The marketplace does not answer: ${error.message}`,
    });
  }
}

const marketplaceParams = z.object({
  extensionId: z
    .string()
    .max(120)
    .regex(/^[a-z0-9-]+--[a-z0-9-]+$/),
});
const extensionParams = z.object({ extensionId: z.string().min(1).max(40) });
const extensionImageParams = extensionParams.extend({
  kind: z.enum(["icon", "banner"]),
});
const projectParams = z.object({ projectId: z.uuid() });
const projectExtensionParams = projectParams.extend({ extensionId: z.string().min(1).max(40) });
const branchQuery = z.object({ branch: branchNameSchema });

@ApiTags("extensions")
@UseFilters(GitHubErrorFilter, MarketplaceUnavailableFilter, ExecutorErrorFilter)
@Controller()
export class ExtensionsController {
  constructor(
    @Inject(ExtensionStore) private readonly store: ExtensionStore,
    @Inject(ExtensionsService) private readonly extensions: ExtensionsService,
    @Inject(ProjectExtensionsService) private readonly projectExtensions: ProjectExtensionsService,
    @Inject(MarketplaceService) private readonly marketplace: MarketplaceService,
    @Inject(ProjectAccess) private readonly access: ProjectAccess,
  ) {}

  /**
   * The extensions of the registry (ADR 0051), each with the version to install here and the one
   * installed already. The last list read is given, marked `stale`, while the registry is down.
   */
  @Get("marketplace")
  @SerializeOptions({ schema: marketplaceSchema })
  @ApiOkResponse({ standardSchema: marketplaceSchema.meta({ id: "Marketplace" }) })
  @ApiBadGatewayResponse({ description: "The registry does not answer, and no list is kept" })
  listMarketplace() {
    return this.marketplace.list();
  }

  /** The README of a version listed in the marketplace, in the language asked if it has it. */
  @Get("marketplace/:extensionId/docs")
  @SerializeOptions({ schema: marketplaceDocsSchema })
  @ApiOkResponse({ standardSchema: marketplaceDocsSchema.meta({ id: "MarketplaceDocs" }) })
  @ApiNotFoundResponse({ description: "No such version in the marketplace" })
  readMarketplaceDocs(
    @Param({ schema: marketplaceParams }) params: z.output<typeof marketplaceParams>,
    @Query({ schema: marketplaceDocsQuerySchema })
    query: z.output<typeof marketplaceDocsQuerySchema>,
  ) {
    return this.marketplace.docs(params.extensionId, query.version, query.language);
  }

  /**
   * The kinds of application the tool knows, built in and from its extensions (ADR 0032): what
   * the console names an application by, and what « Nouvelle application » offers.
   */
  @Get("app-kinds")
  @SerializeOptions({ schema: appKindsSchema })
  @ApiOkResponse({ standardSchema: appKindsSchema.meta({ id: "AppKinds" }) })
  listAppKinds() {
    const { kinds, extensions } = this.store.read();
    return {
      kinds: kinds.map((kind) => ({
        id: kind.id,
        label: kind.label,
        family: kind.family,
        language: kind.language,
        extension: !APP_KINDS.includes(kind),
        // NestJS from the base of the generator, an extension from its model.
        newApplication:
          kind.id === "nestjs" ||
          extensions.some((each) => each.kind === kind && each.model !== undefined),
      })),
    };
  }

  /** The extensions of the instance, each with the applications of the projects it serves. */
  @Get("extensions")
  @SerializeOptions({ schema: extensionsSchema })
  @ApiOkResponse({ standardSchema: extensionsSchema.meta({ id: "Extensions" }) })
  async listExtensions(@Req() request: SignedInRequest) {
    return this.extensions.list(await this.access.reachOf(request.account));
  }

  /**
   * The icon or the banner of an installed extension. Its author is not trusted: the type comes
   * from the bytes, the browser may not sniff another, and the answer carries a policy that
   * forbids any script or load, so a SVG opened on its own address does nothing.
   */
  @Get("extensions/:extensionId/images/:kind")
  @ApiProduces("image/png", "image/jpeg", "image/webp", "image/svg+xml")
  @ApiResponse({ status: 200, description: "The image" })
  @ApiNotFoundResponse({
    description: "No such extension, no such image, or one not shown",
  })
  async readExtensionImage(
    @Param({ schema: extensionImageParams })
    { extensionId, kind }: z.output<typeof extensionImageParams>,
    @Res({ passthrough: true })
    answer: { setHeader(name: string, value: string): unknown },
  ) {
    const image = await this.extensions.image(extensionId, kind);
    answer.setHeader("Cache-Control", "private, max-age=3600");
    answer.setHeader("X-Content-Type-Options", "nosniff");
    answer.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    return new StreamableFile(image.data, {
      type: image.type,
      length: image.data.length,
    });
  }

  /** What a public GitHub repository offers at a tag or a branch, before it is imported. */
  @Get("extensions/sources")
  @SerializeOptions({ schema: extensionSourcesSchema })
  @ApiOkResponse({ standardSchema: extensionSourcesSchema.meta({ id: "ExtensionSources" }) })
  @ApiNotFoundResponse({ description: "No such public repository, or no such tag or branch" })
  readExtensionSources(
    @Query({ schema: extensionSourceQuerySchema })
    query: z.output<typeof extensionSourceQuerySchema>,
  ) {
    return this.extensions.sources(query.repository, query.ref);
  }

  /** Imports an extension, or updates the one installed from the same repository. */
  @AdminRole()
  @Post("extensions")
  @SerializeOptions({ schema: extensionItemSchema })
  @ApiOkResponse({ standardSchema: extensionItemSchema.meta({ id: "ExtensionItem" }) })
  @ApiConflictResponse({
    description: "Invalid, a kind of the tool's own, or an id installed from another repository",
  })
  @HttpCode(200)
  async installExtension(
    @Body({ schema: installExtensionSchema }) body: z.output<typeof installExtensionSchema>,
    @Req() request: SignedInRequest,
  ) {
    return this.extensions.install(body, await this.access.reachOf(request.account));
  }

  @AdminRole()
  @Delete("extensions/:extensionId")
  @HttpCode(204)
  @ApiNoContentResponse({ description: "Removed: no project can use its kind any more" })
  @ApiConflictResponse({ description: "Shipped with the tool, or an application is of its kind" })
  async removeExtension(
    @Param({ schema: extensionParams }) { extensionId }: z.output<typeof extensionParams>,
    @Req() request: SignedInRequest,
  ) {
    await this.extensions.remove(extensionId, await this.access.reachOf(request.account));
  }

  /** The modules added to a branch of a project (ADR 0051), from its lock file. */
  @Get("projects/:projectId/extensions")
  @SerializeOptions({ schema: projectExtensionsSchema })
  @ApiOkResponse({ standardSchema: projectExtensionsSchema.meta({ id: "ProjectExtensions" }) })
  listProjectExtensions(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: branchQuery }) { branch }: z.output<typeof branchQuery>,
  ) {
    return this.projectExtensions.list(projectId, branch);
  }

  /** What adding a module to applications would write, and why it could not: nothing is written. */
  @Post("projects/:projectId/extensions/:extensionId/preview")
  @HttpCode(200)
  @SerializeOptions({ schema: extensionPreviewSchema })
  @ApiOkResponse({ standardSchema: extensionPreviewSchema.meta({ id: "ExtensionPreview" }) })
  @ApiNotFoundResponse({ description: "No such extension in the instance" })
  @ApiConflictResponse({ description: "No valid plan for these settings" })
  previewProjectExtension(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: z.output<typeof projectExtensionParams>,
    @Body({ schema: addExtensionSchema }) body: z.output<typeof addExtensionSchema>,
  ) {
    return this.projectExtensions.preview(projectId, extensionId, body);
  }

  /** Adds a module to applications on a branch of its own, to merge from the editor. */
  @Post("projects/:projectId/extensions/:extensionId")
  @HttpCode(201)
  @SerializeOptions({ schema: addedExtensionSchema })
  @ApiOkResponse({ standardSchema: addedExtensionSchema.meta({ id: "AddedExtension" }) })
  @ApiNotFoundResponse({ description: "No such extension in the instance" })
  @ApiConflictResponse({ description: "It cannot be added as asked: the problems say why" })
  addProjectExtension(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: z.output<typeof projectExtensionParams>,
    @Body({ schema: addExtensionSchema }) body: z.output<typeof addExtensionSchema>,
  ) {
    return this.projectExtensions.add(projectId, extensionId, body);
  }

  /** What removing a module from a branch would write: nothing is written. */
  @Post("projects/:projectId/extensions/:extensionId/removal/preview")
  @HttpCode(200)
  @SerializeOptions({ schema: extensionRemovalSchema })
  @ApiOkResponse({ standardSchema: extensionRemovalSchema.meta({ id: "ExtensionRemoval" }) })
  previewProjectExtensionRemoval(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: z.output<typeof projectExtensionParams>,
    @Body({ schema: removeProjectExtensionSchema })
    body: z.output<typeof removeProjectExtensionSchema>,
  ) {
    return this.projectExtensions.previewRemoval(projectId, extensionId, body);
  }

  /**
   * Removes a module on a branch of its own, to merge from the editor: its tables kept, unless
   * `deleteTables` with its name typed again in `confirm`.
   */
  @Post("projects/:projectId/extensions/:extensionId/removal")
  @HttpCode(201)
  @SerializeOptions({ schema: addedExtensionSchema })
  @ApiOkResponse({ standardSchema: addedExtensionSchema.meta({ id: "AddedExtension" }) })
  @ApiConflictResponse({ description: "It cannot be removed as asked: the problems say why" })
  removeProjectExtension(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: z.output<typeof projectExtensionParams>,
    @Body({ schema: removeProjectExtensionSchema })
    body: z.output<typeof removeProjectExtensionSchema>,
  ) {
    return this.projectExtensions.remove(projectId, extensionId, body);
  }

  /**
   * Changes the path, access or rate limit of routes of a module, on a branch of its own to merge
   * from the editor: kept in `neithly-studio.extensions.json`, so its updates keep them.
   */
  @Put("projects/:projectId/extensions/:extensionId/overrides")
  @HttpCode(201)
  @SerializeOptions({ schema: addedExtensionSchema })
  @ApiOkResponse({ standardSchema: addedExtensionSchema.meta({ id: "AddedExtension" }) })
  @ApiConflictResponse({ description: "A route it does not have, or two routes on one path" })
  setProjectExtensionOverrides(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: z.output<typeof projectExtensionParams>,
    @Body({ schema: setRouteOverridesSchema }) body: z.output<typeof setRouteOverridesSchema>,
  ) {
    return this.projectExtensions.setOverrides(projectId, extensionId, body);
  }

  /** The services the extensions of a branch ask for (ADR 0104), who answers and who may use them. */
  @Get("projects/:projectId/services")
  @SerializeOptions({ schema: projectServicesSchema })
  @ApiOkResponse({ standardSchema: projectServicesSchema.meta({ id: "ProjectServices" }) })
  listProjectServices(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Query({ schema: branchQuery }) { branch }: z.output<typeof branchQuery>,
  ) {
    return this.projectExtensions.services(projectId, branch);
  }

  /** Chooses who answers the services of a branch, and which extensions may use them, as its drafts. */
  @Put("projects/:projectId/services")
  @HttpCode(201)
  @SerializeOptions({ schema: addedExtensionSchema })
  @ApiOkResponse({ standardSchema: addedExtensionSchema.meta({ id: "AddedExtension" }) })
  @ApiConflictResponse({ description: "Who is chosen does not answer it, or a protected branch" })
  setProjectServices(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: setProjectServicesSchema }) body: z.output<typeof setProjectServicesSchema>,
  ) {
    return this.projectExtensions.setServices(projectId, body);
  }
}
