import { describe, expect, it } from "vitest";

import {
  countForcedTypes,
  findProblems,
  isCounted,
  lowered,
  MAX_LINES,
  measure,
  measureAll,
  type Baseline,
  type Measure,
} from "#scripts/code-limits";

const none: Baseline = { lines: {}, forced: {} };
const files = (entries: Record<string, Partial<Measure>>) =>
  new Map(Object.entries(entries).map(([file, m]) => [file, { lines: 10, forced: 0, ...m }]));

describe("the forced types of a file", () => {
  it("counts a non-null assertion, a cast and an angle-bracket cast", () => {
    expect(countForcedTypes("a.ts", "const a = b!; const c = d as string; const e = <T>f;")).toBe(
      3,
    );
  });

  it("counts the casts of a component file", () => {
    expect(countForcedTypes("a.tsx", "const a = (x as Y).z; const b = <div>{c!}</div>;")).toBe(2);
  });

  it("leaves out `as const`, `satisfies` and a definite assignment", () => {
    const text = "const a = [1] as const; const b = {} satisfies C; class D { e!: string }";
    expect(countForcedTypes("a.ts", text)).toBe(0);
  });

  it("does not count them in a test, which builds partial values on purpose", () => {
    expect(measure("a.test.ts", "const a = b as C;\n").forced).toBe(0);
    expect(measure("a.ts", "const a = b as C;\n").forced).toBe(1);
  });
});

describe("the lines of a file", () => {
  it("counts the last line with or without a final newline, and none for an empty file", () => {
    expect(measure("a.ts", "a\nb\n").lines).toBe(2);
    expect(measure("a.ts", "a\nb").lines).toBe(2);
    expect(measure("a.ts", "").lines).toBe(0);
  });

  it("leaves out generated files and what is not source", () => {
    expect(isCounted("apps/web/src/routeTree.gen.ts")).toBe(false);
    expect(isCounted("apps/web/src/api/generated/api.ts")).toBe(false);
    expect(isCounted("packages/db/migrations/0001.sql")).toBe(false);
    expect(isCounted("packages/x/src/types.d.ts")).toBe(false);
    expect(isCounted("apps/web/src/a.tsx")).toBe(true);
  });
});

describe("the ceilings", () => {
  it("accept a file at the ceiling and refuse one above it that the baseline does not know", () => {
    expect(findProblems(files({ "a.ts": { lines: MAX_LINES } }), none).problems).toEqual([]);
    expect(findProblems(files({ "a.ts": { lines: MAX_LINES + 1 } }), none).problems).toHaveLength(
      1,
    );
  });

  it("let a file over the ceiling stay where it is, and refuse it growing", () => {
    const baseline: Baseline = { lines: { "a.ts": 500 }, forced: { "a.ts": 2 } };
    expect(findProblems(files({ "a.ts": { lines: 500, forced: 2 } }), baseline).problems).toEqual(
      [],
    );
    expect(
      findProblems(files({ "a.ts": { lines: 501, forced: 2 } }), baseline).problems,
    ).toHaveLength(1);
    expect(
      findProblems(files({ "a.ts": { lines: 500, forced: 3 } }), baseline).problems,
    ).toHaveLength(1);
  });

  it("refuse a forced type in a file that had none", () => {
    expect(findProblems(files({ "a.ts": { forced: 1 } }), none).problems).toHaveLength(1);
  });

  it("only notice a file that went down or disappeared, and fail nothing", () => {
    const baseline: Baseline = { lines: { "a.ts": 500, "b.ts": 400 }, forced: { "a.ts": 2 } };
    const { problems, notices } = findProblems(
      files({ "a.ts": { lines: 450, forced: 1 } }),
      baseline,
    );
    expect(problems).toEqual([]);
    expect(notices).toHaveLength(3);
    expect(notices.join("\n")).toContain("b.ts: 0 lines");
  });

  it("lower the baseline and drop what is under the ceiling, never adding or raising", () => {
    const baseline: Baseline = { lines: { "a.ts": 500, "b.ts": 400 }, forced: { "a.ts": 2 } };
    const measures = files({
      "a.ts": { lines: 450, forced: 0 },
      "b.ts": { lines: 200 },
      "c.ts": { lines: 900, forced: 5 },
    });
    expect(lowered(measures, baseline)).toEqual({ lines: { "a.ts": 450 }, forced: {} });
  });

  it("write a baseline with room when asked, and take it back with the update", () => {
    const measures = files({ "a.ts": { lines: 400, forced: 1 }, "b.ts": { lines: 100 } });
    const roomy = measureAll(measures, { lines: 20, forced: 2 });
    expect(roomy).toEqual({ lines: { "a.ts": 420 }, forced: { "a.ts": 3 } });
    expect(lowered(measures, roomy)).toEqual({ lines: { "a.ts": 400 }, forced: { "a.ts": 1 } });
  });
});
