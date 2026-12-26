import { type BuildDefinition, buildPlans, manifestSettings } from "./build";
import { CHANGELOG, mentions, readChangelog } from "./changelog";
import { engineVersion, type Extension, extensionSchema, slugOf, toolEngine } from "./extension";
import { columnNames, goneNames, type VersionNames } from "./gone-names";
import { missingHookPoints } from "./hook-points";
import { type ImageInfo, imageProblems, readImage } from "./images";
import { permissionProblems } from "./permissions";
import { planSchema, problemsOfPlan } from "./plan";
import { screenProblems } from "./screens";
import { isShortWriting, SHORT_WRITING_SINCE } from "./short-writing";

/**
 * The first level of `neithly-studio extension check` (ADR 0051): what can be told of an extension from its
 * files alone, without building a project. Its manifest, what presents it, and for a module its
 * plans, against those its `extension.ts` builds and the permissions it asks.
 */

export interface CheckInput {
  /** `extension.json`, parsed; undefined when it is not JSON. */
  manifest: unknown;
  /** What `extension.ts` gives, for a module: undefined when it has none. */
  definition?: BuildDefinition | undefined;
  /** The text files of the extension, by their path in it. */
  files: Readonly<Record<string, string>>;
  /** Its images, by their path: what its icon and its banner name. */
  images: Readonly<Record<string, ImageInfo>>;
  /** The version before this one: its files, for what this one no longer has. */
  previous?: { version: string; files: Readonly<Record<string, string>> } | undefined;
}

export { type ImageInfo, readImage };

/** The width and height of a PNG, from its first bytes; none for another file. */
export function pngSize(bytes: Uint8Array): ImageInfo {
  const info = readImage(bytes);
  return info?.format === "png" ? { width: info.width!, height: info.height! } : undefined;
}

/** The same JSON, its keys in one order: a plan written by hand compares with one built. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
  );
}

/** What is wrong with an extension, one line each: none when it passes the first level. */
/**
 * What the relations of an extension (ADR 0091) say against themselves: the schema refuses a name
 * that is not valid, this refuses a manifest that contradicts itself, which no install could satisfy.
 */
function relationProblems(extension: Extension): string[] {
  const problems: string[] = [];
  const named = (list: readonly object[] | undefined) =>
    new Set((list ?? []).flatMap((each) => ("extension" in each ? [String(each.extension)] : [])));
  const needed = named(extension.requires);
  for (const id of named(extension.conflicts)) {
    if (needed.has(id)) {
      problems.push(`extension.json: ${id} is both required and declared incompatible`);
    }
  }
  for (const id of named(extension.integrates)) {
    if (needed.has(id)) {
      problems.push(
        `extension.json: ${id} is required and integrated: integrates is for what is optional`,
      );
    }
    if (named(extension.conflicts).has(id)) {
      problems.push(`extension.json: ${id} is both integrated and declared incompatible`);
    }
  }
  const given = new Set<string>(extension.provides ?? []);
  for (const each of extension.requires ?? []) {
    if ("capability" in each && given.has(each.capability)) {
      problems.push(`extension.json: it provides ${each.capability} and also requires it`);
    }
  }
  return problems;
}

/** The names of a version that hold something of the person, whatever the settings: of all its plans. */
function versionNames(files: Readonly<Record<string, string>>): VersionNames {
  const tables = new Map<string, VersionNames["tables"][number]>();
  const env = new Set<string>();
  const settings = new Set<string>();
  for (const [path, text] of Object.entries(files)) {
    if (!/^plans\/[^/]+\.json$/.test(path)) continue;
    let plan;
    try {
      plan = planSchema.parse(JSON.parse(text));
    } catch {
      // Said by the check of the plans themselves.
      continue;
    }
    for (const name of Object.keys(plan.settings)) settings.add(name);
    for (const each of plan.operations) {
      if (each.op === "env") env.add(each.name);
      if (each.op !== "table") continue;
      const columns = columnNames(files[each.file] ?? "");
      tables.set(each.name, { name: each.name, original: each.name, columns });
    }
  }
  return { tables: [...tables.values()], env: [...env], settings: [...settings] };
}

/**
 * The names gone since the version before that the changelog does not explain (#1970): the person
 * who updates loses what they hold, and only the author knows whether they were renamed.
 */
function unexplainedNames(
  { slug, version }: Extension,
  changelog: string,
  files: CheckInput["files"],
  previous: NonNullable<CheckInput["previous"]>,
) {
  const note = readChangelog(files[changelog] ?? "").find((each) => each.version === version);
  return goneNames(versionNames(previous.files), versionNames(files))
    .filter((gone) => !mentions(note?.text ?? "", gone, slug))
    .map(({ kind, table, name }) => {
      const what = `${kind} ${table === undefined ? "" : `${table}.`}${name}`;
      return `${changelog}: the ${what} of ${previous.version} is gone, say under ## ${version} whether it is renamed, with \`${name}\` written as code`;
    });
}

export function checkExtension({
  manifest,
  definition,
  files,
  images,
  previous,
}: CheckInput): string[] {
  if (manifest === undefined) return ["extension.json is missing, or is not JSON"];
  const parsed = extensionSchema.safeParse(manifest);
  if (!parsed.success) {
    return parsed.error.issues.map(
      (issue) => `extension.json: ${issue.path.join(".") || "(root)"}: ${issue.message}`,
    );
  }
  const extension = parsed.data;
  const problems: string[] = [];
  const present = extension as {
    manifest?: number;
    license?: string;
    icon?: string;
    banner?: string;
    docs?: { readme?: string; changelog?: string };
  };

  // What presents it on the marketplace: a card and a page.
  if (!extension.description) problems.push("extension.json: no description");
  if (!present.license) problems.push("extension.json: no license");
  const readme = present.docs?.readme ?? "README.md";
  if (files[readme] === undefined) problems.push(`${readme}: no README`);
  if (present.icon === undefined) problems.push("extension.json: no icon");
  if (present.icon !== undefined) {
    problems.push(...imageProblems(present.icon, "icon", images[present.icon]));
  }
  if (present.banner !== undefined) {
    problems.push(...imageProblems(present.banner, "banner", images[present.banner]));
  }

  // Screens and texts (ADR 0090): a file that is wrong is named, with what to write instead.
  problems.push(...screenProblems(files));
  problems.push(...relationProblems(extension));

  if (extension.kind !== "module") return problems;
  if (definition === undefined) {
    return [...problems, "extension.ts: a module builds its plans from it"];
  }
  if (definition.id !== extension.id) {
    problems.push(`extension.ts: its id ${definition.id} is not ${extension.id} of extension.json`);
  }

  // An older tool has none of these functions to give a project: it must not offer the extension.
  const engine = toolEngine((extension as { engines?: Parameters<typeof toolEngine>[0] }).engines);
  const short = Object.entries(files).find(
    ([path, text]) => path.endsWith(".ts") && isShortWriting(text),
  );
  if (short && (engine === undefined || engineVersion(engine) < SHORT_WRITING_SINCE)) {
    problems.push(
      `extension.json: engines["neithly-studio"] has to be >=${SHORT_WRITING_SINCE} or later, the first version with the short functions ${short[0]} uses`,
    );
  }

  const built = buildPlans(definition, files);
  problems.push(...built.problems);
  // The settings are written twice, in `extension.ts` and in `extension.json`: they must agree.
  const written = (manifest as { settings?: unknown }).settings;
  if (
    JSON.stringify(canonical(written ?? {})) !==
    JSON.stringify(canonical(manifestSettings(definition.settings, written)))
  ) {
    problems.push(
      "extension.json: settings are not what extension.ts says: run neithly-studio extension build",
    );
  }
  // A plan left from an older combination of settings is read in place of the new ones.
  const keys = new Set(built.plans.map(({ key }) => `plans/${key}.json`));
  for (const path of Object.keys(files)) {
    if (/^plans\/[^/]+\.json$/.test(path) && !keys.has(path)) {
      problems.push(
        `${path} is not a plan extension.ts builds any more: run neithly-studio extension build`,
      );
    }
  }
  for (const { key, plan } of built.plans) {
    const path = `plans/${key}.json`;
    const text = files[path];
    if (text === undefined) {
      problems.push(`${path} is missing: run neithly-studio extension build`);
      continue;
    }
    let written: unknown;
    try {
      written = planSchema.parse(JSON.parse(text));
    } catch {
      problems.push(`${path} is not a plan: run neithly-studio extension build`);
      continue;
    }
    if (JSON.stringify(canonical(written)) !== JSON.stringify(canonical(plan))) {
      problems.push(`${path} is not what extension.ts builds: run neithly-studio extension build`);
    }
    for (const problem of problemsOfPlan(plan, slugOf(extension.id))) {
      problems.push(`${path}: ${problem}`);
    }
    for (const target of extension.targets ?? []) {
      for (const problem of missingHookPoints(plan, target, target)) {
        problems.push(`${path}: ${problem}`);
      }
    }
    // What it touches is asked before it is installed: nothing it does is left out of that.
    for (const problem of permissionProblems(plan, extension, path)) problems.push(problem);
  }
  if (previous !== undefined) {
    problems.push(
      ...unexplainedNames(extension, present.docs?.changelog ?? CHANGELOG, files, previous),
    );
  }
  return [...new Set(problems)];
}
