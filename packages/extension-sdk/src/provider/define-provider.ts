import type { AuthUser, ExtensionContext, ExtensionRequest } from "../extension/context";

/**
 * A provider of a kind the application knows. `auth` is the first: it tells who calls, or null
 * when the request is not for it. Others (mail, storage) will come the same way.
 */
export type AuthProviderDefinition = {
  kind: "auth";
  name: string;
  authenticate: (
    request: ExtensionRequest,
    context: ExtensionContext,
  ) => Promise<AuthUser | null> | AuthUser | null;
};
/**
 * The provider of roles (hook point `api.roles@1`, ADR 0092): the Permissions core says which role
 * a person has. The application asks it at each call; `null` is no role, which opens nothing.
 */
export type RolesProviderDefinition = {
  kind: "roles";
  name: string;
  roleOf: (userId: string, context: ExtensionContext) => Promise<string | null> | string | null;
  /**
   * The role of a person as a stable reference: its id (what the rules of the other extensions
   * name) and whether it passes every rule on data (the Admin of the application). Null when the
   * person has none. For extensions that decide on rights, never for a screen.
   */
  roleRefOf?: (
    userId: string,
    context: ExtensionContext,
  ) => Promise<{ id: string; bypass: boolean } | null> | { id: string; bypass: boolean } | null;
  /**
   * Gives a person a role by its name, or takes it away with null (the person then has the default
   * role). Throws, with a sentence for the admin, when the role does not exist. The application
   * calls it from the admin API of the tool (revision 26), never from a route a person reaches.
   */
  setRole?: (
    userId: string,
    role: string | null,
    context: ExtensionContext,
  ) => Promise<void> | void;
};
/**
 * What an extension lends to the others at runtime, under its `name` in the services of the
 * application (`profiles`, `scope`): the functions the other extensions and the code of the project
 * call. Made once, when the services are first read, from the services of the app (`context.services`).
 * It lends nothing the extension would not give to a route: a service reads and decides, it never
 * opens a right by itself.
 */
export type ServiceProviderDefinition = {
  kind: "service";
  name: string;
  /** Lent under the folder key of the extension, whatever the `name`. */
  build: (context: ExtensionContext) => Record<string, unknown>;
};
export type ProviderDefinition =
  | AuthProviderDefinition
  | RolesProviderDefinition
  | ServiceProviderDefinition;
export type ExtensionProvider = ProviderDefinition & { contribution: "provider" };

export function defineProvider(definition: ProviderDefinition): ExtensionProvider {
  return { contribution: "provider", ...definition };
}
