import { sayIn } from "@repo/schemas";
import { createFileRoute } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { useProjectOf } from "#src/components/environment-state";
import { HiddenExtension } from "#src/components/extension-screens/hidden-extension";
import { ScreenBody } from "#src/components/extension-screens/screen-view";
import { useProjectScreens } from "#src/components/extension-screens/use-screens";
import { Loading, Missing, MissingProject, PageLoadError } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, projectCrumb } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";

export const Route = createFileRoute("/projects/$project/screens/$extension/$screen/")({
  validateSearch: z.object({ branch: z.string().optional().catch(undefined) }),
  component: ExtensionScreenPage,
});

/**
 * A screen an extension brings (ADR 0090), found by the folder of its package and its id, on a
 * branch: read from its files, changes included, and drawn with the closed vocabulary of the tool.
 */
function ExtensionScreenPage() {
  const { t, i18n } = useTranslation(["screens", "common"]);
  const params = Route.useParams();
  const search = Route.useSearch();
  const { projects, project, missing } = useProjectOf(params.project);
  const { branch, read, screens } = useProjectScreens(project, search.branch);
  const found = screens.find(
    (each) => each.extension === params.extension && each.screen.id === params.screen,
  );
  // The page of an extension whose screens are hidden says why and offers to restore it.
  const hidden = found
    ? undefined
    : read.data?.hidden.find((each) => each.extension === params.extension);
  const title = found
    ? sayIn(i18n.language, found.screen.title, found.messages)
    : hidden
      ? t("hidden.title")
      : params.screen;
  return (
    <>
      <PageTitle parts={[title, project?.name]} />
      <PageHeader crumbs={[projectCrumb(params.project, { project, missing }), { label: title }]} />
      {!project ? (
        <MissingProject query={projects} heading={title} />
      ) : read.data && hidden && branch && params.screen === "hidden" ? (
        <PageBody width="form">
          <PageHeading>{t("hidden.title")}</PageHeading>
          <HiddenExtension projectId={project.id} branch={branch} hidden={hidden} />
        </PageBody>
      ) : read.data && found && branch ? (
        <PageBody width={found.screen.width === "wide" ? "wide" : "form"}>
          <PageHeading>{title}</PageHeading>
          {/* Past its date the signed list still vouches for what it listed, and says it is not rechecked. */}
          {read.data.stale && (
            <p role="status" className="flex items-start gap-2 text-sm text-status-waiting">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              {t("stale")}
            </p>
          )}
          <ScreenBody
            body={found.screen.body}
            where={{
              projectId: project.id,
              branch,
              extension: found.extension,
              messages: found.messages,
              screens,
              documents: read.data?.documents ?? [],
            }}
          />
        </PageBody>
      ) : read.data ? (
        <PageBody width="form">
          <Missing>{t("notFound", { branch })}</Missing>
        </PageBody>
      ) : read.isError ? (
        <PageLoadError heading={title} onRetry={() => void read.refetch()}>
          {t("loadFailed")}
        </PageLoadError>
      ) : (
        <PageBody width="form">
          <Loading>{t("loading")}</Loading>
        </PageBody>
      )}
    </>
  );
}
