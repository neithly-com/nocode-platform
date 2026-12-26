import type { Label } from "../extension/label";

/** The value of a setting that changes the plan, or of a variable. */
export type SettingValue = boolean | string | number;
export type Settings = Record<string, SettingValue>;

/** `env` is left out by the functions of `./settings`: `defineExtension` names the variable. */
export type SettingDefinition =
  | { type: "boolean"; default?: boolean; label?: Label }
  | { type: "choice"; options: readonly string[]; default?: string; label?: Label }
  | { type: "string"; env?: string; default?: string; label?: Label }
  | { type: "number"; env?: string; default?: number; label?: Label }
  | { type: "secret"; env?: string; generate?: number; label?: Label };

/** The settings asked at install, by kind. */
export const setting = {
  boolean: (options: { default?: boolean; label?: Label } = {}) =>
    ({ type: "boolean", ...options }) as const,
  choice: <const O extends readonly [string, ...string[]]>(
    options: O,
    more: { default?: O[number]; label?: Label } = {},
  ) => ({ type: "choice", options, ...more }) as const,
  string: (options: { env: string; default?: string; label?: Label }) =>
    ({ type: "string", ...options }) as const,
  number: (options: { env: string; default?: number; label?: Label }) =>
    ({ type: "number", ...options }) as const,
  secret: (options: { env: string; generate?: number; label?: Label }) =>
    ({ type: "secret", ...options }) as const,
};

/** The value a setting has once installed. */
export type ValueOf<D> = D extends { type: "boolean" }
  ? boolean
  : D extends { type: "choice"; options: readonly (infer O)[] }
    ? O
    : D extends { type: "number" }
      ? number
      : string;
export type SettingsOf<D extends Record<string, SettingDefinition>> = {
  [K in keyof D]: ValueOf<D[K]>;
};
