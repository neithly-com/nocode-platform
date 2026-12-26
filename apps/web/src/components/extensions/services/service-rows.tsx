import { Bell, FileText, type LucideIcon, Mail, Sparkles, TriangleAlert } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import type { ExtensionPreview } from "#src/api/generated/api.schemas";
import { Consequence } from "#src/components/confirmation";
import { Select } from "#src/components/ui/select";
import { Switch } from "#src/components/ui/switch";

/** A service of the project (ADR 0104), and who can answer it, as the API says them. */
export type AskedService = ExtensionPreview["services"][number];
export type ServiceName = AskedService["service"];
type Answerer = NonNullable<AskedService["who"]>;

export const SERVICE_ICONS: Record<ServiceName, LucideIcon> = {
  email: Mail,
  files: FileText,
  notify: Bell,
  ai: Sparkles,
};

/** The code of the project answers: the key the API gives it. */
export const PROJECT_CODE = "project";

/** The choices of who answers: the extensions that can, the code of the project, no one. */
export function useAnswerers() {
  const { t } = useTranslation("extensions");
  return (options: readonly Answerer[]) => [
    ...options.map(({ key, name }) => ({ value: key, label: name ?? t("services.projectChoice") })),
    { value: "", label: t("services.nobodyChoice") },
  ];
}

export type ServiceRow = AskedService & {
  /** Whether the person lets it use the service. */
  on: boolean;
  /** Asked for since the version of the branch. */
  fresh?: boolean;
  /** Says which extension asks for it, when several do. */
  named?: boolean;
  /** Choosing who answers, offered here; else only said. */
  choosable?: boolean;
  /** What to know when no one answers it. */
  nobody: string;
};

/**
 * The services one or several extensions ask for: what each lets them do, who answers, and the
 * switch by which the person agrees to it. Refused or with no one to answer, a line says what fails.
 */
export function ServiceRows({
  rows,
  onAllow,
  onAnswerer,
  disabled,
}: {
  rows: readonly ServiceRow[];
  onAllow: (row: ServiceRow, on: boolean) => void;
  onAnswerer?: (service: ServiceName, who: string | null) => void;
  disabled: boolean;
}) {
  return (
    <ul className="divide-y rounded-lg border">
      {rows.map((row) => (
        <Row
          key={`${row.extension} ${row.service}`}
          row={row}
          onAllow={onAllow}
          onAnswerer={onAnswerer}
          disabled={disabled}
        />
      ))}
    </ul>
  );
}

function Row({
  row,
  onAllow,
  onAnswerer,
  disabled,
}: {
  row: ServiceRow;
  onAllow: (row: ServiceRow, on: boolean) => void;
  onAnswerer: ((service: ServiceName, who: string | null) => void) | undefined;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation("extensions");
  const id = useId();
  const answerers = useAnswerers();
  const { service, who, on, unanswered } = row;
  const Icon = SERVICE_ICONS[service];
  const name = t(`services.name.${service}`);
  const lacking = on && unanswered.length > 0;
  const missing = !lacking
    ? undefined
    : who === null
      ? row.nobody
      : t("services.elsewhere", {
          name: who.name,
          apps: new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(unanswered),
        });
  return (
    <li className="flex flex-col gap-1.5 px-3 py-2.5 text-sm">
      <div className="flex items-center gap-3">
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <label htmlFor={id} className="flex min-w-0 flex-1 flex-col">
          <span className="flex flex-wrap items-center gap-2 font-medium">
            {name}
            {row.named && (
              <span className="text-xs font-normal text-muted-foreground">
                {t("services.forExtension", { name: row.extensionName })}
              </span>
            )}
            {row.fresh && (
              <span className="rounded-full border border-status-waiting/30 bg-status-waiting/10 px-2 text-xs leading-5 text-status-waiting">
                {t("services.new")}
              </span>
            )}
          </span>
          <span className="text-xs text-muted-foreground">{t(`services.allows.${service}`)}</span>
        </label>
        {onAnswerer && row.choosable && on ? (
          <Select
            aria-label={t("services.answers", { service: name })}
            value={who?.key ?? ""}
            disabled={disabled}
            wrapperClassName="w-44 shrink-0"
            className={lacking ? "border-status-waiting" : undefined}
            onChange={(event) => onAnswerer(service, event.target.value || null)}
          >
            {answerers(row.options).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        ) : (
          <span className="text-xs text-muted-foreground">
            {who === null
              ? t("services.byNobody")
              : who.name === null
                ? t("services.byProject")
                : t("services.by", { name: who.name })}
          </span>
        )}
        <Switch
          id={id}
          aria-label={t("services.allow", { name: row.extensionName, service: name })}
          checked={on}
          disabled={disabled}
          onCheckedChange={(next) => onAllow(row, next)}
        />
      </div>
      {!on && (
        <p className="flex items-start gap-1.5 pl-7 text-xs text-status-waiting">
          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          {t(`services.refused.${service}`)}
        </p>
      )}
      {missing !== undefined && <Consequence tone="warning">{missing}</Consequence>}
    </li>
  );
}
