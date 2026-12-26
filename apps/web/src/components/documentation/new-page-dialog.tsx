import { useQueryClient } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { getListDraftsQueryKey, getReadDraftQueryKey, saveDrafts } from "#src/api/generated/api";
import type { Drafts } from "#src/api/generated/api.schemas";
import { pagePathOf, pageTextOf } from "#src/components/documentation/pages";
import { FormDialog } from "#src/components/form-dialog";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Field } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { RequiredLabel } from "#src/components/ui/required-label";

/**
 * « Nouvelle page » of the documentation (#566): a title, which names its file in `docs/` and is
 * its heading, saved as a draft until the commit; the page opens once written.
 */
export function NewPageDialog({
  projectId,
  branch,
  drafts,
  taken,
  open,
  onOpenChange,
  onCreated,
}: {
  projectId: string;
  branch: string;
  drafts: Drafts;
  /** The files of the branch, drafts included: a page never takes the name of one. */
  taken: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (path: string) => void;
}) {
  const { t } = useTranslation("creating");
  const queryClient = useQueryClient();
  const id = useId();
  const [title, setTitle] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [tried, setTried] = useState(false);
  const path = pagePathOf(title);
  const refusal =
    path === undefined
      ? t("page.noName")
      : taken.has(path)
        ? t("fileExists", { file: path })
        : undefined;

  const submit = async () => {
    setTried(true);
    setFailure(undefined);
    if (refusal !== undefined || path === undefined) return;
    setSending(true);
    try {
      const saved = await saveDrafts(projectId, {
        branch,
        drafts: [{ path, content: pageTextOf(title), base: drafts.head, baseSha: null }],
      });
      for (const draft of saved.drafts) {
        queryClient.setQueryData(
          getReadDraftQueryKey(projectId, { branch, path: draft.path }),
          draft,
        );
      }
      await queryClient.invalidateQueries({
        queryKey: getListDraftsQueryKey(projectId, { branch }),
      });
      setTitle("");
      setTried(false);
      onCreated(path);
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
      onClose={() => {
        setFailure(undefined);
        setTried(false);
      }}
      icon={BookOpen}
      title={t("page.title")}
      actionsClassName="mt-2"
      sending={sending}
      onSubmit={() => void submit()}
      error={(tried ? refusal : undefined) ?? failure}
      submitLabel={t("page.create")}
    >
      <Field>
        <RequiredLabel htmlFor={id}>{t("page.label")}</RequiredLabel>
        <Input
          id={id}
          value={title}
          required
          autoFocus
          aria-invalid={tried && refusal !== undefined}
          onChange={(event) => setTitle(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}
