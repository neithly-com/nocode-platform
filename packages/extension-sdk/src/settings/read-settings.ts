import type { Settings, SettingValue } from "./setting";

/** A setting kept in a variable: how to read it. */
export type SettingVariable = {
  env: string;
  type: "string" | "number" | "secret";
  default?: string | number;
  /** The shortest a secret may be. */
  length?: number;
};

/** Why a setting cannot be read: it names the variable, never its value. */
export class SettingError extends Error {}

function valueOf(variable: SettingVariable, given: string | undefined): SettingValue {
  const { env, type, length } = variable;
  // `.env.example` writes a variable to fill as `NAME=`: empty is not given.
  if (given === undefined || given === "") {
    if (variable.default !== undefined) return variable.default;
    throw new SettingError(`${env} is missing`);
  }
  if (type === "number") {
    const number = Number(given);
    if (!Number.isFinite(number)) throw new SettingError(`${env} is not a number`);
    return number;
  }
  if (length !== undefined && given.length < length) {
    throw new SettingError(`${env} is shorter than ${length} characters`);
  }
  return given;
}

/**
 * The settings of an extension: those chosen at install, and those kept in a variable. A variable
 * is read when its setting is, so one that is missing fails what needs it and nothing else.
 */
export function readSettings(
  chosen: Settings,
  variables: Readonly<Record<string, SettingVariable>> | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): Settings {
  if (variables === undefined) return chosen;
  const settings = { ...chosen };
  for (const [name, variable] of Object.entries(variables)) {
    Object.defineProperty(settings, name, {
      enumerable: true,
      get: () => valueOf(variable, environment[variable.env]),
    });
  }
  return settings;
}
