import { Dialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { previewProjectExtensionRemoval, removeProjectExtension } from "#src/api/generated/api";
import type { AddedExtension, ExtensionItem, Project } from "#src/api/generated/api.schemas";
import {
  ConfirmActions,
  ConfirmHeading,
  Consequence,
  Consequences,
} from "#src/components/confirmation";
import { useServerMessages } from "#src/components/extensions/server-messages";
import { FormError } from "#src/components/form";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { Button } from "#src/components/ui/button";
import { Checkbox } from "#src/components/ui/checkbox";
import { Input } from "#src/components/ui/input";

/**
 * Removing a module from a branch (ADR 0051), on a branch of its own: its package and what links
 * the project to it go, its tables stay with their rows unless the person asks, and then types its
 * name again, since the next migration drops them.
 */
export function RemoveModuleForm({
  extension,
  project,
  branch,
  onRemoved,
  onBack,
}: {
  extension: ExtensionItem;
  project: Project;
  branch: string;
  onRemoved: (result: AddedExtension) => void;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation(["extensions", "common"]);
  const typed = useId();
  const { say, refusal } = useServerMessages();
  const [deleteTables, setDeleteTables] = useState(false);
  const [confirm, setConfirm] = useState("");
  // The extensions that need it go with it when the person says so (ADR 0091).
  const [withDependants, setWithDependants] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const preview = useQuery({
    queryKey: ["extension-removal", project.id, extension.id, branch, deleteTables, withDependants],
    queryFn: () =>
      previewProjectExtensionRemoval(project.id, extension.id, {
        branch,
        deleteTables,
        withDependants,
      }),
    retry: false,
  });
  const shown = preview.data;
  const removed = shown?.files.filter((file) => file.change === "removed").length ?? 0;
  const ready =
    shown !== undefined &&
    shown.problems.length === 0 &&
    (!deleteTables || confirm === extension.id);

  const remove = async () => {
    setBusy(true);
    setFailure(undefined);
    try {
      onRemoved(
        await removeProjectExtension(project.id, extension.id, {
          branch,
          deleteTables,
          withDependants,
          ...(deleteTables ? { confirm } : {}),
        }),
      );
    } catch (error) {
      const reason = refusal(error, extension.name) ?? repositoryRefusal(error as Error);
      setFailure(t("remove.failed", { reason }));
    } finally {
      setBusy(false);
    }
  };

  const tables = shown?.tables.map((table) => table.name).join(", ") ?? "";
  return (
    <form
      className="flex min-h-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void remove();
      }}
    >
      <ConfirmHeading
        risk="warning"
        title={t("remove.question", { name: extension.name, project: project.name })}
        target={extension.id}
      />
      <Consequences>
        {shown === undefined ? (
          <p
            className="px-1 text-sm text-muted-foreground"
            role={preview.isError ? "alert" : undefined}
          >
            {preview.isError
              ? t("add.previewFailed", { reason: repositoryRefusal(preview.error as Error) })
              : t("add.previewing")}
          </p>
        ) : shown.problems.length > 0 ? (
          <Consequence tone="lost" alert label={t("remove.problems")}>
            {shown.problems.map((problem) => say(shown.said, problem))}
          </Consequence>
        ) : (
          <>
            {/* What the extension says of its own removal (ADR 0091), in the language of the console. */}
            {shown.notices.map((notice) => (
              <Consequence
                key={notice.key}
                tone="warning"
                title={notice.title[i18n.language] ?? notice.title.en ?? ""}
              >
                {notice.text[i18n.language] ?? notice.text.en ?? ""}
              </Consequence>
            ))}
            {shown.notices.map(
              (notice) =>
                notice.list !== undefined &&
                notice.list.rows.length > 0 && (
                  <div key={`${notice.key}-list`} className="overflow-hidden rounded-lg border">
                    <table
                      className="w-full text-sm"
                      aria-label={notice.title[i18n.language] ?? notice.title.en ?? notice.name}
                    >
                      <thead className="sr-only">
                        <tr>
                          {notice.list.columns.map((title, index) => (
                            <th key={index}>{title[i18n.language] ?? title.en ?? ""}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {notice.list.rows.map((row, line) => (
                          <tr key={line} className="border-b last:border-b-0">
                            {row.map((cell, index) => (
                              <td
                                key={index}
                                className={index === 0 ? "px-3 py-1.5 font-mono" : "px-3 py-1.5"}
                              >
                                {typeof cell === "string"
                                  ? cell
                                  : (cell[i18n.language] ?? cell.en ?? "")}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ),
            )}
            <Consequence tone="lost" title={t("remove.leaves")}>
              {[
                t("remove.files", { count: removed, branch }),
                ...(deleteTables && shown.tables.length > 0
                  ? [t("remove.tablesDropped", { tables })]
                  : []),
              ]}
            </Consequence>
            {shown.tables.length > 0 && !deleteTables && (
              <Consequence tone="kept" title={t("remove.stays")}>
                {t("remove.tablesKept", { tables })}
              </Consequence>
            )}
            {shown.warnings.length > 0 && (
              <Consequence tone="note" label={t("remove.warnings")}>
                {shown.warnings.map((warning) => say(shown.said, warning))}
              </Consequence>
            )}
          </>
        )}
      </Consequences>
      {shown !== undefined && shown.neededBy.length > 0 && (
        <div className="flex flex-col gap-1.5 text-sm">
          <p>
            <span className="text-muted-foreground">{t("remove.neededBy")} </span>
            {shown.neededBy.map((each) => each.name).join(", ")}
          </p>
          <p className="text-xs text-muted-foreground">{t("remove.neededByHint")}</p>
          <label className="flex items-center gap-2">
            <Checkbox
              checked={withDependants}
              disabled={busy}
              onChange={(event) => setWithDependants(event.target.checked)}
            />
            {t("remove.withDependants", {
              names: shown.neededBy.map((each) => each.name).join(", "),
            })}
          </label>
        </div>
      )}
      {(shown?.tables.length ?? 0) > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={deleteTables}
            disabled={busy}
            onChange={(event) => {
              setDeleteTables(event.target.checked);
              setConfirm("");
            }}
          />
          {t("remove.deleteTables")}
        </label>
      )}
      {deleteTables && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={typed} className="sr-only">
            {t("remove.typeName", { name: extension.id })}
          </label>
          <Input
            id={typed}
            value={confirm}
            placeholder={t("remove.typeName", { name: extension.id })}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            onChange={(event) => setConfirm(event.target.value)}
          />
        </div>
      )}
      {failure !== undefined && <FormError message={failure} />}
      <ConfirmActions>
        <Button type="button" variant="ghost" disabled={busy} onClick={onBack}>
          {t("remove.back")}
        </Button>
        <Dialog.Close render={<Button variant="ghost" />} disabled={busy}>
          {t("common:actions.cancel")}
        </Dialog.Close>
        <Button type="submit" variant="destructive" disabled={!ready || busy}>
          {busy ? t("remove.busy") : t("remove.confirm")}
        </Button>
      </ConfirmActions>
    </form>
  );
}
