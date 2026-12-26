import { keepPreviousData } from "@tanstack/react-query";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import {
  useListEnvironmentRuns,
  useListEnvironmentWorkflows,
  useReadEnvironmentPlan,
  useReadEnvironmentRunFacets,
} from "#src/api/generated/api";
import type { AdminCalls, EnvironmentHealth } from "#src/api/generated/api.schemas";
import { RouteCalls, RunsParts } from "#src/components/calls/route-calls";
import { OutageCard, useOutage } from "#src/components/environment-outage";
import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import type { usePlace } from "#src/components/environment-state";
import { Loading, QueryState, StaleNotice } from "#src/components/load-state";
import { LocalGated } from "#src/components/local-gated";
import { describesNoWorkflow, NoWorkflowState } from "#src/components/no-workflow-state";
import { PageBody, pageColumn, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, PageHeader } from "#src/components/page-header";
import { RunPeek } from "#src/components/run-peek";
import { useOperatorActions } from "#src/components/run/run-actions";
import { LiveToggle } from "#src/components/runs/live-toggle";
import { NewRunsPill } from "#src/components/runs/new-runs-pill";
import { RefreshButton } from "#src/components/runs/refresh-button";
import { RunCards } from "#src/components/runs/run-cards";
import { RowMenu, useRowMenu } from "#src/components/runs/run-row-menu";
import { RunsEmpty } from "#src/components/runs/runs-empty";
import { RunsPager } from "#src/components/runs/runs-pager";
import { RunsTable } from "#src/components/runs/runs-table";
import { RunsToolbar } from "#src/components/runs/runs-toolbar";
import { useHeldRows } from "#src/components/runs/use-held-rows";
import { useRunsKeys } from "#src/components/runs/use-runs-keys";
import { useEnvironmentHealth } from "#src/components/sidebar-place";
import { Button } from "#src/components/ui/button";
import { DrawerEdge, useDrawerWidth } from "#src/components/ui/drawer-edge";
import { useChanged, useChanges } from "#src/lib/editor/changes";
import { lastUpOf } from "#src/lib/environment";
import { type EnvironmentPlace, runLink, workflowLink } from "#src/lib/links";
import { usePreference } from "#src/lib/preferences";
import { CALLS_REVISION, useCalls } from "#src/lib/runs/calls";
import {
  apiConditions,
  apiParams,
  isFiltered,
  readsEveryRun,
  type RunQuery,
  runQuerySchema,
  TEXT_SEARCH_PERIOD,
  withTextPeriod,
} from "#src/lib/runs/run-query";
import { retryUnlessEnvironment } from "#src/lib/runs/runs";
import { focusPageHeading, focusRun, runElement } from "#src/lib/ui/focus";
import { usePhone } from "#src/lib/ui/media";
import { cn } from "#src/lib/utils";

const search = runQuerySchema.extend({
  /** The last run of the previous page. */
  after: z.uuid().optional().catch(undefined),
  /** The run chosen in the list: beside it, over it on a tablet, only marked on a phone. */
  run: z.uuid().optional().catch(undefined),
  /** The calls of the routes, in place of the runs. */
  tab: z.enum(["calls"]).optional().catch(undefined),
});

// In `runs/index.tsx`: the page of a run is `runs/$runId/`.
export const Route = createFileRoute("/projects/$project/environments/$environment/runs/")({
  validateSearch: search,
  // Another environment is another list: nothing of the previous one stays, not even its rows
  // shown while the new ones load.
  remountDeps: ({ params }) => params,
  component: GatedRunsPage,
});

type Place = ReturnType<typeof usePlace>;

/**
 * The runs of an environment, once the list of the projects gives its place; until then, that it
 * loads, that it failed, or that the environment is not there.
 */
function RunsPage() {
  const { t } = useTranslation(["runs", "common"]);
  const params = Route.useParams();
  const page = useEnvironmentPage(params, () => [{ label: t("common:nav.runs") }]);
  const { project, environment, place } = page;

  if (!project || !environment || !place) {
    return (
      <EnvironmentUnread
        page={page}
        name={t("common:nav.runs")}
        loading={t("loading")}
        error={t("loadFailed")}
      />
    );
  }

  return <RunsAndCalls place={place} project={project} environment={environment} />;
}

/**
 * The runs of an environment, or the calls of its routes, which leave none (ADR 0074). An app that
 * does not count them apart has its runs alone, as it always had.
 */
function RunsAndCalls({
  place,
  project,
  environment,
}: {
  place: EnvironmentPlace;
  project: NonNullable<Place["project"]>;
  environment: NonNullable<Place["environment"]>;
}) {
  const { t } = useTranslation("common");
  const { tab } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const health = useEnvironmentHealth(place);
  const up = lastUpOf(health.data);
  const calls = useCalls(place, up?.revision);
  const workflows = useListEnvironmentWorkflows(place.projectId, place.environmentId, {
    query: { retry: retryUnlessEnvironment, enabled: tab === "calls" },
  });
  const plan = useReadEnvironmentPlan(place.projectId, place.environmentId, {
    query: { retry: false, staleTime: 60_000, enabled: tab === "calls" },
  });
  // As their descriptions name them: the database may not know a workflow that leaves no run.
  const names = useMemo(
    () =>
      new Map([
        ...(workflows.data?.workflows ?? []).map((item) => [item.slug, item.name] as const),
        ...(plan.data?.applications ?? []).flatMap((application) =>
          (application.plan?.workflows ?? []).map((item) => [item.slug, item.name] as const),
        ),
      ]),
    [workflows.data, plan.data],
  );
  const counted = up !== undefined && up.revision >= CALLS_REVISION;
  const total = calls.data?.workflows.reduce(
    (sum, row) => sum + row.completed + row.refused + row.failed,
    0,
  );
  const parts = counted ? (
    <RunsParts
      part={tab ?? "runs"}
      runs={up.recent?.runs ?? 0}
      calls={total ?? up.recent?.calls?.total ?? 0}
      onPart={(part) => void navigate({ search: part === "calls" ? { tab: "calls" } : {} })}
    />
  ) : undefined;
  if (tab !== "calls" || (!counted && !health.isPending)) {
    return (
      <RunsList
        place={place}
        project={project}
        environment={environment}
        parts={parts}
        calls={calls.data}
      />
    );
  }
  return (
    <>
      <PageTitle parts={[t("nav.runs"), environment.name]} />
      <PageHeader
        crumbs={environmentCrumbs(
          place,
          { project: project.name, environment: environment.name, missing: false },
          { label: t("nav.runs") },
        )}
        environment={environment}
      />
      <PageBody className="gap-3">
        <RouteCalls place={place} calls={calls} names={names} parts={parts} />
      </PageBody>
    </>
  );
}

/**
 * The revision of the admin API that the last health to find the environment up gave: a later one
 * that fails, or finds it down, keeps it, and the list keeps its conditions.
 */
function useUpRevision(health: EnvironmentHealth | undefined) {
  const read = lastUpOf(health)?.revision;
  const [pinned, setPinned] = useState(read);
  // During the render: the list asks its conditions in the same one.
  if (read !== undefined && read !== pinned) {
    setPinned(read);
  }
  return read ?? pinned;
}

/**
 * The runs of an environment, the most recent first, a page at a time, live on the first page. On a
 * phone, cards that open the page of their run; from a tablet, a table, and the chosen run in a
 * pane: over the list up to a laptop (it keeps its width, and goes on scrolling behind), beside it
 * from 1280 px.
 */
function RunsList({
  place: ids,
  project,
  environment,
  parts,
  calls,
}: {
  place: EnvironmentPlace;
  project: NonNullable<Place["project"]>;
  environment: NonNullable<Place["environment"]>;
  /** The way to the calls of the routes, where the app counts them. */
  parts: ReactNode;
  calls: AdminCalls | undefined;
}) {
  const { t } = useTranslation(["runs", "common"]);
  const projectName = project.name;
  const query = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const router = useRouter();
  // The two preferences it reads, not all: folding the sidebar or changing the theme does not
  // render the list again.
  const pace = usePreference((preferences) => preferences.live);
  const pageSize = usePreference((preferences) => preferences.pageSize);
  const phone = usePhone();
  const { projectId, environmentId } = ids;

  // What the list asks, as the address says it: its conditions alone, never the rest of the
  // address. A project before revision 3 is asked what it reads.
  const filters: RunQuery = useMemo(() => runQuerySchema.parse(query), [query]);
  const { health, outage } = useOutage(ids, environment);
  const revision = useUpRevision(health.data);
  // The list waits for the revision: asked before it, a project of revision 3 would be asked what
  // an older one reads, and the page would say it does not read the rest.
  const settled = revision !== undefined || health.data !== undefined || health.isError;
  const full = settled ? (revision ?? 0) >= 3 : undefined;
  const said = JSON.stringify(filters);
  // A span back from now is read once for these filters: the list keeps its window as it reads
  // again, live.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => Date.now(), [said]);
  const conditions = full
    ? apiParams(filters, now)
    : { workflow: filters.workflow?.split(",")[0], status: filters.status?.split(",")[0] };

  const live = pace > 0 && query.after === undefined;
  const runs = useListEnvironmentRuns(
    projectId,
    environmentId,
    {
      ...conditions,
      after: query.after,
      limit: pageSize,
    },
    {
      query: {
        enabled: settled,
        retry: retryUnlessEnvironment,
        placeholderData: keepPreviousData,
        refetchInterval: live ? pace * 1000 : false,
      },
    },
  );
  const workflows = useListEnvironmentWorkflows(projectId, environmentId, {
    query: { retry: retryUnlessEnvironment },
  });
  // A run names its workflow by its slug; the list shows its name, as the list of the workflows
  // does, and the slug of a workflow no longer described.
  const names = useMemo(
    () => new Map((workflows.data?.workflows ?? []).map((item) => [item.slug, item.name])),
    [workflows.data],
  );
  // How many runs each value of a facet gives: revision 3.
  const facets = useReadEnvironmentRunFacets(
    projectId,
    environmentId,
    apiConditions(filters, now),
    {
      query: {
        enabled: full === true,
        retry: false,
        placeholderData: keepPreviousData,
        staleTime: 30_000,
      },
    },
  );

  const listKey = JSON.stringify([projectId, environmentId, conditions, query.after, pageSize]);
  const { rows, newcomers, showAll } = useHeldRows(runs, listKey);
  // What a read changed in the rows shown: none before the first read, nor while those of other
  // filters load.
  const changes = useChanges(
    runs.data && !runs.isPlaceholderData ? rows : undefined,
    listKey,
    (run) => run.id,
    (run) => run.status,
  );
  const menu = useRowMenu();
  // With no run at all, the descriptions say whether there is a workflow to have one.
  const none = runs.data?.runs.length === 0 && !isFiltered(filters) && query.after === undefined;
  const plan = useReadEnvironmentPlan(projectId, environmentId, {
    query: { retry: false, staleTime: 60_000, enabled: none },
  });
  const noWorkflow = none && describesNoWorkflow(plan.data);
  const operator = useOperatorActions({ ids, project, environment });

  /**
   * Another query: every condition from it, the first page; the run chosen stays. A search of
   * words it starts gets a period, when it names none (ADR 0018).
   */
  const filter = (next: RunQuery, { focus = true } = {}) => {
    const bounded = withTextPeriod(filters, next);
    void navigate({
      search: (previous) => ({ run: previous.run, ...bounded, after: undefined }),
    });
    // The control used may go away: the focus goes to the heading of the page.
    if (focus) {
      focusPageHeading();
    }
  };
  // The same list with another run chosen: the page stays where it is.
  const select = (id: string | undefined) =>
    navigate({
      search: (previous) => ({ ...previous, run: id }),
      resetScroll: false,
    });
  const close = () => {
    const was = query.run;
    void select(undefined);
    // Back to the row it was opened from, or to the heading when that row is no longer on the page.
    if (was) {
      focusRun(was);
    }
  };
  const open = (id: string) => navigate(runLink({ ...ids, runId: id }));
  const linkOf = (id: string) => router.buildLocation(runLink({ ...ids, runId: id })).href;
  // The cursor of the list read for these filters: never that of the previous ones, shown while
  // the new list loads, which would skip its runs newer than it.
  const data = runs.isPlaceholderData ? undefined : runs.data;
  const next = data?.next ?? undefined;
  const older = next
    ? () => {
        void navigate({ search: (previous) => ({ ...previous, after: next }) });
        focusPageHeading();
      }
    : undefined;
  const newer = query.after !== undefined ? () => filter(filters) : undefined;

  // The one workflow asked for answers in the request: its calls are what the list cannot show.
  const called = calls?.workflows.find((item) => item.slug === filters.workflow);
  const index = rows.findIndex((run) => run.id === query.run);
  /**
   * The run `by` rows away from the chosen one, or the first. From the keys, the focus goes with it;
   * from the buttons of the pane, it stays on the button, and the row only comes into sight.
   */
  const move = (by: number, { focus = true } = {}) => {
    if (rows.length === 0) {
      return;
    }
    const target = rows[Math.min(rows.length - 1, Math.max(0, index < 0 ? 0 : index + by))]!;
    void select(target.id);
    if (focus) {
      focusRun(target.id);
    } else {
      requestAnimationFrame(() => runElement(target.id)?.scrollIntoView({ block: "nearest" }));
    }
  };
  useRunsKeys({
    selected: query.run,
    onMove: move,
    onClose: close,
    onNewer: newer,
    onOlder: older,
  });

  // The pane opens with a short slide, never as it goes to another run, nor on a page that opens
  // with it (a link): a phone has none.
  const peeking = query.run !== undefined && !phone;
  const opened = useChanged(peeking) && peeking;
  // The width the viewer gave the pane, over the list or beside it; its own until then.
  const pane = useDrawerWidth("run");

  const crumbs = environmentCrumbs(
    ids,
    { project: projectName, environment: environment.name, missing: false },
    { label: t("common:nav.runs") },
  );
  const liveToggle = <LiveToggle reading={live} />;

  return (
    <>
      <PageTitle parts={[t("common:nav.runs"), environment.name]} />
      <PageHeader
        crumbs={crumbs}
        environment={environment}
        actions={
          <>
            {!phone && liveToggle}
            <RefreshButton onRefresh={() => runs.refetch()} queryKey={runs.queryKey} />
          </>
        }
      />
      {/* The column of the page holds the list and, beside it from `xl`, the pane. */}
      <div
        className={cn(
          "grid grid-cols-1",
          pageColumn.wide,
          peeking &&
            "xl:grid-cols-[minmax(0,1fr)_var(--pane-w,24rem)] 2xl:grid-cols-[minmax(0,1fr)_var(--pane-w,28rem)]",
        )}
        style={
          pane.width === undefined
            ? undefined
            : ({ "--pane-w": `${pane.width}px` } as CSSProperties)
        }
      >
        <PageBody className="min-w-0 gap-3">
          <RunsToolbar
            projectId={projectId}
            query={filters}
            full={full}
            revision={revision}
            facets={full ? facets.data : undefined}
            workflows={{
              slugs: (workflows.data?.workflows ?? []).map((workflow) => workflow.slug),
              state: workflows.data ? "ready" : workflows.isPending ? "loading" : "error",
            }}
            onQuery={(next) => filter(next, { focus: false })}
            count={
              outage
                ? undefined
                : runs.isPlaceholderData
                  ? "loading"
                  : runs.data
                    ? rows.length
                    : undefined
            }
            aside={phone && liveToggle}
            parts={parts}
          />
          {/* A read that failed may have run out of time over every run: bounding it may do. */}
          {runs.isError && runs.data === undefined && readsEveryRun(filters) && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-status-waiting/12 px-3 py-2 text-sm">
              {t("searchTooWide.why")}
              <Button
                size="sm"
                variant="outline"
                onClick={() => filter({ ...filters, since: TEXT_SEARCH_PERIOD })}
              >
                {t("searchTooWide.bound")}
              </Button>
            </p>
          )}
          {outage ? (
            <OutageCard
              outage={outage}
              project={project}
              environment={environment}
              place={ids}
              onRetry={health.refetch}
            />
          ) : (
            <QueryState query={runs} loading={t("loading")}>
              {(list) => (
                <>
                  <StaleNotice query={runs} className="rounded-md bg-status-waiting/12 px-3 py-2">
                    {t("stale")}
                  </StaleNotice>
                  {/* Empty when the page of the project is: never for runs kept behind the pill. The
                  empty page of the previous filters, while the new ones load, says nothing of
                  these. */}
                  {list.runs.length === 0 && runs.isPlaceholderData ? (
                    <Loading>{t("loading")}</Loading>
                  ) : list.runs.length === 0 && noWorkflow ? (
                    <NoWorkflowState
                      tab="runs"
                      environment={environment.name}
                      project={project.slug}
                      deployedByTool={environment.deployedByTool}
                    />
                  ) : list.runs.length === 0 ? (
                    <RunsEmpty
                      filtered={isFiltered(filters)}
                      older={query.after !== undefined}
                      onClear={() => filter({})}
                      calls={
                        called && {
                          workflow: called.slug,
                          count: called.completed + called.refused + called.failed,
                          link: workflowLink(ids, called.slug, "runs"),
                        }
                      }
                    />
                  ) : (
                    <div className="relative">
                      <NewRunsPill
                        count={newcomers.length}
                        onShow={() => {
                          showAll();
                          // The new runs are at the top: there, at once.
                          window.scrollTo({ top: 0 });
                          focusPageHeading({ preventScroll: true });
                        }}
                      />
                      {phone ? (
                        <RunCards
                          runs={rows}
                          selected={query.run}
                          changes={changes}
                          stale={runs.isPlaceholderData}
                          menu={menu}
                          ids={ids}
                          names={names}
                        />
                      ) : (
                        <RunsTable
                          runs={rows}
                          selected={query.run}
                          changes={changes}
                          stale={runs.isPlaceholderData}
                          menu={menu}
                          onSelect={(id) => void select(id)}
                          onOpen={open}
                          order={filters.sort ?? "recent"}
                          names={names}
                        />
                      )}
                      <RowMenu
                        menu={menu}
                        linkOf={linkOf}
                        onOpen={open}
                        onFilterWorkflow={(workflow) => filter({ ...filters, workflow })}
                        operator={operator}
                      />
                    </div>
                  )}
                  <RunsPager
                    onNewer={newer}
                    onOlder={older}
                    note={query.after && pace > 0 ? t("liveFirstPage") : undefined}
                  />
                </>
              )}
            </QueryState>
          )}
          {/* Outside the list: a dialog of an action stays when the list is read again, or empty. */}
          {operator.dialog}
        </PageBody>
        {peeking && (
          <div
            className={cn(
              // Over the list up to `xl`, against the right edge under the header: the list keeps its
              // width, and goes on scrolling behind. Not modal: a click on another row swaps the run.
              // Its edge drawn twice, in both themes: its border (that of the pane), stronger than
              // between two blocks, and a shadow cast on the list, as dark as the dark ground needs
              // to show it. Never a page cut in two.
              "fixed top-(--header-h) right-0 bottom-0 z-20 w-[min(var(--pane-w,28rem),calc(100vw-4rem))] bg-card pr-(--safe-right) pb-(--safe-bottom) shadow-[-16px_0_40px_-8px_var(--pane-shadow)] [--pane-shadow:var(--edge-shadow)] *:border-input/50 dark:[--pane-shadow:oklch(0_0_0/0.85)]",
              // Beside it from `xl`, as tall as the screen under the header, a block among the others.
              // Where the column is narrower than the page (from 100rem), it ends short of the right
              // edge of the screen: its border closes that side too.
              "xl:sticky xl:right-auto xl:bottom-auto xl:z-auto xl:h-[calc(100dvh-var(--header-h))] xl:w-auto xl:pr-0 xl:pb-0 xl:shadow-none xl:*:border-border @min-[100rem]/main:*:border-r",
              opened && "animate-peek-in",
            )}
          >
            <DrawerEdge label={t("paneWidth")} size={pane} />
            <RunPeek
              place={ids}
              environment={environment.name}
              runId={query.run!}
              onClose={close}
              onMove={(by) => move(by, { focus: false })}
              hasPrevious={index > 0}
              hasNext={rows.length > 0 && index < rows.length - 1}
            />
          </div>
        )}
      </div>
    </>
  );
}

/** Local not linked: its setup in place of the page. */
function GatedRunsPage() {
  return (
    <LocalGated page="runs">
      <RunsPage />
    </LocalGated>
  );
}
