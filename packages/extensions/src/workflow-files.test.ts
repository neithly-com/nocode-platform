import { describe, expect, it } from "vitest";

import { expectLinear } from "./testing";
import { MAX_WORKFLOW_KB, readWorkflow } from "./workflow-files";

const FILE = "src/billing/thank-customer.workflow.ts";
const read = (options: string, handler = "() => 1", name = `"Thank the customer"`) =>
  readWorkflow(
    FILE,
    `import { workflow } from "@neithly-com/sdk";
import paid from "../events/paid.event";
import { helper } from "./helper";

// export default workflow("Not this one", { on: other }, () => 1);
export default workflow(${name}, ${options}, ${handler});
`,
  );

describe("what starts a workflow", () => {
  it("is an event, known by its file", () => {
    expect(read("{ on: paid }")).toEqual({
      label: "Thank the customer",
      start: { on: "src/events/paid.event.ts" },
      problems: [],
    });
  });

  it.each([
    `import "./users.table";`,
    `const lazy = () => import("./lazy");`,
    `const here = import.meta.url;`,
  ])("is read beside an import that brings no name: %s", (line) => {
    const code = `${line}
import paid from "./paid.event";
export default workflow("Thank", { on: paid }, async ({ step }) => step("Send", () => 1));
`;
    expect(readWorkflow("src/thank.workflow.ts", code)).toEqual({
      label: "Thank",
      start: { on: "src/paid.event.ts" },
      problems: [],
    });
  });

  it("is a time, with its time zone or not", () => {
    expect(read(`{ every: 'day at 8:00' }`).start).toEqual({ every: "day at 8:00" });
    expect(read(`{ every: "hour", timezone: "Europe/Paris", }`).start).toEqual({
      every: "hour",
      timezone: "Europe/Paris",
    });
  });

  it.each([
    ["{}", "says what starts it once"],
    [`{ on: paid, every: "hour" }`, "says what starts it once"],
    ["OPTIONS", "says what starts it once"],
    ["{ on: helper }", "an event it imports from its file"],
    ["{ on: unknown }", "an event it imports from its file"],
    [`{ on: event("Paid", {}) }`, "an event it imports from its file"],
    [`{ every: "day at 25:00" }`, "is not a time it can start at"],
    ["{ every: TIME }", "TIME is not a time it can start at"],
    [`{ every: "hour", timezone: "Paris" }`, `"Paris" is not a time zone`],
  ])("%s is refused", (options, problem) => {
    const { start, problems } = read(options);
    expect(start).toBeUndefined();
    expect(problems).toEqual([expect.stringContaining(problem)]);
  });

  it("needs a name written as a string", () => {
    for (const name of ["NAME", '""', "`Thank ${who}`"]) {
      expect(read("{ on: paid }", "() => 1", name).problems).toEqual([
        expect.stringContaining("no export default workflow"),
      ]);
    }
  });
});

describe("the steps of a workflow", () => {
  const problems = (body: string) =>
    read("{ on: paid }", `async ({ step, sleep }) => { ${body} }`).problems;

  it("are known by a name, or by the key beside it", () => {
    expect(
      problems(`await step("Send the receipt", () => ({ a: [1, 2] }), { attempts: 3 });
        const sent = await step<Record<string, number>>("Count it", async () => { return 1; });
        for (const each of list) await step("Send the receipt", () => each);
        await step("発送", () => 1, { key: "ship" });
        stairs.step(4);`),
    ).toEqual([]);
  });

  it.each([
    ["await step(name, () => 1);", "written as a string"],
    ["await step(`Send ${id}`, () => 1);", "written as a string"],
    [`await step("発送", () => 1);`, `the step "発送" needs a key`],
    [`await step("Ship", () => 1, { key: "Ship it" });`, `the step "Ship" needs a key`],
    [
      `await step("Send it", () => 1); await step("Send it!", () => 2);`,
      `the steps "Send it" and "Send it!" have the same key, send-it`,
    ],
    [
      `await step("Send", () => 1); await step("Post", () => 2, { key: "send" });`,
      `the steps "Send" and "Post" have the same key, send`,
    ],
    // The key under which the engine keeps the sleeps of the run.
    [`await step("Sleep", () => 1);`, `the steps "sleep()" and "Sleep" have the same key, sleep`],
  ])("%s is refused", (body, problem) => {
    expect(problems(body)).toEqual([expect.stringContaining(problem)]);
  });
});

describe("the file of a workflow that is too large, or that nothing closes", () => {
  it("is refused past its size", () => {
    const file = `export default workflow("Thank", { every: "hour" }, () => 1);\n`;
    const large = file + " ".repeat(MAX_WORKFLOW_KB * 1024 - file.length);
    expect(readWorkflow("src/a.workflow.ts", large).problems).toEqual([]);
    expect(readWorkflow("src/a.workflow.ts", `${large} `)).toEqual({
      problems: [
        "src/a.workflow.ts: it is larger than 100 KB, the most the file of a workflow may be",
      ],
    });
  });

  // A step may hold another, and so on: reading each again from the start would square the time.
  it.each([
    ["steps left open", `step("a",() => `, ""],
    ["steps in steps", `step("a",()=>`, ")"],
    ["steps beside steps", `step("a",1,{key:`, "})"],
    ["steps whose types are left open", "step<", ""],
  ])(
    "is read in a time that follows its size: %s",
    (_, open, close) => {
      expectLinear(
        MAX_WORKFLOW_KB * 1000,
        (size) => {
          const count = Math.floor(size / (open.length + close.length));
          return open.repeat(count) + close.repeat(count);
        },
        (body) => read("{ on: paid }", `({ step }) => { ${body} }`),
      );
    },
    30_000,
  );
});
