import type { Emit } from "../event/emit";
import type { Settings } from "../settings/setting";

/** A user, as an auth provider recognises one. */
export type AuthUser = { id: string; roles?: readonly string[]; [more: string]: unknown };

/** The request, as a route, a provider or a middleware sees it, whatever the framework. */
export type ExtensionRequest = {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  /** The address of the caller. */
  ip: string | undefined;
};

/** What every handler is given beside its input. */
export type ExtensionContext = {
  /** The variables the extension declares, read at start. */
  env: Record<string, string | undefined>;
  settings: Settings;
  /** What the application lends its extensions, such as `db`. */
  services: Record<string, unknown>;
  /** Sends an event of the extension to the workflows of the application (ADR 0097). */
  emit: Emit;
  /**
   * What another extension lends (`api.services@1`), by its folder key (`neithly-com--profiles`).
   * Only an extension this one declares in `requires` or `integrates` (and that is installed) is
   * readable: any other gives undefined, "not installed". One that is installed and failed to build
   * throws, so that whoever decides on a right refuses instead of reading it as absent.
   */
  use: (extension: string) => unknown;
  /**
   * The person signed in on the route that started the workflow this node is called from: their id
   * and their role as the sign-in module said it (the role of the core is read again by id, never
   * taken from here). Read only. Undefined in an event, a schedule, a `launch`, a run resumed after a
   * pause, and outside a workflow: a node that acts for a person refuses without it.
   */
  caller?: { id: string; role: string | null } | undefined;
};
