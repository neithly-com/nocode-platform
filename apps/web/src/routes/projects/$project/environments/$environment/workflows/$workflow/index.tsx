import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ListTree } from "lucide-react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import { LocalGated } from "#src/components/local-gated";
import { HeaderAction, PageHeader } from "#src/components/page-header";
import { WorkflowView } from "#src/components/workflow-view";
import { WORKFLOW_TABS } from "#src/lib/address/tabs";
import { runsLink, workflowsLink } from "#src/lib/links";

// In `$workflow/index.tsx`: a route file whose name starts with `$` reloads the page of a browser
// test.
export const Route = createFileRoute(
  "/projects/$project/environments/$environment/workflows/$workflow/",
)({
  // The part shown; none: its overview.
  validateSearch: z.object({
    tab: z.enum(WORKFLOW_TABS).optional().catch(undefined),
  }),
  component: GatedWorkflowPage,
});

/** A workflow of an environment, by its slug. */
function WorkflowPage() {
  const { t } = useTranslation(["workflow", "common"]);
  const params = Route.useParams();
  const { tab } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const page = useEnvironmentPage(params, (ids) => [
    { label: t("common:nav.workflows"), link: workflowsLink(ids) },
    { label: params.workflow },
  ]);
  const { project, environment, place, crumbs } = page;

  if (!project || !environment || !place) {
    return (
      <EnvironmentUnread page={page} name={t("common:words.workflow")} error={t("loadFailed")} />
    );
  }

  return (
    <>
      <PageHeader
        crumbs={crumbs}
        environment={environment}
        actions={
          <HeaderAction
            icon={<ListTree aria-hidden />}
            label={t("common:nav.runs")}
            link={runsLink(place, { workflow: params.workflow })}
          />
        }
      />
      <WorkflowView
        project={project}
        environment={environment}
        slug={params.workflow}
        place={place}
        tab={tab}
        onTab={(next) =>
          void navigate({
            search: (previous) => ({ ...previous, tab: next === "overview" ? undefined : next }),
          })
        }
      />
    </>
  );
}

/** Local not linked: its setup in place of the page. */
function GatedWorkflowPage() {
  return (
    <LocalGated page="workflows">
      <WorkflowPage />
    </LocalGated>
  );
}
