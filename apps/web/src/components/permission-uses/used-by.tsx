import { Clock, FileCode, Globe, type LucideIcon, Workflow, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Tooltip } from "#src/components/ui/tooltip";

/** What the tool says of a place that asks for a permission, in the order the icons are drawn. */
export interface Use {
  kind: "route" | "workflow" | "event" | "schedule" | "code";
  path: string;
}

const KINDS: { kind: Use["kind"]; icon: LucideIcon }[] = [
  { kind: "route", icon: Globe },
  { kind: "workflow", icon: Workflow },
  { kind: "event", icon: Zap },
  { kind: "schedule", icon: Clock },
  { kind: "code", icon: FileCode },
];

/** Files a tooltip names; the others are counted ("and 6 others"). */
const LISTED = 3;

/** `apps/api/src/orders/cancel.ts` as `orders/cancel.ts`, keeping the app when there are several. */
const shortPath = (path: string, several: boolean) =>
  path.replace(/^apps\/([^/]+)\/src\//, several ? "$1/" : "");

/**
 * Where the code of the project asks for a permission (mockup 2 of the permissions screens): one
 * icon per kind of place, and over it the files, the first ones only. The icon says its kind and
 * its count too, so that the shape does not stand alone.
 */
export function UsedBy({ uses, apps }: { uses: readonly Use[]; apps: number }) {
  const { t } = useTranslation("screens");
  if (uses.length === 0) {
    return (
      <span className="text-muted-foreground" role="img" aria-label={t("usedBy.none")}>
        –
      </span>
    );
  }
  return (
    <div className="flex items-center gap-2">
      {KINDS.flatMap(({ kind, icon: Icon }) => {
        const files = [...new Set(uses.filter((use) => use.kind === kind).map((use) => use.path))];
        if (files.length === 0) return [];
        const label = t("usedBy.kindFiles", {
          kind: t(`usedBy.kind.${kind}`),
          count: files.length,
        });
        return [
          <Tooltip
            key={kind}
            content={
              <div className="flex flex-col gap-0.5">
                <span className="font-medium">{label}</span>
                {files.slice(0, LISTED).map((file) => (
                  <span key={file} className="font-mono">
                    {shortPath(file, apps > 1)}
                  </span>
                ))}
                {files.length > LISTED && (
                  <span className="text-muted-foreground">
                    {t("usedBy.others", { count: files.length - LISTED })}
                  </span>
                )}
              </div>
            }
          >
            <span role="img" aria-label={label} tabIndex={0} className="inline-flex">
              <Icon aria-hidden className="size-4" />
            </span>
          </Tooltip>,
        ];
      })}
    </div>
  );
}

/** The icons and the sentence under the table: what each kind of place is. */
export function UsedByLegend() {
  const { t } = useTranslation("screens");
  return (
    <ul className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
      {KINDS.map(({ kind, icon: Icon }) => (
        <li key={kind} className="flex items-center gap-1.5">
          <Icon aria-hidden className="size-3.5" />
          {t(`usedBy.kind.${kind}`)}
        </li>
      ))}
      <li>{t("usedBy.hint")}</li>
    </ul>
  );
}
