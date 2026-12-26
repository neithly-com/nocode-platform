import { useTranslation } from "react-i18next";

import type { ExtensionItem } from "#src/api/generated/api.schemas";
import { Select } from "#src/components/ui/select";
import { Switch } from "#src/components/ui/switch";
import { cn } from "#src/lib/utils";

/** A name of the code said as a word: no label given, the name with a capital. */
const spoken = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** What the settings of an extension hold: a switch is a boolean, a choice is one of its options. */
export type Settings = Record<string, boolean | string>;

/** The settings of an extension at their defaults: what its plan is before the person picks. */
export const defaultSettings = (extension: ExtensionItem): Settings =>
  Object.fromEntries(extension.planSettings.map((setting) => [setting.name, setting.default]));

/**
 * The switches and choices that pick the plan of an extension, one row each. The window that adds
 * it (a step of its own) and the tab of its page (settings it has on a branch) both draw them, so
 * a setting looks and answers the same in both. `framed` puts the rows in a card, as the tab does.
 */
export function SettingsFields({
  extension,
  settings,
  disabled,
  framed,
  onChange,
}: {
  extension: Pick<ExtensionItem, "planSettings">;
  settings: Settings;
  disabled: boolean;
  framed?: boolean;
  onChange: (name: string, value: boolean | string) => void;
}) {
  const { i18n } = useTranslation();
  const french = i18n.language.startsWith("fr");
  return (
    <ul
      className={cn(
        "flex flex-col",
        framed ? "divide-y overflow-hidden rounded-lg border" : "gap-2",
      )}
    >
      {extension.planSettings.map((setting) => {
        const label =
          setting.label === null
            ? spoken(setting.name)
            : french
              ? setting.label.fr
              : setting.label.en;
        const value = settings[setting.name];
        return (
          <li key={setting.name} className={cn(framed && "px-3 py-2.5")}>
            <label className="flex items-center justify-between gap-3 text-sm">
              {label}
              {setting.options.length === 0 ? (
                <Switch
                  checked={value === true}
                  disabled={disabled}
                  onCheckedChange={(checked) => onChange(setting.name, checked)}
                />
              ) : (
                <Select
                  value={String(value)}
                  disabled={disabled}
                  onChange={(event) => onChange(setting.name, event.target.value)}
                >
                  {setting.options.map((option) => (
                    <option key={option} value={option}>
                      {spoken(option)}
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
