import type { AuthUser, ExtensionRequest } from "../extension/context";
import { givenBy, type HandlerContext } from "../extension/register";
import {
  type AuthProviderDefinition,
  defineProvider,
  type ExtensionProvider,
  type RolesProviderDefinition,
} from "./define-provider";
import { providerName } from "./name";

/** What a sign-in is given: the request, and what does not change from a call to the next. */
export type SignInContext = HandlerContext & { request: ExtensionRequest };

/**
 * How people sign in (`*.provider.ts`): `signIn("Email and password", async ({ request, db }) => user)`.
 * It tells who calls, or `null` when the request is not for it, and makes what
 * `defineProvider({ kind: "auth", … })` makes. The name is shown to whoever installs the extension;
 * the plan keeps it in lower case, `email-and-password`.
 */
export function signIn(
  name: string,
  handler: (context: SignInContext) => Promise<AuthUser | null> | AuthUser | null,
): ExtensionProvider & AuthProviderDefinition {
  return defineProvider({
    kind: "auth",
    name: providerName(name),
    authenticate: (request, context) => handler({ request, ...givenBy(context) }),
  }) as ExtensionProvider & AuthProviderDefinition;
}

/** What the roles of a person are given: the person, and what does not change from a call to the next. */
export type RolesContext = HandlerContext & { userId: string };

/** The role of a person as a stable reference: see `RolesProviderDefinition.roleRefOf`. */
export type RoleRef = { id: string; bypass: boolean };

/**
 * Which role a person has (`*.provider.ts`, hook point `api.roles@1`), in the form of `signIn`:
 * `roles("Roles of the rules", async ({ userId, db }) => role)`. Only the Permissions core gives
 * roles. `ref` and `set` are the other two things the application asks of it, with the same context.
 * Makes what `defineProvider({ kind: "roles", … })` makes.
 */
export function roles(
  name: string,
  handler: (context: RolesContext) => Promise<string | null> | string | null,
  more: {
    ref?: (context: RolesContext) => Promise<RoleRef | null> | RoleRef | null;
    set?: (context: RolesContext & { role: string | null }) => Promise<void> | void;
  } = {},
): ExtensionProvider & RolesProviderDefinition {
  const { ref, set } = more;
  return defineProvider({
    kind: "roles",
    name: providerName(name),
    roleOf: (userId, context) => handler({ userId, ...givenBy(context) }),
    ...(ref === undefined
      ? {}
      : { roleRefOf: (userId, context) => ref({ userId, ...givenBy(context) }) }),
    ...(set === undefined
      ? {}
      : { setRole: (userId, role, context) => set({ userId, role, ...givenBy(context) }) }),
  }) as ExtensionProvider & RolesProviderDefinition;
}
