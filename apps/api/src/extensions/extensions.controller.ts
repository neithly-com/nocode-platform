import {
  type ArgumentsHost,
  Body,
  Catch,
  Controller,
  type ExceptionFilter,
  Inject,
  Param,
  Query,
  Req,
  Res,
  StreamableFile,
  UseFilters,
} from "@nestjs/common";
import { ApiProduces, ApiTags } from "@nestjs/swagger";
import { APP_KINDS } from "@repo/extensions";
import { ExtensionStore } from "@repo/extensions/store";
import {
  type AddExtension,
  addedExtensionSchema,
  addExtensionSchema,
  appKindsSchema,
  branchNameSchema,
  extensionPreviewSchema,
  extensionRemovalSchema,
  extensionItemSchema,
  type ExtensionSourceQuery,
  extensionSourceQuerySchema,
  extensionSourcesSchema,
  extensionsSchema,
  type InstallExtension,
  installExtensionSchema,
  type MarketplaceDocsQuery,
  marketplaceDocsQuerySchema,
  marketplaceDocsSchema,
  marketplaceSchema,
  projectExtensionsSchema,
  projectServicesSchema,
  type RemoveProjectExtension,
  removeProjectExtensionSchema,
  type SetProjectServices,
  setProjectServicesSchema,
  type SetRouteOverrides,
  setRouteOverridesSchema,
} from "@repo/schemas";
import { z } from "zod";

import { ProjectAccess } from "#src/accounts/project-access";
import { type SignedInRequest } from "#src/accounts/signed-in.guard";
import { ExtensionsService } from "#src/extensions/extensions.service";
import { GitHubError } from "#src/extensions/github";
import { MarketplaceService, MarketplaceUnavailable } from "#src/extensions/marketplace.service";
import { ProjectExtensionsService } from "#src/extensions/project-extensions.service";
import { ExecutorErrorFilter } from "#src/projects/repository/executor-client";
import { Route } from "#src/routes/route";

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

type MarketplaceParams = z.output<typeof marketplaceParams>;
type ExtensionParams = z.output<typeof extensionParams>;
type ExtensionImageParams = z.output<typeof extensionImageParams>;
type ProjectParams = z.output<typeof projectParams>;
type ProjectExtensionParams = z.output<typeof projectExtensionParams>;
type BranchQuery = z.output<typeof branchQuery>;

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
  @Route.get("marketplace", {
    returns: { schema: marketplaceSchema, id: "Marketplace" },
    errors: { 502: "The registry does not answer, and no list is kept" },
  })
  listMarketplace() {
    return this.marketplace.list();
  }

  /** The README of a version listed in the marketplace, in the language asked if it has it. */
  @Route.get("marketplace/:extensionId/docs", {
    returns: { schema: marketplaceDocsSchema, id: "MarketplaceDocs" },
    errors: { 404: "No such version in the marketplace" },
  })
  readMarketplaceDocs(
    @Param({ schema: marketplaceParams }) params: MarketplaceParams,
    @Query({ schema: marketplaceDocsQuerySchema })
    query: MarketplaceDocsQuery,
  ) {
    return this.marketplace.docs(params.extensionId, query.version, query.language);
  }

  /**
   * The kinds of application the tool knows, built in and from its extensions (ADR 0032): what
   * the console names an application by, and what « Nouvelle application » offers.
   */
  @Route.get("app-kinds", { returns: { schema: appKindsSchema, id: "AppKinds" } })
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
  @Route.get("extensions", { returns: { schema: extensionsSchema, id: "Extensions" } })
  async listExtensions(@Req() request: SignedInRequest) {
    return this.extensions.list(await this.access.reachOf(request.account));
  }

  /**
   * The icon or the banner of an installed extension. Its author is not trusted: the type comes
   * from the bytes, the browser may not sniff another, and the answer carries a policy that
   * forbids any script or load, so a SVG opened on its own address does nothing.
   */
  @Route.get("extensions/:extensionId/images/:kind", {
    returns: { raw: "The image" },
    errors: { 404: "No such extension, no such image, or one not shown" },
  })
  @ApiProduces("image/png", "image/jpeg", "image/webp", "image/svg+xml")
  async readExtensionImage(
    @Param({ schema: extensionImageParams })
    { extensionId, kind }: ExtensionImageParams,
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
  @Route.get("extensions/sources", {
    returns: { schema: extensionSourcesSchema, id: "ExtensionSources" },
    errors: { 404: "No such public repository, or no such tag or branch" },
  })
  readExtensionSources(
    @Query({ schema: extensionSourceQuerySchema })
    query: ExtensionSourceQuery,
  ) {
    return this.extensions.sources(query.repository, query.ref);
  }

  /** Imports an extension, or updates the one installed from the same repository. */
  @Route.post("extensions", {
    access: "admin-role",
    returns: { schema: extensionItemSchema, id: "ExtensionItem", status: 200 },
    errors: {
      409: "Invalid, a kind of the tool's own, or an id installed from another repository",
    },
  })
  async installExtension(
    @Body({ schema: installExtensionSchema }) body: InstallExtension,
    @Req() request: SignedInRequest,
  ) {
    return this.extensions.install(body, await this.access.reachOf(request.account));
  }

  @Route.delete("extensions/:extensionId", {
    access: "admin-role",
    returns: { none: "Removed: no project can use its kind any more" },
    errors: { 409: "Shipped with the tool, or an application is of its kind" },
  })
  async removeExtension(
    @Param({ schema: extensionParams }) { extensionId }: ExtensionParams,
    @Req() request: SignedInRequest,
  ) {
    await this.extensions.remove(extensionId, await this.access.reachOf(request.account));
  }

  /** The modules added to a branch of a project (ADR 0051), from its lock file. */
  @Route.get("projects/:projectId/extensions", {
    returns: { schema: projectExtensionsSchema, id: "ProjectExtensions" },
  })
  listProjectExtensions(
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Query({ schema: branchQuery }) { branch }: BranchQuery,
  ) {
    return this.projectExtensions.list(projectId, branch);
  }

  /** What adding a module to applications would write, and why it could not: nothing is written. */
  @Route.post("projects/:projectId/extensions/:extensionId/preview", {
    returns: { schema: extensionPreviewSchema, id: "ExtensionPreview", status: 200 },
    errors: {
      404: "No such extension in the instance",
      409: "No valid plan for these settings, or the branch is protected (branch_protected)",
    },
  })
  previewProjectExtension(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: ProjectExtensionParams,
    @Body({ schema: addExtensionSchema }) body: AddExtension,
  ) {
    return this.projectExtensions.preview(projectId, extensionId, body);
  }

  /** Adds a module to applications on a branch of its own, to merge from the editor. */
  @Route.post("projects/:projectId/extensions/:extensionId", {
    returns: { schema: addedExtensionSchema, id: "AddedExtension", status: 200 },
    errors: {
      404: "No such extension in the instance",
      409: "It cannot be added as asked: the problems say why, or the branch is protected (branch_protected)",
    },
  })
  addProjectExtension(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: ProjectExtensionParams,
    @Body({ schema: addExtensionSchema }) body: AddExtension,
  ) {
    return this.projectExtensions.add(projectId, extensionId, body);
  }

  /** What removing a module from a branch would write: nothing is written. */
  @Route.post("projects/:projectId/extensions/:extensionId/removal/preview", {
    returns: { schema: extensionRemovalSchema, id: "ExtensionRemoval", status: 200 },
  })
  previewProjectExtensionRemoval(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: ProjectExtensionParams,
    @Body({ schema: removeProjectExtensionSchema })
    body: RemoveProjectExtension,
  ) {
    return this.projectExtensions.previewRemoval(projectId, extensionId, body);
  }

  /**
   * Removes a module on a branch of its own, to merge from the editor: its tables kept, unless
   * `deleteTables` with its name typed again in `confirm`.
   */
  @Route.post("projects/:projectId/extensions/:extensionId/removal", {
    returns: { schema: addedExtensionSchema, id: "AddedExtension", status: 200 },
    errors: {
      409: "It cannot be removed as asked: the problems say why, or the branch is protected (branch_protected)",
    },
  })
  removeProjectExtension(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: ProjectExtensionParams,
    @Body({ schema: removeProjectExtensionSchema })
    body: RemoveProjectExtension,
  ) {
    return this.projectExtensions.remove(projectId, extensionId, body);
  }

  /**
   * Changes the path, access or rate limit of routes of a module, on a branch of its own to merge
   * from the editor: kept in `neithly-studio.extensions.json`, so its updates keep them.
   */
  @Route.put("projects/:projectId/extensions/:extensionId/overrides", {
    returns: { schema: addedExtensionSchema, id: "AddedExtension", status: 200 },
    errors: {
      409: "A route it does not have, two routes on one path, or a protected branch (branch_protected)",
    },
  })
  setProjectExtensionOverrides(
    @Param({ schema: projectExtensionParams })
    { projectId, extensionId }: ProjectExtensionParams,
    @Body({ schema: setRouteOverridesSchema }) body: SetRouteOverrides,
  ) {
    return this.projectExtensions.setOverrides(projectId, extensionId, body);
  }

  /** The services the extensions of a branch ask for (ADR 0104), who answers and who may use them. */
  @Route.get("projects/:projectId/services", {
    returns: { schema: projectServicesSchema, id: "ProjectServices" },
  })
  listProjectServices(
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Query({ schema: branchQuery }) { branch }: BranchQuery,
  ) {
    return this.projectExtensions.services(projectId, branch);
  }

  /** Chooses who answers the services of a branch, and which extensions may use them, as its drafts. */
  @Route.put("projects/:projectId/services", {
    returns: { schema: addedExtensionSchema, id: "AddedExtension", status: 200 },
    errors: { 409: "Who is chosen does not answer it, or a protected branch" },
  })
  setProjectServices(
    @Param({ schema: projectParams }) { projectId }: ProjectParams,
    @Body({ schema: setProjectServicesSchema }) body: SetProjectServices,
  ) {
    return this.projectExtensions.setServices(projectId, body);
  }
}
