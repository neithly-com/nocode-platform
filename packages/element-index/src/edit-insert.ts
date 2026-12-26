import type { SyntaxNode } from "@lezer/common";

import type { Imported, NewPart, PartPlace } from "./edit";
import { ensureImport, importsFor, LINE_WIDTH, syncImports } from "./edit-imports";
import {
  checkMethodName,
  checkSiblings,
  checkVariable,
  prefixAt,
  transactionAt,
} from "./edit-names";
import {
  checkDuration,
  checkExpression,
  checkKey,
  checkMethod,
  checkStatus,
  codeStatement,
  IDENTIFIER,
  indentOf,
  linesOf,
  quoted,
  refuse,
  restIsBlank,
  statementOf,
  type Writer,
} from "./edit-writer";
import { lockDefault } from "./lock-value";
import { importsOf, type WorkflowIn } from "./read-file";
import { say } from "./say";
import { readableColumnsOf } from "./step-secrets";
import { argumentsOf, children, ifBranches, importedBy, switchCases } from "./syntax";
import type { FieldType, OutlineNode } from "./types";
import { EXTENSIONS_MODULE, functionParts } from "./workflow";

// Adding a part: its statement, written at the indentation of where it goes, the method of a new
// step, and what it imports.

/** The branches each part that holds others has: none for a group, a transaction or a loop, whose block is one. */
const BRANCHES: Partial<Record<OutlineNode["kind"], readonly string[]>> = {
  group: [],
  transaction: [],
  for: [],
  try: ["try", "catch", "finally"],
  if: ["then", "else"],
};

/** Why each part a transaction does not take is refused in one. */
export const IN_TRANSACTION = {
  sleep: "part.transactionSleep",
  wait: "part.transactionWait",
  launch: "part.transactionLaunch",
  transaction: "part.transactionNested",
} as const;

/** Where the lines of a part go: what is seen from there, and what writes them there. */
export interface Destination {
  workflow: WorkflowIn;
  run: SyntaxNode;
  /** What its names are looked up from: its block, or the statement a clause is added to. */
  scope: SyntaxNode;
  /** The block they go in, or the switch of their case; none for a clause made for them. */
  block: SyntaxNode | undefined;
  /** The clause made for them, where the part has none yet. */
  clause?: "catch" | "finally" | "else" | undefined;
  /** Where they go, after the parts before them. */
  at: number;
  /** The indentation `write` gives each line. */
  indent: string;
  write: (lines: string[]) => void;
}

/** The place of a new part, or of parts that move, refused where nothing can go. */
export function destinationOf(writer: Writer, place: PartPlace): Destination {
  if ("after" in place) {
    if (place.undo) {
      writer.part(place.after, true);
      refuse(say("part.afterUndo"));
    }
    const { node, workflow } = writer.part(place.after);
    const statement = anchorOf(writer, place.after, node);
    const block = statement.parent ?? statement;
    return {
      workflow,
      run: writer.runOf(workflow),
      scope: block,
      block,
      at: statement.to,
      indent: indentOf(writer.lineAt(statement.from).text),
      write: (lines) => insertAfter(writer, statement, lines),
    };
  }
  if ("last" in place || place.first === "run") {
    // `run` itself: that of the first workflow of the file.
    const route = "route" in place ? place.route : undefined;
    const workflow =
      (route === undefined
        ? writer.workflows[0]
        : writer.workflows.find((each) => each.indexed.at.from === route)) ??
      refuse(say("workflow.noneInFile"));
    const run = writer.runOf(workflow);
    const block = writer.bodyOf(run);
    const outer = indentOf(writer.lineAt(run.from).text);
    const last = "last" in place ? children(block).at(-1) : undefined;
    return {
      workflow,
      run,
      scope: block,
      block,
      at: last ? (endsRun(last) ? last.from : last.to) : block.from + 1,
      indent: last ? indentOf(writer.lineAt(last.from).text) : outer + writer.unit,
      write: (lines) =>
        last ? insertLast(writer, last, outer, lines) : insertFirst(writer, block, outer, lines),
    };
  }
  const { node, workflow } = writer.part(place.first);
  const target = blockFor(writer, place.first, place.branch, node);
  return {
    workflow,
    run: writer.runOf(workflow),
    scope: target.scope,
    block: target.clause ? undefined : target.scope,
    clause: target.clause,
    at: target.block ? target.block.from + 1 : (target.after ?? target.label.to),
    indent: target.outer + writer.unit,
    write: (lines) => {
      if (target.block) insertFirst(writer, target.block, target.outer, lines);
      else if (target.clause) addClause(writer, target.clause, target.after, target.outer, lines);
      else insertInCase(writer, target.label, target.outer, lines);
    },
  };
}

export function insertPart(writer: Writer, place: PartPlace, asked: NewPart) {
  const destination = destinationOf(writer, place);
  const { workflow } = destination;
  // A lock with no value yet takes one the code has there.
  const part =
    asked.kind === "lock" && asked.value === undefined
      ? { ...asked, ...lockDefault(workflow, writer.source.text, destination.at) }
      : asked;
  checkClass(workflow, part);
  checkPart(writer, workflow, part, destination);
  // A call goes through the field of its function, which the class may have already.
  destination.write(statementLines(part, workflow));
  const imports = importsFor(part);
  if (part.kind === "step" && workflow.body) {
    const field = isDatabaseStep(part) ? databaseField(writer, workflow, imports) : undefined;
    addStepMethod(writer, workflow, part, field);
  }
  if (part.kind === "call" && fieldOf(workflow, part.function) === undefined) {
    inject(writer, workflow, `private readonly ${part.field}: ${part.function.local}`);
  }
  // The names of one module in one change: two changes of the same braces would overlap. In the
  // order of their modules: new lines at one place are written in the order they are made.
  const byModule = new Map<string, string[]>();
  for (const [name, module] of imports) {
    byModule.set(module, [...(byModule.get(module) ?? []), name]);
  }
  for (const [module, names] of [...byModule].toSorted(([a], [b]) => a.localeCompare(b))) {
    if (names.length === 1) ensureImport(writer, names[0] as string, module);
    else syncImports(writer, [], names, module);
  }
}

type DatabaseStep = Extract<NewPart, { table: Imported }>;

const isDatabaseStep = (part: NewPart): part is DatabaseStep =>
  part.kind === "step" && "table" in part;

/** Whether a new step keeps what it gives under its name: a row, rows, or a number. */
const keepsWhatItGives = (part: NewPart) =>
  part.kind === "step" &&
  (part.does === "read" ||
    part.does === "list" ||
    part.does === "count" ||
    part.does === "sum" ||
    part.does === "node");

/**
 * An empty value of a field of a node's input, for its drawer to change. None for a choice, a date
 * or code: the call does not type check until the field is given (ADR 0068).
 */
const EMPTY: Partial<Record<FieldType, string>> = {
  text: '""',
  number: "0",
  boolean: "false",
  object: "{}",
};

/** Where the workflows of an application take the database, as the generator imports it. */
const WORKFLOWS_MODULE = "#src/workflows/workflows.module";
/** What the database is typed with, and where from. */
const DATABASE_TYPE = "Db";
const DATABASE_MODULE = "@repo/db";

/**
 * The field of the class typed `Db` that a database step queries: the one it has, or `db`,
 * injected by its constructor as the generator writes it, in a constructor added before `run` or
 * as a parameter of its own. What that needs imported goes into `imports`.
 */
function databaseField(writer: Writer, workflow: WorkflowIn, imports: [string, string][]) {
  const { klass } = workflow;
  for (const [name, type] of klass.fields) if (type.local === DATABASE_TYPE) return name;
  const name = "db";
  if (klass.fields.has(name) || klass.methods.has(name)) {
    refuse(say("workflow.dbField"));
  }
  inject(writer, workflow, `@Inject(WORKFLOW_DB) private readonly ${name}: ${DATABASE_TYPE}`);
  imports.push(["Inject", "@nestjs/common"], ["WORKFLOW_DB", WORKFLOWS_MODULE]);
  // A type only: the file may import it already, unused until now.
  const typed = writer.source.top
    .getChildren("ImportDeclaration")
    .some((declaration) =>
      importedBy(declaration).some((node) => writer.source.of(node) === DATABASE_TYPE),
    );
  if (!typed) imports.push([`type ${DATABASE_TYPE}`, DATABASE_MODULE]);
  return name;
}

/**
 * A parameter of the constructor of a workflow's class, which Nest injects: one more after those
 * it has, or a constructor added before `run`.
 */
function inject(writer: Writer, workflow: WorkflowIn, parameter: string) {
  const body = writer.classOf(workflow);
  const constructor = body.getChildren("MethodDeclaration").find((method) => {
    const named = method.getChild("PropertyDefinition");
    return named !== null && writer.source.of(named) === "constructor";
  });
  const list = constructor?.getChild("ParamList");
  if (list) {
    const last = children(list).at(-1);
    const at = last ? last.to : list.from + 1;
    writer.change(at, at, last ? `, ${parameter}` : parameter);
  } else {
    const run = writer.runOf(workflow);
    const line = writer.lineAt(run.from);
    writer.change(line.from, line.from, `${indentOf(line.text)}constructor(${parameter}) {}\n\n`);
  }
}

/** The field of the class that holds `type`, injected by its constructor; none if none does. */
function fieldOf(workflow: WorkflowIn, type: Imported) {
  for (const [name, held] of workflow.klass.fields) if (held.local === type.local) return name;
  return undefined;
}

/** A step written as a method, or a call to a function, goes only in a class. */
function checkClass(workflow: WorkflowIn, part: NewPart) {
  if (workflow.body) return;
  if (part.kind === "step") refuse(say("part.stepNeedsClass"));
  if (part.kind === "call") refuse(say("part.functionNeedsClass"));
}

/**
 * What a new part must be to be written: names free where they go (`scope`, a block or the
 * statement a clause is added to, in `run`), a key no other part of its block of keys has (that
 * of `at`, where it is written), code that reads as one expression, settings the engine takes.
 */
function checkPart(
  writer: Writer,
  workflow: WorkflowIn,
  part: NewPart,
  where: { scope: SyntaxNode; run: SyntaxNode; at: number },
) {
  const { scope, run, at } = where;
  const imported = importsFor(part).map(([name]) => name);
  const siblings = (key: string) => checkSiblings(workflow, key, [prefixAt(workflow, at)]);
  // A workflow HTTP runs in the request (design, section 4): the reader refuses a pause there
  // (`wait-in-http`), so the writer does not add one.
  if ((part.kind === "sleep" || part.kind === "wait") && workflow.indexed.trigger.type === "http") {
    refuse(part.kind === "sleep" ? say("part.httpSleep") : say("part.httpWait"));
  }
  // Nor in a transaction, which stays open while its block runs (ADR 0062).
  if (
    (part.kind === "sleep" ||
      part.kind === "wait" ||
      part.kind === "launch" ||
      part.kind === "transaction") &&
    transactionAt(workflow, at) !== undefined
  ) {
    refuse(say(IN_TRANSACTION[part.kind]));
  }
  switch (part.kind) {
    case "step":
      if (workflow.body) checkMethodName(writer, workflow, part.name);
      siblings(part.name);
      if (part.does === "http") checkMethod(part.method);
      // Another file of the project may export that name: ensureImport would take it for this one.
      if (part.does === "node" && part.call) {
        const { object } = part.call;
        const from = importsOf(writer.source)[object];
        if (from !== undefined && from !== EXTENSIONS_MODULE) {
          refuse(say("file.importsName", { name: object }));
        }
      }
      if (isDatabaseStep(part)) {
        if (!IDENTIFIER.test(part.table.local)) {
          refuse(say("database.notTable", { name: part.table.local }));
        }
        // What a read gives is kept under its name, for the steps after it.
        if (keepsWhatItGives(part)) checkVariable(writer, part.name, scope, run, imported);
        if (part.does === "delete") {
          if (part.key === undefined) {
            refuse(say("database.deleteNeedsCondition"));
          }
          if (!IDENTIFIER.test(part.key)) refuse(say("database.notColumn", { name: part.key }));
        }
        if (part.does === "sum") {
          if (part.column === "") refuse(say("database.totalNeedsColumn"));
          if (!IDENTIFIER.test(part.column)) {
            refuse(say("database.notColumn", { name: part.column }));
          }
        }
      }
      break;
    case "sleep":
      checkKey(part.key);
      siblings(part.key);
      checkDuration(part.duration, "duration");
      break;
    case "group":
    case "transaction":
      checkKey(part.key);
      siblings(part.key);
      break;
    case "wait":
      checkVariable(writer, part.key, scope, run, imported);
      siblings(part.key);
      if (part.timeout !== undefined) checkDuration(part.timeout, "delay");
      break;
    case "return":
      if (part.value !== undefined && !IDENTIFIER.test(part.value)) {
        refuse(say("name.identifier", { name: part.value }));
      }
      break;
    case "for":
      checkVariable(writer, part.item, scope, run, imported);
      checkExpression(part.over, say("valueName.list"));
      break;
    case "if":
    case "while":
      checkExpression(part.condition, say("valueName.condition"));
      break;
    case "switch":
      checkExpression(part.subject, say("valueName.subject"));
      break;
    case "fail":
      checkStatus(part.status);
      break;
    case "lock":
      // Outside a block the engine would let the lock go at once: the part is not offered there.
      if (transactionAt(workflow, at) === undefined) refuse(say("part.lockOutsideTransaction"));
      if (!IDENTIFIER.test(part.scope)) refuse(say("part.lockScope", { name: part.scope }));
      checkExpression(part.value!, say("valueName.lockValue"));
      break;
    case "launch":
      if (part.workflow.trim() === "" || /[\n\r]/.test(part.workflow)) {
        refuse(say("part.notWorkflow", { name: part.workflow }));
      }
      break;
    case "call":
      if (!IDENTIFIER.test(part.function.local) || !IDENTIFIER.test(part.method)) {
        refuse(say("part.notFunctionStep", { function: part.function.local, method: part.method }));
      }
      // A new field of the class: a name no member has.
      if (fieldOf(workflow, part.function) === undefined) {
        checkMethodName(writer, workflow, part.field);
      }
      break;
    default:
      break;
  }
}

/** The lines of the statement a new part is, without their indentation. */
function statementLines(part: NewPart, workflow: WorkflowIn): string[] {
  switch (part.kind) {
    case "call":
      return [`await this.${fieldOf(workflow, part.function) ?? part.field}.${part.method}();`];
    case "step":
      return keepsWhatItGives(part)
        ? [`const ${part.name} = await this.${part.name}();`]
        : [`await this.${part.name}();`];
    case "sleep":
      return [`await sleep(${quoted(part.duration)}, { key: ${quoted(part.key)} });`];
    case "wait": {
      const options = [
        `key: ${quoted(part.key)}`,
        ...(part.timeout ? [`timeout: ${quoted(part.timeout)}`] : []),
      ];
      return [`const ${part.key} = await waitFor(${part.event.local}, { ${options.join(", ")} });`];
    }
    case "emit":
      return [`await emit(${part.event.local}, {});`];
    case "launch":
      return [`await launch(${quoted(part.workflow)}, {});`];
    case "lock":
      return [`await lock(${quoted(part.scope)}, ${part.value});`];
    case "return":
      return [`return ${part.value ?? "{}"};`];
    case "fail":
      return [`throw new WorkflowError(${part.status}, ${quoted(part.message)});`];
    case "group":
    case "transaction":
      return [`await ${part.kind}(${quoted(part.key)}, async () => {});`];
    case "if":
      return [`if (${part.condition}) {`, "}"];
    case "try":
      return ["try {", "} catch {", "}"];
    case "for":
      return [`for (const ${part.item} of ${part.over}) {`, "}"];
    case "while":
      return [`while (${part.condition}) {`, "}"];
    case "switch":
      return [`switch (${part.subject}) {`, "  default:", "}"];
  }
}

/** What ends its block: nothing after it runs. */
export const ENDS = ["ReturnStatement", "ThrowStatement", "ContinueStatement", "BreakStatement"];

/**
 * The statement a new part goes after: refused after one that ends its block (a return, a
 * failure), and after a block of code that ends with one, or with a `continue` or a `break`.
 */
function anchorOf(writer: Writer, at: number, node: OutlineNode): SyntaxNode {
  const ends = say("part.afterEnd");
  if (node.kind === "return" || node.kind === "fail") refuse(ends);
  if (node.kind !== "code") return statementOf(writer, at, node);
  const first = codeStatement(writer, node.at.from);
  const last =
    children(first.parent ?? first)
      .filter((statement) => statement.from >= first.from && statement.to <= node.at.to)
      .at(-1) ?? first;
  if (ENDS.includes(last.name)) refuse(ends);
  return last;
}

/**
 * Lines after a statement, at its indentation: on the next line, or right after it when its
 * line goes on with other code (a block that closes on the same line).
 */
function insertAfter(writer: Writer, statement: SyntaxNode, lines: string[]) {
  const indent = indentOf(writer.lineAt(statement.from).text);
  const written = lines.map((line) => `\n${indent}${line}`).join("");
  const at = restIsBlank(writer, statement.to) ? writer.lineAt(statement.to).to : statement.to;
  writer.change(at, at, written);
}

/** Whether a statement ends `run`: a new part goes before it, not after. */
const endsRun = (last: SyntaxNode) =>
  last.name === "ReturnStatement" || last.name === "ThrowStatement";

/** Lines after `last`, the last statement of `run`, or before the return or the failure it is. */
function insertLast(writer: Writer, last: SyntaxNode, outer: string, lines: string[]) {
  if (!endsRun(last)) {
    insertAfter(writer, last, lines);
    return;
  }
  const own = linesOf(writer, last);
  if (own) {
    const indent = indentOf(writer.lineAt(last.from).text);
    writer.change(own.from, own.from, lines.map((line) => `${indent}${line}\n`).join(""));
    return;
  }
  const indent = outer + writer.unit;
  writer.change(last.from, last.from, lines.map((line) => `${line}\n${indent}`).join(""));
}

/**
 * The block of the part at `at` a new part goes first in, made if missing (a `catch`, a
 * `finally`, an `else`); `scope`, where its names are seen from. A branch the part does not
 * have is refused.
 */
function blockFor(
  writer: Writer,
  at: number,
  branch: string | undefined,
  node: OutlineNode,
):
  | { block: SyntaxNode; outer: string; scope: SyntaxNode; clause?: undefined; after?: undefined }
  | {
      block?: undefined;
      clause: "catch" | "finally" | "else";
      after: number;
      outer: string;
      scope: SyntaxNode;
      label?: undefined;
    }
  // A case of a switch whose statements are not in braces: they follow its last label.
  | {
      block?: undefined;
      clause?: undefined;
      after?: undefined;
      label: SyntaxNode;
      outer: string;
      scope: SyntaxNode;
    } {
  const branches =
    node.kind === "switch" ? node.cases.map((_, index) => `case:${index}`) : BRANCHES[node.kind];
  if (!branches) refuse(say("part.holdsNone"));
  if (branch !== undefined && !branches.includes(branch)) {
    refuse(say("part.noBranch", { branch }));
  }
  switch (node.kind) {
    case "group":
    case "transaction": {
      const call = writer.syntaxAt(at, "CallExpression");
      // The engine's `group(key, fn)` has its function second, a route's own transaction first.
      const [fn] = argumentsOf(call).filter((each) => functionParts(each, writer.source));
      const body = functionParts(fn, writer.source)?.body;
      if (body?.name !== "Block") {
        refuse(say("part.groupExpression"));
      }
      return { block: body, outer: indentOf(writer.lineAt(call.from).text), scope: body };
    }
    case "switch": {
      const statement = writer.syntaxAt(at, "SwitchStatement");
      const found = switchCases(statement)[Number(branch?.slice("case:".length))];
      if (!found) refuse(say("part.noBranch", { branch: branch ?? "none" }));
      const braced = found.statements.length === 1 ? found.statements[0] : undefined;
      // `case "a": { … }`: the new part goes first in the braces.
      if (braced?.name === "Block") {
        return { block: braced, outer: indentOf(writer.lineAt(braced.from).text), scope: braced };
      }
      const label = found.labels.at(-1) as SyntaxNode;
      return { label, outer: indentOf(writer.lineAt(label.from).text), scope: statement };
    }
    case "for": {
      const statement = writer.syntaxAt(at, "ForStatement", "WhileStatement", "DoStatement");
      const block = statement.getChild("Block") ?? refuse(say("part.loopNoBlock"));
      return { block, outer: indentOf(writer.lineAt(statement.from).text), scope: block };
    }
    case "try": {
      const statement = writer.syntaxAt(at, "TryStatement");
      const outer = indentOf(writer.lineAt(statement.from).text);
      const tried = statement.getChild("Block") ?? refuse(say("part.tryNoBlock"));
      const caught = statement.getChild("CatchClause");
      const always = statement.getChild("FinallyClause");
      if (branch === "catch") {
        const block = caught?.getChild("Block");
        return block
          ? { block, outer, scope: block }
          : { clause: "catch", after: tried.to, outer, scope: statement };
      }
      if (branch === "finally") {
        const block = always?.getChild("Block");
        return block
          ? { block, outer, scope: block }
          : { clause: "finally", after: (caught ?? tried).to, outer, scope: statement };
      }
      return { block: tried, outer, scope: tried };
    }
    case "if": {
      const statement = writer.syntaxAt(at, "IfStatement");
      const outer = indentOf(writer.lineAt(statement.from).text);
      const { thenBranch: then, elseBranch: otherwise } = ifBranches(statement);
      if (!then) refuse(say("part.ifNoBlock"));
      if (branch === "else") {
        if (!otherwise) return { clause: "else", after: then.to, outer, scope: statement };
        if (otherwise.name !== "Block") {
          refuse(say("part.otherwiseIsIf"));
        }
        return { block: otherwise, outer, scope: otherwise };
      }
      if (then.name !== "Block") refuse(say("part.ifNoBlock"));
      return { block: then, outer, scope: then };
    }
    default:
      return refuse(say("part.holdsNone"));
  }
}

/**
 * Lines first in a block, one level in from the line the block opens on; under the `//` comment
 * that line ends with, which stays where it is.
 */
function insertFirst(writer: Writer, block: SyntaxNode, outer: string, lines: string[]) {
  const indent = outer + writer.unit;
  const written = lines.map((line) => `\n${indent}${line}`).join("");
  const opening = writer.lineAt(block.from);
  const remark =
    restIsBlank(writer, block.from + 1) &&
    writer.text.slice(block.from + 1, opening.to).trim() !== "";
  const empty = writer.text.slice(block.from + 1, block.to - 1).trim() === "";
  if (remark) writer.change(opening.to, opening.to, written);
  else if (empty) writer.change(block.from + 1, block.to - 1, `${written}\n${outer}`);
  else writer.change(block.from + 1, block.from + 1, written);
}

/** Lines first in a case of a switch, one level in from its label (`outer` is the indentation of the label). */
function insertInCase(writer: Writer, label: SyntaxNode, outer: string, lines: string[]) {
  const indent = outer + writer.unit;
  const written = lines.map((line) => `\n${indent}${line}`).join("");
  // Under the comment its label's line ends with, which stays where it is; right after the label
  // when code follows it on its line (`case "a": go(); break;`), or the part would come last.
  const at = restIsBlank(writer, label.to) ? writer.lineAt(label.to).to : label.to;
  writer.change(at, at, written);
}

/** A `catch`, `finally` or `else` the statement lacks, with the lines in it. */
function addClause(
  writer: Writer,
  clause: "catch" | "finally" | "else",
  after: number,
  outer: string,
  lines: string[],
) {
  const indent = outer + writer.unit;
  const inner = lines.map((line) => `\n${indent}${line}`).join("");
  writer.change(after, after, ` ${clause} {${inner}\n${outer}}`);
}

/** The method of a new step: after the last step of the class, or after `run`. */
function addStepMethod(
  writer: Writer,
  workflow: WorkflowIn,
  part: Extract<NewPart, { kind: "step" }>,
  /** The field typed `Db` a database step queries. */
  field: string | undefined,
) {
  const { unit } = writer;
  const after =
    [...workflow.klass.steps.values()].at(-1)?.node ??
    workflow.klass.methods.get("run") ??
    refuse(say("workflow.noRun"));
  const member = indentOf(writer.lineAt(after.from).text);
  const inner = member + unit;
  const body = (...statements: string[]) => [
    `async ${part.name}() {`,
    ...statements.map((statement) => `${unit}${statement}`),
    "}",
  ];
  const db = `this.${field}`;
  let lines: string[];
  switch (part.does) {
    case "http":
      lines = body(
        `return httpRequest({ method: ${quoted(part.method)}, url: ${quoted(part.url)} });`,
      );
      break;
    // The first row, or null: the journal keeps what a step gives, and keeps no undefined.
    case "read":
      lines = body(
        ...readQuery(writer, db, part.table.local, "const [row] =", "limit(1)", inner),
        "return row ?? null;",
      );
      break;
    // A hundred rows at most: the journal keeps what a step gives, and its drawer says so.
    case "list":
      lines = body(
        ...readQuery(writer, db, part.table.local, "const rows =", "limit(100)", inner),
        "return rows;",
      );
      break;
    // A number, 0 when no row is there: a total of no row is null in SQL, and the steps after it
    // compare a number. Drizzle gives a total as a text, `mapWith(Number)` makes it one.
    case "count":
    case "sum": {
      const table = part.table.local;
      const [key, asked] =
        part.does === "count"
          ? ["count", "count()"]
          : ["total", `sum(${table}.${part.column}).mapWith(Number)`];
      const single = `const [row] = await ${db}.select({ ${key}: ${asked} }).from(${table});`;
      const query =
        inner.length + single.length <= LINE_WIDTH
          ? [single]
          : [
              `const [row] = await ${db}`,
              `${unit}.select({ ${key}: ${asked} })`,
              `${unit}.from(${table});`,
            ];
      lines = body(...query, `return row?.${key} ?? 0;`);
      break;
    }
    case "insert":
      lines = body(
        part.upsert
          ? // The row with the same `id` is "updated" to what it is: valid, so the step runs when
            // added. Drizzle throws "No values to set" on an empty `set` as soon as it builds the
            // query, as an update's `.set({})` does. The drawer gives the key and the columns.
            `await ${db}.insert(${part.table.local}).values({}).onConflictDoUpdate({ target: ${part.table.local}.id, set: { id: ${part.table.local}.id } });`
          : `await ${db}.insert(${part.table.local}).values({});`,
      );
      break;
    // A condition that holds no row, as an update starts with nothing to set: the step deletes no
    // row before its drawer changes the condition, and a delete keeps one (edit-database.ts).
    case "delete":
      lines = body(
        `await ${db}.delete(${part.table.local}).where(inArray(${part.table.local}.${part.key ?? "id"}, []));`,
      );
      break;
    // No condition yet: its drawer says so. Drizzle refuses to set nothing, so it changes no row
    // before a column is given.
    case "update":
      lines = body(`await ${db}.update(${part.table.local}).set({});`);
      break;
    case "node": {
      const given = part.fields.flatMap((field) => {
        const empty = field.array ? "[]" : EMPTY[field.type];
        if (field.optional || empty === undefined) return [];
        return [`${IDENTIFIER.test(field.name) ? field.name : quoted(field.name)}: ${empty}`];
      });
      const input = given.length === 0 ? "{}" : `{ ${given.join(", ")} }`;
      lines = body(
        part.call
          ? `return ${part.call.object}.${part.call.function}(${input});`
          : `return runExtensionNode(${quoted(part.extension)}, ${quoted(part.node)}, ${input});`,
      );
      break;
    }
    default:
      lines = [`async ${part.name}() {}`];
  }
  // A write in its step's transaction, as the generator writes it: its checkpoint and its write
  // land together, and a crash between them does not write it twice. The editor left it out, and
  // its own check then warned of the code it had just written (test of 2026-12-13).
  const decorator =
    part.does === "insert" || part.does === "update" || part.does === "delete"
      ? "@Step({ transactional: true })"
      : "@Step()";
  const written = [decorator, ...lines]
    .map((line) => `\n${line.startsWith(unit) ? inner + line.slice(unit.length) : member + line}`)
    .join("");
  const end = writer.lineAt(after.to).to;
  writer.change(end, end, `\n${written}`);
}

/**
 * The lines of a step that reads a table: `select()` of all its columns, unless some are secret
 * (#1622): the step then names the others, as the routes do, so that a password hash is never kept
 * in the journal of a run nor given back by the route that ends the workflow. Written on a line
 * when it fits (`inner` is what the method indents its statements by), a call a line else.
 */
function readQuery(
  writer: Writer,
  db: string,
  table: string,
  assign: string,
  end: string,
  inner: string,
) {
  const readable = readableColumnsOf(writer, table);
  if (readable === undefined) return [`${assign} await ${db}.select().from(${table}).${end};`];
  if (readable.length === 0) refuse(say("database.noReadable", { name: table }));
  const unit = writer.unit;
  const properties = readable.map((column) => `${column}: ${table}.${column}`);
  const single = `{ ${properties.join(", ")} }`;
  const whole = `${assign} await ${db}.select(${single}).from(${table}).${end};`;
  if (inner.length + whole.length <= LINE_WIDTH) return [whole];
  const select = `${unit}.select(${single})`;
  // The formatter breaks a list of columns too long for its line, a column a line.
  const written =
    inner.length + unit.length + select.length <= LINE_WIDTH
      ? [select]
      : [
          `${unit}.select({`,
          ...properties.map((property) => `${unit}${unit}${property},`),
          `${unit}})`,
        ];
  return [`${assign} await ${db}`, ...written, `${unit}.from(${table})`, `${unit}.${end};`];
}
