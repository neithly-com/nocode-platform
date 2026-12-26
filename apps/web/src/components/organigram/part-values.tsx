import { Autocomplete } from "@base-ui/react/autocomplete";
import type {
  DbCondition,
  DbConditionGroup,
  DbConditionInput,
  DbConnective,
  DbOperation,
  DbOperator,
  Fields,
  FieldsIn,
  HttpRequest,
  OutlineNode,
  SchemaField,
  ScopeName,
  StepInput,
  StepInputs,
  Value,
  ValueInput,
} from "@repo/element-index";
import {
  codeOf,
  flatConditions,
  MAX_GROUP_DEPTH,
  Refusal,
  startingName,
  valueOfCode,
} from "@repo/element-index";
import { Braces, ChevronDown, GripVertical, List, Plus, Trash2, TriangleAlert } from "lucide-react";
import {
  type ComponentProps,
  type DragEvent,
  Fragment,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation, Trans } from "react-i18next";

import { FormError } from "#src/components/form";
import {
  rowOf,
  type KnownEvent,
  type KnownWorkflow,
} from "#src/components/organigram/add-part-menu";
import { canBeAForm, ConditionForm } from "#src/components/organigram/condition-form";
import {
  ANY_FIELD,
  type Complete,
  type CompleteAt,
  type DiagnoseAt,
  type Place,
  useFieldsOf,
} from "#src/components/organigram/expression-completion";
import { ExpressionField } from "#src/components/organigram/expression-field";
import {
  GroupBody,
  GroupHeading,
  ParameterGroup,
  useGroupOpen,
} from "#src/components/organigram/group-heading";
import {
  type KnownRoute,
  parametersOf,
  pathOfRoute,
  routeLabel,
  routeOfCall,
} from "#src/components/organigram/http-routes";
import { MissingColumns, missingRequired } from "#src/components/organigram/missing-columns";
import { MissingRowNotice } from "#src/components/organigram/missing-row";
import {
  DB_CONNECTIVES,
  DB_SYMBOLS,
  tableInMessage,
  tableOfStep,
} from "#src/components/organigram/outline-words";
import {
  ChoiceSelect,
  InCode,
  integer,
  type MakeEdit,
  type PartAt,
  SettingChoice,
  SettingField,
  useCommit,
  useSelectChoice,
  writeFailed,
} from "#src/components/organigram/part-settings";
import { useReadAfterEdit } from "#src/components/organigram/use-read-after-edit";
import {
  fitsType,
  holdsMoment,
  parameterValueType,
  type ValueType,
  hasOwnFields,
  valueFits,
} from "#src/components/organigram/value-types";
import {
  type BuilderMode,
  builtDate,
  builtExpression,
  DATE_KINDS,
  type DateKind,
  ARITHMETIC,
  type Piece,
} from "#src/components/organigram/virtual-builder";
import { type Level, levelAt, moved, samePath } from "#src/components/organigram/where-layout";
import { methodTone } from "#src/components/routes";
import { Button } from "#src/components/ui/button";
import { Combobox } from "#src/components/ui/combobox";
import { FieldDescription, FieldError } from "#src/components/ui/field";
import { IconButton, RemoveButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { menuItem } from "#src/components/ui/menu";
import { MultiCombobox } from "#src/components/ui/multi-combobox";
import { Segmented } from "#src/components/ui/segmented";
import { Select } from "#src/components/ui/select";
import { Textarea } from "#src/components/ui/textarea";
import { TypeBadge } from "#src/components/ui/type-badge";
import { WritersOnly } from "#src/components/writers-only";
import { i18n } from "#src/i18n/i18n";
import { wordsOf } from "#src/i18n/words";
import { soughtById } from "#src/lib/data/sought-by-id";
import { useCanWrite } from "#src/lib/rights";
import { usePressToDrag } from "#src/lib/ui/press-to-drag";
import { cn } from "#src/lib/utils";

// The values of a part in its drawer (V3-valeur): the condition of an if, what an emission sends,
// what a wait matches, what an HTTP step sends, what a database step reads and writes. Each value is a reference to a name the code has
// there, a fixed value, or an expression; the writer checks it and writes it in the code.

/** A name the code has; the whole input or the signed-in user with what each field holds, in words. */
export type OfferedName = ScopeName & {
  fieldTypes?: Readonly<Record<string, string>>;
  /** What each field of the input holds, as its schema says it (a `datetime` is a text). */
  fieldValueTypes?: Readonly<Record<string, ValueType & { optional?: true | undefined }>>;
  /** The table it holds a row of, and its columns. */
  row?: { table: string; fields: readonly string[] };
};

/** What the drawer knows of the file around a part, for its values. */
export interface ValuesContext {
  /**
   * The names the code has at an offset of the text the outline was read in; with `call`, the
   * start of the call of a step written as a method, those `run` has there too, to pass (J13).
   */
  namesAt: (offset: number, call?: number) => OfferedName[];
  /** The fields of what starts the workflow, when the index knows them: `input.order_id`. */
  inputFields: readonly string[];
  /** The fields of the event a part emits or waits for, when the index knows them. */
  eventFields: (node: OutlineNode) => readonly string[];
  /** A field of the schema of that event by its name, when the index reads it: its type, its values. */
  eventField?: ((node: OutlineNode, name: string) => SchemaField | undefined) | undefined;
  /** The columns of the table a database step names, when the index knows it. */
  tableColumns: (node: OutlineNode) => readonly string[];
  /** The type of each of those columns, by name: `uuid`. */
  tableTypes?: ((node: OutlineNode) => Readonly<Record<string, string>>) | undefined;
  /** What an insert must give each of those columns, by name, when the index reads it. */
  tableFacts?: ((node: OutlineNode) => Readonly<Record<string, ColumnFacts>>) | undefined;
  /** The required columns the insert of a step does not give yet, for the mark on the step. */
  missingColumns?: ((node: OutlineNode) => readonly string[]) | undefined;
  /** What a value of a column of that table is, by its name, when the index reads it (P15). */
  columnType?: ((node: OutlineNode, column: string) => ValueType | undefined) | undefined;
  /** The tables a database step can name instead of its own, as the index knows them. */
  tables?: readonly KnownTable[] | undefined;
  /** The events of the application an « Émettre » can send instead of its own. */
  events?: readonly KnownEvent[] | undefined;
  /** The other applications of the project an HTTP call can be made to (G30). */
  applications?: readonly KnownApplication[] | undefined;
  /** The workflows of the application a « Lancer un workflow » can launch instead of its own. */
  workflows?: readonly KnownWorkflow[] | undefined;
  /** What TypeScript proposes in an expression, at the first of its places the writer takes. */
  completeAt?: CompleteAt | undefined;
  /** What TypeScript refuses in the code of a block or a step, at its place. */
  diagnoseAt?: DiagnoseAt | undefined;
  /** Opens the Code view at a value, at the first of its places the writer takes. */
  showAt?: ShowAt | undefined;
}

/**
 * What an insert must give a column: a value when it is not null and nothing fills it
 * (`required`), nothing when the database or Drizzle fills it (`filled`: a default, a serial).
 */
export interface ColumnFacts {
  required?: true | undefined;
  filled?: true | undefined;
  /** No two rows share it: its primary key, or unique by itself. */
  key?: boolean | undefined;
}

/** Another application of the project, as the list of an HTTP call names it. */
export interface KnownApplication {
  slug: string;
  name: string;
  /** The routes its workflows answer; none when the index reads no route of it. */
  routes?: readonly KnownRoute[] | undefined;
  /** What it is made with (« FastAPI »), once its code was read. */
  framework?: string | undefined;
}

/** A table of the project, as a file imports it: `ordersTable` from `@repo/db`. */
export interface KnownTable {
  /** Its own name, in the database: `orders`. */
  name: string;
  local: string;
  from: string;
  columns: readonly string[];
  /** Those that hold a number, which a total adds up (J16); none known when undefined. */
  numbers?: readonly string[];
  /** The file that declares it: what the add menu creates is found by it. */
  path?: string;
}

/** Opens the Code view at a value, given its places as the writer would write it. */
export type ShowAt = (...places: Place[]) => () => void;

/** What the field of a value has of its places in the file. */
type ValuePlaces = Pick<ValuesContext, "completeAt" | "showAt">;

/** What TypeScript proposes in the expression of a value, and the way to it in the Code view. */
const placed = (places: ValuePlaces, ...at: Place[]) => ({
  complete: places.completeAt?.(...at),
  onShowCode: places.showAt?.(...at),
});

type Mode = Value["kind"];
type FixedType = "text" | "number" | "boolean" | "null" | Typed | ListType;

/** How a list given as fixed values is typed: values to check, or one text, one number, per line. */
type ListType = "choices" | "texts" | "numbers";

/**
 * What the list a value gives holds, when the value is one (« est dans »): some of these values,
 * texts or numbers; or none a fixed value says (a Date, a yes or no).
 */
type ListOf = { values: readonly string[] } | "texts" | "numbers" | "none";

/** What a list holds, by the type of its field, or of the column it is compared with. */
export function listOfColumn(column: ValueType | undefined): ListOf {
  if (column?.type === "enum" && column.values && column.values.length > 0) {
    return { values: column.values };
  }
  if (column === undefined || column.type === "text") return "texts";
  return column.type === "number" ? "numbers" : "none";
}

const listTypeOf = (list: Exclude<ListOf, "none">): ListType =>
  typeof list === "string" ? list : "choices";

const LIST_ITEM = String.raw`"(?:[^"\\\n]|\\.)*"|'[^'\\\n]*'|-?\d+(?:\.\d+)?`;
const LIST = new RegExp(
  String.raw`^\[\s*(?:(?:${LIST_ITEM})\s*(?:,\s*(?:${LIST_ITEM})\s*)*,?\s*)?\]$`,
);

/** What a list written in full in the code holds: `["paid", "shipped"]`; undefined for another. */
function itemsOf(code: string): (string | number)[] | undefined {
  const list = code.trim();
  if (!LIST.test(list)) return undefined;
  try {
    return [...list.matchAll(new RegExp(LIST_ITEM, "g"))].map(([item]) =>
      item.startsWith("'") ? item.slice(1, -1) : (JSON.parse(item) as string | number),
    );
  } catch {
    // An escape of JavaScript that JSON has not (`\\x41`): left to the expression.
    return undefined;
  }
}

/** The fixed values of a list its control can show, all of them; undefined else. */
function shownItems(value: Value | undefined, list: ListOf | undefined) {
  if (list === undefined || list === "none" || value?.kind !== "expression") return undefined;
  const items = itemsOf(value.code);
  if (items === undefined) return undefined;
  const fits =
    list === "numbers"
      ? (item: string | number) => typeof item === "number"
      : (item: string | number) =>
          typeof item === "string" &&
          // A line of the control is a value: none on several lines, and no empty one.
          (list === "texts" ? item !== "" && !/[\r\n]/.test(item) : list.values.includes(item));
  return items.every(fits) ? items : undefined;
}

/** A list as the drawer writes it. */
const listInput = (items: readonly (string | number)[]): ValueInput => ({
  expression: `[${items.map((item) => JSON.stringify(item)).join(", ")}]`,
});

/** What each way of giving a list asks, under its field. */
function listHint(mode: Mode, list: ListOf): string | undefined {
  if (mode === "reference") return i18n.t("parts:value.hints.listName");
  if (mode === "expression") return i18n.t("parts:value.hints.list");
  if (list === "texts") return i18n.t("parts:value.hints.texts");
  return list === "numbers" ? i18n.t("parts:value.hints.numbers") : undefined;
}

/**
 * A fixed value with a control of its own, as the schema of its field or its column says it (P15):
 * a boolean, one of the values of a list, a text written as a date or a moment, a Date
 * (`z.date()`, a `timestamp` column), written `new Date("…")`.
 */
type Typed = "boolean" | "enum" | "date" | "datetime" | "moment";

/** What the schema of a field says its fixed value is, when that has a control of its own. */
function typedOf(expected: ValueType | undefined): Typed | undefined {
  if (!expected || expected.array) return undefined;
  if (expected.type === "boolean") return "boolean";
  if (expected.type === "enum" && expected.values && expected.values.length > 0) return "enum";
  if (expected.type === "text" && expected.format === "date") return "date";
  if (expected.type === "text" && expected.format === "datetime") return "datetime";
  if (expected.type === "date") return "moment";
  return undefined;
}

/**
 * The type a fixed value still to give starts from: the control of its own, or a number for a
 * field or a column of numbers; none, a text.
 */
const startOf = (expected: ValueType | undefined): FixedType | undefined =>
  typedOf(expected) ?? (expected?.type === "number" && !expected.array ? "number" : undefined);

/**
 * The type of a fixed value when it is certain, the schema or the column saying it (#523): only it
 * is offered, and null, since the schema does not say whether a field may be null.
 */
const lockedType = (typed: Typed | undefined, expected: ValueType | undefined) =>
  typed ??
  (expected && !expected.array && (expected.type === "text" || expected.type === "number")
    ? expected.type
    : undefined);

/**
 * Whether a fixed value is a text or a number and nothing else (feedback p. 21): its type is not
 * asked, the value alone stands. A value of a control of its own (a list, a yes or no, a day)
 * keeps its list beside, which tells it from a text; one written null keeps it, to give the
 * value its type back.
 */
const lockedPlain = (
  typed: Typed | undefined,
  expected: ValueType | undefined,
  current: FixedType,
) => typed === undefined && lockedType(typed, expected) !== undefined && current !== "null";

/**
 * The types offered for a fixed value; that of its field first, when it has a control of its own,
 * in a few words: the list is as wide as the longest.
 */
function fixedTypes(
  typed: Typed | undefined,
  expected?: ValueType,
  /** The type of the value as it stands: kept, whatever the schema says (a value its control cannot show). */
  current?: FixedType,
): { value: FixedType; label: string }[] {
  const own =
    typed === "enum"
      ? [{ value: "enum" as const, label: i18n.t("parts:value.types.enum") }]
      : typed === "date"
        ? [{ value: "date" as const, label: i18n.t("parts:value.types.date") }]
        : typed === "datetime" || typed === "moment"
          ? [{ value: typed, label: i18n.t("parts:value.types.utc") }]
          : [];
  const all = [
    ...own,
    { value: "text" as const, label: i18n.t("parts:value.types.text") },
    { value: "number" as const, label: i18n.t("parts:value.types.number") },
    { value: "boolean" as const, label: i18n.t("parts:value.types.boolean") },
    { value: "null" as const, label: i18n.t("parts:value.types.null") },
  ];
  const locked = lockedType(typed, expected);
  return locked === undefined
    ? all
    : all.filter(
        (type) => type.value === locked || type.value === "null" || type.value === current,
      );
}

/** A day as `z.iso.date()` takes it, and as a date field gives it. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A moment as `z.iso.datetime()` takes it by default, in UTC: what a field of a date and a time
 * shows of it, its seconds when they are not 0. Another one (an offset, milliseconds) stays a text.
 */
const DATETIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?Z$/;

/** A moment's text as its field shows it: `2026-12-08T09:30`, in UTC. */
function momentField(text: string) {
  const match = DATETIME.exec(text);
  if (!match) return "";
  return match[2] === undefined || match[2] === ":00" ? match[1]! : `${match[1]}${match[2]}`;
}

/** A moment typed in its field, as `z.iso.datetime()` takes it: in UTC, with its seconds. */
const momentText = (typed: string) => (typed.length === 16 ? `${typed}:00Z` : `${typed}Z`);

/** A Date of a moment in UTC, as the drawer writes it: `new Date("2026-12-08T09:30:00Z")`. */
const DATE_OF = /^new Date\(\s*(["'])(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z)\1\s*\)$/;

/** What the field of a moment shows of a Date written so; nothing for another expression. */
const dateField = (code: string) => momentField(DATE_OF.exec(code.trim())?.[2] ?? "");

const MODES: readonly Mode[] = ["reference", "fixed", "expression"];
/** The ways to give the list of a loop. */
const LIST_MODES: readonly Mode[] = ["reference", "expression"];

/** Where a name comes from, as its group in the list of references. */
const ORIGINS: Record<ScopeName["origin"], string> = wordsOf(
  ["input", "user", "parameter", "step", "wait", "loop", "variable", "module"],
  (origin) => i18n.t(`parts:origins.${origin}`),
);

/**
 * The headers an HTTP step often sends. Not Idempotency-Key nor Content-Type: the engine sends
 * them itself, the key of the step and the JSON of the body, and one given here would replace it.
 */
const HEADERS = ["Accept", "Authorization"];

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

interface Suggestion {
  value: string;
  hint?: string | undefined;
  /** What it holds, when its schema says it: a field of the input. */
  valueType?: (ValueType & { optional?: true | undefined }) | undefined;
  /** Of another type than the field expects: shown greyed, after the others of its group. */
  dimmed?: true;
  /** A field of the name above it (`input.customer_id`): drawn in a sub-list under it. */
  nested?: true;
  /** The name it is a field of, that opens or shuts the sub-list. */
  parent?: string;
  /** Has fields under it: a chevron at the end of its row opens them. */
  expandable?: true;
}

/** Suggestions under a label; an empty label, a list of one group. */
interface SuggestionGroup {
  value: string;
  items: Suggestion[];
}

/**
 * Whether a suggestion fits a field. A field of the input that holds a day or a moment fits a field
 * that expects a Date, written `new Date(…)` when it is picked (H2); a plain text does not. Any
 * other field goes by the type TypeScript gives it.
 */
function fitsSuggestion(item: Suggestion, expected: ValueType | undefined) {
  if (expected?.type === "date" && item.valueType) return holdsMoment(item.valueType);
  return fitsType(item.hint, expected);
}

/**
 * What a reference writes for a field: the reference itself, or `new Date(reference)` when a
 * field of the input that holds a day or a moment goes to a field that expects a Date.
 */
function referenceInput(
  groups: readonly SuggestionGroup[],
  name: string,
  expected: ValueType | undefined,
): ValueInput | string {
  const item = groups.flatMap((group) => group.items).find((one) => one.value === name);
  // What the schema of the input says a name holds is certain: a name that cannot be given to the
  // field is refused here, typed or picked, where TypeScript would refuse it at the commit (H2).
  if (item?.valueType && !valueFits(item.valueType, expected)) {
    return i18n.t("parts:value.notFit", {
      name,
      held: kindWords(item.valueType),
      wanted: kindWords(expected),
    });
  }
  return expected?.type === "date" &&
    item?.valueType?.type === "text" &&
    holdsMoment(item.valueType)
    ? {
        // An optional field left empty is no date: `new Date(undefined)` is an Invalid Date.
        expression: item.valueType.optional
          ? `${name} === undefined ? undefined : new Date(${name})`
          : `new Date(${name})`,
      }
    : { reference: name };
}

/** What a value holds, said for a person: « a text », « a day or a moment ». */
function kindWords(value: ValueType | undefined) {
  const kind = !value
    ? "any"
    : value.array
      ? "list"
      : value.type === "text" && value.format === "date"
        ? "day"
        : value.type === "text" && value.format === "datetime"
          ? "moment"
          : value.type;
  return i18n.t(`parts:value.kinds.${kind}`);
}

/**
 * The names a reference can take, by where they come from, each followed by its fields: those
 * the index knows of the whole input first, then those TypeScript gives, once each.
 */
function referenceGroups(
  names: readonly OfferedName[],
  inputFields: readonly string[],
  fields: ReadonlyMap<string, readonly string[]>,
  expected?: ValueType,
) {
  const groups = new Map<string, Suggestion[]>();
  for (const name of names) {
    // A row has a group of its own, named after it: its columns read under it.
    const of = name.row && i18n.t("parts:origins.row", name.row);
    const group = of ? `${name.name} · ${of}` : ORIGINS[name.origin];
    const items = groups.get(group) ?? [];
    const head: Suggestion = {
      value: name.name,
      hint: of ?? name.type,
      // The whole input, or a row, is an object: no field of a day, a number or a text takes it.
      ...(name.fieldValueTypes ? { valueType: { type: "object" as const } } : {}),
    };
    items.push(head);
    const listed = new Set<string>();
    const indexed =
      name.origin === "input" && name.whole
        ? inputFields
        : name.origin === "user"
          ? Object.keys(name.fieldTypes ?? {})
          : [];
    // A text, a number or a list has no field of its own: `id.length` is no data of the run.
    const known = hasOwnFields(name.type) ? (fields.get(name.name) ?? []) : [];
    const columns = name.row?.fields ?? [];
    const own = [...indexed, ...columns].map((field) => `${name.name}.${field}`);
    for (const reference of [...own, ...known]) {
      if (listed.has(reference)) continue;
      listed.add(reference);
      head.expandable = true;
      items.push({
        value: reference,
        hint: name.fieldTypes?.[reference.slice(name.name.length + 1)],
        valueType: name.fieldValueTypes?.[reference.slice(name.name.length + 1)],
        nested: true,
        parent: name.name,
      });
    }
    groups.set(group, items);
  }
  // Those of another type go last in their group, in the order they had (#516).
  return [...groups].map(([value, items]): SuggestionGroup => {
    const marked = items.map((item): Suggestion =>
      fitsSuggestion(item, expected) ? item : { ...item, dimmed: true },
    );
    return {
      value,
      items: [...marked.filter((item) => !item.dimmed), ...marked.filter((item) => item.dimmed)],
    };
  });
}

/**
 * What a value writes, as a key: a reference and an expression by their code, the same code said
 * as another kind having nothing to write; a fixed value by itself.
 */
function keyOf(value: ValueInput | undefined): string {
  if (!value) return "";
  if ("reference" in value) return `code:${value.reference}`;
  if ("expression" in value) return `code:${value.expression}`;
  return `code:${fixedCode(value.fixed)}`;
}

/**
 * A fixed value as the writer writes it, whatever its quotes in the code: the expression `1` is the
 * fixed value 1, and `'x'` the fixed value "x".
 */
const fixedCode = (fixed: string | number | boolean | null) =>
  typeof fixed === "string" ? JSON.stringify(fixed) : String(fixed);

/** The key of what the code says. */
const keyOfValue = (value: Value | undefined) =>
  value === undefined
    ? ""
    : value.kind === "fixed"
      ? `code:${fixedCode(value.fixed)}`
      : `code:${value.code}`;

/**
 * The drafts of each mode, from what the code says. A text its field's control shows (one of the
 * values of its list, a date) is shown there; a value that is no fixed one, or none yet, starts
 * from that control when it becomes fixed.
 */
function draftsOf(value: Value | undefined, expected?: ValueType, list?: ListOf) {
  const items = shownItems(value, list) ?? [];
  const fixed = value?.kind === "fixed" ? value.fixed : undefined;
  const typed = typedOf(expected);
  const text = typeof fixed === "string" ? fixed : "";
  const choice = typed === "enum" && expected?.values?.includes(text) ? text : "";
  const date = typed === "date" && DATE.test(text) ? text : "";
  const moment =
    typed === "datetime"
      ? momentField(text)
      : typed === "moment" && value?.kind === "expression"
        ? dateField(value.code)
        : "";
  const type: FixedType =
    list !== undefined && list !== "none"
      ? listTypeOf(list)
      : fixed === null
        ? "null"
        : typeof fixed === "number"
          ? "number"
          : typeof fixed === "boolean"
            ? "boolean"
            : fixed === undefined
              ? (startOf(expected) ?? "text")
              : choice !== ""
                ? "enum"
                : date !== ""
                  ? "date"
                  : moment !== ""
                    ? "datetime"
                    : "text";
  return {
    reference: value?.kind === "reference" ? value.code : "",
    type,
    text,
    number: typeof fixed === "number" ? String(fixed) : "",
    // A yes or no still to give is neither: a click on one writes it.
    boolean:
      typeof fixed === "boolean"
        ? String(fixed)
        : value === undefined && typed === "boolean"
          ? ""
          : "true",
    choice,
    /** The values checked of a list, and the values typed of one, one per line. */
    choices: items.map(String),
    lines: items.join("\n"),
    date,
    moment,
    // What the code says, whatever it is: an expression starts from it.
    expression: value?.code ?? "",
  };
}

/**
 * The mode a value opens in: its own, a Date of a moment in UTC as a fixed one when its field is
 * a Date, or a fixed one when its field has a control of its own.
 */
const modeOf = (value: Value | undefined, expected: ValueType | undefined, list?: ListOf): Mode =>
  (value?.kind === "expression" &&
    typedOf(expected) === "moment" &&
    dateField(value.code) !== "") ||
  shownItems(value, list) !== undefined
    ? "fixed"
    : (value?.kind ?? (typedOf(expected) || typeof list === "object" ? "fixed" : "reference"));

type Drafts = ReturnType<typeof draftsOf>;

/**
 * A number as typed: a decimal one, with a point or a comma, as written in French. Anything else
 * is said here, before the writer: an exponent, a hexadecimal, a number beyond those JavaScript
 * holds exactly are written as expressions.
 */
function numberFrom(typed: string): ValueInput | string {
  const decimal = typed.replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(decimal)) return i18n.t("parts:value.notANumber");
  const number = Number(decimal);
  return Math.abs(number) > Number.MAX_SAFE_INTEGER
    ? i18n.t("parts:value.tooBig")
    : { fixed: number };
}

/** A list typed one value per line, or why one of them is none. */
function inputFromLines(type: "texts" | "numbers", lines: string): ValueInput | string {
  const items = lines
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (items.length === 0) return i18n.t("parts:value.emptyList");
  if (type === "texts") return listInput(items);
  const numbers: number[] = [];
  for (const item of items) {
    const number = numberFrom(item);
    if (typeof number === "string") return number;
    if ("fixed" in number) numbers.push(Number(number.fixed));
  }
  return listInput(numbers);
}

/** What the drafts of a mode give, why they cannot be written, or nothing yet. */
function inputFrom(mode: Mode, drafts: Drafts): ValueInput | string | undefined {
  switch (mode) {
    case "reference":
      return drafts.reference.trim() === "" ? undefined : { reference: drafts.reference.trim() };
    case "expression":
      return drafts.expression.trim() === "" ? undefined : { expression: drafts.expression.trim() };
    case "fixed":
      switch (drafts.type) {
        case "text":
          return { fixed: drafts.text };
        case "number":
          return drafts.number.trim() === "" ? undefined : numberFrom(drafts.number.trim());
        case "boolean":
          return drafts.boolean === "" ? undefined : { fixed: drafts.boolean === "true" };
        case "null":
          return { fixed: null };
        case "enum":
          return drafts.choice === "" ? undefined : { fixed: drafts.choice };
        case "choices":
          return drafts.choices.length === 0
            ? i18n.t("parts:value.emptyChoices")
            : listInput(drafts.choices);
        case "texts":
        case "numbers":
          return inputFromLines(drafts.type, drafts.lines);
        case "date":
          return drafts.date === "" ? undefined : { fixed: drafts.date };
        case "datetime":
          return drafts.moment === "" ? undefined : { fixed: momentText(drafts.moment) };
        case "moment":
          // A Date: the expression of one, which the field shows again when it is read.
          return drafts.moment === ""
            ? undefined
            : { expression: `new Date(${JSON.stringify(momentText(drafts.moment))})` };
      }
  }
}

/** Whether the list of a field of names is open, and a name in it chosen with the keyboard. */
interface ListState {
  open: boolean;
  highlighted: boolean;
}

const CLOSED: ListState = { open: false, highlighted: false };

/** A key pressed in a field of names, with Base UI's way to keep its own handler from running. */
type NamesKeyEvent = React.KeyboardEvent<HTMLInputElement> & { preventBaseUIHandler?: () => void };

/**
 * A field that offers names as one types, by group. Its list opens only with a name in it: an
 * open list hides the rest of the drawer from a screen reader, and one with nothing to show
 * would hide it for nothing. With no name to offer at all, it is a plain field. Échap closes the
 * list, and nothing more; with the list closed, it is the field's (`onKeyDown`).
 */
function NamesField({
  groups,
  value,
  onChange,
  onPick,
  onKeyDown,
  onBlur,
  inputRef,
  openOnClick = false,
  startOpen = false,
  ...input
}: {
  groups: readonly SuggestionGroup[];
  /** Its list open from the start: a menu to choose in, as soon as it is shown. */
  startOpen?: boolean;
  /** A click in the field opens the whole list: names to pick among, rather than to type. */
  openOnClick?: boolean;
  value: string;
  onChange: (value: string) => void;
  /** A name picked in the list. */
  onPick?: (value: string) => void;
  onKeyDown: (event: NamesKeyEvent, list: ListState) => void;
  onBlur?: () => void;
  inputRef?: React.Ref<HTMLInputElement>;
} & Omit<React.ComponentProps<"input">, "value" | "onChange" | "onKeyDown" | "onBlur" | "ref">) {
  const { t } = useTranslation("parts");
  const filter = Autocomplete.useFilter();
  const [open, setOpen] = useState(startOpen);
  const highlighted = useRef<Suggestion | undefined>(undefined);
  // Opened over a name already there, the list shows them all: they are looked for, not that one.
  const [typing, setTyping] = useState(false);
  const query = typing ? value.trim() : "";
  // The names whose fields are open: shut at first, the list is of names; typing looks in them too.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (name: string) =>
    setOpened((now) => {
      const next = new Set(now);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  const shown = useMemo(
    () =>
      groups
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (item) =>
              (query !== "" || item.parent === undefined || opened.has(item.parent)) &&
              filter.contains(item, query, (one) => one.value),
          ),
        }))
        .filter((group) => group.items.length > 0),
    [groups, query, filter, opened],
  );
  if (!groups.some((group) => group.items.length > 0)) {
    return (
      <Input
        ref={inputRef}
        {...input}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => onKeyDown(event, CLOSED)}
        onBlur={onBlur}
      />
    );
  }
  const listOpen = open && shown.length > 0;
  return (
    <Autocomplete.Root
      items={groups}
      filteredItems={shown}
      value={value}
      open={listOpen}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setTyping(false);
      }}
      openOnInputClick={openOnClick}
      readOnly={input.readOnly}
      itemToStringValue={(item: Suggestion) => item.value}
      onItemHighlighted={(item) => {
        highlighted.current = item;
      }}
      onValueChange={(next, details) => {
        setTyping(true);
        onChange(next);
        if (details.reason === "item-press") onPick?.(next);
      }}
    >
      <Autocomplete.Input
        ref={inputRef}
        render={<Input />}
        {...input}
        onBlur={onBlur}
        onKeyDown={(event: NamesKeyEvent) => {
          if (event.key === "Escape") {
            // Never Base UI's: with the list closed, it empties the field.
            event.preventBaseUIHandler?.();
            if (listOpen) {
              event.preventDefault();
              setOpen(false);
              setTyping(false);
              return;
            }
          }
          onKeyDown(event, { open: listOpen, highlighted: listOpen && !!highlighted.current });
        }}
      />
      <Autocomplete.Portal>
        <Autocomplete.Positioner className="z-50 outline-hidden" sideOffset={4} align="start">
          <Autocomplete.Popup className="w-[max(var(--anchor-width),16rem)] max-w-(--available-width) rounded-[10px] border bg-popover py-1 text-popover-foreground shadow-lg">
            <Autocomplete.List className="max-h-[min(18rem,var(--available-height))] overflow-y-auto overscroll-contain">
              {(group: SuggestionGroup) => (
                <Autocomplete.Group key={group.value} items={group.items} className="py-1">
                  {group.value !== "" && (
                    <Autocomplete.GroupLabel className="px-3 py-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase">
                      {group.value}
                    </Autocomplete.GroupLabel>
                  )}
                  <Autocomplete.Collection>
                    {(item: Suggestion) => (
                      <Autocomplete.Item
                        key={item.value}
                        value={item}
                        className={cn(
                          menuItem,
                          "mx-1 flex justify-between gap-3 px-2 font-mono text-xs",
                          item.dimmed && "opacity-50",
                          item.nested && "ml-4 pl-4",
                        )}
                      >
                        {/* The name comes first and whole (feedback p. 15, #516): a long type gives way to it,
                            its badge says it whole when it is cut. */}
                        <span className="max-w-[80%] shrink-0 truncate">{item.value}</span>
                        {(item.hint || item.expandable) && (
                          <span className="ml-auto flex min-w-0 items-center gap-1.5">
                            {item.hint && <TypeBadge type={item.hint} className="max-w-40" />}
                            {item.expandable && (
                              <button
                                type="button"
                                tabIndex={-1}
                                aria-expanded={opened.has(item.value)}
                                aria-label={t(
                                  opened.has(item.value) ? "references.hide" : "references.show",
                                  { name: item.value },
                                )}
                                // The field keeps the focus, and the name is not picked.
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  toggle(item.value);
                                }}
                                className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent-foreground/10 hover:text-foreground"
                              >
                                <ChevronDown
                                  aria-hidden
                                  className={cn(
                                    "size-3.5 transition-transform",
                                    opened.has(item.value) ? "rotate-180" : "-rotate-90",
                                  )}
                                />
                              </button>
                            )}
                          </span>
                        )}
                      </Autocomplete.Item>
                    )}
                  </Autocomplete.Collection>
                </Autocomplete.Group>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}

/** The values picked of a list, in order: a reader sees them with no cross to take one off. */
function ValuesPicked(props: ComponentProps<typeof MultiCombobox>) {
  const canWrite = useCanWrite();
  return <MultiCombobox {...props} readOnly={!canWrite} />;
}

/**
 * A value: a reference to a name the code has there (picked in a list, or typed), a fixed value
 * of a type, or an expression. What is typed is written when its field is left or on Entrée, a
 * name when it is picked, yes or no and null when they are chosen; a field left untouched writes
 * nothing. It says there why it could not be. Échap puts the value back as the code says it, and
 * leaves the drawer open; with the list of names open, it closes the list only; with nothing to
 * put back, it closes the drawer. Read only, it is still read in full, and reached with the
 * keyboard.
 */
export function ValueEditor({
  label,
  tag,
  value,
  expected,
  list,
  modes = MODES,
  names,
  inputFields,
  hint: given,
  disabled,
  complete,
  onShowCode,
  onCommit,
  action,
  listOnClick = true,
}: {
  /**
   * A click in the field of a reference opens its whole list. A side of a comparison turns it off:
   * the list would cover the comparison under it, and the first click on that would only land on
   * the list.
   */
  listOnClick?: boolean;
  label: string;
  /** A word on it at the right of its label: « Obligatoire ». */
  tag?: string | undefined;
  /** At the end of its head, after the kind of value: the trash can that takes it off. */
  action?: ReactNode;
  /** What the code says; none for a value still to give. */
  value: Value | undefined;
  /**
   * The field of a schema the value is given to, when it is known: a boolean, a list of values, a
   * date or a moment then have a control of their own as a fixed value, and one still to give
   * opens on it.
   */
  expected?: ValueType | undefined;
  /** What the list holds, when the value is one: given as fixed values, they are checked or typed. */
  list?: ListOf | undefined;
  /** The kinds of value offered; all of them by default. */
  modes?: readonly Mode[];
  names: readonly OfferedName[];
  inputFields: readonly string[];
  hint?: ReactNode;
  /** Read only: nothing is written. */
  disabled: boolean;
  /** What TypeScript proposes as an expression is typed; none: nothing is proposed. */
  complete?: Complete | undefined;
  /** Opens the Code view at the value, from its expression; none: no way there. */
  onShowCode?: (() => void) | undefined;
  onCommit: (value: ValueInput) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  // Written from inside it: when the code reads the value back as another kind, the input it was
  // in goes, and the focus goes to the one there now, not to the page.
  const refocus = useRef(false);
  const [mode, setMode] = useState<Mode>(() => modeOf(value, expected, list));
  const [drafts, setDrafts] = useState(() => draftsOf(value, expected, list));
  const hint = list === undefined ? given : listHint(mode, list);
  // The values checked, until the code has them all: one checked while the one before is written
  // stays checked when the code is read again with that one only.
  const [checked, setChecked] = useState<readonly string[]>();
  // Something typed since the value was last put back: only then does leaving the field write.
  const [touched, setTouched] = useState(false);
  const current = keyOfValue(value);
  const { busy, error, setError, commit, putBack, fieldProps } = useCommit<ValueInput>({
    current,
    disabled,
    // Refused, or failed: the code says nothing new, and a later change from elsewhere takes no
    // focus. Cleared where the write ends, a second refusal the same as the first included.
    onCommit: async (next) => {
      try {
        const why = await onCommit(next);
        if (why !== undefined) {
          refocus.current = false;
          setChecked(undefined);
        }
        return why;
      } catch (failure) {
        refocus.current = false;
        setChecked(undefined);
        throw failure;
      }
    },
    onSync: (reading, typedSince) => {
      // Typed since the write the code now reads: kept, to be written in turn.
      const input = inputFrom(mode, drafts);
      if (reading && touched && typedSince(typeof input === "object" ? keyOf(input) : "")) return;
      const read = draftsOf(value, expected, list);
      const waiting = checked !== undefined && keyOf(listInput(checked)) !== current;
      setMode(modeOf(value, expected, list));
      setDrafts(waiting ? { ...read, choices: [...checked] } : read);
      if (!waiting) setChecked(undefined);
      setTouched(false);
    },
  });
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const there =
      document.getElementById(id) ??
      group.current?.querySelector<HTMLElement>("select, input, textarea");
    there?.focus();
  }, [current, id]);
  // The fields of the names, asked of TypeScript at the focus of the reference.
  const fieldsOf = useFieldsOf(names);
  const groups = useMemo(
    () => referenceGroups(names, inputFields, fieldsOf.fields, expected),
    [names, inputFields, fieldsOf.fields, expected],
  );
  // Something to put back: a kind, a draft or a refusal the code does not say.
  const differs =
    mode !== modeOf(value, expected, list) ||
    JSON.stringify(drafts) !== JSON.stringify(draftsOf(value, expected, list)) ||
    error !== undefined;
  const draft = (change: Partial<Drafts>) => {
    setDrafts((now) => ({ ...now, ...change }));
    setTouched(true);
    setError(undefined);
  };
  /** Writes what is given, or what the drafts of the mode give; says why a draft cannot be. */
  const write = (next: ValueInput | string | undefined = inputFrom(mode, drafts)) => {
    // A name typed or left in the field is written as one picked is: `new Date(…)` for a moment.
    if (typeof next === "object" && "reference" in next && mode === "reference") {
      next = referenceInput(groups, next.reference, expected);
    }
    if (typeof next === "string") {
      setError(next);
      return;
    }
    if (next === undefined) return;
    // Only when it is written: a field the focus left meanwhile is not taken back later.
    if (commit(next, keyOf(next)) && group.current?.contains(document.activeElement)) {
      refocus.current = true;
    }
  };
  const keys = (event: React.KeyboardEvent<HTMLElement>, suggestions: ListState = CLOSED) => {
    if (event.key === "Enter") {
      // A name chosen in the list: picking it writes it, and only it.
      if (suggestions.highlighted) return;
      event.preventDefault();
      write();
    } else if (event.key === "Escape" && !suggestions.open && differs) {
      // The first Échap puts the value back; the next closes the drawer.
      event.preventDefault();
      event.stopPropagation();
      putBack();
      setDrafts(draftsOf(value, expected, list));
      setChecked(undefined);
    }
  };
  /** Written at once; a value still to give waits for its button, to be given with the others. */
  const pick = (picked: readonly string[]) => {
    if (typeof list !== "object") return;
    // Written in the order of the list, whatever the order they were picked in.
    const choices = list.values.filter((one) => picked.includes(one));
    const next = { ...drafts, choices };
    setDrafts(next);
    setError(undefined);
    if (value === undefined) return;
    setChecked(choices.length === 0 ? undefined : choices);
    write(inputFrom("fixed", next));
  };
  const leave = () => {
    if (touched) write();
  };
  const typeSelect = useSelectChoice((type, written) => {
    const next = { ...drafts, type: type as FixedType };
    setDrafts(next);
    setError(undefined);
    // Yes, no and null have nothing more to type.
    if (written && (type === "boolean" || type === "null")) write(inputFrom("fixed", next));
  });
  const typed = typedOf(expected);
  // A value of its list, written as it is picked, as a type is.
  const choiceSelect = useSelectChoice((choice, written) => {
    const next = { ...drafts, choice };
    setDrafts(next);
    setError(undefined);
    if (written) write(inputFrom("fixed", next));
  });
  // What names the field of the value and says why it was refused; a list takes no `readOnly`.
  const named = { id, "data-value": "", ...fieldProps(id, hint !== undefined) };
  const field = { ...named, readOnly: disabled || busy };
  return (
    <div
      ref={group}
      role="group"
      aria-labelledby={`${id}-label`}
      data-invalid={error ? true : undefined}
      className="flex flex-col gap-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          id={`${id}-label`}
          htmlFor={id}
          className="text-xs font-medium text-muted-foreground"
        >
          {label}{" "}
          {tag !== undefined && (
            <span className="ml-0.5 rounded-md border bg-muted px-1.5 py-px text-[0.6875rem] text-foreground">
              {tag}
            </span>
          )}
        </label>
        {action}
      </div>
      {/* The whole width of the drawer, as the other choices of a setting. */}
      <Segmented
        fill
        label={t("value.kindOf", { name: label })}
        size="sm"
        value={mode}
        options={modes
          .filter((one) => list !== "none" || one !== "fixed")
          .map((value) => ({
            value,
            label: t(`value.modes.${value}`),
          }))}
        disabled={disabled}
        onChange={(next) => {
          setMode(next);
          setTouched(false);
          setError(undefined);
        }}
      />
      {mode === "reference" && (
        <NamesField
          {...field}
          groups={groups}
          value={drafts.reference}
          placeholder={t("value.choose")}
          className="font-mono"
          openOnClick={listOnClick}
          onChange={(next) => draft({ reference: next })}
          onPick={(next) => write(referenceInput(groups, next, expected))}
          onKeyDown={keys}
          // Read only, nothing is asked: nothing would be written.
          onFocus={() => {
            if (!disabled) void fieldsOf.ask(complete);
          }}
          onBlur={() => {
            fieldsOf.stop();
            leave();
          }}
        />
      )}
      {mode === "fixed" && typeof list === "object" && (
        <div className="flex flex-col items-start gap-2">
          <ValuesPicked
            mono
            className="w-full"
            disabled={disabled}
            aria-label={tag === undefined ? label : `${label} ${tag}`}
            aria-invalid={field["aria-invalid"]}
            aria-describedby={field["aria-describedby"]}
            placeholder={t("value.chooseSome")}
            options={list.values.map((choice) => ({ value: choice }))}
            value={drafts.choices}
            onValueChange={pick}
            onKeyDown={keys}
          />
          {value === undefined && (
            <WritersOnly>
              <Button
                variant="outline"
                size="sm"
                disabled={disabled || busy}
                onClick={() => write(inputFrom("fixed", drafts))}
              >
                {t("value.confirm")}
              </Button>
            </WritersOnly>
          )}
        </div>
      )}
      {mode === "fixed" && (list === "texts" || list === "numbers") && (
        <Textarea
          {...field}
          value={drafts.lines}
          rows={3}
          className="font-mono"
          onChange={(event) => draft({ lines: event.target.value })}
          onBlur={leave}
          onKeyDown={(event) => {
            // Entrée starts the next value.
            if (event.key !== "Enter" || event.ctrlKey || event.metaKey) keys(event);
          }}
        />
      )}
      {mode === "fixed" && list === undefined && (
        <div className="flex gap-2">
          {/* A type that is certain is not asked (feedback p. 21): no list, the value alone. A
              value written null keeps it, to give the value its type back. */}
          {!lockedPlain(typed, expected, drafts.type) && (
            <Select
              aria-label={t("value.typeOf", { name: label })}
              value={drafts.type}
              disabled={disabled}
              // As wide as the browser makes a list: its longest type, whole, in either font size.
              wrapperClassName="shrink-0"
              {...typeSelect}
            >
              {fixedTypes(typed, expected, drafts.type).map((type) => (
                <option key={type.value} value={type.value}>
                  {type.label}
                </option>
              ))}
            </Select>
          )}
          {drafts.type === "enum" && (
            <Select
              {...named}
              value={drafts.choice}
              disabled={disabled}
              wrapperClassName="min-w-0 flex-1"
              className="font-mono"
              {...choiceSelect}
            >
              {/* Until one is picked: the list writes nothing of its own. */}
              {drafts.choice === "" && (
                <option value="" disabled>
                  {t("value.choose")}
                </option>
              )}
              {expected?.values?.map((choice) => (
                <option key={choice} value={choice}>
                  {choice}
                </option>
              ))}
            </Select>
          )}
          {drafts.type === "date" && (
            <Input
              {...field}
              type="date"
              value={drafts.date}
              className="w-auto"
              onChange={(event) => draft({ date: event.target.value })}
              onBlur={leave}
              onKeyDown={keys}
            />
          )}
          {(drafts.type === "datetime" || drafts.type === "moment") && (
            <Input
              {...field}
              type="datetime-local"
              value={drafts.moment}
              className="w-auto"
              onChange={(event) => draft({ moment: event.target.value })}
              onBlur={leave}
              onKeyDown={keys}
            />
          )}
          {drafts.type === "text" && (
            <Input
              {...field}
              value={drafts.text}
              onChange={(event) => draft({ text: event.target.value })}
              onBlur={leave}
              onKeyDown={keys}
            />
          )}
          {drafts.type === "number" && (
            <Input
              {...field}
              value={drafts.number}
              inputMode="decimal"
              onChange={(event) => draft({ number: event.target.value })}
              onBlur={leave}
              onKeyDown={keys}
            />
          )}
          {drafts.type === "boolean" && (
            <Segmented
              fill
              label={t("value.yesOrNo", { name: label })}
              size="sm"
              value={drafts.boolean}
              options={[
                { value: "true", label: t("value.yes") },
                { value: "false", label: t("value.no") },
              ]}
              disabled={disabled}
              aria-describedby={field["aria-describedby"]}
              className="self-center"
              onChange={(boolean) => {
                const next = { ...drafts, boolean };
                setDrafts(next);
                write(inputFrom("fixed", next));
              }}
            />
          )}
        </div>
      )}
      {mode === "expression" && (
        <ExpressionField
          {...field}
          label={label}
          complete={complete}
          // Only to a value the code has: one still to give is nowhere yet.
          onShowCode={value === undefined ? undefined : onShowCode}
          value={drafts.expression}
          placeholder="input.amount > 100"
          onValue={(expression) => draft({ expression })}
          onBlur={leave}
          onKeyDown={(event) => keys(event)}
        />
      )}
      {hint !== undefined && (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {hint}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** What a calculation over a column can be: the Drizzle functions the reader knows. */
const AGGREGATES = ["sum", "avg", "min", "max"] as const;

/**
 * The condition of an If: a form of comparisons when the code is one the form can say, shown
 * first, with a switch to the code; the code alone else (#518).
 */
function IfCondition({
  test,
  disabled,
  editor,
  names,
  inputFields,
  complete,
  onShowCode,
  onWrite,
  notice,
  loop = false,
}: {
  /** The condition of a loop, which no « Then » nor « Otherwise » follows (G25). */
  loop?: boolean;
  test: Value;
  disabled: boolean;
  editor: ReactNode;
  /** What TypeScript proposes in a side of a comparison: the same as in the code side. */
  complete?: Complete | undefined;
  onShowCode?: (() => void) | undefined;
  /** The names a side of a comparison can refer to, as the value of the code side. */
  names: readonly OfferedName[];
  inputFields: readonly string[];
  onWrite: (code: string) => Promise<string | undefined>;
  /** What is wrong with the condition, above it. */
  notice?: ReactNode;
}) {
  const { t } = useTranslation("parts");
  const form = canBeAForm(test.code);
  // The form first, as the filter of a read (#518); the code when the form cannot say it.
  const [view, setView] = useState<"form" | "code">("form");
  if (!form || view === "code") {
    return (
      <div className="flex flex-col gap-2">
        {form && <ViewSwitch view={view} onChange={setView} />}
        {notice}
        {editor}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <ViewSwitch view={view} onChange={setView} />
      {notice}
      <span className="text-xs text-muted-foreground">
        {t(loop ? "loopHint" : "conditionHint")}
      </span>
      <ConditionForm
        loop={loop}
        code={test.code}
        start={startingName(names)}
        disabled={disabled}
        onWrite={onWrite}
        side={({ label, code, onCode }) => (
          <ValueEditor
            label={label}
            value={valueOfCode(code)}
            names={names}
            inputFields={inputFields}
            disabled={disabled}
            complete={complete}
            listOnClick={false}
            onShowCode={onShowCode}
            onCommit={async (input) => {
              // Checked as the writer checks a value: a name known there, an expression.
              let written: string;
              try {
                written = codeOf(input, names, label);
              } catch (refusal) {
                if (refusal instanceof Refusal) return refusal.message;
                throw refusal;
              }
              return onCode(written);
            }}
          />
        )}
      />
    </div>
  );
}

function ViewSwitch({
  view,
  onChange,
}: {
  view: "form" | "code";
  onChange: (next: "form" | "code") => void;
}) {
  const { t } = useTranslation("parts");
  // Full width, as the switch between the form and the code of the other drawers.
  return (
    <Segmented
      fill
      label={t("conditionForm.view")}
      value={view}
      options={(["form", "code"] as const).map((choice) => ({
        value: choice,
        label: t(`conditionForm.${choice}`),
      }))}
      onChange={onChange}
    />
  );
}

/**
 * What an insert that updates does when the row is there (#921): the column that finds it, and the
 * columns it updates, each with the value the insert gives it. A clause written otherwise is
 * shown as code by the caller.
 */
function ConflictForm({
  keyColumn: key,
  updated,
  written,
  known,
  keys,
  part,
  disabled,
  onEdit,
}: {
  keyColumn: string;
  updated: readonly string[];
  /** The columns the step writes: those it can update. */
  written: readonly string[];
  /** The columns of the table, when the index knows them. */
  known: readonly string[];
  /** Those no two rows share: Postgres refuses `ON CONFLICT` on any other. */
  keys: readonly string[];
  part: PartAt;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  // The one written stays in the list, whatever it is: the field says what the code says.
  const choices =
    known.length > 0 ? known.filter((column) => column === key || keys.includes(column)) : [key];
  const [error, setError] = useState<string>();
  const send = async (nextKey: string, columns: string[]) => {
    const refusal = await onEdit({
      kind: "conflict-form",
      ...part,
      key: nextKey,
      columns,
      ...(known.length > 0 ? { known } : {}),
    });
    setError(refusal);
    return refusal;
  };
  return (
    <div className="flex flex-col gap-3">
      <ChoiceSelect
        searchable
        label={t("conflict.key")}
        value={key}
        options={choices}
        disabled={disabled}
        className="w-48"
        tone={() => "font-mono"}
        onChoose={(next) => send(next, [...updated])}
      />
      <fieldset className="flex flex-col gap-1" disabled={disabled}>
        <legend className="text-xs text-muted-foreground">{t("conflict.columns")}</legend>
        {written.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("conflict.noColumn")}</p>
        ) : (
          <ValuesPicked
            mono
            disabled={disabled}
            aria-label={t("conflict.columns")}
            placeholder={t("conflict.pickColumns")}
            options={written.map((column) => ({ value: column }))}
            value={updated}
            onValueChange={(next) =>
              // In the order of the step's columns, whatever the order they were picked in.
              void send(
                key,
                written.filter((one) => next.includes(one)),
              )
            }
          />
        )}
      </fieldset>
      <FormError message={error} size="xs" />
    </div>
  );
}

/** The red trash can that takes a field off, or gives up the one being added. */
export function TrashButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean | undefined;
  onClick: () => void;
}) {
  return (
    <IconButton label={label} data-take-off="" disabled={disabled} onClick={onClick}>
      <Trash2 aria-hidden className="text-destructive" />
    </IconButton>
  );
}

/** How a list of fields names what it holds: fields, or the columns a database step writes. */
interface FieldWords {
  add: string;
  name: string;
  /** The trash can of a field being added, which gives it up. */
  giveUp: string;
  takeOff: (name: string) => string;
  unnamed: string;
}

const FIELD_WORDS: FieldWords = {
  get add() {
    return i18n.t("parts:fields.add");
  },
  get name() {
    return i18n.t("parts:fields.name");
  },
  get giveUp() {
    return i18n.t("parts:fields.giveUp");
  },
  takeOff: (name) => i18n.t("parts:fields.remove", { name }),
  get unnamed() {
    return i18n.t("parts:fields.unnamed");
  },
};

const COLUMN_WORDS: FieldWords = {
  get add() {
    return i18n.t("parts:columns.add");
  },
  get name() {
    return i18n.t("parts:column");
  },
  get giveUp() {
    return i18n.t("parts:columns.giveUp");
  },
  takeOff: (name) => i18n.t("parts:columns.remove", { name }),
  get unnamed() {
    return i18n.t("parts:chooseColumn");
  },
};

/** Where the focus of a list of fields goes once what it waits for is drawn. */
type FocusTo =
  | { to: "name" }
  | { to: "add" }
  /** The value of the field just chosen in the menu, still to write. */
  | { to: "value" }
  /** The field just added, once its row is there. */
  | { to: "field"; name: string }
  /** The field taken off, once its row is gone: the next one, or the button that adds one. */
  | { to: "gone"; name: string; next: string | undefined };

/**
 * The fields of an object the code writes (what an emission sends, what a wait matches, the
 * headers and the body of a request): each a value, taken off with its button; a new one is
 * named, then given its value, and written then. A name the object has is refused, in any letters
 * where they are the same name (the headers of a request). The buttons
 * wait while a field is written or taken off, and the focus never falls to the page: it goes to
 * the name of a field to add, back to the button, to the field added, to the next one.
 */
export function FieldsEditor({
  label,
  fields,
  known,
  suggest = plainSuggestions,
  refuse,
  fieldOf,
  names,
  inputFields,
  hint,
  caseInsensitive = false,
  words = FIELD_WORDS,
  readOnly,
  disabled,
  completeFor,
  showFor,
  switcher,
  pending = [],
  onGiveUp,
  onSet,
}: {
  label: string;
  fields: Fields | undefined;
  /** Fields with a row but no value yet, empty and marked: written when a value is chosen. */
  pending?: readonly string[];
  /** Gives up the empty row of a pending field. */
  onGiveUp?: ((name: string) => void) | undefined;
  /** Under its title, the width of the drawer: the switch « Champs | JSON » of its group. */
  switcher?: ReactNode;
  /** How it names what it holds: fields, unless they are columns. */
  words?: FieldWords;
  /** The names the fields can take, offered first: those of the event. */
  known: readonly string[];
  /** How the names it can still take are offered: one list, unless it groups or marks them. */
  suggest?: (free: readonly string[]) => SuggestionGroup[];
  /** Why a name typed cannot be given a value, when it cannot: a column its table does not have. */
  refuse?: ((name: string) => string | undefined) | undefined;
  /** The field of the schema a name is, when it is known: what its value's control is (P15). */
  fieldOf?: ((name: string) => ValueType | undefined) | undefined;
  /** Whether two names in other letters are the same: those of headers, which HTTP reads so. */
  caseInsensitive?: boolean;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  hint?: ReactNode;
  /** Read only: no field is added nor taken off, and the buttons that would are not shown. */
  readOnly: boolean;
  /** Nothing is added, changed or taken off: read only, or a merge on its way. */
  disabled: boolean;
  /** What TypeScript proposes in the expression of a field, by its name. */
  completeFor?: ((name: string) => Complete) | undefined;
  /** Opens the Code view at the value of a field, by its name. */
  showFor?: ((name: string) => () => void) | undefined;
  /** Sets a field, or takes it off (`value` undefined). */
  onSet: (name: string, value: ValueInput | undefined) => Promise<string | undefined>;
}) {
  const { t } = useTranslation(["parts", "common"]);
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const pressing = useRef(false);
  const focusTo = useRef<FocusTo | undefined>(undefined);
  // The name typed in the menu of the field to add, then the field chosen there.
  const [adding, setAdding] = useState<string>();
  const [chosen, setChosen] = useState<string>();
  // The field added, until the code is read again with it: its row stays until then.
  const [added, setAdded] = useState<string>();
  const [addBusy, setAddBusy] = useState(false);
  // The field taken off, until its row goes.
  const [removing, setRemoving] = useState<string>();
  const [error, setError] = useState<string>();
  const list = fields && "fields" in fields ? fields.fields : [];
  const same = (a: string, b: string) =>
    caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
  const free = known.filter((name) => !list.some((field) => same(field.name, name)));
  if (added !== undefined && list.some((field) => field.name === added)) {
    setAdded(undefined);
    setAdding(undefined);
    setChosen(undefined);
  }
  if (removing !== undefined && !list.some((field) => field.name === removing)) {
    setRemoving(undefined);
  }
  useLayoutEffect(() => {
    const want = focusTo.current;
    const root = section.current;
    if (!want || !root) return;
    const row = (name: string) =>
      [...root.querySelectorAll<HTMLElement>("[data-field]")].find(
        (element) => element.dataset.field === name,
      );
    // Only when the focus fell to the page: not taken from where it went meanwhile.
    const lost = () => document.activeElement === null || document.activeElement === document.body;
    switch (want.to) {
      case "name":
      case "add": {
        const target = want.to === "name" ? nameInput.current : addButton.current;
        if (!target) return;
        focusTo.current = undefined;
        target.focus();
        // Selected, should it hold a name: one typed takes its place, never goes after it
        // (`idtotal`, test of 2026-12-13).
        if (target instanceof HTMLInputElement) target.select();
        return;
      }
      case "value": {
        const adding = root.querySelector<HTMLElement>("[data-adding]");
        if (!adding) return;
        focusTo.current = undefined;
        (
          adding.querySelector<HTMLElement>("[data-value]") ??
          adding.querySelector<HTMLElement>("input, select")
        )?.focus();
        return;
      }
      case "field": {
        const there = row(want.name);
        if (!there) return;
        focusTo.current = undefined;
        if (lost()) {
          (
            there.querySelector<HTMLElement>("[data-value]") ??
            there.querySelector<HTMLElement>("input, select")
          )?.focus();
        }
        return;
      }
      case "gone": {
        if (row(want.name)) return;
        focusTo.current = undefined;
        if (!lost()) return;
        const next = want.next === undefined ? undefined : row(want.next);
        (next?.querySelector<HTMLElement>("[data-take-off]") ?? addButton.current)?.focus();
      }
    }
  });
  const takeOff = async (name: string, next: string | undefined) => {
    setRemoving(name);
    setError(undefined);
    try {
      const why = await onSet(name, undefined);
      setError(why);
      if (why === undefined) focusTo.current = { to: "gone", name, next };
      else setRemoving(undefined);
    } catch (failure) {
      console.error(failure);
      setError(writeFailed());
      setRemoving(undefined);
    }
  };
  const cancel = () => {
    setAdding(undefined);
    setChosen(undefined);
    setError(undefined);
    focusTo.current = { to: "add" };
  };
  // A field chosen in the menu: one the object has is changed where it is, a new one gets its row.
  const choose = (typed: string) => {
    const name = typed.trim();
    if (name === "") {
      setError(words.unnamed);
      return;
    }
    const there = list.find((field) => same(field.name, name));
    if (there) {
      setAdding(undefined);
      setError(undefined);
      focusTo.current = { to: "field", name: there.name };
      return;
    }
    const refused = refuse?.(name);
    setError(refused);
    if (refused === undefined) {
      setChosen(name);
      focusTo.current = { to: "value" };
    }
  };
  const waiting = addBusy || added !== undefined || removing !== undefined;
  const [open, toggle] = useGroupOpen("fields");
  return (
    <section ref={section} aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <GroupHeading id={id} open={open} onToggle={toggle}>
        {label}
      </GroupHeading>
      <GroupBody id={id} open={open}>
        {switcher}
        {hint !== undefined && <p className="-mt-1 text-xs text-muted-foreground">{hint}</p>}
        {fields && "code" in fields ? (
          <InCode code={fields.code} then={t("inCode.it")} />
        ) : (
          <>
            {list.map((field, index) => (
              <div key={field.name} data-field={field.name} className="rounded-md border p-2">
                {/* The trash can in the head of the value: the field runs under it. */}
                <ValueEditor
                  label={field.name}
                  value={field.value}
                  expected={fieldOf?.(field.name)}
                  names={names}
                  inputFields={inputFields}
                  disabled={disabled || removing === field.name}
                  complete={completeFor?.(field.name)}
                  onShowCode={showFor?.(field.name)}
                  onCommit={(value) => onSet(field.name, value)}
                  action={
                    !readOnly && (
                      <TrashButton
                        label={words.takeOff(field.name)}
                        disabled={waiting || disabled}
                        onClick={() =>
                          void takeOff(field.name, (list[index + 1] ?? list[index - 1])?.name)
                        }
                      />
                    )
                  }
                />
              </div>
            ))}
            {pending
              .filter((name) => !list.some((field) => same(field.name, name)))
              .map((name) => (
                // Empty and marked: the code has nothing for it, and cannot until a value is chosen.
                <div
                  key={name}
                  data-field={name}
                  data-pending=""
                  className="rounded-md border border-status-failed/40 p-2"
                >
                  <ValueEditor
                    label={name}
                    tag={t("pending.required")}
                    hint={t("pending.hint")}
                    value={undefined}
                    expected={fieldOf?.(name)}
                    names={names}
                    inputFields={inputFields}
                    disabled={disabled}
                    complete={completeFor?.(name)}
                    onCommit={(value) => onSet(name, value)}
                    action={
                      !readOnly && (
                        <TrashButton
                          label={words.giveUp}
                          disabled={disabled}
                          onClick={() => onGiveUp?.(name)}
                        />
                      )
                    }
                  />
                </div>
              ))}
            {adding !== undefined && chosen === undefined ? (
              // First the field, chosen in a menu: an object has a value to give for each.
              <div className="flex flex-col gap-1.5 rounded-md border border-dashed p-2">
                <div
                  className="flex items-center gap-1"
                  // A press in the row (the trash can, a name of the list) takes the focus from the
                  // field without leaving it: only the press that follows is not a way out.
                  onPointerDown={() => {
                    pressing.current = true;
                    setTimeout(() => {
                      pressing.current = false;
                    }, 0);
                  }}
                >
                  <NamesField
                    inputRef={nameInput}
                    groups={suggest(free)}
                    openOnClick
                    startOpen
                    value={adding}
                    aria-label={words.name}
                    placeholder={words.name}
                    className="font-mono"
                    onChange={(name) => setAdding(name)}
                    onPick={choose}
                    // Leaving the field (Tab, a click elsewhere) names the field, as Entrée does:
                    // a name typed and left was lost, the field still to be named.
                    onBlur={() => {
                      // Not when the window lost the focus: the field still has it.
                      if (document.activeElement === nameInput.current) return;
                      if (!pressing.current && adding.trim() !== "") choose(adding);
                    }}
                    onKeyDown={(event, state) => {
                      if (event.key === "Enter" && !state.highlighted) {
                        event.preventDefault();
                        choose(adding);
                      }
                      if (event.key === "Escape") {
                        // Échap gives up the field, and leaves the drawer open.
                        event.preventDefault();
                        event.stopPropagation();
                        cancel();
                      }
                    }}
                  />
                  <TrashButton label={words.giveUp} onClick={cancel} />
                </div>
                {/* The value waits for its field, which says what it is: the block shows both at once. */}
                <Input
                  disabled
                  placeholder={t("value.afterField")}
                  aria-label={t("value.afterField")}
                />
              </div>
            ) : chosen !== undefined ? (
              // Then its value, in a row as those already there: its trash can gives it up.
              // Not a `data-field` yet: the row of the field once written is the one focused then.
              <div data-adding="" className="rounded-md border border-dashed p-2">
                <ValueEditor
                  // Its control follows the field chosen: that of a boolean, a list of values, a date.
                  key={chosen}
                  label={chosen}
                  value={undefined}
                  expected={fieldOf?.(chosen)}
                  names={names}
                  inputFields={inputFields}
                  disabled={disabled || added !== undefined}
                  complete={completeFor?.(chosen)}
                  onCommit={async (value) => {
                    setAddBusy(true);
                    try {
                      const why = await onSet(chosen, value);
                      if (why === undefined) {
                        setAdded(chosen);
                        focusTo.current = { to: "field", name: chosen };
                      }
                      return why;
                    } finally {
                      setAddBusy(false);
                    }
                  }}
                  action={
                    <TrashButton
                      label={words.giveUp}
                      disabled={addBusy || added !== undefined}
                      onClick={cancel}
                    />
                  }
                />
              </div>
            ) : (
              !readOnly && (
                <Button
                  ref={addButton}
                  variant="ghost"
                  size="sm"
                  className="self-start"
                  disabled={removing !== undefined || disabled}
                  onClick={() => {
                    setAdding("");
                    setError(undefined);
                    focusTo.current = { to: "name" };
                  }}
                >
                  <Plus aria-hidden /> {words.add}
                </Button>
              )
            )}
          </>
        )}
        <FieldError className="text-xs">{error}</FieldError>
      </GroupBody>
    </section>
  );
}

/** The names a field can still take, in one list. */
const plainSuggestions = (free: readonly string[]): SuggestionGroup[] => [
  { value: "", items: free.map((name) => ({ value: name })) },
];

/**
 * The columns an insert can still give a value, those it must give first and marked, those the
 * database or Drizzle fills apart, last: its id, its date of creation.
 */
const insertSuggestions =
  (facts: Readonly<Record<string, ColumnFacts>>) =>
  (free: readonly string[]): SuggestionGroup[] => {
    const required = free.filter((name) => facts[name]?.required);
    const filled = free.filter((name) => facts[name]?.filled);
    const others = free.filter((name) => !facts[name]?.required && !facts[name]?.filled);
    return [
      {
        value: "",
        items: [
          ...required.map((name) => ({ value: name, hint: i18n.t("parts:insert.required") })),
          ...others.map((name) => ({ value: name })),
        ],
      },
      { value: i18n.t("parts:insert.filled"), items: filled.map((name) => ({ value: name })) },
    ];
  };

/**
 * Under the values of an insert: what the columns it does not give take. The ones it must give
 * and does not yet have a block of their own (`MissingColumns`).
 */
function InsertHint() {
  const { t } = useTranslation("parts");
  return <>{t("insert.others")}</>;
}

/**
 * What TypeScript proposes in the expression of a field, by its name: where the writer would
 * write the field under that name, or under a placeholder when the writer refuses it (a header
 * name HTTP would not take), so that its value is still completed. And the way to the value of a
 * field in the Code view, by its name.
 */
export const fieldsPlaced = (
  { completeAt, showAt }: ValuePlaces,
  part: PartAt,
  where: FieldsIn,
) => ({
  completeFor:
    completeAt &&
    ((name: string) =>
      completeAt(
        (value) => ({ kind: "field", ...part, in: where, name, value }),
        (value) => ({ kind: "field", ...part, in: where, name: ANY_FIELD, value }),
      )),
  showFor:
    showAt &&
    ((name: string) => showAt((value) => ({ kind: "field", ...part, in: where, name, value }))),
});

/**
 * Where an HTTP call goes (G30): another application of the project and a route of it, its
 * address given by each environment, or an address written whole, for a service outside. Two
 * modes, told by a switch: the routes of the other application are chosen in a list when the
 * index knows them, and the method comes with the route; the call of a service outside is never
 * checked. A call already written opens in its mode, and what it says is kept: a route that
 * the list no longer holds shows as written.
 */
function AddressValue({
  request,
  part,
  applications,
  disabled,
  onEdit,
  address,
  method,
}: {
  request: HttpRequest;
  part: PartAt;
  applications: readonly KnownApplication[];
  disabled: boolean;
  onEdit: MakeEdit;
  /** The field of an address written whole. */
  address: ReactNode;
  /** The field of the method: shown where no route gives it. */
  method: ReactNode;
}) {
  const { t } = useTranslation("parts");
  const { application, url } = request;
  const unset =
    !application && (!url || (url.kind === "fixed" && /^(https?:\/\/)?$/.test(String(url.fixed))));
  // Picked, a mode is kept until the code says another: a switch writes nothing by itself.
  const [picked, setPicked] = useState<"application" | "external">();
  // The path of a route to write by hand, chosen in the list of routes.
  const [byHand, setByHand] = useState(false);
  // With no other application, there is only an address to give.
  if (applications.length === 0 && !application) {
    return (
      <>
        {method}
        {address}
      </>
    );
  }
  const mode = application ? "application" : (picked ?? (unset ? "application" : "external"));
  const labelOf = (one: KnownApplication) =>
    one.framework ? `${one.name} · ${one.framework}` : one.name;
  const chosen = application && applications.find((one) => one.slug === application.slug);
  const routes = chosen?.routes ?? [];
  const known =
    application && request.method !== undefined && request.methodCode === undefined
      ? routeOfCall(routes, request.method, application.path)
      : undefined;
  // A list of routes for the application, else the path to write: no route read, or one asked.
  const listed = routes.length > 0 && request.methodCode === undefined && !byHand;
  const written =
    application && request.method
      ? `${request.method.toUpperCase()} ${application.path}`
      : undefined;
  const parameters = known && application ? (parametersOf(known.path, application.path) ?? []) : [];
  const writeRoute = (route: KnownRoute, values?: Record<string, string | undefined>) =>
    onEdit({
      kind: "request",
      ...part,
      method: route.method.toUpperCase(),
      application: {
        slug: application!.slug,
        path: pathOfRoute(route.path, values),
      },
    });
  return (
    <>
      <Segmented
        label={t("request.mode")}
        fill
        value={mode}
        disabled={disabled}
        options={[
          { value: "application", label: t("request.modeApplication") },
          { value: "external", label: t("request.modeExternal") },
        ]}
        onChange={(next) => {
          setPicked(next);
          // The code says nothing of the address of a mode not filled yet: it changes with the first choice.
          if (next === "external" && application) {
            void onEdit({ kind: "request", ...part, url: { fixed: "https://" } });
          }
        }}
      />
      {mode === "external" ? (
        <>
          {method}
          {address}
        </>
      ) : (
        <>
          {!(listed && application) && method}
          <div className="flex flex-col gap-1">
            <ChoiceSelect
              label={t("request.application")}
              value={application ? (chosen ? labelOf(chosen) : application.slug) : undefined}
              options={applications.map(labelOf)}
              disabled={disabled}
              rootClassName="w-full"
              className="w-full"
              onChoose={async (label) => {
                const next = applications.find((one) => labelOf(one) === label);
                if (!next) return undefined;
                setByHand(false);
                return onEdit({
                  kind: "request",
                  ...part,
                  application: { slug: next.slug, path: application?.path ?? "/" },
                });
              }}
            />
            {unset && (
              <p className="text-xs text-muted-foreground">{t("request.applicationRequired")}</p>
            )}
          </div>
          {application && listed && (
            <ChoiceSelect
              searchable
              label={t("request.route")}
              value={known ? routeLabel(known) : written}
              options={[...routes.map(routeLabel), t("request.routeByHand")]}
              disabled={disabled}
              rootClassName="w-full"
              className="w-full"
              onChoose={async (label) => {
                const route = routes.find((one) => routeLabel(one) === label);
                if (!route) {
                  setByHand(true);
                  return undefined;
                }
                return writeRoute(route);
              }}
            />
          )}
          {application &&
            known &&
            parameters.map(({ name, value }) => (
              <SettingField
                key={name}
                label={t("request.parameter", { name })}
                value={value ?? ""}
                mono
                disabled={disabled}
                onCommit={(next) =>
                  writeRoute(known, {
                    ...Object.fromEntries(parameters.map((one) => [one.name, one.value])),
                    [name]: next,
                  })
                }
              />
            ))}
          {application && !listed && (
            <SettingField
              label={t("request.path")}
              value={application.path}
              mono
              disabled={disabled}
              onCommit={(path) =>
                onEdit({ kind: "request", ...part, application: { slug: application.slug, path } })
              }
            />
          )}
        </>
      )}
    </>
  );
}

/** The method, the address, the headers and the body of an HTTP step. */
function RequestValues({
  request,
  part,
  names,
  inputFields,
  readOnly,
  disabled,
  places,
  applications = [],
  onEdit,
}: {
  applications?: readonly KnownApplication[] | undefined;
  request: HttpRequest;
  part: PartAt;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  readOnly: boolean;
  disabled: boolean;
  places: ValuePlaces;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  if (request.code !== undefined) {
    return (
      <p className="text-xs text-muted-foreground">
        <Trans
          t={t}
          i18nKey="request.inCode"
          values={{ code: request.code }}
          components={{ code: <code className="font-mono break-all" /> }}
        />
      </p>
    );
  }
  const set = (where: FieldsIn) => (name: string, value: ValueInput | undefined) =>
    onEdit({ kind: "field", ...part, in: where, name, value });
  const method = (
    <>
      {request.methodCode !== undefined ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">{t("request.method")}</span>
          <InCode code={request.methodCode} then={t("inCode.method")} />
        </div>
      ) : (
        // Picked in the list, written at once; a method written outside it shows as it is.
        <ChoiceSelect
          label={t("request.method")}
          value={request.method}
          options={METHODS}
          disabled={disabled}
          className="w-32"
          tone={(method) => cn("font-mono font-semibold", methodTone(method))}
          onChoose={(method) => onEdit({ kind: "request", ...part, method })}
        />
      )}
    </>
  );
  return (
    <div className="flex flex-col gap-4">
      <AddressValue
        method={method}
        request={request}
        part={part}
        applications={applications}
        disabled={disabled}
        onEdit={onEdit}
        address={
          <ValueEditor
            label={t("request.address")}
            value={request.url}
            names={names}
            inputFields={inputFields}
            disabled={disabled}
            {...placed(places, (url) => ({ kind: "request", ...part, url }))}
            onCommit={(url) => onEdit({ kind: "request", ...part, url })}
          />
        }
      />
      <FieldsOrJson
        label={t("request.headers")}
        written={request.headers}
        words={WHOLE_WORDS.headers}
        editor={{
          known: HEADERS,
          caseInsensitive: true,
          names,
          inputFields,
          readOnly,
          disabled,
          ...fieldsPlaced(places, part, "headers"),
          onSet: set("headers"),
        }}
        complete={places.completeAt?.((value) => ({
          kind: "whole",
          ...part,
          in: "headers",
          value,
        }))}
        onWrite={(value) => onEdit({ kind: "whole", ...part, in: "headers", value })}
      />
      <FieldsOrJson
        label={t("request.body")}
        written={request.body}
        words={WHOLE_WORDS.body}
        editor={{
          known: [],
          names,
          inputFields,
          readOnly,
          disabled,
          ...fieldsPlaced(places, part, "body"),
          onSet: set("body"),
        }}
        complete={places.completeAt?.((value) => ({ kind: "request", ...part, body: value }))}
        onWrite={(body) => onEdit({ kind: "request", ...part, body })}
      />
    </div>
  );
}

type Side = "fields" | "json";
const SIDES: { value: Side; label: string; icon: ReactNode }[] = [
  {
    value: "fields",
    get label() {
      return i18n.t("parts:whole.fields");
    },
    icon: <List aria-hidden />,
  },
  { value: "json", label: "JSON", icon: <Braces aria-hidden /> },
];

/** How a group of fields speaks of itself on its two sides. */
interface WholeWords {
  /** The name of the switch between its sides. */
  sides: string;
  /** On the fields side, when it is not written field by field. */
  notFields: string;
  /** What the JSON side takes. */
  takes: string;
  /** What an empty JSON side does. */
  empty: string;
}

const WHOLE_WORDS = {
  body: wordsOf(["sides", "notFields", "takes", "empty"], (word) =>
    i18n.t(`parts:whole.body.${word}`),
  ),
  headers: wordsOf(["sides", "notFields", "takes", "empty"], (word) =>
    i18n.t(`parts:whole.headers.${word}`),
  ),
  payload: wordsOf(["sides", "notFields", "takes", "empty"], (word) =>
    i18n.t(`parts:whole.payload.${word}`),
  ),
  match: wordsOf(["sides", "notFields", "takes", "empty"], (word) =>
    i18n.t(`parts:whole.match.${word}`),
  ),
  returned: wordsOf(["sides", "notFields", "takes", "empty"], (word) =>
    i18n.t(`parts:whole.returned.${word}`),
  ),
} satisfies Record<string, WholeWords>;

/** A group of fields as the reader gives it: field by field, in code, or as one value. */
type Written = Fields | { value: Value } | undefined;

/**
 * Code read at its place in a file, its lines after the first brought to the left edge as the
 * first is: `{` at the end of `body: {`, then its properties at the indentation of the file.
 */
function atLeftEdge(code: string) {
  const lines = code.split("\n");
  const indents = lines
    .slice(1)
    .filter((line) => line.trim() !== "")
    .map((line) => /^[ \t]*/.exec(line)![0].length);
  const cut = indents.length === 0 ? 0 : Math.min(...indents);
  return [lines[0], ...lines.slice(1).map((line) => line.slice(Math.min(cut, line.length)))].join(
    "\n",
  );
}

/** A group as its « JSON » side shows it: an object of fields one per line, or its code. */
function wholeText(written: Written) {
  if (written === undefined) return "";
  if ("value" in written) return atLeftEdge(written.value.code);
  if ("code" in written) return atLeftEdge(written.code);
  if (written.fields.length === 0) return "{}";
  const key = (name: string) => (PLAIN_NAME.test(name) ? name : JSON.stringify(name));
  const lines = written.fields.map(
    (field) => `  ${key(field.name)}: ${atLeftEdge(field.value.code).replaceAll("\n", "\n  ")},`,
  );
  return `{\n${lines.join("\n")}\n}`;
}

/**
 * A group of fields on two sides (V2-organigramme, « Champs | JSON »): its fields one by one, or
 * the whole of it as code, for what the fields cannot say, a nested object, a list, a reference.
 * It opens on the fields when it is written field by field, or has none yet.
 */
function FieldsOrJson({
  label,
  written,
  words,
  editor,
  complete,
  onWrite,
}: {
  label: string;
  written: Written;
  words: WholeWords;
  /** The fields side, as the editor of fields takes it. */
  editor: Omit<ComponentProps<typeof FieldsEditor>, "label" | "fields" | "switcher">;
  complete: Complete | undefined;
  /** Writes the whole group, or takes it off (`null`). */
  onWrite: (value: ValueInput | null) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const [side, setSide] = useState<Side>(() =>
    written === undefined || "fields" in written ? "fields" : "json",
  );
  const switcher = (
    <Segmented fill size="sm" label={words.sides} value={side} options={SIDES} onChange={setSide} />
  );
  if (side === "fields" && (written === undefined || "fields" in written)) {
    return <FieldsEditor {...editor} label={label} fields={written} switcher={switcher} />;
  }
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 id={`${id}-title`} className="text-xs font-medium text-muted-foreground">
          {label}
        </h3>
      </div>
      {switcher}
      {side === "fields" ? (
        <p className="text-xs text-muted-foreground">{words.notFields}</p>
      ) : (
        <WholeCode
          label={t("whole.asJson", { name: label })}
          written={written}
          words={words}
          disabled={editor.disabled}
          complete={complete}
          onWrite={onWrite}
        />
      )}
    </section>
  );
}

/**
 * The « JSON » side of a group: the whole of it as code, in the colours of the editor, written in
 * its place when it changes. Entrée starts a line; Ctrl Entrée writes, as leaving the field does;
 * Échap puts the code back, then closes the drawer. Emptied, it is taken off. The field is the
 * drawer's own, without the folding of the mockup: the drawer does not pull CodeMirror in.
 */
function WholeCode({
  label,
  written,
  words,
  disabled,
  complete,
  onWrite,
}: {
  label: string;
  written: Written;
  words: WholeWords;
  disabled: boolean;
  complete: Complete | undefined;
  onWrite: (value: ValueInput | null) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const current = wholeText(written);
  const [draft, setDraft] = useState(current);
  const { error, setError, commit, putBack, fieldProps } = useCommit<ValueInput | null>({
    current,
    disabled,
    onCommit: onWrite,
    onSync: (reading, typedSince) =>
      setDraft((now) => (reading && typedSince(now) ? now : current)),
  });
  const field = fieldProps(id, !disabled);
  // The key of a write is the code itself, as `current` is.
  const write = () => commit(draft.trim() === "" ? null : { expression: draft }, draft);
  return (
    <div data-invalid={error ? true : undefined} className="flex flex-col gap-1">
      <ExpressionField
        {...field}
        id={id}
        label={label}
        aria-label={label}
        value={draft}
        complete={complete}
        readOnly={disabled || field.readOnly}
        onValue={(next) => {
          setDraft(next);
          setError(undefined);
        }}
        onBlur={write}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            write();
          } else if (event.key === "Escape" && draft !== current) {
            // The first Échap puts the code back; the next closes the drawer.
            event.preventDefault();
            event.stopPropagation();
            putBack();
          }
        }}
      />
      {!disabled && (
        <FieldDescription id={`${id}-hint`} className="text-xs">
          {t("whole.hint", { takes: words.takes, empty: words.empty })}
        </FieldDescription>
      )}
      <FieldError id={`${id}-error`} className="text-xs">
        {error}
      </FieldError>
    </div>
  );
}

/** A parameter written as a plain name: `orderId`, not `{ id, total }`. */
const PLAIN_NAME = /^[A-Za-z_$][\w$]*$/;

/** An input under the name of its parameter, or its place when it has none to show. */
function inputLabel(input: StepInput, index: number) {
  return input.name !== undefined && PLAIN_NAME.test(input.name)
    ? input.name
    : i18n.t("parts:inputs.numbered", { number: index + 1 });
}

/** The parameter as the method writes it, when its label does not say it: its type, its pattern. */
function inputHint(input: StepInput): ReactNode {
  if (input.name !== undefined && !PLAIN_NAME.test(input.name)) {
    const written = input.type === undefined ? input.name : `${input.name}: ${input.type}`;
    return (
      <Trans
        ns="parts"
        i18nKey="inputs.parameter"
        values={{ written }}
        components={{ code: <code className="font-mono" /> }}
      />
    );
  }
  return input.type === undefined ? undefined : (
    <Trans
      ns="parts"
      i18nKey="inputs.type"
      components={{ type: <TypeBadge type={input.type} /> }}
    />
  );
}

/**
 * What the call of a step written as a method gives it, input by input, under the parameters of
 * its method, each with the control of its type when it is written as one (P15). A function's
 * are in its own file: named when the index knows them, by their place else.
 */
/** Scrolls by what `added` takes, when it came in above the focused field of its panel. */
function keepInPlace(added: HTMLElement | null) {
  const next = added?.nextElementSibling;
  const focused = document.activeElement;
  if (!added || !next || !focused) return;
  if (!(added.compareDocumentPosition(focused) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
  let panel = added.parentElement;
  while (panel && !/auto|scroll/.test(getComputedStyle(panel).overflowY)) {
    panel = panel.parentElement;
  }
  if (!panel?.contains(focused)) return;
  panel.scrollTop += next.getBoundingClientRect().top - added.getBoundingClientRect().top;
}

function CallInputs({
  inputs,
  ofFunction,
  part,
  names,
  inputFields,
  disabled,
  places,
  onEdit,
}: {
  inputs: StepInputs;
  /** A function the class injects: the names of its parameters come from the index, if at all. */
  ofFunction: boolean;
  part: PartAt;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  disabled: boolean;
  places: ValuePlaces;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const [open, toggle] = useGroupOpen("inputs");
  const section = useRef<HTMLElement>(null);
  // The group appears above the field being filled, once its value reads a name the step is not
  // given yet: the panel scrolls by as much, so that the field stays where it is (C8).
  useLayoutEffect(() => keepInPlace(section.current), []);
  return (
    <section ref={section} aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <GroupHeading id={id} open={open} onToggle={toggle}>
        {t("inputs.title")}
      </GroupHeading>
      <GroupBody id={id} open={open}>
        {"code" in inputs ? (
          <InCode code={inputs.code} then={t("inCode.them")} />
        ) : (
          <>
            {ofFunction && inputs.values.every((input) => input.name === undefined) && (
              <p className="-mt-1 text-xs text-muted-foreground">{t("inputs.byPlace")}</p>
            )}
            {inputs.values.map((input, index) => (
              <div key={index} data-input={index} className="rounded-md border p-2">
                {/*
                 * Its control follows the type of its parameter (P15), which can come after its
                 * value: a function's, once the index of the project is read.
                 */}
                <ValueEditor
                  key={input.type ?? ""}
                  label={inputLabel(input, index)}
                  value={input.value}
                  expected={parameterValueType(input.type)}
                  names={names}
                  inputFields={inputFields}
                  hint={inputHint(input)}
                  disabled={disabled}
                  {...placed(places, (value) => ({ kind: "argument", ...part, index, value }))}
                  onCommit={(value) => onEdit({ kind: "argument", ...part, index, value })}
                />
              </div>
            ))}
          </>
        )}
      </GroupBody>
    </section>
  );
}

/** A value given back to the writer as the code says it: a condition whose column changes. */
const inputOfValue = (value: Value): ValueInput =>
  value.kind === "reference"
    ? { reference: value.code }
    : value.kind === "fixed"
      ? { fixed: value.fixed }
      : { expression: value.code };

/** A condition given back to the writer as the code says it. */
const inputOfCondition = ({ column, operator, value }: DbCondition): DbConditionInput => ({
  column,
  operator,
  ...(value && { value: inputOfValue(value) }),
});

const OPERATORS = Object.keys(DB_SYMBOLS) as DbOperator[];
/** Each comparison as it reads, and the comparison of what is read, in the language shown. */
const symbols = () => OPERATORS.map((operator) => DB_SYMBOLS[operator]);
const operatorOf = (symbol: string) =>
  OPERATORS.find((operator) => DB_SYMBOLS[operator] === symbol);
/** « Est vide », « n'est pas vide »: no value to give. */
const NO_VALUE = new Set<DbOperator>(["isNull", "isNotNull"]);
/**
 * The comparisons whose value is one of its column (P15): not « contient », whose value is the
 * text it looks for, nor « est dans », a list.
 */
const OF_THE_COLUMN = new Set<DbOperator>(["eq", "ne", "gt", "gte", "lt", "lte"]);
/** What a comparison asks of its value, under its field. */
const VALUE_HINTS: Partial<Record<DbOperator, string>> = {
  get ilike() {
    return i18n.t("parts:comparisonHints.ilike");
  },
};
/** The control of a value: another one starts afresh. */
const keyOfControl = (expected: ValueType | undefined, list: ListOf | undefined) =>
  list === undefined
    ? (startOf(expected) ?? "")
    : `list:${typeof list === "string" ? list : list.values.join()}`;
/** `["paid"]`, `[orderId]`: a list of one string, number or name, which a comparison takes out. */
const ONE_IN_A_LIST =
  /^\[\s*("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*)\s*\]$/;

/**
 * The value a condition keeps when its comparison changes: put in a list for « est dans », taken
 * out of a list of one for another, as it is else.
 */
function valueAcross(from: DbOperator, to: DbOperator, value: ValueInput): ValueInput {
  const code =
    "reference" in value
      ? value.reference
      : "fixed" in value
        ? JSON.stringify(value.fixed)
        : value.expression;
  if (to === "inArray" && from !== "inArray") return { expression: `[${code}]` };
  const one = from === "inArray" && to !== "inArray" ? ONE_IN_A_LIST.exec(code)?.[1] : undefined;
  return one === undefined ? value : { expression: one };
}

/** « et », « ou »: how the conditions of a level hold together, as the drawer offers it. */
const CONNECTIVES = ["and", "or"] as const satisfies DbConnective[];
const connectiveOf = (word: string) =>
  CONNECTIVES.find((connective) => DB_CONNECTIVES[connective] === word);
const OTHER: Record<DbConnective, DbConnective> = { and: "or", or: "and" };

/** A condition on its way: its column and its comparison, then its value, written with it. */
interface Adding {
  column: string;
  operator: DbOperator;
  /** The group it goes in, by the places of the groups from the `where` down; none: the `where`. */
  into?: number[];
  /** It starts a group of its own, at the end of that level, instead of joining its conditions. */
  newGroup?: boolean;
}

/**
 * The conditions of a read, an update or a delete (« Où »): each a column of its table, a
 * comparison and a value, none for « est vide » and « n'est pas vide ». Those of a level are all
 * joined by « et » or all by « ou », as one `and(…)` or `or(…)` of Drizzle holds them, chosen once
 * at the top of the level; a group, in parentheses, has its own, and groups nest to
 * `MAX_GROUP_DEPTH` (#517). A condition or a group is dragged by its grip to another place, in
 * another group or out of it. A new condition is given its column and its
 * comparison, then its value, and written then; so is a condition « est vide » given a comparison
 * with a value. An update and a delete keep their last one: without it, they would change or
 * delete every row.
 */
function WhereEditor({
  where,
  operation,
  columns,
  columnType,
  part,
  names,
  inputFields,
  readOnly,
  disabled,
  places,
  onEdit,
}: {
  where: NonNullable<DbOperation["where"]>;
  operation: DbOperation["operation"];
  columns: readonly string[];
  /** What a value of a column is, by its name, when the index reads it. */
  columnType?: ((column: string) => ValueType | undefined) | undefined;
  part: PartAt;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  readOnly: boolean;
  disabled: boolean;
  places: ValuePlaces;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation(["parts", "common"]);
  const id = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  // Once a condition is written or taken off, the focus goes back to the button, not to the page.
  const refocus = useRef(false);
  const [adding, setAdding] = useState<Adding>();
  // A condition with no value given a comparison that takes one: written once its value is.
  const [choosing, setChoosing] = useState<{
    index: number;
    path: number[];
    operator: DbOperator;
  }>();
  // What is dragged, by its place; and the place it would drop to, as « level:index ».
  const [dragged, setDragged] = useState<number[]>();
  const [over, setOver] = useState<string>();
  const press = usePressToDrag();
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string>();
  const items = "conditions" in where ? where.conditions : [];
  const root: Level = "conditions" in where ? where : { connective: "and", conditions: [] };
  const count = flatConditions(items).length;
  // The number of conditions before one was added, until the code is read again with it: its
  // form stays until then, or the condition would vanish from the drawer and come back.
  const [added, setAdded] = useState<number>();
  if (added !== undefined && ("code" in where || count !== added)) {
    setAdded(undefined);
    setAdding(undefined);
  }
  const { waiting, moving, send } = useReadAfterEdit(items, onEdit);
  // What names a place waits for any edit to be read; a field, only for one that moves the places:
  // disabled, it loses the focus, and « est dans » closed its list on each value picked.
  const held = writing || added !== undefined || waiting;
  const busy = writing || added !== undefined || moving;
  // An update's only condition, or the only one of its only group, stays: the writer refuses it.
  // So does a delete's.
  const writes = operation === "update" || operation === "delete";
  const lastOne = writes && count === 1;
  const [first] = items;
  // The condition a delete added from the menu starts with: « id est dans [] », which no row holds.
  const holdsNoRow =
    operation === "delete" &&
    items.length === 1 &&
    first !== undefined &&
    !("connective" in first) &&
    first.operator === "inArray" &&
    first.value?.code.replaceAll(/\s/g, "") === "[]";
  useLayoutEffect(() => {
    if (!refocus.current || !addButton.current) return;
    refocus.current = false;
    if (document.activeElement === null || document.activeElement === document.body) {
      addButton.current.focus();
    }
  });
  /** Where a condition goes: at the end of its level, or first in a group of its own there. */
  const placeOf = ({ into = [], newGroup }: Adding) => ({
    ...(into.length === 0 ? {} : { path: into }),
    ...(newGroup ? { newGroup: true } : {}),
    index: newGroup ? 0 : (levelAt(root, into)?.conditions.length ?? 0),
  });
  // One edit of the conditions at a time, in the order they are asked. A change of one writes it
  // whole, from what it is by then: started from what the drawer shows, it would undo the change
  // before it, whose code is not read again yet.
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = (make: () => Promise<string | undefined>) => {
    const made = turn.current.then(make);
    turn.current = made.catch(() => undefined);
    return made;
  };
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
  });
  const written = useRef({ read: items, conditions: new Map<string, DbConditionInput>() });
  /** The conditions written since the code was last read, by their place. */
  const unread = () => {
    if (written.current.read !== latest.current) {
      written.current = { read: latest.current, conditions: new Map() };
    }
    return written.current.conditions;
  };
  const edit = (index: number, condition: DbConditionInput | undefined, path: number[] = []) =>
    send({
      kind: "where",
      ...part,
      ...(path.length === 0 ? {} : { path }),
      index,
      condition,
    });
  /** Changes a condition, from what the code holds of it when its turn comes. */
  const change = (
    shown: DbCondition,
    index: number,
    path: number[],
    next: (now: DbConditionInput) => DbConditionInput | undefined,
  ) =>
    inTurn(async () => {
      const place = `${path.join(".")}:${index}`;
      const level = levelAt({ connective: "and", conditions: latest.current }, path);
      const read = level?.conditions[index];
      const condition = next(
        unread().get(place) ?? inputOfCondition(read && !("conditions" in read) ? read : shown),
      );
      if (!condition) return undefined;
      const why = await edit(index, condition, path);
      if (why === undefined) unread().set(place, condition);
      return why;
    });
  const link = (next: DbConnective, path: number[]) =>
    inTurn(() =>
      send({
        kind: "connective",
        ...part,
        ...(path.length === 0 ? {} : { path }),
        connective: next,
      }),
    );
  const takeOff = async (index: number, path: number[] = []) => {
    // The places of the conditions after it change: one on its way would be another's.
    setChoosing(undefined);
    setWriting(true);
    setError(undefined);
    try {
      const why = await inTurn(() => edit(index, undefined, path));
      setError(why);
      if (why === undefined) refocus.current = true;
    } catch (failure) {
      console.error(failure);
      setError(writeFailed());
    } finally {
      setWriting(false);
    }
  };
  const start = (into: number[] = [], newGroup = false) => {
    setChoosing(undefined);
    setAdding({
      column: columns[0] ?? "",
      operator: "eq",
      ...(into.length === 0 ? {} : { into }),
      ...(newGroup ? { newGroup } : {}),
    });
    setError(undefined);
  };
  /** Writes the conditions with the dragged item at its new place, as the drop says. */
  const drop = async (to: number[], index: number) => {
    const from = dragged;
    setDragged(undefined);
    setOver(undefined);
    if (!from) return;
    const layout = moved(root, from, to, index);
    if (!layout) return;
    setWriting(true);
    setError(undefined);
    setChoosing(undefined);
    try {
      setError(await inTurn(() => send({ kind: "arrange", ...part, layout })));
    } catch (failure) {
      console.error(failure);
      setError(writeFailed());
    } finally {
      setWriting(false);
    }
  };
  const joiner = (level: Level, path: number[]) => (
    <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
      <span aria-hidden>{t("filter.connective")}</span>
      <ChoiceSelect
        label={t("filter.connective")}
        hideLabel
        compact
        value={DB_CONNECTIVES[level.connective]}
        options={CONNECTIVES.map((connective) => DB_CONNECTIVES[connective])}
        disabled={disabled || busy}
        className="w-20"
        title={t("filter.linkHint")}
        onChoose={(word) => link(connectiveOf(word) ?? level.connective, path)}
      />
    </div>
  );
  /** The grip a condition or a group is dragged by; the item it belongs to follows the pointer. */
  const grip = (here: number[]) =>
    !readOnly && (
      <span
        draggable={!(disabled || held)}
        aria-label={t("filter.drag")}
        className="mt-1.5 inline-flex shrink-0 cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
        onPointerDown={press.onPointerDown}
        onDragStart={(event) => {
          event.stopPropagation();
          // A click that slips is no drag: it starts after a short press (interface guide).
          if (!press.allows(event)) return;
          event.dataTransfer.effectAllowed = "move";
          const item = event.currentTarget.closest("[data-where-item]");
          if (item) event.dataTransfer.setDragImage(item, 12, 12);
          setDragged(here);
        }}
        onDragEnd={() => {
          setDragged(undefined);
          setOver(undefined);
        }}
      >
        <GripVertical aria-hidden className="size-4" />
      </span>
    );
  /**
   * What a place of the conditions does with a dragged item over it: an item takes it before or
   * after itself, by the half the pointer is over; the body of a group, at its end.
   */
  const target = (to: number[], index: (half: "before" | "after") => number) => ({
    onDragOver: (event: DragEvent) => {
      if (!dragged) return;
      const box = event.currentTarget.getBoundingClientRect();
      const at = index(event.clientY < box.top + box.height / 2 ? "before" : "after");
      event.stopPropagation();
      if (!moved(root, dragged, to, at)) {
        setOver(undefined);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setOver(`${to.join(".")}:${at}`);
    },
    onDrop: (event: DragEvent) => {
      if (!dragged) return;
      const box = event.currentTarget.getBoundingClientRect();
      const at = index(event.clientY < box.top + box.height / 2 ? "before" : "after");
      event.preventDefault();
      event.stopPropagation();
      void drop(to, at);
    },
  });
  /** The place an item takes among those of its level, by the half it is dropped on. */
  const itemTarget = (path: number[], index: number) =>
    target(path, (half) => (half === "before" ? index : index + 1));
  /** The line that says where the dragged item would land: above this item, or below the last. */
  const marks = (path: number[], index: number) => {
    const last = (levelAt(root, path)?.conditions.length ?? 0) - 1;
    const line = (key: string, edge: string) =>
      over === `${path.join(".")}:${key}` && (
        <span
          aria-hidden
          data-where-line
          className={cn("pointer-events-none absolute inset-x-0 h-0.5 rounded bg-primary", edge)}
        />
      );
    return (
      <>
        {line(String(index), "-top-1.5")}
        {index === last && line(String(index + 1), "-bottom-1.5")}
      </>
    );
  };
  const conditionRow = (
    condition: DbCondition,
    index: number,
    path: number[],
    removable: boolean,
  ) => {
    const { column } = condition;
    const here =
      choosing?.index === index && samePath(choosing.path, path) ? choosing.operator : undefined;
    const operator = here ?? condition.operator;
    const symbol = DB_SYMBOLS[operator];
    const expected = OF_THE_COLUMN.has(operator) ? columnType?.(column) : undefined;
    const list = operator === "inArray" ? listOfColumn(columnType?.(column)) : undefined;
    /** Another comparison: with no value, or the value kept; « est vide » waits for one. */
    const compare = (next: DbOperator) =>
      change(condition, index, path, (now) => {
        setChoosing(undefined);
        if (next === now.operator) return undefined;
        if (NO_VALUE.has(next)) return { column: now.column, operator: next };
        if (!now.value) {
          setChoosing({ index, operator: next, path });
          return undefined;
        }
        return { ...now, operator: next, value: valueAcross(now.operator, next, now.value) };
      });
    return (
      <div
        data-condition={index}
        data-where-item
        className="relative flex flex-col gap-2 rounded-md border p-2"
        {...itemTarget(path, index)}
      >
        {marks(path, index)}
        {/* The grip sits on the first line only: what is under it keeps the left edge of the row. */}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-start gap-2">
            {grip([...path, index])}
            <ChoiceSelect
              searchable
              label={t("column")}
              hideLabel
              value={column}
              options={columns}
              disabled={disabled || busy}
              // The column takes the room the comparison and the trash can leave.
              rootClassName="min-w-0 flex-1"
              className="w-full"
              onChoose={(next) =>
                change(condition, index, path, (now) => ({ ...now, column: next }))
              }
            />
            <ChoiceSelect
              label={t("comparison")}
              hideLabel
              value={symbol}
              options={symbols()}
              disabled={disabled || busy}
              rootClassName="shrink-0"
              className="w-28"
              onChoose={(next) => compare(operatorOf(next) ?? condition.operator)}
            />
            {!readOnly && removable && (
              <RemoveButton
                label={t("filter.remove", { column })}
                disabled={disabled || held}
                onClick={() => void takeOff(index, path)}
              />
            )}
          </div>
          {!NO_VALUE.has(operator) && (
            <ValueEditor
              // Another column, another control: a yes or no, a list, a moment.
              key={keyOfControl(expected, list)}
              label={`${column} ${symbol}`}
              value={here ? undefined : condition.value}
              expected={expected}
              list={list}
              names={names}
              inputFields={inputFields}
              hint={VALUE_HINTS[operator]}
              disabled={disabled || busy}
              {...placed(places, (typed) => ({
                kind: "where",
                ...part,
                ...(path.length === 0 ? {} : { path }),
                index,
                condition: { column, operator, value: typed },
              }))}
              onCommit={async (typed) => {
                const why = await change(condition, index, path, (now) => {
                  // Typed for the comparison shown; another chosen just before takes it as its own.
                  const to = here || NO_VALUE.has(now.operator) ? operator : now.operator;
                  return {
                    column: now.column,
                    operator: to,
                    value: valueAcross(operator, to, typed),
                  };
                });
                if (why === undefined && here) setChoosing(undefined);
                return why;
              }}
            />
          )}
        </div>
      </div>
    );
  };
  const addForm = (state: Adding) => {
    const place = placeOf(state);
    const expected = OF_THE_COLUMN.has(state.operator)
      ? columnType?.(state.column.trim())
      : undefined;
    const list =
      state.operator === "inArray" ? listOfColumn(columnType?.(state.column.trim())) : undefined;
    // `at` is the condition as chosen by the change that writes it, before the state shows it.
    const condition = (typed?: ValueInput, at: Adding = state): DbConditionInput => ({
      column: at.column.trim(),
      operator: at.operator,
      ...(typed === undefined ? {} : { value: typed }),
    });
    /** Writes the condition, with its value or none; says why it could not be. */
    const write = async (typed?: ValueInput, at: Adding = state) => {
      if (at.column.trim() === "") return t("chooseColumn");
      setWriting(true);
      try {
        const why = await inTurn(() =>
          onEdit({ kind: "where", ...part, ...place, condition: condition(typed, at) }),
        );
        if (why === undefined) {
          setAdded(count);
          refocus.current = true;
        }
        return why;
      } finally {
        setWriting(false);
      }
    };
    const writeNoValue = async (at: Adding) => {
      setError(undefined);
      try {
        setError(await write(undefined, at));
      } catch (failure) {
        console.error(failure);
        setError(writeFailed());
      }
    };
    return (
      <div className="flex flex-col gap-2 rounded-md border border-dashed p-2">
        {state.newGroup && (
          <p className="text-xs text-muted-foreground">
            {t("filter.newGroup", {
              word: DB_CONNECTIVES[OTHER[levelAt(root, state.into ?? [])?.connective ?? "and"]],
            })}
          </p>
        )}
        <div className="flex items-center gap-2">
          {columns.length > 0 ? (
            <Combobox
              aria-label={t("column")}
              value={state.column}
              mono
              disabled={disabled || busy}
              // The column takes the room the comparison and the trash leave, as in a written one.
              wrapperClassName="min-w-0 flex-1"
              options={columns.map((column) => ({ value: column }))}
              onValueChange={(column) => {
                const next = { ...state, column };
                setAdding(next);
                // Another column for a whole condition writes it too, or tries it again.
                if (NO_VALUE.has(next.operator)) void writeNoValue(next);
              }}
            />
          ) : (
            <Input
              aria-label={t("column")}
              placeholder={t("column")}
              value={state.column}
              readOnly={busy}
              disabled={disabled}
              className="min-w-0 flex-1 font-mono"
              onChange={(event) => setAdding({ ...state, column: event.target.value })}
              // A column typed after a comparison with no value makes the condition whole: written
              // when the field is left, or on Enter, not at each letter.
              // While the condition is written, and until its code is read again, the field stays
              // with the focus: another Enter or leaving it would write it twice.
              onBlur={() => {
                if (busy) return;
                if (NO_VALUE.has(state.operator) && state.column.trim() !== "") {
                  void writeNoValue(state);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && NO_VALUE.has(state.operator)) {
                  event.preventDefault();
                  if (busy) return;
                  void writeNoValue(state);
                }
              }}
            />
          )}
          <Select
            aria-label={t("comparison")}
            value={DB_SYMBOLS[state.operator]}
            disabled={disabled || busy}
            wrapperClassName="w-28 shrink-0"
            onChange={(event) => {
              const operator = operatorOf(event.target.value) ?? state.operator;
              setAdding({ ...state, operator });
              // A comparison with no value to give is a whole condition: written at once, with no
              // button to confirm it (feedback p. 13).
              if (NO_VALUE.has(operator)) void writeNoValue({ ...state, operator });
            }}
          >
            {symbols().map((symbol) => (
              <option key={symbol}>{symbol}</option>
            ))}
          </Select>
          <RemoveButton
            label={t("filter.giveUp")}
            disabled={busy}
            onClick={() => {
              setAdding(undefined);
              refocus.current = true;
            }}
          />
        </div>
        {!NO_VALUE.has(state.operator) && (
          <ValueEditor
            // It opens on the control of the column chosen, whatever was typed for another.
            key={keyOfControl(expected, list)}
            label={`${state.column.trim() || t("column")} ${DB_SYMBOLS[state.operator]}`}
            value={undefined}
            expected={expected}
            list={list}
            names={names}
            inputFields={inputFields}
            hint={VALUE_HINTS[state.operator]}
            disabled={disabled || busy}
            complete={places.completeAt?.((typed) => ({
              kind: "where",
              ...part,
              ...place,
              condition: condition(typed),
            }))}
            onCommit={(typed) => write(typed)}
          />
        )}
      </div>
    );
  };
  // A border per level of group, so that a group in a group reads as one.
  const BORDERS = ["border-sky-500/60", "border-amber-500/60", "border-emerald-500/60"];
  const groupView = (group: DbConditionGroup, here: number[]) => (
    <div
      role="group"
      aria-label={t("filter.group")}
      data-where-item
      data-where-group
      className={cn(
        "relative flex flex-col gap-2 rounded-md border-2 p-2",
        BORDERS[(here.length - 1) % BORDERS.length],
      )}
      // Over its body, a dragged item goes last in it; over its top line, before or after it.
      {...target(here, () => group.conditions.length)}
    >
      {marks(here.slice(0, -1), here.at(-1) as number)}
      <div
        className="flex items-center gap-2"
        {...target(here.slice(0, -1), () => here.at(-1) as number)}
      >
        {grip(here)}
        {/* Above its conditions, one switch for them all (« et » or « ou »). */}
        <span className="mr-auto">{joiner(group, here)}</span>
        {!readOnly && !(writes && flatConditions(group.conditions).length === count) && (
          <RemoveButton
            label={t("filter.removeGroup")}
            disabled={disabled || held}
            onClick={() => void takeOff(here.at(-1) as number, here.slice(0, -1))}
          />
        )}
      </div>
      {levelView(group, here)}
    </div>
  );
  /** The conditions and groups of a level, then what adds to it. */
  const levelView = (level: Level, path: number[]): ReactNode => {
    const adder = adding && samePath(adding.into, path) ? adding : undefined;
    return (
      <div className="flex flex-col gap-2">
        {level.conditions.map((item, index) => {
          const here = [...path, index];
          return (
            <Fragment key={index}>
              {"connective" in item
                ? groupView(item, here)
                : conditionRow(item, index, path, !lastOne)}
            </Fragment>
          );
        })}
        {adder
          ? addForm(adder)
          : canAdd && (
              <div className="flex flex-wrap gap-1">
                <Button
                  ref={path.length === 0 ? addButton : undefined}
                  variant="ghost"
                  size="sm"
                  disabled={disabled || held}
                  onClick={() => start(path)}
                >
                  <Plus aria-hidden /> {t("filter.add")}
                </Button>
                {level.conditions.length > 0 && path.length < MAX_GROUP_DEPTH && (
                  <Button
                    variant="ghost"
                    size="sm"
                    title={t("filter.groupHint", { word: DB_CONNECTIVES[OTHER[level.connective]] })}
                    disabled={disabled || held}
                    onClick={() => start(path, true)}
                  >
                    <Plus aria-hidden /> {t("filter.addGroup")}
                  </Button>
                )}
              </div>
            )}
      </div>
    );
  };
  // One condition on its way at a time: the buttons to add come back once it is written.
  const canAdd = !readOnly && adding === undefined;
  const [open, toggle] = useGroupOpen("filter");
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2">
      <GroupHeading id={id} open={open} onToggle={toggle}>
        {t("filter.title")}
      </GroupHeading>
      <GroupBody id={id} open={open}>
        <p className="-mt-1 text-xs text-muted-foreground">
          {writes
            ? t(operation === "delete" ? "filter.deletes" : "filter.updates")
            : operation === "list"
              ? t("filter.list")
              : operation === "count"
                ? t("filter.count")
                : operation === "sum"
                  ? t("filter.sum")
                  : t("filter.read")}
        </p>
        {/* An update added from the menu starts so: it changes no row before a column is given. */}
        {writes && items.length === 0 && "conditions" in where && (
          <p className="flex items-start gap-1.5 text-xs text-status-waiting">
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            {operation === "delete" ? t("filter.deletesAll") : t("filter.updatesAll")}
          </p>
        )}
        {holdsNoRow && first && !("connective" in first) && (
          <p className="text-xs text-muted-foreground">
            {t("filter.holdsNoRow", { column: first.column })}
          </p>
        )}
        {"code" in where ? (
          <InCode code={where.code} then={t("inCode.them")} />
        ) : (
          <>
            {/* One « et » or « ou » at the top of the level, as one `and(…)` or `or(…)` holds it. */}
            {items.length > 1 && <div>{joiner(root, [])}</div>}
            <div className="flex flex-col gap-2" {...target([], () => root.conditions.length)}>
              {levelView(root, [])}
            </div>
          </>
        )}
        <FieldError className="text-xs">{error}</FieldError>
      </GroupBody>
    </section>
  );
}

/**
 * What a read, an update or a delete does when no row comes back: the run goes on, or fails with
 * a status and a message, as a Échouer does. Chosen, the failure starts with a status that says
 * it: 404 for a row not found, none to delete or none with the id to update, 409 for a row an
 * update could not change.
 */
function NoRowSettings({
  database,
  part,
  disabled,
  onEdit,
}: {
  database: DbOperation;
  part: PartAt;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const { noRow, operation } = database;
  // What the client of a route reads: the engine's own message is in English and says nothing of
  // the row (test of 2026-12-13, J20). Changed in « Message » below.
  const table = tableOfStep(database);
  const { label, go, status, message } =
    operation === "update"
      ? {
          label: t("noRow.update"),
          go: t("noRow.goOn"),
          // Sought by its id alone, no row changed means the row is not there. With another
          // condition (a stock high enough, a state), it may be there and refuse the change.
          status: soughtById(database) ? 404 : 409,
          message: t("noRow.updateMessage", { table: tableInMessage(table) }),
        }
      : operation === "delete"
        ? {
            label: t("noRow.delete"),
            go: t("noRow.goOn"),
            status: 404,
            message: t("noRow.deleteMessage", { table: tableInMessage(table) }),
          }
        : {
            label: t("noRow.read"),
            go: operation === "list" ? t("noRow.goOnEmpty") : t("noRow.goOnWithout"),
            status: 404,
            message: t("noRow.readMessage", { table: tableInMessage(table) }),
          };
  return (
    <ParameterGroup group="noRow" title={t("groups.noRow")}>
      <SettingChoice
        label={label}
        value={noRow ? "fail" : "go"}
        options={[
          { value: "go", label: go },
          { value: "fail", label: t("kinds.fail") },
        ]}
        disabled={disabled}
        onChange={(next) =>
          onEdit({
            kind: "no-row",
            ...part,
            fail: next === "fail" ? { status, message } : undefined,
          })
        }
      />
      {noRow && (
        <>
          <SettingField
            label={t("fail.code")}
            value={noRow.status === undefined ? undefined : String(noRow.status)}
            asCode={noRow.asCode?.status}
            inputMode="numeric"
            hint={t("fail.statusHint")}
            disabled={disabled}
            onCommit={(next) =>
              onEdit({ kind: "no-row", ...part, fail: { status: integer(next) } })
            }
          />
          <SettingField
            label={t("fail.message")}
            value={noRow.message}
            asCode={noRow.asCode?.message}
            disabled={disabled}
            onCommit={(next) => onEdit({ kind: "no-row", ...part, fail: { message: next } })}
          />
        </>
      )}
    </ParameterGroup>
  );
}

/** The columns a read computes (#519): listed with their expression, added from a name and an expression. */
/** Two columns to begin with, or fewer if the table has no more. */
const starting = (columns: readonly string[]): Piece[] => [
  { kind: "column", value: columns[0] ?? "" },
  { kind: "column", value: columns[1] ?? columns[0] ?? "" },
];

function VirtualColumns({
  virtual,
  columns,
  part,
  locked,
  onEdit,
}: {
  virtual: NonNullable<DbOperation["virtual"]>;
  columns: readonly string[];
  part: PartAt;
  locked: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation(["parts", "common"]);
  const id = useId();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [expression, setExpression] = useState("");
  // The builder (#519): a kind, then the pieces and the operators between them; « Advanced » types
  // the expression.
  const [builder, setBuilder] = useState<BuilderMode>("concat");
  const [pieces, setPieces] = useState<Piece[]>(() => starting(columns));
  const [operators, setOperators] = useState<string[]>(["+"]);
  const [error, setError] = useState<string>();
  const [dateKind, setDateKind] = useState<DateKind>("year");
  const built =
    builder === "advanced"
      ? expression.trim()
      : builder === "date"
        ? builtDate(dateKind, pieces)
        : builtExpression(builder, pieces, operators);
  const add = async () => {
    if (built === undefined) return;
    const why = await onEdit({
      kind: "virtual-add",
      ...part,
      name: name.trim(),
      expression: built,
      columns,
    });
    setError(why);
    if (why === undefined) {
      setAdding(false);
      setName("");
      setExpression("");
      setPieces(starting(columns));
    }
  };
  const changeBuilder = (next: BuilderMode) => {
    setBuilder(next);
    // The pieces of one kind are not those of the other: a text is no number.
    setPieces((now) =>
      now.map((piece) => (piece.kind === "fixed" ? { kind: "fixed", value: "" } : piece)),
    );
  };
  const setPiece = (place: number, piece: Piece) =>
    setPieces((now) => now.map((each, at) => (at === place ? piece : each)));
  // Without the columns of the table the writer cannot check an expression: none to add.
  if (columns.length === 0 && virtual.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {virtual.length > 0 && (
        <ul aria-label={t("virtual.title")} className="flex flex-col gap-1">
          {virtual.map((each) => (
            <li
              key={each.name}
              className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-2 py-1 font-mono text-xs"
            >
              <span>
                {each.name} <span className="text-muted-foreground">= {each.expression}</span>
              </span>
              <WritersOnly>
                <RemoveButton
                  type="button"
                  label={t("virtual.remove", { name: each.name })}
                  disabled={locked}
                  onClick={() =>
                    void onEdit({ kind: "virtual-remove", ...part, name: each.name }).then(setError)
                  }
                />
              </WritersOnly>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <fieldset className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-name`} className="text-xs font-medium text-muted-foreground">
              {t("virtual.name")}
            </label>
            <Input
              id={`${id}-name`}
              value={name}
              className="font-mono"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-kind`} className="text-xs font-medium text-muted-foreground">
              {t("virtual.kind")}
            </label>
            <Select
              id={`${id}-kind`}
              value={builder}
              wrapperClassName="w-full"
              onChange={(event) => changeBuilder(event.target.value as BuilderMode)}
            >
              <option value="concat">{t("virtual.kinds.concat")}</option>
              <option value="calc">{t("virtual.kinds.calc")}</option>
              <option value="date">{t("virtual.kinds.date")}</option>
              <option value="advanced">{t("virtual.kinds.advanced")}</option>
            </Select>
          </div>
          {builder === "advanced" ? (
            <>
              <label htmlFor={`${id}-expression`} className="text-xs text-muted-foreground">
                {t("virtual.expression")}
              </label>
              <Input
                id={`${id}-expression`}
                value={expression}
                className="font-mono"
                placeholder="first_name || ' ' || last_name"
                onChange={(event) => setExpression(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t("virtual.hint")}</p>
            </>
          ) : builder === "date" ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Select
                aria-label={t("virtual.dateKind")}
                value={dateKind}
                onChange={(event) => {
                  const next = event.target.value as DateKind;
                  setDateKind(next);
                  // What the second piece is depends on the kind: a date, or a number of days.
                  setPieces((now) => [
                    now[0] ?? { kind: "column", value: columns[0] ?? "" },
                    DATE_KINDS[next] === "number"
                      ? { kind: "fixed", value: "" }
                      : { kind: "column", value: columns[1] ?? columns[0] ?? "" },
                  ]);
                }}
              >
                {(Object.keys(DATE_KINDS) as DateKind[]).map((each) => (
                  <option key={each} value={each}>
                    {t(`virtual.dates.${each}`)}
                  </option>
                ))}
              </Select>
              <Select
                aria-label={t("virtual.dateOf")}
                value={pieces[0]?.value ?? ""}
                onChange={(event) => setPiece(0, { kind: "column", value: event.target.value })}
              >
                {columns.map((column) => (
                  <option key={column} value={column}>
                    {column}
                  </option>
                ))}
              </Select>
              {DATE_KINDS[dateKind] === "column" && (
                <Combobox
                  aria-label={t("virtual.dateTo")}
                  value={pieces[1]?.value ?? ""}
                  mono
                  options={columns.map((column) => ({ value: column }))}
                  onValueChange={(column) => setPiece(1, { kind: "column", value: column })}
                />
              )}
              {DATE_KINDS[dateKind] === "number" && (
                <Input
                  aria-label={t("virtual.days")}
                  value={pieces[1]?.value ?? ""}
                  inputMode="numeric"
                  className="w-24 font-mono"
                  onChange={(event) => setPiece(1, { kind: "fixed", value: event.target.value })}
                />
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {pieces.map((piece, place) => (
                // A grid: the operators, the kinds and the values line up from one row to the next.
                <div
                  key={place}
                  className="grid grid-cols-[3.5rem_8.5rem_minmax(0,1fr)_auto] items-center gap-1.5"
                >
                  {place === 0 ? (
                    <span aria-hidden />
                  ) : builder === "calc" ? (
                    <Select
                      wrapperClassName="w-full"
                      aria-label={t("virtual.operator", { place })}
                      value={operators[place - 1] ?? "+"}
                      onChange={(event) =>
                        setOperators((now) =>
                          Object.assign([...now], { [place - 1]: event.target.value }),
                        )
                      }
                    >
                      {ARITHMETIC.map((operator) => (
                        <option key={operator} value={operator}>
                          {operator}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <span
                      aria-hidden
                      className="text-center font-mono text-xs text-muted-foreground"
                    >
                      ||
                    </span>
                  )}
                  <Select
                    wrapperClassName="w-full"
                    aria-label={t("virtual.pieceKind", { place: place + 1 })}
                    value={piece.kind}
                    onChange={(event) =>
                      setPiece(
                        place,
                        event.target.value === "column"
                          ? { kind: "column", value: columns[0] ?? "" }
                          : { kind: "fixed", value: "" },
                      )
                    }
                  >
                    <option value="column">{t("virtual.column")}</option>
                    <option value="fixed">
                      {builder === "calc" ? t("virtual.number") : t("virtual.text")}
                    </option>
                  </Select>
                  {piece.kind === "column" ? (
                    <Combobox
                      wrapperClassName="w-full"
                      aria-label={t("virtual.pieceValue", { place: place + 1 })}
                      value={piece.value}
                      mono
                      options={columns.map((column) => ({ value: column }))}
                      onValueChange={(column) => setPiece(place, { kind: "column", value: column })}
                    />
                  ) : (
                    <Input
                      aria-label={t("virtual.pieceValue", { place: place + 1 })}
                      value={piece.value}
                      className="min-w-0 font-mono"
                      onChange={(event) =>
                        setPiece(place, { kind: "fixed", value: event.target.value })
                      }
                    />
                  )}
                  {pieces.length > 2 ? (
                    <RemoveButton
                      type="button"
                      label={t("virtual.removePiece", { place: place + 1 })}
                      onClick={() => setPieces((now) => now.filter((_, at) => at !== place))}
                    />
                  ) : (
                    <span aria-hidden />
                  )}
                </div>
              ))}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="self-start"
                onClick={() => {
                  setPieces((now) => [...now, { kind: "column", value: columns[0] ?? "" }]);
                  setOperators((now) => [...now, "+"]);
                }}
              >
                <Plus aria-hidden /> {t("virtual.addPiece")}
              </Button>
            </div>
          )}
          <div className="flex justify-end gap-2 border-t pt-3">
            <TrashButton label={t("virtual.discard")} onClick={() => setAdding(false)} />
            <Button
              type="button"
              size="sm"
              disabled={locked || name.trim() === "" || !built}
              onClick={() => void add()}
            >
              {t("virtual.addThis")}
            </Button>
          </div>
        </fieldset>
      ) : (
        <WritersOnly>
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            disabled={locked}
            onClick={() => setAdding(true)}
          >
            <Plus aria-hidden /> {t("virtual.add")}
          </Button>
        </WritersOnly>
      )}
      {error && <FieldError>{error}</FieldError>}
    </div>
  );
}

/**
 * The columns a read keeps of its row (F-tiroirs-donnees, « Champs gardés »): chips in a searchable
 * list, in the order of its table, all of them by default (`select()`), each pick written at once.
 * A read keeps one at least: « Aucun » empties them here only, until one is picked again.
 */
function KeptFields({
  many,
  write: writes = false,
  off = false,
  kept,
  virtual = [],
  columns,
  types,
  part,
  readOnly,
  disabled,
  onEdit,
}: {
  /** A read of rows: each of them has these columns. */
  many: boolean;
  /**
   * A write that gives its rows back (`returning`, « Champs rendus »): the same boxes, written in
   * its `returning` (ADR 0019).
   */
  write?: boolean;
  /** A write with no `returning`: nothing is picked, and picking writes one. */
  off?: boolean;
  kept: DbOperation["kept"];
  /** The columns the read computes (#519): none for a write, which gives back its own. */
  virtual?: DbOperation["virtual"];
  /** The columns of its table, as the index knows them: none when it does not. */
  columns: readonly string[];
  /** The type of each, by name: `uuid`. */
  types: Readonly<Record<string, string>>;
  part: PartAt;
  readOnly: boolean;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const [groupOpen, toggleGroup] = useGroupOpen("kept");
  const [error, setError] = useState<string>();
  // « Aucun »: nothing checked, nothing written yet.
  const [none, setNone] = useState(false);
  // What is being written, shown until the code is read again with it: no box flashes back.
  const key = JSON.stringify(off ? false : (kept ?? null));
  const [pending, setPending] = useState<readonly string[]>();
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setPending(undefined);
    setNone(false);
  }
  if (kept && "code" in kept) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          {writes ? t("kept.returned") : t("kept.kept")}
        </span>
        <InCode code={kept.code} then={t("inCode.them")} />
      </div>
    );
  }
  // The columns the code keeps that the index does not know are shown too, after the others.
  const shown = [...columns, ...(kept ?? []).filter((column) => !columns.includes(column))];
  const checked = new Set(pending ?? (off || none ? [] : (kept ?? columns)));
  const locked = readOnly || disabled || pending !== undefined;
  const write = async (next: readonly string[]) => {
    // All the columns of the table: `select()`, as the generator writes it.
    const all =
      columns.length > 0 &&
      columns.every((column) => next.includes(column)) &&
      next.every((column) => columns.includes(column));
    // What the code keeps already: nothing to write, and no write to wait for.
    const current = kept ?? columns;
    const same =
      next.length === current.length && next.every((column, at) => current[at] === column);
    if (!off && (same || (all && kept === undefined))) {
      setNone(false);
      return;
    }
    setError(undefined);
    setPending(next);
    // All of them with computed columns beside: listed, as `select()` would drop the others.
    const why = await onEdit({
      kind: "kept",
      ...part,
      columns: all && virtual.length === 0 ? undefined : next,
    });
    if (why !== undefined) {
      setPending(undefined);
      setError(why);
    }
  };
  const keptColumns = shown.filter((column) => checked.has(column));
  const shape = keptColumns.map((column) =>
    types[column] ? `${column}: ${types[column]}` : column,
  );
  return (
    <div
      role="group"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-shape`}
      className="flex flex-col gap-1.5"
    >
      <GroupHeading
        id={id}
        open={groupOpen}
        onToggle={toggleGroup}
        action={
          !readOnly && shown.length > 0 ? (
            <span className="ml-auto flex items-center gap-1">
              <Button
                variant="link"
                size="xs"
                disabled={locked || (!off && kept === undefined && !none)}
                onClick={() => void write(columns)}
              >
                {t("kept.all")}
              </Button>
              <Button
                variant="link"
                size="xs"
                disabled={locked || off || none}
                // A read keeps one field at least: a write may give nothing back.
                onClick={() => (writes ? void write([]) : setNone(true))}
              >
                {t("kept.none")}
              </Button>
            </span>
          ) : undefined
        }
      >
        {writes ? t("kept.returned") : t("kept.kept")}
      </GroupHeading>
      <GroupBody id={id} open={groupOpen}>
        {shown.length > 0 ? (
          // The columns kept are chips in a searchable list (R22); the object they make is said under
          // it. A read keeps one at least: taking the last chip off is said, and nothing is written.
          <MultiCombobox
            mono
            aria-label={writes ? t("kept.returned") : t("kept.kept")}
            aria-describedby={`${id}-shape`}
            placeholder={t("kept.pick")}
            disabled={locked}
            readOnly={readOnly}
            options={shown.map((column) => ({
              value: column,
              ...(types[column] ? { hint: types[column] } : {}),
            }))}
            value={keptColumns}
            onValueChange={(next) => {
              // In the order of the table, whatever the order they were picked in.
              const wanted = new Set(next);
              if (wanted.size === 0 && !writes) setNone(true);
              else void write(shown.filter((column) => wanted.has(column)));
            }}
          />
        ) : (
          <p className="text-xs text-muted-foreground">{t("kept.unknown")}</p>
        )}
        {!writes && (
          <VirtualColumns
            virtual={virtual}
            columns={columns}
            part={part}
            locked={locked || readOnly}
            onEdit={onEdit}
          />
        )}
        <p id={`${id}-shape`} className="text-xs text-muted-foreground">
          {shape.length > 0 ? (
            <>
              <Trans
                t={t}
                i18nKey={many ? "kept.eachRow" : "kept.oneRow"}
                values={{ shape: `{ ${shape.join(", ")} }` }}
                components={{ code: <code className="font-mono text-foreground" /> }}
              />
            </>
          ) : writes ? (
            t("kept.noneReturned")
          ) : (
            t("kept.noneKept")
          )}
        </p>
        {error && <FieldError>{error}</FieldError>}
      </GroupBody>
    </div>
  );
}

/**
 * The table of a database step, first in its drawer and as wide as it (feedback p. 16): picked
 * among those of the project and written at once, its query naming it, the old one no longer
 * imported when nothing reads it. One the index does not know stays as the code names it.
 */
function TableChoice({
  database,
  stepKey,
  tables,
  part,
  disabled,
  onEdit,
}: {
  database: DbOperation;
  /** The name of the step: one it was given from its table follows the table. */
  stepKey: string;
  tables: readonly KnownTable[] | undefined;
  part: PartAt;
  disabled: boolean;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const table = tableOfStep(database);
  const choices = tables?.some((known) => known.local === database.table.local)
    ? tables
    : undefined;
  if (!choices) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">{t("table")}</span>
        <span className="font-mono text-sm">{table}</span>
      </div>
    );
  }
  return (
    <ChoiceSelect
      searchable
      label={t("table")}
      value={table}
      options={choices.map((choice) => choice.name)}
      disabled={disabled}
      className="w-full"
      tone={() => "font-mono"}
      onChoose={(name) => {
        const next = choices.find((choice) => choice.name === name);
        if (!next) return Promise.resolve(undefined);
        return onEdit({
          kind: "table",
          ...part,
          table: { local: next.local, from: next.from },
          name: next.name,
          columns: next.columns,
          ...renamedFor(database, stepKey, table, next.name),
        });
      }}
    />
  );
}

/**
 * The name a step takes with its new table, when it bears the one it was given from the old one
 * (`order` or `order2` for a read of `orders`, `orderList` for its rows): a name the person wrote
 * stays as it is.
 */
export function renamedFor(database: DbOperation, key: string, from: string, to: string) {
  if (database.operation !== "read" && database.operation !== "list") return {};
  const suffix = database.operation === "list" ? "List" : "";
  const before = `${rowOf(from) ?? "row"}${suffix}`;
  const after = `${rowOf(to) ?? "row"}${suffix}`;
  if (!new RegExp(`^${before.replaceAll(/\W/g, "\\$&")}\\d*$`).test(key) || before === after)
    return {};
  return { rename: after };
}

/**
 * What a step that reads or writes the database does (F-tiroirs-donnees), under its table
 * (`TableChoice`): the conditions a row must meet, the columns it writes, what it does when no row comes back, and
 * the columns a read keeps.
 */
function DatabaseValues({
  database,
  transaction,
  columns,
  columnType,
  types,
  facts,
  tables,
  part,
  names,
  inputFields,
  readOnly,
  disabled,
  places,
  onEdit,
}: {
  database: DbOperation;
  /** Whether its method is a transaction: its writes and its emissions leave together. */
  transaction: boolean;
  columns: readonly string[];
  /** What a value of a column is, by its name, when the index reads it: its control (P15). */
  columnType?: ((column: string) => ValueType | undefined) | undefined;
  /** The type of each column, by name. */
  types: Readonly<Record<string, string>>;
  /** What an insert must give each column, by name. */
  facts: Readonly<Record<string, ColumnFacts>>;
  /** The tables it can name instead; read only without them. */
  tables: readonly KnownTable[] | undefined;
  part: PartAt;
  names: readonly ScopeName[];
  inputFields: readonly string[];
  readOnly: boolean;
  disabled: boolean;
  places: ValuePlaces;
  onEdit: MakeEdit;
}) {
  const { t } = useTranslation("parts");
  const insert = database.operation === "insert";
  const writes = insert || database.operation === "update" || database.operation === "delete";
  // A count or a total gives a number, whatever the rows: no row to keep, no failure for want of one.
  const aggregate = database.operation === "count" || database.operation === "sum";
  const table = tableOfStep(database);
  const written =
    database.values && "fields" in database.values
      ? database.values.fields.map((field) => field.name)
      : [];
  const missing = missingRequired(database, columns, facts);
  // The columns whose empty row the block opened in the form, until each has its value.
  const [opened, setOpened] = useState<readonly string[]>([]);
  return (
    <div className="flex flex-col gap-4">
      <MissingColumns
        table={table}
        columns={missing}
        opened={opened}
        disabled={disabled || readOnly}
        onOpen={(columns) => setOpened((now) => [...new Set([...now, ...columns])])}
      />
      {transaction && writes && (
        <p className="text-xs text-muted-foreground">{t("transactionHint")}</p>
      )}
      {database.operation === "sum" && (
        // The function of Drizzle the step calls, in words: sum, average, minimum, maximum
        // (feedback p. 20).
        <ChoiceSelect
          label={t("calculation")}
          value={database.aggregate ?? "sum"}
          options={AGGREGATES}
          labelOf={(choice) => t(`aggregates.${choice as (typeof AGGREGATES)[number]}`)}
          disabled={disabled || readOnly}
          className="w-48"
          onChoose={(next) =>
            onEdit({ kind: "aggregate", ...part, function: next as (typeof AGGREGATES)[number] })
          }
        />
      )}
      {database.operation === "sum" && (
        // The columns of numbers of its table; one written otherwise shows as the code names it.
        <ChoiceSelect
          searchable
          label={t("summed")}
          value={database.summed}
          options={tables?.find((known) => known.local === database.table.local)?.numbers ?? []}
          disabled={disabled || readOnly}
          className="w-48"
          tone={() => "font-mono"}
          onChoose={(column) => onEdit({ kind: "summed", ...part, column })}
        />
      )}
      {database.where && (
        <WhereEditor
          where={database.where}
          operation={database.operation}
          columns={columns}
          columnType={columnType}
          part={part}
          names={names}
          inputFields={inputFields}
          readOnly={readOnly}
          disabled={disabled}
          places={places}
          onEdit={onEdit}
        />
      )}
      {database.values && (
        <FieldsEditor
          label={t("columnValues")}
          fields={database.values}
          known={columns}
          suggest={insert ? insertSuggestions(facts) : undefined}
          // Written, a column its table does not have failed only in the Code view.
          refuse={
            columns.length === 0
              ? undefined
              : (name) =>
                  columns.includes(name) ? undefined : t("noColumn", { table, column: name })
          }
          fieldOf={columnType}
          words={COLUMN_WORDS}
          hint={insert ? <InsertHint /> : undefined}
          pending={insert ? opened : undefined}
          onGiveUp={(name) => setOpened((now) => now.filter((one) => one !== name))}
          names={names}
          inputFields={inputFields}
          readOnly={readOnly}
          disabled={disabled}
          {...fieldsPlaced(places, part, "values")}
          onSet={(name, value) => onEdit({ kind: "field", ...part, in: "values", name, value })}
        />
      )}
      {database.operation === "list" && (
        <SettingField
          label={t("limit.label")}
          value={database.limit === undefined ? undefined : String(database.limit)}
          placeholder={t("limit.all")}
          inputMode="numeric"
          hint={t("limit.hint")}
          disabled={disabled || readOnly}
          onCommit={(next) =>
            onEdit({ kind: "limit", ...part, limit: next === "" ? undefined : integer(next) })
          }
        />
      )}
      {database.operation === "list" && (
        <SettingField
          label={t("offset.label")}
          value={database.offset === undefined ? undefined : String(database.offset)}
          placeholder={t("offset.none")}
          inputMode="numeric"
          hint={t("offset.hint")}
          disabled={disabled || readOnly}
          onCommit={(next) =>
            onEdit({ kind: "offset", ...part, offset: next === "" ? undefined : integer(next) })
          }
        />
      )}
      {!insert && !aggregate && (
        <NoRowSettings database={database} part={part} disabled={disabled} onEdit={onEdit} />
      )}
      {aggregate && (
        <p className="text-xs text-muted-foreground">
          {database.operation === "count" ? t("givesCount") : t("givesTotal")}
        </p>
      )}
      {database.conflict?.key !== undefined && database.conflict.columns && (
        <ConflictForm
          key={part.at}
          keyColumn={database.conflict.key}
          updated={database.conflict.columns}
          written={written}
          known={columns}
          keys={columns.filter((column) => facts[column]?.key === true)}
          part={part}
          disabled={disabled || readOnly}
          onEdit={onEdit}
        />
      )}
      {database.conflict && database.conflict.key === undefined && (
        <SettingField
          label={t("conflict.label")}
          value={database.conflict.code}
          mono
          hint={t("conflict.hint")}
          disabled={disabled || readOnly}
          onCommit={(code) => onEdit({ kind: "conflict", ...part, code })}
        />
      )}
      {/* A write that gives nothing back yet: nothing picked, when its table is known. */}
      {writes && (database.returned !== undefined || (!readOnly && columns.length > 0)) && (
        <KeptFields
          // Its own key: the conflict form of an upsert, a sibling, takes that of the part.
          key={`returned-${part.at}`}
          many={database.operation !== "insert"}
          write
          off={database.returned === undefined}
          kept={database.returned === "all" ? undefined : database.returned}
          columns={columns}
          types={types}
          part={part}
          readOnly={readOnly}
          disabled={disabled}
          onEdit={onEdit}
        />
      )}
      {(database.operation === "read" || database.operation === "list") && (
        <KeptFields
          key={part.at}
          many={database.operation === "list"}
          kept={database.kept}
          virtual={database.virtual}
          columns={columns}
          types={types}
          part={part}
          readOnly={readOnly}
          disabled={disabled}
          onEdit={onEdit}
        />
      )}
    </div>
  );
}

/**
 * Where the values of a part read their names: an HTTP step's call, a database step's query (its
 * method's parameters), or the part itself.
 */
const placeOfValues = (node: OutlineNode) =>
  node.kind === "step" && node.request
    ? node.request.at.from
    : node.kind === "step" && node.database
      ? node.database.at.from
      : node.at.from;

/**
 * Whether the drawer writes values for this part. Not the condition of an if that calls a step
 * (`await this.isPaid()`) or a function: written over, the call would go with it; the drawer
 * shows it as it is.
 */
export const hasValues = (node: OutlineNode) =>
  (node.kind === "if" && node.test !== undefined && node.checks.length === 0 && !node.calls) ||
  (node.kind === "for" && (node.test !== undefined || node.list !== undefined) && !node.calls) ||
  (node.kind === "switch" && node.test !== undefined && !node.calls) ||
  node.kind === "emit" ||
  node.kind === "launch" ||
  (node.kind === "lock" && node.value !== undefined) ||
  (node.kind === "return" && node.payload !== undefined) ||
  node.kind === "wait" ||
  (node.kind === "step" &&
    ((node.request !== undefined && !node.calls) ||
      node.inputs !== undefined ||
      node.database !== undefined));

/** The values of a part, as fields of its drawer; none for a part that has none. */
export function PartValues({
  node,
  part,
  context,
  readOnly,
  disabled,
  onEdit,
  queryCode,
}: {
  node: OutlineNode;
  part: PartAt;
  context: ValuesContext;
  /** Read only: shown, no field added nor taken off, nothing written. */
  readOnly: boolean;
  /** Nothing written: read only, or a merge on its way, which keeps what is typed. */
  disabled: boolean;
  onEdit: MakeEdit;
  /** The code of a database step's method, shown in place of the form of its query. */
  queryCode?: ReactNode;
}) {
  const { t } = useTranslation("parts");
  const offset = placeOfValues(node);
  // The inputs of a step are given where it is called; an HTTP step's request and a database
  // step's query read the names of its method, its parameters among them, and what run has at
  // its call, which the writer passes to it (test of 2026-12-13, J13). Not a step that undoes
  // another: the engine calls it.
  const call = node.at.from;
  const passedFrom = call === offset || part.undo ? undefined : call;
  const names = useMemo(() => context.namesAt(offset, passedFrom), [context, offset, passedFrom]);
  const callNames = useMemo(
    () => (call === offset ? names : context.namesAt(call)),
    [context, names, call, offset],
  );
  const { inputFields } = context;
  const notice =
    "missing" in node && node.missing && !readOnly ? (
      <MissingRowNotice missing={node.missing} disabled={disabled} onEdit={onEdit} />
    ) : undefined;
  if (!hasValues(node)) return null;
  switch (node.kind) {
    case "if":
      return node.test ? (
        <IfCondition
          notice={notice}
          test={node.test}
          disabled={disabled}
          editor={
            <ValueEditor
              label={t("drawer.condition")}
              value={node.test}
              names={names}
              inputFields={inputFields}
              hint={t("conditionHint")}
              disabled={disabled}
              {...placed(context, (value) => ({ kind: "condition", ...part, value }))}
              onCommit={(value) => onEdit({ kind: "condition", ...part, value })}
            />
          }
          names={names}
          inputFields={inputFields}
          {...placed(context, (value) => ({ kind: "condition", ...part, value }))}
          onWrite={(code) => onEdit({ kind: "condition", ...part, value: { expression: code } })}
        />
      ) : null;
    case "for":
      if (node.list) {
        return (
          <ValueEditor
            label={t("drawer.loopList")}
            // The empty list of a new loop is a list still to choose.
            value={node.list.code === "[]" ? undefined : node.list}
            // A list written in place would be no list of the run: it is named or computed.
            modes={LIST_MODES}
            names={names}
            inputFields={inputFields}
            disabled={disabled}
            {...placed(context, (value) => ({ kind: "over", ...part, value }))}
            onCommit={(value) => onEdit({ kind: "over", ...part, value })}
          />
        );
      }
      return node.test ? (
        <IfCondition
          loop
          notice={notice}
          test={node.test}
          disabled={disabled}
          editor={
            <ValueEditor
              label={t("drawer.repeatWhile")}
              value={node.test}
              names={names}
              inputFields={inputFields}
              hint={t("loopHint")}
              disabled={disabled}
              {...placed(context, (value) => ({ kind: "condition", ...part, value }))}
              onCommit={(value) => onEdit({ kind: "condition", ...part, value })}
            />
          }
          names={names}
          inputFields={inputFields}
          {...placed(context, (value) => ({ kind: "condition", ...part, value }))}
          onWrite={(code) => onEdit({ kind: "condition", ...part, value: { expression: code } })}
        />
      ) : null;
    // What a switch looks at is a value, not a condition: the form that builds a condition does
    // not fit it.
    case "switch":
      return node.test ? (
        <div className="flex flex-col gap-2">
          {notice}
          <ValueEditor
            label={t("drawer.switchOn")}
            value={node.test}
            names={names}
            inputFields={inputFields}
            disabled={disabled}
            {...placed(context, (value) => ({ kind: "condition", ...part, value }))}
            onCommit={(value) => onEdit({ kind: "condition", ...part, value })}
          />
        </div>
      ) : null;
    case "emit":
      return (
        <div className="flex flex-col gap-4">
          {/* Its event, among those of the application; one the code gives otherwise (by a
              definition the index does not name) stays as the code has it. */}
          {node.event !== undefined && context.events && context.events.length > 0 && (
            <EmittedChoice
              event={node.event}
              events={context.events}
              disabled={disabled || readOnly}
              onChoose={(event) =>
                onEdit({
                  kind: "emit-event",
                  ...part,
                  event: { local: event.local, from: event.from },
                  name: event.name,
                })
              }
            />
          )}
          <FieldsOrJson
            label={t("payload")}
            written={node.payload}
            words={WHOLE_WORDS.payload}
            editor={{
              known: context.eventFields(node),
              fieldOf: (name) => context.eventField?.(node, name),
              names,
              inputFields,
              readOnly,
              disabled,
              ...fieldsPlaced(context, part, "payload"),
              onSet: (name, value) =>
                onEdit({ kind: "field", ...part, in: "payload", name, value }),
            }}
            complete={context.completeAt?.((value) => ({
              kind: "whole",
              ...part,
              in: "payload",
              value,
            }))}
            onWrite={(value) => onEdit({ kind: "whole", ...part, in: "payload", value })}
          />
        </div>
      );
    case "lock":
      return node.value ? (
        <ValueEditor
          label={t("lock.value")}
          value={node.value}
          names={names}
          inputFields={inputFields}
          hint={t("lock.valueHint")}
          disabled={disabled}
          {...placed(context, (value) => ({ kind: "lock-value", ...part, value }))}
          onCommit={(value) => onEdit({ kind: "lock-value", ...part, value })}
        />
      ) : null;
    case "launch":
      return (
        <div className="flex flex-col gap-4">
          {/* Its workflow, among those of the application; one the code gives otherwise stays as
              the code has it. */}
          {node.workflow !== undefined && context.workflows && context.workflows.length > 0 && (
            <LaunchedChoice
              workflow={node.workflow}
              workflows={context.workflows}
              disabled={disabled || readOnly}
              onChoose={(workflow) =>
                onEdit({ kind: "launch-workflow", ...part, workflow: workflow.slug })
              }
            />
          )}
          <FieldsOrJson
            label={t("launchInput")}
            written={node.payload}
            words={WHOLE_WORDS.payload}
            editor={{
              known: context.eventFields(node),
              fieldOf: (name) => context.eventField?.(node, name),
              names,
              inputFields,
              readOnly,
              disabled,
              ...fieldsPlaced(context, part, "payload"),
              onSet: (name, value) =>
                onEdit({ kind: "field", ...part, in: "payload", name, value }),
            }}
            complete={context.completeAt?.((value) => ({
              kind: "whole",
              ...part,
              in: "payload",
              value,
            }))}
            onWrite={(value) => onEdit({ kind: "whole", ...part, in: "payload", value })}
          />
        </div>
      );
    case "return":
      return node.payload ? (
        <FieldsOrJson
          label={t("returned")}
          written={node.payload}
          words={WHOLE_WORDS.returned}
          editor={{
            known: [],
            names,
            inputFields,
            readOnly,
            disabled,
            ...fieldsPlaced(context, part, "payload"),
            onSet: (name, value) => onEdit({ kind: "field", ...part, in: "payload", name, value }),
          }}
          complete={context.completeAt?.((value) => ({
            kind: "whole",
            ...part,
            in: "payload",
            value,
          }))}
          onWrite={(value) => onEdit({ kind: "whole", ...part, in: "payload", value })}
        />
      ) : null;
    case "wait":
      return (
        <div className="flex flex-col gap-4">
          {/* Its event, among those of the application, as an emission's; one the code gives
              otherwise stays as the code has it. */}
          {node.event !== undefined && context.events && context.events.length > 0 && (
            <EmittedChoice
              event={node.event}
              events={context.events}
              disabled={disabled || readOnly}
              onChoose={(event) =>
                onEdit({
                  kind: "wait-event",
                  ...part,
                  event: { local: event.local, from: event.from },
                  name: event.name,
                })
              }
            />
          )}
          <FieldsOrJson
            label={t("match.label")}
            written={node.match}
            words={WHOLE_WORDS.match}
            editor={{
              known: context.eventFields(node),
              fieldOf: (name) => context.eventField?.(node, name),
              names,
              inputFields,
              hint: t("match.hint"),
              readOnly,
              disabled,
              ...fieldsPlaced(context, part, "match"),
              onSet: (name, value) => onEdit({ kind: "field", ...part, in: "match", name, value }),
            }}
            complete={context.completeAt?.((value) => ({
              kind: "whole",
              ...part,
              in: "match",
              value,
            }))}
            onWrite={(value) => onEdit({ kind: "whole", ...part, in: "match", value })}
          />
        </div>
      );
    case "step":
      return (
        <>
          {node.database && (
            <TableChoice
              database={node.database}
              stepKey={node.key}
              tables={context.tables}
              part={part}
              disabled={disabled || readOnly}
              onEdit={onEdit}
            />
          )}
          {node.inputs && (
            <CallInputs
              inputs={node.inputs}
              ofFunction={node.calls !== undefined}
              part={part}
              names={callNames}
              inputFields={inputFields}
              disabled={disabled}
              places={context}
              onEdit={onEdit}
            />
          )}
          {node.request && !node.calls && (
            <RequestValues
              request={node.request}
              part={part}
              names={names}
              inputFields={inputFields}
              readOnly={readOnly}
              disabled={disabled}
              places={context}
              applications={context.applications}
              onEdit={onEdit}
            />
          )}
          {node.database &&
            (queryCode ?? (
              <DatabaseValues
                database={node.database}
                transaction={node.does === "transaction"}
                columns={context.tableColumns(node)}
                columnType={context.columnType && ((column) => context.columnType?.(node, column))}
                types={context.tableTypes?.(node) ?? {}}
                facts={context.tableFacts?.(node) ?? {}}
                tables={context.tables}
                part={part}
                names={names}
                inputFields={inputFields}
                readOnly={readOnly}
                disabled={disabled}
                places={context}
                onEdit={onEdit}
              />
            ))}
        </>
      );
    default:
      return null;
  }
}

/** The workflow a « Lancer un workflow » launches, among those of the application (ST-13). */
function LaunchedChoice({
  workflow,
  workflows,
  disabled,
  onChoose,
}: {
  workflow: string;
  workflows: readonly KnownWorkflow[];
  disabled: boolean;
  onChoose: (workflow: KnownWorkflow) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  return (
    <ChoiceSelect
      searchable
      label={t("choice.workflow")}
      value={workflow}
      options={workflows.map((known) => known.slug)}
      disabled={disabled}
      className="w-80 max-w-full font-mono"
      onChoose={(slug) => {
        const known = workflows.find((candidate) => candidate.slug === slug);
        return known ? onChoose(known) : Promise.resolve(t("workflow.unknownWorkflow"));
      }}
    />
  );
}

/** The event an « Émettre » sends, changed among those of its application (#525). */
function EmittedChoice({
  event,
  events,
  disabled,
  onChoose,
}: {
  event: string;
  events: readonly KnownEvent[];
  disabled: boolean;
  onChoose: (event: KnownEvent) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("parts");
  return (
    <ChoiceSelect
      searchable
      label={t("choice.event")}
      value={event}
      options={events.map((known) => known.name)}
      disabled={disabled}
      className="w-80 max-w-full font-mono"
      onChoose={(name) => {
        const known = events.find((candidate) => candidate.name === name);
        return known ? onChoose(known) : Promise.resolve(t("workflow.unknownEvent"));
      }}
    />
  );
}
