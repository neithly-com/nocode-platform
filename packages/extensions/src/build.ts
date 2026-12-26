import { matchesGlob } from "node:path";

import { eventFileProblem, eventLabel, eventName } from "./event-files";
import { slugOf } from "./extension";
import {
  HOOK_POINT,
  npmName,
  npmRange,
  type Plan,
  PLAN_VERSION,
  type PlanOperation,
  planKey,
} from "./plan";
import { providerName, withTablePrefix } from "./short-writing";
import { emptiedColumnProblems, tableNeedsOf } from "./table-needs";
import { readWorkflow } from "./workflow-files";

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

/**
 * What `export default signIn("Email and password", …)` (or `roles(…)`) says: the kind of provider
 * and its name.
 */
function shortSignIn(text: string) {
  const name = /\bexport\s+default\s+(signIn|roles)\s*\(\s*(?:["'`]([^"'`]+)["'`])?/.exec(text);
  return name
    ? {
        kind: name[1] === "roles" ? "roles" : "auth",
        name: name[2] === undefined ? undefined : providerName(name[2]),
      }
    : undefined;
}

/** The hook point each function of `hook` is for. */
const SHORT_HOOKS: Record<string, string> = {
  beforeRequest: "api.request@1",
  personCreated: "api.person-created@1",
  nestModule: "nestjs.imports@1",
};

/**
 * What `export default hook.beforeRequest({ order: "first" }, …)` says: its point, and the object of
 * its own keys, the one the call is given (not what its handler holds).
 */
function shortHook(text: string) {
  const call = /\bexport\s+default\s+hook\s*\.\s*(\w+)\s*\(/.exec(text);
  if (!call) return undefined;
  // A handler as the only argument is no options object: its body would be read as one.
  const rest = text.slice(call.index + call[0].length);
  const options = call[1] === "nestModule" || /^\s*\{/.test(rest);
  return { at: SHORT_HOOKS[call[1]!], own: options ? ownKeys(text, call[0]) : "" };
}

/** The names the SDK has: a project holds its own copy, which an install links by itself. */
const SDK_PACKAGES = new Set(["@neithly-com/sdk", "@repo/extension-sdk"]);

/**
 * The npm packages the code of an extension needs in a project: the `dependencies` of its author's
 * `package.json`. What only the author uses is in the `devDependencies`.
 */
function neededPackages(text: string | undefined, problems: string[]) {
  if (text === undefined) return {};
  let dependencies: unknown;
  try {
    ({ dependencies } = JSON.parse(text) as { dependencies?: unknown });
  } catch {
    problems.push("package.json cannot be read");
    return {};
  }
  const needed = Object.entries((dependencies ?? {}) as Record<string, unknown>)
    .filter(([name]) => !SDK_PACKAGES.has(name))
    .sort(([a], [b]) => byPath(a, b));
  for (const [name, asked] of needed) {
    if (!npmName.safeParse(name).success) {
      problems.push(`package.json: ${name} is not the name of an npm package`);
    } else if (!npmRange.safeParse(asked).success) {
      problems.push(
        `package.json: ${name} is asked as ${JSON.stringify(asked)}; write its versions as ^1.2.0, ~1.2.0 or 1.2.0`,
      );
    }
  }
  return Object.fromEntries(needed.map(([name, asked]) => [name, String(asked)]));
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

  const catalog = neededPackages(files["package.json"], problems);
  const plans = planCombinations(definition.settings).map((combination): BuiltPlan => {
    const settings = settingsFor(definition.settings, combination);
    const copied = sources.filter((path) =>
      Object.entries(definition.include ?? {}).every(
        ([pattern, condition]) => !matchesGlob(path, pattern) || condition({ settings, target }),
      ),
    );
    const of = (suffix: string) => copied.filter((path) => path.endsWith(suffix));
    const operations: PlanOperation[] = [{ op: "files", paths: copied }];
    if (Object.keys(catalog).length > 0) operations.push({ op: "dependency", catalog });
    for (const file of of(".table.ts")) {
      const name = tableName(withTablePrefix(files[file]!, slug));
      if (name === undefined) problems.push(`${file}: no table name written as a string`);
      else operations.push({ op: "table", name, file });
      problems.push(...emptiedColumnProblems(file, files[file]!));
    }
    const needs = tableNeedsOf(Object.fromEntries(copied.map((path) => [path, files[path]!])));
    problems.push(...needs.problems);
    for (const type of needs.types) operations.push({ op: "type", ...type });
    for (const asked of needs.users) operations.push({ op: "people", ...asked });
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
      const short = shortSignIn(files[file]!);
      const kind = short ? short.kind : given(files[file]!, "kind");
      const name = short ? short.name : given(files[file]!, "name");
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
    for (const file of of(".workflow.ts")) {
      const { label, start, problems: found } = readWorkflow(file, files[file]!);
      problems.push(...found);
      if (label === undefined || start === undefined) continue;
      if (!("on" in start)) operations.push({ op: "workflow", file, label, ...start });
      else if (copied.includes(start.on)) {
        operations.push({ op: "workflow", file, label, on: eventName(start.on) });
      } else problems.push(`${file}: it starts on ${start.on}, which is not among its files`);
    }
    for (const file of of(".check.ts")) operations.push({ op: "check", file });
    for (const file of of(".hook.ts")) {
      const short = shortHook(files[file]!);
      const text = short ? short.own : ownKeys(files[file]!, "defineHook(");
      const at = short ? short.at : given(text, "at");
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
