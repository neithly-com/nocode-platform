import { applyChanges, controllersOf, editWorkflow, type IndexedTable } from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { saveCreation, settledFile, useNearestModule } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { NewRouteDialog, type RouteEdit } from "#src/components/route-dialogs";
import { Combobox } from "#src/components/ui/combobox";
import { Field, FieldError } from "#src/components/ui/field";
import { RequiredLabel } from "#src/components/ui/required-label";
import { fileName, folderOf } from "#src/lib/editor/files";

/**
 * « Nouvelle route » from a folder (the « + » menu, the right click of a folder): the window of a
 * route, with the controller it goes in asked first. The controllers are those of the module that
 * lists the folder, as a new workflow finds its own; the route is written in the one chosen, as a
 * draft, as the editor writes it in a controller that is open.
 */
export function NewRouteInFolderDialog({
  project,
  branch,
  folder,
  drafts,
  open,
  onOpenChange,
  onCreated,
}: {
  project: { id: string; slug: string };
  branch: string;
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Written: the path of the controller. */
  onCreated: (path: string) => void;
}) {
  const { t } = useTranslation("editor");
  const queryClient = useQueryClient();
  const controllerId = useId();
  const index = useIndexWithDrafts(project.id, branch, { enabled: open });
  const elements = index.data?.elements ?? [];
  const nearest = useNearestModule({
    projectId: project.id,
    branch,
    folder,
    drafts,
    open,
    nothing: t("flows.new.noModule"),
  });
  const module = nearest.module.data;
  const found =
    module && nearest.modulePath
      ? controllersOf({ path: nearest.modulePath, text: module.text })
      : undefined;
  // One to create (the module lists none) is a later step: nothing is offered to write in yet.
  const controllers = Array.isArray(found) ? found.filter((place) => place.listed) : [];
  // Why there is nothing to choose, said under the field, not only once Create is pressed.
  const problem =
    nearest.placeProblem ??
    (found && !Array.isArray(found) ? found.refused : undefined) ??
    (module && controllers.length === 0 ? t("flows.new.noController") : undefined);
  const [picked, setPicked] = useState<string>();
  const chosen = controllers.find((place) => place.path === picked) ?? controllers[0];

  const onEdit: RouteEdit = async (edit) => {
    if (!chosen) return t("flows.new.noController");
    try {
      const settled = await settledFile(project.id, branch, chosen.path);
      if ("failure" in settled) return settled.failure;
      if (!settled.shown) return t("flows.new.noController");
      const done = editWorkflow(chosen.path, settled.shown.text, edit, elements);
      if ("refused" in done) return done.refused;
      await saveCreation({
        projectId: project.id,
        branch,
        drafts,
        files: [
          {
            path: chosen.path,
            text: applyChanges(settled.shown.text, done.changes),
            added: false,
          },
        ],
        read: new Map([[chosen.path, settled.shown]]),
        queryClient,
      });
      onCreated(chosen.path);
      return undefined;
    } catch (error) {
      return repositoryRefusal(error);
    }
  };

  return (
    <NewRouteDialog
      open={open}
      onOpenChange={onOpenChange}
      tables={elements.filter((element): element is IndexedTable => element.kind === "table")}
      onEdit={onEdit}
      users={{ project, branch, folder, drafts }}
      controller={
        <Field>
          <RequiredLabel htmlFor={controllerId}>{t("flows.new.controller")}</RequiredLabel>
          <Combobox
            id={controllerId}
            mono
            options={controllers.map((place) => ({
              value: place.path,
              label: fileName(place.path),
              description: folderOf(place.path),
            }))}
            value={chosen?.path ?? ""}
            onValueChange={setPicked}
          />
          {problem && <FieldError>{problem}</FieldError>}
        </Field>
      }
    />
  );
}
