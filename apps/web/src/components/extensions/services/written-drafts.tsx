import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import {
  getListProjectExtensionsQueryKey,
  getListProjectServicesQueryKey,
} from "#src/api/generated/api";
import type { AddedExtension, Project } from "#src/api/generated/api.schemas";
import { textLink } from "#src/components/ui/text-link";
import { projectEditorLink } from "#src/lib/links";

/** Reads again what the drafts of a branch say of its extensions, once a choice wrote some. */
export function useExtensionsWritten(project: Project) {
  const client = useQueryClient();
  return ({ branch }: AddedExtension) =>
    Promise.all([
      client.invalidateQueries({
        queryKey: getListProjectServicesQueryKey(project.id, { branch }),
      }),
      client.invalidateQueries({
        queryKey: getListProjectExtensionsQueryKey(project.id, { branch }),
      }),
      client.invalidateQueries({ queryKey: ["extension-preview", project.id] }),
    ]);
}

/** That a choice is written as drafts, with the way to them, and the file the project fills in. */
export function WrittenDrafts({
  project,
  written,
}: {
  project: Project;
  written: AddedExtension | undefined;
}) {
  const { t } = useTranslation("extensions");
  const answer = written?.files.find((file) => file.endsWith(".answer.ts"));
  return (
    <div role="status" className="flex flex-col gap-1 text-sm text-muted-foreground empty:hidden">
      {written && (
        <>
          <p>
            {t("services.page.saved", { branch: written.branch })}{" "}
            <Link
              {...projectEditorLink(project.slug, {
                branch: written.branch,
                ...(answer === undefined ? {} : { path: answer }),
              })}
              className={textLink}
            >
              {t("services.page.open")}
            </Link>
          </p>
          {answer !== undefined && <p>{t("services.projectFile", { file: answer })}</p>}
        </>
      )}
    </div>
  );
}
