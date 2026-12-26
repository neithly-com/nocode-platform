import { Checkbox } from "@base-ui/react/checkbox";
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { DraftsDraftsItem } from "#src/api/generated/api.schemas";
import type { ChangeGroup } from "#src/lib/editor/change-groups";
import { cn } from "#src/lib/utils";

const LETTERS = { added: "A", modified: "M", deleted: "D" } as const;

/** The files of a commit, by folder, each folder folded or not: ticked, chosen to be compared. */
export function CommitFiles({
  id,
  groups,
  isOpen,
  onOpen,
  shown,
  onShow,
  isChecked,
  onCheck,
  errorsOf,
}: {
  id: string;
  groups: readonly ChangeGroup<DraftsDraftsItem>[];
  isOpen: (folder: string) => boolean;
  onOpen: (folders: readonly string[], open: boolean) => void;
  shown: string | undefined;
  onShow: (path: string) => void;
  isChecked: (path: string) => boolean;
  onCheck: (path: string, checked: boolean) => void;
  errorsOf: (path: string) => number;
}) {
  const { t } = useTranslation(["editor", "common"]);
  const total = groups.reduce((sum, group) => sum + group.files.length, 0);
  const folders = groups.map((group) => group.folder);
  const anyOpen = folders.some(isOpen);
  return (
    <div className="flex min-h-0 flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
        <span>
          {t("commit.files", { count: total })} · {t("commit.folders", { count: groups.length })}
        </span>
        <button
          type="button"
          className="hit-area text-primary"
          onClick={() => onOpen(folders, !anyOpen)}
        >
          {anyOpen ? t("commit.foldAll") : t("commit.unfoldAll")}
        </button>
      </div>
      <ul aria-label={t("files.title")} className="flex min-h-0 flex-col gap-1 overflow-auto">
        {groups.map(({ folder, files }, at) => {
          const open = isOpen(folder);
          const name = folder || t("files.root");
          return (
            <li key={folder} className="flex flex-col gap-1">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={open ? `${id}-folder-${at}` : undefined}
                aria-label={t("commit.folder", { folder: name, count: files.length })}
                onClick={() => onOpen([folder], !open)}
                className="hit-area flex min-h-[24px] items-center gap-1.5 px-1 text-xs text-muted-foreground"
              >
                <span className="truncate font-mono">{name}</span>
                <span className="rounded bg-muted px-1.5 tabular-nums">{files.length}</span>
                {/* At the right edge of the row, as in the elements and the packages. */}
                <ChevronDown
                  aria-hidden
                  className={cn(
                    "ml-auto size-3.5 shrink-0 transition-transform duration-fast",
                    !open && "-rotate-90",
                  )}
                />
              </button>
              {open && (
                <ul id={`${id}-folder-${at}`} className="flex flex-col gap-1">
                  {files.map(({ item: draft, name: file }) => {
                    const ready = !draft.stale && !draft.conflicted;
                    const errors = errorsOf(draft.path);
                    return (
                      <li
                        key={draft.path}
                        className={cn(
                          "flex items-start gap-2 rounded-lg border p-2",
                          draft.path === shown && "border-primary",
                        )}
                      >
                        <Checkbox.Root
                          id={`${id}-file-${draft.path}`}
                          aria-label={t("commit.one", { path: draft.path })}
                          checked={isChecked(draft.path)}
                          disabled={!ready}
                          onCheckedChange={(checked) => onCheck(draft.path, checked)}
                          className="hit-area mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border border-input data-[checked]:border-primary data-[checked]:bg-primary data-[disabled]:opacity-50"
                        >
                          <Checkbox.Indicator className="text-primary-foreground">
                            <Check aria-hidden className="size-3" />
                          </Checkbox.Indicator>
                        </Checkbox.Root>
                        <button
                          type="button"
                          aria-pressed={draft.path === shown}
                          onClick={() => onShow(draft.path)}
                          className="flex min-w-0 flex-1 flex-col items-start text-left"
                        >
                          <span className="flex w-full items-center gap-1.5 text-sm">
                            <span aria-hidden className="font-mono text-xs text-status-waiting">
                              {LETTERS[draft.kind]}
                            </span>
                            <span className="sr-only">
                              {t("common:labelled", {
                                label: t(`drafts.kinds.${draft.kind}`),
                                text: "",
                              })}
                            </span>
                            <span className="truncate font-medium">{file}</span>
                            {errors > 0 && (
                              <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
                                {t("commit.fileErrors", { count: errors })}
                              </span>
                            )}
                          </span>
                          {!ready && (
                            <span className="text-xs text-destructive">
                              {draft.stale ? t("commit.toMerge") : t("commit.toResolve")}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
