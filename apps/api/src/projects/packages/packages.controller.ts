import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  SerializeOptions,
  UseFilters,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import {
  changePackageSchema,
  packageChangedSchema,
  packageDetailsQuerySchema,
  packageDownloadsQuerySchema,
  packageDownloadsSchema,
  packageDetailsSchema,
  packageAvatarQuerySchema,
  packageAvatarSchema,
  packageLogoQuerySchema,
  packageLogoSchema,
  packageSearchQuerySchema,
  packagePopularQuerySchema,
  packagePopularSchema,
  packageSearchSchema,
  repositoryErrorSchema,
} from "@repo/schemas";
import { z } from "zod";

import { ForReaders, type SignedInRequest } from "#src/accounts/signed-in.guard";
import { PackagesService } from "#src/projects/packages/packages.service";
import { ExecutorErrorFilter } from "#src/projects/repository/executor-client";

const projectParams = z.object({ projectId: z.uuid() });
const error = repositoryErrorSchema;

/**
 * The packages of a project (ADR 0089). Reading the registry is open to a reader, like the rest of
 * the editor; changing a project is the role Developer or Admin, and allowing an install script is
 * the Admin's alone (checked in the service, since the route is the developer's).
 */
@ApiTags("projects")
@UseFilters(ExecutorErrorFilter)
@Controller("projects/:projectId/packages")
@ApiParam({ name: "projectId", required: true, schema: { type: "string", format: "uuid" } })
@ApiServiceUnavailableResponse({
  description: "The executor does not answer",
  standardSchema: error,
})
export class PackagesController {
  constructor(@Inject(PackagesService) private readonly packages: PackagesService) {}

  /** Packages of the installation's registry that match a text. */
  @Get("search")
  @ForReaders()
  @SerializeOptions({ schema: packageSearchSchema })
  @ApiOkResponse({ standardSchema: packageSearchSchema })
  @ApiBadRequestResponse({ description: "An empty or too long text", standardSchema: error })
  searchPackages(
    @Query({ schema: packageSearchQuerySchema }) query: z.output<typeof packageSearchQuerySchema>,
  ) {
    return this.packages.search(query.text);
  }

  /** The popular packages of the frameworks of a project, in the order of npm's own score. */
  @Get("popular")
  @ForReaders()
  @SerializeOptions({ schema: packagePopularSchema })
  @ApiOkResponse({ standardSchema: packagePopularSchema })
  @ApiBadRequestResponse({ description: "No framework, or one not listed", standardSchema: error })
  popularPackages(
    @Query({ schema: packagePopularQuerySchema }) query: z.output<typeof packagePopularQuerySchema>,
  ) {
    return this.packages.popular(query.frameworks);
  }

  /** The logo of a package, as a small `data:` URL or null: never an error (see the schema). */
  @Get("logo")
  @ForReaders()
  @SerializeOptions({ schema: packageLogoSchema })
  @ApiOkResponse({ standardSchema: packageLogoSchema })
  @ApiBadRequestResponse({
    description: "Not the name of a package of the registry",
    standardSchema: error,
  })
  readPackageLogo(
    @Query({ schema: packageLogoQuerySchema }) query: z.output<typeof packageLogoQuerySchema>,
  ) {
    return this.packages.logo(query.name);
  }

  /** The picture of a collaborator, as a small `data:` URL or null: never an error (see the schema). */
  @Get("avatar")
  @ForReaders()
  @SerializeOptions({ schema: packageAvatarSchema })
  @ApiOkResponse({ standardSchema: packageAvatarSchema })
  @ApiBadRequestResponse({
    description: "Not the name of a package of the registry",
    standardSchema: error,
  })
  readPackageAvatar(
    @Query({ schema: packageAvatarQuerySchema }) query: z.output<typeof packageAvatarQuerySchema>,
  ) {
    return this.packages.avatar(query.name, query.maintainer);
  }

  /** The page of a package: manifest, readme, install scripts, flags. */
  @Get("details")
  @ForReaders()
  @SerializeOptions({ schema: packageDetailsSchema })
  @ApiOkResponse({ standardSchema: packageDetailsSchema })
  @ApiBadRequestResponse({
    description: "Not the name of a package of the registry",
    standardSchema: error,
  })
  @ApiNotFoundResponse({ description: "No such package or version", standardSchema: error })
  readPackage(
    @Query({ schema: packageDetailsQuerySchema }) query: z.output<typeof packageDetailsQuerySchema>,
  ) {
    return this.packages.details(query.name, query.version);
  }

  /** The downloads of each of the last 52 weeks, for the chart of the page of a package. */
  @Get("downloads")
  @ForReaders()
  @SerializeOptions({ schema: packageDownloadsSchema })
  @ApiOkResponse({ standardSchema: packageDownloadsSchema })
  @ApiBadRequestResponse({
    description: "Not the name of a package of the registry",
    standardSchema: error,
  })
  readPackageDownloads(
    @Query({ schema: packageDownloadsQuerySchema }) query: z.output<
      typeof packageDownloadsQuerySchema
    >,
  ) {
    return this.packages.downloads(query.name);
  }

  /** Adds, updates or removes a package as drafts of a branch: nothing is committed. */
  @Post()
  @HttpCode(200)
  @SerializeOptions({ schema: packageChangedSchema })
  @ApiOkResponse({ standardSchema: packageChangedSchema })
  @ApiBadRequestResponse({
    description: "A source or a version that is refused",
    standardSchema: error,
  })
  @ApiForbiddenResponse({
    description: "Only an admin allows an install script",
    standardSchema: error,
  })
  @ApiNotFoundResponse({ description: "No such project or branch", standardSchema: error })
  changePackage(
    @Param({ schema: projectParams }) { projectId }: z.output<typeof projectParams>,
    @Body({ schema: changePackageSchema }) body: z.output<typeof changePackageSchema>,
    @Req() request: SignedInRequest,
  ) {
    // No account (the tool before its first account, or the tests' guard) is the tool itself.
    // Without an account nobody is an admin: the default refuses (the guard always sets one).
    const admin = request.account?.role === "admin";
    return this.packages.change(projectId, body, { admin });
  }
}
