import { useTranslation } from "react-i18next";

import type { ExtensionPreview } from "#src/api/generated/api.schemas";
import { useExtensionName } from "#src/components/extensions/extension-names";

/** A sentence of the server with its code, as the API gives them beside its problems (`said`). */
type Said = ExtensionPreview["said"];

/** The values that name an extension, by its key or by its `owner/name`. */
const KEYS = new Set(["needed", "key", "other", "name", "broken"]);
const keyOf = (value: string) =>
  /^[\w.-]+\/[\w.-]+$/.test(value) ? value.replace("/", "--") : value;

/** Why an add or a removal was refused, as the body of the error gives it. */
type Refusal = { info?: { problems?: string[]; said?: Said } };

/**
 * The sentences of the server on an add or a removal, said by the console in its language (#1730).
 * One with no code is shown as the server wrote it.
 */
export function useServerMessages() {
  const { t, i18n } = useTranslation("extensions");
  const nameOf = useExtensionName();
  const list = (keys: string[]) =>
    new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(keys.map(nameOf));
  // A value the instance has no extension for stays as written: a file path, a column.
  const named = (value: string) => {
    const key = keyOf(value);
    const name = nameOf(key);
    return name === key ? value : name;
  };
  // The values that are keys of extensions are said by their names.
  const sayKnown = (message: Said[number]["message"], extension?: string): string => {
    const values: Record<string, string> = {};
    for (const [name, value] of Object.entries(message)) {
      if (Array.isArray(value)) values[name] = list(value);
      else if (name === "names") values[name] = list(String(value).split(", ").map(named));
      else values[name] = KEYS.has(name) ? named(String(value)) : String(value);
    }
    // The server does not say which extension asks for the database: the dialog knows.
    if (message.code === "noDatabase") values["name"] = extension ?? "";
    if (message.code === "brokenPlan" || message.code === "missingPackage") {
      values["name"] = String(message["extension"]);
    }
    const count = Array.isArray(message["needers"]) ? message["needers"].length : undefined;
    return t(`serverMessages.${message.code}` as "serverMessages.noDatabase", {
      ...values,
      ...(count === undefined ? {} : { count }),
    });
  };
  /** A sentence of `problems` or `warnings`, `said` being the codes that came with them. */
  const say = (said: Said | undefined, text: string, extension?: string) => {
    // A code this console does not know (an older one, as the desktop's) keeps the sentence.
    const known = said?.find((each) => each.text === text);
    const code = known?.message.code ?? "";
    const translated =
      code === "neededBy" || i18n.exists(`extensions:serverMessages.${code}` as "extensions:title");
    return known && translated ? sayKnown(known.message, extension) : text;
  };
  return {
    nameOf,
    say,
    /** The reasons of a refusal, when the server gave codes for them. */
    refusal: (error: unknown, extension: string) => {
      const { problems, said } = (error as Refusal).info ?? {};
      // A broken plan is said by its own sentence, not by its technical reasons.
      const broken = brokenPlanOf(error);
      if (broken) return sayKnown(broken);
      return said?.length
        ? problems?.map((problem) => say(said, problem, extension)).join(" ")
        : undefined;
    },
  };
}

const brokenPlanOf = (error: unknown) =>
  (error as Refusal).info?.said?.find((each) => each.message.code === "brokenPlan")?.message;

export const isBrokenExtension = (error: unknown) => brokenPlanOf(error) !== undefined;

/** An add refused because the extension itself is broken: said, with the technical reason folded. */
export function BrokenExtension({ error }: { error: unknown }) {
  const { t } = useTranslation("extensions");
  const message = brokenPlanOf(error);
  if (!message) return null;
  return (
    <div role="alert" className="flex flex-col gap-1 text-sm">
      <p className="text-destructive">
        {t("serverMessages.brokenPlan", { name: String(message["extension"]) })}
      </p>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">{t("serverMessages.details")}</summary>
        <ul className="mt-1 font-mono wrap-anywhere">
          {(error as Refusal).info?.problems?.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
