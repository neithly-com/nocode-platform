import type { AuthUser, ExtensionRequest } from "../extension/context";
import { contextOf, type InstalledExtension } from "../extension/installed";

/** A user, and the extension that recognised them: an id means something for its extension only. */
export type SignedIn = { user: AuthUser; extension: string };

/**
 * What the application knows of a person who is signed in (ADR 0069): the role it gave them, or why
 * it does not let them in. A project without the table of the people has none.
 */
export type PersonCheck = (
  signedIn: SignedIn,
) => Promise<{ role: string | null } | { refused: { status: 401 | 403; message: string } }>;

/** The first user an auth provider of any installed extension recognises, and which one did. */
export async function signedInOf(
  request: ExtensionRequest,
  extensions: readonly InstalledExtension[],
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): Promise<SignedIn | null> {
  for (const extension of extensions) {
    for (const provider of extension.providers ?? []) {
      if (provider.kind !== "auth") continue;
      const user = await provider.authenticate(
        request,
        contextOf(extension, services, environment),
      );
      if (user) return { user, extension: extension.slug };
    }
  }
  return null;
}

/** The first user an auth provider of any installed extension recognises. */
export async function userOf(...request: Parameters<typeof signedInOf>): Promise<AuthUser | null> {
  return (await signedInOf(...request))?.user ?? null;
}

/** The user as the application knows them: with the role it gave, never one the extension says. */
export async function checked(signedIn: SignedIn, check: PersonCheck | undefined) {
  if (!check) return { user: signedIn.user };
  const person = await check(signedIn);
  if ("refused" in person) return person;
  return { user: { ...signedIn.user, roles: person.role === null ? [] : [person.role] } };
}
