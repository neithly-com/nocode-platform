import { checkNewModule, controllerFilesOf, createModule, modulePathOf } from "@repo/element-index";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Blocks } from "lucide-react";
import { useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import type { Drafts } from "#src/api/generated/api.schemas";
import { FormDialog } from "#src/components/form-dialog";
import {
  readShown,
  type Shown,
  saveCreation,
  settledFile,
  useNearestModule,
} from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { fileName, folderOf } from "#src/lib/editor/files";

// « En faire un module » (mockup V3-explorateur, lot 6 of the big test): a folder of an
// application gets its NestJS module, empty, listed in the imports of the nearest module above it.
// The elements created in the folder then go in it. Saved as drafts, both files or none.

/** A file the module writes, as the list of the dialog says it. */
function Touched({ path, kind }: { path: string; kind: "added" | "modified" }) {
  const { t } = useTranslation("creating");
  return (
    <li className="flex min-w-0 items-baseline gap-2">
      <span aria-hidden className="font-mono text-xs text-status-waiting">
        {kind === "added" ? "A" : "M"}
      </span>
      <span className="sr-only">{t(kind === "added" ? "module.added" : "module.modified")} </span>
      <code className="min-w-0 font-mono break-all">
        <span className="text-muted-foreground">{folderOf(path)}/</span>
        {fileName(path)}
      </code>
    </li>
  );
}

export function NewModuleDialog({
  projectId,
  branch,
  folder,
  drafts,
  open,
  onOpenChange,
  onCreated,
}: {
  projectId: string;
  branch: string;
  /** The folder made a module. */
  folder: string;
  drafts: Drafts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Made: the path of its file. */
  onCreated: (path: string) => void;
}) {
  const { t } = useTranslation("creating");
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  // The nearest module from the folder itself: in it, the folder is one already; above it, the
  // module that imports the new one.
  const { modulePath, module, placeProblem } = useNearestModule({
    projectId,
    branch,
    folder,
    drafts,
    open,
    nothing: t("module.nothing"),
  });
  const file = modulePathOf(folder);
  const placeRefusal =
    checkNewModule(folder) ??
    (modulePath !== undefined && folderOf(modulePath) === folder
      ? t("module.exists", { file: fileName(modulePath) })
      : undefined) ??
    placeProblem;
  // The controllers the module above lists: the routes they serve for the folder move with it.
  const controllerFiles =
    open && placeRefusal === undefined && modulePath !== undefined && module.data
      ? controllerFilesOf({ path: modulePath, text: module.data.text })
      : [];
  const controllerReads = useQueries({
    queries: controllerFiles.map((path) => ({
      queryKey: ["new-workflow-module", projectId, branch, path],
      queryFn: () => readShown(projectId, branch, path),
    })),
  });
  const controllersRead = controllerReads.every((read) => read.data !== undefined);
  // Written as the module above reads now: what it refuses is said before anything is asked, there
  // being nothing to type. The click writes it again from the module as it is then.
  const written =
    open && placeRefusal === undefined && modulePath !== undefined && module.data && controllersRead
      ? createModule(
          folder,
          { path: modulePath, text: module.data.text },
          controllerFiles.flatMap((path, at) => {
            const text = controllerReads[at]?.data?.text;
            return text === undefined ? [] : [{ path, text }];
          }),
        )
      : undefined;
  const problem = placeRefusal ?? (written && "refused" in written ? written.refused : undefined);
  // The module that imports the new one, once read and nothing stops it.
  const parent = written && "files" in written ? modulePath : undefined;
  const touched = written && "files" in written ? written.files : [];

  const submit = async () => {
    setFailure(undefined);
    if (parent === undefined) return;
    setSending(true);
    try {
      // Read again as it is now, once what its pane saves is saved.
      const settled = await settledFile(projectId, branch, parent);
      if ("failure" in settled) {
        setFailure(settled.failure);
        return;
      }
      if (!settled.shown) {
        setFailure(t("gone", { path: parent }));
        return;
      }
      // The controllers too, as they are now: their routes move.
      const read = new Map<string, Shown>([[parent, settled.shown]]);
      const controllers: { path: string; text: string }[] = [];
      for (const path of controllerFiles) {
        const again = await settledFile(projectId, branch, path);
        if ("failure" in again) {
          setFailure(again.failure);
          return;
        }
        if (again.shown) {
          read.set(path, again.shown);
          controllers.push({ path, text: again.shown.text });
        }
      }
      const created = createModule(folder, { path: parent, text: settled.shown.text }, controllers);
      if ("refused" in created) {
        setFailure(created.refused);
        return;
      }
      await saveCreation({
        projectId,
        branch,
        drafts,
        files: created.files,
        read,
        queryClient,
      });
      setFailure(undefined);
      onCreated(created.files[0]!.path);
    } catch (error) {
      setFailure(t("failed", { reason: repositoryRefusal(error) }));
    } finally {
      setSending(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      onClose={() => setFailure(undefined)}
      icon={Blocks}
      title={t("module.title")}
      description={<code className="font-mono break-all">{folder}/</code>}
      sending={sending}
      onSubmit={() => void submit()}
      error={problem ?? failure}
      disabled={!parent}
      submitLabel={t("module.create")}
    >
      {parent && (
        <>
          <p className="text-sm">
            <Trans
              t={t}
              i18nKey="module.creates"
              values={{ file: fileName(file), parent: fileName(parent) }}
              components={{ file: <code className="font-mono break-all" /> }}
            />
          </p>
          <p className="text-sm text-muted-foreground">{t("module.moves")}</p>
          <ul
            aria-label={t("module.files")}
            className="flex flex-col gap-1 rounded-lg border p-3 text-sm"
          >
            {touched.map((one) => (
              <Touched key={one.path} path={one.path} kind={one.added ? "added" : "modified"} />
            ))}
          </ul>
        </>
      )}
    </FormDialog>
  );
}
