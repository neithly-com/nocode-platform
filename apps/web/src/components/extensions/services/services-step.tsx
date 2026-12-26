import { useTranslation } from "react-i18next";

import type { ExtensionItem } from "#src/api/generated/api.schemas";
import { Consequence } from "#src/components/confirmation";
import {
  type AskedService,
  type ServiceName,
  ServiceRows,
} from "#src/components/extensions/services/service-rows";

export type { AskedService };

/** What the person changed: the switches by `extension service`, and who answers a service. */
export type ServiceChoice = {
  switched: Record<string, boolean>;
  answerers: Partial<Record<ServiceName, string | null>>;
};
export const NO_CHOICE: ServiceChoice = { switched: {}, answerers: {} };

/** What the API is told of them, with an add or alone. */
export type ServiceChoices = {
  allow?: Record<string, ServiceName[]>;
  services?: Partial<Record<ServiceName, string | null>>;
};

const keyOf = ({ extension, service }: Pick<AskedService, "extension" | "service">) =>
  `${extension} ${service}`;

/** On at the start for a service new to the branch, else as the person left it there. */
export const isAllowed = (asked: AskedService, { switched }: ServiceChoice) =>
  switched[keyOf(asked)] ?? asked.allowed ?? true;

export const withSwitch = (choice: ServiceChoice, asked: AskedService, on: boolean) => ({
  ...choice,
  switched: { ...choice.switched, [keyOf(asked)]: on },
});

/** The choices as the API takes them: only what the person was shown, whatever is new since. */
export function servicesSent(asks: readonly AskedService[], choice: ServiceChoice): ServiceChoices {
  if (asks.length === 0) return {};
  const allow: Record<string, ServiceName[]> = {};
  for (const asked of asks) {
    const allowed = (allow[asked.extension] ??= []);
    if (isAllowed(asked, choice)) allowed.push(asked.service);
  }
  const { answerers } = choice;
  return { allow, ...(Object.keys(answerers).length > 0 ? { services: answerers } : {}) };
}

/**
 * The step of an add or an update where the person agrees to what the extension does with the
 * services of the project (ADR 0104), new ones first, and chooses who answers those no one does.
 */
export function ServicesStep({
  extension,
  installed,
  asks,
  choice,
  onChoice,
  disabled,
}: {
  extension: ExtensionItem;
  /** The version on the branch, for an update. */
  installed: string | undefined;
  asks: readonly AskedService[];
  choice: ServiceChoice;
  onChoice: (choice: ServiceChoice) => void;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation("extensions");
  const isFresh = (asked: AskedService) =>
    installed !== undefined && asked.extension === extension.id && asked.allowed === null;
  const fresh = asks.filter(isFresh);
  const names = [...new Set(asks.map((asked) => asked.extensionName))];
  const rows = [...fresh, ...asks.filter((asked) => !isFresh(asked))].map((asked) => ({
    ...asked,
    on: isAllowed(asked, choice),
    fresh: isFresh(asked),
    named: names.length > 1,
    // One the person just gave to someone stays a choice.
    choosable: asked.unanswered.length > 0 || asked.service in choice.answerers,
    nobody: t(`services.nobody.${asked.service}`, { name: asked.extensionName }),
  }));
  return (
    <div className="flex flex-col gap-3">
      {fresh.length > 0 && installed !== undefined ? (
        <Consequence
          tone="warning"
          title={t("services.more", {
            name: extension.name,
            version: extension.version,
            count: fresh.length,
          })}
        >
          {fresh.map(({ service }) => t(`services.before.${service}`, { version: installed }))}
        </Consequence>
      ) : (
        <p className="text-sm text-muted-foreground">
          {names.length > 1
            ? t("services.introMany", {
                names: new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(names),
              })
            : t("services.intro", { name: names[0] })}
        </p>
      )}
      <ServiceRows
        rows={rows}
        disabled={disabled}
        onAllow={(row, on) => onChoice(withSwitch(choice, row, on))}
        onAnswerer={(service, who) =>
          onChoice({ ...choice, answerers: { ...choice.answerers, [service]: who } })
        }
      />
    </div>
  );
}
