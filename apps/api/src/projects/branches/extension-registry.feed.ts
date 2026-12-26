import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { verifyRegistry } from "@repo/extensions/signature";

import { ENV, type ApiEnv } from "#src/env";

/** How often the signed registry is read again (ADR 0090). */
export const REGISTRY_REFRESH = 60 * 60 * 1000;
/** A signed registry is a few kilobytes; more is not one. */
const MAX_BYTES = 1024 * 1024;

/** What reaches the network: `fetch`, or the tests' own. */
export const REGISTRY_FETCH = Symbol("REGISTRY_FETCH");

/** The body as text, stopped at the limit: a body that never ends is not read to its end. */
async function boundedText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The file the tool reads the registry from: the one it was told, else its own kept copy. */
export function registryFile(env: Pick<ApiEnv, "EXTENSION_REGISTRY_FILE" | "EXTENSIONS_DIR">) {
  return (
    env.EXTENSION_REGISTRY_FILE ?? join(dirname(env.EXTENSIONS_DIR), "extension-registry.json")
  );
}

/**
 * Keeps the signed registry up to date on its own (ADR 0090): reads it about every hour from the
 * address of the owner's site, checks the signature, and keeps the copy on disk, so that an
 * installation with no network keeps the last one. A copy that does not check out, or whose sequence
 * is lower than the one held, never replaces the one kept. Without any copy yet, the one that comes
 * with the image is used.
 */
@Injectable()
export class ExtensionRegistryFeed implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExtensionRegistryFeed.name);
  private timer: NodeJS.Timeout | undefined;
  private saidUnavailable = false;

  constructor(
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(REGISTRY_FETCH) private readonly get: typeof fetch,
  ) {}

  onModuleInit() {
    if (this.env.EXTENSION_REGISTRY_FILE || process.env.NODE_ENV === "test") return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), REGISTRY_REFRESH);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** The sequence of a signed text that checks out, else undefined. */
  private async sequenceOf(text: string) {
    try {
      const held = JSON.parse(text) as { payload?: unknown; signature?: unknown };
      if (typeof held.payload !== "string" || typeof held.signature !== "string") return undefined;
      const verdict = await verifyRegistry({
        payload: held.payload,
        signature: held.signature,
        publicKey: this.env.EXTENSION_REGISTRY_KEY,
        lastSequence: 0,
        now: new Date(),
      });
      return verdict.ok ? verdict.registry.sequence : undefined;
    } catch {
      return undefined;
    }
  }

  private async keep(text: string) {
    const file = registryFile(this.env);
    await mkdir(dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, text, "utf8");
    await rename(temporary, file);
  }

  /** Never throws: a failed read leaves the kept copy as it is. */
  async refresh() {
    const url = this.env.EXTENSION_REGISTRY_URL;
    try {
      const kept = await readFile(registryFile(this.env), "utf8").catch(() => undefined);
      const heldSequence = kept === undefined ? undefined : await this.sequenceOf(kept);
      if (heldSequence === undefined && this.env.EXTENSION_REGISTRY_BUNDLED) {
        const bundled = await readFile(this.env.EXTENSION_REGISTRY_BUNDLED, "utf8").catch(
          () => undefined,
        );
        if (bundled !== undefined && (await this.sequenceOf(bundled)) !== undefined) {
          await this.keep(bundled);
        }
      }
      if (url === "off") return;
      const response = await this.get(url, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) {
        // Nothing published yet is normal before the first signature: said once, quietly.
        if (!this.saidUnavailable) {
          this.logger.log(`The signed registry is not available (${response.status})`);
        }
        this.saidUnavailable = true;
        return;
      }
      const text = await boundedText(response);
      if (text === undefined) {
        this.logger.warn("The signed registry that was read is too large: refused");
        return;
      }
      const fetched = await this.sequenceOf(text);
      if (fetched === undefined) {
        this.logger.warn("The signed registry that was read does not check out: kept the last one");
        return;
      }
      const current = await readFile(registryFile(this.env), "utf8")
        .then((read) => this.sequenceOf(read))
        .catch(() => undefined);
      if (current !== undefined && fetched <= current) {
        // An equal sequence is the same registry (or a second signature of it, which is not news).
        if (fetched < current) {
          this.logger.warn("The signed registry that was read is older than the kept one: refused");
        }
        return;
      }
      await this.keep(text);
    } catch (error) {
      // No network is the normal case of an installation kept apart.
      this.logger.log(`The signed registry cannot be read now: ${String(error)}`);
    }
  }
}
