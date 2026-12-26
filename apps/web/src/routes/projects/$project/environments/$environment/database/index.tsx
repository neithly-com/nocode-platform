import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { useReadEnvironmentTables } from "#src/api/generated/api";
import type { AdminTablesTablesItem, Environment, Project } from "#src/api/generated/api.schemas";
import { DataView } from "#src/components/database/data-view";
import { McdView } from "#src/components/database/mcd-view";
import { OutageCard, useDeploying } from "#src/components/environment-outage";
import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import { useExtensionTables } from "#src/components/extensions/extension-tag";
import { LoadError, Loading, StaleNotice } from "#src/components/load-state";
import { LocalGated } from "#src/components/local-gated";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { PageTabs } from "#src/components/ui/page-tabs";
import {
  dataFilterNodeSchema,
  filterDepth,
  MAX_FILTER_DEPTH,
  MAX_FILTER_ITEMS,
} from "#src/lib/data/filter-tree";
import { lastUpOf, outageOf, staleHealth, unverified } from "#src/lib/environment";
import type { EnvironmentPlace } from "#src/lib/links";
import { failureOf, problemOf, retryUnlessEnvironment } from "#src/lib/runs/runs";

const DATABASE_TABS = ["data", "mcd"] as const;
type DatabaseTab = (typeof DATABASE_TABS)[number];

export const Route = createFileRoute("/projects/$project/environments/$environment/database/")({
  // The tab shown (none: Données), and what the tab Données reads: its table, its page, its sort
  // and its filters, so that a link, a reload or Back lands on the same rows.
  validateSearch: z.object({
    tab: z.enum(DATABASE_TABS).optional().catch(undefined),
    table: z.string().optional().catch(undefined),
    page: z.number().int().min(2).optional().catch(undefined),
    sort: z.string().optional().catch(undefined),
    order: z.enum(["asc", "desc"]).optional().catch(undefined),
    filters: z
      .array(dataFilterNodeSchema)
      .max(MAX_FILTER_ITEMS)
      .refine((nodes) => filterDepth(nodes) <= MAX_FILTER_DEPTH)
      .optional()
      .catch(undefined),
  }),
  component: GatedDatabasePage,
});

type Health = ReturnType<typeof useEnvironmentHealth>;

/**
 * What every tab reads the database by: a check of the environment that found an API up (its runs
 * read or not). Before
 * it, while it fails with nothing kept, or with no API up, the tab says so; a later check that
 * fails keeps the tab, and says it above.
 */
function ThroughAnApi({
  health,
  environment,
  project,
  place,
  children,
}: {
  health: Health;
  environment: Environment;
  project: Project;
  place: EnvironmentPlace;
  children: (up: { revision: number }) => ReactNode;
}) {
  const { t } = useTranslation(["database", "common"]);
  const deploying = useDeploying(
    place.projectId,
    environment,
    outageOf(health.data, false) !== undefined,
  );
  const outage = outageOf(health.data, deploying);
  if (outage) {
    return (
      <OutageCard
        outage={outage}
        project={project}
        environment={environment}
        place={place}
        onRetry={health.refetch}
      />
    );
  }
  if (!health.data) {
    return health.isError ? (
      <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
    ) : (
      <Loading>{t("common:checkingEnvironment")}</Loading>
    );
  }
  // The tables are read from any API that serves them, runs or not: an environment whose code
  // declares no workflow reads no runs (« unread »), and its API answers all the same.
  const answering = health.data.applications.find(
    (application) => application.http === null && application.state === "up",
  );
  const up =
    lastUpOf(health.data) ??
    (health.data.environment.state === "unread" && answering
      ? // 0 when the API gave none: the revision only gates features and words the « outdated »
        // answer, which the server itself raises.
        { revision: answering.revision ?? 0 }
      : undefined);
  return (
    <>
      <StaleNotice query={health} why={unverified()}>
        {staleHealth()}
      </StaleNotice>
      {up ? (
        children(up)
      ) : (
        // An API is there, and does not answer: the one to wait for or to mend.
        <p className="text-sm text-muted-foreground">
          {t("noApi", { environment: environment.name })}
        </p>
      )}
    </>
  );
}

/**
 * The tables of the code, as an API of the environment describes them (revision 6), for the tabs
 * Données and MCD: an older project says so, with the revision it serves.
 */
function WithTables({
  ids,
  revision,
  children,
}: {
  ids: EnvironmentPlace;
  revision: number;
  /** The tables, and whether the API of the project writes their rows here. */
  children: (tables: AdminTablesTablesItem[], writes: boolean) => ReactNode;
}) {
  const { t } = useTranslation("database");
  const tables = useReadEnvironmentTables(ids.projectId, ids.environmentId, {
    query: { retry: retryUnlessEnvironment },
  });
  if (!tables.data) {
    if (!tables.isError) {
      return <Loading>{t("loading")}</Loading>;
    }
    if (problemOf(tables.error) === "outdated") {
      return <p className="text-sm text-muted-foreground">{t("outdated", { revision })}</p>;
    }
    return <LoadError onRetry={tables.refetch}>{failureOf(tables.error)}</LoadError>;
  }
  return (
    <>
      <StaleNotice query={tables}>{t("stale")}</StaleNotice>
      {children(tables.data.tables, tables.data.writes)}
    </>
  );
}

/**
 * The database of an environment, which its APIs share, in two tabs: its data, the rows of each
 * table of the code; its MCD, those tables and their relations drawn.
 */
function DatabasePage() {
  const { t } = useTranslation(["database", "common"]);
  const params = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const page = useEnvironmentPage(params, () => [{ label: t("common:nav.database") }]);
  const { project, environment, place, crumbs } = page;
  const health = useEnvironmentHealth(place);
  const fromExtensions = useExtensionTables(place?.projectId ?? "", environment?.branch);

  if (!project || !environment || !place) {
    return <EnvironmentUnread page={page} name={t("common:nav.database")} error={t("failed")} />;
  }

  const tab: DatabaseTab = search.tab ?? "data";
  const tables = (
    content: (tables: AdminTablesTablesItem[], writes: boolean, revision: number) => ReactNode,
  ) => (
    <ThroughAnApi health={health} environment={environment} project={project} place={place}>
      {(up) => (
        <WithTables ids={place} revision={up.revision}>
          {(described, writes) => content(described, writes, up.revision)}
        </WithTables>
      )}
    </ThroughAnApi>
  );
  return (
    <>
      <PageTitle parts={[t("common:nav.database"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <PageHeading>{t("common:nav.database")}</PageHeading>
        <PageTabs
          label={t("tabs.label")}
          value={tab}
          onChange={(next) =>
            void navigate({
              // Another tab keeps what Données reads: back to it, the same rows.
              search: (previous) => ({ ...previous, tab: next === "data" ? undefined : next }),
            })
          }
          tabs={[
            {
              value: "data",
              label: t("tabs.data"),
              content: tables((described, writes, revision) => (
                <DataView
                  ids={place}
                  revision={revision}
                  project={project.slug}
                  branch={environment.branch ?? undefined}
                  environment={environment.name}
                  tables={described}
                  extensionTables={fromExtensions}
                  writes={writes}
                  isProtected={environment.protected}
                  search={search}
                  onSearch={(next) =>
                    void navigate({
                      search: { ...next, tab: undefined },
                      // Another table is another screen, which Back leaves one at a time; its
                      // page, sort and filters refine the same screen.
                      replace: next.table === search.table,
                    })
                  }
                />
              )),
            },
            {
              value: "mcd",
              label: t("tabs.schema"),
              content: tables((described) => (
                <McdView
                  tables={described}
                  extensionTables={fromExtensions}
                  project={project.slug}
                  branch={environment.branch ?? undefined}
                />
              )),
            },
          ]}
        />
      </PageBody>
    </>
  );
}

/** Local not linked: its setup in place of the page. */
function GatedDatabasePage() {
  return (
    <LocalGated page="database">
      <DatabasePage />
    </LocalGated>
  );
}
