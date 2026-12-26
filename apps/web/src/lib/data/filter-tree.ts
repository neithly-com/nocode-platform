import type { ConditionGroup } from "@repo/element-index";
import { z } from "zod";

// The filters of the rows of a table as the address and the admin API keep them (revision 24): a
// list of filters and groups, the list being all of them; a group is `{ all: […] }` or
// `{ any: […] }`. The editor draws them with the blocks of a condition (`ConditionBlocks`), a tree
// of `and`/`or` groups: these turn one into the other.

export const FILTER_OPS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "contains",
  "null",
  "notNull",
  // Revision 29: the rows whose value, or values over several columns, another row holds too.
  "duplicate",
] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export interface DataFilter {
  column: string;
  op: FilterOp;
  value?: string | undefined;
}

export type DataFilterNode = DataFilter | { all: DataFilterNode[] } | { any: DataFilterNode[] };

/**
 * The most levels of groups: the 4 of the conditions of an If, and one more for the group of a list
 * the editor joins by "or". As the admin API reads.
 */
export const MAX_FILTER_DEPTH = 5;

/** At most this many filters and groups in a list or a group, as the admin API reads. */
export const MAX_FILTER_ITEMS = 20;

/**
 * What a filter `duplicate` keeps of a uniqueness besides its own column: the other columns it
 * covers, and whether it takes `Ann` and `ann` for one value. The value of the filter in the
 * address is this as JSON; none when it is a single column compared as written.
 */
export function duplicateScope(columns: string[], ignoreCase: boolean): string | undefined {
  const others = columns.slice(1);
  if (others.length === 0 && !ignoreCase) return undefined;
  return JSON.stringify({
    ...(others.length > 0 && { with: others }),
    ...(ignoreCase && { ignoreCase: true }),
  });
}

/** The list as the admin API reads it: the scope of a `duplicate` is an object, not its JSON. */
export function forTheApi(nodes: readonly DataFilterNode[]): unknown[] {
  return nodes.map((node): unknown => {
    if ("all" in node) return { all: forTheApi(node.all) };
    if ("any" in node) return { any: forTheApi(node.any) };
    if (node.op !== "duplicate") return node;
    try {
      const value: unknown = node.value === undefined ? undefined : JSON.parse(node.value);
      return { column: node.column, op: node.op, ...(value === undefined ? {} : { value }) };
    } catch {
      return { column: node.column, op: node.op };
    }
  });
}

const isAll = (node: DataFilterNode): node is { all: DataFilterNode[] } => "all" in node;
const isAny = (node: DataFilterNode): node is { any: DataFilterNode[] } => "any" in node;

/** A node as a block of the editor: a group of `and` or `or`, or a filter. */
function blockOf(node: DataFilterNode): DataFilter | ConditionGroup<DataFilter> {
  if (isAll(node)) return { connective: "and", items: node.all.map(blockOf) };
  if (isAny(node)) return { connective: "or", items: node.any.map(blockOf) };
  return node;
}

/**
 * The list as the root of the editor: all of its items. A list that is one `any` is shown as its
 * root joined by `or`, which `nodesOf` writes back the same.
 */
export function treeOf(nodes: readonly DataFilterNode[]): ConditionGroup<DataFilter> {
  const only = nodes.length === 1 ? nodes[0] : undefined;
  if (only !== undefined && isAny(only)) return { connective: "or", items: only.any.map(blockOf) };
  return { connective: "and", items: nodes.map(blockOf) };
}

function nodeOf(item: DataFilter | ConditionGroup<DataFilter>): DataFilterNode {
  if (!("items" in item)) return item;
  const items = item.items.map(nodeOf);
  return item.connective === "and" ? { all: items } : { any: items };
}

/** The root of the editor as the list the address keeps. */
export function nodesOf(tree: ConditionGroup<DataFilter>): DataFilterNode[] {
  const items = tree.items.map(nodeOf);
  return tree.connective === "or" && items.length > 0 ? [{ any: items }] : items;
}

/** Every filter of a list, groups opened. */
export function leavesOf(nodes: readonly DataFilterNode[]): DataFilter[] {
  return nodes.flatMap((node) =>
    isAll(node) ? leavesOf(node.all) : isAny(node) ? leavesOf(node.any) : [node],
  );
}

/**
 * The list with what it asks of nothing taken off: the filters that `keep` refuses (a column gone,
 * a value not yet given) and the groups they leave empty. A group left with one item stays a group:
 * it says the same, and the editor still shows it.
 */
export function pruned(
  nodes: readonly DataFilterNode[],
  keep: (filter: DataFilter) => boolean,
): DataFilterNode[] {
  return nodes.flatMap((node): DataFilterNode[] => {
    if (isAll(node)) {
      const all = pruned(node.all, keep);
      return all.length > 0 ? [{ all }] : [];
    }
    if (isAny(node)) {
      const any = pruned(node.any, keep);
      return any.length > 0 ? [{ any }] : [];
    }
    return keep(node) ? [node] : [];
  });
}

/**
 * What the address and the saved views keep: a list of filters and groups. Recursive, and bounded
 * as the admin API is (4 levels, 20 items a list).
 */
export const dataFilterNodeSchema: z.ZodType<DataFilterNode> = z.lazy(() =>
  z.union([
    z.object({ column: z.string(), op: z.enum(FILTER_OPS), value: z.string().optional() }),
    z.object({ all: z.array(dataFilterNodeSchema).max(MAX_FILTER_ITEMS) }),
    z.object({ any: z.array(dataFilterNodeSchema).max(MAX_FILTER_ITEMS) }),
  ]),
);

/** How deep a list goes: one filter is 0, a group of filters 1, a group in a group 2. */
export function filterDepth(nodes: readonly DataFilterNode[]): number {
  return Math.max(
    0,
    ...nodes.map((node) =>
      isAll(node) ? 1 + filterDepth(node.all) : isAny(node) ? 1 + filterDepth(node.any) : 0,
    ),
  );
}
