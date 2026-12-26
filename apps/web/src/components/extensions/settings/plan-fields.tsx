import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";

import type { ExtensionItem } from "#src/api/generated/api.schemas";
import { MultiCombobox } from "#src/components/ui/multi-combobox";
import { Select } from "#src/components/ui/select";
import { Switch } from "#src/components/ui/switch";
import type { useApplicationsRead } from "#src/lib/applications-read";
import { cn } from "#src/lib/utils";

/** What an extension asks when it is added, and lets change after: where it is, and its settings. */

export type Settings = Record<string, boolean | string>;
export type Applications = NonNullable<ReturnType<typeof useApplicationsRead>["data"]>;

/** The settings of a module at their defaults: what the plan is before the person picks. */
export const defaultsOf = (extension: ExtensionItem): Settings =>
  Object.fromEntries(extension.planSettings.map((setting) => [setting.name, setting.default]));

export function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The applications it goes to, those of a kind it is not made for greyed out with why. */
export function ApplicationsField({
  extension,
  read,
  value,
  onChange,
  disabled,
}: {
  extension: ExtensionItem;
  read: Applications;
  value: string[];
  onChange: (apps: string[]) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation("extensions");
  const title = t("add.apps", { targets: extension.targets.join(", ") });
  return (
    <Group title={title}>
      {read.applications.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("add.noApps")}</p>
      ) : (
        <MultiCombobox
          aria-label={title}
          placeholder={t("add.pickApps")}
          disabled={disabled}
          options={read.applications.map((application) => {
            const kind = read.kinds[application.id];
            const fits = kind !== undefined && extension.targets.includes(kind);
            return {
              value: application.slug,
              label: application.name,
              description: `apps/${application.slug}`,
              disabled: !fits,
              ...(fits ? {} : { hint: t("add.otherKind", { kind: kind ?? "?" }) }),
            };
          })}
          value={value}
          onValueChange={onChange}
        />
      )}
    </Group>
  );
}

/** The booleans and choices that pick its plan. `framed`, on a page rather than in a dialog. */
export function SettingsFields({
  extension,
  value,
  onChange,
  disabled,
  framed = false,
}: {
  extension: ExtensionItem;
  value: Settings;
  onChange: (settings: Settings) => void;
  disabled: boolean;
  framed?: boolean;
}) {
  const { i18n } = useTranslation("extensions");
  const french = i18n.language.startsWith("fr");
  return (
    <ul
      className={cn(
        "flex flex-col gap-2",
        framed && "gap-0 divide-y rounded-lg border [&>li]:px-3 [&>li]:py-2.5",
      )}
    >
      {extension.planSettings.map(({ name, label, options }) => {
        const change = (next: boolean | string) => onChange({ ...value, [name]: next });
        return (
          <li key={name}>
            <label className="flex items-center justify-between gap-3 text-sm">
              {label === null ? name : french ? label.fr : label.en}
              {options.length === 0 ? (
                <Switch
                  checked={value[name] === true}
                  disabled={disabled}
                  onCheckedChange={change}
                />
              ) : (
                <Select
                  value={String(value[name])}
                  disabled={disabled}
                  onChange={(event) => change(event.target.value)}
                >
                  {options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </Select>
              )}
            </label>
          </li>
        );
      })}
    </ul>
  );
}
