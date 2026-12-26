import type { Blocker } from "#src/migrations/migration-trial";
import { BREAKPOINT, quote, unquote } from "#src/migrations/sql";

// What a person decides for each column Dev would refuse (ADR 0087), written into the SQL of the
// migration drizzle-kit writes again once the table files are corrected. A value is written here
// and not as the `.default(…)` of the table: it fills the rows that are there, the column keeps no
// default afterwards. The same SQL then runs on Staging and Production, whose rows differ.

/** What to do about one column. */
export type Fix =
  | { table: string; column: string; action: "value"; value: string }
  /** Required becomes optional; on a foreign key, the rows that name nothing are emptied. */
  | { table: string; column: string; action: "optional" }
  /** The column goes back as the last version Dev ran had it. */
  | { table: string; column: string; action: "undo" };

/** The fix asked cannot be made as asked: said to the person, nothing written. */
export class FixRefused extends Error {}

const text = (value: string) => {
  if (value.includes("\0")) throw new FixRefused("A value cannot hold a NUL character");
  return `'${value.replaceAll("'", "''")}'`;
};

const INTEGER = /^-?\d{1,18}$/;
const DECIMAL = /^-?\d{1,30}(\.\d{1,30})?$/;
const DAY = /^(\d{4})-(\d\d)-(\d\d)$/;
const MOMENT = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/;

/**
 * The SQL of a value typed for a column of this type, or why it cannot be one. A unique id has no
 * value to give: each row gets its own.
 */
export function literal(type: string, value: string, choices?: string[]): string {
  const base = type
    .toLowerCase()
    .replace(/\(.*\)/, "")
    .trim();
  if (choices) {
    if (!choices.includes(value)) throw new FixRefused(`“${value}” is not one of the values`);
    return text(value);
  }
  switch (base) {
    case "text":
    case "character varying":
    case "varchar":
    case "character":
    case "char":
      return text(value);
    case "integer":
    case "smallint":
    case "bigint":
      if (!INTEGER.test(value)) throw new FixRefused(`“${value}” is not a whole number`);
      return value;
    case "numeric":
    case "decimal":
    case "real":
    case "double precision":
      if (!DECIMAL.test(value)) throw new FixRefused(`“${value}” is not a number`);
      return value;
    case "boolean":
      if (value !== "true" && value !== "false") throw new FixRefused("A yes or no is expected");
      return value;
    case "date": {
      const parts = DAY.exec(value);
      const day = parts && new Date(`${value}T00:00:00Z`);
      if (
        !parts ||
        !day ||
        Number.isNaN(day.getTime()) ||
        day.toISOString().slice(0, 10) !== value
      ) {
        throw new FixRefused(`“${value}” is not a date (YYYY-MM-DD)`);
      }
      return text(value);
    }
    case "timestamp with time zone":
    case "timestamp without time zone":
    case "timestamp":
      if (!MOMENT.test(value) || Number.isNaN(new Date(value.replace(" ", "T")).getTime())) {
        throw new FixRefused(`“${value}” is not a date and time`);
      }
      return text(value);
    case "uuid":
      return "gen_random_uuid()";
    case "json":
    case "jsonb":
      try {
        JSON.parse(value);
      } catch {
        throw new FixRefused("This is not valid JSON");
      }
      return text(value);
    default:
      throw new FixRefused(`No value can be given to a column of type ${type}`);
  }
}

const NAME = String.raw`"((?:[^"]|"")+)"`;
const TABLE = String.raw`(?:"(?:[^"]|"")+"\.)?${NAME}`;

/** The table and the column of the statement `pattern` matches, which holds them as 1 and 2. */
const aimsAt = (pattern: RegExp, statement: string, table: string, column: string) => {
  const found = pattern.exec(statement);
  return found !== null && unquote(found[1]!) === table && unquote(found[2]!) === column;
};

const ADD_COLUMN = new RegExp(String.raw`^\s*ALTER TABLE ${TABLE} ADD COLUMN ${NAME} `, "i");
const SET_NOT_NULL = new RegExp(
  String.raw`^\s*ALTER TABLE ${TABLE} ALTER COLUMN ${NAME} SET NOT NULL`,
  "i",
);
const FOREIGN_KEY = new RegExp(
  String.raw`^\s*ALTER TABLE ${TABLE} ADD CONSTRAINT ${NAME} FOREIGN KEY \(${NAME}\) REFERENCES (?:"((?:[^"]|"")+)"\.)?${NAME} ?\(${NAME}\)`,
  "i",
);

/** What of the migration SQL a fix changes, for the column a blocker names. */
export function fixStatements(
  sql: string,
  blocker: Extract<Blocker, { type: string }>,
  fix: Fix,
): string {
  const { table, column } = blocker;
  const statements = sql.split(BREAKPOINT);
  const at = quote(table);
  const col = quote(column);
  const target = (pattern: RegExp) =>
    statements.findIndex((one) => aimsAt(pattern, one, table, column));
  const missing = () =>
    new FixRefused(`The migration written again has no statement for ${table}.${column}`);

  if (fix.action === "value") {
    const given = literal(blocker.type, fix.value, blocker.choices);
    const added = target(ADD_COLUMN);
    if (added >= 0) {
      // Each row there takes it; the column keeps none, as it was to have none.
      statements[added] = `${statements[added]!.trimEnd().replace(/;$/, "")} DEFAULT ${given};\n`;
      statements.splice(added + 1, 0, `\nALTER TABLE ${at} ALTER COLUMN ${col} DROP DEFAULT;\n`);
      return statements.join(BREAKPOINT);
    }
    const required = target(SET_NOT_NULL);
    if (required < 0) throw missing();
    statements.splice(required, 0, `\nUPDATE ${at} SET ${col} = ${given} WHERE ${col} IS NULL;\n`);
    return statements.join(BREAKPOINT);
  }
  if (fix.action === "optional" && blocker.kind === "reference") {
    const place = statements.findIndex((one) => {
      const found = FOREIGN_KEY.exec(one);
      return found !== null && unquote(found[1]!) === table && unquote(found[3]!) === column;
    });
    if (place < 0) throw missing();
    const found = FOREIGN_KEY.exec(statements[place]!)!;
    const other = `${found[4] ? `${quote(unquote(found[4]))}.` : ""}${quote(unquote(found[5]!))}`;
    statements.splice(
      place,
      0,
      `\nUPDATE ${at} SET ${col} = NULL WHERE ${col} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${other} AS target WHERE target.${quote(unquote(found[6]!))} = ${at}.${col});\n`,
    );
    return statements.join(BREAKPOINT);
  }
  // Optional on a required column, and undo, change the table file: its migration says it.
  return sql;
}
