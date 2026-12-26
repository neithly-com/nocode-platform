import { both } from "../extension/label";

/**
 * The settings asked at install, each by a function that says its name first:
 * `toggle("Let people sign up", { default: true })`. They make what `setting.boolean()` and the
 * others make; a setting kept in a variable has that of its name (`BASIC_AUTH_TOKEN_TTL`), which
 * `defineExtension` gives it.
 */

/** Yes or no. It may change which files are copied. */
export const toggle = (name: string, options: { default?: boolean } = {}) =>
  ({ type: "boolean", label: both(name), ...options }) as const;

/** One of a list. It may change which files are copied. */
export const choice = <const O extends readonly [string, ...string[]]>(
  name: string,
  options: O,
  more: { default?: O[number] } = {},
) => ({ type: "choice", options, label: both(name), ...more }) as const;

/** A text, kept in a variable. */
export const text = (name: string, options: { default?: string } = {}) =>
  ({ type: "string", label: both(name), ...options }) as const;

/** A number, kept in a variable. */
export const number = (name: string, options: { default?: number } = {}) =>
  ({ type: "number", label: both(name), ...options }) as const;

/** A secret the tool makes at install, of `length` random bytes, kept in a variable. */
export const generated = (name: string, options: { length?: number } = {}) =>
  ({ type: "secret", label: both(name), generate: options.length ?? 32 }) as const;
