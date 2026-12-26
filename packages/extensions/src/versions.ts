/**
 * The versions of the extensions and the ranges that ask for them (ADR 0091). A small part of
 * SemVer, on purpose: an exact version, `^`, `~` and comparators joined by spaces. No `||`, no
 * tag such as `latest`, no wildcard: the resolver stays short, and a range is read in one glance.
 */

export type Version = { major: number; minor: number; patch: number; pre: string | null };

const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
/** A version a range names, which may leave out its minor and patch: `^1.2`, `~1`. */
const PARTIAL = /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:\.(0|[1-9]\d*))?$/;

export function parseVersion(text: string): Version | undefined {
  const found = VERSION.exec(text);
  if (!found) return undefined;
  return {
    major: Number(found[1]),
    minor: Number(found[2]),
    patch: Number(found[3]),
    pre: found[4] ?? null,
  };
}

/** Negative when `a` is older than `b`; a pre-release is older than its release. */
export function compareVersions(a: Version, b: Version) {
  for (const part of ["major", "minor", "patch"] as const) {
    if (a[part] !== b[part]) return a[part] - b[part];
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  // Identifiers go one by one, numbers as numbers (`beta.2` before `beta.10`), as SemVer says.
  const left = a.pre.split(".");
  const right = b.pre.split(".");
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const x = left[index];
    const y = right[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const numbers = /^\d+$/.test(x) && /^\d+$/.test(y);
    if (numbers) return Number(x) - Number(y);
    if (/^\d+$/.test(x)) return -1;
    if (/^\d+$/.test(y)) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

type Comparator = { op: ">=" | ">" | "<=" | "<" | "="; version: Version };
export type Range = { comparators: Comparator[]; text: string; exact: boolean };

const MAX_RANGE_LENGTH = 60;

/** The bounds `^` and `~` stand for. */
function bounds(sign: "^" | "~", partial: RegExpExecArray): Comparator[] | undefined {
  const major = Number(partial[1]);
  const minor = partial[2] === undefined ? undefined : Number(partial[2]);
  const patch = partial[3] === undefined ? undefined : Number(partial[3]);
  const low: Version = { major, minor: minor ?? 0, patch: patch ?? 0, pre: null };
  let high: Version;
  if (sign === "~") {
    high =
      minor === undefined
        ? { major: major + 1, minor: 0, patch: 0, pre: null }
        : { major, minor: minor + 1, patch: 0, pre: null };
  } else if (major > 0 || minor === undefined) {
    high = { major: major + 1, minor: 0, patch: 0, pre: null };
  } else if (minor > 0 || patch === undefined) {
    high = { major, minor: minor + 1, patch: 0, pre: null };
  } else {
    high = { major, minor, patch: patch + 1, pre: null };
  }
  return [
    { op: ">=", version: low },
    { op: "<", version: high },
  ];
}

/** Reads a range, or says nothing when it is not one this tool knows. */
export function parseRange(text: string): Range | undefined {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > MAX_RANGE_LENGTH) return undefined;
  const comparators: Comparator[] = [];
  let exact = false;
  const words = trimmed.split(/\s+/);
  for (const word of words) {
    const sign = /^(\^|~)(.+)$/.exec(word);
    if (sign) {
      const partial = PARTIAL.exec(sign[2]!);
      if (!partial) return undefined;
      comparators.push(...bounds(sign[1] as "^" | "~", partial)!);
      continue;
    }
    const compare = /^(>=|<=|>|<|=)?(.+)$/.exec(word);
    if (!compare) return undefined;
    const op = (compare[1] ?? "=") as Comparator["op"];
    const version = parseVersion(compare[2]!);
    if (!version) return undefined;
    if (op === "=") exact = words.length === 1;
    comparators.push({ op, version });
  }
  return { comparators, text: trimmed, exact };
}

/** Whether `version` is in `range`: a pre-release only when the range names exactly it. */
export function satisfies(version: Version, range: Range) {
  if (version.pre !== null && !range.exact) return false;
  return range.comparators.every(({ op, version: bound }) => {
    const order = compareVersions(version, bound);
    switch (op) {
      case ">=":
        return order >= 0;
      case ">":
        return order > 0;
      case "<=":
        return order <= 0;
      case "<":
        return order < 0;
      case "=":
        return order === 0;
    }
  });
}

/** Whether the version `text` is in the range `rangeText`; false when either is unreadable. */
export function versionInRange(text: string, rangeText: string) {
  const version = parseVersion(text);
  const range = parseRange(rangeText);
  return version !== undefined && range !== undefined && satisfies(version, range);
}

/** Whether a range sets an upper bound: a way to hold an extension back on an old version. */
export function hasUpperBound(range: Range) {
  return range.comparators.some(({ op }) => op === "<" || op === "<=" || op === "=");
}

/** The lowest version of a range: the bound it starts at. */
const lowest = (range: Range) =>
  range.comparators.find(({ op }) => op === ">=" || op === ">" || op === "=")?.version;

/** Whether a version can be in both ranges; true when one of them is not one this tool reads. */
export function rangesMeet(a: string, b: string) {
  const [left, right] = [parseRange(a), parseRange(b)];
  if (left === undefined || right === undefined) return true;
  const [low, other] = [lowest(left), lowest(right)];
  if (low === undefined || other === undefined) return true;
  // Two spans meet when the higher of their starts is in the other.
  return satisfies(low, right) || satisfies(other, left);
}

/** Whether two ranges start in one major; before 1.0 a minor counts as one, as SemVer has it. */
export function sameMajor(a: string, b: string) {
  const [low, other] = [a, b].map((text) => {
    const range = parseRange(text);
    return range && lowest(range);
  });
  if (!low || !other) return true;
  return low.major === other.major && (low.major > 0 || low.minor === other.minor);
}
