import type { GoneName } from "./gone-names";
import { compareVersions, parseVersion } from "./versions";

/**
 * The changelog of an extension, read as « Keep a Changelog » writes it: a heading by version, with
 * its date (`## 2.0.0`, `## [2.0.0] - 2026-12-20`), and what the author says under it.
 */

/** Where it is when the manifest names no other file. */
export const CHANGELOG = "CHANGELOG.md";

export type ReleaseNote = { version: string; date: string | null; text: string };

const HEADING = /^(#{1,6})\s+(.*)$/;
const VERSION = /^\[?v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)(?![\w.])/;
const DATE = /\b\d{4}-\d{2}-\d{2}\b/;
/** Where a `[2.0.0]` of a heading leads: written at the end of the file, and no note of its own. */
const LINK = /^\[[^\]\n]+\]:[ \t]*\S.*$/gm;
/** What is read of a changelog: its newest versions come first, and years of them fit. */
const MAX_LENGTH = 500_000;

/** The date of a heading, null when there is no such day. */
function dateOf(heading: string) {
  const date = DATE.exec(heading)?.[0];
  if (date === undefined) return null;
  const time = new Date(`${date}T00:00:00Z`);
  // `2026-02-30` is read as the 2nd of March.
  return !Number.isNaN(time.getTime()) && time.toISOString().startsWith(date) ? date : null;
}

/** The versions that say something, in the order of the file. */
export function readChangelog(text: string): ReleaseNote[] {
  const notes: { version: string; date: string | null; level: number; lines: string[] }[] = [];
  let open: (typeof notes)[number] | undefined;
  let fence: string | undefined;
  for (const line of text.slice(0, MAX_LENGTH).split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark !== undefined) {
      if (fence === undefined) fence = mark;
      else if (mark.startsWith(fence)) fence = undefined;
    }
    const heading = fence === undefined && mark === undefined ? HEADING.exec(line) : null;
    const version = heading && VERSION.exec(heading[2]!)?.[1];
    if (heading && version) {
      const date = dateOf(heading[2]!);
      open = { version, date, level: heading[1]!.length, lines: [] };
      notes.push(open);
    } else if (heading && open && heading[1]!.length <= open.level) {
      // « Unreleased », or another part of the file.
      open = undefined;
    } else open?.lines.push(line);
  }
  return notes
    .map(({ version, date, lines }) => ({ version, date, text: lines.join("\n").trim() }))
    .filter((note) => note.text.replace(LINK, "").trim() !== "");
}

/** Whether a version comes after `after`, up to `until`: what an update goes through. */
export function isBetween(version: string, after: string, until: string) {
  const [at, from, to] = [version, after, until].map(parseVersion);
  return (
    at !== undefined &&
    from !== undefined &&
    to !== undefined &&
    compareVersions(at, from) > 0 &&
    compareVersions(at, to) <= 0
  );
}

const newestFirst = (a: string, b: string) => compareVersions(parseVersion(b)!, parseVersion(a)!);

/** What the author says of the versions an update goes through, the newest first. */
export function notesBetween(text: string, after: string, until: string) {
  return readChangelog(text)
    .filter(({ version }) => isBetween(version, after, until))
    .toSorted((a, b) => newestFirst(a.version, b.version));
}

/** The versions of `known` an update goes through and that say nothing, the oldest first. */
export function silentVersions(
  known: readonly string[],
  notes: readonly ReleaseNote[],
  after: string,
  until: string,
) {
  return [...new Set([...known, until])]
    .filter((version) => isBetween(version, after, until))
    .filter((version) => !notes.some((note) => note.version === version))
    .toSorted((a, b) => newestFirst(b, a));
}

const snake = (word: string) => word.replace(/(?<=[a-z0-9])[A-Z]/g, "_$&").toLowerCase();
const wordsOf = (text: string) => text.match(/\w+/g) ?? [];

/**
 * Whether a note names what is gone: by the name the author gave it, or without the name of the
 * extension it starts with. In a sentence, `users` may be a mere word: a name of one word counts
 * only written as code.
 */
export function mentions(note: string, gone: Pick<GoneName, "original">, slug: string) {
  const full = snake(gone.original);
  const prefix = `${snake(slug).replaceAll("-", "_")}_`;
  const names = [full, ...(full.startsWith(prefix) ? [full.slice(prefix.length)] : [])];
  const code = new Set((note.match(/`[^`]+`/g) ?? []).flatMap((span) => wordsOf(span).map(snake)));
  const said = new Set(wordsOf(note).map(snake));
  return names.some((name) => code.has(name) || (name.includes("_") && said.has(name)));
}
