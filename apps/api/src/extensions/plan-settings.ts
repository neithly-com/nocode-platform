import type { Extension } from "@repo/extensions/extension";

/** What a setting that picks a plan takes when nothing is given. */
export function planDefaultOf(
  setting: Extract<NonNullable<Extension["settings"]>[string], { type: "boolean" | "choice" }>,
) {
  return setting.type === "boolean"
    ? (setting.default ?? false)
    : (setting.default ?? setting.options[0]!);
}

/** The values of the settings that pick a plan: those given, else their defaults. */
export function planSettingsOf(extension: Extension, given: Record<string, boolean | string>) {
  const settings: Record<string, boolean | string> = {};
  for (const [name, setting] of Object.entries(extension.settings ?? {})) {
    if (setting.type === "boolean") {
      const value = given[name];
      settings[name] = typeof value === "boolean" ? value : planDefaultOf(setting);
    } else if (setting.type === "choice") {
      const value = given[name];
      settings[name] =
        typeof value === "string" && setting.options.includes(value)
          ? value
          : planDefaultOf(setting);
    }
  }
  return settings;
}
