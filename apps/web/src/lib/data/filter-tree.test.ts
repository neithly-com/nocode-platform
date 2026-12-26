import { describe, expect, it } from "vitest";

import {
  type DataFilterNode,
  dataFilterNodeSchema,
  duplicateScope,
  filterDepth,
  forTheApi,
  leavesOf,
  MAX_FILTER_DEPTH,
  nodesOf,
  pruned,
  treeOf,
} from "#src/lib/data/filter-tree";

const status = { column: "status", op: "eq", value: "paid" } as const;
const qty = { column: "quantity", op: "gt", value: "3" } as const;
const note = { column: "note", op: "null" } as const;

describe("the filters of the rows as blocks", () => {
  it("shows a list as all of its items, and writes it back the same", () => {
    const list: DataFilterNode[] = [status, { any: [qty, { all: [note, status] }] }];

    const tree = treeOf(list);

    expect(tree).toEqual({
      connective: "and",
      items: [
        status,
        { connective: "or", items: [qty, { connective: "and", items: [note, status] }] },
      ],
    });
    expect(nodesOf(tree)).toEqual(list);
  });

  it("shows a list that is one any as its root joined by or, and writes it back", () => {
    const list: DataFilterNode[] = [{ any: [status, qty] }];

    expect(treeOf(list)).toEqual({ connective: "or", items: [status, qty] });
    expect(nodesOf(treeOf(list))).toEqual(list);
    // An empty root has nothing to say, whatever it is joined by.
    expect(nodesOf({ connective: "or", items: [] })).toEqual([]);
  });

  it("lists the filters of a list, groups opened", () => {
    expect(leavesOf([status, { any: [qty, { all: [note] }] }])).toEqual([status, qty, note]);
  });

  it("takes off the filters it refuses and the groups they leave empty", () => {
    const list: DataFilterNode[] = [status, { any: [qty, { all: [note] }] }];

    expect(pruned(list, (filter) => filter.column !== "note")).toEqual([status, { any: [qty] }]);
    expect(pruned(list, (filter) => filter.column === "status")).toEqual([status]);
  });
});

describe("the limits of the filters", () => {
  const nest = (levels: number): DataFilterNode[] => {
    let node: DataFilterNode = status;
    for (let level = 0; level < levels; level++) node = { all: [node] };
    return [node];
  };

  it("counts the levels of groups", () => {
    expect([filterDepth([status]), filterDepth(nest(1)), filterDepth(nest(4))]).toEqual([0, 1, 4]);
  });

  it("keeps the deepest tree the editor draws, a root joined by or and four groups under it", () => {
    // Four groups in each other, the root `or` making the fifth level of the list.
    const tree = treeOf([{ any: nest(4) }]);

    expect(filterDepth(nodesOf(tree))).toBe(MAX_FILTER_DEPTH);
    expect(dataFilterNodeSchema.array().safeParse(nodesOf(tree)).success).toBe(true);
  });

  it("keeps the lists the address and the saved views held before groups: flat ones", () => {
    const flat = [status, qty, note];

    expect(dataFilterNodeSchema.array().safeParse(flat).success).toBe(true);
    expect(treeOf(flat)).toEqual({ connective: "and", items: flat });
  });

  it("refuses an unknown comparison and a group of more than 20 items", () => {
    expect(dataFilterNodeSchema.safeParse({ column: "a", op: "like" }).success).toBe(false);
    expect(
      dataFilterNodeSchema.safeParse({ any: Array.from({ length: 21 }, () => status) }).success,
    ).toBe(false);
  });
});

describe("the filter of the rows that another row shares (revision 29)", () => {
  it("keeps the other columns of a uniqueness and its case in the value, none for one column as written", () => {
    expect(duplicateScope(["email"], false)).toBeUndefined();
    expect(JSON.parse(duplicateScope(["email"], true)!)).toEqual({ ignoreCase: true });
    expect(JSON.parse(duplicateScope(["city", "code"], false)!)).toEqual({ with: ["code"] });
    expect(JSON.parse(duplicateScope(["city", "code", "kind"], true)!)).toEqual({
      with: ["code", "kind"],
      ignoreCase: true,
    });
  });

  it("is kept by the address, and the API reads its scope as an object", () => {
    const filter = {
      column: "city",
      op: "duplicate" as const,
      value: duplicateScope(["city", "code"], true),
    };
    expect(dataFilterNodeSchema.safeParse(filter).success).toBe(true);
    expect(forTheApi([status, { any: [filter, { column: "id", op: "duplicate" }] }])).toEqual([
      status,
      {
        any: [
          { column: "city", op: "duplicate", value: { with: ["code"], ignoreCase: true } },
          { column: "id", op: "duplicate" },
        ],
      },
    ]);
  });
});
