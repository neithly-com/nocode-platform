import { escapeRegExp } from "#src/lib/reg-exp";

/**
 * The manifests of a project's monorepo that hold packages (ADR 0089): the root, each application
 * and each shared package. Read as the editor reads any file, drafts aside: a package is added to
 * the committed manifest, in one commit.
 */
const MANIFEST = /^(?:(?:apps|packages)\/[A-Za-z0-9][A-Za-z0-9._-]*\/)?package\.json$/;

/** The folder a manifest is in: `.` for the root, else `apps/<name>` or `packages/<name>`. */
export function targetOf(path: string) {
  return path === "package.json" ? "." : path.slice(0, -"/package.json".length);
}

/**
 * The manifests among the paths of a branch, the root first, then by name. A path is listed once:
 * a manifest with a draft is among the committed paths and among those of the drafts, and it would
 * be an application twice in the list, both rows opening the first.
 */
export function manifestsOf(paths: readonly string[]) {
  return [...new Set(paths)]
    .filter((path) => MANIFEST.test(path))
    .toSorted((a, b) =>
      a === "package.json" ? -1 : b === "package.json" ? 1 : a.localeCompare(b),
    );
}

export interface Dependency {
  name: string;
  range: string;
  /** In `devDependencies`. */
  dev: boolean;
}

/** The dependencies a manifest names; a text that is not a manifest names none. */
export function dependenciesOf(text: string): Dependency[] {
  try {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    const read = (key: string, dev: boolean) => {
      const block = manifest[key];
      if (typeof block !== "object" || block === null) return [];
      return Object.entries(block).flatMap(([name, range]) =>
        typeof range === "string" ? [{ name, range, dev }] : [],
      );
    };
    return [...read("dependencies", false), ...read("devDependencies", true)].toSorted((a, b) =>
      a.name.localeCompare(b.name),
    );
  } catch {
    return [];
  }
}

/** The version a range stands on, for a list: `^7.1.2` is 7.1.2, `workspace:*` is itself. */
export function versionOf(range: string) {
  return /^[\^~]?(\d[^\s]*)$/.exec(range)?.[1] ?? range;
}

export interface Importer {
  path: string;
  line: number;
}

/**
 * The files of a search for a package's name that really import it: `from "name"`, `import "name"`,
 * `import("name")`, `require("name")`, also a path under it (`name/sub`). A mention in a comment, a
 * string or a manifest is not one. Only the folder of the target is looked at: the root answers for
 * the whole project.
 */
export function importersOf(
  files: readonly { path: string; lines: readonly { line: number; text: string }[] }[],
  name: string,
  target: string,
): Importer[] {
  const way = new RegExp(
    `(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire\\s*\\(\\s*)["'\`]${escapeRegExp(name)}(?:/[^"'\`]*)?["'\`]`,
  );
  const inside = (path: string) => target === "." || path.startsWith(`${target}/`);
  return files.flatMap((file) => {
    if (!inside(file.path) || file.path.endsWith("package.json")) return [];
    const hit = file.lines.find((line) => way.test(line.text));
    return hit ? [{ path: file.path, line: hit.line }] : [];
  });
}

/** The `name` and `version` a manifest declares, for a `workspace:` range that names its package. */
export function identityOf(text: string): { name: string; version: string } | undefined {
  try {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    return typeof manifest.name === "string" && typeof manifest.version === "string"
      ? { name: manifest.name, version: manifest.version }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The default catalog of `pnpm-workspace.yaml`: `name: range` lines under a `catalog:` key, names
 * quoted or not. Read as lines, not as YAML: the console has no YAML parser, and a catalog is
 * always this flat. A named catalog (`catalogs:`) is not read: its packages show their range.
 */
export function catalogOf(text: string): Map<string, string> {
  const catalog = new Map<string, string>();
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inside = /^catalog:\s*(#.*)?$/.test(line);
      continue;
    }
    if (!inside) continue;
    const entry =
      /^\s+(?:"([^"]+)"|'([^']+)'|([^\s:'"#][^\s:]*))\s*:\s*["']?([^\s"'#]+)["']?\s*(?:#.*)?$/.exec(
        line,
      );
    if (entry) catalog.set(entry[1] ?? entry[2] ?? entry[3]!, entry[4]!);
  }
  return catalog;
}

/**
 * The versions `pnpm-lock.yaml` resolved, by importer and name: the lines of its `importers`
 * section, read as lines (the console has no YAML parser, and the section is always this flat).
 * A `link:` is a package of the repository, not a version; a peer suffix `(react@19)` is cut.
 */
export function lockOf(text: string): Map<string, string> {
  const locked = new Map<string, string>();
  let importers = false;
  let target = "";
  let section = false;
  let name = "";
  const unquoted = (key: string) => key.replace(/^(["'])(.*)\1$/, "$2");
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      importers = /^importers:\s*$/.test(line);
      continue;
    }
    if (!importers) continue;
    const key = /^( *)(\S.*?):\s*$/.exec(line);
    if (key?.[1]!.length === 2) {
      target = unquoted(key[2]!);
      section = false;
    } else if (key?.[1]!.length === 4) {
      section = /^(?:dependencies|devDependencies|optionalDependencies)$/.test(key[2]!);
    } else if (key?.[1]!.length === 6 && section) {
      name = unquoted(key[2]!);
    }
    const version = /^ {8}version:\s*(\S+)\s*$/.exec(line);
    if (version && section && name !== "") {
      const value = unquoted(version[1]!).replace(/\(.*$/, "");
      if (!value.startsWith("link:")) locked.set(`${target}\0${name}`, value);
    }
  }
  return locked;
}

/** Where a version shown in a list comes from, for its tooltip. */
export interface Origin {
  kind: "manifest" | "catalog" | "workspace" | "unknown";
  /** What was asked: the range of the manifest, or the one of the catalog behind `catalog:`. */
  range: string;
  /** The manifest that asks it. */
  file: string;
  /** Whether the lockfile has the version shown: else it is the range's own. */
  locked: boolean;
}

/** `typescript@7.0.2` or `@scope/name@1.0.0` as the lockfile writes the version of an alias. */
const NAMED_VERSION = /^((?:@[^/@]+\/)?[^/@]+)@(\S+)$/;
/** `npm:typescript@^7.0.2`, the version being optional. */
const ALIAS_SPEC = /^npm:((?:@[^/@]+\/)?[^/@]+)(?:@(.+))?$/;
/** A specification that does not name a version of the registry. */
const NOT_REGISTRY =
  /^(?:workspace:|link:|file:|portal:|git[+:]|github:|gitlab:|bitbucket:|https?:|jsr:|git@|\.{1,2}\/|~\/|\/|[\w.-]+\/[\w.-]+(?:#.*)?$)/;

/**
 * The version a dependency stands on: the one the lockfile resolved, else what is asked (a range
 * keeps its lowest version). `catalog:` is read in the catalog of the workspace, `workspace:*` in
 * the manifest of that package; what was asked stays in the tooltip.
 */
export function resolveDependency(
  dependency: Dependency,
  file: string,
  catalog: ReadonlyMap<string, string>,
  workspace: ReadonlyMap<string, string>,
  lock: ReadonlyMap<string, string>,
): { version: string; origin: Origin; registryName?: string; source?: string } {
  const { name, range } = dependency;
  const locked = lock.get(`${targetOf(file)}\0${name}`);
  if (range.startsWith("workspace:")) {
    const version = workspace.get(name);
    return {
      version: version ?? range,
      origin: { kind: version === undefined ? "unknown" : "workspace", range, file, locked: false },
      source: range,
    };
  }
  const asked = range.startsWith("catalog:")
    ? range === "catalog:" || range === "catalog:default"
      ? catalog.get(name)
      : undefined
    : range;
  // The lockfile says it for any package, a catalog or a named one included: an alias stands on
  // `typescript@7.0.2`, a package on `7.0.2`. Else the specification (`npm:typescript@^7`).
  const lockedAs = locked === undefined ? null : NAMED_VERSION.exec(locked);
  const askedAs = asked === undefined ? null : ALIAS_SPEC.exec(asked);
  const real = lockedAs?.[1] ?? askedAs?.[1];
  const registryName = real !== undefined && real !== name ? real : undefined;
  const alias = registryName === undefined ? {} : { registryName };
  // What is not in the registry (a folder, a link, a git address): its page says so, never "does
  // not exist".
  const source = asked !== undefined && NOT_REGISTRY.test(asked) ? { source: asked } : {};
  if (asked === undefined) {
    return {
      version: lockedAs?.[2] ?? locked ?? range,
      origin: { kind: "unknown", range, file, locked: locked !== undefined },
      ...alias,
    };
  }
  const wanted = askedAs ? (askedAs[2] ?? "latest") : asked;
  return {
    version: lockedAs?.[2] ?? locked ?? versionOf(wanted),
    origin: {
      kind: range.startsWith("catalog:") ? "catalog" : "manifest",
      range: wanted,
      file,
      locked: locked !== undefined,
    },
    ...alias,
    ...source,
  };
}
