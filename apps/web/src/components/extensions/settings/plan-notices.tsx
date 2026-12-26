import { useTranslation } from "react-i18next";

import type { ExtensionPreview } from "#src/api/generated/api.schemas";
import { useServerMessages } from "#src/components/extensions/server-messages";

type Said = { preview: ExtensionPreview; extensionName: string };

/** Nothing of the plan stops its writing, and nothing in it waits for a choice or an import. */
export function canWritePlan(preview: ExtensionPreview, stay: boolean) {
  return (
    preview.problems.length === 0 &&
    preview.choices.length === 0 &&
    // Staying on the version only matters while there is something to drag along to stay from.
    !(stay && preview.set.some((step) => step.follows.length > 0)) &&
    preview.set.every((step) => step.importFrom === null)
  );
}

/** What stops the plan, said where it can be corrected. */
export function PlanProblems({ preview, extensionName }: Said) {
  const { say } = useServerMessages();
  if (preview.problems.length === 0) return null;
  return (
    <ul role="alert" className="flex flex-col gap-1 text-sm text-destructive">
      {preview.problems.map((problem) => (
        <li key={problem}>{say(preview.said, problem, extensionName)}</li>
      ))}
    </ul>
  );
}

/** The files the plan would leave with conflict markers, to solve in the editor. */
export function PlanConflicts({ preview }: Pick<Said, "preview">) {
  const { t } = useTranslation("extensions");
  if (preview.conflicts.length === 0) return null;
  return (
    <div role="alert" className="flex flex-col gap-1 rounded-lg border border-destructive/40 p-2.5">
      <p className="text-destructive">{t("add.conflicts", { count: preview.conflicts.length })}</p>
      <ul className="font-mono text-xs">
        {preview.conflicts.map((path) => (
          <li key={path}>{path}</li>
        ))}
      </ul>
    </div>
  );
}

/** What the person should know of the plan, which does not stop it. */
export function PlanWarnings({ preview, extensionName }: Said) {
  const { say } = useServerMessages();
  if (preview.warnings.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
      {preview.warnings.map((warning) => (
        <li key={warning}>{say(preview.said, warning, extensionName)}</li>
      ))}
    </ul>
  );
}
