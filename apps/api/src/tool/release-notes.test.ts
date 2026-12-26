import { describe, expect, it } from "vitest";

import { unfolded } from "#src/tool/release-notes";

const FOLDED = [
  "In short.",
  "### ✨ Features",
  "<details>\n<summary><b>Console</b> (2)</summary>",
  "- one\n- two",
  "</details>",
  "<details>\n<summary><b>API</b> (1)</summary>",
  "- three",
  "</details>",
  "### 🐛 Fixes",
  "- a fix",
].join("\n\n");

const PLAIN =
  "In short.\n\n### ✨ Features\n\n**Console** (2)\n\n- one\n- two\n\n**API** (1)\n\n- three\n\n### 🐛 Fixes\n\n- a fix";

describe("unfolded", () => {
  it("makes plain lists of the folded ones, and keeps the rest", () => {
    expect(unfolded(FOLDED)).toBe(PLAIN);
    expect(unfolded(PLAIN)).toBe(PLAIN);
  });

  it("reads notes edited on GitHub, whose lines end as on Windows", () => {
    expect(unfolded(FOLDED.replaceAll("\n", "\r\n"))).toBe(PLAIN);
  });

  it("leaves out what GitHub hides", () => {
    expect(unfolded("In short.\n\n<!--\nPromotion: #854\n-->")).toBe("In short.");
  });
});
