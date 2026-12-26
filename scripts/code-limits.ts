/**
 * Two ceilings that can only go down: the lines of a source file, and the forced types in it (a
 * `!` that says a value is there, an `as X` that says what it is). Each is measured per file and
 * compared with `scripts/code-limits.json`, the count of every file that was already over when the
 * ceiling came in:
 *
 * - a file may hold 300 lines. One above that may not grow, and a new one may not start above it;
 * - a file may hold no forced type. One that has some may not gain any.
 *
 * Going down is written down with `pnpm code-limits --update`, which only lowers or removes
 * entries. A file that went under its count is a notice, not a failure: a pull request that
 * shortens a file must not break the ones merged after it. The room it leaves is taken back by the
 * next `--update`, which anyone may commit. A file that moved is carried in the JSON by hand, in
 * the commit that moves it, where a reviewer sees it.
 *
 * Tests count for size, not for forced types: a test builds a partial value on purpose. Generated
 * files (the router, the API client, the migrations) are left out, nobody writes them.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";

export const MAX_LINES = 300;

export type Baseline = {
  lines: Record<string, number>;
  forced: Record<string, number>;
};

export type Measure = { lines: number; forced: number };

const root = join(import.meta.dirname, "..");
const baselineFile = join(import.meta.dirname, "code-limits.json");

const SOURCE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;
const GENERATED = [/\.d\.ts$/, /\.gen\.ts$/, /\/api\/generated\//, /\/migrations\//];
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export function isCounted(file: string) {
  return SOURCE.test(file) && !GENERATED.some((pattern) => pattern.test(file));
}

/** `x!` and `x as T` or `<T>x`, but not `as const`: that one narrows, and forces nothing. */
export function countForcedTypes(file: string, text: string) {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let count = 0;
  const visit = (node: ts.Node) => {
    if (ts.isNonNullExpression(node)) count += 1;
    else if (
      (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
      !(ts.isTypeReferenceNode(node.type) && node.type.typeName.getText(source) === "const")
    ) {
      count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count;
}

export function measure(file: string, text: string): Measure {
  const lines = text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  return { lines, forced: TEST.test(file) ? 0 : countForcedTypes(file, text) };
}

/**
 * What the baseline would be today: only the files over a ceiling, each with the room of `margin`.
 * The margin lets the pull requests already open land while the ceilings come in; `--update`
 * takes it back.
 */
export function measureAll(measures: Map<string, Measure>, margin = { lines: 0, forced: 0 }) {
  const baseline: Baseline = { lines: {}, forced: {} };
  for (const [file, { lines, forced }] of [...measures].sort(([a], [b]) => a.localeCompare(b))) {
    if (lines > MAX_LINES) baseline.lines[file] = lines + margin.lines;
    if (forced > 0) baseline.forced[file] = forced + margin.forced;
  }
  return baseline;
}

function compare(
  kind: string,
  ceiling: number,
  current: Map<string, number>,
  allowed: Baseline["lines"],
) {
  const problems: string[] = [];
  const notices: string[] = [];
  for (const [file, count] of current) {
    const limit = Math.max(ceiling, allowed[file] ?? 0);
    if (count > limit) problems.push(`${file}: ${count} ${kind}, at most ${limit}`);
  }
  for (const [file, limit] of Object.entries(allowed)) {
    const count = current.get(file) ?? 0;
    if (count < limit) notices.push(`${file}: ${count} ${kind}, the limit is still ${limit}`);
  }
  return { problems, notices };
}

/** What breaks a ceiling (`problems`), and what went down without the baseline following. */
export function findProblems(measures: Map<string, Measure>, baseline: Baseline) {
  const pick = (key: keyof Measure) => new Map([...measures].map(([f, m]) => [f, m[key]]));
  const lines = compare("lines", MAX_LINES, pick("lines"), baseline.lines);
  const forced = compare("forced types", 0, pick("forced"), baseline.forced);
  return {
    problems: [...lines.problems, ...forced.problems],
    notices: [...lines.notices, ...forced.notices],
  };
}

/** The baseline with every entry that went down lowered, and every one at the ceiling removed. */
export function lowered(measures: Map<string, Measure>, baseline: Baseline): Baseline {
  const today = measureAll(measures);
  const lower = (before: Baseline["lines"], now: Baseline["lines"]) =>
    Object.fromEntries(
      Object.entries(before).flatMap(([file, limit]) =>
        file in now ? [[file, Math.min(limit, now[file] ?? limit)]] : [],
      ),
    );
  return {
    lines: lower(baseline.lines, today.lines),
    forced: lower(baseline.forced, today.forced),
  };
}

function readFiles() {
  const listed = execFileSync("git", ["ls-files", "-z"], { cwd: root, maxBuffer: 1 << 28 })
    .toString()
    .split("\0")
    .filter(isCounted);
  return new Map(
    listed.map((file) => [file, measure(file, readFileSync(join(root, file), "utf8"))] as const),
  );
}

const readBaseline = (): Baseline => JSON.parse(readFileSync(baselineFile, "utf8"));

if (process.argv[1] === import.meta.filename) {
  const measures = readFiles();
  const args = process.argv.slice(2);
  if (args.includes("--init")) {
    const margin = args.includes("--margin") ? { lines: 20, forced: 2 } : { lines: 0, forced: 0 };
    writeFileSync(baselineFile, `${JSON.stringify(measureAll(measures, margin), null, 2)}\n`);
  } else if (args.includes("--update")) {
    writeFileSync(baselineFile, `${JSON.stringify(lowered(measures, readBaseline()), null, 2)}\n`);
  } else {
    const { problems, notices } = findProblems(measures, readBaseline());
    if (notices.length > 0) {
      console.warn(`${notices.length} limit(s) can be lowered: pnpm code-limits --update\n`);
    }
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) {
      console.error(
        `\n${problems.length} problem(s). The rules are in AGENTS.md ("Size and types").`,
      );
      process.exit(1);
    }
    console.log(`Code limits kept (${measures.size} files).`);
  }
}
