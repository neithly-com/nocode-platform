import { messageText } from "./messages";
import { type Plan, planSchema } from "./plan";
import { rangesMeet, sameMajor } from "./versions";

/** A line of the catalog: the name of a package, and its range. */
const ENTRY = /^\s+"?([^"\s:]+(?::[^"\s:]+)?)"?\s*:\s*(.+?)\s*$/;

/** The entries of the `catalog:` of a `pnpm-workspace.yaml`, by name. */
export function catalogOf(yaml: string): Map<string, string> {
  const entries = new Map<string, string>();
  const lines = yaml.split("\n");
  const start = lines.findIndex((line) => /^catalog:\s*$/.test(line));
  if (start < 0) return entries;
  for (const line of lines.slice(start + 1)) {
    if (!/^\s/.test(line) && line.trim() !== "") break;
    const match = ENTRY.exec(line);
    if (match) entries.set(match[1]!, match[2]!.replace(/^["']|["']$/g, ""));
  }
  return entries;
}

/** The catalog with `entries`: one already there changes in place, the others go after `catalog:`. */
export function withCatalog(yaml: string, entries: Record<string, string>) {
  const names = Object.keys(entries).sort();
  if (names.length === 0) return yaml;
  const lines = yaml.split("\n");
  let start = lines.findIndex((line) => /^catalog:\s*$/.test(line));
  if (start < 0) {
    lines.push("catalog:");
    start = lines.length - 1;
  }
  const quote = (name: string) => (/^[a-z0-9-]+$/.test(name) ? name : `"${name}"`);
  const added: string[] = [];
  const known = catalogOf(yaml);
  for (const name of names) {
    if (!known.has(name)) {
      added.push(`  ${quote(name)}: ${entries[name]}`);
      continue;
    }
    const at = lines.findIndex((line, index) => index > start && ENTRY.exec(line)?.[1] === name);
    lines[at] = lines[at]!.replace(/(:\s+)\S.*?(\s*)$/, (_, colon: string, end: string) => {
      return `${colon}${entries[name]}${end}`;
    });
  }
  lines.splice(start + 1, 0, ...added);
  return lines.join("\n");
}

/** The packages a plan asks for, each with its range. */
export const askedBy = (plan: Plan): Record<string, string> =>
  Object.assign(
    {},
    ...plan.operations.map((each) => (each.op === "dependency" ? each.catalog : {})),
  );

/** The packages the plan of the version installed asked for: none when that plan cannot be read. */
export function askedBefore(text: string | undefined): Record<string, string> {
  if (text === undefined) return {};
  try {
    const plan = planSchema.safeParse(JSON.parse(text));
    return plan.success ? askedBy(plan.data) : {};
  } catch {
    return {};
  }
}

/**
 * The entries of the catalog an install writes: the packages the project lacks, and those only this
 * extension uses, which follow it from the range it brought to the one it asks now (#1958). At a
 * first install, an entry nothing uses is what an extension removed left: it follows too. Any other
 * keeps the project's version: with a warning, or refused when the two are of different
 * majors, as the code of the extension would run with a library it was not written for.
 */
export function catalogEntries(input: {
  catalog: ReadonlyMap<string, string>;
  asked: Record<string, string>;
  /** What the version installed asked for; absent at a first install. */
  before: Record<string, string> | undefined;
  /** Whether anything but the extension uses the package. */
  usedElsewhere: (name: string) => boolean;
  extension: string;
}) {
  const written: Record<string, string> = {};
  const problems: string[] = [];
  const warnings: string[] = [];
  for (const [name, range] of Object.entries(input.asked)) {
    const known = input.catalog.get(name);
    if (known === range) continue;
    // A range that is not the one it brought was changed by the person.
    const isChanged = input.before !== undefined && input.before[name] !== known;
    if (known === undefined || (!isChanged && !input.usedElsewhere(name))) {
      written[name] = range;
    } else if (!rangesMeet(known, range) && !sameMajor(known, range)) {
      problems.push(
        messageText({
          code: "otherMajor",
          package: name,
          kept: known,
          extension: input.extension,
          asked: range,
        }),
      );
    } else {
      warnings.push(messageText({ code: "catalogKept", package: name, kept: known, asked: range }));
    }
  }
  return { written, problems, warnings };
}
