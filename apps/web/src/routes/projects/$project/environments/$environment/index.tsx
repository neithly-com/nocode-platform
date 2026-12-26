import { createFileRoute, Link } from "@tanstack/react-router";
import { Settings } from "lucide-react";
import { useTranslation, Trans } from "react-i18next";

import { useReadDev, useReadEnvironmentPlan } from "#src/api/generated/api";
import { DevDeployment } from "#src/components/dev-deployment";
import { OutageCard, useOutage } from "#src/components/environment-outage";
import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import { LoadError, Loading, StaleNotice } from "#src/components/load-state";
import { LocalLink, useLocalKey } from "#src/components/local-link";
import { describesNoWorkflow } from "#src/components/no-workflow-state";
import {
  ApplicationCards,
  HealthBand,
  RunsByApplication,
} from "#src/components/overview/environment-blocks";
import { MissingVariables } from "#src/components/overview/missing-variables";
import { RecentFailures } from "#src/components/overview/recent-failures";
import { RunCharts, STATS_REVISION } from "#src/components/overview/run-charts";
import { Tiles } from "#src/components/overview/tiles";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { HeaderAction, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { Time } from "#src/components/time";
import { buttonVariants } from "#src/components/ui/button";
import { sentenceLink } from "#src/components/ui/text-link";
import {
  connectedDeployments,
  lacksKey,
  lastUpOf,
  staleHealth,
  unverified,
} from "#src/lib/environment";
import { environmentSettingsLink, runsLink } from "#src/lib/links";
import { lastLocalHealth } from "#src/lib/local/relay";
import { useCanWrite } from "#src/lib/rights";
import { cn } from "#src/lib/utils";

// In `$environment/index.tsx` and not `$environment.tsx`: a route file whose name starts with
// `$` reloads the page of a browser test as it renders.
export const Route = createFileRoute("/projects/$project/environments/$environment/")({
  component: EnvironmentPage,
});

function EnvironmentPage() {
  const { t } = useTranslation(["dashboard", "common"]);
  const canWrite = useCanWrite();
  const params = Route.useParams();
  const page = useEnvironmentPage(params, () => [{ label: t("common:nav.dashboard") }]);
  const { project, environment, place, ids, crumbs } = page;
  const { health, outage } = useOutage(place, environment);
  const dev = useReadDev(place?.projectId ?? "", place?.environmentId ?? "", {
    query: { enabled: outage !== undefined && environment?.deployedByTool === true, retry: false },
  });
  // Its ids once the list of the projects names them: the address gives the identifiers.
  // Local (ADR 0020): read by this browser, once it has the key.
  const key = useLocalKey(ids.projectId, ids.environmentId);
  // Unread because the code declares no workflow: nothing is down, the page says so as the other
  // tabs do (H5, 23 Dec).
  const plan = useReadEnvironmentPlan(ids.projectId, ids.environmentId, {
    query: {
      retry: false,
      staleTime: 60_000,
      enabled: place !== undefined && health.data?.environment.state === "unread",
    },
  });

  if (!project || !environment || !place) {
    return <EnvironmentUnread page={page} name={t("common:words.environment")} />;
  }

  const local = environment.readByBrowser;
  // Local not started: nothing answers on this machine. Its last values, greyed.
  const asleep =
    local &&
    health.data?.environment.state !== "up" &&
    health.data?.applications.every((application) => application.state === "unreachable") === true;
  const last = asleep ? lastLocalHealth(place.environmentId) : null;
  // Until this browser has the key, the card that links Local says it all; asleep, the card too,
  // when nothing was ever read.
  // Local not linked yet: the page is its setup alone, centred, with no heading above it.
  const unlinked = local && key === null;
  const hidden = unlinked || (asleep && last === null);
  const data = last ?? health.data;
  // From the last check that answered: one that fails after it keeps the page, said stale.
  const up = lastUpOf(data);
  // Every API that answered nothing: what the first one says, and the key or address to mend.
  const unread =
    !asleep && data?.environment.state === "unread" ? data.environment.message : undefined;
  const noWorkflow = unread !== undefined && describesNoWorkflow(plan.data);
  // One card in place of everything when nothing answers; asleep, Local has its own.
  // With web apps that answer and no API, the dashboard has them to show.
  const webOnly = outage?.kind === "none" && (data?.applications.length ?? 0) > 0;
  const down = hidden || asleep || webOnly ? undefined : outage;
  // The deploy of Dev stays under the card when it failed or waits, which says why nothing
  // answers, and with no application deployed: it is where to deploy one.
  const deployKept =
    down?.kind === "none" ||
    dev.data?.job?.status === "failed" ||
    dev.data?.job?.held !== undefined;
  // Where a refused key or a wrong address is mended; not Dev's, which are the tool's.
  const toSettings =
    environment.deployedByTool || !canWrite ? undefined : (
      <Link {...environmentSettingsLink(ids)} className={buttonVariants({ variant: "ghost" })}>
        {t("page.openSettings")}
      </Link>
    );
  return (
    <>
      <PageTitle parts={[t("common:nav.dashboard"), environment.name, project.name]} />
      <PageHeader
        crumbs={crumbs}
        environment={environment}
        actions={
          <HeaderAction
            icon={<Settings aria-hidden />}
            label={t("common:nav.environmentSettings")}
            link={environmentSettingsLink(ids)}
          />
        }
      />
      <PageBody
        className={
          unlinked
            ? "min-h-[calc(100dvh-var(--header-h))] items-center justify-center gap-6"
            : "gap-6"
        }
      >
        {!unlinked && (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <PageHeading>{t("common:nav.dashboard")}</PageHeading>
            {data && !hidden && !down && (
              <span className="text-xs text-muted-foreground">
                <Trans
                  t={t}
                  i18nKey="page.read"
                  components={{ when: <Time value={data.checkedAt} /> }}
                />
              </span>
            )}
          </div>
        )}

        {down && (
          <OutageCard
            outage={down}
            project={project}
            environment={environment}
            place={place}
            onRetry={health.refetch}
            deploymentShown={deployKept}
            onDashboard
          />
        )}

        {/* Dev: what the executor runs, read apart from its health, which says nothing when
            Dev does not answer, and its deploy says why. */}
        {environment.deployedByTool && (!down || deployKept) && (
          <DevDeployment
            projectId={place.projectId}
            projectSlug={project.slug}
            environmentId={place.environmentId}
          />
        )}

        {local && (
          <LocalLink
            projectId={place.projectId}
            environmentId={place.environmentId}
            applications={connectedDeployments(environment).flatMap((deployment) => {
              const application = project.applications.find(
                (candidate) => candidate.id === deployment.applicationId,
              );
              return application ? [{ name: application.name, url: deployment.url }] : [];
            })}
            unreachable={asleep}
            checkedAt={health.data?.checkedAt}
            onRetry={() => void health.refetch()}
          />
        )}

        {hidden || down ? null : !data ? (
          health.isError ? (
            <LoadError onRetry={health.refetch} actions={toSettings}>
              {!lacksKey(project, environment)
                ? `${unverified()}.`
                : environment.deployedByTool
                  ? t("page.keyLost", { environment: environment.name })
                  : t("page.keyMissing", { environment: environment.name })}
            </LoadError>
          ) : (
            <Loading>{t("common:checkingEnvironment")}</Loading>
          )
        ) : (
          <div
            className={asleep ? "flex flex-col gap-6 opacity-50 grayscale" : "contents"}
            inert={asleep}
            aria-label={asleep ? t("page.lastLocalValues") : undefined}
            role={asleep ? "group" : undefined}
          >
            {/* Asleep, Local says already that these are its last values. */}
            {!asleep && (
              <StaleNotice query={health} why={unverified()}>
                {staleHealth()}
              </StaleNotice>
            )}
            {asleep && (
              <p className="text-sm text-muted-foreground">
                <Trans
                  t={t}
                  i18nKey="page.lastValues"
                  components={{ when: <Time value={last!.checkedAt} /> }}
                />
              </p>
            )}
            {noWorkflow && (
              <p className="text-sm text-muted-foreground">
                {t("common:noWorkflowState.heading", { name: environment.name })}.{" "}
                {t("common:noWorkflowState.needs.runs")}
              </p>
            )}
            {unread !== undefined && !noWorkflow && (
              // Its APIs answer, their runs do not read.
              <LoadError onRetry={health.refetch} detail={unread} actions={toSettings}>
                {t("page.runsUnread")}
              </LoadError>
            )}
            <>
              <HealthBand ids={ids} health={data} noWorkflow={noWorkflow} />
              {/* Local is read by the browser: the tool never calls it, nor asks it which variables it lacks. */}
              {up && !local && <MissingVariables ids={ids} project={project} />}
              {up && (
                <section aria-labelledby="runs" className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <div className="flex flex-wrap items-baseline gap-x-3">
                      <h2 id="runs" className="text-base font-semibold">
                        {t("common:nav.runs")}
                      </h2>
                      <p className="text-sm text-muted-foreground">{t("page.whatIsARun")}</p>
                    </div>
                    <Link {...runsLink(ids)} className={cn("hit-area text-sm", sentenceLink)}>
                      {t("page.allRuns")}
                    </Link>
                  </div>
                  <Tiles state={up} />
                  <RunsByApplication project={project} health={data} />
                </section>
              )}
              {/* Read live: nothing to show of them while Local sleeps. */}
              {up && !asleep && <RunCharts ids={ids} up={up} />}
              {/* The failures grouped by the charts from revision 8 (P5 A), the last ones before. */}
              {up && !asleep && up.revision < STATS_REVISION && (
                <RecentFailures ids={ids} state={up} />
              )}
              <ApplicationCards
                project={project}
                ids={ids}
                environmentName={environment.name}
                health={data}
                noWorkflow={noWorkflow}
              />
            </>
          </div>
        )}
      </PageBody>
    </>
  );
}
