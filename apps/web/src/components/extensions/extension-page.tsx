import { readChangelog } from "@repo/extensions/changelog";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Check,
  GitBranch,
  History,
  Images,
  KeyRound,
  Package,
  Plus,
  Puzzle,
  Sparkles,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getListMarketplaceQueryKey,
  installExtension,
  useListExtensions,
  useListMarketplace,
  useListProjects,
  useReadMarketplaceDocs,
} from "#src/api/generated/api";
import type { ExtensionItem, Marketplace, Project } from "#src/api/generated/api.schemas";
import {
  BarsChart,
  DetailLayout,
  detailColumn,
  InfoColumn,
  safeLink,
  type InfoLinkItem,
} from "#src/components/detail-layout";
import { AddModuleDialog } from "#src/components/extensions/add-module-dialog";
import { DependenciesTab } from "#src/components/extensions/dependency-set";
import { ExtensionMark, TierBadge, UnlistedTag } from "#src/components/extensions/extension-look";
import {
  Part,
  Row,
  Uninstall,
  Update,
  Uses,
  useExtensionsChanged,
} from "#src/components/extensions/extension-parts";
import { extensionRefusal } from "#src/components/extensions/extension-refusal";
import { Install, InstallingTag } from "#src/components/extensions/listed-install";
import {
  listingOf,
  type MarketplaceItem,
  withListedIcon,
} from "#src/components/extensions/listing";
import {
  MaintenanceNotice,
  MaintenanceTag,
  NeededByNote,
} from "#src/components/extensions/maintenance";
import { ListedBadges, ListedMark } from "#src/components/extensions/marketplace";
import { ExtensionSettings } from "#src/components/extensions/settings/extension-settings";
import { FormError } from "#src/components/form";
import { LoadError } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { githubRepository, Readme } from "#src/components/readme";
import { useSidebarPlace } from "#src/components/sidebar-place";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { Fact } from "#src/components/ui/fact";
import { PageTabs } from "#src/components/ui/page-tabs";
import { textLink } from "#src/components/ui/text-link";
import { Tooltip } from "#src/components/ui/tooltip";
import { VersionList, type VersionRow } from "#src/components/version-list";
import { AdminsOnly, WritersOnly } from "#src/components/writers-only";
import { type ExtensionPageTab } from "#src/lib/address/tabs";
import { apiAddress } from "#src/lib/api-address";
import { extensionsLink } from "#src/lib/links";
import { usePreference } from "#src/lib/preferences";
import { day } from "#src/lib/time";
import { cn } from "#src/lib/utils";

/** The kinds of permission a manifest declares, in the order the page lists them. */
const PERMISSIONS = ["hooks", "tables", "routes", "env", "network"] as const;

/**
 * The page of an extension (R15, 21 Dec feedback), in place of the two side panels it had: the one
 * installed here, the one the marketplace lists, or both. A banner with what it is and what to do
 * with it, then tabs: its documentation and screenshots, what it brings, its versions, the
 * applications that use it, its source and removal. The part shown is in the address.
 */
export function ExtensionPage({
  extensionKey,
  search: asked,
  onTab,
}: {
  extensionKey: string;
  search: {
    tab?: ExtensionPageTab | undefined;
    view?: "installed" | "discover" | undefined;
    project?: string | undefined;
  };
  onTab: (tab: ExtensionPageTab) => void;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  // Opened with no `project` (a link, a reload, the address typed): the project of the sidebar is
  // the one it is about, as it is for the list (G21).
  const place = useSidebarPlace();
  const search = { ...asked, project: asked.project ?? place.project?.slug };
  const extensions = useListExtensions();
  const marketplace = useListMarketplace({ query: { retry: false } });
  const projects = useListProjects({
    query: { enabled: search.project !== undefined },
  });
  const project =
    search.project === undefined
      ? undefined
      : projects.data?.projects.find((candidate) => candidate.slug === search.project);

  const installed = extensions.data?.extensions.find((each) => each.id === extensionKey);
  const listed = marketplace.data?.extensions.find((each) => each.key === extensionKey);
  const title = installed?.name ?? listed?.name ?? t("title");
  const back = extensionsLink({ project: search.project, view: search.view });
  const loading = extensions.isPending || (installed === undefined && marketplace.isPending);

  return (
    <>
      <PageTitle parts={[installed?.name ?? listed?.name, t("common:nav.extensions")]} />
      <PageHeader crumbs={[{ label: t("common:nav.extensions"), link: back }, { label: title }]} />
      <PageBody>
        {installed === undefined && listed === undefined ? (
          loading ? (
            <>
              <PageHeading>{t("title")}</PageHeading>
              <p role="status" className="text-sm text-muted-foreground">
                {t("loading")}
              </p>
            </>
          ) : extensions.data === undefined ? (
            <>
              <PageHeading>{t("title")}</PageHeading>
              <LoadError onRetry={() => void extensions.refetch()}>{t("failed")}</LoadError>
            </>
          ) : (
            <>
              <PageHeading>{t("title")}</PageHeading>
              <p className="text-sm text-muted-foreground">
                {t("panel.missing")}{" "}
                <Link {...back} className={textLink}>
                  {t("page.backToList")}
                </Link>
              </p>
            </>
          )
        ) : (
          <Loaded
            extension={installed}
            listed={listed}
            project={project}
            search={search}
            onTab={onTab}
            marketplace={marketplace.data}
          />
        )}
      </PageBody>
    </>
  );
}

function Loaded({
  extension,
  listed,
  project,
  search,
  onTab,
  marketplace,
}: {
  extension: ExtensionItem | undefined;
  listed: MarketplaceItem | undefined;
  project: Project | undefined;
  search: {
    tab?: ExtensionPageTab | undefined;
    view?: "installed" | "discover" | undefined;
    project?: string | undefined;
  };
  onTab: (tab: ExtensionPageTab) => void;
  marketplace: Marketplace | undefined;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const navigate = useNavigate();
  const name = extension?.name ?? listed!.name;
  const description = extension?.description ?? listed?.description ?? null;
  const [adding, setAdding] = useState(false);
  const listing = extension === undefined ? undefined : listingOf(extension, marketplace);

  const tabs = [
    {
      value: "docs" as const,
      label: t("page.tabs.docs"),
      content: <Docs extension={extension} listed={listed} />,
    },
    {
      value: "brings" as const,
      label: t("page.tabs.brings"),
      content: <Brings extension={extension} listed={listed} />,
    },
    ...(extension?.type === "module" && project !== undefined
      ? [
          {
            value: "settings" as const,
            label: t("page.tabs.settings"),
            content: <ExtensionSettings extension={extension} project={project} />,
          },
        ]
      : []),
    {
      value: "dependencies" as const,
      label: t("page.tabs.dependencies"),
      content: <DependenciesTab extension={extension} listed={listed} project={project} />,
    },
    {
      value: "versions" as const,
      label: t("page.tabs.versions"),
      count: listed?.versions.length,
      content: <Versions extension={extension} listed={listed} />,
    },
    ...(extension === undefined
      ? []
      : [
          {
            value: "uses" as const,
            label: t("page.tabs.uses"),
            count: extension.uses.length,
            content: <Uses extension={extension} />,
          },
          {
            value: "source" as const,
            label: t("page.tabs.source"),
            content: (
              <Source
                extension={extension}
                onRemoved={() =>
                  void navigate({
                    ...extensionsLink({
                      project: search.project,
                      view: "installed",
                    }),
                  })
                }
              />
            ),
          },
        ]),
  ];
  const shown = tabs.some((tab) => tab.value === search.tab) ? search.tab! : "docs";
  // The banner its author gives: the installed one's, else that of the version the registry offers.
  const offered = listed?.versions.find((each) => each.version === listed.offered);
  const banner =
    extension?.banner ??
    (offered ?? listed?.versions.find((each) => each.version === listed.latest))?.docs.banner ??
    undefined;
  const [bannerBroken, setBannerBroken] = useState(false);
  const withBanner = banner !== undefined && !bannerBroken;

  return (
    <DetailLayout aside={<Info extension={extension} listed={listed} />}>
      <header className="flex min-w-0 flex-col gap-3">
        {banner !== undefined && !bannerBroken && (
          <img
            src={apiAddress(banner)}
            alt=""
            onError={() => setBannerBroken(true)}
            className="aspect-[4/1] w-full rounded-lg border object-cover"
          />
        )}
        <div className={cn("flex min-w-0 flex-wrap items-start gap-4", withBanner && "-mt-8")}>
          {extension ? (
            <ExtensionMark
              extension={withListedIcon(extension, listing)}
              className={cn(
                "size-14 [&_svg]:size-7",
                withBanner && "size-16 rounded-xl border-4 border-background",
              )}
            />
          ) : (
            <ListedMark
              item={listed!}
              className={cn(
                "size-14 [&_svg]:size-7",
                withBanner && "size-16 rounded-xl border-4 border-background",
              )}
            />
          )}
          <div className={cn("flex min-w-0 flex-1 flex-col gap-1.5", withBanner && "pt-10")}>
            <PageHeading className="min-w-0 truncate">{name}</PageHeading>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-muted-foreground">
                {listed?.id ?? extension!.id}
              </span>
              {extension ? <TierBadge tier={extension.tier} /> : <ListedBadges item={listed!} />}
              {listing?.listed === false && <UnlistedTag />}
              <MaintenanceTag item={listed ?? listing?.item} />
              {listed && <InstallingTag item={listed} />}
            </div>
          </div>
        </div>
        {extension && listing?.revoked && (
          <FormError
            icon={<TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />}
            message={
              extension.uses.length > 0
                ? t("market.revokedUsed", {
                    version: extension.version,
                    count: extension.uses.length,
                  })
                : t("market.revoked", { version: extension.version })
            }
          />
        )}
        {(listed ?? listing?.item) !== undefined && (
          <div className="max-w-3xl">
            <MaintenanceNotice
              item={(listed ?? listing?.item)!}
              project={search.project}
              uses={extension?.uses.length ?? 0}
            />
            <NeededByNote
              extension={extension}
              listed={listed ?? listing?.item}
              project={project}
            />
          </div>
        )}
        {description !== null && <p className="max-w-3xl text-sm">{description}</p>}
        <WritersOnly>
          <div className="flex flex-wrap items-start gap-3">
            {listed && (
              <AdminsOnly>
                <Install
                  item={listed}
                  onInstalled={() => {
                    // Installed or updated: the page now reads it as installed, on the same address.
                  }}
                />
              </AdminsOnly>
            )}
            {extension?.type === "module" &&
              (project ? (
                <>
                  <Button onClick={() => setAdding(true)}>
                    <Plus aria-hidden />
                    {t("add.open", { project: project.name })}
                  </Button>
                  <AddModuleDialog
                    extension={extension}
                    project={project}
                    open={adding}
                    onOpenChange={setAdding}
                  />
                </>
              ) : (
                <p className="text-xs text-muted-foreground">{t("add.openProject")}</p>
              ))}
          </div>
        </WritersOnly>
      </header>
      <PageTabs label={t("page.tabs.label", { name })} value={shown} onChange={onTab} tabs={tabs} />
    </DetailLayout>
  );
}

const GITHUB = /^[\w.-]+\/[\w.-]+$/;

/** The months of the last year, oldest first, each with the versions published in it. */
function releasesPerMonth(dates: readonly (string | null)[], now = new Date()) {
  const counts = Array.from({ length: 12 }, () => 0);
  for (const date of dates) {
    if (date === null) continue;
    const at = new Date(date);
    const ago =
      (now.getUTCFullYear() - at.getUTCFullYear()) * 12 + now.getUTCMonth() - at.getUTCMonth();
    if (ago >= 0 && ago < 12) counts[11 - ago]! += 1;
  }
  return counts;
}

/**
 * The info column: only what the tool already knows (the registry's listing, the manifest it
 * installed). Nothing about the projects that use it: a person must not see projects they do not
 * reach, and the Applications tab already says it to those who do.
 */
function Info({
  extension,
  listed,
}: {
  extension: ExtensionItem | undefined;
  listed: MarketplaceItem | undefined;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const shown = extension?.version ?? listed?.offered ?? listed?.latest;
  const version = listed?.versions.find((each) => each.version === shown);
  const repository = listed?.repository ?? extension?.source.repository;
  const github = repository !== undefined && GITHUB.test(repository);
  // `nocode` is the key of a manifest written before the tool was renamed.
  const tool = version?.engines["neithly-studio"] ?? version?.engines.nocode;
  const kind = extension?.type ?? listed?.kind;
  const facts: [string, ReactNode][] = [];
  if (shown !== undefined) {
    facts.push([
      t("page.info.version"),
      extension && listed && listed.latest !== extension.version
        ? t("page.info.versionLatest", {
            version: extension.version,
            latest: listed.latest,
          })
        : shown,
    ]);
  }
  if (version?.published) {
    facts.push([t("page.info.published"), day(version.published, timeZone)]);
  }
  if (kind !== undefined)
    facts.push([t("page.info.type"), kind === "module" ? t("type.module") : t("type.app-kind")]);
  if (listed?.author) facts.push([t("page.info.author"), listed.author]);
  if (listed?.license) facts.push([t("page.info.license"), listed.license]);
  if (tool !== undefined)
    facts.push([t("page.info.tool"), t("page.info.toolValue", { version: tool })]);
  const links: InfoLinkItem[] = [];
  const site = safeLink(listed?.homepage);
  if (site) links.push({ kind: "site", href: site });
  if (github) {
    const base = `https://github.com/${repository}`;
    links.push({ kind: "repository", href: base }, { kind: "issues", href: `${base}/issues` });
    const tag = version?.tag ?? extension?.source.ref;
    if (tag)
      links.push({
        kind: "releases",
        href: `${base}/releases/tag/${encodeURIComponent(tag)}`,
      });
  }
  return (
    <InfoColumn facts={facts} links={links}>
      {listed && (
        <BarsChart
          title={t("page.info.releases")}
          label={t("page.info.chartLabel")}
          values={releasesPerMonth(listed.versions.map((each) => each.published))}
          caption={t("page.info.releasesCaption")}
          empty={t("page.info.releasesEmpty")}
        />
      )}
    </InfoColumn>
  );
}

/** The documentation: README in the language of the console, screenshots, changelog. */
function Docs({
  extension,
  listed,
}: {
  extension: ExtensionItem | undefined;
  listed: MarketplaceItem | undefined;
}) {
  const { t, i18n } = useTranslation(["extensions", "common"]);
  const offered = listed?.versions.find((version) => version.version === listed.offered);
  const shown = offered ?? listed?.versions.find((version) => version.version === listed.latest);
  const repository = githubRepository(
    extension?.source.repository ? `https://github.com/${extension.source.repository}` : undefined,
  );
  const docs = useReadMarketplaceDocs(
    listed?.key ?? "",
    { version: shown?.version ?? "", language: i18n.language.slice(0, 2) },
    {
      query: {
        enabled: listed !== undefined && shown !== undefined,
        retry: false,
      },
    },
  );
  if (listed === undefined || shown === undefined) {
    return (
      <p className="max-w-3xl text-sm text-muted-foreground">
        {extension?.description ?? ""} {t("page.noDocs")}
      </p>
    );
  }
  return (
    <div className={detailColumn}>
      {shown.docs.screenshots.length > 0 && (
        <Part title={t("market.page.screenshots")} icon={Images}>
          <ul className="flex snap-x gap-3 overflow-x-auto pb-1">
            {shown.docs.screenshots.map((url, index) => (
              <li key={url} className="shrink-0 snap-start">
                <img
                  src={url}
                  alt={t("market.page.screenshot", { number: index + 1 })}
                  loading="lazy"
                  className="h-56 rounded-md border object-cover"
                />
              </li>
            ))}
          </ul>
        </Part>
      )}
      {docs.data === undefined ? (
        <p className="text-sm text-muted-foreground">
          {docs.isError ? t("market.page.readmeFailed") : t("market.page.readmeLoading")}
        </p>
      ) : docs.data.readme === null ? (
        <p className="text-sm text-muted-foreground">{t("market.page.noReadme")}</p>
      ) : (
        <div lang={docs.data.language ?? undefined}>
          <Readme source={docs.data.readme} repository={repository} />
        </div>
      )}
      {docs.data?.changelog != null && (
        <Part title={t("market.page.changelog")} icon={History}>
          <Readme source={docs.data.changelog} repository={repository} />
        </Part>
      )}
    </div>
  );
}

/** What it brings, what it asks for, the tools it downloads. */
function Brings({
  extension,
  listed,
}: {
  extension: ExtensionItem | undefined;
  listed: MarketplaceItem | undefined;
}) {
  const { t } = useTranslation("extensions");
  const version = listed?.versions.find(
    (each) => each.version === (extension?.version ?? listed.offered ?? listed.latest),
  );
  const asks = PERMISSIONS.flatMap((kind) =>
    (version?.permissions[kind] ?? []).map((value) => ({ kind, value })),
  );
  const tools = extension?.tools ?? [];
  const module = (extension?.type ?? listed?.kind) === "module";
  return (
    <div className={detailColumn}>
      <Part title={t("panel.brings")} icon={Sparkles}>
        <ul className="flex flex-col gap-1.5 text-sm">
          <li className="flex items-center gap-2">
            <Puzzle aria-hidden className="size-4 shrink-0 text-primary" />
            {extension === undefined
              ? t(module ? "page.bringsModule" : "page.bringsKind")
              : extension.language !== null && extension.family !== null
                ? t("panel.kind", {
                    language: extension.language,
                    family: t(`family.${extension.family}`),
                  })
                : t("panel.module", { targets: extension.targets.join(", ") })}
          </li>
          {extension !== undefined && (
            <li className="flex items-center gap-2 text-muted-foreground">
              <Check
                aria-hidden
                className={cn(
                  "size-4 shrink-0",
                  extension.model ? "text-status-success" : "opacity-0",
                )}
              />
              {extension.model ? t("panel.model") : t("panel.noModel")}
            </li>
          )}
        </ul>
      </Part>
      {listed && (
        <Part title={t("market.page.asks")} icon={KeyRound}>
          {asks.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("market.page.asksNothing")}</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {asks.map(({ kind, value }) => (
                <li key={`${kind}:${value}`} className="flex items-baseline gap-2">
                  <span className="w-24 shrink-0 text-xs text-muted-foreground">
                    {t(`market.page.permissions.${kind}`)}
                  </span>
                  <code className="min-w-0 font-mono text-xs break-all">{value}</code>
                </li>
              ))}
            </ul>
          )}
        </Part>
      )}
      {extension && (
        <Part title={t("panel.tools")} icon={Wrench}>
          {tools.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("panel.noTools")}</p>
          ) : (
            <>
              <ul className="flex flex-wrap gap-1.5">
                {tools.map((tool) => (
                  <li
                    key={tool.name}
                    className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs"
                  >
                    <Package aria-hidden className="size-3.5 text-muted-foreground" />
                    <span className="font-medium">{tool.name}</span>
                    <span className="font-mono text-muted-foreground">{tool.version}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">{t("panel.toolsHint")}</p>
            </>
          )}
        </Part>
      )}
    </div>
  );
}

const NoNotes = () => {
  const { t } = useTranslation("extensions");
  return <span className="text-muted-foreground">{t("page.versionDetail.noNotes")}</span>;
};

/** What the changelog says of one version: the registry gives its address, the API its text. */
function VersionNotes({ listed, version }: { listed: MarketplaceItem; version: string }) {
  const { t, i18n } = useTranslation("extensions");
  const docs = useReadMarketplaceDocs(
    listed.key,
    { version, language: i18n.language.slice(0, 2) },
    { query: { retry: false } },
  );
  if (docs.data === undefined) {
    return (
      <span className="text-muted-foreground">
        {t(docs.isError ? "page.versionDetail.notesFailed" : "page.versionDetail.notesLoading")}
      </span>
    );
  }
  const note = readChangelog(docs.data.changelog ?? "").find((each) => each.version === version);
  if (note === undefined) return <NoNotes />;
  return (
    <Readme
      source={note.text}
      repository={githubRepository(`https://github.com/${listed.repository}`)}
    />
  );
}

/** The versions the marketplace lists, with the one installed; the update of one it does not list. */
function Versions({
  extension,
  listed,
}: {
  extension: ExtensionItem | undefined;
  listed: MarketplaceItem | undefined;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const changed = useExtensionsChanged();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string>();
  if (listed === undefined) {
    return (
      <div className="flex flex-col gap-6">
        {extension && (
          <p className="text-sm">
            {t("page.installedVersion")} <span className="font-mono">{extension.version}</span>
          </p>
        )}
        {extension && (
          <AdminsOnly>
            <Update extension={extension} source={extension.source} />
          </AdminsOnly>
        )}
      </div>
    );
  }
  const installed = extension?.version ?? listed.installed ?? undefined;
  const base = listed.versions.find((each) => each.version === installed);
  const requiresOf = (version: typeof base) =>
    (version?.requires ?? []).map((each) => Object.keys(each)[0] ?? "");
  const rows: VersionRow[] = listed.versions.map((version) => {
    const wanted = requiresOf(version);
    const had = requiresOf(base);
    const added = wanted.filter((id) => !had.includes(id));
    const dropped = had.filter((id) => !wanted.includes(id));
    const tool = version.engines["neithly-studio"] ?? version.engines.nocode;
    return {
      version: version.version,
      date: version.published,
      revoked: version.revoked,
      detail: (
        <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
          <Fact term={t("page.versionDetail.notes")} stacked>
            {version.docs.changelog ? (
              <VersionNotes listed={listed} version={version.version} />
            ) : (
              <NoNotes />
            )}
          </Fact>
          {installed !== undefined && version.version !== installed && (
            <Fact term={t("page.versionDetail.requires")}>
              {added.length + dropped.length === 0 ? (
                <span className="text-muted-foreground">{t("page.versionDetail.noChange")}</span>
              ) : (
                <span className="font-mono text-xs">
                  {[...added.map((id) => `+ ${id}`), ...dropped.map((id) => `− ${id}`)].join(" · ")}
                </span>
              )}
            </Fact>
          )}
          {tool !== undefined && (
            <Fact term={t("page.versionDetail.needs")}>
              {t("page.info.toolValue", { version: tool })}
            </Fact>
          )}
          {version.verified && (
            <Fact term={t("page.versionDetail.checks")}>{t("market.shelves.verified")}</Fact>
          )}
        </dl>
      ),
    };
  });
  const switchTo = async (version: string) => {
    const wanted = listed.versions.find((each) => each.version === version);
    if (!wanted) return;
    setBusy(true);
    setRefused(undefined);
    try {
      const read = await installExtension({
        repository: listed.repository,
        folder: listed.path,
        ref: wanted.tag,
      });
      await Promise.all([
        changed(),
        queryClient.invalidateQueries({ queryKey: getListMarketplaceQueryKey() }),
      ]);
      // As for an update: the answer is what the instance reads now, and a version other than
      // the one asked for means nothing changed, which must not look like a success.
      if (read.version !== wanted.version) {
        setRefused(t("panel.notApplied", { asked: wanted.version, read: read.version }));
      }
    } catch (error) {
      setRefused(extensionRefusal(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <VersionList
        rows={rows}
        installed={installed}
        canSwitch={extension !== undefined || listed.installed !== null}
        busy={busy}
        onSwitch={(version) => void switchTo(version)}
        formatDate={(date) => day(date, timeZone)}
      />
      <FormError message={refused} />
    </div>
  );
}

/** Where it comes from, and its removal. */
function Source({ extension, onRemoved }: { extension: ExtensionItem; onRemoved: () => void }) {
  const { t } = useTranslation("extensions");
  const { source } = extension;
  return (
    <div className={detailColumn}>
      <Part title={t("panel.source")} icon={GitBranch}>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
          <Row label={t("panel.repository")}>
            <a
              href={`https://github.com/${source.repository}`}
              target="_blank"
              rel="noreferrer"
              className={cn(textLink, "font-mono")}
            >
              {source.repository}
            </a>
          </Row>
          <Row label={t("panel.folder")}>
            <span className="font-mono">{source.folder || t("panel.root")}</span>
          </Row>
          <Row label={t("panel.ref")}>
            <span className="font-mono">{source.ref}</span>
          </Row>
          <Row label={t("panel.commit")}>
            <Tooltip content={source.commit}>
              <span className="font-mono">{source.commit.slice(0, 7)}</span>
            </Tooltip>
          </Row>
          <Row label={t("panel.installedAt")}>
            <Time value={source.installedAt} />
          </Row>
        </dl>
      </Part>
      <AdminsOnly>
        <Uninstall extension={extension} onRemoved={onRemoved} />
      </AdminsOnly>
    </div>
  );
}
