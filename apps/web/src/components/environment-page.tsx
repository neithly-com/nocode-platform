import type { ReactNode } from "react";

import { usePlace } from "#src/components/environment-state";
import { MissingEnvironment, missingPlace } from "#src/components/load-state";
import { PageTitle } from "#src/components/page-frame";
import { type Crumb, environmentCrumbs, PageHeader } from "#src/components/page-header";
import type { EnvironmentPlace } from "#src/lib/links";

/**
 * The place of a page of an environment, with its crumbs: `ids` stands for the place until the
 * list of the projects names its ids, the address giving the identifiers.
 */
export function useEnvironmentPage(
  params: { project: string; environment: string },
  trail: (ids: EnvironmentPlace, project: ReturnType<typeof usePlace>["project"]) => Crumb[],
) {
  const found = usePlace(params.project, params.environment);
  const ids: EnvironmentPlace = found.place ?? {
    project: params.project,
    environment: params.environment,
    projectId: "",
    environmentId: "",
  };
  const crumbs = environmentCrumbs(
    ids,
    {
      project: found.project?.name,
      environment: found.environment?.name,
      missing: found.missing,
    },
    ...trail(ids, found.project),
  );
  return { ...found, ids, crumbs };
}

/** A page of an environment until it is known, or when there is none. */
export function EnvironmentUnread({
  page,
  name,
  heading,
  ...state
}: Omit<Parameters<typeof MissingEnvironment>[0], "query" | "heading"> & {
  page: ReturnType<typeof useEnvironmentPage>;
  /** What the page is, in the tab and, unless `heading` draws it, at its head. */
  name: string;
  heading?: ReactNode;
}) {
  const title = page.missing ? missingPlace(page.project) : name;
  return (
    <>
      <PageTitle parts={[title, page.project?.name]} />
      <PageHeader crumbs={page.crumbs} />
      <MissingEnvironment {...state} query={page.projects} heading={heading ?? title} />
    </>
  );
}
