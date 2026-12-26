import type { DataDocument } from "./data";

/**
 * One component of a screen as the console reads it (`ui@1`). The builders make these, and
 * `@repo/extensions` is the one that validates them: its `written-screens.test.ts` parses each
 * result with its schema, so a builder that drifts from the format fails there.
 */
export type Part = { readonly type: string; readonly [key: string]: unknown };

/** The documents a part reads or writes, so that `screen()` can declare them without being told. */
const documentsOf = new WeakMap<object, readonly DataDocument[]>();

/** Notes the documents a part uses itself, and those of the parts inside it. */
export function made<T extends object>(
  part: T,
  own: readonly DataDocument[] = [],
  inside: readonly object[] = [],
): T {
  documentsOf.set(part, [...own, ...inside.flatMap((one) => documentsOf.get(one) ?? [])]);
  return part;
}

/** Every document used by these parts, each once. */
export function documentsUsedBy(parts: readonly object[]): DataDocument[] {
  const found = new Map<string, DataDocument>();
  for (const one of parts.flatMap((part) => documentsOf.get(part) ?? [])) found.set(one.id, one);
  return [...found.values()];
}

/** `Rights on tables` becomes `rights-on-tables`: ids of screens and tabs, which have no accents. */
export function slugOf(words: string): string {
  const slug = words
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return /^[a-z]/.test(slug) ? slug : `s-${slug}`;
}
