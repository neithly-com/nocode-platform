import { isExclusive } from "./capabilities";
import { type Extension, keyOf, toolAccepts, toolEngine } from "./extension";
import type { Lock, LockedExtension } from "./lock";
import { compareVersions, parseRange, parseVersion, versionInRange } from "./versions";

/**
 * How extensions depend on each other and refuse each other (ADR 0091). Pure: what the registry
 * and the instance know comes through a `Catalog`, what a project holds through its lock. The same
 * calculation serves the console, the MCP, the merge check and `extension check`.
 */

/** The longest chain of requirements: an extension, what it needs, what that needs. */
export const MAX_DEPTH = 2;
/** The most extensions one install may bring, the one asked for included. */
export const MAX_EXTENSIONS = 20;

type Reason = { en: string; fr: string };

/** How an extension says it knows the others, from a manifest or from the copy in a lock. */
export type Relations = {
  id: string;
  key: string;
  version: string;
  provides: readonly string[];
  requires: readonly ({ extension: string; range?: string | undefined } | { capability: string })[];
  conflicts: readonly (
    | { extension: string; range?: string | undefined; reason: Reason }
    | { capability: string; reason: Reason }
  )[];
  integrates: readonly { extension: string; range?: string | undefined }[];
};

/** The key of an extension named by its id (`owner/name`): its owner, then its name. */
export const keyOfId = (id: string) => keyOf(id.split("/")[0]!, id);

export function relationsOfManifest(extension: Extension): Relations {
  return {
    id: extension.id,
    key: keyOfId(extension.id),
    version: extension.version,
    provides: extension.provides ?? [],
    requires: extension.requires ?? [],
    conflicts: extension.conflicts ?? [],
    integrates: extension.integrates ?? [],
  };
}

export function relationsOfLocked(key: string, locked: LockedExtension): Relations {
  return {
    id: locked.id,
    key,
    version: locked.version,
    provides: locked.provides ?? [],
    requires: locked.requires ?? [],
    conflicts: locked.conflicts ?? [],
    integrates: locked.integrates ?? [],
  };
}

/** One release of an extension that the registry or the instance knows. */
export type Candidate = { extension: Extension; verified: boolean; revoked: boolean };

export type Catalog = {
  /** The releases of an extension, newest first. */
  versionsOf(id: string): readonly Candidate[];
  /** The extensions that give a capability, by id. */
  providersOf(capability: string): readonly string[];
  /** Whether the registry has verified this extension: an installed one is judged as it is today. */
  isVerified(id: string): boolean;
};

export type StepAction = "add" | "update" | "keep";

export type ResolvedStep = {
  id: string;
  key: string;
  version: string;
  action: StepAction;
  /** Asked for by the person, or brought by an extension that needs it. */
  reason: "chosen" | "dependency";
  /** The extensions (keys) that need it, in this install or already in the project. */
  requiredBy: string[];
  /**
   * The extensions (keys) of the set whose new version this one is updated for: it was in the
   * project, and its release in the project asks for a version of those that is going away.
   */
  follows: string[];
  /** The manifest to install; absent for a step that keeps what the project has. */
  extension?: Extension;
  verified: boolean;
};

/** A capability that several extensions give: the person chooses, the tool never does. */
export type Choice = {
  capability: string;
  options: { id: string; version: string; verified: boolean; installed: boolean }[];
};

export type DeclaredConflict = {
  by: string;
  against: string;
  reason: Reason;
  /** Only an extension nobody verified can be set aside by the person, in the console. */
  overridable: boolean;
};

/** A capability that an extension of the project gives already: shown as "already there". */
export type Satisfied = { capability: string; by: string; version: string; asked: string };

export type Adaptation = { extension: string; to: string; range?: string; active: boolean };

export type Resolution = {
  /** Dependencies first, the extension asked for last. */
  steps: ResolvedStep[];
  choices: Choice[];
  conflicts: DeclaredConflict[];
  adaptations: Adaptation[];
  satisfied: Satisfied[];
  problems: string[];
  warnings: string[];
};

export type ResolveInput = {
  root: Extension;
  lock: Lock;
  catalog: Catalog;
  /** The version of the tool, `v2026.12.27`; none for a build from the source. */
  toolVersion: string | null | undefined;
  /** The applications it is added to: every extension of the set must be for their kinds. */
  apps: readonly { folder: string; kind: string }[];
  /** The extension chosen for a capability, by capability. */
  use?: Record<string, string>;
  /** The person read the reasons of the conflicts an unverified author declared, and goes on. */
  allowDeclared?: boolean;
};

type Node = {
  key: string;
  id: string;
  /** The version in the project, when it is there. */
  installed?: LockedExtension;
  /** The version to write: the manifest of a release, absent while the project's own is kept. */
  extension?: Extension;
  reason: "chosen" | "dependency";
  requiredBy: Set<string>;
  needs: Set<string>;
  settled: boolean;
  expanded: boolean;
  dead: boolean;
};

const nameOf = (key: string) => key.replace("--", "/");

/** The newest release of `id` this tool can take that gives `capability`, when asked. */
function pickRelease(
  catalog: Catalog,
  id: string,
  toolVersion: string | null | undefined,
  ranges: readonly string[],
  needs: ReadonlySet<string>,
  atLeast: string | undefined,
) {
  const floor = atLeast === undefined ? undefined : parseVersion(atLeast);
  return catalog.versionsOf(id).find((candidate) => {
    if (candidate.revoked) return false;
    if (!toolAccepts(toolEngine(candidate.extension.engines), toolVersion)) return false;
    const version = parseVersion(candidate.extension.version);
    if (!version) return false;
    // The tool never takes an extension back to an older version.
    if (floor && compareVersions(version, floor) < 0) return false;
    if (!ranges.every((range) => versionInRange(candidate.extension.version, range))) return false;
    return [...needs].every((capability) =>
      ((candidate.extension.provides ?? []) as readonly string[]).includes(capability),
    );
  });
}

/**
 * The extensions an install of `root` brings, in the order they are written, or why it cannot be
 * done and what the person has to choose. Nothing is read from the network here: the caller gave
 * the catalog.
 */
export function resolveInstall(input: ResolveInput): Resolution {
  const { root, lock, catalog, toolVersion, apps } = input;
  const problems: string[] = [];
  const warnings: string[] = [];
  const choices: Choice[] = [];
  const satisfied: Satisfied[] = [];
  const nodes = new Map<string, Node>();
  const ranges = new Map<string, Set<string>>();
  const rootKey = keyOfId(root.id);
  const use = input.use ?? {};

  const addNode = (id: string, reason: Node["reason"], by: string) => {
    const key = keyOfId(id);
    let node = nodes.get(key);
    if (!node) {
      node = {
        key,
        id,
        ...(lock.extensions[key] ? { installed: lock.extensions[key] } : {}),
        reason,
        requiredBy: new Set(),
        needs: new Set(),
        settled: false,
        expanded: false,
        dead: false,
      };
      nodes.set(key, node);
    }
    if (by !== key) node.requiredBy.add(by);
    return node;
  };

  const rootNode = addNode(root.id, "chosen", rootKey);
  rootNode.extension = root;
  rootNode.settled = true;

  const relationsOf = (node: Node) =>
    node.extension
      ? relationsOfManifest(node.extension)
      : node.installed
        ? relationsOfLocked(node.key, node.installed)
        : undefined;

  /** What gives `capability` among the extensions of the set and of the project, by key. */
  const givers = (capability: string) => {
    const found = new Set<string>();
    for (const node of nodes.values()) {
      if (node.dead) continue;
      if ((relationsOf(node)?.provides as readonly string[] | undefined)?.includes(capability))
        found.add(node.key);
    }
    for (const [key, locked] of Object.entries(lock.extensions)) {
      const node = nodes.get(key);
      // A locked extension replaced by a release in this install is judged by that release.
      if (node?.extension) continue;
      if ((locked.provides ?? []).includes(capability)) found.add(key);
    }
    return found;
  };

  const expand = (node: Node) => {
    const relations = relationsOf(node);
    if (!relations) return;
    for (const requirement of relations.requires) {
      if ("extension" in requirement) {
        const needed = addNode(requirement.extension, "dependency", node.key);
        if (requirement.range !== undefined) {
          const set = ranges.get(needed.key) ?? new Set<string>();
          set.add(requirement.range);
          ranges.set(needed.key, set);
        }
        continue;
      }
      const { capability } = requirement;
      const giving = [...givers(capability)];
      if (giving.length > 0) {
        for (const by of giving) {
          const there = nodes.get(by)?.extension?.version ?? lock.extensions[by]?.version;
          if (
            there !== undefined &&
            !satisfied.some((each) => each.capability === capability && each.by === by)
          ) {
            satisfied.push({ capability, by, version: there, asked: node.key });
          }
        }
        continue;
      }
      const chosen = use[capability];
      if (chosen !== undefined) {
        const giver = addNode(chosen, "dependency", node.key);
        giver.needs.add(capability);
        continue;
      }
      if (!choices.some((choice) => choice.capability === capability)) {
        const ids = new Set<string>(catalog.providersOf(capability));
        // An extension of the project that predates the capability is offered too, to be updated:
        // the catalog names it as a giver once a release of it says `provides`.
        const options = [...ids].flatMap((id) => {
          const release = pickRelease(
            catalog,
            id,
            toolVersion,
            [],
            new Set([capability]),
            lock.extensions[keyOfId(id)]?.version,
          );
          return release
            ? [
                {
                  id,
                  version: release.extension.version,
                  verified: release.verified,
                  installed: keyOfId(id) in lock.extensions,
                },
              ]
            : [];
        });
        options.sort((a, b) => Number(b.verified) - Number(a.verified));
        if (options.length === 0) {
          problems.push(
            `${root.name} needs ${capability}, and no extension of the registry gives it`,
          );
        } else choices.push({ capability, options });
      }
    }
  };

  const settle = (node: Node) => {
    const asked = [...(ranges.get(node.key) ?? [])];
    const installed = node.installed;
    const installedGives = (capability: string) => (installed?.provides ?? []).includes(capability);
    const keeps =
      installed !== undefined &&
      asked.every((range) => versionInRange(installed.version, range)) &&
      [...node.needs].every(installedGives);
    if (keeps) {
      delete node.extension;
      node.settled = true;
      return;
    }
    const release = pickRelease(
      catalog,
      node.id,
      toolVersion,
      asked,
      node.needs,
      installed?.version,
    );
    if (!release) {
      node.dead = true;
      const wanted = [...asked, ...node.needs];
      problems.push(
        installed
          ? `${nameOf(node.key)} ${installed.version} is in the project, and ${wanted.join(", ")} is asked: no release this tool takes goes that way, and it never goes back to an older one`
          : `No release of ${node.id} that this version of the tool takes is ${wanted.length > 0 ? wanted.join(", ") : "listed"}`,
      );
      return;
    }
    node.extension = release.extension;
    node.settled = true;
    node.expanded = false;
  };

  const settledAgainst = (node: Node) => {
    const version = node.extension?.version ?? node.installed?.version;
    if (version === undefined) return false;
    const gives = new Set(relationsOf(node)?.provides ?? []);
    return (
      [...(ranges.get(node.key) ?? [])].every((range) => versionInRange(version, range)) &&
      [...node.needs].every((capability) => gives.has(capability))
    );
  };

  // The ranges asked later may break what was settled before: go round until nothing moves.
  const settleAll = () => {
    for (let round = 0; round < 50; round++) {
      let moved = false;
      for (const node of nodes.values()) {
        if (node.dead) continue;
        if (!node.settled || (node.key !== rootKey && !settledAgainst(node))) {
          if (node.key === rootKey) continue;
          settle(node);
          moved = true;
        }
        if (!node.dead && node.settled && !node.expanded) {
          node.expanded = true;
          expand(node);
          moved = true;
        }
      }
      if (nodes.size > MAX_EXTENSIONS) {
        problems.push(`${root.name} would bring more than ${MAX_EXTENSIONS} extensions`);
        break;
      }
      if (!moved) break;
    }
  };
  settleAll();

  // An extension of the project that needs a version going away is updated with it, when a
  // release of it accepts the new one: the person is not left with a project that contradicts
  // itself (ADR 0091). When none does, nothing is written and the problem says so.
  const followed = new Map<string, string[]>();
  for (let again = 0; again < MAX_EXTENSIONS; again++) {
    const moved = [...nodes.values()].filter(
      (node) => !node.dead && node.extension !== undefined && node.installed !== undefined,
    );
    let added = false;
    for (const [key, locked] of Object.entries(lock.extensions)) {
      if (nodes.has(key)) continue;
      const broken = (locked.requires ?? []).flatMap((requirement) => {
        if ("capability" in requirement) {
          // What gave it is going away, and nothing else gives it.
          if (givers(requirement.capability).size > 0) return [];
          return moved.filter((each) =>
            (each.installed?.provides ?? []).includes(requirement.capability),
          );
        }
        if (requirement.range === undefined) return [];
        const node = moved.find((each) => each.key === keyOfId(requirement.extension));
        return node?.extension && !versionInRange(node.extension.version, requirement.range)
          ? [node]
          : [];
      });
      if (broken.length === 0) continue;
      const release = catalog.versionsOf(locked.id).find((candidate) => {
        if (candidate.revoked) return false;
        if (!toolAccepts(toolEngine(candidate.extension.engines), toolVersion)) return false;
        const version = parseVersion(candidate.extension.version);
        const floor = parseVersion(locked.version);
        if (!version || (floor && compareVersions(version, floor) < 0)) return false;
        return (candidate.extension.requires ?? []).every((requirement) => {
          if ("capability" in requirement) return givers(requirement.capability).size > 0;
          if (requirement.range === undefined) return true;
          const node = nodes.get(keyOfId(requirement.extension));
          const version = node?.extension?.version ?? node?.installed?.version;
          return version === undefined || versionInRange(version, requirement.range);
        });
      });
      if (!release) {
        problems.push(
          `${nameOf(key)} ${locked.version} is in the project and needs ${broken.map((node) => nameOf(node.key)).join(", ")} in a version that is going away: no release of ${nameOf(key)} accepts the new one yet, so nothing is written`,
        );
        continue;
      }
      const node = addNode(locked.id, "dependency", key);
      node.requiredBy.clear();
      node.extension = release.extension;
      node.settled = true;
      followed.set(
        key,
        broken.map((each) => each.key),
      );
      added = true;
    }
    if (!added) break;
    settleAll();
  }

  // The graph of what is needed: no cycle, and no chain longer than the limit.
  const edges = (node: Node) => {
    const relations = relationsOf(node);
    const out: string[] = [];
    for (const requirement of relations?.requires ?? []) {
      if ("extension" in requirement) out.push(keyOfId(requirement.extension));
      else for (const giver of givers(requirement.capability)) out.push(giver);
    }
    for (const [capability, id] of Object.entries(use)) {
      if (
        relations?.requires.some((each) => "capability" in each && each.capability === capability)
      ) {
        out.push(keyOfId(id));
      }
    }
    return [...new Set(out)].filter((key) => key !== node.key);
  };
  const depth = new Map<string, number>();
  const visiting: string[] = [];
  let cyclic = false;
  const walk = (key: string): number => {
    const known = depth.get(key);
    if (known !== undefined) return known;
    const node = nodes.get(key);
    if (!node) return 0;
    if (visiting.includes(key)) {
      cyclic = true;
      const loop = [...visiting.slice(visiting.indexOf(key)), key].map(nameOf).join(" → ");
      problems.push(`These extensions need each other: ${loop}`);
      return 0;
    }
    visiting.push(key);
    let longest = 0;
    for (const next of edges(node)) longest = Math.max(longest, 1 + walk(next));
    visiting.pop();
    depth.set(key, longest);
    return longest;
  };
  if (problems.length === 0 && choices.length === 0) {
    const longest = walk(rootKey);
    if (!cyclic && longest > MAX_DEPTH) {
      problems.push(
        `${root.name} needs a chain of ${longest} extensions: at most ${MAX_DEPTH} are allowed`,
      );
    }
  }

  // Each extension must be for the applications it goes to.
  for (const node of nodes.values()) {
    if (node.dead || !node.extension) continue;
    for (const app of apps) {
      if (!(node.extension.targets ?? []).includes(app.kind)) {
        problems.push(
          `${node.extension.name} is for ${(node.extension.targets ?? []).join(", ") || "no application"}: apps/${app.folder} is a ${app.kind} application`,
        );
      }
    }
  }

  // A verified extension never needs one nobody verified: it would lend it its badge.
  for (const node of nodes.values()) {
    if (node.dead || !node.extension || !catalog.isVerified(node.id)) continue;
    for (const key of edges(node)) {
      const needed = nodes.get(key);
      if (needed && !catalog.isVerified(needed.id)) {
        problems.push(
          `${node.extension.name} is verified and needs ${needed.id}, which is not: a verified extension needs verified ones only`,
        );
      }
    }
  }

  const final = new Map<string, Relations>();
  for (const [key, locked] of Object.entries(lock.extensions)) {
    final.set(key, relationsOfLocked(key, locked));
  }
  for (const node of nodes.values()) {
    if (node.dead) continue;
    const relations = relationsOf(node);
    if (relations) final.set(node.key, relations);
  }
  const changed = new Set(
    [...nodes.values()].filter((node) => node.extension !== undefined).map((node) => node.key),
  );
  const { conflicts, problems: conflictProblems } = declaredConflicts(
    final,
    catalog,
    input.allowDeclared === true,
    changed,
    warnings,
  );
  problems.push(...conflictProblems);

  // An exclusive capability given twice to one application.
  for (const capability of new Set([...final.values()].flatMap((each) => each.provides))) {
    if (!isExclusive(capability)) continue;
    const giving = [...final.values()].filter((each) => each.provides.includes(capability));
    if (giving.length > 1 && giving.some((each) => changed.has(each.key))) {
      problems.push(
        `${giving.map((each) => nameOf(each.key)).join(", ")} give ${capability}, which one extension at most may give`,
      );
    }
  }

  const adaptations = adaptationsOf(final);
  const steps = orderedSteps(nodes, followed, rootKey, edges, catalog);
  return {
    steps,
    choices,
    conflicts,
    adaptations,
    satisfied,
    problems: [...new Set(problems)],
    warnings,
  };
}

function orderedSteps(
  nodes: Map<string, Node>,
  followed: ReadonlyMap<string, readonly string[]>,
  rootKey: string,
  edges: (node: Node) => string[],
  catalog: Catalog,
): ResolvedStep[] {
  const out: ResolvedStep[] = [];
  const done = new Set<string>();
  const visit = (key: string) => {
    if (done.has(key)) return;
    done.add(key);
    const node = nodes.get(key);
    if (!node || node.dead) return;
    for (const next of edges(node)) visit(next);
    const version = node.extension?.version ?? node.installed?.version;
    if (version === undefined) return;
    const action: StepAction = !node.installed
      ? "add"
      : node.extension && node.extension.version !== node.installed.version
        ? "update"
        : node.extension && key === rootKey
          ? "update"
          : "keep";
    out.push({
      id: node.id,
      key,
      version,
      action,
      reason: key === rootKey ? "chosen" : (node.installed?.reason ?? node.reason),
      requiredBy: [...node.requiredBy].filter((by) => by !== key),
      follows: [...(followed.get(key) ?? [])],
      ...(node.extension ? { extension: node.extension } : {}),
      verified: catalog.isVerified(node.id),
    });
  };
  visit(rootKey);
  for (const key of nodes.keys()) visit(key);
  return out;
}

/** What an extension of the set declares it cannot live with, found in the set and the project. */
function declaredConflicts(
  final: ReadonlyMap<string, Relations>,
  catalog: Catalog,
  allowed: boolean,
  changed: ReadonlySet<string>,
  warnings: string[],
) {
  const conflicts: DeclaredConflict[] = [];
  const problems: string[] = [];
  for (const declaring of final.values()) {
    for (const conflict of declaring.conflicts) {
      for (const other of final.values()) {
        if (other.key === declaring.key) continue;
        const hit =
          "extension" in conflict
            ? other.id === conflict.extension &&
              (conflict.range === undefined || versionInRange(other.version, conflict.range))
            : other.provides.includes(conflict.capability);
        if (!hit) continue;
        // Two extensions that were in the project already are not news of this install.
        if (!changed.has(declaring.key) && !changed.has(other.key)) {
          warnings.push(
            `${nameOf(declaring.key)} says it cannot live with ${nameOf(other.key)}: ${conflict.reason.en}`,
          );
          continue;
        }
        const overridable = !catalog.isVerified(declaring.id);
        conflicts.push({
          by: declaring.key,
          against: other.key,
          reason: conflict.reason,
          overridable,
        });
        if (!(allowed && overridable)) {
          problems.push(
            `${nameOf(declaring.key)} cannot live with ${nameOf(other.key)}: ${conflict.reason.en}`,
          );
        }
      }
    }
  }
  return { conflicts, problems };
}

/** The extensions that adapt to another one of the set or the project, and whether it is there. */
function adaptationsOf(final: ReadonlyMap<string, Relations>): Adaptation[] {
  const out: Adaptation[] = [];
  for (const relations of final.values()) {
    for (const link of relations.integrates) {
      const there = final.get(keyOfId(link.extension));
      const active =
        there !== undefined &&
        (link.range === undefined || versionInRange(there.version, link.range));
      out.push({
        extension: relations.key,
        to: keyOfId(link.extension),
        ...(link.range === undefined ? {} : { range: link.range }),
        active,
      });
    }
  }
  return out;
}

/**
 * What a lock cannot satisfy of what its extensions require, as data rather than sentences (ADR
 * 0091): who is broken, and what it lacks, by extension or by capability. Only the requirements
 * that a missing extension or capability breaks: what the merge dialog offers to settle.
 */
export function lockBreaks(lock: Lock) {
  const all = new Map(
    Object.entries(lock.extensions).map(([key, locked]) => [key, relationsOfLocked(key, locked)]),
  );
  const breaks: {
    broken: string;
    lacks: { extension: string } | { capability: string };
  }[] = [];
  for (const relations of all.values()) {
    for (const requirement of relations.requires) {
      if ("extension" in requirement) {
        if (!all.has(keyOfId(requirement.extension))) {
          breaks.push({ broken: relations.key, lacks: { extension: requirement.extension } });
        }
      } else if (
        ![...all.values()].some((each) => each.provides.includes(requirement.capability))
      ) {
        breaks.push({ broken: relations.key, lacks: { capability: requirement.capability } });
      }
    }
  }
  return breaks;
}

/**
 * What is wrong with the extensions of a lock as a whole, from the copies it keeps: a request no
 * extension answers, a version outside the range asked, two that refuse each other, a cycle. The
 * merge of two branches that were each right alone is caught here.
 */
export function lockProblems(lock: Lock, options: { conflicts?: boolean } = {}): string[] {
  const problems: string[] = [];
  const all = new Map(
    Object.entries(lock.extensions).map(([key, locked]) => [key, relationsOfLocked(key, locked)]),
  );
  for (const relations of all.values()) {
    for (const requirement of relations.requires) {
      if ("extension" in requirement) {
        const needed = all.get(keyOfId(requirement.extension));
        if (!needed) {
          problems.push(
            `${nameOf(relations.key)} needs ${requirement.extension}, which is not in the project`,
          );
        } else if (
          requirement.range !== undefined &&
          !versionInRange(needed.version, requirement.range)
        ) {
          problems.push(
            `${nameOf(relations.key)} needs ${requirement.extension} ${requirement.range}, and the project has ${needed.version}`,
          );
        }
      } else if (
        ![...all.values()].some((each) => each.provides.includes(requirement.capability))
      ) {
        problems.push(
          `${nameOf(relations.key)} needs ${requirement.capability}, which no extension of the project gives`,
        );
      }
    }
    for (const conflict of options.conflicts === false ? [] : relations.conflicts) {
      for (const other of all.values()) {
        if (other.key === relations.key) continue;
        const hit =
          "extension" in conflict
            ? other.id === conflict.extension &&
              (conflict.range === undefined || versionInRange(other.version, conflict.range))
            : other.provides.includes(conflict.capability);
        if (hit) {
          problems.push(
            `${nameOf(relations.key)} cannot live with ${nameOf(other.key)}: ${conflict.reason.en}`,
          );
        }
      }
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (key: string) => {
    if (state.get(key) === "done") return;
    if (state.get(key) === "visiting") {
      const loop = [...stack.slice(stack.indexOf(key)), key].map(nameOf).join(" → ");
      problems.push(`These extensions need each other: ${loop}`);
      return;
    }
    state.set(key, "visiting");
    stack.push(key);
    for (const requirement of all.get(key)?.requires ?? []) {
      if ("extension" in requirement) {
        const next = keyOfId(requirement.extension);
        if (all.has(next)) visit(next);
      }
    }
    stack.pop();
    state.set(key, "done");
  };
  for (const key of all.keys()) visit(key);
  return [...new Set(problems)];
}

/**
 * The extensions of the lock that would be left without what they need if `key` went: those that
 * ask for it, and those that ask for a capability it alone gives.
 */
export function dependantsOf(lock: Lock, key: string): string[] {
  const locked = lock.extensions[key];
  if (!locked) return [];
  const mine = new Set(locked.provides ?? []);
  const found: string[] = [];
  for (const [other, entry] of Object.entries(lock.extensions)) {
    if (other === key) continue;
    for (const requirement of entry.requires ?? []) {
      if ("extension" in requirement) {
        if (keyOfId(requirement.extension) === key) found.push(other);
      } else if (mine.has(requirement.capability)) {
        const another = Object.entries(lock.extensions).some(
          ([candidate, each]) =>
            candidate !== key &&
            candidate !== other &&
            (each.provides ?? []).includes(requirement.capability),
        );
        if (!another) found.push(other);
      }
    }
  }
  return [...new Set(found)];
}

/**
 * What a removal takes with it, in the order to remove them: the extensions that need it, and
 * those that need them, first; the extension asked for last.
 */
export function removalSet(lock: Lock, key: string): string[] {
  const set = [key];
  for (;;) {
    const more = dependantsOfSet(lock, set).filter((each) => !set.includes(each));
    if (more.length === 0) break;
    set.push(...more);
  }
  return set.toReversed();
}

function dependantsOfSet(lock: Lock, gone: readonly string[]) {
  const left = structuredClone(lock);
  for (const key of gone) delete left.extensions[key];
  const found = new Set<string>();
  for (const key of gone) {
    const removed = lock.extensions[key]!;
    for (const [other, entry] of Object.entries(left.extensions)) {
      for (const requirement of entry.requires ?? []) {
        if ("extension" in requirement) {
          if (keyOfId(requirement.extension) === key) found.add(other);
        } else if ((removed.provides ?? []).includes(requirement.capability)) {
          const still = Object.values(left.extensions).some((each) =>
            (each.provides ?? []).includes(requirement.capability),
          );
          if (!still) found.add(other);
        }
      }
    }
  }
  return [...found];
}

/** The range of versions a requirement names, readable: for the messages and the console. */
export function describeRange(range: string | undefined) {
  if (range === undefined) return "any version";
  return parseRange(range) ? range : `an unreadable range (${range})`;
}
