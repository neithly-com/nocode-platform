import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  searchRepository,
  useChangePackage,
  useDiscardDraft,
  useReadPackage,
} from "#src/api/generated/api";
import { DetailLayout, InfoColumn, safeLink } from "#src/components/detail-layout";
import { Collaborators } from "#src/components/packages/collaborators";
import { PackageDependencies } from "#src/components/packages/dependencies-tab";
import { DownloadsChart } from "#src/components/packages/downloads-chart";
import { importersOf, versionOf } from "#src/components/packages/manifests";
import { PackageLogo } from "#src/components/packages/package-logo";
import type { PackageChoice } from "#src/components/packages/packages-panel";
import { PackageSecurity } from "#src/components/packages/security-tab";
import type { InstalledTarget } from "#src/components/packages/use-installed";
import { PackageVersionDetail } from "#src/components/packages/version-detail";
import { githubRepository, Readme } from "#src/components/readme";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { BusyBar, Spinner, useLasted } from "#src/components/ui/busy";
import { Button } from "#src/components/ui/button";
import { Checkbox } from "#src/components/ui/checkbox";
import { PageTabs } from "#src/components/ui/page-tabs";
import { Select } from "#src/components/ui/select";
import { VersionList } from "#src/components/version-list";
import { statusOf } from "#src/lib/api-error";
import { usePreference } from "#src/lib/preferences";
import { useIsAdmin } from "#src/lib/rights";
import { day } from "#src/lib/time";

type Part = "readme" | "versions" | "dependencies" | "security";

/**
 * The page of a package where the code is, as VS Code shows an extension (ADR 0089): its readme and
 * what to know of it beside the « Installer dans » bar that adds, updates or removes it in one
 * commit. The readme is drawn as npm draws it, its HTML sanitised (components/readme.tsx).
 */
export function PackagePage({
  projectId,
  branch,
  choice,
  installed,
  blocked,
  onClose,
  from,
  onBack,
  onOpenPackage,
}: {
  projectId: string;
  branch: string;
  choice: PackageChoice;
  installed: InstalledTarget[];
  /** Why this branch or this role cannot change packages, if it cannot. */
  blocked: string | undefined;
  onClose: () => void;
  /** The package whose page opened this one, if this page was reached from another. */
  from?: string;
  onBack?: () => void;
  /** Opens the page of a dependency. */
  onOpenPackage?: (name: string) => void;
}) {
  const { t, i18n } = useTranslation("packages");
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const queryClient = useQueryClient();
  const [part, setPart] = useState<Part>("readme");
  // A package that is not from the registry has no page in it: the registry would answer for
  // another package of the same name, or none.
  const details = useReadPackage(
    projectId,
    { name: choice.name, ...(choice.version ? { version: choice.version } : {}) },
    { query: { enabled: choice.source === undefined } },
  );
  const data = details.data;
  const where = installed.flatMap((entry) => {
    // The row that opened the page when it was an alias, else the package itself before an alias
    // to it: a package and an alias to it may be installed side by side.
    const same = entry.dependencies.filter(
      (dependency) => (dependency.registryName ?? dependency.name) === choice.name,
    );
    const found = choice.installedAs
      ? same.find((dependency) => dependency.name === choice.installedAs)
      : (same.find((dependency) => dependency.registryName === undefined) ?? same[0]);
    return found ? [{ target: entry.target, ...found }] : [];
  });
  const targets = installed.map((entry) => entry.target);
  const [target, setTarget] = useState<string>();
  const chosen = target ?? where[0]?.target ?? targets.find((entry) => entry !== ".") ?? ".";
  const here = where.find((entry) => entry.target === chosen);
  // An alias (`"@typescript/native": "npm:typescript@^7"`) is imported, and changed, by the name of
  // the manifest, not the one of the registry.
  const aliased = here?.registryName !== undefined;
  const usedName = here?.name ?? choice.name;
  const [dev, setDev] = useState(false);
  const admin = useIsAdmin();
  // Only an admin allows the install script of a package (ADR 0089): the others get it blocked.
  const [allow, setAllow] = useState(false);
  // A confirmation the person must answer before the change runs.
  const [asking, setAsking] = useState<"flaw" | "imports">();
  const change = useChangePackage();
  const usage = useQuery({
    queryKey: ["packageUsage", projectId, branch, usedName],
    queryFn: ({ signal }) => searchRepository(projectId, { branch, query: usedName }, { signal }),
    enabled: here !== undefined,
    staleTime: 30_000,
  });
  const importers = usage.data ? importersOf(usage.data.files, usedName, chosen) : [];
  const running = change.isPending;
  // An alias stands on the version the lockfile resolved: its range is `catalog:` or `npm:...`.
  const standsOn = here === undefined ? undefined : aliased ? here.version : versionOf(here.range);
  const sameVersion = standsOn !== undefined && standsOn === data?.version;
  const slow = useLasted(running);
  const action = change.variables?.data.action;
  const discard = useDiscardDraft();
  // The drafts the change wrote: the list of the editor and the packages panel read them again.
  const refreshed = () => {
    void queryClient.invalidateQueries({ queryKey: getListDraftsQueryKey(projectId) });
    void queryClient.invalidateQueries({ queryKey: getReadDraftQueryKey(projectId) });
  };
  const run = (action: "add" | "update" | "remove", version?: string, name = choice.name) =>
    change.mutate(
      {
        projectId,
        data: {
          branch,
          action,
          name,
          // The alias the manifest gives it: the change is made under that name (#1788).
          ...(name === choice.name && here?.registryName !== undefined ? { alias: here.name } : {}),
          target: chosen,
          ...(version ? { version } : {}),
          ...(action === "add" ? { dev } : {}),
          ...(admin && allow && action !== "remove" && name === choice.name
            ? { allowScripts: [choice.name] }
            : {}),
        },
      },
      { onSettled: refreshed },
    );
  const criticalFlaw = data?.advisories?.find((advisory) => advisory.severity === "critical");
  const ask = (action: "add" | "update" | "remove", version?: string) => {
    if (action !== "remove" && criticalFlaw) return setAsking("flaw");
    if (action === "remove" && importers.length > 0) return setAsking("imports");
    run(action, version);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
        {from !== undefined && onBack ? (
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft aria-hidden /> {t("page.backTo", { name: from })}
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={onClose}>
            <ArrowLeft aria-hidden /> {t("page.close")}
          </Button>
        )}
      </div>
      {choice.source !== undefined ? (
        <p role="status" className="p-6 text-sm">
          {t("page.notFromNpm", { source: choice.source })}
        </p>
      ) : data === undefined ? (
        <p role={details.isError ? "alert" : "status"} className="p-6 text-sm">
          {details.isError
            ? statusOf(details.error) === 404
              ? t("page.missing")
              : `${t("page.failed")} ${repositoryRefusal(details.error)}`
            : t("page.reading")}
        </p>
      ) : (
        <>
          <div data-scroll="" className="min-h-0 flex-1 overflow-auto">
            <DetailLayout
              className="p-6"
              aside={
                <InfoColumn
                  facts={[
                    [t("page.info.version"), data.version],
                    [t("page.info.license"), data.license ?? t("page.unknown")],
                    [
                      t("page.info.created"),
                      data.createdAt ? day(data.createdAt, timeZone) : t("page.unknown"),
                    ],
                    [
                      t("page.info.published"),
                      (data.lastPublishedAt ?? data.publishedAt)
                        ? day((data.lastPublishedAt ?? data.publishedAt)!, timeZone)
                        : t("page.unknown"),
                    ],
                  ]}
                  links={[
                    ...(safeLink(data.homepage)
                      ? [{ kind: "site" as const, href: safeLink(data.homepage)! }]
                      : []),
                    ...(safeLink(data.repository)
                      ? [{ kind: "repository" as const, href: safeLink(data.repository)! }]
                      : []),
                  ]}
                >
                  <DownloadsChart projectId={projectId} name={data.name} />
                  <Collaborators
                    projectId={projectId}
                    name={data.name}
                    maintainers={data.maintainers}
                  />
                </InfoColumn>
              }
            >
              <header className="flex flex-col gap-1">
                <h2 className="flex items-center gap-2 text-xl font-semibold">
                  <PackageLogo projectId={projectId} name={data.name} className="size-7" />
                  <span>
                    {data.name}{" "}
                    <span className="font-mono text-sm font-normal text-muted-foreground">
                      {data.version}
                    </span>
                  </span>
                  {running && (
                    <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-status-waiting/10 px-2 align-middle text-xs leading-5 font-medium text-status-waiting">
                      <Spinner className="size-3" />
                      {t("page.install.tag")}
                    </span>
                  )}
                </h2>
                {data.description && <p className="text-sm">{data.description}</p>}
                {data.deprecated && (
                  <p className="flex items-start gap-2 text-sm text-status-waiting">
                    <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                    {data.deprecated}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  {[
                    data.types === "included" ? t("page.types.included") : t("page.types.none"),
                    data.weeklyDownloads === null
                      ? undefined
                      : t("page.downloads", {
                          count: data.weeklyDownloads.toLocaleString(i18n.language),
                        }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {here && (
                  <p className="text-xs text-muted-foreground">
                    {t("page.installedIn", {
                      where: here.target === "." ? t("page.projectRoot") : here.target,
                    })}
                    {aliased && ` · ${t("page.alias", { alias: here.name })}`}
                    {usage.data && ` · ${t("page.usedIn", { count: importers.length })}`}
                  </p>
                )}
              </header>
              <PageTabs
                label={t("page.tabs")}
                value={part}
                onChange={setPart}
                tabs={[
                  {
                    value: "readme",
                    label: t("page.readme"),
                    content: data.readme ? (
                      <Readme source={data.readme} repository={githubRepository(data.repository)} />
                    ) : (
                      <p className="text-sm text-muted-foreground">{t("page.noReadme")}</p>
                    ),
                  },
                  {
                    value: "versions",
                    label: t("page.versions"),
                    content: (
                      <VersionList
                        rows={data.versions.map((entry) => ({
                          version: entry.version,
                          date: entry.publishedAt,
                          // Only the version this page reads has its advisories: nothing is said of the others.
                          flaws:
                            entry.version === data.version
                              ? (data.advisories?.length ?? 0)
                              : undefined,
                          detail: (
                            <PackageVersionDetail
                              projectId={projectId}
                              name={choice.name}
                              version={entry.version}
                              installed={standsOn}
                              repository={data.repository}
                            />
                          ),
                        }))}
                        installed={standsOn}
                        canSwitch={!blocked}
                        busy={running}
                        onSwitch={(version) => ask(here ? "update" : "add", version)}
                        formatDate={(date) => day(date, timeZone)}
                      />
                    ),
                  },
                  {
                    value: "dependencies",
                    label: t("page.dependencies"),
                    content:
                      Object.keys(data.dependencies).length +
                        Object.keys(data.peerDependencies).length ===
                      0 ? (
                        <p className="text-sm text-muted-foreground">{t("page.noDependencies")}</p>
                      ) : (
                        <PackageDependencies
                          details={data}
                          installed={installed}
                          blocked={blocked}
                          busy={running}
                          onOpen={(name) => onOpenPackage?.(name)}
                          onAdd={(name) => run("add", undefined, name)}
                        />
                      ),
                  },
                  {
                    value: "security",
                    label: t("page.security"),
                    content: (
                      <PackageSecurity
                        details={data}
                        blocked={blocked}
                        busy={running}
                        onFix={(version) => ask(here ? "update" : "add", version)}
                      />
                    ),
                  },
                ]}
              />
            </DetailLayout>
          </div>
          <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t px-6 py-3">
            {blocked ? (
              <p className="text-sm text-muted-foreground">{blocked}</p>
            ) : asking ? (
              <div
                role="alertdialog"
                aria-label={t(`page.confirm.${asking}.title`)}
                className="flex w-full flex-col gap-2"
              >
                <p className="flex items-start gap-2 text-sm font-medium">
                  <TriangleAlert
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-status-waiting"
                  />
                  {asking === "flaw"
                    ? t("page.confirm.flaw.title", { name: data.name, version: data.version })
                    : t("page.confirm.imports.title", { count: importers.length, name: data.name })}
                </p>
                {asking === "flaw" && criticalFlaw && (
                  <p className="text-sm text-muted-foreground">{criticalFlaw.title}</p>
                )}
                {asking === "imports" && (
                  <ul className="font-mono text-xs text-muted-foreground">
                    {importers.slice(0, 5).map((importer) => (
                      <li key={importer.path}>
                        {importer.path}:{importer.line}
                      </li>
                    ))}
                    {importers.length > 5 && (
                      <li>{t("page.confirm.imports.more", { count: importers.length - 5 })}</li>
                    )}
                  </ul>
                )}
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setAsking(undefined)}>
                    {t("page.confirm.cancel")}
                  </Button>
                  {asking === "flaw" && data.fixedVersion && (
                    <Button
                      onClick={() => {
                        setAsking(undefined);
                        run(here ? "update" : "add", data.fixedVersion ?? undefined);
                      }}
                    >
                      {t(here ? "page.confirm.flaw.updateFixed" : "page.confirm.flaw.addFixed", {
                        version: data.fixedVersion,
                      })}
                    </Button>
                  )}
                  <Button
                    variant={
                      asking === "flaw"
                        ? data.fixedVersion
                          ? "outline"
                          : "default"
                        : "destructive"
                    }
                    onClick={() => {
                      const kind = asking;
                      setAsking(undefined);
                      if (kind === "imports") run("remove");
                      else run(here ? "update" : "add", data.version);
                    }}
                  >
                    {asking === "flaw"
                      ? here
                        ? t("page.confirm.flaw.updateAnyway")
                        : t("page.confirm.flaw.addAnyway")
                      : t("page.confirm.imports.removeAnyway")}
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <label className="flex items-center gap-2 text-sm">
                  {t("page.install.where")}
                  <Select value={chosen} onChange={(event) => setTarget(event.target.value)}>
                    {targets.map((entry) => (
                      <option key={entry} value={entry}>
                        {entry === "." ? t("installed.root") : entry}
                      </option>
                    ))}
                  </Select>
                </label>
                {!here && (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={dev} onChange={(event) => setDev(event.target.checked)} />
                    {t("page.install.dev")}
                  </label>
                )}
                {admin && Object.keys(data.installScripts).length > 0 && (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={allow}
                      onChange={(event) => setAllow(event.target.checked)}
                    />
                    {t("page.install.allowScripts")}
                  </label>
                )}
                {here ? (
                  <>
                    <Button
                      // An admin who ticks « allow scripts » may apply it to the version in place: the
                      // script an earlier change blocked is decided again, nothing else changes.
                      disabled={running || (sameVersion && !(admin && allow))}
                      onClick={() => ask("update", data.version)}
                    >
                      {running && action === "update" && <Spinner />}
                      {running && action === "update"
                        ? t("page.install.updating", { where: chosen })
                        : sameVersion && !(admin && allow)
                          ? t("page.install.sameVersion")
                          : t("page.install.update", { where: chosen })}
                    </Button>
                    <Button variant="outline" disabled={running} onClick={() => ask("remove")}>
                      {running && action === "remove" && <Spinner />}
                      {running && action === "remove"
                        ? t("page.install.removing")
                        : t("page.install.remove")}
                    </Button>
                  </>
                ) : (
                  <Button disabled={running} onClick={() => ask("add", data.version)}>
                    {running && <Spinner />}
                    {running
                      ? t("page.install.adding", { where: chosen })
                      : t("page.install.add", { where: chosen })}
                  </Button>
                )}
                <p role="status" className="text-sm text-muted-foreground">
                  {running
                    ? slow
                      ? t("page.install.slow")
                      : t("page.install.running")
                    : change.isError
                      ? `${t("page.install.failed")} ${repositoryRefusal(change.error)}`
                      : change.isSuccess
                        ? change.data.drafts.length === 0
                          ? change.data.restored
                            ? t("page.install.restored")
                            : t("page.install.nothing")
                          : change.data.installed
                            ? t("page.install.done")
                            : t("page.install.doneNotInstalled")
                        : ""}
                </p>
                {change.isError && change.variables && (
                  <Button
                    variant="outline"
                    onClick={() => change.mutate(change.variables, { onSettled: refreshed })}
                  >
                    {t("page.install.retry")}
                  </Button>
                )}
                {running && <BusyBar className="basis-full" />}
                {change.isSuccess && change.data.drafts[0] && (
                  <Button
                    variant="ghost"
                    disabled={discard.isPending}
                    onClick={() => {
                      const first = change.data.drafts[0];
                      if (!first) return;
                      // The drafts of one change are given up together, the script's decision too.
                      discard.mutate(
                        { projectId, params: { branch, path: first.path } },
                        {
                          onSettled: () => {
                            change.reset();
                            refreshed();
                          },
                        },
                      );
                    }}
                  >
                    {t("page.install.cancel")}
                  </Button>
                )}
              </>
            )}
          </footer>
        </>
      )}
    </div>
  );
}
