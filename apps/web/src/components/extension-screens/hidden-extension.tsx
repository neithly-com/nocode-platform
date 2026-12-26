import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getListDraftsQueryKey,
  getReadExtensionScreensQueryKey,
  useRestoreExtensionScreens,
} from "#src/api/generated/api";
import type { ExtensionScreens } from "#src/api/generated/api.schemas";
import { Consequence } from "#src/components/confirmation";
import { useExtensionName } from "#src/components/extensions/extension-names";
import { FormError } from "#src/components/form";
import { Button } from "#src/components/ui/button";
import { useCanWrite } from "#src/lib/rights";

type Hidden = ExtensionScreens["hidden"][number];

/**
 * An extension whose screens the tool does not draw, and why (ADR 0090). One that was changed after
 * it was signed can be put back as it was: its official files come back as changes of the branch,
 * never as a commit, and its screens show again once they match what was signed.
 */
export function HiddenExtension({
  projectId,
  branch,
  hidden,
}: {
  projectId: string;
  branch: string;
  hidden: Hidden;
}) {
  const { t } = useTranslation("screens");
  const canWrite = useCanWrite();
  const client = useQueryClient();
  const [restored, setRestored] = useState(false);
  const restore = useRestoreExtensionScreens({
    mutation: {
      onSuccess: async () => {
        setRestored(true);
        await Promise.all([
          client.invalidateQueries({ queryKey: getListDraftsQueryKey(projectId, { branch }) }),
          client.invalidateQueries({
            queryKey: getReadExtensionScreensQueryKey(projectId, { branch }),
          }),
        ]);
      },
    },
  });
  const name = useExtensionName()(hidden.extension);
  const canRestore = hidden.reason === "modified" || hidden.reason === "extra_file";
  return (
    <section aria-label={name} className="flex flex-col gap-4 rounded-xl border bg-card p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">
          {/* Only a change in the project is said as one: the other reasons are not its doing. */}
          {t(canRestore ? "hidden.heading" : "hidden.headingNotShown", { extension: name })}
        </h2>
        {hidden.reason !== "no_registry" && (
          <span className="rounded-full border px-2 text-xs text-status-waiting">
            {t("hidden.badge")}
          </span>
        )}
      </div>
      <Consequence tone="warning" alert>
        {t(`hidden.${hidden.reason}`, { extension: name, version: hidden.version })}
      </Consequence>
      {restore.isError && <FormError message={t("hidden.restoreFailed")} />}
      {restored && (
        <p role="status" className="flex items-center gap-1.5 text-sm text-status-completed">
          <Check aria-hidden className="size-4" />
          {t("hidden.restored", { branch })}
        </p>
      )}
      {canRestore && !restored && (
        // A reader sees why the screens are hidden, and has nothing to press.
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={!canWrite || restore.isPending}
            onClick={() =>
              restore.mutate({ projectId, data: { branch, extension: hidden.extension } })
            }
          >
            {t("hidden.restore")}
          </Button>
        </div>
      )}
    </section>
  );
}
