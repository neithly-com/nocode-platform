import { z } from "zod";

import { branchNameSchema, draftSchema } from "./repository";

/**
 * The packages of a project, searched in the registry of the installation and changed in one
 * commit (ADR 0089).
 */

export const PACKAGE_FLAGS = [
  "copyleft",
  "no_license",
  "deprecated",
  "recent",
  "few_downloads",
  "similar_name",
] as const;

export const packageSearchQuerySchema = z.object({ text: z.string().trim().min(1).max(100) });

export const packageHitSchema = z.object({
  name: z.string(),
  version: z.string(),
  description: z.string().nullable(),
  publishedAt: z.string().nullable(),
});

export const packageSearchSchema = z.object({ hits: z.array(packageHitSchema) });

/**
 * The frameworks a list of popular packages is asked for: the name of the framework only, never
 * anything of the project, since it goes to npm.
 */
export const POPULAR_FRAMEWORKS = ["nestjs", "react"] as const;

export const packagePopularQuerySchema = z.object({
  /** Comma separated, in the order of the applications of the project. */
  frameworks: z
    .string()
    .transform((text) => text.split(",").filter((name) => name !== ""))
    .pipe(z.array(z.enum(POPULAR_FRAMEWORKS)).min(1).max(POPULAR_FRAMEWORKS.length)),
});

/** A package of a list ordered by popularity, with the downloads npm counts for its last week. */
export const packagePopularHitSchema = packageHitSchema.extend({
  weeklyDownloads: z.number().nullable(),
});

export const packagePopularSchema = z.object({ hits: z.array(packagePopularHitSchema) });

export const packageLogoQuerySchema = z.object({ name: z.string().min(1).max(214) });

/**
 * The logo of a package: a small `data:` image URL, or null (no repository on GitHub, or GitHub
 * did not answer: the console keeps its box). It comes from the server so that the browser calls no
 * third-party site.
 */
export const packageLogoSchema = z.object({ logo: z.string().max(100_000).nullable() });

export const packageDetailsQuerySchema = z.object({
  name: z.string().min(1).max(214),
  version: z.string().max(64).optional(),
});

export const packageDownloadsQuerySchema = z.object({ name: z.string().min(1).max(214) });

/**
 * The downloads of each of the last 52 weeks (the first and the last day of a week, `YYYY-MM-DD`,
 * and their sum); `weeks` is null when npm could not say.
 */
export const packageDownloadsSchema = z.object({
  weeks: z.array(z.object({ from: z.string(), to: z.string(), downloads: z.number() })).nullable(),
});

export const packageAvatarQuerySchema = z.object({
  name: z.string().min(1).max(214),
  maintainer: z.string().min(1).max(100),
});

/**
 * The picture of a collaborator of a package: a small `data:` image URL, or null (none for them, or
 * the service did not answer: the console draws their initials). It comes from the server, which
 * keeps their address to itself, so that the browser calls no third-party site.
 */
export const packageAvatarSchema = z.object({ avatar: z.string().max(100_000).nullable() });

/** What the page of a package shows: its manifest, its readme, its flags. */
export const packageDetailsSchema = z.object({
  name: z.string(),
  /** The version the request resolved to. */
  version: z.string(),
  description: z.string().nullable(),
  license: z.string().nullable(),
  deprecated: z.string().nullable(),
  publishedAt: z.string().nullable(),
  /** When the package was created, and when its latest version was published. */
  createdAt: z.string().nullable(),
  lastPublishedAt: z.string().nullable(),
  /** The scripts it runs when installed, by name, with their command. */
  installScripts: z.record(z.string(), z.string()),
  types: z.enum(["included", "none"]),
  dependencies: z.record(z.string(), z.string()),
  peerDependencies: z.record(z.string(), z.string()),
  /** Those of the peer dependencies that the package works without. */
  optionalPeers: z.array(z.string()),
  repository: z.string().nullable(),
  homepage: z.string().nullable(),
  /** The collaborators, by name: their addresses are not given. */
  maintainers: z.array(z.object({ name: z.string() })),
  readme: z.string().nullable(),
  versions: z.array(z.object({ version: z.string(), publishedAt: z.string().nullable() })),
  flags: z.array(z.enum(PACKAGE_FLAGS)),
  weeklyDownloads: z.int().nullable(),
  /** The known vulnerabilities of this version; null when the registry could not say. */
  advisories: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        severity: z.enum(["info", "low", "moderate", "high", "critical"]),
        url: z.string().nullable(),
      }),
    )
    .nullable(),
  /** The nearest later version with no critical flaw, when this one has one. */
  fixedVersion: z.string().nullable().optional(),
});

/**
 * A package added, updated or removed on a branch, in one commit. `target` is an application
 * (`apps/<name>`), a shared package (`packages/<name>`) or `.`, the root. Only an admin may name
 * `allowScripts`: the packages whose install script may run.
 */
export const changePackageSchema = z.object({
  branch: branchNameSchema,
  action: z.enum(["add", "update", "remove"]),
  name: z.string().min(1).max(214),
  /**
   * The name the manifest gives the package when it is an alias (`"native": "npm:typescript@^7"`):
   * `name` is then the one of the registry. A change keeps the alias and its `npm:` specification.
   */
  alias: z.string().min(1).max(214).optional(),
  version: z.string().max(64).optional(),
  target: z.string().min(1).max(200),
  dev: z.boolean().optional(),
  allowScripts: z.array(z.string().min(1).max(214)).max(200).optional(),
});

/**
 * What a change leaves: the drafts it wrote (the manifest, the lockfile, the decision on scripts),
 * and whether the package is installed for the editor's TypeScript to read before the commit.
 */
export const packageChangedSchema = z.object({
  drafts: z.array(draftSchema),
  installed: z.boolean(),
  /**
   * True when the change brought the package files back to what the branch holds (a package added
   * and removed before any commit): its drafts are gone, there is nothing left to commit.
   */
  restored: z.boolean(),
});

export type PackageDetails = z.infer<typeof packageDetailsSchema>;
export type PackageHit = z.infer<typeof packageHitSchema>;
export type PopularPackageHit = z.infer<typeof packagePopularHitSchema>;
export type ChangePackage = z.infer<typeof changePackageSchema>;
