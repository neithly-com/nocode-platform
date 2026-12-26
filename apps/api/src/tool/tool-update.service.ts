import { Inject, Injectable, Logger } from "@nestjs/common";
import { TOOL_UPDATE_OUTCOMES, TOOL_UPDATE_STEPS, type ToolUpdate } from "@repo/schemas";

import { type ApiEnv, ENV } from "#src/env";
import { messageOf } from "#src/projects/background";
import { refuse } from "#src/refusals";
import { TOOL_FETCH } from "#src/tool/tool-version.service";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** How long the updater has to answer: it is on the same network, and holds nothing back. */
const ASKED_FOR_MS = 5000;

const NOTHING: ToolUpdate = {
  enabled: true,
  reachable: false,
  state: null,
  step: null,
  outcome: null,
  reason: null,
  detail: null,
  backup: null,
  startedAt: null,
  finishedAt: null,
};

/** The value if it is one of `known`, else null: what the updater says is not trusted blindly. */
const oneOf = <Value extends string>(known: readonly Value[], value: unknown) =>
  known.find((one) => one === value) ?? null;

const text = (value: unknown) => (typeof value === "string" ? value : null);

/**
 * Relays the update to the updater container (ADR 0046). The updater holds the Docker socket; the
 * tool holds only its address and its secret, and the role of the account decides who may ask.
 */
@Injectable()
export class ToolUpdateService {
  private readonly logger = new Logger(ToolUpdateService.name);
  constructor(
    @Inject(ENV) private readonly env: ApiEnv,
    @Inject(TOOL_FETCH) private readonly get: Fetch,
  ) {}

  private get updater() {
    const { UPDATER_URL: url, UPDATER_SECRET: secret } = this.env;
    return url === undefined || secret === undefined ? undefined : { url, secret };
  }

  private async call(method: "GET" | "POST", path: string) {
    const { url, secret } = this.updater!;
    return this.get(new URL(path, url).toString(), {
      method,
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(ASKED_FOR_MS),
    });
  }

  private shaped(body: unknown): ToolUpdate {
    const status = (body ?? {}) as Record<string, unknown>;
    const state = oneOf(["idle", "running", "finished"], status.state);
    return {
      enabled: true,
      reachable: true,
      state,
      step: oneOf(TOOL_UPDATE_STEPS, status.step),
      outcome: oneOf(TOOL_UPDATE_OUTCOMES, status.outcome),
      reason: text(status.reason),
      detail: text(status.detail),
      backup: text(status.backup),
      startedAt: text(status.startedAt),
      finishedAt: text(status.finishedAt),
    };
  }

  /** Where the update is, or that there is no updater, or that it does not answer. Never throws. */
  async read(): Promise<ToolUpdate> {
    if (!this.updater) return { ...NOTHING, enabled: false };
    try {
      const response = await this.call("GET", "/status");
      return response.ok ? this.shaped(await response.json()) : NOTHING;
    } catch (error) {
      this.logger.warn(`The updater's status is not read: ${messageOf(error)}`);
      return NOTHING;
    }
  }

  /** Starts the update: 503 without an updater or while it does not answer, 409 while one runs. */
  async start(): Promise<ToolUpdate> {
    if (!this.updater) {
      throw refuse.unavailable("no_updater", "No updater is set up beside the tool");
    }
    let response: Response;
    try {
      response = await this.call("POST", "/update");
    } catch (error) {
      this.logger.warn(`The updater does not answer: ${messageOf(error)}`);
      throw refuse.unavailable("updater_silent", "The updater does not answer");
    }
    if (response.status === 409) {
      throw refuse.conflict("update_running", "An update is already running");
    }
    if (!response.ok) {
      throw refuse.unavailable("updater_refused", "The updater refused the update");
    }
    return this.shaped(await response.json());
  }
}
