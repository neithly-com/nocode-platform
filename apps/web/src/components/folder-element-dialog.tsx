import { type ComponentProps, type ReactNode, type RefObject, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { ElementFolderField, useElementFolder } from "#src/components/element-folder";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { useMissingPieces } from "#src/components/missing-pieces";
import { sourceOf, useNearestModule } from "#src/components/new-element";
import { ElementDialog, useCreation, useFolderError } from "#src/components/new-element-dialog";
import { fileName } from "#src/lib/editor/files";

// The element put in a folder of an application and listed in its nearest module (an event, a
// function, a workflow): the window of a new element, built on for them.

/** The window of an element put in a folder: the folder first, the focus then on its name. */
export function FolderElementDialog({
  folder,
  elementFolder,
  nameRef,
  place,
  lead,
  children,
  ...dialog
}: Omit<ComponentProps<typeof ElementDialog>, "initialFocus" | "formClassName"> & {
  /** The folder the window was opened on. */
  folder: string;
  elementFolder: ReturnType<typeof useElementFolder>;
  nameRef: RefObject<HTMLInputElement | null>;
  /** Asked in place of the folder, where there is none to choose yet. */
  place?: ReactNode;
  /** Before everything else: what a window that goes on from another (a route) says first. */
  lead?: ReactNode;
}) {
  return (
    <ElementDialog
      {...dialog}
      // Its name first, the folder being filled: the folder first when it is still to choose.
      initialFocus={() => (sourceOf(folder) === undefined ? true : nameRef.current)}
    >
      {lead}
      {place ?? <ElementFolderField folder={elementFolder} disabled={dialog.sending} />}
      {children}
    </ElementDialog>
  );
}

/**
 * What a window of an element listed in a module holds: its folder, its module, the piece the
 * project may lack, what the project already declares, and the creation.
 */
export function useModuleElement({
  projectId,
  branch,
  folder,
  drafts,
  open,
  nothing,
}: {
  projectId: string;
  branch: string;
  folder: string;
  drafts: Drafts;
  open: boolean;
  /** What is said when no module would list it. */
  nothing: string;
}) {
  const { t } = useTranslation("creating");
  const elementFolder = useElementFolder({ projectId, branch, folder, drafts, open });
  const creation = useCreation([elementFolder.place]);
  const nameRef = useRef<HTMLInputElement>(null);
  const pieces = useMissingPieces(projectId, branch, "engine", { enabled: open });
  const index = useIndexWithDrafts(projectId, branch, { enabled: open });
  const nearest = useNearestModule({
    projectId,
    branch,
    folder: elementFolder.place,
    drafts,
    open,
    nothing,
  });
  const elements = index.data?.elements ?? [];
  const folderError = useFolderError(elementFolder, nearest.placeProblem);
  return {
    creation,
    elementFolder,
    nameRef,
    pieces,
    elements,
    folderError,
    module: nearest.module,
    placeProblem: nearest.placeProblem,
    /** What says the file of the element is already there. */
    fileTaken: (file: string) =>
      (nearest.entries ?? []).some((entry) => entry.path === file) ||
      elements.some((element) => element.path === file) ||
      drafts.drafts.some((draft) => draft.path === file)
        ? t("fileExists", { file: fileName(file) })
        : undefined,
    /** « Créer » of the element, `create` writing it beside its module. */
    create: (asked: Pick<Parameters<typeof creation.create>[0], "create" | "problem" | "onMade">) =>
      creation.create({
        ...asked,
        projectId,
        branch,
        drafts,
        pieces,
        path: nearest.modulePath,
        problem: nearest.placeProblem ?? asked.problem,
      }),
  };
}
