import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { FormDialog } from "#src/components/form-dialog";
import { pieceRefusal, type useMissingPieces } from "#src/components/missing-pieces";
import { saveCreation, settledFile, type Shown } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { i18n } from "#src/i18n/i18n";

// The window of a new element (V3-nouvel-element): its frame, and for an element listed in one
// other file (a module, the schema), the gesture that creates it.

type Written = Parameters<typeof saveCreation>[0]["files"];

/**
 * The files of a new element written over `path`, the file that lists it, and saved as drafts: the
 * path of its file, or what to say when it could not be made.
 */
async function createBeside({
  projectId,
  branch,
  drafts,
  queryClient,
  pieces,
  path,
  create,
}: {
  projectId: string;
  branch: string;
  drafts: Drafts;
  queryClient: QueryClient;
  pieces: ReturnType<typeof useMissingPieces>;
  path: string;
  create: (beside: {
    path: string;
    text: Shown["text"];
  }) => { files: Written } | { refused: string };
}): Promise<{ made: string } | { failure: string }> {
  const t = i18n.getFixedT(null, "creating");
  try {
    // First: the files of the element are written over what the piece brings.
    try {
      await pieces.add();
    } catch (error) {
      return { failure: t("failed", { reason: pieceRefusal(error) }) };
    }
    // Read again as it is now, once what its pane saves is saved.
    const settled = await settledFile(projectId, branch, path);
    if ("failure" in settled) return { failure: settled.failure };
    if (!settled.shown) return { failure: t("gone", { path }) };
    const created = create({ path, text: settled.shown.text });
    if ("refused" in created) return { failure: created.refused };
    await saveCreation({
      projectId,
      branch,
      drafts,
      files: created.files,
      read: new Map([[path, settled.shown]]),
      queryClient,
    });
    return { made: created.files[0]!.path };
  } catch (error) {
    return { failure: t("failed", { reason: repositoryRefusal(error) }) };
  }
}

/**
 * What failed on « Create », said until one of `inputs` (what the user can still change: the
 * folder, a name) is not what was sent. A refusal about a folder left by the one chosen after it
 * is stale, and the window has no other moment to compute it again.
 */
export function useFailure(inputs: readonly unknown[]) {
  const [said, setSaid] = useState<{ text: string; at: readonly unknown[] }>();
  const current =
    said !== undefined &&
    said.at.length === inputs.length &&
    said.at.every((one, at) => Object.is(one, inputs[at]));
  // Dropped for good, not hidden: back at the first folder, nothing was refused there yet.
  if (said !== undefined && !current) setSaid(undefined);
  const failure = current ? said.text : undefined;
  const setFailure = (text: string | undefined) =>
    setSaid(text === undefined ? undefined : { text, at: inputs });
  return [failure, setFailure] as const;
}

/** What a window of a new element holds while it creates: tried, sending, what failed. */
export function useCreation(inputs: readonly unknown[] = []) {
  const queryClient = useQueryClient();
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useFailure(inputs);
  return {
    tried,
    setTried,
    sending,
    failure,
    reset() {
      setTried(false);
      setFailure(undefined);
    },
    async create(
      asked: Omit<Parameters<typeof createBeside>[0], "queryClient" | "path"> & {
        path: string | undefined;
        /** What is wrong with what was typed: nothing is made. */
        problem: string | undefined;
        onMade: (path: string) => void;
      },
    ) {
      const { path, problem, onMade, ...gesture } = asked;
      setTried(true);
      setFailure(undefined);
      if (problem !== undefined || path === undefined) return;
      setSending(true);
      const done = await createBeside({ ...gesture, path, queryClient });
      setSending(false);
      if ("failure" in done) setFailure(done.failure);
      else onMade(done.made);
    },
  };
}

/**
 * What the folder chosen for an element says wrong, before anything typed; undefined when nothing.
 */
export function useFolderError(
  folder: { placed: boolean; noApplication: boolean; failure: unknown },
  placeProblem: string | undefined,
) {
  const { t } = useTranslation("creating");
  return (
    (folder.placed ? placeProblem : undefined) ??
    (folder.noApplication ? t("pieces.noApi") : undefined) ??
    (folder.failure !== undefined && folder.failure !== null
      ? t("failed", { reason: repositoryRefusal(folder.failure) })
      : undefined)
  );
}

/** The window of a new element: wider, high on the screen, and « Créer ». */
export function ElementDialog(
  props: Omit<
    ComponentProps<typeof FormDialog>,
    "placement" | "submitLabel" | "actionsClassName" | "onClose"
  >,
) {
  const { t } = useTranslation("creating");
  return (
    <FormDialog
      className="flex w-[min(calc(100vw-2rem),36rem)] max-w-none flex-col gap-4 p-5"
      {...props}
      placement="top"
      submitLabel={t("create")}
      actionsClassName="mt-2"
    />
  );
}
