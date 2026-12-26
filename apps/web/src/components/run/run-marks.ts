import { type OutlineNode, walkOutline } from "@repo/element-index";

import { escapeRegExp } from "#src/lib/reg-exp";

/** Where a run is at a part of its workflow: the status of its step in the journal, and its key. */
export interface RunMark {
  status: string;
  /** The key the journal has it under: `ship.label#3` for the third turn of a loop. */
  key: string;
}

/** The parts the journal keeps a row for: the others say where the code goes, not a step. */
const JOURNALED = new Set(["step", "sleep", "wait", "transaction"]);

/** Whether the journal keeps a row for this part, so that a run that did not reach it says so. */
export const journaled = (node: OutlineNode) => JOURNALED.has(node.kind);

/**
 * A key without the numbers the engine adds to a key met again (`log#2`), the turns of a loop
 * among them: each segment once, as the code writes it.
 */
const unnumbered = (key: string) =>
  key
    .split(".")
    .map((segment) => segment.replace(/#\d+$/, ""))
    .join(".");

/**
 * What a key of the code matches in the journal: a key a function gives (`pick[*]`) takes any
 * text where its `*` is.
 */
function matcher(fullKey: string) {
  const plain = unnumbered(fullKey);
  if (!plain.includes("*")) return (key: string) => key === plain;
  const pattern = new RegExp(`^${plain.split("*").map(escapeRegExp).join(".*?")}$`);
  return (key: string) => pattern.test(key);
}

/**
 * The parts of a workflow a run went through, by the key of the views (`nodeId`), from the steps
 * of its journal (#559). A key is first looked for as it is; then, for a loop's turns or a key
 * a function gives, without its numbers. A part met several times (a loop) says where its last
 * turn is: the journal lists the steps in the order they started. A step of the journal that the
 * code of this version does not have is left out: the timeline still shows it.
 */
export function runMarks(
  outline: OutlineNode[],
  steps: readonly { key: string; status: string }[],
): Map<string, RunMark> {
  const nodes: { fullKey: string; matches: (key: string) => boolean }[] = [];
  walkOutline(outline, (node) => {
    if (journaled(node) && "fullKey" in node) {
      nodes.push({ fullKey: node.fullKey, matches: matcher(node.fullKey) });
    }
  });
  const exact = new Set(nodes.map((node) => node.fullKey));
  const marks = new Map<string, RunMark>();
  for (const step of steps) {
    const fullKey = exact.has(step.key)
      ? step.key
      : nodes.find((node) => node.matches(unnumbered(step.key)))?.fullKey;
    if (fullKey !== undefined) marks.set(fullKey, { status: step.status, key: step.key });
  }
  return marks;
}
