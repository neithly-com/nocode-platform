import { Link, type LinkProps } from "@tanstack/react-router";
import {
  BadgeCheck,
  Blocks,
  CloudOff,
  PackagePlus,
  Server,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useListMarketplace } from "#src/api/generated/api";
import type { Marketplace, Project } from "#src/api/generated/api.schemas";
import { colorOf, ExtensionTags } from "#src/components/extensions/extension-look";
import { isUnmaintained, type MarketplaceItem } from "#src/components/extensions/listing";
import { MaintenanceChips } from "#src/components/extensions/maintenance";
import { FacetMenu } from "#src/components/facet-menu";
import { ListHead, SearchField } from "#src/components/list-head";
import { Loading, RetryButton, StateBlock, useHandOff } from "#src/components/load-state";
import { Time } from "#src/components/time";
import { Spinner } from "#src/components/ui/busy";
import { Button } from "#src/components/ui/button";
import { CutText } from "#src/components/ui/cut-text";
import { textLink } from "#src/components/ui/text-link";
import { ToggleChip } from "#src/components/ui/toggle-chip";
import { AdminsOnly } from "#src/components/writers-only";
import { installKey, useInstalling } from "#src/lib/extensions/installing";
import { fold } from "#src/lib/fold";
import { extensionLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

/** Who stands behind a listed extension: the tool, someone the registry checked, or anyone. */
const SHELVES = ["official", "verified", "community"] as const;
type Shelf = (typeof SHELVES)[number];

function shelvesOf(item: MarketplaceItem): Shelf[] {
  return item.badges.length === 0 ? ["community"] : item.badges;
}

/**
 * « Découvrir »: the extensions of the registry (ADR 0051) in cards, found by a search and by who
 * stands behind them; one opens its page, which installs it. The import from a repository stays,
 * for an extension the registry does not list.
 */
export function MarketplaceView({
  project,
  onImport,
}: {
  project: Project | undefined;
  onImport: () => void;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const marketplace = useListMarketplace({ query: { retry: false } });
  return (
    <div className={cn("flex min-w-0 flex-col gap-4", marketplace.isPending && "min-h-40")}>
      {/* The data first: a later read that fails keeps the list. */}
      {marketplace.data ? (
        <Shelves data={marketplace.data} project={project} onImport={onImport} />
      ) : marketplace.isPending ? (
        <Loading>{t("market.loading")}</Loading>
      ) : (
        <Unreachable onRetry={marketplace.refetch} onImport={onImport} />
      )}
    </div>
  );
}

/**
 * The registry does not answer: not a mistake of the viewer, so nothing in the colour of a failure.
 * The import from a repository stays beside the retry.
 */
function Unreachable({ onRetry, onImport }: { onRetry: () => unknown; onImport: () => void }) {
  const { t } = useTranslation(["extensions", "common"]);
  const alert = useHandOff();
  return (
    <div ref={alert} role="alert">
      <StateBlock
        className="py-10"
        icon={CloudOff}
        heading={<h2 className="text-base font-semibold">{t("market.unreachable.title")}</h2>}
        actions={
          <>
            <RetryButton primary onRetry={onRetry} />
            <AdminsOnly>
              <Button variant="outline" onClick={onImport}>
                {t("market.importUnlisted")}
              </Button>
            </AdminsOnly>
          </>
        }
      >
        <p className="text-sm">{t("market.unreachable.text")}</p>
      </StateBlock>
    </div>
  );
}

function Shelves({
  data,
  project,
  onImport,
}: {
  data: Marketplace;
  project: Project | undefined;
  onImport: () => void;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const [query, setQuery] = useState("");
  const [shelves, setShelves] = useState<Shelf[]>([]);
  const [hideUnmaintained, setHideUnmaintained] = useState(false);
  const words = fold(query).split(/\s+/).filter(Boolean);
  const shown = data.extensions
    .filter((item) => {
      const haystack = fold(
        [item.name, item.id, item.description ?? "", item.author ?? "", ...item.categories].join(
          " ",
        ),
      );
      return (
        words.every((word) => haystack.includes(word)) &&
        (shelves.length === 0 || shelvesOf(item).some((shelf) => shelves.includes(shelf))) &&
        !(hideUnmaintained && isUnmaintained(item))
      );
    })
    // Said not maintained: after the others, never out of the search. A hint alone moves nothing.
    .toSorted((a, b) => Number(isUnmaintained(a)) - Number(isUnmaintained(b)));
  return (
    <>
      {data.stale && (
        <p role="status" className="flex items-start gap-2 text-sm text-status-waiting">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            {t("market.stale")} <Time value={data.fetchedAt} />
          </span>
        </p>
      )}
      <ListHead
        search={<SearchField label={t("market.search")} value={query} onChange={setQuery} />}
        aside={
          <AdminsOnly>
            <Button variant="outline" onClick={onImport}>
              <PackagePlus aria-hidden /> {t("market.importUnlisted")}
            </Button>
          </AdminsOnly>
        }
        filters={
          <>
            <FacetMenu
              label={t("market.shelf")}
              values={shelves}
              options={SHELVES.map((shelf) => ({
                value: shelf,
                label: t(`market.shelves.${shelf}`),
              }))}
              onChange={(values) => setShelves(SHELVES.filter((shelf) => values.includes(shelf)))}
            />
            <ToggleChip pressed={hideUnmaintained} onPressedChange={setHideUnmaintained}>
              {t("maintenance.hide")}
            </ToggleChip>
          </>
        }
      />
      {data.extensions.length === 0 ? (
        <p className="text-muted-foreground">{t("market.none")}</p>
      ) : shown.length === 0 ? (
        <p className="text-muted-foreground">{t("market.noMatch")}</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3">
          {shown.map((item) => (
            <MarketplaceCard
              key={item.key}
              item={item}
              link={extensionLink(item.key, { project: project?.slug, view: "discover" })}
            />
          ))}
        </ul>
      )}
    </>
  );
}

/** Its type: the marketplace says it in a string, the console knows two. */
const typeOf = (item: MarketplaceItem) => (item.kind === "module" ? "module" : "app-kind");

/** The icon an extension gives, else the mark of its type, on a tile of its type's colour. */
export function ListedMark({ item, className }: { item: MarketplaceItem; className?: string }) {
  const color = colorOf({ type: typeOf(item) });
  const Icon = item.kind === "module" ? Blocks : Server;
  return item.icon === null ? (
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
  ) : (
    <img
      src={item.icon}
      alt=""
      loading="lazy"
      className={cn("size-10 shrink-0 rounded-[10px] object-cover", className)}
    />
  );
}

/** Its badges: official (the tool's own) and verified (checked by the registry). */
export function ListedBadges({ item }: { item: MarketplaceItem }) {
  const { t } = useTranslation("extensions");
  return (
    <span className="flex shrink-0 flex-wrap gap-1">
      {item.badges.map((badge) => {
        const Icon = badge === "official" ? BadgeCheck : ShieldCheck;
        return (
          <span
            key={badge}
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2 text-xs leading-5 font-medium [&_svg]:size-3.5",
              badge === "official"
                ? "bg-primary/10 text-primary"
                : "bg-status-success/10 text-status-success",
            )}
          >
            <Icon aria-hidden />
            {t(`market.shelves.${badge}`)}
          </span>
        );
      })}
    </span>
  );
}

function MarketplaceCard({ item, link }: { item: MarketplaceItem; link: LinkProps }) {
  const { t } = useTranslation("extensions");
  const color = colorOf({ type: typeOf(item) });
  const unmaintained = isUnmaintained(item);
  // What it is made in is told by the version the tool would install, else the newest.
  const shownVersion =
    item.versions.find((each) => each.version === item.offered) ??
    item.versions.find((each) => each.version === item.latest);
  const update =
    item.installed !== null && item.offered !== null && item.offered !== item.installed;
  const installing = useInstalling(installKey(item.repository, item.path));
  return (
    <li
      className={cn(
        "relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-foreground/30",
        // Said not maintained: still readable, a little behind the others.
        unmaintained && "opacity-80",
      )}
    >
      {/* The band of its type's colour, as the cards of the installed extensions have it. */}
      <div
        aria-hidden
        className={cn("h-1.5 shrink-0", unmaintained ? "bg-muted-foreground" : color.swatch)}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <div className="flex min-w-0 items-start gap-3">
          <ListedMark item={item} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h3 className="min-w-0 text-base font-semibold">
              {/* The whole card opens its page; its name is what a screen reader hears. */}
              <Link
                {...link}
                className={cn(
                  textLink,
                  "outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring",
                )}
              >
                {item.name}
              </Link>
            </h3>
            <span className="truncate text-xs text-muted-foreground">
              {t("market.by", { author: item.author ?? item.id.split("/")[0] })}
            </span>
          </div>
          <ListedBadges item={item} />
        </div>
        {item.description !== null && (
          <CutText
            as="p"
            className="line-clamp-2 text-sm text-muted-foreground"
            title={item.description}
          >
            {item.description}
          </CutText>
        )}
        <ExtensionTags
          type={typeOf(item)}
          language={shownVersion?.language ?? null}
          family={
            shownVersion?.family === "api" || shownVersion?.family === "web"
              ? shownVersion.family
              : null
          }
          tools={shownVersion?.tools ?? []}
        >
          <MaintenanceChips item={item} />
        </ExtensionTags>
        <div className="mt-auto flex min-w-0 items-center gap-3 border-t pt-2.5 text-xs text-muted-foreground">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
            {installing && <Spinner className="size-3.5" />}
            {installing
              ? t("market.installingTag")
              : item.installed === null
                ? item.categories.map((category) => `#${category}`).join(" ")
                : update
                  ? t("market.updatable", { version: item.offered })
                  : t("market.installed")}
          </span>
          <span className="font-mono text-foreground">{item.latest}</span>
        </div>
      </div>
    </li>
  );
}
