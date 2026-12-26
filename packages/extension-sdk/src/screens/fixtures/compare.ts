import { screen as screenSchema } from "@repo/extensions/screens";

import type { ScreenDefinition } from "../screen";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const isObject = (value: unknown): value is { [key: string]: unknown } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The English sentence of a key such as `matrix.title`, in the nested object of `locales/en.json`. */
function sentence(words: unknown, key: string): string {
  const found = key
    .split(".")
    .reduce<unknown>((at, part) => (isObject(at) ? at[part] : undefined), words);
  if (typeof found !== "string") throw new Error(`No English text for the key ${key}`);
  return found;
}

/** The JSON of a screen with its `{ "key": … }` texts replaced by their English sentence. */
export function inEnglish(value: unknown, words: unknown): Json {
  if (Array.isArray(value)) return value.map((one) => inEnglish(one, words));
  if (!isObject(value)) return value as Json;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === "key" && typeof value.key === "string")
    return sentence(words, value.key);
  return Object.fromEntries(
    Object.entries(value).map(([name, one]) => [name, inEnglish(one, words)]),
  );
}

/** Paths of `raw` that `parsed` no longer has: what the schema of `@repo/extensions` drops. */
export function droppedKeys(raw: unknown, parsed: unknown, at = ""): string[] {
  if (Array.isArray(raw))
    return raw.flatMap((one, index) =>
      droppedKeys(one, Array.isArray(parsed) ? parsed[index] : undefined, `${at}[${index}]`),
    );
  if (!isObject(raw)) return [];
  const into = isObject(parsed) ? parsed : {};
  return Object.entries(raw).flatMap(([name, one]) =>
    name in into ? droppedKeys(one, into[name], `${at}.${name}`) : [`${at}.${name}`],
  );
}

/** Both forms as the console reads them, and what the schema drops from the one written by hand. */
export function compared(fixture: unknown, words: unknown, built: ScreenDefinition) {
  const hand = inEnglish(fixture, words);
  const parsed = screenSchema.parse(hand);
  return {
    hand: parsed,
    sdk: screenSchema.parse(JSON.parse(JSON.stringify(built.screen))),
    dropped: droppedKeys(hand, parsed),
  };
}
