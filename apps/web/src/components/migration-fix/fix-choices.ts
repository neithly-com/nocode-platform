import type {
  MigrationTrialTrial,
  StartMigrationsBodyFixFixesItem as MigrationFix,
} from "#src/api/generated/api.schemas";

export type MigrationBlocker = Extract<
  MigrationTrialTrial,
  { state: "blocked" }
>["blockers"][number];

// What a person chooses for each column Dev would refuse (ADR 0087), before it is sent.

/** A blocker that names a column: the others only say what Postgres said. */
export type ColumnBlocker = Exclude<MigrationBlocker, { kind: "other" }>;

/** A column given a value or a type: not a uniqueness rows break, which has neither. */
export type ValueBlocker = Exclude<ColumnBlocker, { kind: "duplicate" }>;

export type Action = "value" | "optional" | "undo";

export interface Choice {
  action: Action;
  value: string;
}

export const isColumn = (blocker: MigrationBlocker): blocker is ColumnBlocker =>
  blocker.kind !== "other";

export const keyOf = (blocker: { table: string; column: string }) =>
  `${blocker.table}.${blocker.column}`;

/** What can be done about a column, by why it is refused. */
export function actionsOf(blocker: ColumnBlocker): Action[] {
  switch (blocker.kind) {
    case "required":
      // A value for every row cannot point at a row that exists (scenario 13, R5).
      return blocker.references ? ["optional", "undo"] : ["value", "optional", "undo"];
    case "reference":
      return ["optional", "undo"];
    case "type":
    case "duplicate":
      // The tool never picks which row stays: the rows are corrected by a person.
      return ["undo"];
  }
}

/** What Postgres holds a type as, without its size: `numeric(10,2)` is `numeric`. */
const baseOf = (type: string) =>
  type
    .toLowerCase()
    .replace(/\(.*\)/, "")
    .trim();

export type ValueKind =
  | "text"
  | "integer"
  | "decimal"
  | "boolean"
  | "date"
  | "moment"
  | "uuid"
  | "json"
  | "choice"
  | "other";

/** How a value is typed for a column of this type. */
export function valueKindOf(blocker: ValueBlocker): ValueKind {
  if (blocker.choices) return "choice";
  switch (baseOf(blocker.type)) {
    case "text":
    case "character varying":
    case "varchar":
    case "character":
    case "char":
      return "text";
    case "integer":
    case "smallint":
    case "bigint":
      return "integer";
    case "numeric":
    case "decimal":
    case "real":
    case "double precision":
      return "decimal";
    case "boolean":
      return "boolean";
    case "date":
      return "date";
    case "timestamp with time zone":
    case "timestamp without time zone":
    case "timestamp":
      return "moment";
    case "uuid":
      return "uuid";
    case "json":
    case "jsonb":
      return "json";
    default:
      return "other";
  }
}

const DEFAULTS: Record<ValueKind, string> = {
  text: "unknown",
  integer: "0",
  decimal: "0",
  boolean: "false",
  date: "2000-01-01",
  moment: "2000-01-01 00:00",
  uuid: "",
  json: "{}",
  choice: "",
  other: "",
};

/**
 * What is chosen before the person touches it. A foreign key starts on undoing the change: the
 * other way empties the rows that name nothing, which loses a datum, so it is never the default.
 */
export function defaultChoice(blocker: ColumnBlocker): Choice {
  if (blocker.kind === "duplicate") return { action: "undo", value: "" };
  const kind = valueKindOf(blocker);
  const value = kind === "choice" ? (blocker.choices?.[0] ?? "") : DEFAULTS[kind];
  if (blocker.kind === "required" && !blocker.references && kind !== "other")
    return { action: "value", value };
  return { action: "undo", value };
}

const INTEGER = /^-?\d{1,18}$/;
const DECIMAL = /^-?\d{1,30}(\.\d{1,30})?$/;
const MOMENT = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/;

/** Why a value cannot be written for the column, as the server will refuse it; none when it can. */
export function valueProblem(blocker: ColumnBlocker, value: string): string | undefined {
  if (blocker.kind === "duplicate") return undefined;
  switch (valueKindOf(blocker)) {
    case "integer":
      return INTEGER.test(value) ? undefined : "whole";
    case "decimal":
      return DECIMAL.test(value) ? undefined : "number";
    case "date": {
      const day = new Date(`${value}T00:00:00Z`);
      return Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value
        ? "date"
        : undefined;
    }
    case "moment":
      return MOMENT.test(value) && !Number.isNaN(new Date(value.replace(" ", "T")).getTime())
        ? undefined
        : "moment";
    case "json":
      try {
        JSON.parse(value);
        return undefined;
      } catch {
        return "json";
      }
    case "choice":
      return blocker.choices?.includes(value) ? undefined : "choice";
    case "other":
      return "type";
    default:
      return undefined;
  }
}

/** The fixes to send, one for each column. */
export function fixesOf(
  blockers: ColumnBlocker[],
  choices: ReadonlyMap<string, Choice>,
): MigrationFix[] {
  return blockers.map((blocker) => {
    const choice = choices.get(keyOf(blocker)) ?? defaultChoice(blocker);
    const named = { table: blocker.table, column: blocker.column };
    return choice.action === "value"
      ? { ...named, action: "value", value: choice.value }
      : { ...named, action: choice.action };
  });
}

/** What the footer counts. */
export function summaryOf(blockers: ColumnBlocker[], choices: ReadonlyMap<string, Choice>) {
  const chosen = blockers.map((blocker) => choices.get(keyOf(blocker)) ?? defaultChoice(blocker));
  const count = (action: Action) => chosen.filter((one) => one.action === action).length;
  return {
    columns: blockers.length,
    tables: new Set(blockers.map((blocker) => blocker.table)).size,
    values: count("value"),
    optional: count("optional"),
    undone: count("undo"),
  };
}
