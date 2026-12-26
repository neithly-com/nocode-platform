import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { ExtensionPreview } from "#src/api/generated/api.schemas";
import { githubRepository, Readme } from "#src/components/readme";
import { Button } from "#src/components/ui/button";
import { Summary } from "#src/components/ui/disclosure";
import { InlineCode } from "#src/components/ui/inline-code";
import { usePreference } from "#src/lib/preferences";
import { day } from "#src/lib/time";
import { cn } from "#src/lib/utils";

type Note = ExtensionPreview["updates"][number]["notes"][number];

/** What the author says of each version an update goes through: the newest open, the others closed. */
export function ReleaseNotes({
  notes,
  repository,
}: {
  notes: readonly Note[];
  /** `owner/repository`, where the links of the notes lead. */
  repository: string;
}) {
  return (
    <ul className="flex flex-col divide-y rounded-lg border">
      {notes.map((note, index) => (
        <li key={note.version}>
          <Release note={note} repository={repository} isNewest={index === 0} />
        </li>
      ))}
    </ul>
  );
}

function Release({
  note: { version, date, text, names },
  repository,
  isNewest,
}: {
  note: Note;
  repository: string;
  isNewest: boolean;
}) {
  const { t } = useTranslation("extensions");
  const timeZone = usePreference((preferences) => preferences.timeZone);
  const [open, setOpen] = useState(isNewest);
  return (
    <details
      className="group text-sm"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <Summary className="cursor-pointer px-3 py-2.5">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{version}</span>
          {date !== null && (
            <span className="text-xs text-muted-foreground">{day(date, timeZone)}</span>
          )}
          {/* Closed, it still says it is the one that speaks of a name that goes. */}
          {!open && names.length > 0 && (
            <span className="text-xs text-status-waiting">
              {t("updates.speaksOf")}{" "}
              {names.map((name, index) => (
                <span key={name}>
                  {index > 0 && ", "}
                  <InlineCode>{name}</InlineCode>
                </span>
              ))}
            </span>
          )}
        </span>
      </Summary>
      {open && (
        <div className="px-3 pb-3 pl-9">
          <LongText>
            <Readme
              source={text}
              repository={githubRepository(`https://github.com/${repository}`)}
            />
          </LongText>
        </div>
      )}
    </details>
  );
}

/** A text cut past the height of a dozen lines, the rest on demand. */
function LongText({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation("extensions");
  const [isWhole, setWhole] = useState(false);
  const [isCut, setCut] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2">
      <div
        ref={(element) => {
          if (element && !isWhole) setCut(element.scrollHeight > element.clientHeight + 1);
        }}
        className={cn(
          "w-full",
          !isWhole && "max-h-64 overflow-hidden",
          isCut && !isWhole && "mask-b-from-70%",
        )}
      >
        {children}
      </div>
      {isCut && !isWhole && (
        <Button type="button" variant="ghost" size="sm" onClick={() => setWhole(true)}>
          {t("updates.more")}
        </Button>
      )}
    </div>
  );
}
