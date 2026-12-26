// docs/test-plan/*.md against the tests themselves (AGENTS.md: a new use case or test goes
// there): each row says how it is checked, each test it cites exists, and each test is cited.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const planDir = "docs/test-plan";
// A use case that many pull requests write in at once has a folder named after it, with one file
// per feature in it: rows added in different files cannot conflict where rows added at the end of
// one table do.
function listPlanFiles(dir: string) {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".md"))
    .sort();
}
const planFiles = listPlanFiles(join(root, planDir));
const CONDITIONS = "NBIPXCES";
const TEST_FILE = /\.(test|spec)\.tsx?$/;

interface Row {
  file: string;
  line: number;
  text: string;
  cells: string[];
}

/** The rows of the tables of use cases: a condition, what is expected, its status and its tests. */
const rows: Row[] = planFiles.flatMap((file) =>
  readFileSync(join(root, planDir, file), "utf8")
    .split("\n")
    .flatMap((text, index) => {
      if (!new RegExp(`^\\| [${CONDITIONS}] +\\|`).test(text)) return [];
      // A cell may hold an escaped pipe (`\|`).
      const cells = text
        .split(/(?<!\\)\|/)
        .slice(1, -1)
        .map((cell) => cell.trim());
      return [{ file, line: index + 1, text, cells }];
    }),
);
// The table of the conditions themselves has the same first column.
const useCases = rows.filter((row) => !row.text.includes("| Code |"));

/**
 * The file a citation names. The plan writes paths from apps/, packages/ or tooling/, without
 * the src/ that follows the workspace; scripts/ from the root; the base of the generator in full.
 */
function resolve(cited: string) {
  const [workspace, ...rest] = cited.split("/");
  const candidates = cited.startsWith("scripts/") ? [cited] : [];
  for (const top of ["apps", "packages", "tooling"]) {
    candidates.push(`${top}/${workspace}/src/${rest.join("/")}`, `${top}/${cited}`);
  }
  return candidates.find((candidate) => existsSync(join(root, candidate)));
}

const citations = useCases.flatMap((row) =>
  [...(row.cells[2] ?? "").matchAll(/`([^`\s]+)`/g)]
    .map((match) => match[1]!)
    .filter((path) => TEST_FILE.test(path))
    .map((path) => ({ place: `${row.file}:${row.line}`, path, file: resolve(path) })),
);

const testFiles = execFileSync(
  "git",
  [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    "apps",
    "packages",
    "tooling",
    "scripts",
  ],
  { cwd: root, encoding: "utf8" },
)
  .split("\n")
  .filter((path) => TEST_FILE.test(path) && existsSync(join(root, path)));

describe("docs/test-plan", () => {
  it("lists the files of a use case that is a folder, with their folder in the name", () => {
    const dir = mkdtempSync(join(tmpdir(), "test-plan-"));
    try {
      mkdirSync(join(dir, "busy-case"));
      writeFileSync(join(dir, "plain-case.md"), "");
      writeFileSync(join(dir, "busy-case", "one-feature.md"), "");
      writeFileSync(join(dir, "busy-case", "notes.txt"), "");
      expect(listPlanFiles(dir)).toEqual(["busy-case/one-feature.md", "plain-case.md"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("has rows of use cases", () => {
    expect(useCases.length).toBeGreaterThan(100);
  });

  it("says, on each row, how the case is checked", () => {
    const silent = useCases
      .filter((row) => row.cells.length !== 3 || row.cells[2] === "")
      .map((row) => `${row.file}:${row.line}: ${row.cells[1]?.slice(0, 80)}`);
    expect(silent).toEqual([]);
  });

  it("cites only tests that exist", () => {
    const missing = citations
      .filter((citation) => citation.file === undefined)
      .map((citation) => `${citation.place}: ${citation.path}`);
    expect(missing).toEqual([]);
  });

  it("cites every test", () => {
    const cited = new Set(citations.flatMap((citation) => citation.file ?? []));
    // The base of the generator copies some tests of the platform as they are: a copy is
    // covered by the row that cites its original.
    const originals = new Set([...cited].map((file) => readFileSync(join(root, file), "utf8")));
    const uncited = testFiles.filter(
      (file) =>
        !cited.has(file) &&
        !(
          file.startsWith("packages/generator/base/") &&
          originals.has(readFileSync(join(root, file), "utf8"))
        ),
    );
    expect(uncited).toEqual([]);
  });
});
