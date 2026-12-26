import { sameRepository } from "@repo/schemas";

import type { ExtensionItem, Marketplace } from "#src/api/generated/api.schemas";

/** An extension as the marketplace lists it. */
export type MarketplaceItem = Marketplace["extensions"][number];

/**
 * What the marketplace says of an installed extension: not listed (imported by its address), or
 * listed with its version revoked (and the listing itself, for what it says of maintenance). Nothing while the marketplace is not read.
 */
export function listingOf(extension: ExtensionItem, marketplace: Marketplace | undefined) {
  if (marketplace === undefined) return undefined;
  const listed = marketplace.extensions.find(
    (item) =>
      item.key === extension.id &&
      sameRepository(item.repository, extension.source.repository) &&
      item.path === extension.source.folder,
  );
  if (!listed) return { listed: false, revoked: false, item: undefined } as const;
  const revoked = listed.versions.some(
    (version) => version.version === extension.version && version.revoked,
  );
  return {
    listed: true,
    revoked,
    offered: listed.offered,
    item: listed,
  } as const;
}

/**
 * The extension with the icon of its listing when the installed version brings none: a version
 * published before icons were allowed (Basic Auth 1.1.0) keeps the face the marketplace gives it.
 */
export function withListedIcon(
  extension: ExtensionItem,
  listing: ReturnType<typeof listingOf>,
): ExtensionItem {
  return extension.icon ? extension : { ...extension, icon: listing?.item?.icon ?? null };
}

/** Whole months since `day`, 0 for a day that is not one or not past. */
export function monthsSince(day: string | null, now = Date.now()) {
  const then = day === null ? Number.NaN : Date.parse(day);
  return Number.isNaN(then) ? 0 : Math.max(0, Math.floor((now - then) / (30.44 * 86_400_000)));
}

/** Said by its author or the registry that nobody looks after it: the only thing that sets it apart. */
export const isUnmaintained = (item: MarketplaceItem | undefined) =>
  item !== undefined && item.maintenance !== null;
