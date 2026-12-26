import type { RuntimeFile } from "@repo/extensions/project-runtime";

/**
 * What `extension dev` makes a project from, as the single file of the command carries it: the base
 * of the generator (each file gzipped, in base64) and the files of the runtime of the extensions.
 * Empty here: `build.ts` swaps this module for the real one, so that the source runs without a build.
 */
export const EMBEDDED_BASE: Record<string, string> = {};
export const EMBEDDED_SDK: RuntimeFile[] = [];
