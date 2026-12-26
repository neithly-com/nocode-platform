import { Popover } from "@base-ui/react/popover";
import { Filter } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";

import type {
  AdminTablesTablesItem,
  AdminTablesTablesItemColumnsItem,
} from "#src/api/generated/api.schemas";
import { ChoiceChips, MAX_CHIPS } from "#src/components/database/choice-chips";
import {
  browserZone,
  type ClockKind,
  fieldOf,
  kindOf,
  typedOf,
} from "#src/components/database/column-kinds";
import { Button } from "#src/components/ui/button";
import { ConditionBlocks } from "#src/components/ui/condition-blocks";
import { Input } from "#src/components/ui/input";
import { PopoverPopup, PopoverRoot } from "#src/components/ui/menu";
import { Select } from "#src/components/ui/select";
import { Switch } from "#src/components/ui/switch";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import {
  type DataFilter,
  type DataFilterNode,
  FILTER_OPS,
  type FilterOp,
  leavesOf,
  MAX_FILTER_ITEMS,
  nodesOf,
  pruned,
  treeOf,
} from "#src/lib/data/filter-tree";

// The filters of the rows of a table, drawn with the blocks of the condition of an If (R51): each
// filter is a column, a comparison and a value, joined by and or or in groups that nest, added,
// dragged and removed as there.

export const OP_SAID = wordsOf<FilterOp>(FILTER_OPS, (op) => i18n.t(`database:filters.ops.${op}`));

/** The operators that compare with no value. */
export const NO_VALUE = new Set<FilterOp>(["null", "notNull", "duplicate"]);

/** What the browser's field of a date, a date and time or a time is. */
const CLOCK_INPUT: Record<ClockKind, string> = {
  date: "date",
  instant: "datetime-local",
  timestamp: "datetime-local",
  time: "time",
};

/**
 * How the value of a filter is entered, as the form of a row enters its column: a list of its
 * values, a switch, the browser's field of a date or a time. « contient » searches the text of
 * any column: its value is text.
 */
export function filterKind(column: AdminTablesTablesItemColumnsItem | undefined, op: FilterOp) {
  if (column === undefined || op === "contains") return { kind: "text" as const, choices: [] };
  return { kind: kindOf(column.type), choices: column.values ?? [] };
}

/**
 * The value a filter starts with: « Non » for a boolean, which its switch shows; else none, and the
 * filter asks of nothing until one is given.
 */
export function startOf(column: AdminTablesTablesItemColumnsItem | undefined, op: FilterOp) {
  return filterKind(column, op).kind === "boolean" ? "false" : undefined;
}

/**
 * The field of the value of a filter, by the kind of its column. Whether what it holds may be
 * added: a list or a field of the browser wants a value, a text may be empty.
 */
function FilterValue({
  column,
  op,
  value,
  onChange,
}: {
  column: AdminTablesTablesItemColumnsItem | undefined;
  op: FilterOp;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation("database");
  const zone = useId();
  const { kind, choices } = filterKind(column, op);
  if (choices.length > 0 && choices.length <= MAX_CHIPS) {
    return (
      <ChoiceChips label={t("filters.value")} value={value} choices={choices} onChange={onChange} />
    );
  }
  if (choices.length > 0) {
    return (
      <Select
        aria-label={t("filters.value")}
        value={choices.includes(value) ? value : ""}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono"
      >
        <option value="" disabled>
          {t("filters.choose")}
        </option>
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </Select>
    );
  }
  if (kind === "boolean") {
    const yes = value === "true";
    return (
      <div className="flex items-center gap-2 text-sm">
        <Switch
          aria-label={t("filters.value")}
          checked={yes}
          onCheckedChange={(checked) => onChange(String(checked))}
        />
        <span>{yes ? t("yes") : t("no")}</span>
      </div>
    );
  }
  if (kind === "text") {
    return (
      <Input
        aria-label={t("filters.value")}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="font-mono"
      />
    );
  }
  return (
    <>
      <Input
        aria-label={t("filters.value")}
        aria-describedby={kind === "instant" ? zone : undefined}
        type={CLOCK_INPUT[kind]}
        step={kind === "date" ? undefined : 1}
        value={fieldOf(kind, value) ?? ""}
        onChange={(event) => {
          const typed = event.target.value;
          onChange(typed === "" ? "" : typedOf(kind, typed));
        }}
        className="font-mono"
      />
      {kind === "instant" && (
        <p id={zone} className="text-xs text-muted-foreground">
          {t("filters.zone", { zone: browserZone() })}
        </p>
      )}
    </>
  );
}

/** Whether a filter asks of the rows with its value: a list or a field of the browser wants one. */
export function filterReady(
  column: AdminTablesTablesItemColumnsItem | undefined,
  op: FilterOp,
  value: string | undefined,
) {
  if (NO_VALUE.has(op)) return true;
  // A filter just added has no value yet: it asks of nothing until it has one.
  if (value === undefined) return false;
  const { kind, choices } = filterKind(column, op);
  if (choices.length > 0) return choices.includes(value);
  return kind === "text" || kind === "boolean" || value !== "";
}

/** A filter asked from the menu of a column: on it, from the button that opened the menu. */
export interface FilterAsked {
  column: string;
  from: HTMLElement;
}

/** A filter as a new one starts: on the first column, equal, with no value yet. */
export function newFilter(table: AdminTablesTablesItem, column?: string): DataFilter {
  const name = column ?? table.columns[0]?.name ?? "";
  const start = startOf(
    table.columns.find((item) => item.name === name),
    "eq",
  );
  return { column: name, op: "eq", ...(start === undefined ? {} : { value: start }) };
}

/** The filters that ask something of the rows: a column of the table, and a value where one is due. */
export function activeFilters(
  table: AdminTablesTablesItem,
  filters: readonly DataFilterNode[],
): DataFilterNode[] {
  return pruned(filters, (filter) => {
    const column = table.columns.find((item) => item.name === filter.column);
    return column !== undefined && filterReady(column, filter.op, filter.value);
  });
}

/** The fields of a filter: its column and its comparison side by side, then its value. */
function FilterFields({
  table,
  filter,
  onChange,
}: {
  table: AdminTablesTablesItem;
  filter: DataFilter;
  onChange: (filter: DataFilter) => void;
}) {
  const { t } = useTranslation("database");
  const columnOf = (name: string) => table.columns.find((item) => item.name === name);
  const chosen = columnOf(filter.column);
  // Another column, or an operator that enters its value another way: the value starts again.
  const choose = (column: string, op: FilterOp) => {
    const before = filterKind(chosen, filter.op);
    const after = filterKind(columnOf(column), op);
    const again =
      column !== filter.column ||
      before.kind !== after.kind ||
      before.choices.length !== after.choices.length;
    const value = again ? startOf(columnOf(column), op) : filter.value;
    onChange({ column, op, ...(NO_VALUE.has(op) || value === undefined ? {} : { value }) });
  };
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Select
          aria-label={t("filters.column")}
          value={filter.column}
          onChange={(event) => choose(event.target.value, filter.op)}
        >
          {table.columns.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label={t("filters.comparison")}
          value={filter.op}
          onChange={(event) => choose(filter.column, event.target.value as FilterOp)}
        >
          {FILTER_OPS.map((item) => (
            <option key={item} value={item}>
              {OP_SAID[item]}
            </option>
          ))}
        </Select>
      </div>
      {filter.op === "duplicate" && filter.value !== undefined && (
        <p className="text-xs text-muted-foreground">{t("filters.duplicateScope")}</p>
      )}
      {!NO_VALUE.has(filter.op) && (
        <div className="flex flex-col gap-1">
          <FilterValue
            column={chosen}
            op={filter.op}
            value={filter.value ?? ""}
            onChange={(value) => onChange({ ...filter, value })}
          />
        </div>
      )}
    </>
  );
}

/**
 * The filters of the rows: blocks of conditions, joined by and or or, added and removed there. Opened
 * by its button, or from the menu of a column, beside it: a filter on that column was added, its
 * value to type.
 */
export function FiltersPanel({
  table,
  filters,
  onChange,
  open,
  onOpenChange,
  asked,
}: {
  table: AdminTablesTablesItem;
  filters: readonly DataFilterNode[];
  onChange: (filters: DataFilterNode[]) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  asked: FilterAsked | undefined;
}) {
  const { t } = useTranslation("database");
  const box = useRef<HTMLDivElement>(null);
  // The filter the menu of a column added is the last: once it is drawn, its value takes the focus.
  const focused = useRef<FilterAsked | undefined>(undefined);
  const value = t("filters.value");
  useEffect(() => {
    if (!open || asked === undefined || focused.current === asked) return;
    const fields = box.current?.querySelectorAll<HTMLElement>(`[aria-label="${value}"]`);
    const last = fields?.item(fields.length - 1);
    if (last) {
      last.focus();
      focused.current = asked;
    }
  });
  const active = leavesOf(activeFilters(table, filters)).length;
  return (
    <PopoverRoot open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger
        render={
          <Button variant="outline">
            <Filter aria-hidden />
            {t("filters.open")}
            {active > 0 && (
              <span className="rounded bg-primary/12 px-1.5 font-mono text-xs text-primary">
                {active}
              </span>
            )}
          </Button>
        }
      />
      <PopoverPopup
        anchor={asked?.from}
        // Back to the menu of the column, while it is still there.
        finalFocus={asked ? () => (asked.from.isConnected ? asked.from : true) : undefined}
        className="flex max-h-(--available-height) w-[28rem] max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-y-auto p-3"
      >
        {/* Where it is is known: the title is for a screen reader only. */}
        <Popover.Title className="sr-only">
          {t("filters.title", { name: table.name })}
        </Popover.Title>
        <div ref={box}>
          <ConditionBlocks<DataFilter>
            tree={treeOf(filters)}
            disabled={false}
            onChange={(tree) => onChange(nodesOf(tree))}
            newLeaf={() => newFilter(table)}
            maxItems={MAX_FILTER_ITEMS}
            leafLabel={(number) => t("filters.filter", { number })}
            empty={<p className="text-sm text-muted-foreground">{t("filters.none")}</p>}
            renderLeaf={(filter, change) => (
              <FilterFields table={table} filter={filter} onChange={(next) => void change(next)} />
            )}
          />
        </div>
        {filters.length > 0 && (
          <div className="flex justify-end border-t pt-3">
            <Button variant="ghost" size="sm" onClick={() => onChange([])}>
              {t("filters.removeAll")}
            </Button>
          </div>
        )}
      </PopoverPopup>
    </PopoverRoot>
  );
}
