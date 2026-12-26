/**
 * Makes the key of the registry of official extensions and signs the registry (ADR 0090, and
 * `docs/dev/extension-screens.md`, "Signing the registry"). It runs on the owner's own machine, where
 * the private key is kept offline: it reads the key from a file, never from an argument or the
 * environment, and prints nothing of it. Only Node and WebCrypto: no install, any system.
 *
 * Usage:
 *   node scripts/registry.ts key --out <private-key-file>
 *       makes a key pair, writes the private key to a new file (never over one) and prints the public
 *       key, the text `EXTENSION_REGISTRY_KEY` holds
 *   node scripts/registry.ts public --key <private-key-file>
 *       prints the public key of a private key
 *   node scripts/registry.ts sign --key <private-key-file> --out <registry.json> [options]
 *       --previous <registry.json>   start from this registry: its extensions and revocations stay,
 *                                    its sequence goes up by one
 *       --add <key>@<version>=<folder>   sign the screens of this extension (the folder is its
 *                                    package folder, `packages/<key>`), replacing that version
 *       --repository <key>=<owner/repository>:<number>   note the repository of this extension and
 *                                    the number GitHub gives it (`gh api repos/<owner>/<repository>
 *                                    --jq .id`); the tool compares both
 *       --revoke <key|key@version>   stop an extension, or one version of it, being official
 *       --days <n>                   how long the registry is valid (default 90)
 *       --sequence <n>               set the sequence by hand (default: previous + 1, else 1)
 *
 * The signature covers the exact text of `payload`, which is why the file holds it as a string.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parseArgs } from "node:util";

/** The files the tool hashes (`SCREEN_FILE` of `packages/extensions/src/screens-of-branch.ts`). */
const SCREEN_FILE = /^(.+\.screen\.json|.+\.document\.json|locales\/[a-z]{2}\.json)$/;

const base64 = (data: ArrayBuffer | Uint8Array) =>
  Buffer.from(data as Uint8Array).toString("base64");
const fromBase64 = (text: string) => Uint8Array.from(Buffer.from(text.trim(), "base64"));

async function importPrivate(file: string) {
  if (!existsSync(file)) throw new Error(`No private key file at ${file}`);
  try {
    return await crypto.subtle.importKey(
      "pkcs8",
      fromBase64(readFileSync(file, "utf8")),
      "Ed25519",
      true,
      ["sign"],
    );
  } catch {
    throw new Error(`${file} does not hold a private key made by this command`);
  }
}

/** The raw 32-byte public key of a private key, in base64: what `EXTENSION_REGISTRY_KEY` holds. */
async function publicOf(privateKey: CryptoKey) {
  const jwk = await crypto.subtle.exportKey("jwk", privateKey);
  if (!jwk.x) throw new Error("The key has no public part");
  return base64(Buffer.from(jwk.x, "base64url"));
}

export async function makeKey(out: string) {
  if (existsSync(out)) throw new Error(`${out} exists: a key is never written over another`);
  const pair = (await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as unknown as {
    publicKey: CryptoKey;
    privateKey: CryptoKey;
  };
  writeFileSync(out, `${base64(await crypto.subtle.exportKey("pkcs8", pair.privateKey))}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  return base64(await crypto.subtle.exportKey("raw", pair.publicKey));
}

function filesOf(folder: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (name === "node_modules" || name === ".git") continue;
    if (statSync(path).isDirectory()) found.push(...filesOf(path));
    else found.push(path);
  }
  return found;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** The hash of each screen, document and language file of an extension's package folder. */
export function screenHashes(folder: string) {
  const hashes: Record<string, string> = {};
  for (const path of filesOf(folder).sort()) {
    const name = relative(folder, path).split(sep).join("/");
    if (!SCREEN_FILE.test(name)) continue;
    const bytes = readFileSync(path);
    // The tool reads the text of the file in the project, as it was committed there (LF). A file
    // saved with Windows line ends would hash differently and every screen would be hidden.
    if (bytes.includes(Buffer.from("\r\n"))) {
      throw new Error(
        `${path} has Windows line ends: sign the files as the repository holds them (LF)`,
      );
    }
    hashes[name] = sha256(bytes);
  }
  if (Object.keys(hashes).length === 0)
    throw new Error(`No screen, document or language file in ${folder}`);
  return hashes;
}

interface Registry {
  sequence: number;
  validUntil: string;
  extensions: Record<
    string,
    {
      versions: Record<string, { archive: string; screens: Record<string, string> }>;
      repository?: string;
      repositoryId?: number;
    }
  >;
  revoked: string[];
}

export async function signRegistry(input: {
  keyFile: string;
  previous?: { payload: string } | undefined;
  add: string[];
  /** `<key>=<owner/repository>:<number>`, for the extensions that are listed. */
  repository?: string[] | undefined;
  revoke: string[];
  days: number;
  sequence?: number | undefined;
  now: Date;
}) {
  if (!Number.isInteger(input.days) || input.days < 1)
    throw new Error("--days wants a whole number of days, 1 or more");
  if (input.sequence !== undefined && (!Number.isInteger(input.sequence) || input.sequence < 0)) {
    throw new Error("--sequence wants a whole number, 0 or more");
  }
  const privateKey = await importPrivate(input.keyFile);
  const before = input.previous ? (JSON.parse(input.previous.payload) as Registry) : undefined;
  const registry: Registry = {
    sequence: input.sequence ?? (before ? before.sequence + 1 : 1),
    validUntil: new Date(input.now.getTime() + input.days * 86_400_000).toISOString(),
    extensions: structuredClone(before?.extensions ?? {}),
    revoked: [...(before?.revoked ?? [])],
  };
  if (before && registry.sequence <= before.sequence) {
    throw new Error(
      `The sequence ${registry.sequence} does not go past the previous one (${before.sequence})`,
    );
  }
  for (const spec of input.add) {
    const found = /^([^@=\s]+)@([^=\s]+)=(.+)$/.exec(spec);
    if (!found) throw new Error(`--add wants <key>@<version>=<folder>, not "${spec}"`);
    const [, key, version, folder] = found as unknown as [string, string, string, string];
    const screens = screenHashes(folder);
    registry.extensions[key] ??= { versions: {} };
    // The format asks for the hash of the archive; the tool decides by the screen hashes alone and
    // does not check it yet, so it is the hash of the signed list, which changes with it.
    registry.extensions[key].versions[version] = {
      archive: sha256(JSON.stringify(screens)),
      screens,
    };
  }
  for (const spec of input.repository ?? []) {
    const found = /^([^=\s]+)=([\w.-]+\/[\w.-]+):(\d+)$/.exec(spec);
    if (!found)
      throw new Error(`--repository wants <key>=<owner/repository>:<number>, not "${spec}"`);
    const [, key, repository, id] = found as unknown as [string, string, string, string];
    const listed = registry.extensions[key];
    if (!listed)
      throw new Error(`--repository ${key}: no such extension in the registry (add it first)`);
    listed.repository = repository;
    listed.repositoryId = Number(id);
  }
  for (const one of input.revoke) if (!registry.revoked.includes(one)) registry.revoked.push(one);
  const payload = JSON.stringify(registry, null, 2);
  const signature = base64(
    await crypto.subtle.sign("Ed25519", privateKey, new TextEncoder().encode(payload)),
  );
  return { payload, signature, publicKey: await publicOf(privateKey) };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      out: { type: "string" },
      key: { type: "string" },
      previous: { type: "string" },
      add: { type: "string", multiple: true },
      repository: { type: "string", multiple: true },
      revoke: { type: "string", multiple: true },
      days: { type: "string" },
      sequence: { type: "string" },
    },
  });
  if (command === "key") {
    if (!values.out) throw new Error("key wants --out <private-key-file>");
    const publicKey = await makeKey(values.out);
    console.log(
      `Private key written to ${values.out}: keep it offline, never in the repository or a chat.`,
    );
    console.log(`Public key (EXTENSION_REGISTRY_KEY): ${publicKey}`);
    return;
  }
  if (command === "public") {
    if (!values.key) throw new Error("public wants --key <private-key-file>");
    console.log(await publicOf(await importPrivate(values.key)));
    return;
  }
  if (command === "sign") {
    if (!values.key || !values.out)
      throw new Error("sign wants --key <file> and --out <registry.json>");
    const signed = await signRegistry({
      keyFile: values.key,
      previous: values.previous
        ? (JSON.parse(readFileSync(values.previous, "utf8")) as { payload: string })
        : undefined,
      add: values.add ?? [],
      repository: values.repository ?? [],
      revoke: values.revoke ?? [],
      days: values.days ? Number(values.days) : 90,
      sequence: values.sequence ? Number(values.sequence) : undefined,
      now: new Date(),
    });
    writeFileSync(
      values.out,
      `${JSON.stringify({ payload: signed.payload, signature: signed.signature }, null, 2)}\n`,
    );
    const body = JSON.parse(signed.payload) as Registry;
    console.log(
      `Registry ${values.out}: sequence ${body.sequence}, valid until ${body.validUntil}`,
    );
    for (const [key, one] of Object.entries(body.extensions)) {
      console.log(`  ${key}: ${Object.keys(one.versions).join(", ")}`);
    }
    console.log(`Public key that verifies it: ${signed.publicKey}`);
    return;
  }
  throw new Error("Usage: node scripts/registry.ts key|public|sign (see the top of the file)");
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
