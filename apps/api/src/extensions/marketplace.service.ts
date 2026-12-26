import { Inject, Injectable, Logger } from "@nestjs/common";
import { toolAccepts, toolEngine } from "@repo/extensions/extension";
import { ExtensionStore } from "@repo/extensions/store";
import {
  listedMaintenanceSchema,
  sameRepository,
  type MarketplaceItem,
  marketplaceVersionSchema,
} from "@repo/schemas";
import { z } from "zod";

import { type ApiEnv, ENV } from "#src/env";
import type { Fetch } from "#src/extensions/github";
import { refuse } from "#src/refusals";

/** How long the index of the registry is kept before it is read again: it is rebuilt hourly. */
export const MARKETPLACE_TTL = 15 * 60 * 1000;

/** An extension of `index.json` as the registry writes it (neithly-com/neithly-studio-registry). */
const listedSchema = z.object({
  id: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  key: z.string().regex(/^[a-z0-9-]+--[a-z0-9-]+$/),
  kind: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  author: z.string().nullable(),
  categories: z.array(z.string()),
  license: z.string().nullable(),
  homepage: z.string().nullable(),
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  // An index of before the number was noted says nothing of it.
  repositoryId: z.number().int().positive().nullable().default(null),
  path: z.string(),
  icon: z.string().nullable(),
  badges: z.array(z.string()),
  installs: z.number().nullable(),
  latest: z.string(),
  // An index of before the maintenance state says nothing of it.
  maintenance: listedMaintenanceSchema.nullable().default(null),
  signals: z
    .object({ lastRelease: z.string().nullable(), stale: z.boolean() })
    .default({ lastRelease: null, stale: false }),
  versions: z.array(marketplaceVersionSchema),
});
export type Listed = z.infer<typeof listedSchema>;

const indexSchema = z.object({ index: z.literal(1), extensions: z.array(z.unknown()) });

/** What reaches the registry: `fetch`, or the tests' own. */
export const MARKETPLACE_FETCH = Symbol("MARKETPLACE_FETCH");

/** The registry did not answer, and no earlier list is kept. */
export class MarketplaceUnavailable extends Error {}

/** Only the files of the registry's releases are read for a page: never another address. */
const RAW = "https://raw.githubusercontent.com/";

/**
 * The marketplace (ADR 0051): the `index.json` the registration repository publishes, read at most
 * every quarter of an hour, and the last good one kept when it does not answer. Each extension says
 * which version this tool should install, and which one is installed already.
 */
@Injectable()
export class MarketplaceService {
  private readonly logger = new Logger(MarketplaceService.name);
  private kept: { at: number; extensions: Listed[] } | undefined;
  private reading: Promise<Listed[]> | undefined;

  constructor(
    @Inject(ENV) private readonly env: Pick<ApiEnv, "MARKETPLACE_URL" | "TOOL_VERSION">,
    @Inject(ExtensionStore) private readonly store: ExtensionStore,
    @Inject(MARKETPLACE_FETCH) private readonly get: Fetch,
  ) {}

  private async read() {
    const response = await this.get(this.env.MARKETPLACE_URL, {
      headers: { "User-Agent": "neithly-studio" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`The registry answered ${response.status}`);
    const index = indexSchema.parse(await response.json());
    // One extension the tool cannot read leaves the others listed.
    return index.extensions.flatMap((each) => {
      const listed = listedSchema.safeParse(each);
      if (!listed.success) this.logger.warn(`An extension of the registry is unreadable`);
      return listed.success ? [listed.data] : [];
    });
  }

  private async listed() {
    const kept = this.kept;
    if (kept && Date.now() - kept.at < MARKETPLACE_TTL) return { ...kept, stale: false };
    // Two pages asking at once read it once.
    this.reading ??= this.read().finally(() => (this.reading = undefined));
    try {
      const extensions = await this.reading;
      this.kept = { at: Date.now(), extensions };
      return { ...this.kept, stale: false };
    } catch (error) {
      this.logger.warn(`The registry is not read: ${(error as Error).message}`);
      if (kept) return { ...kept, stale: true };
      throw new MarketplaceUnavailable((error as Error).message);
    }
  }

  /**
   * What the registry lists, as the calculation of what an install brings reads it (ADR 0091): none
   * when it does not answer and no earlier list is kept, so that what is in the instance still counts.
   */
  async entries(): Promise<readonly Listed[]> {
    try {
      return (await this.listed()).extensions;
    } catch {
      return [];
    }
  }

  /**
   * Where the registry says the extension `id` lives (ADR 0101): the id is fixed at its first
   * publication and only this link moves, whoever owns the account behind it today. `unlisted` is
   * an extension the registry does not know, `unknown` is a registry that does not answer.
   */
  async listingOf(
    id: string,
  ): Promise<
    | { state: "listed"; repository: string; repositoryId: number | null; path: string }
    | { state: "unlisted" | "unknown" }
  > {
    let extensions: Listed[];
    try {
      ({ extensions } = await this.listed());
    } catch {
      return { state: "unknown" };
    }
    const found = extensions.find((each) => each.id.toLowerCase() === id.toLowerCase());
    return found
      ? {
          state: "listed",
          repository: found.repository,
          repositoryId: found.repositoryId,
          path: found.path,
        }
      : { state: "unlisted" };
  }

  async list() {
    const { at, extensions, stale } = await this.listed();
    return {
      extensions: extensions.map((listed) => this.itemOf(listed, extensions)),
      fetchedAt: new Date(at).toISOString(),
      stale,
    };
  }

  private itemOf(listed: Listed, all: Listed[]): MarketplaceItem {
    const installed = this.store.find(listed.key);
    // A repository other than the listed one is not compared by folder: it is the id that counts. The key is that of the id, so one of the same key is this extension, even if its repository
    // was another before the registry moved the id (ADR 0101): its update brings it to the new one.
    const fromHere =
      installed !== undefined &&
      (!sameRepository(installed.source.repository, listed.repository) ||
        installed.source.folder === listed.path);
    const offered = listed.versions.find(
      (version) =>
        !version.revoked && toolAccepts(toolEngine(version.engines), this.env.TOOL_VERSION),
    );
    return {
      ...listed,
      badges: listed.badges.filter((badge) => badge === "official" || badge === "verified"),
      offered: offered?.version ?? null,
      replacement: this.replacementOf(listed, all),
      // Only the engine check says "incompatible": a listing whose versions are all revoked
      // has a different problem, shown elsewhere.
      signals: {
        ...listed.signals,
        incompatible: listed.versions.some((version) => !version.revoked) && offered === undefined,
      },
      installed: fromHere ? installed.extension.version : null,
    };
  }

  /** The listing a declaration points to, if the registry lists it. */
  private replacementOf(listed: Listed, all: Listed[]) {
    const target = listed.maintenance?.replacedBy?.toLowerCase();
    const found =
      target === undefined ? undefined : all.find((each) => each.id.toLowerCase() === target);
    return found ? { id: found.id, key: found.key, name: found.name } : null;
  }

  /** The README of a version, in `language` when it has one, and its changelog. */
  async docs(key: string, version: string, language: string | undefined) {
    const { extensions } = await this.listed();
    const found = extensions
      .find((each) => each.key === key)
      ?.versions.find((each) => each.version === version);
    if (!found) {
      throw refuse.notFound(
        "no_such_version",
        `No version ${version} of ${key} in the marketplace`,
        { version, key },
      );
    }
    const translated = language ? await this.text(found.docs.locales[language]) : undefined;
    const readme = translated ?? (await this.text(found.docs.readme ?? undefined));
    return {
      readme: readme ?? null,
      // The README of the manifest is in English (ADR 0051), the others in the language they name.
      language: translated !== undefined ? language! : readme !== undefined ? "en" : null,
      changelog: (await this.text(found.docs.changelog ?? undefined)) ?? null,
    };
  }

  private async text(url: string | undefined) {
    if (!url?.startsWith(RAW)) return undefined;
    try {
      const response = await this.get(url, {
        headers: { "User-Agent": "neithly-studio" },
        signal: AbortSignal.timeout(20_000),
      });
      return response.ok ? await response.text() : undefined;
    } catch {
      return undefined;
    }
  }
}
