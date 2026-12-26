export type Packument = {
  description?: string;
  license?: unknown;
  repository?: unknown;
  readme?: unknown;
  maintainers?: unknown;
  time?: Record<string, string>;
  "dist-tags"?: Record<string, string>;
  versions?: Record<string, Version>;
};

export type Version = {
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
export function licenseOf(value: unknown) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "type" in value) {
    return typeof value.type === "string" ? value.type : null;
  }
  return null;
}

/** An https address to show, from the string or the object a manifest holds. */
export function urlOf(value: unknown) {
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
