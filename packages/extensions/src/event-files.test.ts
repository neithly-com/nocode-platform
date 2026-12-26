import { describe, expect, it } from "vitest";

import { brokenEvent, eventFileProblem, eventLabel, eventName, MAX_EVENT_KB } from "./event-files";
import { expectLinear } from "./testing";

const file = (content: string, { label = '"Payment received"', head = "" } = {}) =>
  `import { event } from "@neithly-com/sdk";
import { z } from "zod";
${head}
export default event(${label}, ${content});
`;
const BEFORE = file("{ orderId: z.string(), amount: z.number().min(0) }");

describe("an event read from its file", () => {
  it("is named by its file and shown by its text", () => {
    expect(eventName("src/billing/payment-received.event.ts")).toBe("payment-received");
    expect(eventLabel(BEFORE)).toBe("Payment received");
    expect(eventLabel(file("{}", { label: "'It\\'s paid'" }))).toBe("It's paid");
  });

  it("has no text when it is not written there as a string", () => {
    expect(eventLabel(file("{}", { label: "LABEL" }))).toBeUndefined();
    expect(eventLabel(`export default event("One", {}, "more");`)).toBeUndefined();
    expect(eventLabel(`export const paid = event("Paid", {});`)).toBeUndefined();
    // Neither in a comment nor in a string.
    expect(eventLabel(`// export default event("No", {})\nexport default other;`)).toBeUndefined();
  });

  it("says its whole content itself: it imports no other file of its extension", () => {
    expect(eventFileProblem("src/a.event.ts", BEFORE)).toBeUndefined();
    expect(
      eventFileProblem("src/a.event.ts", `import { money } from "../money";\n${BEFORE}`),
    ).toMatch(/^src\/a\.event\.ts: it imports \.\.\/money/);
    expect(eventFileProblem("src/a.event.ts", `export { default } from "./b";`)).toBeDefined();
    // Nor by the name of its package, which the project resolves too.
    expect(
      eventFileProblem(
        "src/a.event.ts",
        `import { m } from "@repo/acme--stripe/src/m";\n${BEFORE}`,
      ),
    ).toBeDefined();
    expect(
      eventFileProblem("src/a.event.ts", BEFORE.replace("@neithly-com/sdk", "@repo/extension-sdk")),
    ).toBeUndefined();
  });
});

describe("a release that changes an event", () => {
  it.each([
    [
      "the text shown",
      file("{ orderId: z.string(), amount: z.number().min(0) }", { label: '"Paid"' }),
    ],
    [
      "an optional field more",
      file("{ orderId: z.string(), amount: z.number().min(0), note: z.string().optional() }"),
    ],
    [
      "a field with a default",
      file(
        "{ orderId: z.string(), currency: z.string().default('eur'), amount: z.number().min(0) }",
      ),
    ],
    [
      "a nullish field, documented",
      file(
        `{ orderId: z.string(), amount: z.number().min(0), note: z.string().nullish().describe("Why") }`,
      ),
    ],
    [
      "the documentation of a field",
      file(`{ orderId: z.string().describe("The order"), amount: z.number().min(0) }`),
    ],
    ["the order of its fields", file("{ amount: z.number().min(0), orderId: z.string() }")],
    [
      "comments and layout",
      file(
        "{\n  // The order, as Stripe says it\n  orderId: z.string(),\n  amount: z.number().min(0),\n}",
      ),
    ],
    [
      "the SDK under the name of the project",
      BEFORE.replace("@neithly-com/sdk", "@repo/extension-sdk").replace(
        "event }",
        "event, type Nothing }",
      ),
    ],
  ])("breaks nothing with %s", (_, after) => {
    // The SDK has another name in a project: both texts are compared as installed.
    const before = after.includes("@repo/")
      ? BEFORE.replace("@neithly-com/sdk", "@repo/extension-sdk")
      : BEFORE;
    expect(brokenEvent(before, after)).toBeUndefined();
  });

  it.each([
    ["a field removed", "{ orderId: z.string() }", "amount"],
    ["a field renamed", "{ orderId: z.string(), total: z.number().min(0) }", "amount"],
    ["another type", "{ orderId: z.int(), amount: z.number().min(0) }", "orderId"],
    ["another bound", "{ orderId: z.string(), amount: z.number().min(1) }", "amount"],
    [
      "a field no longer required",
      "{ orderId: z.string().optional(), amount: z.number().min(0) }",
      "orderId",
    ],
    [
      "a required field more",
      "{ orderId: z.string(), amount: z.number().min(0), at: z.string() }",
      "at",
    ],
    [
      "a required list of optional values",
      "{ orderId: z.string(), amount: z.number().min(0), notes: z.array(z.string().optional()) }",
      "notes",
    ],
    [
      "an optional field made required again",
      "{ orderId: z.string(), amount: z.number().min(0), at: z.string().optional().transform((at) => at!) }",
      "at",
    ],
    [
      "a schema in place of its fields",
      "z.object({ orderId: z.string(), amount: z.number().min(0) })",
      "content",
    ],
    [
      "fields from elsewhere",
      "{ ...shared, orderId: z.string(), amount: z.number().min(0) }",
      "content",
    ],
  ])("breaks with %s, and says which field", (_, content, broken) => {
    expect(brokenEvent(BEFORE, file(content))).toBe(broken);
  });

  it("compares the fields of a content written as a schema", () => {
    const schema = (fields: string, more = "") =>
      file(`z.object({ id: z.string()${fields} })${more}`);
    expect(brokenEvent(schema(""), schema(", note: z.string().optional()"))).toBeUndefined();
    expect(brokenEvent(schema(""), schema(", note: z.string()"))).toBe("note");
    expect(brokenEvent(schema(", note: z.string()"), schema(""))).toBe("note");
    // A rule on the whole is not followed.
    expect(brokenEvent(schema(""), schema("", ".strict()"))).toBe("content");
  });

  it("breaks when what its content is made with changes", () => {
    const status = (values: string) =>
      file("{ status }".replace("status }", "status: Status }"), {
        head: `const Status = z.enum([${values}]);`,
      });
    expect(brokenEvent(status(`"paid"`), status(`"paid"`))).toBeUndefined();
    expect(brokenEvent(status(`"paid"`), status(`"paid", "late"`))).toBe("content");
    const imported = (from: string) =>
      `import { Money } from "${from}";\n${file("{ amount: Money }")}`;
    expect(brokenEvent(imported("money"), imported("other-money"))).toBe("content");
  });

  it("is not misled by a bracket in a string or a pattern", () => {
    const code = (more = "") =>
      file(`{ code: z.string().regex(/^[,{(]/), sign: z.literal("}"), end: z.int()${more} }`);
    expect(brokenEvent(code(), code())).toBeUndefined();
    expect(brokenEvent(code(), code(", at: z.int()"))).toBe("at");
    expect(brokenEvent(code(), code().replace("[,{(]", "[,{]"))).toBe("code");
  });

  it("reads on after a pattern with slashes, in a function or after a return", () => {
    const rule = (check: string, most: number) =>
      file(`{ url: z.string().refine((v) => ${check} && v.length < ${most}) }`);
    for (const check of ["/a\\//.test(v)", "((u) => { return /[/*]/.test(u); })(v)"]) {
      expect(brokenEvent(rule(check, 5), rule(check, 5))).toBeUndefined();
      expect(brokenEvent(rule(check, 5), rule(check, 1))).toBe("url");
    }
  });

  it("breaks when it cannot be read, unless nothing changed", () => {
    expect(brokenEvent("export default made();", "export default made();\n")).toBeUndefined();
    expect(brokenEvent("export default made();", BEFORE)).toBe("content");
  });
});

describe("a file that is too large, or that nothing closes", () => {
  it("is refused past the size of an event, counted in bytes", () => {
    const sized = (bytes: number) => BEFORE + "/".repeat(bytes - BEFORE.length);
    expect(eventFileProblem("src/a.event.ts", sized(MAX_EVENT_KB * 1024))).toBeUndefined();
    expect(eventFileProblem("src/a.event.ts", sized(MAX_EVENT_KB * 1024 + 1))).toBe(
      "src/a.event.ts: it is larger than 50 KB, the most the file of an event may be",
    );
    expect(eventFileProblem("src/a.event.ts", "é".repeat(MAX_EVENT_KB * 600))).toBeDefined();
  });

  // Each made the reading look again, from every character, for an end that never comes. Twice the
  // size took four times as long, or far more.
  it.each([
    ["words with no import", "a "],
    ["imports from nowhere", "import a "],
    ["comments left open", "/*"],
    ["strings left open", `"\\`],
    ["strings left open, in single quotes", "'\\"],
    ["templates left open", "`\\"],
    ["patterns left open", "=/[a]"],
    ["the sets of a pattern left open", "=/[=/]"],
    ["sets left open", "=/[ "],
    ["brackets left open", "({["],
    ["documentations left open", ".describe("],
    ["an import that names nothing", " ", "import"],
  ])(
    "is read in a time that follows its size: %s",
    (_, repeated, head = "") => {
      expectLinear(
        MAX_EVENT_KB * 1024,
        (size) => head + repeated.repeat(size / repeated.length),
        (text) => {
          const whole = `export default event("Paid", { id: ${text}`;
          for (const said of [text, whole]) {
            brokenEvent(said, `${said} `);
            eventLabel(said);
            eventFileProblem("src/a.event.ts", said.slice(0, MAX_EVENT_KB * 1000));
          }
        },
      );
      // Six readings each: a loaded runner needs more than the usual five seconds.
    },
    30_000,
  );

  it("does not hide what follows a comment or a string left open", () => {
    expect(brokenEvent(`${BEFORE}/* a`, `${BEFORE}/* b`)).toBe("content");
    expect(brokenEvent(`${BEFORE}/*/ a`, `${BEFORE}/*/ b`)).toBe("content");
    expect(brokenEvent(`${BEFORE}' a`, `${BEFORE}' b`)).toBe("content");
  });
});
