import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { useListEnvironmentWorkflows, useReadEnvironmentPlan } from "#src/api/generated/api";
import type { Environment, Project } from "#src/api/generated/api.schemas";
import { OutageCard, useOutage } from "#src/components/environment-outage";
import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import { EventDrawer } from "#src/components/event-drawer";
import { ChainDrawer } from "#src/components/flux/chain-drawer";
import { fluxChains } from "#src/components/flux/chains";
import { FluxChainsView } from "#src/components/flux/chains-view";
import { choiceOf, eventKey, fluxGraph } from "#src/components/flux/graph";
import { FluxGraphView } from "#src/components/flux/graph-view";
import { ListHead } from "#src/components/list-head";
import { LoadError, Loading, StaleNotice } from "#src/components/load-state";
import { LocalGated } from "#src/components/local-gated";
import { describesNoWorkflow, NoWorkflowState } from "#src/components/no-workflow-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { type Crumb, PageHeader } from "#src/components/page-header";
import { Segmented } from "#src/components/ui/segmented";
import { unverified, upOf } from "#src/lib/environment";
import type { EnvironmentPlace } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { useCalls } from "#src/lib/runs/calls";

const search = z.object({
  /** The workflow chosen, whose drawer is open: `wf:<app>/<slug>`. */
  sel: z.string().optional().catch(undefined),
  /** The words of the filter. */
  q: z.string().optional().catch(undefined),
  /** The application whose chains alone are shown, by its slug. */
  app: z.string().optional().catch(undefined),
  /** The view: the graph (by default), or the chains. */
  view: z.enum(["chains"]).optional().catch(undefined),
});

export const Route = createFileRoute("/projects/$project/environments/$environment/flux/")({
  validateSearch: search,
  component: GatedFluxPage,
});

/**
 * The Flux of an environment (R-flux-chaines): the chains of its workflows, from what starts each
 * to the last event, as each API describes itself.
 */
function FluxPage() {
  const { t } = useTranslation(["flow", "common"]);
  const params = Route.useParams();
  const page = useEnvironmentPage(params, () => [{ label: t("common:nav.flow") }]);
  const { project, environment, place, crumbs } = page;

  if (!project || !environment || !place) {
    return <EnvironmentUnread page={page} name={t("common:nav.flow")} error={t("loadFailed")} />;
  }
  return (
    <FluxBody
      key={`${place.projectId}/${place.environmentId}`}
      project={project}
      environment={environment}
      place={place}
      crumbs={crumbs}
    />
  );
}

/** The Flux of an environment that is there: what it reads, and its chains. */
function FluxBody({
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
  const { t } = useTranslation(["flow", "common", "events"]);
  const query = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { health, outage } = useOutage(place, environment);
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000 },
  });
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: { ...environmentQuery, enabled: upOf(health) !== undefined },
  });

  const calls = useCalls(place, upOf(health)?.revision);

  const graph = useMemo(
    () =>
      fluxGraph({
        applications: project.applications,
        environment,
        plan: plan.data,
        workflows: workflows.data,
        calls: calls.data,
        health: health.data,
      }),
    [project.applications, environment, plan.data, workflows.data, calls.data, health.data],
  );
  const model = useMemo(() => fluxChains(graph), [graph]);
  const choice = choiceOf(graph, query.sel);
  // A workflow or an event has a drawer: an old link to an application opens none.
  const row = choice?.kind === "workflow" ? choice.row : undefined;
  const event = choice?.kind === "event" ? choice.event : undefined;
  const chosen = row?.key ?? (event ? eventKey(event.name) : undefined);

  const select = (key: string) =>
    void navigate({ search: (previous) => ({ ...previous, sel: key }) });
  const close = useCallback(() => {
    void navigate({ search: (previous) => ({ ...previous, sel: undefined }) }).then(() => {
      // Back on the card that opened it, as a dialog gives the focus back.
      if (chosen) {
        document
          .querySelector<HTMLElement>(`[data-flux-card="${CSS.escape(chosen)}"]`)
          ?.focus({ preventScroll: true });
      }
    });
  }, [navigate, chosen]);
  // A card chosen by a link (« Le voir dans le flux ») comes into sight.
  useEffect(() => {
    if (chosen) {
      document
        .querySelector<HTMLElement>(`[data-flux-card="${CSS.escape(chosen)}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [chosen]);

  const views = (
    <Segmented
      label={t("views.label")}
      value={query.view ?? "graph"}
      options={[
        { value: "graph", label: t("views.graph") },
        { value: "chains", label: t("views.chains") },
      ]}
      onChange={(value) =>
        void navigate({
          search: (previous) => ({ ...previous, view: value === "chains" ? "chains" : undefined }),
        })
      }
    />
  );
  const summary = `${t("chains", { count: model.chains.length })} · ${t("common:counts.workflow", { count: graph.rows.size })} · ${t("common:counts.event", { count: graph.events.length })}`;
  const ready =
    !outage &&
    health.data !== undefined &&
    !plan.isPending &&
    graph.boxes.length > 0 &&
    (graph.rows.size + graph.events.length > 0 || !describesNoWorkflow(plan.data));

  return (
    <>
      <PageTitle parts={[t("common:nav.flow"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        {!ready && <ListHead title={t("common:nav.flow")} note={summary} />}
        <StaleNotice query={health} why={unverified()}>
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
        ) : health.data === undefined ? (
          health.isError ? (
            <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
          ) : (
            <Loading>{t("events:loading")}</Loading>
          )
        ) : plan.isPending ? (
          <Loading>{t("events:loading")}</Loading>
        ) : graph.boxes.length === 0 ? (
          <OutageCard
            outage={{ kind: "none" }}
            project={project}
            environment={environment}
            place={place}
            onRetry={health.refetch}
          />
        ) : graph.rows.size === 0 && graph.events.length === 0 && describesNoWorkflow(plan.data) ? (
          // Each API described itself and none has a workflow: the first one is what is missing.
          <NoWorkflowState
            tab="flow"
            environment={environment.name}
            project={project.slug}
            deployedByTool={environment.deployedByTool}
          />
        ) : query.view === "chains" ? (
          <FluxChainsView
            projectId={project.id}
            model={model}
            words={query.q ?? ""}
            application={query.app}
            selected={chosen}
            onWords={(words) =>
              void navigate({
                search: (previous) => ({ ...previous, q: words === "" ? undefined : words }),
                replace: true,
              })
            }
            onApplication={(slug) =>
              void navigate({ search: (previous) => ({ ...previous, app: slug }) })
            }
            onSelect={select}
            title={t("common:nav.flow")}
            summary={summary}
            views={views}
          />
        ) : (
          <FluxGraphView
            graph={graph}
            model={model}
            words={query.q ?? ""}
            application={query.app}
            selected={chosen}
            onWords={(words) =>
              void navigate({
                search: (previous) => ({ ...previous, q: words === "" ? undefined : words }),
                replace: true,
              })
            }
            onApplication={(slug) =>
              void navigate({ search: (previous) => ({ ...previous, app: slug }) })
            }
            onSelect={select}
            title={t("common:nav.flow")}
            summary={summary}
            views={views}
          />
        )}
      </PageBody>
      {event && (
        <EventDrawer
          event={event}
          place={place}
          apps={graph.boxes.filter((box) => box.kind === "api").length > 1}
          onClose={close}
        />
      )}
      {row && (
        <ChainDrawer
          row={row}
          graph={graph}
          model={model}
          read={workflows.data?.workflows.find((item) => item.slug === row.slug)}
          place={place}
          project={project.slug}
          branch={environment.branch}
          onSelect={select}
          onClose={close}
        />
      )}
    </>
  );
}

/** Local not linked: its setup in place of the page. */
function GatedFluxPage() {
  return (
    <LocalGated page="flow">
      <FluxPage />
    </LocalGated>
  );
}
