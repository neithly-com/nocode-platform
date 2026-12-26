/**
 * The workflows of an extension (`*.workflow.ts`, ADR 0097), read from their text without running
 * it: what the preview says of one before it is installed, and what would lose a run.
 */
import { cronOfEvery, stepKey } from "@repo/extension-sdk/reading";

import { bracketsOf, fieldsOf, importsOf, partsIn, tokensOf, sizeProblem } from "./source-tokens";

/**
 * The point of an application that takes the workflows of an extension. No kind declares it yet: an
 * update would lose the runs under way, whose code it replaces, until it keeps the old one (#1940).
 */
export const WORKFLOWS_POINT = "workflow.definitions@1";

/** A workflow holds the text of its steps too: it may be larger than an event. */
export const MAX_WORKFLOW_KB = 100;

/** Whether the file of a workflow is too large to be read. */
export const workflowSizeProblem = (file: string, source: string) =>
  sizeProblem(file, source, MAX_WORKFLOW_KB, "a workflow");

/** The name of a workflow, that of its file: `thank-customer`. */
export const workflowName = (file: string) =>
  file.slice(file.lastIndexOf("/") + 1).replace(/\.workflow\.ts$/, "");

/** What starts a workflow: an event of its extension, by the file of that event, or a time. */
export type WorkflowStart = { on: string } | { every: string; timezone?: string };

const text = (tokens: readonly string[] | undefined) => {
  const [token, ...more] = tokens ?? [];
  if (token === undefined || more.length > 0 || !token.startsWith('"')) return undefined;
  try {
    return JSON.parse(token) as string;
  } catch {
    return undefined;
  }
};

/** Whether the time zone is one the engine knows: it stops as it starts on another. */
export function isTimeZone(name: string) {
  try {
    Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions();
    return true;
  } catch {
    return false;
  }
}

/** The file `from` imports, both by their path in the package: `./paid.event` is `src/paid.event.ts`. */
function imported(file: string, from: string) {
  const path = file.split("/").slice(0, -1);
  for (const part of from.split("/")) {
    if (part === "..") path.pop();
    else if (part !== ".") path.push(part);
  }
  return `${path.join("/").replace(/\.ts$/, "")}.ts`;
}

function startOf(
  file: string,
  options: readonly string[],
  imports: ReadonlyMap<string, string>,
): WorkflowStart | string {
  const fields = fieldsOf(options);
  const on = fields?.get("on");
  const every = fields?.get("every");
  if (!fields || (on === undefined) === (every === undefined)) {
    return `${file}: it says what starts it once, { on: anEvent } or { every: "day at 8:00" }`;
  }
  if (on) {
    const source = on.length === 1 ? imports.get(on[0]!) : undefined;
    const from = source === undefined ? undefined : text([source.split("#")[0]!]);
    return from?.startsWith(".") && /\.event(?:\.ts)?$/.test(from)
      ? { on: imported(file, from) }
      : `${file}: it starts on an event it imports from its file, such as "./payment-received.event"`;
  }
  const time = text(every);
  if (time === undefined || cronOfEvery(time) === undefined) {
    return `${file}: ${every!.join("")} is not a time it can start at: "15 minutes", "hour", "day at 8:00", "monday at 8:00", "month on 1 at 8:00"`;
  }
  const said = fields.get("timezone");
  if (said === undefined) return { every: time };
  const timezone = text(said);
  return timezone !== undefined && isTimeZone(timezone)
    ? { every: time, timezone }
    : `${file}: ${said.join("")} is not a time zone: "Europe/Paris"`;
}

/** The most tokens the types of a step, or what is beside it, are followed for. */
const MAX_ASIDE = 1000;

/** The index of the `(` of a call named at `at`, past its types: `step<Receipt>(…)`. */
function callAt(tokens: readonly string[], at: number) {
  let depth = 0;
  for (let index = at + 1; index < tokens.length && index < at + MAX_ASIDE; index += 1) {
    const token = tokens[index]!;
    if (token === "(" && depth === 0) return index;
    if (token === "<") depth += 1;
    else if (token === ">") depth -= 1;
    else if (depth === 0) return undefined;
  }
  return undefined;
}

/** The engine keeps the sleeps of a run under this key: a step cannot take it. */
const SLEEP_KEY = ["sleep", "sleep()"] as const;

/** A call of `step(…)`: where it is, its name when it is a string, and the key the engine knows it by. */
type StepCall = { at: number; end: number; name?: string; key?: string };

/** The steps written in the code of a workflow, in their order; one within another comes after it. */
export function stepCalls(handler: readonly string[]): StepCall[] {
  const brackets = bracketsOf(handler);
  return handler.flatMap((token, at): StepCall[] => {
    if (token !== "step" || handler[at - 1] === ".") return [];
    const open = callAt(handler, at);
    const call = open === undefined ? undefined : brackets.get(open);
    if (open === undefined || !call) return [];
    const { end, commas } = call;
    // Its name is its first token alone: the work beside it is not copied, a step may be in it.
    const name = (commas[0] ?? end) === open + 2 ? text([handler[open + 1]!]) : undefined;
    if (name === undefined) return [{ at, end }];
    const beside = commas[1] === undefined ? [] : [commas[1] + 1, commas[2] ?? end];
    const [from = 0, to = 0] = beside;
    if (to - from > MAX_ASIDE) return [{ at, end, name }];
    const said = fieldsOf(handler.slice(from, to))?.get("key");
    const key = said === undefined ? stepKey(name) : text(said);
    return [{ at, end, name, ...(key && key === stepKey(key) ? { key } : {}) }];
  });
}

/**
 * What is wrong with the steps of a workflow: a name that cannot be read, or two that make one key,
 * which the engine would take for one step met again. The steps a function declared apart does
 * are not seen here: the application says the same as they run.
 */
function stepProblems(file: string, handler: readonly string[]) {
  const problems: string[] = [];
  const names = new Map<string, string>([SLEEP_KEY]);
  for (const { name, key } of stepCalls(handler)) {
    if (name === undefined) {
      problems.push(`${file}: the name of a step is written as a string, "Send the receipt"`);
      continue;
    }
    if (key === undefined) {
      problems.push(
        `${file}: the step "${name}" needs a key in lowercase words joined by dashes: { key: "send-the-receipt" }`,
      );
      continue;
    }
    const other = names.get(key);
    if (other !== undefined && other !== name) {
      problems.push(
        `${file}: the steps "${other}" and "${name}" have the same key, ${key}: give one a { key } of its own`,
      );
    }
    names.set(key, name);
  }
  return problems;
}

/** What a `*.workflow.ts` says of itself, and what is wrong with it, one line each. */
export function readWorkflow(
  file: string,
  source: string,
): { label?: string; start?: WorkflowStart; problems: string[] } {
  const size = workflowSizeProblem(file, source);
  if (size !== undefined) return { problems: [size] };
  const { names, rest } = importsOf(tokensOf(source));
  const at = rest.findIndex(
    (token, index) =>
      token === "export" &&
      rest[index + 1] === "default" &&
      rest[index + 2] === "workflow" &&
      rest[index + 3] === "(",
  );
  const [name, options, handler] = (at < 0 ? undefined : partsIn(rest, at + 3))?.parts ?? [];
  const label = text(name);
  if (!label || !options || !handler) {
    return {
      problems: [
        `${file}: no export default workflow("…", { on }, …), its text written as a string`,
      ],
    };
  }
  const start = startOf(file, options, names);
  const problems = stepProblems(file, handler);
  return typeof start === "string"
    ? { label, problems: [start, ...problems] }
    : { label, start, problems };
}
