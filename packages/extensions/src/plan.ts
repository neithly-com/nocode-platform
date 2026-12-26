import { cronOfEvery } from "@repo/extension-sdk/reading";
import { z } from "zod";

import { eventName, KEPT_IN_PACKAGE } from "./event-files";
import { tablePrefix } from "./short-writing";
import { needSchema, typeName } from "./table-needs";
import { parseRange } from "./versions";
import { isTimeZone, workflowName } from "./workflow-files";

/**
 * The plan of an extension (ADR 0051): what installing it does to a project, for one combination
 * of its plan settings. A closed list of operations, each one the tool knows how to show, apply and
 * undo; an unknown one is refused. The tool never runs the code of an extension to install it: it
 * reads this. Browser-safe, as the console shows a plan before it is applied.
 */

/** The version of the plan format this tool reads. */
export const PLAN_VERSION = 1;

const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
/** The name of a hook point and its version. */
export const HOOK_POINT = /^[a-z]+(\.[a-z-]+)+@[1-9]\d*$/;

/**
 * A file of the package, relative to its root: no absolute path, no `..`, no backslash. Every path
 * of a plan stays inside `packages/<slug>` of the project.
 */
const packagePath = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.includes("\\") &&
      !path.split("/").some((part) => part === ".." || part === "." || part === ""),
    { message: "A path inside the package" },
  );

/** An npm package name, scoped or not. */
export const npmName = z.string().regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/);

/**
 * The versions an extension asks of a package, in one word: `^1.2.0`, `~1.2.0` or `1.2.0`. It is
 * written as it is in the catalog of the project, where `>=1.0.0 <2.0.0` would not be read.
 */
export const npmRange = z
  .string()
  .max(100)
  .regex(/^[\^~]?\d[\w.+-]*$/)
  .refine((text) => parseRange(text) !== undefined);

const operationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("files"),
    paths: z.array(packagePath).min(1),
    /** Copied only for the applications of this kind; for all when absent. */
    target: z.string().regex(ID).optional(),
  }),
  z.object({
    op: z.literal("dependency"),
    /** Added to the catalog of the project, by name and range. */
    catalog: z.record(npmName, npmRange),
  }),
  z.object({
    op: z.literal("table"),
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    file: packagePath,
  }),
  /** A type it brings for the tables of the project (ADR 0100): its file is what names it. */
  z.object({
    op: z.literal("type"),
    file: packagePath,
    label: z.string().min(1).max(200),
    /** For one table of the project, or for as many as it wants. */
    unique: z.boolean(),
    columns: z.array(needSchema),
  }),
  /** The columns it asks of the table of the people, whatever it is called there. */
  z.object({ op: z.literal("people"), file: packagePath, columns: z.array(needSchema) }),
  z.object({
    op: z.literal("route"),
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    path: z.string().regex(/^\/[A-Za-z0-9/:_.-]*$/),
    file: packagePath,
  }),
  z.object({
    op: z.literal("provider"),
    kind: z.string().regex(ID),
    name: z.string().regex(ID),
    file: packagePath,
  }),
  z.object({ op: z.literal("node"), file: packagePath, category: z.string().regex(ID) }),
  /** A workflow of the extension, run by the engine of the application (ADR 0097). */
  z.object({
    op: z.literal("workflow"),
    file: packagePath,
    /** The text it is shown by: its file is what names it. */
    label: z.string().min(1).max(200),
    /** The event of the extension that starts it, by its name: `payment-received`. */
    on: z.string().regex(ID).optional(),
    /** Or the time it starts at, as its author writes it: `day at 8:00`. */
    every: z
      .string()
      .refine((every) => cronOfEvery(every) !== undefined, { message: "A time: day at 8:00" })
      .optional(),
    /** The time zone of `every`, UTC without it. */
    timezone: z.string().refine(isTimeZone, { message: "A time zone: Europe/Paris" }).optional(),
  }),
  /** An event of the extension, which the workflows of the project may start on (ADR 0097). */
  z.object({
    op: z.literal("event"),
    file: packagePath,
    /** The text it is shown by: its file is what names it. */
    label: z.string().min(1).max(200),
  }),
  /** A check of its own rules, run in the executor with the checks of the project (ADR 0092). */
  z.object({ op: z.literal("check"), file: packagePath }),
  z.object({
    op: z.literal("env"),
    name: z.string().regex(ENV_NAME),
    secret: z.boolean().optional(),
    default: z.string().max(1000).optional(),
  }),
  z.object({
    op: z.literal("hook"),
    /** A named, versioned hook point of the application (ADR 0076): `nestjs.imports@1`. */
    at: z.string().regex(HOOK_POINT),
    file: packagePath,
    /** Among the extensions at the same point: before or after the others, else by their keys. */
    order: z.enum(["first", "last"]).optional(),
  }),
]);
export type PlanOperation = z.infer<typeof operationSchema>;

/** The values of the plan settings a plan is for: a boolean or the option of a choice. */
const planSettings = z.record(
  z.string().regex(/^[a-z][A-Za-z0-9]*$/),
  z.union([z.boolean(), z.string().regex(ID)]),
);

export const planSchema = z.object({
  plan: z.literal(PLAN_VERSION),
  settings: planSettings,
  operations: z.array(operationSchema),
});
export type Plan = z.infer<typeof planSchema>;

/** The suffix each operation that names a file expects: how the SDK found it. */
const SUFFIXES: Partial<Record<PlanOperation["op"], readonly string[]>> = {
  table: [".table.ts"],
  type: [".type.ts"],
  people: [".ts"],
  route: [".route.ts"],
  provider: [".provider.ts"],
  node: [".node.ts"],
  workflow: [".workflow.ts"],
  event: [".event.ts"],
  hook: [".hook.ts"],
  check: [".check.ts"],
};

/**
 * What is wrong with a plan for the extension of `slug` (its name), one line each, beyond its shape:
 * a name without the prefix of the extension, a file the plan does not copy or of the wrong suffix,
 * the same table, route, variable or event twice.
 */
export function problemsOfPlan(plan: Plan, slug: string): string[] {
  const problems: string[] = [];
  const prefix = tablePrefix(slug);
  const envPrefix = `${slug.toUpperCase().replaceAll("-", "_")}_`;
  const copied = new Set(
    plan.operations.flatMap((each) => (each.op === "files" ? each.paths : [])),
  );
  const events = new Set(
    plan.operations.flatMap((each) => (each.op === "event" ? [eventName(each.file)] : [])),
  );
  const seen = new Set<string>();
  const once = (key: string, what: string) => {
    if (seen.has(key)) problems.push(`${what} is there twice`);
    seen.add(key);
  };
  for (const [index, operation] of plan.operations.entries()) {
    const at = `operations.${index}`;
    if ("file" in operation) {
      if (!copied.has(operation.file)) {
        problems.push(`${at}.file: ${operation.file} is not among the files the plan copies`);
      }
      const suffixes = SUFFIXES[operation.op] ?? [];
      if (!suffixes.some((suffix) => operation.file.endsWith(suffix))) {
        problems.push(
          `${at}.file: ${operation.op === "event" ? "an" : "a"} ${operation.op} is in a file ending ${suffixes.join(" or ")}`,
        );
      }
    }
    switch (operation.op) {
      case "table":
        if (!operation.name.startsWith(prefix)) {
          problems.push(`${at}.name: a table of the extension starts with ${prefix}`);
        }
        once(`table ${operation.name}`, `The table ${operation.name}`);
        break;
      case "type":
        once(`type ${typeName(operation.file)}`, `The type ${typeName(operation.file)}`);
        break;
      case "env":
        if (!operation.name.startsWith(envPrefix)) {
          problems.push(`${at}.name: a variable of the extension starts with ${envPrefix}`);
        }
        once(`env ${operation.name}`, `The variable ${operation.name}`);
        break;
      case "route":
        once(
          `route ${operation.method} ${operation.path}`,
          `The route ${operation.method} ${operation.path}`,
        );
        break;
      case "event": {
        const name = eventName(operation.file);
        if (!ID.test(name)) {
          problems.push(
            `${at}.file: ${operation.file} names an event, in lowercase words joined by dashes: payment-received.event.ts`,
          );
        }
        // Where the tool keeps those a later release drops.
        if (operation.file.startsWith(KEPT_IN_PACKAGE)) {
          problems.push(`${at}.file: ${KEPT_IN_PACKAGE} is the folder of the tool`);
        }
        once(`event ${name}`, `The event ${name}`);
        break;
      }
      case "workflow": {
        const name = workflowName(operation.file);
        const { on, every, timezone } = operation;
        if (!ID.test(name)) {
          problems.push(
            `${at}.file: ${operation.file} names a workflow, in lowercase words joined by dashes: thank-customer.workflow.ts`,
          );
        }
        if (operation.file.startsWith(KEPT_IN_PACKAGE)) {
          problems.push(`${at}.file: ${KEPT_IN_PACKAGE} is the folder of the tool`);
        }
        if ((on === undefined) === (every === undefined)) {
          problems.push(`${at}: the workflow ${name} starts on an event or at a time, one of them`);
        }
        if (timezone !== undefined && every === undefined) {
          problems.push(`${at}.timezone: only a workflow that starts at a time has one`);
        }
        if (on !== undefined && !events.has(on)) {
          problems.push(`${at}.on: the extension has no event ${on}`);
        }
        once(`workflow ${name}`, `The workflow ${name}`);
        break;
      }
      case "provider":
        once(
          `provider ${operation.kind} ${operation.name}`,
          `The provider ${operation.kind} ${operation.name}`,
        );
        break;
    }
  }
  return problems;
}

/**
 * The name of the plan of `settings` among those of a version, `plans/<key>.json`: the settings
 * sorted by name, `name=value` joined by commas, `default` when there are none. Readable, stable,
 * and safe as a file name since names and options are plain words.
 */
export function planKey(settings: Record<string, boolean | string>): string {
  const entries = Object.entries(settings).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries.length === 0
    ? "default"
    : entries.map(([name, value]) => `${name}=${value}`).join(",");
}
