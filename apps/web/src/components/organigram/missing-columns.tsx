import type { DbOperation } from "@repo/element-index";
import { Trans, useTranslation } from "react-i18next";

import { Consequence } from "#src/components/confirmation";
import type { ColumnFacts } from "#src/components/organigram/part-values";
import { Button } from "#src/components/ui/button";
import { InlineCode } from "#src/components/ui/inline-code";

/**
 * The required columns an insert does not give yet: those its table refuses a row without, which
 * neither a default nor the database fills, and the step does not write.
 */
export function missingRequired(
  database: DbOperation,
  columns: readonly string[],
  facts: Readonly<Record<string, ColumnFacts>>,
): string[] {
  if (database.operation !== "insert") return [];
  const written =
    database.values && "fields" in database.values
      ? database.values.fields.map((field) => field.name)
      : [];
  return columns.filter((column) => facts[column]?.required && !written.includes(column));
}

/**
 * In the drawer of an insert: the required columns the row does not give, in a block as loud as
 * those of the dialogs, since the database refuses the row without them. Its button opens a row
 * for each of them in the form, empty and marked, where the value is chosen: nothing is written
 * before, since a column with no value cannot be written at all (a made-up one would hide it).
 */
export function MissingColumns({
  table,
  columns,
  opened,
  disabled,
  onOpen,
}: {
  table: string;
  columns: readonly string[];
  /** Those whose empty row is already in the form. */
  opened: readonly string[];
  disabled: boolean;
  onOpen: (columns: readonly string[]) => void;
}) {
  const { t } = useTranslation("parts");
  if (columns.length === 0) return null;
  const toOpen = columns.filter((name) => !opened.includes(name));
  return (
    <Consequence tone="error" alert title={t("missingColumns.title", { count: columns.length })}>
      <div className="flex flex-col items-start gap-3">
        <p>
          <Trans
            t={t}
            i18nKey="missingColumns.text"
            count={columns.length}
            values={{ table }}
            components={{ code: <InlineCode /> }}
          />
        </p>
        <ul
          aria-label={t("missingColumns.list")}
          className="flex max-h-24 flex-wrap gap-1.5 self-stretch overflow-y-auto"
        >
          {columns.map((name) => (
            <li key={name}>
              <InlineCode>{name}</InlineCode>
            </li>
          ))}
        </ul>
        {toOpen.length > 0 ? (
          <Button variant="outline" size="sm" disabled={disabled} onClick={() => onOpen(toOpen)}>
            {t("missingColumns.add", { count: toOpen.length })}
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">{t("missingColumns.fill")}</p>
        )}
      </div>
    </Consequence>
  );
}
