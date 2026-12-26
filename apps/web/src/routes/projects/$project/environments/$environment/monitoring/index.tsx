import { servesAdmin } from "@repo/schemas";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { OutageCard, useOutage } from "#src/components/environment-outage";
import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import { LocalGated } from "#src/components/local-gated";
import { Applications, Monitoring } from "#src/components/monitoring";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { connectedDeployments } from "#src/lib/environment";
import { POLL_MS } from "#src/lib/polling";

export const Route = createFileRoute("/projects/$project/environments/$environment/monitoring/")({
  component: GatedMonitoringPage,
});

/**
 * How an environment is doing (F-monitoring): one environment at a time, the one of the sidebar,
 * as the owner asked on 12 December 2026, not the four side by side.
 */
function MonitoringPage() {
  const { t } = useTranslation(["monitoring", "common"]);
  const params = Route.useParams();
  const page = useEnvironmentPage(params, () => [{ label: t("common:nav.monitoring") }]);
  const { project, environment, place, crumbs } = page;
  const { health, outage: found } = useOutage(place, environment);
  // With no API connected, the project says so before the check of the environment answers: the
  // panels would show only to leave. A check that failed keeps them, to be run again.
  const unconnected =
    project !== undefined &&
    environment !== undefined &&
    !health.isError &&
    health.data === undefined &&
    !connectedDeployments(environment).some((deployment) =>
      project.applications.some(
        (application) => application.id === deployment.applicationId && servesAdmin(application),
      ),
    );
  const outage = found ?? (unconnected ? { kind: "none" as const } : undefined);

  if (!project || !environment || !place) {
    return <EnvironmentUnread page={page} name={t("common:nav.monitoring")} />;
  }
  return (
    <>
      <PageTitle parts={[t("common:nav.monitoring"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-6">
        <div className="flex flex-col gap-1">
          <PageHeading>{t("common:nav.monitoring")}</PageHeading>
          <p className="text-sm text-muted-foreground">
            {t("intro", {
              name: environment.name,
              seconds: POLL_MS.environment / 1000,
            })}
          </p>
        </div>
        {/* Another environment: nothing of the previous one stays. */}
        {outage ? (
          <>
            <OutageCard
              outage={outage}
              project={project}
              environment={environment}
              place={place}
              onRetry={health.refetch}
            />
            {/* A web page that answers while no API does keeps its row. */}
            {health.data?.applications.some((application) => application.http !== null) && (
              <Applications
                project={project}
                environment={environment}
                place={place}
                health={health}
              />
            )}
          </>
        ) : (
          <Monitoring
            key={place.environmentId}
            project={project}
            environment={environment}
            place={place}
            health={health}
          />
        )}
      </PageBody>
    </>
  );
}

/** Local not linked: its setup in place of the page. */
function GatedMonitoringPage() {
  return (
    <LocalGated page="monitoring">
      <MonitoringPage />
    </LocalGated>
  );
}
