import type { SettingDefinition, SettingsOf } from "../settings/setting";

/** What a condition of `include` or `exclude` is asked about. */
export type ConditionContext<S> = { settings: S; target: string };
export type Condition<S> = (context: ConditionContext<S>) => boolean;

/** A condition true for the applications of one kind: files of that framework only. */
export const target =
  (kind: string): Condition<unknown> =>
  (context) =>
    context.target === kind;

export type ExtensionDefinition<D extends Record<string, SettingDefinition>> = {
  /** `owner/name`: the owner of its GitHub repository at the first publication, then fixed for good. */
  id: string;
  name: string;
  version: string;
  description?: string;
  targets?: readonly string[];
  settings?: D;
  /** Patterns of paths copied only when their condition holds. */
  include?: Record<string, Condition<SettingsOf<D>>>;
  /** Patterns of paths never copied: tests, fixtures. */
  exclude?: readonly string[];
  [presentation: string]: unknown;
};

export function defineExtension<const D extends Record<string, SettingDefinition> = {}>(
  definition: ExtensionDefinition<D>,
): ExtensionDefinition<D> & { kind: "extension" };
export function defineExtension(
  definition: ExtensionDefinition<Record<string, SettingDefinition>>,
) {
  const { settings } = definition;
  if (settings === undefined) return { kind: "extension" as const, ...definition };
  const named = Object.fromEntries(
    Object.entries(settings).map(([name, setting]) => [
      name,
      withVariable(definition.id, name, setting),
    ]),
  );
  return { kind: "extension" as const, ...definition, settings: named };
}

const upperSnake = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();

/** A setting kept in a variable, with the name of that variable: `BASIC_AUTH_TOKEN_TTL`. */
function withVariable(id: string, name: string, setting: SettingDefinition): SettingDefinition {
  if (setting.type === "boolean" || setting.type === "choice" || setting.env !== undefined) {
    return setting;
  }
  return {
    ...setting,
    env: `${upperSnake(id.slice(id.lastIndexOf("/") + 1))}_${upperSnake(name)}`,
  };
}
