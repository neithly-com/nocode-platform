import { Link, type LinkProps } from "@tanstack/react-router";
import { AppWindow, FolderOpen, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ExtensionItem } from "#src/api/generated/api.schemas";
import {
  colorOf,
  ExtensionMark,
  ExtensionTags,
  projectsOf,
  TierBadge,
  UnlistedTag,
} from "#src/components/extensions/extension-look";
import { type listingOf, withListedIcon } from "#src/components/extensions/listing";
import { MaintenanceChips } from "#src/components/extensions/maintenance";
import { CutText } from "#src/components/ui/cut-text";
import { textLink } from "#src/components/ui/text-link";
import { cn } from "#src/lib/utils";

/**
 * The card of an extension, as the projects have theirs: a band of its type's colour, its mark,
 * its name and where it comes from, who stands behind it, what it is for, what it brings, and how
 * many applications use it, with its version. Its name opens its page (`link`).
 */
export function ExtensionCard({
  extension,
  link,
  heading: Heading = "h2",
  listing,
  inProject = false,
}: {
  extension: ExtensionItem;
  link: LinkProps;
  heading?: "h2" | "h3";
  /** What the marketplace says of it, once read. */
  listing?: ReturnType<typeof listingOf>;
  /** Used by an application of the project the page is about: said on the card, not by its place. */
  inProject?: boolean;
}) {
  const { t } = useTranslation("extensions");
  const color = colorOf(extension);
  const projects = projectsOf(extension);
  return (
    <li
      className={cn(
        "relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-foreground/30",
        // Not in the marketplace: the whole card says it, darker once pointed at.
        listing?.listed === false &&
          "border-dashed border-foreground/25 hover:border-foreground/50",
      )}
    >
      {/* A thin band of its colour, as a project's banner, lower: an extension is no place. */}
      <div aria-hidden className={cn("h-1.5 shrink-0", color.swatch)} />
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <div className="flex min-w-0 items-start gap-3">
          <ExtensionMark extension={withListedIcon(extension, listing)} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <Heading className="min-w-0 text-base font-semibold">
              {/* The whole card is its target, its name what a screen reader hears. */}
              <Link
                {...link}
                className={cn(
                  textLink,
                  "outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring",
                )}
              >
                {extension.name}
              </Link>
            </Heading>
            <CutText
              className="truncate font-mono text-xs text-muted-foreground"
              title={extension.source.repository}
            >
              {extension.source.repository}
            </CutText>
          </div>
          {/* Both on the line of the name; one under the other when the card has both. */}
          <span className="flex shrink-0 flex-col items-end gap-1">
            <TierBadge tier={extension.tier} />
            {listing?.listed === false && <UnlistedTag />}
          </span>
        </div>
        {/* Two lines kept even when it has none: the chips of the cards of a row stay level. */}
        <CutText
          as="p"
          className="line-clamp-2 min-h-[2lh] text-sm text-muted-foreground"
          title={extension.description ?? undefined}
        >
          {extension.description}
        </CutText>
        <ExtensionTags
          type={extension.type}
          language={extension.language}
          family={extension.family}
          tools={extension.tools}
        >
          {listing?.revoked && (
            <li className="inline-flex items-center gap-1 rounded-md bg-destructive/10 px-1.5 leading-5 font-medium text-destructive">
              <TriangleAlert aria-hidden className="size-3" />
              {t("market.revokedChip")}
            </li>
          )}
          <MaintenanceChips item={listing?.item} />
        </ExtensionTags>
        <div className="mt-auto flex min-w-0 items-center gap-3 border-t pt-2.5 text-xs text-muted-foreground">
          {inProject && (
            <span className="rounded-md bg-primary/10 px-1.5 leading-5 text-foreground">
              {t("card.inProject")}
            </span>
          )}
          {extension.uses.length === 0 ? (
            <span className="flex-1">{t("card.unused")}</span>
          ) : (
            <span className="flex flex-1 flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1">
                <AppWindow aria-hidden className="size-3.5" />
                {t("card.applications", { count: extension.uses.length })}
              </span>
              <span className="inline-flex items-center gap-1">
                <FolderOpen aria-hidden className="size-3.5" />
                {t("card.projects", { count: projects.length })}
              </span>
            </span>
          )}
          <span className="font-mono text-foreground">{extension.version}</span>
        </div>
      </div>
    </li>
  );
}
