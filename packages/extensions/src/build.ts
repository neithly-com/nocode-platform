import { matchesGlob } from "node:path";

import { eventFileProblem, eventLabel } from "./event-files";
import { slugOf } from "./extension";
import { HOOK_POINT, type Plan, PLAN_VERSION, type PlanOperation, planKey } from "./plan";
import { sdkImportProblem, serviceAnswered, servicesAsked } from "./services";
import { withTablePrefix } from "./short-writing";

/**
 * What `neithly-studio extension build` makes of the sources of a module (ADR 0051): a plan per combination
 * of its boolean and choice settings, found as the SDK says. The files are its sources, read
 * without running them, but for `extension.ts`, whose conditions are functions: its caller
 * evaluates it and gives what `defineExtension` returned.
 */

type Label = { en: string; fr: string };
type SettingDefinition =
  | { type: "boolean"; default?: boolean; label?: Label }
  | { type: "choice"; options: readonly string[]; default?: string; label?: Label }
  | { type: "string" | "number"; env: string; default?: string | number; label?: Label }
  | { type: "secret"; env: string; generate?: number; label?: Label };

type Condition = (context: { settings: Record<string, unknown>; target: string }) => boolean;

/** What `defineExtension` gives, as far as the plans need it. */
export interface BuildDefinition {
  id: string;
  targets?: readonly string[];
  settings?: Record<string, SettingDefinition>;
  include?: Record<string, Condition>;
  exclude?: readonly string[];
}

export interface BuiltPlan {
  key: string;
  plan: Plan;
}

/**
 * The files of a module that are not code to copy: its manifest, its plans, its docs, its assets.
 * Its licence files are copied, `.md` or not: most licences ask to go with the code.
 */
const NOT_COPIED = [
  "extension.ts",
  "extension.json",
  "plans/**",
  "docs/**",
  "assets/**",
  "*.md",
  "package.json",
  "tsconfig.json",
  "vite.config.ts",
  "vitest.config.ts",
  // What the install of its author's packages leaves beside them.
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  // The types of its author's editor: several extensions compile together in a project, and each
  // would say its own settings (ADR 0096).
  "neithly.d.ts",
];

/** The values each plan setting takes: a boolean both, a choice each of its options. */
export function planCombinations(settings: BuildDefinition["settings"] = {}) {
  const names = Object.keys(settings)
    .filter((name) => settings[name]!.type === "boolean" || settings[name]!.type === "choice")
    .sort();
  let combinations: Record<string, boolean | string>[] = [{}];
  for (const name of names) {
    const definition = settings[name]!;
    const values: (boolean | string)[] =
      definition.type === "choice" ? [...definition.options] : [false, true];
    combinations = combinations.flatMap((done) =>
      values.map((value) => ({ ...done, [name]: value })),
    );
  }
  return combinations;
}

/** The values of every setting for a combination: the defaults of those that are not in a plan. */
function settingsFor(
  settings: BuildDefinition["settings"] = {},
  combination: Record<string, boolean | string>,
) {
  return Object.fromEntries(
    Object.entries(settings).map(([name, definition]) => [
      name,
      name in combination
        ? combination[name]
        : "default" in definition
          ? definition.default
          : undefined,
    ]),
  );
}

/**
 * The `settings` of `extension.json` that `extension.ts` says (E2): what `build` writes and `check`
 * compares. A label the author wrote in the manifest stays when `extension.ts` gives none, since
 * the SDK makes it optional; every other field is read from `extension.ts` alone.
 */
export function manifestSettings(
  settings: BuildDefinition["settings"] = {},
  written: unknown = {},
): Record<string, unknown> {
  const labels = (written ?? {}) as Record<string, { label?: unknown } | undefined>;
  return Object.fromEntries(
    Object.entries(settings).map(([name, definition]) => {
      const label = definition.label ?? labels[name]?.label;
      return [
        name,
        { ...definition, ...(label === undefined ? {} : { label }) } as Record<string, unknown>,
      ];
    }),
  );
}

/** The first string a key is given in the call of `define…` of a file: `method: "POST"`. */
function given(text: string, key: string) {
  return new RegExp(`\\b${key}\\s*:\\s*["'\`]([^"'\`]+)["'\`]`).exec(text)?.[1];
}

/**
 * What the object given to `call` says itself: neither what is written before it, nor what its
 * values hold (`run: () => ({ body: { order: "last" } })`), nor its comments.
 */
function ownKeys(text: string, call: string) {
  const tokens =
    /\/\/.*|\/\*[^]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|[^]/g;
  let depth = 0;
  let own = "";
  for (const [token] of text.slice(Math.max(0, text.indexOf(call))).matchAll(tokens)) {
    if (/^[)\]}]$/.test(token)) depth -= 1;
    // Inside the parenthesis of the call, then the brace of its object.
    if (depth === 2 && !/^\/[/*]/.test(token)) own += token;
    if (/^[([{]$/.test(token)) depth += 1;
    // Its object ends: what follows, the handler of a short function, says nothing of it.
    if (depth <= 1 && own !== "") break;
  }
  return own;
}

/** The name of the table a `*.table.ts` declares: `snakeCase.table("basic_auth_users", …)`. */
const tableName = (text: string) =>
  /\b(?:pgTable|table)\s*\(\s*["'`]([^"'`]+)["'`]/.exec(text)?.[1];

/**
 * What `export default route.post("/orders", …)` says: its method and its path. No path when it is not
 * written there: what its handler holds (`{ path: "/elsewhere" }`) is never taken for it.
 */
function shortRoute(text: string) {
  const found =
    /\bexport\s+default\s+route\s*\.\s*(get|post|put|patch|delete)\s*\(\s*(?:["'`]([^"'`]+)["'`])?/.exec(
      text,
    );
  return found ? { method: found[1]!.toUpperCase(), path: found[2] } : undefined;
}

/** The category of a node: in `node("…", { … })` it may be left out, for that of the extension. */
function categoryOf(text: string, slug: string) {
  const short = /\bexport\s+default\s+node\s*\(/.exec(text)?.[0];
  return short === undefined
    ? given(text, "category")
    : (given(ownKeys(text, short), "category") ?? slug);
}

/** A licence file at the root of a module, whatever its extension. */
const LICENCE = /^(LICEN[CS]E|COPYING|NOTICE)([-.].*)?$/;

const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The plans of a module, with what could not be read in its files, one line each. */
export function buildPlans(
  definition: BuildDefinition,
  files: Readonly<Record<string, string>>,
): { plans: BuiltPlan[]; problems: string[] } {
  const problems: string[] = [];
  const target = definition.targets?.[0] ?? "";
  const slug = slugOf(definition.id);
  const sources = Object.keys(files)
    .filter(
      (path) => LICENCE.test(path) || !NOT_COPIED.some((pattern) => matchesGlob(path, pattern)),
    )
    .filter((path) => !(definition.exclude ?? []).some((pattern) => matchesGlob(path, pattern)))
    .sort(byPath);
  for (const pattern of Object.keys(definition.include ?? {})) {
    if (!sources.some((path) => matchesGlob(path, pattern))) {
      problems.push(`include: ${pattern} names no file of the extension`);
    }
  }

  const plans = planCombinations(definition.settings).map((combination): BuiltPlan => {
    const settings = settingsFor(definition.settings, combination);
    const copied = sources.filter((path) =>
      Object.entries(definition.include ?? {}).every(
        ([pattern, condition]) => !matchesGlob(path, pattern) || condition({ settings, target }),
      ),
    );
    const of = (suffix: string) => copied.filter((path) => path.endsWith(suffix));
    const operations: PlanOperation[] = [{ op: "files", paths: copied }];
    for (const file of of(".table.ts")) {
      const name = tableName(withTablePrefix(files[file]!, slug));
      if (name === undefined) problems.push(`${file}: no table name written as a string`);
      else operations.push({ op: "table", name, file });
    }
    for (const definitionOf of Object.values(definition.settings ?? {})) {
      if (!("env" in definitionOf)) continue;
      if (definitionOf.type === "secret") {
        operations.push({ op: "env", name: definitionOf.env, secret: true });
      } else {
        operations.push({
          op: "env",
          name: definitionOf.env,
          ...(definitionOf.default === undefined ? {} : { default: String(definitionOf.default) }),
        });
      }
    }
    for (const file of of(".provider.ts")) {
      const kind = given(files[file]!, "kind");
      const name = given(files[file]!, "name");
      if (kind === undefined || name === undefined) {
        problems.push(`${file}: its kind and its name are not written as strings`);
      } else operations.push({ op: "provider", kind, name, file });
    }
    for (const file of of(".node.ts")) {
      const category = categoryOf(files[file]!, slug);
      if (category === undefined) problems.push(`${file}: its category is not written as a string`);
      else operations.push({ op: "node", file, category });
    }
    for (const file of of(".route.ts")) {
      const { method, path } = shortRoute(files[file]!) ?? {
        method: given(files[file]!, "method"),
        path: given(files[file]!, "path"),
      };
      if (method === undefined || path === undefined) {
        problems.push(`${file}: its method and its path are not written as strings`);
      } else {
        operations.push({ op: "route", method: method as "GET", path, file });
      }
    }
    for (const file of of(".event.ts")) {
      const label = eventLabel(files[file]!);
      const problem = eventFileProblem(file, files[file]!);
      if (label === undefined || label === "") {
        problems.push(`${file}: no export default event("…", …), its text written as a string`);
      } else operations.push({ op: "event", file, label });
      if (problem !== undefined) problems.push(problem);
    }
    for (const file of copied) {
      const problem = sdkImportProblem(file, files[file]!);
      if (problem !== undefined) problems.push(problem);
    }
    const asked = new Set(copied.flatMap((file) => servicesAsked(file, files[file]!)));
    for (const service of [...asked].sort()) operations.push({ op: "ask", service });
    for (const file of of(".answer.ts")) {
      const service = serviceAnswered(files[file]!);
      if (service === undefined) {
        problems.push(`${file}: no export default email.answer({ … }), of a service of the SDK`);
      } else operations.push({ op: "answer", service, file });
    }
    for (const file of of(".check.ts")) operations.push({ op: "check", file });
    for (const file of of(".hook.ts")) {
      const text = ownKeys(files[file]!, "defineHook(");
      const at = given(text, "at");
      const order = given(text, "order");
      if (at === undefined || !HOOK_POINT.test(at)) {
        problems.push(`${file}: its hook point is not written as a string, as nestjs.imports@1`);
      } else {
        operations.push({
          op: "hook",
          at,
          file,
          ...(order === "first" || order === "last" ? { order } : {}),
        });
      }
    }
    return {
      key: planKey(combination),
      plan: { plan: PLAN_VERSION, settings: combination, operations },
    };
  });
  return { plans, problems: [...new Set(problems)] };
}
