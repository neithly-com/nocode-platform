import type { SyntaxNode } from "@lezer/common";

import type { TextChange } from "./edit";
import { kindOfPath, type WorkflowIn, workflowsIn } from "./read-file";
import type { KnownElement } from "./resolve";
import { CONTROLLER_FILE, routeWorkflowsIn } from "./routes";
import { say } from "./say";
import { children, parseErrors, Source, sourceOf } from "./syntax";
import type { Location, OutlineNode } from "./types";
import { walkOutline } from "./workflow";

// What every edit of the writer works with (ADR 0019, revised 2026-11-25): the file read once, its
// workflows as the reader read them, the changes made so far, and the checks of what a person
// types. The edits themselves are free functions that take the writer first, in edit-*.ts.

/** Why an edit cannot be made, in the language shown: editWorkflow gives it back as a refusal. */
export class Refusal extends Error {}

export function refuse(reason: string): never {
  throw new Refusal(reason);
}

const GONE = () => say("part.gone");

/** The text of a workflow file, its tree, its workflows, and the changes an edit makes to it. */
export class Writer {
  readonly source: Source;
  readonly workflows: WorkflowIn[];
  /** What one level of the file indents by: what `run` is indented by in its class or object. */
  readonly unit: string;
  readonly changes: TextChange[] = [];
  /**
   * The elements of the branch the caller knows, for what an edit needs of other files: the secret
   * columns of a table, so that a step never reads them (#1622). Empty when it knows none.
   */
  elements: readonly KnownElement[] = [];
  /**
   * What the values of the edit pass from `run` (edit-pass.ts), written once after them: `run`
   * to give its input or the signed-in user, and each step method with the call that gives it the names.
   */
  readonly passes: {
    run?: { method: SyntaxNode; names: Set<string> };
    steps: Map<
      number,
      { method: SyntaxNode; call: SyntaxNode; names: { name: string; type: string }[] }
    >;
  } = { steps: new Map() };

  constructor(
    readonly path: string,
    readonly text: string,
  ) {
    this.source = sourceOf(text);
    this.workflows =
      kindOfPath(path) === "workflow"
        ? workflowsIn(path, this.source)
        : CONTROLLER_FILE.test(path)
          ? routeWorkflowsIn(path, this.source)
          : [];
    this.unit = this.unitOfFile();
  }

  change(from: number, to: number, insert: string) {
    if (from === to && insert === "") return;
    this.changes.push({ from, to, insert });
  }

  /**
   * The part that starts at `at`, and its workflow; with `undo`, the step that undoes it, which
   * starts there too.
   */
  part(at: number, undo?: boolean): { node: OutlineNode; workflow: WorkflowIn } {
    for (const workflow of this.workflows) {
      let found: OutlineNode | undefined;
      walkOutline(workflow.indexed.outline, (node) => {
        if (!found && node.at.from === at) found = node;
      });
      if (!found) continue;
      if (!undo) return { node: found, workflow };
      const undoing =
        found.kind === "step" ? found.undo.find((node) => node.at.from === at) : undefined;
      return undoing ? { node: undoing, workflow } : refuse(say("undo.none"));
    }
    return refuse(GONE());
  }

  /** The part that starts at `at`, refused with `refusal` when it is not of that kind. */
  partOfKind<K extends OutlineNode["kind"]>(
    at: number,
    undo: boolean | undefined,
    kind: K | readonly K[],
    refusal: string,
  ): { node: Extract<OutlineNode, { kind: K }>; workflow: WorkflowIn } {
    const { node, workflow } = this.part(at, undo);
    // `kind` is a `K`, so `node.kind` (an `OutlineNode` kind) compares with it as a string.
    const kinds: readonly string[] = Array.isArray(kind) ? kind : [kind];
    if (!kinds.includes(node.kind)) {
      refuse(refusal);
    }
    return { node: node as Extract<OutlineNode, { kind: K }>, workflow };
  }

  /** The node of the tree that starts at `from` and is one of `names`. */
  syntaxAt(from: number, ...names: string[]): SyntaxNode {
    let node: SyntaxNode | null = this.source.top.resolveInner(from, 1);
    while (node) {
      if (node.from === from && names.includes(node.name)) return node;
      node = node.parent;
    }
    return refuse(GONE());
  }

  /** The start of the line of an offset, and its text. */
  lineAt(offset: number) {
    const from = this.text.lastIndexOf("\n", offset - 1) + 1;
    const end = this.text.indexOf("\n", offset);
    const to = end === -1 ? this.text.length : end;
    return { from, to, text: this.text.slice(from, to) };
  }

  /** The function `run` of a workflow, as the reader found it. */
  runOf(workflow: WorkflowIn): SyntaxNode {
    return workflow.run ?? refuse(say("workflow.noRun"));
  }

  /** The block of a function: a method, or a function given as a value. */
  bodyOf(run: SyntaxNode): SyntaxNode {
    return run.getChild("Block") ?? refuse(say("workflow.noRunBody"));
  }

  /** The body of the class of a workflow: refused for `defineWorkflow`. */
  classOf(workflow: WorkflowIn): SyntaxNode {
    return workflow.body ?? refuse(say("workflow.noClass"));
  }

  /** The step written as the method at `method` (the place of a step in the outline). */
  stepAt(workflow: WorkflowIn, method: Location) {
    for (const step of workflow.klass.steps.values()) {
      if (step.node.from === method.from) return step;
    }
    return refuse(say("step.gone"));
  }

  /** One level of indentation: `run` in its class or its object, against them; two spaces else. */
  private unitOfFile() {
    for (const workflow of this.workflows) {
      if (!workflow.run) continue;
      const inner = indentOf(this.lineAt(workflow.run.from).text);
      const outer = indentOf(this.lineAt(workflow.indexed.at.from).text);
      const unit = inner.startsWith(outer) ? inner.slice(outer.length) : "";
      if (unit !== "" && unit.length <= 8) return unit;
    }
    return "  ";
  }
}

// --- Text ----------------------------------------------------------------------------------

/** The whitespace a line starts with. */
export const indentOf = (line: string) => /^[ \t]*/.exec(line)?.[0] ?? "";

/** `"text"`, as the formatter writes a string. */
export const quoted = (value: string) => JSON.stringify(value);

/**
 * A text as the formatter writes it: a string on one line, a template on several (its lines as
 * they are, from the start of the line), with what would end or open something in it escaped.
 */
export function written(text: string) {
  if (!text.includes("\n")) return quoted(text);
  return `\`${text.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${")}\``;
}

/** Whether two nodes are the same node of the tree: the tree makes them again at each access. */
export const same = (a: SyntaxNode, b: SyntaxNode) =>
  a.from === b.from && a.to === b.to && a.name === b.name;

// --- What a person types -------------------------------------------------------------------

/** A name the writer writes as it is: a key of an object, a variable, a method. */
export const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/**
 * What cannot name a variable in a module: the reserved words of JavaScript, those of its strict
 * mode and of TypeScript, and the names a function already has.
 */
const RESERVED = new Set(
  [
    "break case catch class const continue debugger default delete do else enum export extends",
    "false finally for function if import in instanceof new null return super switch this throw",
    "true try typeof var void while with let static yield await implements interface package",
    "private protected public arguments eval undefined",
  ]
    .join(" ")
    .split(" "),
);
const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
/** The longest the engine sleeps, waits or backs off: 36500d (`MAX_DURATION_MS` of the engine). */
const MAX_DURATION_MS = 100 * 365 * UNIT_MS.d;

/** A duration as the engine takes it (`toMilliseconds`): `500ms`, `1.5s`, `2h`, `7d`, up to 36500d. */
export function checkDuration(text: string, of: "duration" | "delay") {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(text);
  if (!match) refuse(of === "delay" ? say("delay.format") : say("duration.format"));
  const milliseconds = Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS];
  if (!(milliseconds <= MAX_DURATION_MS)) {
    refuse(of === "delay" ? say("delay.max") : say("duration.max"));
  }
}

/** A name the code declares: a variable, a method. */
export function checkIdentifier(name: string) {
  if (!IDENTIFIER.test(name)) {
    refuse(say("name.identifier", { name }));
  }
  if (RESERVED.has(name)) refuse(say("name.reserved", { name }));
}

/**
 * The key of a part, written as a string. The engine joins the keys of a group and its parts with
 * a dot and numbers a key met again (`#2`): a key with either could be another part's full key.
 */
export function checkKey(key: string) {
  if (key.trim() === "" || /["`\\]/.test(key)) {
    refuse(say("key.text"));
  }
  if (key.includes(".") || /#\d+$/.test(key)) {
    refuse(say("key.dots"));
  }
}

/** The methods an HTTP step sends with. */
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

/** The method of an HTTP step, one the runtime sends. */
export function checkMethod(method: string) {
  if (!METHODS.has(method)) refuse(say("http.method", { method }));
}

/** The name of a header as `fetch` takes it, a token of HTTP: `Content-Type`. */
export function checkHeaderName(name: string) {
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
    refuse(say("http.header"));
  }
}

export function checkStatus(status: number) {
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    refuse(say("fail.status"));
  }
}

/**
 * Code typed in a field (`field` names it): one expression, which nothing in it can close early.
 * Read in parentheses, it must be these parentheses and nothing else, with no comma at its top.
 */
export function checkExpression(code: string, field: string) {
  const wrapped = `(${code});`;
  const source = new Source(wrapped);
  const [statement, ...others] = children(source.top);
  const expression = statement?.name === "ExpressionStatement" ? statement.firstChild : null;
  const alone =
    code.trim() !== "" &&
    others.length === 0 &&
    parseErrors(source) === 0 &&
    expression?.name === "ParenthesizedExpression" &&
    expression.from === 0 &&
    expression.to === wrapped.length - 1 &&
    children(expression)[0]?.name !== "SequenceExpression";
  if (!alone) refuse(say("expression.invalid", { field }));
}

// --- Comments and lines --------------------------------------------------------------------

/** The comment `offset` is in, if it is in one: first in it (`side` 1), or last (-1). */
function commentAt(writer: Writer, offset: number, side: 1 | -1) {
  for (
    let node: SyntaxNode | null = writer.source.top.resolveInner(offset, side);
    node;
    node = node.parent
  ) {
    if (node.name === "LineComment" || node.name === "BlockComment") {
      const inside =
        side === 1
          ? node.from <= offset && offset < node.to
          : node.from < offset && offset <= node.to;
      return inside ? node : undefined;
    }
  }
  return undefined;
}

/** Whether the rest of the line after `offset` is blank, or a `//` comment. */
export function restIsBlank(writer: Writer, offset: number) {
  const rest = writer.text.slice(offset, writer.lineAt(offset).to);
  if (rest.trim() === "") return true;
  const start = offset + rest.length - rest.trimStart().length;
  const comment = commentAt(writer, start, 1);
  return comment?.name === "LineComment" && comment.from === start;
}

/**
 * The lines a statement or a member takes, with what belongs to it: the comments just above it,
 * and a `//` comment after it on its last line. None when it shares its lines with other code.
 * It ends at `end` when what follows it is its own (the comma after a property).
 */
export function linesOf(writer: Writer, node: SyntaxNode, end = node.to) {
  let { from } = writer.lineAt(node.from);
  const last = writer.lineAt(end);
  if (writer.text.slice(from, node.from).trim() !== "" || !restIsBlank(writer, end)) {
    return undefined;
  }
  while (from > 0) {
    const above = writer.lineAt(from - 1);
    const end = above.from + above.text.trimEnd().length;
    const comment = end > above.from ? commentAt(writer, end, -1) : undefined;
    if (!comment) break;
    const start = writer.lineAt(comment.from);
    if (writer.text.slice(start.from, comment.from).trim() !== "") break;
    from = start.from;
  }
  return { from, to: last.to };
}

/**
 * Takes whole lines out of the file (`to` is the end of the last one), with a blank line around
 * them that would be left at the start or the end of a block, or next to another one.
 */
export function removeLines(writer: Writer, from: number, to: number) {
  const { text } = writer;
  const before = from >= 1 ? writer.lineAt(from - 1) : undefined;
  const after = to < text.length ? writer.lineAt(to + 1) : undefined;
  const blankBefore = before !== undefined && before.text.trim() === "";
  const blankAfter = after !== undefined && after.text.trim() === "";
  const opens = before !== undefined && /[{([]\s*$/.test(before.text);
  const closes = after !== undefined && /^\s*[}\])]/.test(after.text);
  const end = (offset: number) => Math.min(offset + 1, text.length);
  if (blankBefore && (blankAfter || closes)) writer.change(before.from, end(to), "");
  else if (blankAfter && opens) writer.change(from, end(after.to), "");
  else writer.change(from, end(to), "");
}

// --- Statements ----------------------------------------------------------------------------

/**
 * The statement a part is: the part itself, or the statement whose expression it is (`await
 * this.x()`, `const y = await this.x()`). A part inside another expression is not one.
 */
export function statementOf(writer: Writer, at: number, node: OutlineNode): SyntaxNode {
  const syntax = writer.syntaxAt(
    at,
    "CallExpression",
    "ThrowStatement",
    "IfStatement",
    "ForStatement",
    "WhileStatement",
    "DoStatement",
    "TryStatement",
    "SwitchStatement",
    "ReturnStatement",
    // A step of a route is its statement itself: the query it makes is written in place.
    "VariableDeclaration",
    "ExpressionStatement",
  );
  let statement: SyntaxNode = syntax;
  while (statement.parent && statement.parent.name !== "Block") {
    const parent: SyntaxNode = statement.parent;
    const wraps =
      parent.name === "AwaitExpression" ||
      parent.name === "ExpressionStatement" ||
      (parent.name === "VariableDeclaration" && node.kind !== "return") ||
      (parent.name === "ReturnStatement" && node.kind === "return");
    if (!wraps) {
      refuse(say("part.inExpression"));
    }
    statement = parent;
  }
  if (!statement.parent) refuse(say("part.notStatement"));
  return statement;
}

/** The first statement of a block of code: refused when the code is not statements of a block. */
export function codeStatement(writer: Writer, from: number): SyntaxNode {
  let node: SyntaxNode | null = writer.source.top.resolveInner(from, 1);
  while (node && node.from === from) {
    if (node.parent?.name === "Block") return node;
    node = node.parent;
  }
  return refuse(say("part.codeExpression"));
}
