import { z } from "zod";

/**
 * The registry of official extensions (ADR 0090): a list signed with Ed25519, so that "official" is
 * something the tool checks and an extension cannot claim. The public key is that of the tool; the
 * private key is the owner's and never leaves their hands. Browser-safe: WebCrypto only.
 */

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const registryBody = z.object({
  /** Only goes up: a registry older than one already seen is refused (replay). */
  sequence: z.int().nonnegative(),
  validUntil: z.iso.datetime(),
  extensions: z.record(
    z.string(),
    z.object({
      /**
       * Where the extension is, and the number GitHub gives that repository: the tool compares both
       * with the repository it reads. Optional, so a list made before them still checks out.
       */
      repository: z.string().optional(),
      repositoryId: z.int().positive().optional(),
      /** Per version: the hash of the archive and of each screen file. */
      versions: z.record(
        z.string(),
        z.object({ archive: sha256, screens: z.record(z.string(), sha256) }),
      ),
    }),
  ),
  /** Keys then versions that must stop being official, whatever their hash. */
  revoked: z.array(z.string()).default([]),
});
export type RegistryBody = z.infer<typeof registryBody>;

export type RegistryVerdict =
  | { ok: true; registry: RegistryBody; stale: boolean }
  | { ok: false; reason: "bad_signature" | "bad_format" | "replayed" };

const bytes = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

/** The signature covers the exact text of `payload`, never a re-serialised object. */
export async function verifyRegistry(input: {
  payload: string;
  signature: string;
  /** Raw 32-byte Ed25519 public key, base64. */
  publicKey: string;
  /** The highest sequence this instance has accepted. */
  lastSequence: number;
  now: Date;
}): Promise<RegistryVerdict> {
  let valid = false;
  try {
    const key = await crypto.subtle.importKey("raw", bytes(input.publicKey), "Ed25519", false, [
      "verify",
    ]);
    valid = await crypto.subtle.verify(
      "Ed25519",
      key,
      bytes(input.signature),
      new TextEncoder().encode(input.payload),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "bad_signature" };
  let json: unknown;
  try {
    json = JSON.parse(input.payload);
  } catch {
    return { ok: false, reason: "bad_format" };
  }
  const body = registryBody.safeParse(json);
  if (!body.success) return { ok: false, reason: "bad_format" };
  if (body.data.sequence < input.lastSequence) return { ok: false, reason: "replayed" };
  // Past its date, it is shown as "not rechecked" and grants nothing new (ADR 0090).
  return { ok: true, registry: body.data, stale: new Date(body.data.validUntil) < input.now };
}

/**
 * A value of a record by its own key. The folders and versions come from files of a project, so a
 * name like `constructor` or `__proto__` must find nothing, not a member of `Object.prototype`.
 */
export function own<Value>(record: Record<string, Value>, key: string): Value | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

async function hash(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type Official =
  | { official: true }
  | { official: false; reason: "unknown" | "revoked" | "modified" | "extra_file" };

/**
 * Whether the screens of `key` at `version`, as their files are now in the changes, are those the
 * registry signed. It reads the text of the files, never a flag in the repository. A stale registry
 * still vouches for what it listed, and the caller shows "not rechecked" from `verdict.stale`; it
 * grants no new right, since an extension it does not list stays unknown.
 */
export async function isOfficial(
  verdict: Extract<RegistryVerdict, { ok: true }>,
  key: string,
  version: string,
  screenFiles: Record<string, string>,
): Promise<Official> {
  const { registry } = verdict;
  if (registry.revoked.includes(key) || registry.revoked.includes(`${key}@${version}`))
    return { official: false, reason: "revoked" };
  const listed = own(registry.extensions, key);
  const known = listed ? own(listed.versions, version) : undefined;
  if (!known) return { official: false, reason: "unknown" };
  const names = Object.keys(screenFiles);
  if (names.some((name) => !Object.hasOwn(known.screens, name)))
    return { official: false, reason: "extra_file" };
  for (const [name, expected] of Object.entries(known.screens)) {
    const source = own(screenFiles, name);
    if (source === undefined || (await hash(source)) !== expected)
      return { official: false, reason: "modified" };
  }
  return { official: true };
}
