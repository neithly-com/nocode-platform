import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { useReadEnvironmentPlan } from "#src/api/generated/api";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { OutageCard, useOutage } from "#src/components/environment-outage";
import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import { EventDrawer } from "#src/components/event-drawer";
import { EventsList } from "#src/components/events-list";
import { FacetMenu } from "#src/components/facet-menu";
import { eventsOf, type FluxEvent, fluxGraph } from "#src/components/flux/graph";
import { ListHead, SearchField } from "#src/components/list-head";
import { LoadError, Loading, StaleNotice, toolFailed } from "#src/components/load-state";
import { LocalGated } from "#src/components/local-gated";
import { describesNoWorkflow, NoWorkflowState } from "#src/components/no-workflow-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { type Crumb, PageHeader } from "#src/components/page-header";
import { usePlanFollowsDev } from "#src/components/plan-follows-dev";
import type { EnvironmentPlace } from "#src/lib/links";

export const Route = createFileRoute("/projects/$project/environments/$environment/events/")({
  // The event whose drawer is open, by its name: a link, a reload or Back lands on it.
  validateSearch: z.object({ event: z.string().optional().catch(undefined) }),
  component: GatedEventsPage,
});

/** The facets of the list, each what an event must have to stay. */
const FACETS = {
  unused: (event: FluxEvent) => event.listeners.length === 0 && event.waiters.length === 0,
  unemitted: (event: FluxEvent) => event.emitters.length === 0,
  awaited: (event: FluxEvent) => event.waiters.length > 0,
};
type Facet = keyof typeof FACETS;

/**
 * The events of an environment, a row each: what emits it, what it starts, what waits for it, as
 * each API describes itself; those declared that nothing uses yet too.
 */
function EventsPage() {
  const { t } = useTranslation(["events", "common"]);
  const params = Route.useParams();
  const page = useEnvironmentPage(params, () => [{ label: t("common:nav.events") }]);
  const { project, environment, place, crumbs } = page;

  if (!project || !environment || !place) {
    return <EnvironmentUnread page={page} name={t("common:nav.events")} error={t("loadFailed")} />;
  }
  return (
    <EventsBody
      key={`${place.projectId}/${place.environmentId}`}
      project={project}
      environment={environment}
      place={place}
      crumbs={crumbs}
    />
  );
}

function EventsBody({
  project,
  environment,
  place,
  crumbs,
}: {
  project: Project;
  environment: Environment;
  place: EnvironmentPlace;
  crumbs: Crumb[];
}) {
  const { t } = useTranslation(["events", "common"]);
  const navigate = Route.useNavigate();
  const { event: chosen } = Route.useSearch();
  const [typed, setTyped] = useState("");
  const [facets, setFacets] = useState<Facet[]>([]);
  // The descriptions alone: what each workflow emits, listens to and waits for. How the workflows
  // are doing is the Workflows page's.
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  // A deploy of Dev that adds or removes an event shows without a reload (#456).
  usePlanFollowsDev(place, environment);
  const { health, outage } = useOutage(place, environment);
  const graph = useMemo(
    () =>
      fluxGraph({
        applications: project.applications,
        environment,
        plan: plan.data,
        workflows: undefined,
        health: undefined,
      }),
    [project.applications, environment, plan.data],
  );
  const events = useMemo(() => eventsOf(graph, plan.data), [graph, plan.data]);
  const shown = useMemo(() => {
    const words = typed.trim().toLowerCase();
    return events.filter(
      (event) =>
        (words === "" ||
          event.name.toLowerCase().includes(words) ||
          (event.label ?? "").toLowerCase().includes(words)) &&
        facets.every((facet) => FACETS[facet](event)),
    );
  }, [events, typed, facets]);
  const open = (name: string | undefined) =>
    void navigate({ search: name === undefined ? {} : { event: name } });
  const drawn = events.find((event) => event.name === chosen);
  const apis = graph.boxes.filter((box) => box.kind === "api");
  // An API whose description could not be read: its events are not known, which the page says.
  const unread = apis.filter((box) => !box.described);
  // With no workflow at all, that is why there is no event.
  const noWorkflow = describesNoWorkflow(plan.data);

  return (
    <>
      <PageTitle parts={[t("common:nav.events"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <ListHead
          title={t("common:nav.events")}
          search={
            plan.data && apis.length > 0 && events.length > 0 ? (
              <SearchField label={t("search")} maxLength={200} value={typed} onChange={setTyped} />
            ) : undefined
          }
          filters={
            plan.data && apis.length > 0 && events.length > 0 ? (
              <FacetMenu
                label={t("facets.label")}
                values={facets}
                options={(Object.keys(FACETS) as Facet[]).map((facet) => ({
                  value: facet,
                  label: t(`facets.${facet}`),
                }))}
                onChange={(values) => setFacets(values as Facet[])}
              />
            ) : undefined
          }
          note={
            plan.data && apis.length > 0
              ? t("common:counts.event", { count: events.length })
              : undefined
          }
        />
        <StaleNotice query={plan} why={toolFailed()}>
          {t("stale")}
        </StaleNotice>
        {outage ? (
          <OutageCard
            outage={outage}
            project={project}
            environment={environment}
            place={place}
            onRetry={health.refetch}
          />
        ) : plan.data === undefined ? (
          plan.isError ? (
            <LoadError onRetry={plan.refetch}>{t("unreadAll")}</LoadError>
          ) : (
            <Loading>{t("loading")}</Loading>
          )
        ) : apis.length === 0 ? (
          <OutageCard
            outage={{ kind: "none" }}
            project={project}
            environment={environment}
            place={place}
            onRetry={health.refetch}
          />
        ) : (
          <>
            {unread.length > 0 && (
              <p className="text-sm text-status-waiting">
                {t("unread", {
                  count: unread.length,
                  names: unread.map((box) => box.application!.name).join(", "),
                })}
              </p>
            )}
            {events.length === 0 && noWorkflow ? (
              <NoWorkflowState
                tab="events"
                environment={environment.name}
                project={project.slug}
                deployedByTool={environment.deployedByTool}
              />
            ) : events.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("empty", { name: environment.name })}
              </p>
            ) : (
              <>
                {shown.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("noMatch")}</p>
                ) : (
                  <EventsList
                    events={shown}
                    place={place}
                    apps={apis.length > 1}
                    selected={chosen}
                    onOpen={open}
                  />
                )}
              </>
            )}
          </>
        )}
      </PageBody>
      {drawn && (
        <EventDrawer
          event={drawn}
          place={place}
          apps={apis.length > 1}
          onClose={() => open(undefined)}
        />
      )}
    </>
  );
}

/** Local not linked: its setup in place of the page. */
function GatedEventsPage() {
  return (
    <LocalGated page="events">
      <EventsPage />
    </LocalGated>
  );
}
