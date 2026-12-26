import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { EnvironmentForm } from "#src/components/environment-form";
import { EnvironmentUnread, useEnvironmentPage } from "#src/components/environment-page";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, ProductionMark } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { WritersOnly } from "#src/components/writers-only";

export const Route = createFileRoute("/projects/$project/environments/$environment/settings/")({
  component: EnvironmentSettingsPage,
});

/** The settings of an environment: its name, what it deploys of each application. */
function EnvironmentSettingsPage() {
  const { t } = useTranslation(["environments", "common"]);
  const params = Route.useParams();
  const page = useEnvironmentPage(params, () => [{ label: t("common:nav.environmentSettings") }]);
  const { project, environment, crumbs } = page;

  if (!project || !environment) {
    return <EnvironmentUnread page={page} name={t("common:words.environment")} width="form" />;
  }

  return (
    <>
      <PageTitle parts={[t("common:nav.environmentSettings"), environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody width="form" className="gap-6">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2">
            <PageHeading>{t("form.title", { name: environment.name })}</PageHeading>
            <ProductionMark name={environment.name} />
          </div>
          {/* Only where the tool connects to addresses: not Dev, which it deploys, nor Local,
              which the browser reads. */}
          {!environment.deployedByTool && !environment.readByBrowser && (
            <WritersOnly>
              <p className="text-sm text-muted-foreground">{t("form.titleHint")}</p>
            </WritersOnly>
          )}
        </div>
        {/* Another environment, another form: what is typed belongs to the one it was typed for. */}
        <EnvironmentForm key={environment.id} project={project} environment={environment} />
      </PageBody>
    </>
  );
}
