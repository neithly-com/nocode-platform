import { Minus, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { type ValueBlocker, valueKindOf } from "#src/components/migration-fix/fix-choices";
import { Button } from "#src/components/ui/button";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";

/**
 * The field a value is typed in, by the type of the column (the mockup « The value, by type of
 * column »): the control that type has everywhere in the console, so that nothing typed can be
 * a value the column cannot hold. A unique id has none to type: each row gets its own.
 */
export function FixValueField({
  blocker,
  value,
  onChange,
  invalid,
}: {
  blocker: ValueBlocker;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  const { t } = useTranslation("fixMigration");
  const label = t("valueLabel", { column: blocker.column });
  const common = { "aria-label": label, "aria-invalid": invalid || undefined } as const;
  const kind = valueKindOf(blocker);
  switch (kind) {
    case "uuid":
      return <span className="text-muted-foreground">{t("effect.generated")}</span>;
    case "boolean":
      return (
        <Segmented
          label={label}
          value={value === "true"}
          onChange={(next) => onChange(String(next))}
          options={[
            { value: false, label: t("effect.no") },
            { value: true, label: t("effect.yes") },
          ]}
        />
      );
    case "choice":
      return (
        <Select {...common} value={value} onChange={(event) => onChange(event.target.value)}>
          {blocker.choices?.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </Select>
      );
    case "integer": {
      const step = (by: number) => {
        const current = Number.parseInt(value, 10);
        onChange(String((Number.isNaN(current) ? 0 : current) + by));
      };
      return (
        <span className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t("effect.decrease")}
            onClick={() => step(-1)}
          >
            <Minus aria-hidden />
          </Button>
          <Input
            {...common}
            inputMode="numeric"
            className="text-right font-mono"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t("effect.increase")}
            onClick={() => step(1)}
          >
            <Plus aria-hidden />
          </Button>
        </span>
      );
    }
    case "date":
      return (
        <Input
          {...common}
          type="date"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "moment":
      return (
        <Input
          {...common}
          type="datetime-local"
          value={value.replace(" ", "T")}
          onChange={(event) => onChange(event.target.value.replace("T", " "))}
        />
      );
    case "decimal":
      return (
        <Input
          {...common}
          inputMode="decimal"
          className="text-right font-mono"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "json":
      return (
        <Input
          {...common}
          className="font-mono"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    default:
      return <Input {...common} value={value} onChange={(event) => onChange(event.target.value)} />;
  }
}
