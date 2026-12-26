import { describe, expect, it } from "vitest";

import { readWorkflow } from "./workflow-files";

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
  ])("%s is refused", (body, problem) => {
    expect(problems(body)).toEqual([expect.stringContaining(problem)]);
  });
});
