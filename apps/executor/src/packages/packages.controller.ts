import { Controller, Get, Query, UseFilters, UseGuards } from "@nestjs/common";
import { z } from "zod";

import { PackagesService } from "#src/packages/packages.service";
import { SecretGuard } from "#src/secret";
import { WorkspaceErrors } from "#src/workspaces.controller";

// Only the name of a framework goes to npm, listed here and never read from the project.
const popularQuery = z.object({
  frameworks: z
    .string()
    .transform((text) => text.split(",").filter((name) => name !== ""))
    .pipe(
      z
        .array(z.enum(["nestjs", "react"]))
        .min(1)
        .max(2),
    ),
});
const searchQuery = z.object({ text: z.string().min(1).max(100) });
// Checked in the registry client, which refuses a bad name or version with a 400 before any request.
const detailsQuery = z.object({
  name: z.string().min(1).max(214),
  version: z.string().max(64).optional(),
});

const logoQuery = z.object({ name: z.string().min(1).max(214) });

const avatarQuery = z.object({
  name: z.string().min(1).max(214),
  maintainer: z.string().min(1).max(100),
});

const downloadsQuery = z.object({ name: z.string().min(1).max(214) });

/**
 * What a person reads before adding a package, whichever the project (ADR 0089): only the registry
 * of the installation is asked, and the name and version are checked before. The API checks the
 * role; nothing here changes a project.
 */
@Controller("v1/packages")
@UseGuards(SecretGuard)
@UseFilters(WorkspaceErrors)
export class PackagesController {
  constructor(private readonly packages: PackagesService) {}

  @Get("search")
  searchPackages(@Query({ schema: searchQuery }) query: z.output<typeof searchQuery>) {
    return this.packages.search(query.text);
  }

  @Get("popular")
  popularPackages(@Query({ schema: popularQuery }) query: z.output<typeof popularQuery>) {
    return this.packages.popular(query.frameworks);
  }

  @Get("details")
  readPackage(@Query({ schema: detailsQuery }) query: z.output<typeof detailsQuery>) {
    return this.packages.details(query.name, query.version);
  }

  /** The logo of a package as a small `data:` URL, or null (never an error): see `logos.ts`. */
  @Get("logo")
  async packageLogo(@Query({ schema: logoQuery }) query: z.output<typeof logoQuery>) {
    return { logo: await this.packages.logo(query.name) };
  }

  /** The picture of a collaborator as a small `data:` URL, or null (never an error): `avatars.ts`. */
  @Get("avatar")
  async packageAvatar(@Query({ schema: avatarQuery }) query: z.output<typeof avatarQuery>) {
    return { avatar: await this.packages.avatar(query.name, query.maintainer) };
  }

  @Get("downloads")
  packageDownloads(@Query({ schema: downloadsQuery }) query: z.output<typeof downloadsQuery>) {
    return this.packages.dailyDownloads(query.name).then((weeks) => ({ weeks }));
  }
}
