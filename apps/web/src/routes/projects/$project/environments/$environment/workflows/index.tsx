import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import { LocalGated } from "#src/components/local-gated";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { WorkflowsList } from "#src/components/workflows-list";
import type { WorkflowsSearch } from "#src/lib/runs/workflow-query";

const search = z.object({
  /** Which workflows: all, those that failed lately, those late, those disabled. */
  show: z.enum(["failing", "late", "disabled"]).optional().catch(undefined),
  /** One application, by its identifier. */
  app: z.string().optional().catch(undefined),
  /** Words a slug or a name holds. */
  q: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/projects/$project/environments/$environment/workflows/")({
  validateSearch: search,
  component: GatedWorkflowsPage,
});

/** The workflows of an environment, grouped by the application whose description claims them. */
function WorkflowsPage() {
  const { t } = useTranslation(["workflows", "common"]);
  const params = Route.useParams();
  const query = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const page = useEnvironmentPage(params, () => [{ label: t("common:nav.workflows") }]);
  const { project, environment, place, crumbs } = page;

  if (!project || !environment || !place) {
    return (
      <EnvironmentUnread page={page} name={t("common:nav.workflows")} error={t("loadFailed")} />
    );
  }

  return (
    <>
      <PageTitle parts={[t("common:nav.workflows"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <WorkflowsList
          project={project}
          environment={environment}
          place={place}
          search={query}
          onSearch={(change) =>
            void navigate({
              search: (previous: WorkflowsSearch) => ({ ...previous, ...change }),
              replace: true,
            })
          }
        />
      </PageBody>
    </>
  );
}

/** Local not linked: its setup in place of the page. */
function GatedWorkflowsPage() {
  return (
    <LocalGated page="workflows">
      <WorkflowsPage />
    </LocalGated>
  );
}
