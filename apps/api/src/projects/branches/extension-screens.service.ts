import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { Inject, Injectable, Logger } from "@nestjs/common";
import { screensOfBranch } from "@repo/extensions/screens-of-branch";
import { type RegistryVerdict, own, verifyRegistry } from "@repo/extensions/signature";
import type { ExtensionScreens } from "@repo/schemas";

import { ENV, type ApiEnv } from "#src/env";
import { DraftsService } from "#src/projects/branches/drafts.service";
import { registryFile } from "#src/projects/branches/extension-registry.feed";
import { RepositoryService } from "#src/projects/repository/repository.service";

/**
 * The screens of the extensions of a branch (ADR 0090): its files at its head, with its changes
 * over them, since an extension that is only added to the changes already shows its screens. The
 * registry that says which extensions are official is read and checked here, on each read.
 */
@Injectable()
export class ExtensionScreensService {
  private readonly logger = new Logger(ExtensionScreensService.name);
  /**
   * The highest sequence of a registry this instance has accepted: an older one is a replay. It is
   * kept in a file beside the extensions (`/data` in the image), so that a restart does not forget it.
   */
  private lastSequence: number | undefined;
  private saidAbsent = false;

  constructor(
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(RepositoryService) private readonly repositories: RepositoryService,
    @Inject(DraftsService) private readonly drafts: DraftsService,
  ) {}

  private get sequenceFile() {
    return join(dirname(this.env.EXTENSIONS_DIR), "extension-registry-sequence");
  }

  /** 0 only when none was ever kept; a file that cannot be read or makes no sense gives no registry. */
  private async loadSequence() {
    let text: string;
    try {
      text = await readFile(this.sequenceFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw error;
    }
    const seen = Number(text.trim());
    if (!Number.isSafeInteger(seen) || seen < 0) {
      throw new Error("The kept sequence of the registry is not a number");
    }
    return seen;
  }

  /** Written whole, then moved into place: a stop in the middle never leaves half a number. */
  private async keepSequence(sequence: number) {
    try {
      await mkdir(dirname(this.sequenceFile), { recursive: true });
      const temporary = `${this.sequenceFile}.${randomUUID()}.tmp`;
      await writeFile(temporary, String(sequence), "utf8");
      await rename(temporary, this.sequenceFile);
    } catch (error) {
      // Memory still guards this run; a restart would forget it, which the log says.
      this.logger.warn(`The sequence of the registry cannot be kept: ${String(error)}`);
    }
  }

  /** The registry the instance holds, null when it has none or when it does not check out. */
  private async registry(): Promise<Extract<RegistryVerdict, { ok: true }> | null> {
    const file = registryFile(this.env);
    const publicKey = this.env.EXTENSION_REGISTRY_KEY;
    try {
      const held = JSON.parse(await readFile(file, "utf8")) as {
        payload?: unknown;
        signature?: unknown;
      };
      if (typeof held.payload !== "string" || typeof held.signature !== "string") return null;
      const verdict = await verifyRegistry({
        payload: held.payload,
        signature: held.signature,
        publicKey,
        lastSequence: (this.lastSequence ??= await this.loadSequence()),
        now: new Date(),
      });
      if (!verdict.ok) {
        this.logger.warn(`The registry of official extensions is refused: ${verdict.reason}`);
        return null;
      }
      if (verdict.registry.sequence > this.lastSequence) {
        this.lastSequence = verdict.registry.sequence;
        await this.keepSequence(this.lastSequence);
      }
      return verdict;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        // No registry yet is the normal state before the first signature: said once, not on each read.
        if (!this.saidAbsent)
          this.logger.log("No signed registry of official extensions is held yet");
        this.saidAbsent = true;
        return null;
      }
      this.logger.warn(`The registry of official extensions cannot be read: ${String(error)}`);
      return null;
    }
  }

  /**
   * The hash of each signed file of a version, by its path in the package: what the registry says
   * the official version is. Undefined where the instance has no valid registry or it does not know
   * that version, and where the registry is past its date: what is already shown keeps working
   * (`of`), but nothing new is vouched for (a screen restored) until a fresh registry is put in place.
   */
  async officialFiles(extension: string, version: string) {
    const verdict = await this.registry();
    if (!verdict || verdict.stale || verdict.registry.revoked.some((one) => one === extension)) {
      return undefined;
    }
    const listed = own(verdict.registry.extensions, extension);
    return listed ? own(listed.versions, version)?.screens : undefined;
  }

  async of(projectId: string, branch: string): Promise<ExtensionScreens> {
    const [files, changes, verdict] = await Promise.all([
      this.repositories.fileList(projectId, branch),
      this.drafts.list(projectId, branch),
      this.registry(),
    ]);
    const changed = new Map(changes.drafts.map((draft) => [draft.path, draft.kind]));
    const paths = [
      ...files.paths.filter((path) => changed.get(path) !== "deleted"),
      ...changes.drafts
        .filter((draft) => draft.kind === "added" && !files.paths.includes(draft.path))
        .map((draft) => draft.path),
    ];
    const read = async (path: string) => {
      if (changed.has(path)) {
        const draft = await this.drafts.get(projectId, branch, path);
        return draft.encoding === "utf-8" ? (draft.content ?? undefined) : undefined;
      }
      const file = await this.repositories.file(projectId, branch, path).catch(() => undefined);
      return file?.content ?? undefined;
    };
    const found = await screensOfBranch({
      paths,
      read,
      verdict,
      mode: this.env.EXTENSION_SCREENS,
    });
    return {
      branch,
      screens: found.screens.map(({ extension, screen }) => ({ extension, screen })),
      hidden: found.hidden,
      problems: found.problems,
      locales: found.locales,
      documents: found.documents,
      stale: found.stale,
    };
  }
}
