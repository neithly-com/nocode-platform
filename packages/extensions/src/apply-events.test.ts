import { describe, expect, it } from "vitest";

import {
  type InstallInput,
  LOCK_FILE,
  planInstall,
  planOverrides,
  planRemove,
  readLock,
} from "./apply";
import { buildPlans } from "./build";
import { extensionSchema } from "./extension";
import { problemsOfPlan } from "./plan";

// An extension that sends events (ADR 0097): how an application declares them, and what an update
// may do to them.

const KEY = "acme--stripe";
const PAID = `import { event } from "@neithly-com/sdk";
import { z } from "zod";

export default event("Payment received", { orderId: z.string(), amount: z.number() });
`;
const REFUNDED = PAID.replace("Payment received", "Payment refunded");
const FILES: Record<string, string> = {
  "src/payment-received.event.ts": PAID,
  "src/payment-refunded.event.ts": REFUNDED,
};

const PROJECT: Record<string, string> = {
  "pnpm-workspace.yaml": "catalog:\n  zod: ^4.6.7\n",
  "apps/api/package.json": `{ "name": "api" }\n`,
  "apps/api/src/app.module.ts": `import { Module } from "@nestjs/common";\n\n@Module({ imports: [] })\nexport class AppModule {}\n`,
  "apps/api/src/workflows/workflows.module.ts":
    "export class WorkflowsModule {\n  static forFeature({ events }) {}\n}\n",
};
const LIST = "apps/api/src/extensions.ts";
const packaged = (file: string) => `packages/${KEY}/${file}`;

function install(
  project: Record<string, string>,
  files: Record<string, string>,
  more: Partial<InstallInput> & { version?: string } = {},
) {
  const { version = "1.0.0", ...input } = more;
  const result = planInstall({
    extension: extensionSchema.parse({
      manifest: 2,
      kind: "module",
      id: "acme/stripe",
      name: "Stripe",
      version,
      targets: ["nestjs"],
    }),
    plan: buildPlans({ id: "acme/stripe", targets: ["nestjs"] }, files).plans[0]!.plan,
    settings: {},
    apps: [{ folder: "api", kind: "nestjs" }],
    source: { repository: "acme/stripe", folder: "", commit: "c".repeat(40) },
    extensionFile: (path) => files[path],
    projectFile: (path) => project[path],
    sdkFiles: [{ path: "src/index.ts", content: "export {};\n" }],
    ...input,
  });
  return { ...result, after: applied(project, result.changes) };
}

function applied(
  project: Record<string, string>,
  changes: { path: string; content: string | null }[],
) {
  const next = { ...project };
  for (const { path, content } of changes) {
    if (content === null) delete next[path];
    else next[path] = content;
  }
  return next;
}

const installed = install(PROJECT, FILES).after;
const update = (files: Record<string, string>, more: Partial<InstallInput> = {}) =>
  install(installed, files, {
    version: "2.0.0",
    baseFile: (path) => FILES[path],
    eventUsers: () => [],
    ...more,
  });

describe("installing an extension that sends events", () => {
  it("refuses the file of an event that is too large to be one, at an update too", () => {
    const large: Record<string, string> = {
      ...FILES,
      "src/payment-received.event.ts": PAID + " ".repeat(60_000),
    };
    const said =
      "src/payment-received.event.ts: it is larger than 50 KB, the most the file of an event may be";
    expect(install(PROJECT, FILES, { extensionFile: (path) => large[path] }).problems).toContain(
      said,
    );
    expect(update(FILES, { extensionFile: (path) => large[path] }).problems).toEqual([said]);
  });

  it("declares each to the engine, and exports a constant for the code of the project", () => {
    const { problems, after } = install(PROJECT, FILES);
    expect(problems).toEqual([]);
    const list = after[LIST]!;
    expect(list).toContain(
      `import acmeStripe0 from "@repo/acme--stripe/src/payment-received.event";`,
    );
    expect(list).toContain(
      `export const stripePaymentReceivedEvent = engineEvent("acme--stripe.payment-received", acmeStripe0);`,
    );
    expect(list).toContain(
      `events: { "payment-received": acmeStripe0, "payment-refunded": acmeStripe1 },`,
    );
    expect(list).toContain(
      "modules: [eventsModule([stripePaymentReceivedEvent, stripePaymentRefundedEvent], ENGINE_PARTS)],",
    );
    // A module is made as the list is read: what it is made of comes before.
    expect(list.indexOf("export const stripePaymentReceivedEvent")).toBeLessThan(
      list.indexOf("export const EXTENSIONS"),
    );
  });

  it("writes a lock that an older tool refuses", () => {
    const lock = readLock(installed[LOCK_FILE]);
    expect(lock.version).toBe(6);
    expect(lock.extensions[KEY]!.events).toEqual([
      { file: "src/payment-received.event.ts", label: "Payment received" },
      { file: "src/payment-refunded.event.ts", label: "Payment refunded" },
    ]);
  });

  it("names nothing of the engine in the list of an application without an event", () => {
    const { after } = install(PROJECT, { "src/code.ts": "export {};\n" });
    expect(after[LIST]).not.toMatch(/workflow/i);
    expect(readLock(after[LOCK_FILE]).version).toBe(1);
  });

  it("is refused in an application without the engine", () => {
    const { "apps/api/src/workflows/workflows.module.ts": _, ...bare } = PROJECT;
    expect(install(bare, FILES).problems).toEqual([
      expect.stringMatching(/^apps\/api has no workflow engine, .*acme\/stripe/),
    ]);
  });

  it("is refused when an event imports a file of the extension, even by a plan written by hand", () => {
    const files = { ...FILES, "src/payment-received.event.ts": `import "./money";\n${PAID}` };
    expect(install(PROJECT, files).problems).toEqual([
      expect.stringContaining("src/payment-received.event.ts: it imports ./money"),
    ]);
  });
});

describe("updating an extension that sends events", () => {
  const paid = (content: string) => ({
    ...FILES,
    "src/payment-received.event.ts": PAID.replace(/\{ orderId.*\}/, content),
  });

  it("takes an optional field more, and another text", () => {
    const files = paid("{ orderId: z.string(), amount: z.number(), note: z.string().optional() }");
    const { problems, after } = update(files);
    expect(problems).toEqual([]);
    expect(after[packaged("src/payment-received.event.ts")]).toContain("note");
  });

  it("refuses to change an event in a breaking way, and says which field", () => {
    expect(update(paid("{ orderId: z.string(), amount: z.string() }")).problems).toEqual([
      expect.stringMatching(/^Stripe 2\.0\.0 changes amount in the event payment-received/),
    ]);
    expect(update(paid("z.any()")).problems).toEqual([
      expect.stringMatching(/^Stripe 2\.0\.0 changes what the event payment-received carries/),
    ]);
  });

  it("judges the release alone when the person changed the file, and the two when it is unread", () => {
    const path = packaged("src/payment-received.event.ts");
    const edited = {
      ...installed,
      [path]: installed[path]!.replace("z.number() }", "z.number(), ours: z.int().optional() }"),
    };
    const files = paid("{ orderId: z.string(), amount: z.number(), note: z.string().optional() }");
    const known = install(edited, files, { version: "2.0.0", baseFile: (at) => FILES[at] });
    expect(known.problems).toEqual([]);
    expect(known.merges.map((merge) => merge.path)).toEqual([path]);
    expect(install(edited, files, { version: "2.0.0" }).problems).toEqual([
      expect.stringContaining("changes ours in the event payment-received"),
    ]);
  });

  it("knows an event whose file changed folder", () => {
    const { "src/payment-received.event.ts": text, ...rest } = FILES;
    const moved = (content: string) => ({
      ...rest,
      "src/billing/payment-received.event.ts": content,
    });
    expect(update(moved(text!)).problems).toEqual([]);
    expect(update(moved(text!.replace("z.number()", "z.int()"))).problems).toHaveLength(1);
  });

  const { "src/payment-refunded.event.ts": _, ...without } = FILES;
  const kept = packaged("kept/payment-refunded.event.ts");
  const eventUsers = (constant: string) =>
    constant === "stripePaymentRefundedEvent" ? ["apps/api/src/refund.workflow.ts"] : [];

  it("lets go an event that nothing uses", () => {
    const { after, warnings } = update(without);
    expect(warnings).toEqual([]);
    expect(Object.keys(after).filter((path) => path.includes("refunded"))).toEqual([]);
    expect(after[LIST]).not.toContain("Refunded");
  });

  it("keeps one the project uses declared, with the file as the person left it", () => {
    const edited = {
      ...installed,
      [packaged("src/payment-refunded.event.ts")]: `// Ours\n${REFUNDED}`,
    };
    const { after, warnings } = install(edited, without, {
      version: "2.0.0",
      baseFile: (path) => FILES[path],
      eventUsers,
    });
    expect(warnings).toEqual([
      "Stripe 2.0.0 no longer sends the event payment-refunded, still used in apps/api/src/refund.workflow.ts: it stays declared, and starts nothing any more",
    ]);
    expect(after[kept]).toBe(`// Ours\n${REFUNDED}`);
    expect(after[packaged("src/payment-refunded.event.ts")]).toBeUndefined();
    expect(after[LIST]).toContain(`"acme--stripe.payment-refunded"`);
    expect(after[LIST]).toContain("kept/payment-refunded.event");
    // The extension sends it no more.
    expect(after[LIST]).toContain(`events: { "payment-received": acmeStripe0 },`);
  });

  it("keeps one when it is not known whether the project uses it", () => {
    const { after, warnings } = update(without, { eventUsers: () => undefined });
    expect(after[kept]).toBeDefined();
    expect(warnings).toEqual([expect.stringContaining("which the project may still use")]);
  });

  it("keeps it through the next updates, without saying so again, until nothing uses it", () => {
    const once = update(without, { eventUsers }).after;
    const next = (users: InstallInput["eventUsers"]) =>
      install(once, without, {
        version: "3.0.0",
        baseFile: (path) => without[path],
        ...(users ? { eventUsers: users } : {}),
      });
    const still = next(eventUsers);
    expect(still.after[kept]).toBeDefined();
    expect(still.warnings).toEqual([]);
    const gone = next(() => []);
    expect(gone.after[kept]).toBeUndefined();
    expect(readLock(gone.after[LOCK_FILE]).extensions[KEY]!.events).toHaveLength(1);
  });

  it("takes back one a release brings again, with the content it had", () => {
    const once = update(without, { eventUsers }).after;
    const again = (files: Record<string, string>) =>
      install(once, files, { version: "3.0.0", baseFile: (path) => without[path], eventUsers });
    const back = again(FILES);
    expect(back.problems).toEqual([]);
    expect(back.after[kept]).toBeUndefined();
    expect(back.after[packaged("src/payment-refunded.event.ts")]).toBeDefined();
    expect(
      again({ ...FILES, "src/payment-refunded.event.ts": REFUNDED.replace("amount", "total") })
        .problems,
    ).toEqual([expect.stringContaining("changes amount in the event payment-refunded")]);
  });

  it("takes everything away with the extension, what it kept included", () => {
    const once = update(without, { eventUsers }).after;
    const { changes, problems } = planRemove({
      slug: KEY,
      deleteTables: false,
      projectFile: (path) => once[path],
      sdkFiles: [],
    });
    expect(problems).toEqual([]);
    const after = applied(once, changes);
    expect(Object.keys(after).filter((path) => path.startsWith(`packages/${KEY}`))).toEqual([]);
    expect(after[LIST]).not.toMatch(/Event/);
  });

  it("changes a route without touching the events", () => {
    const { changes, problems } = planOverrides({
      slug: KEY,
      overrides: {},
      projectFile: (path) => installed[path],
      sdkFiles: [],
    });
    expect(problems).toEqual([]);
    expect(changes).toEqual([]);
  });
});

it("refuses two events that one constant would name", () => {
  const files = { "src/connect-paid.event.ts": PAID };
  const first = install(PROJECT, files).after;
  const { problems } = install(
    first,
    { "src/paid.event.ts": PAID },
    {
      extension: extensionSchema.parse({
        manifest: 2,
        kind: "module",
        id: "bob/stripe-connect",
        name: "Connect",
        version: "1.0.0",
        targets: ["nestjs"],
      }),
    },
  );
  expect(problems).toEqual([expect.stringMatching(/would both be called stripeConnectPaidEvent$/)]);
});

describe("installing an extension that runs a workflow of the project", () => {
  // The plan names the call, as the file of an event is named: the tool needs the engine for it.
  const calling = (project: Record<string, string>) => {
    const plan = buildPlans({ id: "acme/stripe", targets: ["nestjs"] }, {}).plans[0]!.plan;
    return install(
      project,
      {},
      {
        plan: {
          ...plan,
          operations: [...plan.operations, { op: "call" as const, workflow: "new-person" }],
        },
      },
    );
  };

  const WITH_CALL: Record<string, string> = {
    ...PROJECT,
    "packages/workflow/src/engine.ts": "export interface Engine { callWorkflow(): void }\n",
  };

  it("writes the call in the lock, at the version that says it", () => {
    const { problems, after } = calling(WITH_CALL);
    expect(problems).toEqual([]);
    const lock = readLock(after[LOCK_FILE]);
    expect(lock.version).toBe(8);
    expect(lock.extensions[KEY]!.calls).toEqual(["new-person"]);
  });

  it("is refused in an application without the engine, as an extension with events is", () => {
    const { "apps/api/src/workflows/workflows.module.ts": _, ...bare } = WITH_CALL;
    expect(calling(bare).problems).toEqual([
      expect.stringMatching(/^apps\/api has no workflow engine, .*acme\/stripe/),
    ]);
  });

  it("is refused when the engine takes events but has no call yet, as in a project made before it", () => {
    // `forFeature` is there, `callWorkflow` is not: the code of the tool in the project is older.
    expect(calling(PROJECT).problems).toEqual([expect.stringMatching(/has no workflow engine/)]);
  });

  it("names the workflow twice as an error of the plan", () => {
    const plan = buildPlans({ id: "acme/stripe", targets: ["nestjs"] }, {}).plans[0]!.plan;
    const twice = {
      ...plan,
      operations: [
        ...plan.operations,
        { op: "call" as const, workflow: "a" },
        { op: "call" as const, workflow: "a" },
      ],
    };
    expect(problemsOfPlan(twice, "plan")).toContain("The call of a is there twice");
  });
});
