import type { SyntaxNode } from "@lezer/common";

import { databaseFieldOf, transactionNamesAt } from "./database";
import type { MoveEdit } from "./edit";
import { inTemplate } from "./edit-code";
import { dropUnusedImports, ensureImport, syncImports } from "./edit-imports";
import { type Destination, destinationOf, ENDS, IN_TRANSACTION } from "./edit-insert";
import { checkVariable, prefixAt, prefixOf, transactionAt } from "./edit-names";
import {
  checkExpression,
  checkKey,
  codeStatement,
  IDENTIFIER,
  indentOf,
  linesOf,
  quoted,
  refuse,
  removeLines,
  same,
  statementOf,
  type Writer,
} from "./edit-writer";
import type { WorkflowIn } from "./read-file";
import { CONTROLLER_FILE } from "./routes";
import { say } from "./say";
import {
  argumentsOf,
  boundBy,
  children,
  findAll,
  readsName,
  switchCases,
  VALUE_DECLARATIONS,
} from "./syntax";
import type { OutlineNode } from "./types";
import { ENGINE_MODULE, functionParts, walkOutline } from "./workflow";

// Moving parts that exist (#1106): somewhere else in `run`, into a new block, or out of a block
// that goes. Their statements move as they are written, with their comments, at the indentation of
// where they go. What they declare must still be known where it is read, and what they read must be
// known where they go: the code would not compile, and the person would find out at the check.

/** Statements that follow each other in one block, and the lines they take. */
interface Range {
  workflow: WorkflowIn;
  block: SyntaxNode;
  statements: SyntaxNode[];
  from: number;
  to: number;
}

const inside = (offset: number, range: { from: number; to: number }) =>
  range.from <= offset && offset < range.to;

/** The statements of a part: one, or those of a block of code. */
function statementsOf(writer: Writer, at: number, node: OutlineNode) {
  if (node.kind !== "code") return [statementOf(writer, at, node)];
  const first = codeStatement(writer, node.at.from);
  return children(first.parent ?? first).filter(
    (statement) => statement.from >= first.from && statement.to <= node.at.to,
  );
}

function rangeOf(writer: Writer, at: number, last = at): Range {
  const { node, workflow } = writer.part(at);
  const end = writer.part(last);
  const first = statementsOf(writer, at, node)[0];
  const final = statementsOf(writer, last, end.node).at(-1);
  const block = first?.parent;
  if (!first || !final?.parent || !block || !same(block, final.parent) || final.to < first.to) {
    return refuse(say("move.apart"));
  }
  const above = linesOf(writer, first);
  const below = linesOf(writer, final);
  if (!above || !below) return refuse(say("edit.notHere"));
  const statements = children(block).filter(
    (statement) => statement.from >= first.from && statement.to <= final.to,
  );
  return { workflow, block, statements, from: above.from, to: below.to };
}

/** The lines of a text, moved from an indentation to another; those of a template are text. */
function reindented(writer: Writer, from: number, to: number, was: string, now: string) {
  let start = from;
  return writer.text
    .slice(from, to)
    .split("\n")
    .map((line) => {
      const at = start;
      start += line.length + 1;
      if (inTemplate(writer.source, at)) return line;
      if (line.trim() === "") return "";
      return now + (line.startsWith(was) ? line.slice(was.length) : line.trimStart());
    })
    .join("\n");
}

// --- Names ---------------------------------------------------------------------------------

/**
 * Where the variable `name` is declared for code at `scope`, up to `run`; none for one of the file,
 * or that nothing declares. The blocks and functions `visibleNames` goes through.
 */
function bindingOf(writer: Writer, name: string, scope: SyntaxNode, run: SyntaxNode) {
  const among = (nodes: SyntaxNode[]) => nodes.find((node) => writer.source.of(node) === name);
  const declaredBy = (statements: SyntaxNode[]) =>
    among(
      statements.filter((statement) => VALUE_DECLARATIONS.has(statement.name)).flatMap(boundBy),
    );
  let inner: SyntaxNode | undefined;
  for (let node: SyntaxNode | null = scope; node; inner = node, node = node.parent) {
    let found: SyntaxNode | undefined;
    if (node.name === "Block") {
      found = declaredBy(children(node));
    } else if (node.name === "SwitchStatement" && inner?.name !== "ParenthesizedExpression") {
      // Its cases are one block, but for those in braces; what it looks at is out of it.
      found = declaredBy(switchCases(node).flatMap(({ statements }) => statements));
    } else if (node.name === "ForStatement") {
      const spec =
        node.getChild("ForOfSpec") ?? node.getChild("ForInSpec") ?? node.getChild("ForSpec");
      found = among(boundBy(spec?.getChild("VariableDeclaration") ?? spec));
    } else if (node.name === "CatchClause") found = among(boundBy(node));
    found ??= among(boundBy(node.getChild("ParamList")));
    if (found) return found;
    if (same(node, run)) return undefined;
  }
  return undefined;
}

/** The name of the innermost part that holds `offset`, when it has one. */
function partNameAt(workflow: WorkflowIn, offset: number) {
  let inner: OutlineNode | undefined;
  walkOutline(workflow.indexed.outline, (node) => {
    if (!inside(offset, node.at)) return;
    if (!inner || node.at.from >= inner.at.from) inner = node;
  });
  return inner && "key" in inner ? inner.key : undefined;
}

/** The names statements declare for the ones after them. */
const declaredIn = (writer: Writer, statements: SyntaxNode[]) =>
  new Set(
    statements
      .filter((statement) => VALUE_DECLARATIONS.has(statement.name))
      .flatMap((statement) => boundBy(statement).map((node) => writer.source.of(node))),
  );

/** What the statements declare is read only where `known` says it still is, or by themselves. */
function checkReaders(writer: Writer, range: Range, known: (reader: SyntaxNode) => boolean) {
  const { source } = writer;
  const run = writer.runOf(range.workflow);
  const declared = declaredIn(writer, range.statements);
  if (declared.size === 0) return;
  for (const reader of findAll(range.block, readsName)) {
    const name = source.of(reader);
    if (!declared.has(name) || inside(reader.from, range) || known(reader)) continue;
    const binding = bindingOf(writer, name, reader, run);
    if (!binding || !inside(binding.from, range)) continue;
    const statement = range.statements.find((one) => inside(binding.from, one));
    const part = partIn(range.workflow, statement) ?? name;
    const by = partNameAt(range.workflow, reader.from);
    refuse(by ? say("move.usedBy", { reader: by, part }) : say("move.usedAfter", { part }));
  }
}

/** The name of the part a statement is (`const paid = await this.pay()`), when it has one. */
function partIn(workflow: WorkflowIn, statement: SyntaxNode | undefined) {
  let name: string | undefined;
  walkOutline(workflow.indexed.outline, (node) => {
    if (statement && name === undefined && "key" in node && inside(node.at.from, statement)) {
      name = node.key;
    }
  });
  return name;
}

/** What the statements read is the same variable where they go, declared before. */
function checkReads(writer: Writer, range: Range, to: Destination) {
  const run = writer.runOf(range.workflow);
  for (const reader of range.statements.flatMap((statement) => findAll(statement, readsName))) {
    const name = writer.source.of(reader);
    const was = bindingOf(writer, name, reader, run);
    if (was && inside(was.from, range)) continue;
    const now = bindingOf(writer, name, to.scope, to.run);
    if (was?.from !== now?.from || (now && now.from > to.at)) {
      refuse(say("move.notKnown", { name }));
    }
  }
}

/** What statements declare is free in a block they were not in. */
function checkFree(writer: Writer, statements: SyntaxNode[], scope: SyntaxNode, run: SyntaxNode) {
  for (const name of declaredIn(writer, statements)) checkVariable(writer, name, scope, run, []);
}

/** What a range declares is free where it goes, in each block between there and its own too. */
function checkFreeAt(writer: Writer, range: Range, to: Destination) {
  for (const name of declaredIn(writer, range.statements)) {
    const taken = bindingOf(writer, name, to.scope, to.run);
    if (taken && !inside(taken.from, range)) refuse(say("name.inRun", { name }));
  }
  // Out of its block, the names of the file count too: what follows may read them.
  if (!inside(to.scope.from, range.block)) checkFree(writer, range.statements, to.scope, to.run);
}

// --- What leaves a block -------------------------------------------------------------------

const FUNCTIONS = new Set([
  "ArrowFunction",
  "FunctionExpression",
  "FunctionDeclaration",
  "MethodDeclaration",
  "Property",
]);
const LOOPS = new Set(["ForStatement", "WhileStatement", "DoStatement"]);

/** What leaves a function or a loop: a switch stops a break, not a continue. */
const LEAVES = {
  ReturnStatement: () => false,
  ContinueStatement: (around: SyntaxNode) => LOOPS.has(around.name),
  BreakStatement: (around: SyntaxNode) =>
    LOOPS.has(around.name) || around.name === "SwitchStatement",
};
type Leave = keyof typeof LEAVES;
const LEAVE_NAMES = Object.keys(LEAVES) as Leave[];

const isFunction = (node: SyntaxNode) =>
  FUNCTIONS.has(node.name) && (node.name !== "Property" || node.getChild("ParamList") !== null);

/** What `leave` would leave, written in `node`, that node included with `itself`. */
function leftBy(node: SyntaxNode, leave: Leave, itself = false) {
  for (let around = itself ? node : node.parent; around; around = around.parent) {
    if (isFunction(around) || LEAVES[leave](around)) return around;
  }
  return undefined;
}

/** The returns, breaks and continues of statements that leave more than the statement they are in. */
const leavesOf = (statements: SyntaxNode[]) =>
  LEAVE_NAMES.filter((leave) =>
    statements.some((statement) =>
      findAll(statement, (node) => node.name === leave).some((node) => {
        const left = leftBy(node, leave);
        return !left || !inside(left.from, statement);
      }),
    ),
  );

/** Whether `leave` leaves the same function or loop from a block and from where it goes. */
function leavesTheSame(block: SyntaxNode, to: Destination, leave: Leave) {
  const one = leftBy(block, leave);
  // The scope of a case is its switch, which a break in it leaves.
  const other = leftBy(to.scope, leave, to.scope.name === "SwitchStatement");
  return one !== undefined && other !== undefined && same(one, other);
}

/** The statements after `at` in a block, or in its case of a switch but a `break`. */
function statementsAfter(block: SyntaxNode, at: number) {
  const of = block.name === "SwitchBody" ? block.parent! : block;
  if (of.name !== "SwitchStatement") {
    return children(block).filter((statement) => statement.from >= at);
  }
  const own = switchCases(of).findLast(({ labels }) => labels[0]!.from < at);
  return (own?.statements ?? []).filter(
    (statement) => statement.from >= at && statement.name !== "BreakStatement",
  );
}

/**
 * Whether something would no longer run after `end`, a return or a failure that goes at `to`: what
 * follows in its block or its case, and what follows a try or, for a failure, a group around it. A
 * failure a try catches lets what follows the try run.
 */
function isFollowed(to: Destination, range: Range, end: SyntaxNode) {
  const fails = end.name === "ThrowStatement";
  let { at } = to;
  let { block } = to;
  while (block) {
    if (statementsAfter(block, at).some((statement) => !inside(statement.from, range))) return true;
    let around: SyntaxNode | null = block.parent;
    if (around?.name === "TryStatement") {
      const caught = around.getChild("CatchClause")?.getChild("Block");
      // Caught, unless its catch ends the same way: thrown again, or answered.
      if (fails && caught && !ENDS.includes(children(caught).at(-1)?.name ?? "")) return false;
    } else if (fails && around?.name === "ArrowFunction") {
      // The statement of the group or the transaction this block is the function of.
      while (
        around?.parent &&
        around.parent.name !== "Block" &&
        around.parent.name !== "SwitchBody"
      )
        around = around.parent;
    } else return false;
    if (!around) return false;
    at = around.to;
    block = around.parent ?? undefined;
  }
  return false;
}

/**
 * Whether a return or a failure at `to` hides the error of a try, in what it always does: a return
 * leaves only its function, a failure goes through that of a group.
 */
function inFinally(to: Destination, fails: boolean) {
  if (to.clause === "finally") return true;
  for (let node: SyntaxNode | null = to.scope; node; node = node.parent) {
    if (node.name === "FinallyClause") return true;
    if (isFunction(node) && !(fails && node.name === "ArrowFunction")) return false;
  }
  return false;
}

/** Why the parts of a range cannot be in a transaction, if one of them cannot (ADR 0062). */
function checkInTransaction(range: Range) {
  walkOutline(range.workflow.indexed.outline, (node) => {
    if (!inside(node.at.from, range)) return;
    if (node.kind === "rollback") refuse(say("problem.rollbackInTransaction"));
    if (
      node.kind === "sleep" ||
      node.kind === "wait" ||
      node.kind === "transaction" ||
      node.kind === "launch"
    ) {
      refuse(say(IN_TRANSACTION[node.kind]));
    }
  });
}

// --- The edits -----------------------------------------------------------------------------

/** Moves parts that follow each other, their comments with them; nothing when they are there. */
export function movePart(writer: Writer, edit: Extract<MoveEdit, { kind: "move" }>) {
  const range = rangeOf(writer, edit.at, edit.last);
  const { block, statements } = range;
  const to = destinationOf(writer, edit.place);
  if (!same(to.run, writer.runOf(range.workflow))) refuse(say("edit.notHere"));
  const within = to.block !== undefined && same(to.block, block);
  const before = children(block).findLast((statement) => statement.to <= statements[0]!.from);
  // Where they are already: nothing to write.
  if (within && to.at >= (before?.to ?? block.from) && to.at <= statements.at(-1)!.to) return;
  if (inside(to.at, range)) refuse(say("move.inItself"));
  const leaves = leavesOf(statements);
  if (!within && leaves.some((leave) => !leavesTheSame(block, to, leave))) {
    refuse(say("move.leaves"));
  }
  const end = statements.at(-1)!;
  const ends = ENDS.includes(end.name);
  if (ends && isFollowed(to, range, end)) refuse(say("move.endsBlock"));
  const returns = leaves.includes("ReturnStatement");
  if (!within && (ends || returns) && inFinally(to, end.name === "ThrowStatement")) {
    refuse(say("move.hidesError"));
  }
  // In a route a block writes through the connection of the transaction it is in (`tx`, or
  // `this.db` outside): moved across the border it would run outside the transaction, or name a
  // `tx` that is no longer in scope. Wrapping and unwrapping rewrite it; a drag does not.
  if (CONTROLLER_FILE.test(writer.path) && to.block) {
    const klass = range.workflow.klass as Parameters<typeof transactionNamesAt>[2];
    const here = transactionNamesAt(statements[0]!, writer.source, klass).length;
    const there = transactionNamesAt(to.block.firstChild ?? to.block, writer.source, klass).length;
    if (here !== there) refuse(say("move.crossesTransaction"));
  }
  const transaction = transactionAt(range.workflow, to.at);
  if (transaction && transactionAt(range.workflow, statements[0]!.from) !== transaction) {
    checkInTransaction(range);
  }
  checkReads(writer, range, to);
  checkReaders(
    writer,
    range,
    (reader) => to.block !== undefined && reader.from > to.at && inside(reader.from, to.block),
  );
  checkFreeAt(writer, range, to);
  const was = indentOf(writer.lineAt(statements[0]!.from).text);
  // One text for all the lines: `write` indents its first, the others are indented here.
  const text = reindented(writer, range.from, range.to, was, to.indent);
  removeLines(writer, range.from, range.to);
  to.write([text.slice(to.indent.length)]);
  // Code goes on after them on their last line: not in the comment that line may end with.
  const written = writer.changes.at(-1)!;
  const rest = writer.text.slice(written.to, writer.lineAt(written.to).to);
  if (range.to > statements.at(-1)!.to && rest.trim() !== "") written.insert += "\n";
}

/**
 * A workflow a route launches runs on the engine's own connection: a rollback of the transaction
 * does not undo it, and it does not see what the transaction has not committed.
 */
function checkRouteLaunch(writer: Writer, edit: Extract<MoveEdit, { kind: "wrap" }>) {
  const first = writer.part(edit.at);
  const from = first.node.at.from;
  const to = writer.part(edit.last ?? edit.at).node.at.to;
  walkOutline(first.workflow.indexed.outline, (node) => {
    if (node.kind === "launch" && node.at.from >= from && node.at.to <= to) {
      refuse(say("part.routeLaunch"));
    }
  });
}

/** Puts parts that follow each other in a new block, where they are. */
export function wrapParts(writer: Writer, edit: Extract<MoveEdit, { kind: "wrap" }>) {
  // Said before the range is read: a launch is `return await this.workflows.run(…)`, which the
  // range refuses as inside another expression, a reason that does not help here.
  if (CONTROLLER_FILE.test(writer.path) && edit.in === "transaction")
    checkRouteLaunch(writer, edit);
  const range = rangeOf(writer, edit.at, edit.last);
  const { statements, workflow } = range;
  checkReaders(writer, range, () => false);
  const indent = indentOf(writer.lineAt(statements[0]!.from).text);
  let [opening, closing] = ["try {", `} catch {\n${indent}}`];
  let lock = "";
  // A route has no engine: its transaction is the database's own, and its blocks use `tx`.
  const route = CONTROLLER_FILE.test(writer.path);
  let connect: ((text: string) => string) | undefined;
  if (route && edit.in === "group") refuse(say("part.groupInRoute"));
  if (route && edit.in === "transaction") {
    if (edit.lock) refuse(say("part.routeLock"));
    if (leavesOf(statements).length > 0) refuse(say("move.leaves"));
    if (transactionAt(workflow, statements[0]!.from)) refuse(say("part.transactionNested"));
    const field = databaseFieldOf(workflow.klass.fields);
    if (field === undefined) refuse(say("part.noConnection"));
    const wrapped = writer.text.slice(range.from, range.to);
    if (/(?<![.\w$])tx\b/.test(wrapped)) refuse(say("part.connectionTaken", { name: "tx" }));
    [opening, closing] = [`await this.${field}.transaction(async (tx) => {`, "});"];
    connect = (text) => text.replaceAll(new RegExp(`\\bthis\\.${field}\\b`, "g"), "tx");
  } else if (edit.in !== "try") {
    // The function of the block: a return in it leaves the block only.
    if (leavesOf(statements).length > 0) refuse(say("move.leaves"));
    if (edit.in === "transaction") {
      if (transactionAt(workflow, statements[0]!.from)) refuse(say("part.transactionNested"));
      checkInTransaction(range);
    }
    checkKey(edit.key);
    const key = freeKey(workflow, edit.key, prefixAt(workflow, statements[0]!.from));
    [opening, closing] = [`await ${edit.in}(${quoted(key)}, async () => {`, "});"];
    // Both names in one change: two changes of the same braces would overlap.
    if (edit.in === "transaction" && edit.lock) {
      syncImports(writer, [], [edit.in, "lock"], ENGINE_MODULE);
    } else {
      ensureImport(writer, edit.in, ENGINE_MODULE);
    }
    if (edit.in === "transaction" && edit.lock) {
      if (!IDENTIFIER.test(edit.lock.scope)) {
        refuse(say("part.lockScope", { name: edit.lock.scope }));
      }
      checkExpression(edit.lock.value, say("valueName.lockValue"));
      lock = `${indent}${writer.unit}await lock(${quoted(edit.lock.scope)}, ${edit.lock.value.trim()});\n`;
    }
  }
  const moved = reindented(writer, range.from, range.to, indent, indent + writer.unit);
  const text = lock + (connect ? connect(moved) : moved);
  writer.change(range.from, range.to, `${indent}${opening}\n${text}\n${indent}${closing}`);
}

/** A key no part of the block has: `save`, else numbered from 2, as a new part is named. */
function freeKey(workflow: WorkflowIn, key: string, prefix: string) {
  const taken = new Set<string>();
  walkOutline(workflow.indexed.outline, (node) => {
    if ("key" in node && prefixOf(node) === prefix) taken.add(node.key);
  });
  let free = key;
  for (let number = 2; taken.has(free); number++) free = `${key}${number}`;
  return free;
}

/** Takes a group, a transaction or a try off its parts, which stay in its place. */
export function unwrapPart(writer: Writer, at: number) {
  const { node, workflow } = writer.part(at);
  if (node.kind !== "group" && node.kind !== "transaction" && node.kind !== "try") {
    return refuse(say("move.notBlock"));
  }
  const statement = statementOf(writer, at, node);
  const block = node.kind === "try" ? triedBy(statement) : workOf(writer, statement, at);
  const statements = children(block);
  if (node.kind !== "try" && leavesOf(statements).includes("ReturnStatement")) {
    refuse(say("move.leaves"));
  }
  checkFree(writer, statements, statement.parent ?? statement, writer.runOf(workflow));
  // A comment beside the block (`catch { /* told already */ }`) would go with it, unsaid.
  const beside = findAll(statement, (one) => one.name.endsWith("Comment")).some(
    (comment) => !inside(comment.from, block),
  );
  if (beside) refuse(say("move.comment"));
  if (!linesOf(writer, statement)) refuse(say("edit.notHere"));
  const inner = writer.text.slice(block.from + 1, block.to - 1);
  if (inner.trim() === "") {
    // The comments above it and after it stay, as they do when it holds something.
    const from = writer.lineAt(statement.from).from;
    const { to } = writer.lineAt(statement.to);
    if (writer.text.slice(statement.to, to).trim() === "") removeLines(writer, from, to);
    else writer.change(statement.from, statement.to, "");
  } else {
    const from = block.from + 1 + inner.search(/\S/);
    const to = block.from + 1 + inner.trimEnd().length;
    const indent = indentOf(writer.lineAt(statement.from).text);
    // Its first line whole, unless it is the one the block opens on.
    const line = writer.lineAt(from).from;
    const start = line > block.from ? line : from;
    const was = indentOf(writer.lineAt(statements[0]?.from ?? from).text);
    const moved = reindented(writer, start, to, was, indent);
    // Its blocks go back to the connection of the class, as the route had them before.
    const text = CONTROLLER_FILE.test(writer.path) ? unconnected(writer, statement, moved) : moved;
    writer.change(statement.from, statement.to, text.slice(indent.length));
  }
  dropUnusedImports(writer, [
    { from: statement.from, to: block.from },
    { from: block.to, to: statement.to },
  ]);
  return undefined;
}

/** What a transaction of a route names its connection (`tx`) goes back to `this.db`. */
function unconnected(writer: Writer, statement: SyntaxNode, text: string) {
  const call = findAll(statement, (node) => node.name === "CallExpression")[0];
  const [fn] = call ? argumentsOf(call).filter((each) => functionParts(each, writer.source)) : [];
  const name = functionParts(fn, writer.source)?.names[0];
  const field = databaseFieldOf(writer.workflows[0]?.klass.fields ?? new Map());
  if (name === undefined || field === undefined) return text;
  return text.replaceAll(new RegExp(`(?<![.\\w$])${name}\\b`, "g"), `this.${field}`);
}

/** The block a try tries: refused when its other blocks hold something, which would go. */
function triedBy(statement: SyntaxNode) {
  for (const clause of ["CatchClause", "FinallyClause"]) {
    const block = statement.getChild(clause)?.getChild("Block");
    if (block && children(block).length > 0) refuse(say("move.hasCatch"));
  }
  return statement.getChild("Block") ?? refuse(say("part.tryNoBlock"));
}

/** The block of the function of a group or a transaction, whose result nothing takes. */
function workOf(writer: Writer, statement: SyntaxNode, at: number) {
  if (statement.name !== "ExpressionStatement") refuse(say("move.resultUsed"));
  const call = writer.syntaxAt(at, "CallExpression");
  // The engine's `transaction("key", fn)` has its function second, the database's own first.
  const [fn] = argumentsOf(call).filter((argument) => functionParts(argument, writer.source));
  const body = functionParts(fn, writer.source)?.body;
  return body?.name === "Block" ? body : refuse(say("part.groupExpression"));
}
