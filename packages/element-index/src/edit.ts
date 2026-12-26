import type { SyntaxNode } from "@lezer/common";

import type { NewTrigger } from "./create-workflow";
import { editCase } from "./edit-case";
import { replaceCode, replaceMethod } from "./edit-code";
import { type ControllerEdit, editController, isControllerEdit } from "./edit-controller";
import { editDatabase, setColumn } from "./edit-database";
import { syncDeclared } from "./edit-declared";
import { setStepDoc } from "./edit-doc";
import { editField, type FieldEdit } from "./edit-fields";
import { insertPart } from "./edit-insert";
import { movePart, unwrapPart, wrapParts } from "./edit-move";
import { editSetting } from "./edit-options";
import { writePasses } from "./edit-pass";
import { removePart } from "./edit-remove";
import { renamePart } from "./edit-rename";
import type { WorkflowRoute } from "./edit-route-setting";
import { editRule, type RuleEdit } from "./edit-rules";
import { constrainedField, constrainField, type FieldConstraintsEdit } from "./edit-schema";
import { editTable, type TableEdit } from "./edit-table";
import { editValue } from "./edit-values";
import { editWorkflowSetting } from "./edit-workflow";
import { Refusal, Writer } from "./edit-writer";
import type { KnownElement } from "./resolve";
import { checkSecrets } from "./route-secrets";
import { CONTROLLER_FILE, routeWorkflowsIn } from "./routes";
import { say } from "./say";
import { parseErrors, sourceOf } from "./syntax";
import type { DbConnective, DbOperator, Reference, SchemaField } from "./types";

// What the editor changes in a workflow, written as small changes of its text where the index
// says each part is (ADR 0019, revised 2026-11-25): the rest of the file stays as it is written.
// The code a change writes is already formatted, with the indentation of the place it goes.
// The writer (edit-writer.ts) reads the file once; each kind of edit has its file: the settings
// (edit-options.ts), the values (edit-values.ts), renaming (edit-rename.ts), removal
// (edit-remove.ts), insertion (edit-insert.ts), moving parts (edit-move.ts), the settings of the workflow itself
// (edit-workflow.ts), the code of a block of code (edit-code.ts), the steps that read or write the
// database (edit-database.ts), with the names (edit-names.ts) and the imports (edit-imports.ts)
// they check.

/** A change of the text, as CodeMirror takes it: the range it replaces, in the text as it was. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

/** What an edit gives: the changes, or why it cannot be made, in French. */
export type EditResult = { changes: TextChange[] } | { refused: string };

/** An element another file declares: the name the file imports it by, and where from. */
export type Imported = Required<Reference>;

/** A part the editor adds. */
export type NewPart =
  | { kind: "step"; name: string; does: "code" }
  | { kind: "step"; name: string; does: "http"; method: string; url: string }
  /**
   * A step that reads, inserts or updates a row of `table` (F-tiroirs-donnees), in Drizzle as the
   * generator writes it: a read takes the first row, kept in a variable of the step's name; an
   * insert takes the defaults; an update changes nothing yet. Its drawer gives the rest.
   */
  | { kind: "step"; name: string; does: "read" | "update"; table: Imported }
  /**
   * An insert, or with `upsert` (#921) one that updates the row with the same `id` instead of
   * failing: `onConflictDoUpdate({ target: t.id, set: { id: t.id } })`. Its `set` changes nothing
   * yet, which is valid and runs; the drawer gives the key and the columns to update.
   */
  | { kind: "step"; name: string; does: "insert"; table: Imported; upsert?: true }
  /**
   * A step that reads rows of `table`, a hundred at most, kept in a variable of the step's name;
   * or one that deletes rows (J16), starting with a condition on the column `key` that holds no
   * row (`inArray(t.id, [])`): it deletes none before its drawer changes it.
   */
  | { kind: "step"; name: string; does: "list"; table: Imported }
  | { kind: "step"; name: string; does: "delete"; table: Imported; key?: string }
  /**
   * A step that counts the rows of `table`, or adds up its `column` (J16), as a number kept in a
   * variable of the step's name: 0 when no row is there. Its drawer gives the conditions.
   */
  | { kind: "step"; name: string; does: "count"; table: Imported }
  /**
   * A step that runs the node `node` of the module `extension` (ADR 0051), through what
   * `src/extensions.ts` of the app exports: the function `call` when it has it (ADR 0068), else
   * `runExtensionNode`. Its input is given each required field with an empty value where its type
   * has one: its drawer gives the rest. What it gives is kept under the step's name.
   */
  | {
      kind: "step";
      name: string;
      does: "node";
      extension: string;
      node: string;
      call?: { object: string; function: string };
      fields: readonly Pick<SchemaField, "name" | "type" | "array" | "optional">[];
    }
  | { kind: "step"; name: string; does: "sum"; table: Imported; column: string }
  /**
   * A call to a step of a function of the project (`await this.invoices.send();`, ADR 0023): the
   * function's class, the field of the workflow's class that holds it, and the step's method. A
   * field typed with that class is called when the class has one; `field` is injected by its
   * constructor else. The call gives nothing yet: its drawer gives the inputs.
   */
  | { kind: "call"; function: Imported; field: string; method: string }
  | { kind: "sleep"; key: string; duration: string }
  | { kind: "wait"; key: string; event: Imported; timeout?: string }
  | { kind: "emit"; event: Imported }
  /** A direct launch of another workflow of the application, by its slug: `launch("ship", {})`. */
  | { kind: "launch"; workflow: string }
  /**
   * `lock("items", input.item_id)`, in a transaction: `value` is an expression of the code; with
   * none, the writer chooses it and its scope among what the code has there.
   */
  | { kind: "lock"; scope: string; value?: string }
  | { kind: "fail"; status: number; message: string }
  /** A bare `return {};`: its drawer gives what it returns. */
  | { kind: "return"; value?: string }
  | { kind: "group"; key: string }
  | { kind: "transaction"; key: string }
  /** `condition` is code: one expression, refused otherwise. */
  | { kind: "if"; condition: string }
  | { kind: "try" }
  /** `over` is code: one expression, refused otherwise. */
  | { kind: "for"; item: string; over: string }
  /** `condition` is code: one expression, refused otherwise. The loop repeats while it holds. */
  | { kind: "while"; condition: string }
  /** `subject` is code: one expression, refused otherwise. It starts with a `default:` only. */
  | { kind: "switch"; subject: string };

/**
 * Where a new part goes: after a part, first in a block (`run`, or a part that holds others), or
 * last in `run`, before the return or the failure (`throw`) it ends with. Nothing goes after a
 * part that ends its block (a return, a failure), nor after the step that undoes another
 * (`undo`, as in {@link PartAt}): those are refused. A branch names a block of a try (`try`,
 * `catch`, `finally`) or of an if (`then`, `else`); one the part does not have is refused.
 */
export type PartPlace =
  | { after: number; undo?: true }
  // In a controller, `route` is where the route starts (`at.from` of its flow): the `run` of a
  // route is its method. Left out, the first `run` of the file.
  | { first: "run"; route?: number }
  | { last: "run"; route?: number }
  | {
      first: number;
      /** `case:2` is the third case of a switch. */
      branch?: "try" | "catch" | "finally" | "then" | "else" | `case:${number}`;
    };

/**
 * A part, named by where it starts (`at.from` in its outline). With `undo`, the step that undoes
 * the step starting there, which the reader gives the same place: its settings are those of its
 * own `@Step`, and renaming it renames its method and the `undo: "…"` that names it. It is
 * neither removed nor followed by a new part here: the code view does that.
 */
export interface PartAt {
  at: number;
  undo?: true;
}

/** An edit of a part of a workflow: its settings, its name, its removal, or a new part. */
export type Edit =
  | ControllerEdit
  | ({ kind: "attempts"; attempts: number | undefined } & PartAt)
  | ({ kind: "backoff"; backoff: string | undefined } & PartAt)
  /**
   * What the run goes on with when the step fails for good, as code (one expression, refused
   * otherwise); undefined: the run stops.
   */
  | ({ kind: "on-failure"; skipWith: string | undefined } & PartAt)
  | ({ kind: "duration"; duration: string } & PartAt)
  | ({ kind: "timeout"; timeout: string | undefined } & PartAt)
  /**
   * The event an « Émettre » sends: written as the code wrote the old one, by its definition
   * (`event`, imported; the old import goes when nothing else reads it) or by its name (`name`,
   * quoted). Its payload stays as written.
   */
  | ({ kind: "emit-event"; event: Imported; name: string } & PartAt)
  /**
   * The event a « Attendre » waits for, written the same way as an emission's. Its match stays as
   * written: the fields the new event does not carry are the code view's to take off.
   */
  | ({ kind: "wait-event"; event: Imported; name: string } & PartAt)
  /**
   * The workflow a « Lancer un workflow » launches, by its slug, quoted. Its input stays as
   * written: the fields the new workflow does not take are the code view's to take off.
   */
  | ({ kind: "launch-workflow"; workflow: string } & PartAt)
  /** What a « Wait for its turn » locks is of: `lock("items", …)`, a name the code shares (ADR 0078). */
  | ({ kind: "lock-scope"; scope: string } & PartAt)
  /**
   * The status and the message of a failure: only what is given is written, the other stays as
   * the code has it (a template, a variable, or nothing). Refused when neither is given.
   */
  | ({ kind: "failure"; status?: number; message?: string } & PartAt)
  | ({ kind: "scope"; scope: "block" | "run" } & PartAt)
  | ({ kind: "remove" } & PartAt)
  /**
   * The name of a part: the method of a step written as one (its calls and what names it as an
   * undo with it), or the key of a step written in place, a group, a sleep or a wait.
   */
  | ({ kind: "rename"; name: string } & PartAt)
  /**
   * The documentation of a part: `//` lines above its statement, written at its indentation; the
   * comments there replaced, and gone when it is empty (#515).
   */
  | ({ kind: "doc"; doc: string } & PartAt)
  /**
   * The code of a block of code, as its drawer shows it (`blockCode`): written in its place, its
   * lines at the indentation of the block (edit-code.ts).
   */
  | ({ kind: "code"; code: string } & PartAt)
  /**
   * The code of a step written as a method, as its drawer shows it (`methodCode`): the statements
   * of its body, at their indentation (edit-code.ts).
   */
  | ({ kind: "method"; code: string } & PartAt)
  | { kind: "insert"; place: PartPlace; part: NewPart }
  | MoveEdit
  /** The constraints of a field of a zod schema, as the popover « Contraintes · champ » sets them. */
  | ({ kind: "constraints" } & FieldConstraintsEdit)
  /** A field of a zod schema added, renamed, retyped, made a list or optional, or taken off. */
  | FieldEdit
  /** A rule in code of a field, or of a schema on all its fields: its check, its message. */
  | RuleEdit
  /** A column of a table added, made optional or required, or taken off (J3). */
  | TableEdit
  | ValueEdit
  | DatabaseEdit
  | CaseEdit
  | WorkflowEdit;

/**
 * Parts that follow each other in one block, from the one at `at` to the one at `last` (that one
 * alone without it), put somewhere else or in a new block; or a block taken off, what it holds
 * staying in its place (#1106, edit-move.ts). Refused when a name would no longer be known where
 * it is read, or when a return would leave something else.
 */
export type MoveEdit =
  | { kind: "move"; at: number; last?: number; place: PartPlace }
  /** `key` is numbered when the block has it already; a try has none. */
  | {
      kind: "wrap";
      at: number;
      last?: number;
      in: "group" | "transaction";
      key: string;
      /** A transaction that starts by waiting for its turn on a value (ADR 0078). */
      lock?: { scope: string; value: string };
    }
  | { kind: "wrap"; at: number; last?: number; in: "try" }
  | { kind: "unwrap"; at: number };

/**
 * An edit of the settings of a workflow (V2-workflow-reglages), the workflow named by its place
 * among those of its file, from 0: its name; its documentation in Markdown (written as a string,
 * or a template on several lines; empty, it goes; refused in `defineWorkflow`, whose type takes
 * none); whether a run that fails undoes what its steps did (yes, the engine's default, says
 * nothing in the code); the event that starts it, with its input, which must be the old event's
 * schema, there and in the types of the file built on it (refused when another workflow of the
 * file, or other code of it, reads the old event or what the file builds on it, or when this
 * workflow reads the old event beside its schema). Not its route: in a generated app, `route`
 * only describes the workflow to the admin API, and the controller of its module serves it.
 */
export type WorkflowEdit =
  | { kind: "workflow-name"; workflow: number; name: string }
  | { kind: "workflow-description"; workflow: number; description: string }
  | { kind: "workflow-rollback"; workflow: number; rollbackOnFailure: boolean }
  /** Whether it takes the signed-in user of its route (ADR 0069). */
  | { kind: "workflow-caller"; workflow: number; takes: boolean }
  /**
   * Whether its runs go one at a time (ADR 0031): all of them (`true`), by a field of its input, by
   * its path, or together (`false`, which says nothing in the code).
   */
  | { kind: "workflow-one-at-a-time"; workflow: number; oneAtATime: boolean | string }
  | { kind: "workflow-event"; workflow: number; event: Imported }
  /** The route of an HTTP workflow, as it says it: its controller changes with `editRoute`. */
  | { kind: "workflow-route"; workflow: number; route: WorkflowRoute }
  /** What starts it, with the input that goes with it (ADR 0077): see `changeStart`. */
  | { kind: "workflow-start"; workflow: number; trigger: NewTrigger }
  /**
   * An event its code emits or waits for, added to what its decorator declares (K21), after those
   * there. Refused when the list is written otherwise than as one of events.
   */
  | { kind: "workflow-declares"; workflow: number; field: "emits" | "waits"; event: string };

/**
 * A value as the editor gives it (V3-valeur): a reference to a name the code has where the value
 * goes (`input.order_id`, `label.body.id`), refused when it has none of that name; a fixed value,
 * written as a literal; or an expression, refused when it is not one.
 */
export type ValueInput =
  | { reference: string }
  | { fixed: string | number | boolean | null }
  /**
   * `imports`: what the expression reads that the file does not import yet, picked in the list of
   * the field (a package, or a file of the project). Each is written with the value, in the same
   * edit, when the expression reads its name.
   */
  | { expression: string; imports?: ValueImport[] };

/** A name a value reads, and the module it comes from. */
export type ValueImport = { name: string; module: string };

/**
 * What a field belongs to: what an emission sends, what a wait matches, an HTTP request, the
 * columns a database step writes, what a node of an extension is given.
 */
export type FieldsIn = "payload" | "match" | "headers" | "body" | "values" | "input";

/** An edit of the values of a part, made in edit-values.ts. */
export type ValueEdit =
  /** The condition of an if. */
  | ({ kind: "condition"; value: ValueInput } & PartAt)
  /** The list a « Pour chaque » goes over, written after the `of` of its `for`. */
  | ({ kind: "over"; value: ValueInput } & PartAt)
  /** The value a « Wait for its turn » locks: written as the second argument of its `lock`. */
  | ({ kind: "lock-value"; value: ValueInput } & PartAt)
  /**
   * A field of what an emission sends, of what a wait matches, of the headers or the body of an
   * HTTP step: set, added when it is not there (with its object), or taken off (`value`
   * undefined; the object goes with its last field, but what an emission sends stays `{}`).
   * Or a column an insert or an update writes (`values`, made in edit-database.ts): an insert's
   * last one taken off leaves `{}`, every column with its default; an update keeps its last one.
   * Or a field of the input of a node (`input`), which stays `{}` without its last one.
   */
  | ({ kind: "field"; in: FieldsIn; name: string; value: ValueInput | undefined } & PartAt)
  /**
   * What an emission sends, what a wait matches or the headers of an HTTP step, whole, as one
   * value: the « JSON » side of the drawer (V2-organigramme), for what fields cannot say, a nested
   * object, a reference. `null` takes it off; what an emission sends then stays `{}`. The body of a
   * request is written whole by `request`, with its other options.
   */
  | ({ kind: "whole"; in: "payload" | "match" | "headers"; value: ValueInput | null } & PartAt)
  /**
   * The method, the address or the whole body of an HTTP step: only what is given is written. The
   * body as one value is the « JSON » side of the drawer (V2-organigramme): an object the fields
   * cannot say, nested, or another value; `null` takes it off.
   */
  | ({
      kind: "request";
      method?: string;
      url?: ValueInput;
      /** The address as `path` in another application of the project, in place of `url`. */
      application?: { slug: string; path: string };
      body?: ValueInput | null;
    } & PartAt)
  /**
   * What the call of a step written as a method gives one of its inputs, by its place among them
   * (`index`): set, or given when the call leaves it out but gives every input before it.
   */
  | ({ kind: "argument"; index: number; value: ValueInput } & PartAt);

/**
 * A condition of a database step: `eq(ordersTable.id, orderId)`, a column of its table. `isNull`
 * and `isNotNull` take no value, and every other comparison one: `ilike` (« contient ») a text, or
 * a name or an expression; `inArray` (« est dans ») a list, or a name that holds one.
 */
export interface DbConditionInput {
  column: string;
  operator: DbOperator;
  value?: ValueInput;
}

/** A level of the conditions as `arrange` wants it: a condition is where it was, a group new. */
export interface WhereLayout {
  connective: DbConnective;
  items: ({ from: number[] } | WhereLayout)[];
}

/**
 * An edit of a step that reads or writes the database (a read, an update), made in
 * edit-database.ts. Its columns are not checked here: the file does not say them.
 */
export type DatabaseEdit =
  /**
   * A condition of its `where`, by its place (`index`) among those of the level at `path`: the
   * places of the groups to go through, from the `where` down, none for its own level. Set,
   * added after the last (`index` is their count), or taken off (`condition` undefined). A group
   * goes with its last condition. With `newGroup`, the condition starts a group of its own at the
   * end of that level, which holds them together the other way (`or` among `and`), no deeper than
   * `MAX_GROUP_DEPTH`. An update and a delete keep a condition: without one, they would change or
   * delete every row of their table.
   */
  | ({
      kind: "where";
      index: number;
      path?: number[];
      newGroup?: boolean;
      condition: DbConditionInput | undefined;
    } & PartAt)
  /** How the conditions of its `where`, or of the group at `path`, hold together: `and`, `or`. */
  | ({ kind: "connective"; path?: number[]; connective: DbConnective } & PartAt)
  /**
   * Its conditions put in another order, in other groups (drag and drop): the whole `where` as
   * it must be, each condition a place of the one that is there (`from`: the places of the groups
   * to go through, then its own), moved as written, its value with it. A group left with none
   * goes; a group alone is the `where`. Nothing is written twice or lost: the writer refuses a
   * layout that does not hold each condition once.
   */
  | ({ kind: "arrange"; layout: WhereLayout } & PartAt)
  /**
   * Its table (F-tiroirs-donnees): every read of the old one in its query (`from`, `insert` or
   * `update`, its columns in the conditions, the values, what it returns) names the new one,
   * imported, and the old import goes when nothing reads it any more. Given `columns`, the new
   * table's, the change is refused when the query reads or writes a column it does not have;
   * `name` is the table's own name, for that refusal. Given `rename`, the step takes that name
   * with it (a step named after its table follows it); left as it is when the name cannot be had.
   */
  | ({
      kind: "table";
      table: Imported;
      name?: string;
      columns?: readonly string[];
      rename?: string;
    } & PartAt)
  /**
   * What it does when no row comes back (a read finds none, an update changes none): the run
   * fails with this status and message, only what is given written (a status is needed to add
   * it); or it goes on (`fail` undefined).
   */
  | ({ kind: "no-row"; fail: { status?: number; message?: string } | undefined } & PartAt)
  /** The `onConflictDoUpdate(…)` of an insert that updates (#921): its one argument, as code. */
  | ({ kind: "conflict"; code: string } & PartAt)
  /**
   * The same clause from the drawer's form (#921): `{ target: t.key, set: { … } }`, its `set`
   * the `columns` to update, each given what the insert's `values` gives it (the key mapped to
   * itself when there is none, which is valid and changes nothing). `known` are the columns of the
   * table, when the index knows them: `key` must be one.
   */
  | ({
      kind: "conflict-form";
      key: string;
      columns: readonly string[];
      known?: readonly string[];
    } & PartAt)
  /**
   * The columns a read keeps of its row (F-tiroirs-donnees), in their order, each under its own
   * name: `select({ id: ordersTable.id })`; all of them (`select()`) when undefined. A read keeps
   * one at least.
   */
  | ({ kind: "kept"; columns: readonly string[] | undefined } & PartAt)
  /**
   * A column a read computes (#519): `name: sql<…>\`…\`` in its `select`, from an expression over
   * the columns of the table (`first || ' ' || last`). `columns` are those of the table: a read of
   * all of them lists them to add one.
   */
  | ({
      kind: "virtual-add";
      name: string;
      expression: string;
      columns: readonly string[];
    } & PartAt)
  /** One of them taken off, by its name. */
  | ({ kind: "virtual-remove"; name: string } & PartAt)
  /** How many rows a read of rows gives at most (`limit(…)`, J16): all of them when undefined. */
  | ({ kind: "limit"; limit: number | undefined } & PartAt)
  /** How many rows a read of rows skips (`offset(…)`, #522), for the next page: none when undefined. */
  | ({ kind: "offset"; offset: number | undefined } & PartAt)
  /** The column a total adds up (`sum(t.quantity)`, J16). */
  | ({ kind: "summed"; column: string } & PartAt)
  /** How a calculation over a column goes: its sum, average, smallest or largest value. */
  | ({ kind: "aggregate"; function: "sum" | "avg" | "min" | "max" } & PartAt);

/**
 * The cases of a switch (#920). `case` counts the groups of labels the way the outline does
 * (labels with nothing between them are one case); `label` counts the `case` labels of that
 * group, a `default` having none to change.
 */
export type CaseEdit =
  /** A case with a `break` before its `default`, or last: `label` is the code it matches. */
  | ({ kind: "case-add"; label: string } & PartAt)
  | ({ kind: "case-label"; case: number; label: number; text: string } & PartAt)
  /** A case with no part in it, `break` apart, taken out. */
  | ({ kind: "case-remove"; case: number } & PartAt);

/** An edit of a setting of a part, made in edit-options.ts. */
export type SettingEdit = Exclude<
  Edit,
  | { kind: "remove" | "rename" | "code" | "method" | "insert" }
  | MoveEdit
  | ValueEdit
  | DatabaseEdit
  | CaseEdit
  | WorkflowEdit
>;

const BREAKS_CODE = () => say("edit.breaks");

/** The text once its changes are made. */
export function applyChanges(text: string, changes: readonly TextChange[]) {
  let result = text;
  for (const change of [...changes].toSorted((a, b) => b.from - a.from || b.to - a.to)) {
    result = result.slice(0, change.from) + change.insert + result.slice(change.to);
  }
  return result;
}

/** Makes an edit with the writer of the text, or throws why it cannot. */
function make(writer: Writer, edit: Edit) {
  switch (edit.kind) {
    case "remove":
      removePart(writer, edit.at, edit.undo);
      break;
    case "rename":
      renamePart(writer, edit.at, edit.undo, edit.name);
      break;
    case "doc":
      setStepDoc(writer, edit.at, edit.doc);
      break;
    case "code":
      replaceCode(writer, edit.at, edit.code);
      break;
    case "method":
      replaceMethod(writer, edit.at, edit.undo, edit.code);
      break;
    case "insert":
      insertPart(writer, edit.place, edit.part);
      break;
    case "move":
      movePart(writer, edit);
      break;
    case "wrap":
      wrapParts(writer, edit);
      break;
    case "unwrap":
      unwrapPart(writer, edit.at);
      break;
    case "field":
      if (edit.in === "values") setColumn(writer, edit);
      else editValue(writer, edit);
      break;
    case "condition":
    case "over":
    case "lock-value":
    case "whole":
    case "request":
    case "argument":
      editValue(writer, edit);
      break;
    case "where":
    case "connective":
    case "arrange":
    case "no-row":
    case "conflict":
    case "conflict-form":
    case "table":
    case "kept":
    case "virtual-add":
    case "virtual-remove":
    case "limit":
    case "offset":
    case "summed":
    case "aggregate":
      editDatabase(writer, edit);
      break;
    case "case-add":
    case "case-label":
    case "case-remove":
      editCase(writer, edit);
      break;
    case "workflow-name":
    case "workflow-description":
    case "workflow-rollback":
    case "workflow-caller":
    case "workflow-one-at-a-time":
    case "workflow-event":
    case "workflow-route":
    case "workflow-start":
    case "workflow-declares":
      editWorkflowSetting(writer, edit);
      break;
    case "constraints":
      constrainField(writer, edit);
      break;
    case "field-add":
    case "field-add-in":
    case "field-name":
    case "field-type":
    case "field-array":
    case "field-optional":
    case "field-describe":
    case "field-remove":
      editField(writer, edit);
      break;
    case "rule-add":
    case "rule-check":
    case "rule-message":
    case "rule-remove":
      editRule(writer, edit);
      break;
    case "column-add":
    case "column-optional":
    case "column-remove":
    case "column-name":
    case "documentation":
    case "column-constraints":
    case "column-unique":
    case "column-private":
    case "column-default":
    case "column-type":
    case "index-add":
    case "index-remove":
    case "check-add":
    case "check-remove":
      editTable(writer, edit);
      break;
    default:
      editSetting(writer, edit);
  }
}

/** The edits that may change what a workflow's steps emit or wait for. */
const CHANGES_STEPS = new Set<Edit["kind"]>([
  "insert",
  "remove",
  "code",
  "method",
  "emit-event",
  "wait-event",
  "launch-workflow",
  "lock-scope",
  "lock-value",
]);

/**
 * Edits a part of a workflow in the text of its file (ADR 0019, revised): the changes to make, or
 * why it cannot be made. The text must be the one the outline was read in. An edit of its steps
 * keeps what its decorator says it emits and waits for in step with them (`syncDeclared`), the
 * events named with `elements`, the index of the branch; never at the cost of the edit itself.
 */
export function editWorkflow(
  path: string,
  text: string,
  edit: Edit,
  elements: readonly KnownElement[] = [],
): EditResult {
  // A route of a controller has its own writer: no workflow in the file.
  if (isControllerEdit(edit)) {
    const done = editController(path, text, edit);
    // Whatever the caller says of the columns, a block never gives a route a secret one.
    if ("changes" in done) {
      try {
        checkSecrets(path, text, applyChanges(text, done.changes), elements);
      } catch (error) {
        if (error instanceof Refusal) return { refused: error.message };
        throw error;
      }
    }
    return done;
  }
  // A block of a route taken off from a drawer or a menu of the parts: the writer of the routes
  // does it, which also gives back what the route returned of it; what is not a block is a part.
  if (edit.kind === "remove" && !edit.undo && CONTROLLER_FILE.test(path)) {
    const route = routeWorkflowsIn(path, sourceOf(text)).find((each) =>
      each.indexed.outline.some((node) => node.at.from === edit.at),
    );
    const trigger = route?.indexed.trigger;
    if (trigger?.type === "http" && trigger.method) {
      const done = editController(path, text, {
        kind: "route-block-remove",
        route: `${trigger.method} ${trigger.path}`,
        at: edit.at,
      });
      if (!("refused" in done)) return done;
    }
  }
  const first = editWorkflowOnce(path, text, edit, elements);
  if ("changes" in first || !CONTROLLER_FILE.test(path) || !RETURN_REFUSALS.has(first.refused)) {
    return first;
  }
  // A part that is the value of a `return` (`return await this.workflows.run(…)`) is put in a
  // variable first, and the edit is made on that: a route's normal shape (#1920).
  return retryAfterSplittingReturn(path, text, edit, elements) ?? first;
}

const RETURN_REFUSALS = new Set([say("part.inExpression"), say("part.groupExpression")]);

/** The offsets `edit` holds, moved by `map`: where the parts are in the text it is made on. */
function mapOffsets(edit: Edit, map: (offset: number) => number): Edit {
  const out = { ...edit } as Record<string, unknown>;
  for (const key of ["at", "last"]) {
    if (typeof out[key] === "number") out[key] = map(out[key]);
  }
  const place = out.place as Record<string, unknown> | undefined;
  if (place) {
    out.place = {
      ...place,
      ...(typeof place.after === "number" ? { after: map(place.after) } : {}),
      ...(typeof place.first === "number" ? { first: map(place.first) } : {}),
    };
  }
  return out as Edit;
}

function retryAfterSplittingReturn(
  path: string,
  text: string,
  edit: Edit,
  elements: readonly KnownElement[],
): EditResult | undefined {
  if (!("at" in edit) || typeof edit.at !== "number") return undefined;
  const source = sourceOf(text);
  let statement: SyntaxNode | null = source.top.resolveInner(edit.at, 1);
  while (statement && statement.name !== "ReturnStatement" && statement.name !== "Block") {
    statement = statement.parent;
  }
  if (statement?.name !== "ReturnStatement") return undefined;
  const value = statement.firstChild?.nextSibling;
  if (!value) return undefined;
  const taken = new Set(text.match(/\b[A-Za-z_$][\w$]*\b/g));
  let name = "result";
  for (let number = 2; taken.has(name); number++) name = `result${number}`;
  const line = text.slice(text.lastIndexOf("\n", statement.from) + 1, statement.from);
  const indent = line.match(/^\s*/)![0];
  const lead = `const ${name} = `;
  const rest = text.slice(value.from, statement.to).replace(/;?$/, "");
  const split = `${lead}${rest};\n${indent}return ${name};`;
  const text2 = text.slice(0, statement.from) + split + text.slice(statement.to);
  // The part is now the declaration: where the reader puts it, not where the call was.
  const moved = routeWorkflowsIn(path, sourceOf(text2))
    .flatMap((route) => route.indexed.outline)
    .find(
      (node) =>
        node.kind !== "return" &&
        node.at.from >= statement.from &&
        node.at.from < statement.from + split.length,
    );
  if (!moved) return undefined;
  const grown = split.length - (statement.to - statement.from);
  const done = editWorkflowOnce(
    path,
    text2,
    mapOffsets(edit, (offset) =>
      offset < statement.from ? offset : offset < statement.to ? moved.at.from : offset + grown,
    ),
    elements,
  );
  if ("refused" in done) return undefined;
  const final = applyChanges(text2, done.changes);
  // One change from the text given, whatever the two steps wrote: the caller applies it to that.
  let head = 0;
  while (head < text.length && head < final.length && text[head] === final[head]) head++;
  let tail = 0;
  while (
    tail < text.length - head &&
    tail < final.length - head &&
    text[text.length - 1 - tail] === final[final.length - 1 - tail]
  ) {
    tail++;
  }
  return {
    changes: [
      { from: head, to: text.length - tail, insert: final.slice(head, final.length - tail) },
    ],
  };
}

function editWorkflowOnce(
  path: string,
  text: string,
  edit: Edit,
  elements: readonly KnownElement[],
): EditResult {
  try {
    const writer = new Writer(path, text);
    writer.elements = elements;
    make(writer, edit);
    writePasses(writer);
    const made = guarded(text, writer.changes, writer.source);
    if ("refused" in made) return made;
    if (CONTROLLER_FILE.test(path))
      checkSecrets(path, text, applyChanges(text, made.changes), elements);
    if (!CHANGES_STEPS.has(edit.kind)) return made;
    const own = writer.changes.length;
    try {
      syncDeclared(writer, applyChanges(text, made.changes), elements);
    } catch (error) {
      // A declaration it cannot write leaves it as it is: the index warns of the gap.
      if (!(error instanceof Refusal)) console.error(error);
      return made;
    }
    if (writer.changes.length === own) return made;
    const synced = guarded(text, writer.changes, writer.source);
    return "refused" in synced ? made : synced;
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    // A mistake of the writer: better no edit than a broken file, or an editor left waiting.
    console.error(error);
    return { refused: say("edit.notHere") };
  }
}

/** The changes, and the zod of the field they give; or why it cannot be written, in French. */
export type FieldEditResult = { changes: TextChange[]; code: string } | { refused: string };

/**
 * Writes the constraints of a field of a zod schema in the text of its file (G3), as
 * {@link editWorkflow} does, and gives the field's zod after them: what the popover shows.
 */
export function editFieldConstraints(
  path: string,
  text: string,
  edit: FieldConstraintsEdit,
): FieldEditResult {
  const result = editWorkflow(path, text, { kind: "constraints", ...edit });
  if ("refused" in result) return result;
  const grown = result.changes.reduce(
    (sum, change) => sum + change.insert.length - (change.to - change.from),
    0,
  );
  // The field as it was before this edit: changed since it was read, as long as it says now.
  const { node } = constrainedField(sourceOf(text), edit);
  const before = node ? node.to - node.from : edit.code.length;
  const after = applyChanges(text, result.changes);
  return { ...result, code: after.slice(edit.at, edit.at + before + grown) };
}

/**
 * The name a new part gives: the method of a step, the key of a sleep, a wait or a group, the item
 * of a loop, the field that holds the function a call calls.
 */
function nameOf(part: NewPart): string | undefined {
  switch (part.kind) {
    case "step":
      return part.name;
    case "call":
      return part.field;
    case "sleep":
    case "wait":
    case "group":
    case "transaction":
      return part.key;
    case "for":
      return part.item;
    default:
      return undefined;
  }
}

function named(part: NewPart, name: string): NewPart {
  switch (part.kind) {
    case "step":
      return { ...part, name };
    case "call":
      return { ...part, field: name };
    case "sleep":
    case "wait":
    case "group":
    case "transaction":
      return { ...part, key: name };
    case "for":
      return { ...part, item: name };
    default:
      return part;
  }
}

/** The numbers tried after a name: `callHttp2` up to this one. */
const LAST_NUMBER = 99;

/**
 * A new part with the first of its names that is free where it goes, as the writer checks it: its
 * own name, or that name numbered from 2 (`callHttp2`). The editor gives a new part a name of its
 * own instead of asking one (P7 of the big test). A part with no name, or refused for something
 * else than its name, comes back as it is: adding it says why.
 */
export function freeNamed(path: string, text: string, place: PartPlace, part: NewPart): NewPart {
  const name = nameOf(part);
  if (name === undefined) return part;
  const fits = (candidate: string) =>
    !(
      "refused" in editWorkflow(path, text, { kind: "insert", place, part: named(part, candidate) })
    );
  if (fits(name)) return part;
  // A name no code is written with: refused even so, it is the place or the rest of the part.
  if (!fits(`${name}$free`)) return part;
  for (let number = 2; number <= LAST_NUMBER; number++) {
    if (fits(`${name}${number}`)) return named(part, `${name}${number}`);
  }
  return part;
}

/**
 * The changes of an edit, two insertions at one place made one; refused when they overlap or
 * leave the text with more nodes the parser cannot read than it had.
 */
export function guarded(
  text: string,
  changes: readonly TextChange[],
  source = sourceOf(text),
): EditResult {
  const merged = mergeAt(changes);
  if (!merged || parseErrors(sourceOf(applyChanges(text, merged))) > parseErrors(source)) {
    return { refused: BREAKS_CODE() };
  }
  return { changes: merged };
}

/** Two insertions at one place become one, in the order they were made; none when some overlap. */
function mergeAt(changes: readonly TextChange[]): TextChange[] | undefined {
  const merged: TextChange[] = [];
  for (const change of changes) {
    const atSamePlace = merged.find(
      (other) =>
        other.from === change.from && other.to === change.from && change.to === change.from,
    );
    if (atSamePlace) atSamePlace.insert += change.insert;
    else merged.push({ ...change });
  }
  const sorted = merged.toSorted((a, b) => a.from - b.from || a.to - b.to);
  const overlap = sorted.some((change, index) => {
    const next = sorted[index + 1];
    return next !== undefined && next.from < change.to;
  });
  return overlap ? undefined : sorted;
}
