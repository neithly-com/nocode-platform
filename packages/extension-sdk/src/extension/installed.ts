import { emitterOf } from "../event/emit";
import type { ExtensionEvent } from "../event/event";
import type { ExtensionHook, NestImport } from "../hook/define-hook";
import type { ExtensionNode } from "../node/define-node";
import type { ExtensionProvider } from "../provider/define-provider";
import type { Access, ExtensionRoute, RateLimit } from "../route/define-route";
import type { ServiceAnswer } from "../service/service";
import { readSettings, type SettingVariable } from "../settings/read-settings";
import type { Settings } from "../settings/setting";
import type { ExtensionContext } from "./context";

/** An extension as the application lists it: the tool writes that list on each install. */
export type InstalledExtension = {
  slug: string;
  settings: Settings;
  /** Its settings kept in a variable, by name: read beside `settings`. */
  variables?: Readonly<Record<string, SettingVariable>>;
  /** The variables it declares, read from the environment of the process. */
  env?: readonly string[];
  routes?: readonly ExtensionRoute[];
  providers?: readonly ExtensionProvider[];
  /** Its nodes of the visual editor, by the name of their file (`hash-password`). */
  nodes?: Record<string, ExtensionNode>;
  /** What it plugs into the hook points of the application (ADR 0076). */
  hooks?: readonly ExtensionHook[];
  /** Its events, by the name of their file (`payment-received`): what its `emit` finds them in. */
  events?: Readonly<Record<string, ExtensionEvent>>;
  /** The services it answers because the project chose it to (ADR 0104): `email.answer(…)`. */
  answers?: readonly ServiceAnswer[];
  /** The services the project lets it use, by name (ADR 0104): `email`. */
  allows?: readonly string[];
  /** What binds it to the engine of the application, made by `./workflow`: imported with the rest. */
  modules?: readonly NestImport[];
  /**
   * The address all its routes are mounted under, after the global prefix of the project: the tool
   * writes it from the lock (ADR 0103).
   */
  baseAddress?: `/${string}`;
  /** What the person changed on a route after install, by `METHOD /path` as the extension says it. */
  overrides?: Record<string, RouteOverride>;
  /**
   * The extensions of the application, by their key (`neithly-com--profiles`), that it declared as
   * required or integrated: the only ones whose service it may ask for (ADR 0091).
   */
  uses?: readonly string[];
};

/** Kept apart from the files of the extension, so that its updates keep them. */
export type RouteOverride = { path?: `/${string}`; access?: Access; rateLimit?: RateLimit | null };

/** The context every handler of `extension` gets: its variables, its settings, the services. */
export function contextOf(
  extension: InstalledExtension,
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): ExtensionContext {
  const env = Object.fromEntries((extension.env ?? []).map((name) => [name, environment[name]]));
  const lent = (services as { [LENT]?: Record<string, unknown> })[LENT] ?? {};
  const installed = (lent as { [INSTALLED]?: ReadonlySet<string> })[INSTALLED];
  const use = (other: string): unknown => {
    // The tool writes the list of the extensions installed with the application. Without it nothing
    // can be said of an extension, and "absent" is never guessed: it would open what it narrows.
    if (installed === undefined) throw new Error("The list of the extensions installed is missing");
    // Only an extension the list does not hold is absent: the caller says what it does without it.
    if (!installed.has(other)) return undefined;
    // Installed but not declared (`requires` or `integrates`): a mistake of the project, and never
    // to be read as "not installed", or a right that another extension narrows would open.
    if (!extension.uses?.includes(other)) {
      throw new Error(
        `${extension.slug} reads ${other}, which it does not declare in requires or integrates`,
      );
    }
    // Declared and installed, yet not lent (it failed to build): never read as "not installed".
    if (lent[other] === undefined) {
      throw new Error(
        `The service of ${other} is not available: it lends none, or it failed to build (see the log)`,
      );
    }
    return lent[other];
  };
  return {
    env,
    settings: readSettings(extension.settings, extension.variables, environment),
    services,
    emit: emitterOf(extension, services),
    use,
    caller: callerOfRun(),
  };
}

/** The person of the request that started the run of the workflow calling a node, if any. */
function callerOfRun(): { id: string; role: string | null } | undefined {
  const storage = (
    globalThis as {
      [key: symbol]: { getStore(): { id: string; role: string | null } | undefined } | undefined;
    }
  )[Symbol.for("nocode.workflow-caller")];
  return storage?.getStore();
}

/** Where the services the extensions lend each other ride on the services of the app, out of sight. */
export const LENT = Symbol.for("nocode.extension-lent");

/** Hidden on what is lent: the keys of every extension installed, lending a service or not. */
export const INSTALLED = Symbol.for("nocode.extension-installed");

/** Hidden on what is lent: the extensions whose service failed to build. */
export const FAILED = Symbol.for("nocode.extension-failed");
