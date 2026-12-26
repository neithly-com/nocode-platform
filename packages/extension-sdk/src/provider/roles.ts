import { contextOf, type InstalledExtension } from "../extension/installed";

/**
 * The role a roles provider gives a person (ADR 0092): the first provider answers, and `null` when it
 * answers nothing. `undefined` only when no extension is installed that gives roles, so the
 * application keeps the role of its own table.
 */
export async function roleOf(
  userId: string,
  extensions: readonly InstalledExtension[],
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): Promise<string | null | undefined> {
  for (const extension of extensions) {
    for (const provider of extension.providers ?? []) {
      if (provider.kind !== "roles") continue;
      // A provider that answers nothing gives no role: only the absence of a provider keeps the
      // column of the application, never a provider that fails to answer.
      return (await provider.roleOf(userId, contextOf(extension, services, environment))) ?? null;
    }
  }
  return undefined;
}

/** The role of a person by its id, and whether it passes every rule (ADR 0092); undefined when no provider says. */
export async function roleRefOf(
  userId: string,
  extensions: readonly InstalledExtension[],
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): Promise<{ id: string; bypass: boolean } | null | undefined> {
  for (const extension of extensions) {
    for (const provider of extension.providers ?? []) {
      if (provider.kind !== "roles" || !provider.roleRefOf) continue;
      return provider.roleRefOf(userId, contextOf(extension, services, environment));
    }
  }
  return undefined;
}

/**
 * Gives a person a role through the roles provider (ADR 0092). False when no extension gives roles:
 * the application then writes `auth_users.role` itself.
 */
export async function setRoleOf(
  userId: string,
  role: string | null,
  extensions: readonly InstalledExtension[],
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): Promise<boolean> {
  for (const extension of extensions) {
    for (const provider of extension.providers ?? []) {
      if (provider.kind !== "roles") continue;
      // A roles provider that cannot give a role: the column the application would write is not
      // read once a core answers, so writing it would say "done" and change nothing.
      if (!provider.setRole)
        throw new Error(`The roles of ${extension.slug} cannot be given from here`);
      await provider.setRole(userId, role, contextOf(extension, services, environment));
      return true;
    }
  }
  return false;
}
