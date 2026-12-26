import { InvalidRequest } from "#src/names";
import { packageName, packageVersion } from "#src/packages/package-rules";
import { PackumentScanner } from "#src/packages/packument-scan";
import { readmeOfTarball } from "#src/packages/tarball-readme";
import { NotFound } from "#src/repository";

/** What the executor asks of npm (ADR 0089): the search, and what a package says of itself. */

type Fetch = (
  url: string,
  init: {
    signal: AbortSignal;
    headers: Record<string, string>;
    method?: string;
    body?: string;
    redirect?: "manual";
  },
) => Promise<Response>;

/** The most of an answer of the registry it reads, apart from the document of a package. */
const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
/**
 * The document of a package is read as it arrives and only what the page shows is kept
 * (packument-scan.ts), so it may be large: those of `next`, `typescript` or `prisma` are 16 to 69 MB.
 * A limit and a longer time still stop one that never ends.
 */
const MAX_DOCUMENT_BYTES = 128 * 1024 * 1024;
const DOCUMENT_TIMEOUT_MS = 60_000;

export type PopularHit = SearchHit & { weeklyDownloads: number | null };

export type SearchHit = {
  name: string;
  version: string;
  description: string | null;
  publishedAt: string | null;
};

/** A known vulnerability of one version, as the registry's audit service tells it. */
export type Advisory = {
  id: string;
  title: string;
  severity: "info" | "low" | "moderate" | "high" | "critical";
  /** An https address on the web, or null. */
  url: string | null;
};

const SEVERITIES = new Set(["info", "low", "moderate", "high", "critical"]);

export type PackageManifest = {
  name: string;
  /** The version the request resolved to. */
  version: string;
  description: string | null;
  license: string | null;
  deprecated: string | null;
  publishedAt: string | null;
  /** When the package was created, and when its latest version was published. */
  createdAt: string | null;
  lastPublishedAt: string | null;
  /** Install scripts by name (`preinstall`, `install`, `postinstall`), with their command. */
  installScripts: Record<string, string>;
  /** Whether it ships its own types, or has an `@types/` package. */
  types: "included" | "none";
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  /** The peer dependencies the package says it works without (`peerDependenciesMeta`). */
  optionalPeers: string[];
  repository: string | null;
  homepage: string | null;
  /** The names only: an address is the registry's, and stays on the server (`maintainerAddresses`). */
  maintainers: { name: string }[];
  readme: string | null;
  /** The other versions, the latest first, for the Versions tab. */
  versions: { version: string; publishedAt: string | null }[];
};

/** A package as the search of the registry says it: none without a name and a version. */
function hitOf(found: Record<string, unknown> | undefined) {
  if (!found || typeof found.name !== "string" || typeof found.version !== "string") return;
  return {
    name: found.name,
    version: found.version,
    description: typeof found.description === "string" ? found.description : null,
    publishedAt: typeof found.date === "string" ? found.date : null,
  };
}

/** A registry that answered something else than the document: not reachable, or refused. */
export class RegistryUnavailable extends Error {}

const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"] as const;

export class Registry {
  /** The address of the registry, with no slash at its end. */
  private readonly base: string;

  constructor(
    base: string,
    private readonly fetchImpl: Fetch = (url, init) => fetch(url, init),
    private readonly maxDocumentBytes = MAX_DOCUMENT_BYTES,
  ) {
    this.base = base.replace(/\/+$/, "");
  }

  /** A registry address with its path separators: `@scope/name` is `@scope%2Fname`. */
  private documentUrl(name: string) {
    return `${this.base}/${name.replace("/", "%2F")}`;
  }

  /**
   * The registry's answer, a redirect followed only inside the registry's own host: a registry that
   * sends the tool to another address (an internal one) is not followed there. At most three hops.
   */
  private async fetched(
    url: string,
    init: { headers: Record<string, string>; method?: string; body?: string },
    timeoutMs = TIMEOUT_MS,
  ): Promise<Response> {
    const home = new URL(this.base);
    let at = url;
    for (let hops = 0; hops <= 3; hops += 1) {
      const response = await this.fetchImpl(at, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "manual",
      });
      if (response.status < 300 || response.status >= 400) return response;
      const location = response.headers.get("location");
      const next = location ? new URL(location, at) : undefined;
      if (!next || next.protocol !== home.protocol || next.host !== home.host) {
        throw new RegistryUnavailable("The npm registry redirected to another address");
      }
      at = next.href;
    }
    throw new RegistryUnavailable("The npm registry redirected too many times");
  }

  /** The text of an answer, read as it arrives: past the limit the download is dropped. */
  private async bounded(response: Response): Promise<string> {
    const tooLarge = () => new RegistryUnavailable("The package document is too large");
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > MAX_BYTES) throw tooLarge();
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  private async json(url: string, accept = "application/json"): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetched(url, { headers: { accept } });
    } catch (error) {
      if (error instanceof RegistryUnavailable) throw error;
      throw new RegistryUnavailable("The npm registry could not be reached");
    }
    if (response.status === 404) throw new NotFound("This package does not exist", "no_package");
    if (!response.ok) {
      throw new RegistryUnavailable(`The npm registry answered ${response.status}`);
    }
    const text = await this.bounded(response);
    try {
      return JSON.parse(text);
    } catch {
      throw new RegistryUnavailable("The npm registry answered something that is not JSON");
    }
  }

  /**
   * What the page of a package keeps of its document, read as it arrives and never held whole
   * (packument-scan.ts): `wanted` is an exact version or a tag.
   */
  private async scanned(name: string, wanted: string) {
    let response: Response;
    try {
      response = await this.fetched(
        this.documentUrl(name),
        { headers: { accept: "application/json" } },
        DOCUMENT_TIMEOUT_MS,
      );
    } catch (error) {
      if (error instanceof RegistryUnavailable) throw error;
      throw new RegistryUnavailable("The npm registry could not be reached");
    }
    if (response.status === 404) throw new NotFound("This package does not exist", "no_package");
    if (!response.ok) {
      throw new RegistryUnavailable(`The npm registry answered ${response.status}`);
    }
    const tooLarge = () => new RegistryUnavailable("The package document is too large");
    if (Number(response.headers.get("content-length") ?? 0) > this.maxDocumentBytes) {
      throw tooLarge();
    }
    const scanner = new PackumentScanner(wanted);
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > this.maxDocumentBytes) {
            await reader.cancel().catch(() => {});
            throw tooLarge();
          }
          scanner.push(decoder.decode(value, { stream: true }));
        }
        scanner.push(decoder.decode());
      } catch (error) {
        if (error instanceof RegistryUnavailable) throw error;
        throw new RegistryUnavailable("The npm registry could not be read");
      }
    }
    // A body cut short, or text that is not a document, is not a package: as `JSON.parse` said.
    if (!scanner.complete) {
      throw new RegistryUnavailable("The npm registry answered something that is not JSON");
    }
    const found = scanner.result();
    return found;
  }

  /**
   * Which of these packages run a script when installed. The short form of the document is read
   * (`hasInstallScript`, which the registry computes). A package it cannot read counts as having
   * one: a block that was not needed costs nothing, an allowed script nobody saw could.
   */
  async withInstallScripts(packages: { name: string; version: string }[]) {
    const found: string[] = [];
    let next = 0;
    const worker = async () => {
      while (next < packages.length) {
        const entry = packages[next++];
        if (!entry) continue;
        try {
          const document = (await this.json(
            this.documentUrl(packageName(entry.name)),
            "application/vnd.npm.install-v1+json",
          )) as { versions?: Record<string, { hasInstallScript?: unknown }> };
          if (document.versions?.[entry.version]?.hasInstallScript === true) found.push(entry.name);
        } catch {
          found.push(entry.name);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, packages.length) }, worker));
    return found;
  }

  /**
   * The known vulnerabilities of this version (the bulk audit of npm, which answers for the
   * versions it is sent). null when the registry cannot say: a private registry may have no audit
   * service, and unknown is not the same as none, so the page says it did not look.
   */
  async advisories(name: string, version: string): Promise<Advisory[] | null> {
    try {
      const response = await this.fetched(`${this.base}/-/npm/v1/security/advisories/bulk`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ [packageName(name)]: [version] }),
      });
      if (!response.ok) return null;
      const text = await this.bounded(response);
      const body = JSON.parse(text) as Record<string, unknown>;
      const list = body[name];
      if (!Array.isArray(list)) return [];
      return list.flatMap((entry: Record<string, unknown>) => {
        const severity = String(entry.severity);
        if (!SEVERITIES.has(severity) || typeof entry.title !== "string") return [];
        const url =
          typeof entry.url === "string" && entry.url.startsWith("https://") ? entry.url : null;
        return [
          {
            id:
              typeof entry.id === "number" || typeof entry.id === "string"
                ? String(entry.id)
                : entry.title,
            title: entry.title,
            severity: severity as Advisory["severity"],
            url,
          },
        ];
      });
    } catch {
      return null;
    }
  }

  async search(text: string): Promise<SearchHit[]> {
    const query = text.trim();
    if (query.length === 0 || query.length > 100) {
      throw new InvalidRequest("The search must be 1 to 100 characters");
    }
    const body = (await this.json(
      `${this.base}/-/v1/search?text=${encodeURIComponent(query)}&size=20`,
    )) as { objects?: { package?: Record<string, unknown> }[] };
    return (body.objects ?? []).flatMap(({ package: found }) => {
      const hit = hitOf(found);
      return hit ? [hit] : [];
    });
  }

  /**
   * The packages of a framework in the order npm gives its own popularity score (the search of the
   * registry weighted for popularity alone), with the downloads of the last week it reports. npm has
   * no list of the most popular packages as a whole, only one per keyword. The keyword is a name of
   * a framework, never anything of a project.
   */
  async popular(framework: string): Promise<PopularHit[]> {
    const body = (await this.json(
      `${this.base}/-/v1/search?text=${encodeURIComponent(`keywords:${framework}`)}&popularity=1.0&quality=0&maintenance=0&size=20`,
    )) as { objects?: { package?: Record<string, unknown>; downloads?: { weekly?: unknown } }[] };
    return (body.objects ?? []).flatMap(({ package: found, downloads }) => {
      const hit = hitOf(found);
      if (!hit) return [];
      const weekly = typeof downloads?.weekly === "number" ? downloads.weekly : null;
      return [{ ...hit, weeklyDownloads: weekly }];
    });
  }

  /**
   * The repository a package declares, from the small document of its latest version (a few KB,
   * where the whole document of a large package is tens of MB): all a logo needs.
   */
  async repositoryOf(name: string): Promise<string | null> {
    const found = (await this.json(`${this.documentUrl(packageName(name))}/latest`)) as {
      repository?: unknown;
    } | null;
    return urlOf(found?.repository);
  }

  /**
   * The address of each collaborator of a package, by name, for the picture only: it is asked of
   * the registry again at most an hour after, and never sent on to the console.
   */
  async maintainerAddresses(name: string): Promise<Map<string, string>> {
    const clean = packageName(name);
    const kept = this.addresses.get(clean);
    if (kept && Date.now() - kept.at < 3_600_000) return kept.byName;
    // Ten pictures of a page ask at once: they share one read of the document.
    const running = this.reading.get(clean);
    if (running) return running;
    const read = this.readAddresses(clean);
    this.reading.set(clean, read);
    try {
      return await read;
    } finally {
      this.reading.delete(clean);
    }
  }

  private readonly reading = new Map<string, Promise<Map<string, string>>>();

  private async readAddresses(clean: string) {
    const scanned = await this.scanned(clean, "latest");
    const byName = new Map(
      maintainersOf((scanned.fields as Packument).maintainers).flatMap(({ name: who, email }) =>
        email ? [[who, email] as const] : [],
      ),
    );
    if (this.addresses.size >= 200)
      this.addresses.delete(this.addresses.keys().next().value as string);
    this.addresses.set(clean, { at: Date.now(), byName });
    return byName;
  }

  private readonly addresses = new Map<string, { at: number; byName: Map<string, string> }>();

  /**
   * The readme of a version: the document's own, else the one of the version, else the one in its
   * archive (#1897; the registry gives none for `next`, `vite` or `prisma`). A blank one, or the
   * placeholder npm writes for a package without one, is none. Never an error: no readme is a
   * package that says it has none.
   */
  private async readmeOf(name: string, version: string, found: Version, own: unknown) {
    for (const candidate of [own, found.readme]) {
      if (typeof candidate === "string" && usableReadme(candidate)) {
        return candidate.slice(0, 200_000);
      }
    }
    const key = `${packageName(name)}@${version}`;
    const kept = this.readmes.get(key);
    if (kept && Date.now() - kept.at < 3_600_000) return kept.text;
    const text = await this.archiveReadme(found.dist?.tarball);
    if (this.readmes.size >= 50) this.readmes.delete(this.readmes.keys().next().value as string);
    this.readmes.set(key, { at: Date.now(), text });
    return text;
  }

  private readonly readmes = new Map<string, { at: number; text: string | null }>();

  /** Only an archive of the registry's own host is asked, and a failure is no readme. */
  private async archiveReadme(tarball: unknown) {
    if (typeof tarball !== "string" || !URL.canParse(tarball)) return null;
    if (new URL(tarball).origin !== new URL(this.base).origin) return null;
    try {
      const response = await this.fetched(tarball, { headers: { accept: "*/*" } }, 20_000);
      if (!response.ok || !response.body) return null;
      const text = await readmeOfTarball(response.body);
      return text !== null && usableReadme(text) ? text.slice(0, 200_000) : null;
    } catch {
      return null;
    }
  }

  async manifest(name: string, version?: string): Promise<PackageManifest> {
    const wanted = packageVersion(version);
    const clean = packageName(name);
    let scanned = await this.scanned(clean, wanted);
    // A tag resolved after the versions came in the document (npm puts them first): the document
    // is read again for the version it points to.
    if (scanned.version === undefined && scanned.resolved !== undefined && !/^\d/.test(wanted)) {
      scanned = await this.scanned(clean, scanned.resolved);
    }
    const resolved = scanned.resolved;
    const found = scanned.version as Version | undefined;
    if (!resolved || !found || typeof found !== "object") {
      throw new NotFound("This version does not exist", "no_version");
    }
    const document = scanned.fields as Packument;
    const times = document.time ?? {};
    const scripts = found.scripts ?? {};
    const installScripts = Object.fromEntries(
      INSTALL_SCRIPTS.filter((key) => typeof scripts[key] === "string").map((key) => [
        key,
        String(scripts[key]),
      ]),
    );
    return {
      name,
      version: resolved,
      description: found.description ?? document.description ?? null,
      license: licenseOf(found.license ?? document.license),
      deprecated: typeof found.deprecated === "string" ? found.deprecated : null,
      publishedAt: times[resolved] ?? null,
      createdAt: times.created ?? null,
      lastPublishedAt: lastPublishedOf(times, scanned.versionNames),
      installScripts,
      types: found.types || found.typings || found.exports ? "included" : "none",
      dependencies: found.dependencies ?? {},
      peerDependencies: found.peerDependencies ?? {},
      optionalPeers: Object.keys(found.peerDependencies ?? {}).filter(
        (peer) => found.peerDependenciesMeta?.[peer]?.optional === true,
      ),
      repository: urlOf(found.repository ?? document.repository),
      homepage: typeof found.homepage === "string" ? found.homepage : null,
      maintainers: maintainersOf(document.maintainers).map(({ name }) => ({ name })),
      readme: await this.readmeOf(name, resolved, found, document.readme),
      versions: scanned.versionNames
        .toReversed()
        .slice(0, 50)
        .map((key) => ({ version: key, publishedAt: times[key] ?? null })),
    };
  }
}

/** A readme with something in it: not blank, not what npm writes for a package that has none. */
function usableReadme(text: string) {
  return text.trim() !== "" && !/^ERROR: No README data found/i.test(text.trim());
}

/** The collaborators of a document, those that have a name; the registry says `{ name, email }`. */
function maintainersOf(found: unknown): { name: string; email: string | null }[] {
  if (!Array.isArray(found)) return [];
  return found.flatMap((entry: { name?: unknown; email?: unknown } | null) =>
    typeof entry?.name === "string"
      ? [{ name: entry.name, email: typeof entry.email === "string" ? entry.email : null }]
      : [],
  );
}

/**
 * The date of the latest publication: the newest of the versions' own dates. `modified` moves for
 * a deprecation or a new collaborator too, so it does not say when something was published.
 */
function lastPublishedOf(times: Record<string, string>, versions: readonly string[]) {
  const dates = versions.flatMap((version) => (times[version] ? [times[version]] : []));
  return dates.length === 0
    ? null
    : dates.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}

type Packument = {
  description?: string;
  license?: unknown;
  repository?: unknown;
  readme?: unknown;
  maintainers?: unknown;
  time?: Record<string, string>;
  "dist-tags"?: Record<string, string>;
  versions?: Record<string, Version>;
};

type Version = {
  description?: string;
  license?: unknown;
  deprecated?: unknown;
  scripts?: Record<string, unknown>;
  types?: unknown;
  typings?: unknown;
  exports?: unknown;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean } | undefined>;
  repository?: unknown;
  homepage?: unknown;
  readme?: unknown;
  dist?: { tarball?: unknown };
};

/** The old forms of a licence field: a string, or `{ type }`. */
function licenseOf(value: unknown) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "type" in value) {
    return typeof value.type === "string" ? value.type : null;
  }
  return null;
}

/** An https address to show, from the string or the object a manifest holds. */
function urlOf(value: unknown) {
  const raw =
    typeof value === "string"
      ? value
      : value && typeof value === "object" && "url" in value && typeof value.url === "string"
        ? value.url
        : null;
  if (!raw) return null;
  const cleaned = raw
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/\.git$/, "");
  // Only an https address is given back: a link in the console is never a script or a file.
  return cleaned.startsWith("https://") ? cleaned : null;
}
