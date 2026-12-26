import { buildDecisions } from "@repo/schemas/builds";
import { parse as parseYaml } from "yaml";

import { InvalidRequest, repoPath } from "#src/names";
import { packageName, packageVersion } from "#src/packages/package-rules";

/** What a change of the packages of a project asks (ADR 0089), checked before any command runs. */
export type PackagesInput = {
  branch: string;
  action: "add" | "update" | "remove";
  name: string;
  /** The name the manifest gives it when it is an alias: `name` is then the registry's. */
  alias?: string | undefined;
  version?: string | undefined;
  /**
   * Where the package goes: an application or a shared package of the monorepo, or `.` for its
   * root.
   */
  target: string;
  /** In `devDependencies`, as the root's tools are. */
  dev?: boolean | undefined;
  /** The packages whose install script an admin allows: all others with a script stay blocked. */
  allowScripts?: string[] | undefined;
};

/** A change as the commands see it: every field checked, none of it reaching a shell. */
export type PackagesChange = {
  action: PackagesInput["action"];
  name: string;
  /** The alias of the manifest, kept by an update and the one a removal names. */
  alias: string | undefined;
  version: string;
  target: string;
  dev: boolean;
  allowScripts: string[];
};

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/** The value with its object keys sorted, so that two texts of one document compare equal. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([x], [y]) => x.localeCompare(y))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

function objectOf(text: string, parse: (text: string) => unknown) {
  try {
    const parsed = parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether two texts of a package.json are the same manifest: every field, scripts and the rest
 * included, so that a hand edit is never taken for a change that came back. Only a dependency field
 * with nothing in it is read as missing (pnpm leaves `"dependencies": {}` once the last package is
 * removed). Text that is not a JSON object is never the same.
 */
export function sameManifest(a: string, b: string) {
  const [left, right] = [objectOf(a, JSON.parse), objectOf(b, JSON.parse)];
  if (left === undefined || right === undefined) return false;
  const bare = (manifest: Record<string, unknown>) => {
    const kept = { ...manifest };
    for (const field of DEPENDENCY_FIELDS) {
      const value = kept[field];
      if (value !== null && typeof value === "object" && Object.keys(value).length === 0) {
        delete kept[field];
      }
    }
    return JSON.stringify(canonical(kept));
  };
  return bare(left) === bare(right);
}

/**
 * Whether two texts of a pnpm-workspace.yaml are the same, apart from what the tool writes for the
 * packages (the decisions on install scripts, which pnpm drops once a package is gone). A missing
 * file is an empty one.
 */
export function sameWorkspace(a: string | null, b: string | null) {
  const read = (text: string | null) => {
    if (text === null || text.trim() === "") return {};
    const found = objectOf(text, (source) => parseYaml(source) as unknown);
    if (found === undefined) return undefined;
    const kept = { ...found };
    delete kept.permissions;
    delete kept.allowBuilds;
    return kept;
  };
  const [left, right] = [read(a), read(b)];
  if (left === undefined || right === undefined) return false;
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

export function packagesChange(input: PackagesInput): PackagesChange {
  const target = input.target === "." ? "." : repoPath(input.target);
  if (target !== "." && !/^(apps|packages)\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(target)) {
    throw new InvalidRequest("A package goes in an application, a shared package or the root");
  }
  return {
    action: input.action,
    name: packageName(input.name),
    alias: input.alias === undefined ? undefined : packageName(input.alias),
    version: packageVersion(input.version),
    target,
    dev: input.dev ?? false,
    allowScripts: (input.allowScripts ?? []).map(packageName),
  };
}

/**
 * The arguments of the pnpm command that changes the manifests and the lockfile and installs
 * nothing: no script of any package runs. The registry is given on the command line, which wins
 * over the `.npmrc` of the repository.
 */
export function pnpmArguments(change: PackagesChange, registry: string) {
  const where = change.target === "." ? ["--workspace-root"] : ["--filter", `./${change.target}`];
  // A `.pnpmfile.cjs` of the branch is code: it does not run here.
  const common = [
    "--lockfile-only",
    "--ignore-scripts",
    "--ignore-pnpmfile",
    "--registry",
    registry,
  ];
  // An alias is changed under its own name, and keeps standing for the real package: pnpm writes
  // `"alias": "npm:name@version"` for `alias@npm:name@version`.
  if (change.action === "remove") {
    return ["remove", change.alias ?? change.name, ...where, ...common];
  }
  return [
    "add",
    change.alias === undefined
      ? `${change.name}@${change.version}`
      : `${change.alias}@npm:${change.name}@${change.version}`,
    // The version that was checked is the version written, never a range that moves.
    "--save-exact",
    ...(change.dev ? ["--save-dev"] : []),
    ...where,
    ...common,
  ];
}

/** The manifest a change writes, beside the lockfile and the decisions on scripts. */
export function manifestOf(change: PackagesChange) {
  return change.target === "." ? "package.json" : `${change.target}/package.json`;
}

/** What a commit of a change may hold: nothing else of the branch. */
export function packagePaths(change: PackagesChange) {
  return [manifestOf(change), "pnpm-lock.yaml", "pnpm-workspace.yaml"];
}

/** The packages a lockfile holds, once each, by name and version: its `packages:` section. */
export function lockedPackages(lockfile: string) {
  const found = new Map<string, { name: string; version: string }>();
  let inPackages = false;
  for (const line of lockfile.split("\n")) {
    if (/^\S/.test(line)) inPackages = line.startsWith("packages:");
    if (!inPackages) continue;
    const match = /^ {2}'?((?:@[^/@\s']+\/)?[^@\s']+)@(\d[^:(\s']*)(?:\([^:]*)?'?:\s*$/.exec(line);
    if (match?.[1] && match[2]) {
      found.set(`${match[1]}@${match[2]}`, { name: match[1], version: match[2] });
    }
  }
  return [...found.values()];
}

/**
 * The packages `pnpm-workspace.yaml` already decides on, whichever the decision (read as YAML, so
 * any form of it counts: `permissions` or `allowBuilds`, in a block or in flow style).
 */
export function decidedPackages(workspace: string) {
  return new Set(buildDecisions(workspace)?.keys());
}

/** The packages it blocks: an admin may allow one of them later. */
export function blockedPackages(workspace: string) {
  const blocked = new Set<string>();
  for (const [name, allowed] of buildDecisions(workspace) ?? []) if (!allowed) blocked.add(name);
  return blocked;
}

/**
 * The arguments of `pnpm approve-builds` for the packages with an install script that no decision
 * covers: blocked (`!name`) unless an admin allowed it in this change. A package blocked by an
 * earlier change is decided again when an admin allows it now, and only then.
 */
export function scriptDecisions(
  withScripts: string[],
  decided: Set<string>,
  allowed: string[],
  blocked: Set<string> = new Set(),
) {
  const names = [...new Set(withScripts)].filter(
    (name) => !decided.has(name) || (allowed.includes(name) && blocked.has(name)),
  );
  return names.map((name) => (allowed.includes(name) ? name : `!${name}`));
}

/**
 * The packages `pnpm-workspace.yaml` decides on that the lockfile no longer holds: what a removal
 * leaves behind. The `*` of the older spelling that allows everything is not a package.
 */
export function staleDecisions(workspace: string, lockfile: string) {
  const held = new Set(lockedPackages(lockfile).map((entry) => entry.name));
  return new Set([...decidedPackages(workspace)].filter((name) => name !== "*" && !held.has(name)));
}
