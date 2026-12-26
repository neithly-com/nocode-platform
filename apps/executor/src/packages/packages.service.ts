import { Logger } from "@nestjs/common";
import { Inject, Injectable } from "@nestjs/common";

import { type AppEnv, ENV } from "#src/env";
import { messageOf } from "#src/failures";
import { InvalidRequest } from "#src/names";
import { Avatars } from "#src/packages/avatars";
import { Logos } from "#src/packages/logos";
import {
  fixedVersion,
  flagsOf,
  type PackageFlag,
  packageName,
  popularPackages,
} from "#src/packages/package-rules";
import {
  type Advisory,
  type PackageManifest,
  type PopularHit,
  Registry,
} from "#src/packages/registry";

/** What a person reads before adding a package (ADR 0089): its manifest, its flags, its use. */
export type PackagePreview = Omit<PackageManifest, "versions" | "readme"> & {
  flags: PackageFlag[];
  weeklyDownloads: number | null;
  /** null when the registry could not be asked. */
  advisories: Advisory[] | null;
  /** The nearest later version with no critical flaw, when this one has one; else null. */
  fixedVersion: string | null;
};

/** One week of downloads: its first and its last day (`YYYY-MM-DD`) and their sum. */
export type DownloadWeek = { from: string; to: string; downloads: number };

/**
 * The days npm counted, cut in blocks of seven that end on the last day it has (the most recent
 * week is the freshest, and a week of fewer days is left out rather than drawn as a drop).
 */
export function weeksOf(days: readonly { day: string; downloads: number }[]): DownloadWeek[] {
  const weeks: DownloadWeek[] = [];
  for (let end = days.length; end - 7 >= 0 && weeks.length < 52; end -= 7) {
    const block = days.slice(end - 7, end);
    weeks.unshift({
      from: block[0]!.day,
      to: block[6]!.day,
      downloads: block.reduce((sum, entry) => sum + entry.downloads, 0),
    });
  }
  return weeks;
}

const PUBLIC_REGISTRY = "https://registry.npmjs.org";
/** The most a day-by-day answer of npm may weigh: it is about 3 KB. */
const MAX_DOWNLOADS_BYTES = 100_000;
const DOWNLOADS = "https://api.npmjs.org/downloads/point/last-week";
const DOWNLOADS_RANGE = "https://api.npmjs.org/downloads/range/last-year";

@Injectable()
export class PackagesService {
  private readonly logger = new Logger(PackagesService.name);
  private readonly registry: Registry;
  private readonly publicRegistry: boolean;
  private readonly logos = new Logos();
  private readonly avatars = new Avatars();

  constructor(@Inject(ENV) env: AppEnv) {
    this.registry = new Registry(env.NPM_REGISTRY);
    this.publicRegistry = env.NPM_REGISTRY.replace(/\/+$/, "") === PUBLIC_REGISTRY;
  }

  /**
   * The picture of a collaborator of a package as a `data:` URL, or null (Gravatar has none for
   * their address, the registry gave none, anything failed): the console draws the initials.
   */
  async avatar(name: string, maintainer: string) {
    try {
      const addresses = await this.registry.maintainerAddresses(name);
      return await this.avatars.of(addresses.get(maintainer) ?? null);
    } catch (error) {
      if (error instanceof InvalidRequest) throw error;
      return null;
    }
  }

  /**
   * The logo of a package as a `data:` URL, or null: the avatar of the GitHub owner of its
   * repository. Never an error: a registry or GitHub that does not answer is a package without one.
   */
  async logo(name: string) {
    try {
      return await this.logos.of(await this.registry.repositoryOf(name));
    } catch (error) {
      // A name npm refuses is the caller's mistake and says so; every other failure is a missing logo.
      if (error instanceof InvalidRequest) throw error;
      return null;
    }
  }

  search(text: string) {
    return this.registry.search(text);
  }

  /** What npm says is popular for a framework, kept an hour: the figures move slowly. */
  private readonly popularKept = new Map<string, { at: number; hits: PopularHit[] }>();

  /**
   * The popular packages of the frameworks asked for, in npm's order: one list per framework, taken
   * in turn so that each framework is represented, a package of two lists once.
   */
  async popular(frameworks: readonly string[]) {
    const lists = await Promise.all(frameworks.map((framework) => this.popularOf(framework)));
    const seen = new Set<string>();
    const merged: PopularHit[] = [];
    for (let rank = 0; rank < Math.max(...lists.map((list) => list.length)); rank += 1) {
      for (const list of lists) {
        const hit = list[rank];
        if (hit && !seen.has(hit.name)) {
          seen.add(hit.name);
          merged.push(hit);
        }
      }
    }
    return merged;
  }

  private async popularOf(framework: string) {
    const kept = this.popularKept.get(framework);
    if (kept && Date.now() - kept.at < 3_600_000) return kept.hits;
    const hits = await this.registry.popular(framework);
    this.popularKept.set(framework, { at: Date.now(), hits });
    return hits;
  }

  /** The whole page of a package: its manifest and readme, with the flags and the downloads. */
  async details(name: string, version?: string) {
    const { versions, readme, ...manifest } = await this.registry.manifest(name, version);
    const [weeklyDownloads, advisories] = await Promise.all([
      this.weeklyDownloads(name),
      this.registry.advisories(name, manifest.version),
    ]);
    const flags = flagsOf(
      {
        name,
        license: manifest.license,
        deprecated: manifest.deprecated,
        publishedAt: manifest.publishedAt ? new Date(manifest.publishedAt) : null,
        weeklyDownloads,
      },
      new Date(),
      popularPackages,
    );
    const fixed = advisories?.some((advisory) => advisory.severity === "critical")
      ? await fixedVersion(
          manifest.version,
          versions.map((entry) => entry.version),
          async (candidate) => {
            const found = await this.registry.advisories(name, candidate);
            return found === null ? undefined : !found.some((a) => a.severity === "critical");
          },
        )
      : null;
    const preview: PackagePreview = {
      ...manifest,
      flags,
      weeklyDownloads,
      advisories,
      fixedVersion: fixed,
    };
    return { ...preview, versions, readme };
  }

  /**
   * The downloads of the last week, from the public service of npm: a private registry has none,
   * and a failure only leaves the figure out, since it flags a package and blocks nothing.
   */
  private async weeklyDownloads(name: string) {
    if (!this.publicRegistry) return null;
    try {
      const response = await fetch(`${DOWNLOADS}/${name.replace("/", "%2F")}`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { downloads?: unknown };
      return typeof body.downloads === "number" ? body.downloads : null;
    } catch (error) {
      this.logger.warn(`The downloads of ${name} are not read: ${messageOf(error)}`);
      return null;
    }
  }

  /**
   * The downloads of each of the last 52 weeks, for the chart of a package page. Like the weekly
   * figure it comes from the public service of npm only, and null (not an error) says it could not
   * be had, so the page shows "no data yet" instead of failing.
   */
  async dailyDownloads(name: string): Promise<DownloadWeek[] | null> {
    const clean = packageName(name);
    if (!this.publicRegistry) return null;
    const kept = this.dailyKept.get(clean);
    if (kept && Date.now() - kept.at < 3_600_000) return kept.days;
    const days = await this.readDailyDownloads(clean);
    // A miss is kept too, so a page opened again does not ask npm again at once.
    if (this.dailyKept.size >= 500)
      this.dailyKept.delete(this.dailyKept.keys().next().value as string);
    this.dailyKept.set(clean, { at: Date.now(), days });
    return days;
  }

  /** What npm said of the last month for a package, an hour: the figures move slowly. */
  private readonly dailyKept = new Map<string, { at: number; days: DownloadWeek[] | null }>();

  private async readDailyDownloads(clean: string) {
    try {
      // A redirect is not followed (a 3xx is not ok): this asks one host.
      const response = await fetch(`${DOWNLOADS_RANGE}/${clean.replace("/", "%2F")}`, {
        signal: AbortSignal.timeout(5000),
        redirect: "manual",
      });
      if (!response.ok) return null;
      // The answer is a few KB (30 days): a larger one is not read.
      if (Number(response.headers.get("content-length") ?? 0) > MAX_DOWNLOADS_BYTES) return null;
      const text = await response.text();
      if (text.length > MAX_DOWNLOADS_BYTES) return null;
      const body = JSON.parse(text) as { downloads?: unknown };
      if (!Array.isArray(body.downloads)) return null;
      const days = body.downloads.flatMap((entry: { day?: unknown; downloads?: unknown }) =>
        typeof entry?.day === "string" && typeof entry.downloads === "number"
          ? [{ day: entry.day, downloads: entry.downloads }]
          : [],
      );
      const weeks = weeksOf(days);
      return weeks.length > 0 ? weeks : null;
    } catch {
      return null;
    }
  }
}
