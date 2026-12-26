import { LOCK_FILE, emptyLock, readLock } from "./lock";
import {
  type DocumentDeclaration,
  type Messages,
  type Screen,
  type ScreenProblem,
  readDocuments,
  readLocales,
  readScreens,
  textProblems,
} from "./screens";
import { type RegistryVerdict, isOfficial, own } from "./signature";

/**
 * The screens a branch shows (ADR 0090): those of the files as they are in its changes over its
 * head, drawn only for an extension the signed registry vouches for. Nothing runs here.
 */

export interface BranchScreen {
  /** The folder of its package, `packages/<extension>`. */
  extension: string;
  screen: Screen;
}

export interface HiddenExtension {
  extension: string;
  /** Why the tool does not draw it: it is not official, or no longer as it was signed. */
  reason: "unknown" | "revoked" | "modified" | "extra_file" | "no_registry";
  /** The version its lock says: the one «Restore» puts back, when the tool holds its copy. */
  version: string;
}

export interface BranchScreens {
  screens: BranchScreen[];
  hidden: HiddenExtension[];
  problems: ScreenProblem[];
  /** The texts of each extension by language, from its `locales/<language>.json`. */
  locales: { extension: string; messages: Messages }[];
  /** The documents each extension declares in `*.document.json`. */
  documents: { extension: string; declarations: DocumentDeclaration[] }[];
  /** The registry is past its date: shown as "not rechecked", granting nothing new. */
  stale: boolean;
}

// Language files are read with the screens and hashed with them: a text is as signed as a screen.
const SCREEN_FILE =
  /^packages\/([^/]+)\/(.+\.screen\.json|.+\.document\.json|locales\/[a-z]{2}\.json)$/;

export async function screensOfBranch(input: {
  /** Every path of the branch with its changes: added files in, deleted files out. */
  paths: readonly string[];
  /** The text of a path as it is in the changes, or undefined when it holds none. */
  read: (path: string) => Promise<string | undefined>;
  /** Null when the instance has no registry: then no extension is official. */
  verdict: Extract<RegistryVerdict, { ok: true }> | null;
  /** `official` (the default of the tool) draws only official extensions. */
  mode: "official" | "all";
}): Promise<BranchScreens> {
  const byExtension = new Map<string, string[]>();
  for (const path of input.paths) {
    const found = SCREEN_FILE.exec(path);
    if (found?.[1]) byExtension.set(found[1], [...(byExtension.get(found[1]) ?? []), path]);
  }
  // A lock a person broke by hand must not break the page: its version is only a hint, the hashes decide.
  const lock = await input
    .read(LOCK_FILE)
    .then(readLock)
    .catch(() => emptyLock());
  const result: BranchScreens = {
    screens: [],
    hidden: [],
    problems: [],
    locales: [],
    documents: [],
    stale: input.verdict?.stale ?? false,
  };
  for (const [extension, files] of [...byExtension].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const texts: Record<string, string> = {};
    for (const path of files) {
      const text = await input.read(path);
      if (text !== undefined) texts[path.slice(`packages/${extension}/`.length)] = text;
    }
    // An extension with only texts (no screen, no document) has nothing to verify: its language
    // files are plain strings, which the tool says in its own words (the warning of a removal),
    // never markup or code, so they are read whatever the registry says.
    if (!files.some((path) => !path.includes("/locales/"))) {
      const locales = readLocales(texts);
      result.locales.push({ extension, messages: locales.messages });
      result.problems.push(
        ...locales.problems.map((problem) => ({
          ...problem,
          file: `packages/${extension}/${problem.file}`,
        })),
      );
      continue;
    }
    if (input.mode === "official") {
      if (!input.verdict) {
        result.hidden.push({
          extension,
          reason: "no_registry",
          version: own(lock.extensions, extension)?.version ?? "",
        });
        continue;
      }
      const version = own(lock.extensions, extension)?.version ?? "";
      const verdict = await isOfficial(input.verdict, extension, version, texts);
      if (!verdict.official) {
        result.hidden.push({ extension, reason: verdict.reason, version });
        continue;
      }
    }
    const read = readScreens(texts);
    const locales = readLocales(texts);
    result.screens.push(...read.screens.map((screen) => ({ extension, screen })));
    const declared = readDocuments(texts);
    result.documents.push({ extension, declarations: declared.documents });
    read.problems.push(...declared.problems);
    result.locales.push({ extension, messages: locales.messages });
    // Only an English text missing is a problem the console shows: another language falls back.
    read.problems.push(
      ...locales.problems,
      ...textProblems(read.screens, locales.messages).errors.map((message) => ({
        file: "locales/en.json",
        message,
      })),
    );
    result.problems.push(
      ...read.problems.map((problem) => ({
        ...problem,
        file: `packages/${extension}/${problem.file}`,
      })),
    );
  }
  return result;
}
