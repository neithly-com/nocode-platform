import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import { FixMigration } from "#src/components/migration-fix/fix-migration";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";

export const Route = createFileRoute("/projects/$project/environments/$environment/migration/")({
  // The branch whose migrations Dev would refuse: the one the person is merging.
  validateSearch: z.object({ branch: z.string().min(1).catch("") }),
  component: FixMigrationPage,
});

/** The page that finds what Dev would refuse of a branch's migrations, and fixes it. */
function FixMigrationPage() {
  const { t } = useTranslation(["fixMigration", "common"]);
  const params = Route.useParams();
  const { branch } = Route.useSearch();
  const page = useEnvironmentPage(params, () => [{ label: t("heading") }]);
  const { project, environment, place, crumbs } = page;
  if (!project || !environment || !place || branch === "") {
    return (
      <EnvironmentUnread page={page} name={t("heading")} error={t("loadFailed", { why: "" })} />
    );
  }
  return (
    <>
      <PageTitle parts={[t("heading"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <FixMigration place={place} environment={environment} branch={branch} />
      </PageBody>
    </>
  );
}
