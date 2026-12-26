import { KeyRound, SlidersHorizontal, Table2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ExtensionPreview } from "#src/api/generated/api.schemas";
import { Consequence } from "#src/components/confirmation";
import { ReleaseNotes } from "#src/components/extensions/updates/release-notes";
import { InlineCode } from "#src/components/ui/inline-code";
import { textLink } from "#src/components/ui/text-link";

type Update = ExtensionPreview["updates"][number];
type Gone = Update["gone"][number];

const ICONS = { table: Table2, column: Table2, variable: KeyRound, setting: SlidersHorizontal };
const nameOf = ({ table, name }: Gone) => (table === null ? name : `${table}.${name}`);

/**
 * The step of an update that loses names of the project (#1970), in two blocks: what the tool finds
 * missing, then what the author says of it. The tool renames nothing: the person does.
 */
export function GoneNamesStep({ updates }: { updates: readonly Update[] }) {
  const { t } = useTranslation("extensions");
  return (
    <div className="flex flex-col gap-6">
      {updates.map((update) => (
        <div key={update.key} className="flex flex-col gap-5">
          {updates.length > 1 && (
            <p className="text-sm font-medium">
              {t("add.updateTitle", { name: update.name, from: update.from, to: update.to })}
            </p>
          )}
          <Found update={update} />
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">{t("updates.notes")}</h3>
            {update.notes.length > 0 && (
              <ReleaseNotes notes={update.notes} repository={update.repository} />
            )}
            <Silent update={update} />
          </section>
        </div>
      ))}
    </div>
  );
}

function Found({ update: { to, gone } }: { update: Update }) {
  const { t } = useTranslation("extensions");
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t("updates.found")}</h3>
      <div className="overflow-x-auto rounded-lg border border-status-waiting/40">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">{t("updates.gone", { version: to })}</th>
              <th className="px-3 py-2 font-medium">{t("updates.lost")}</th>
            </tr>
          </thead>
          <tbody>
            {gone.map((each) => {
              const Icon = ICONS[each.kind];
              return (
                <tr key={`${each.kind} ${nameOf(each)}`} className="border-t align-top">
                  <td className="px-3 py-2">
                    <span className="flex items-start gap-2">
                      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-status-waiting" />
                      <span className="wrap-anywhere">
                        {t(`updates.kind.${each.kind}`)} <InlineCode>{nameOf(each)}</InlineCode>
                      </span>
                    </span>
                  </td>
                  <td className="px-3 py-2 text-destructive">{t(`updates.loss.${each.kind}`)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">{t("updates.rename")}</p>
    </section>
  );
}

/** The versions with no note, as long as a name that goes is not explained by another. */
function Silent({ update: { gone, notes, silent, repository } }: { update: Update }) {
  const { t, i18n } = useTranslation("extensions");
  const explained = new Set(notes.flatMap(({ names }) => names));
  if (silent.length === 0 || gone.every(({ name }) => explained.has(name))) return null;
  return (
    <Consequence tone="warning">
      <>
        {t("updates.silent", {
          count: silent.length,
          versions: new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(silent),
        })}{" "}
        <a
          href={`https://github.com/${repository}/issues`}
          target="_blank"
          rel="noreferrer noopener"
          className={textLink}
        >
          {t("updates.report")}
        </a>
      </>
    </Consequence>
  );
}
