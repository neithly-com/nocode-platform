import type { DbOperation } from "@repo/element-index";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { Consequence } from "#src/components/confirmation";
import type { MakeEdit, PartAt } from "#src/components/organigram/part-settings";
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
 * those of the dialogs, since the database refuses the row without them. Its button adds them all
 * to the form, each reading the input field of the same name when there is one, so that only the
 * values are left to choose.
 */
export function MissingColumns({
  table,
  columns,
  part,
  inputName,
  inputFields,
  disabled,
  onEdit,
}: {
  table: string;
  columns: readonly string[];
  part: PartAt;
  /** The name of the whole input of the workflow, when the step can read it. */
  inputName: string | undefined;
  inputFields: readonly string[];
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  if (columns.length === 0) return null;
  const addAll = async () => {
    setBusy(true);
    setFailure(undefined);
    try {
      // One after the other: each edit rewrites the file the next one reads.
      for (const name of columns) {
        const why = await onEdit({
          kind: "field",
          ...part,
          in: "values",
          name,
          // Without an input field of its name, `undefined` keeps the column visibly unset: the
          // editor then underlines it, where a made-up value would hide that it is to be chosen.
          value:
            inputName !== undefined && inputFields.includes(name)
              ? { reference: `${inputName}.${name}` }
              : { expression: "undefined" },
        });
        if (why !== undefined) {
          setFailure(why);
          return;
        }
      }
    } catch (error) {
      console.error(error);
      setFailure(t("missingColumns.failed"));
    } finally {
      setBusy(false);
    }
  };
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
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || busy}
          onClick={() => void addAll()}
        >
          {t("missingColumns.add", { count: columns.length })}
        </Button>
        {failure !== undefined && <p className="text-xs text-status-failed">{failure}</p>}
      </div>
    </Consequence>
  );
}
