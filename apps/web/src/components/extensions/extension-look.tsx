import type { PlaceColor } from "@repo/schemas";
import { AppWindow, BadgeCheck, Blocks, Link2, Server, Users, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { ExtensionItem } from "#src/api/generated/api.schemas";
import { Tooltip } from "#src/components/ui/tooltip";
import { apiAddress } from "#src/lib/api-address";
import { PLACE_COLOR } from "#src/lib/ui/appearance";
import { cn } from "#src/lib/utils";

/**
 * The colour of each type of extension (R14, 21 Dec feedback): every application type has the
 * same one whatever its language, and a module another. The language is a chip on the card, not a
 * second colour for the same type.
 */
const TYPE_COLOR: Record<ExtensionItem["type"], PlaceColor> = {
  "app-kind": "blue",
  module: "violet",
};

/** The colour of an extension: its type's. */
export function colorOf(extension: Pick<ExtensionItem, "type">) {
  return PLACE_COLOR[TYPE_COLOR[extension.type]];
}

const PALETTE = Object.keys(PLACE_COLOR) as PlaceColor[];

/**
 * The colour of one extension among those of a project, as its tag on a table tells them apart:
 * one of the palette that its id always gets. Not the colour of its type.
 */
export function tagColorOf(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PLACE_COLOR[PALETTE[hash % PALETTE.length]!];
}

/** The icon of what an extension brings: a server for an API, a window for a web app; blocks for a module. */
export const FAMILY_ICON = { api: Server, web: AppWindow } as const;

/**
 * The mark of an extension: the icon its author gives, else the icon of its family on a tile of
 * its type's colour. An icon that does not load (the tool refuses a file it may not show) is
 * left for the family's.
 */
export function ExtensionMark({
  extension,
  className,
}: {
  extension: Pick<ExtensionItem, "type" | "family"> & { icon?: string | null };
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const color = colorOf(extension);
  if (extension.icon && !broken) {
    return (
      <img
        src={apiAddress(extension.icon)}
        alt=""
        onError={() => setBroken(true)}
        className={cn("size-10 shrink-0 rounded-[10px] object-cover", className)}
      />
    );
  }
  // A module brings no kind of application: blocks added to some.
  const Icon = extension.family === null ? Blocks : FAMILY_ICON[extension.family];
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-10 shrink-0 place-items-center rounded-[10px] [&_svg]:size-5",
        color.tint,
        color.text,
        className,
      )}
    >
      <Icon />
    </span>
  );
}

/** Who stands behind it: the tool (official, a blue check) or anyone (community). */
export function TierBadge({ tier }: { tier: ExtensionItem["tier"] }) {
  const { t } = useTranslation("extensions");
  const Icon = tier === "official" ? BadgeCheck : Users;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 text-xs leading-5 font-medium [&_svg]:size-3.5",
        tier === "official" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
      )}
    >
      <Icon aria-hidden />
      {t(`tier.${tier}`)}
    </span>
  );
}

/** The projects of its uses, each once, in the order they come. */
export function projectsOf(extension: Pick<ExtensionItem, "uses">) {
  return [...new Map(extension.uses.map((use) => [use.projectId, use])).values()];
}

/**
 * The tags of an extension's card, the same row on « Installées » and on « Découvrir »: its type,
 * then what it is made in (language, family) and the tools it needs, each only when known. The
 * registry's listing says the type alone; the instance knows the rest of what it installed.
 * `children` are the tags of the card's own, set between the family and the tools.
 */
export function ExtensionTags({
  type,
  language = null,
  family = null,
  tools = [],
  children,
}: {
  type: ExtensionItem["type"];
  language?: string | null;
  family?: ExtensionItem["family"];
  tools?: ExtensionItem["tools"];
  children?: ReactNode;
}) {
  const { t } = useTranslation("extensions");
  const color = PLACE_COLOR[TYPE_COLOR[type]];
  return (
    <ul className="flex min-w-0 flex-wrap gap-1.5 text-xs">
      <li className={cn("rounded-md px-1.5 leading-5 font-medium", color.tint, color.text)}>
        {t(`type.${type}`)}
      </li>
      {language !== null && <li className="rounded-md border px-1.5 leading-5">{language}</li>}
      {family !== null && (
        <li className="rounded-md border px-1.5 leading-5">{t(`family.${family}`)}</li>
      )}
      {children}
      {tools.length > 0 && (
        <Tooltip content={tools.map((tool) => `${tool.name} ${tool.version}`).join(" · ")}>
          <li className="inline-flex items-center gap-1 rounded-md border px-1.5 leading-5">
            <Wrench aria-hidden className="size-3 text-muted-foreground" />
            {tools.map((tool) => tool.name).join(", ")}
          </li>
        </Tooltip>
      )}
    </ul>
  );
}

/**
 * « Non listée »: installed from its repository, not in the marketplace, so nobody checked it. A
 * dashed pill, paler than the badges that vouch for an extension; the card around it is dashed too.
 * What it means is its tooltip.
 */
export function UnlistedTag() {
  const { t } = useTranslation("extensions");
  return (
    <Tooltip content={t("market.unlistedHint")}>
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-dashed px-2 text-xs leading-5 text-muted-foreground [&_svg]:size-3">
        <Link2 aria-hidden />
        {t("market.unlisted")}
      </span>
    </Tooltip>
  );
}
