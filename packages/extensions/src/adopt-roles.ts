// The first install of Permissions in a project that already has roles (ADR 0092): the roles of
// `packages/db/src/roles.ts` become those of `data/permissions.json`, so that no person loses the
// role they have and no route that names a role starts to refuse. Nothing is protected yet
// (`tables` stays empty): the rights are chosen afterwards, table by table, in the console.

export const ROLES_FILE = "packages/db/src/roles.ts";
export const PERMISSIONS_ID = "neithly-com/permissions";

/** The names in the `ROLES` list of the file, or none when it lists them in another way. */
export function oldRoleNames(rolesFile: string | undefined): string[] {
  const list = rolesFile?.match(/ROLES\s*=\s*\[([^\]]*)\]/)?.[1];
  if (list === undefined) return [];
  return [...list.matchAll(/"([^"]+)"|'([^']+)'/g)].map((found) => found[1] ?? found[2]!);
}

const slugOf = (name: string) =>
  `r_${name
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")}`;

/**
 * The spellings the file cannot keep: of two roles whose names differ by their capitals, the first
 * one stays, and people whose rows name the other get no role.
 */
export function droppedSpellings(rolesFile: string | undefined) {
  const kept = new Map<string, string>();
  return [...new Set(oldRoleNames(rolesFile))].flatMap((name) => {
    const first = kept.get(name.toLocaleLowerCase());
    if (first !== undefined) return [{ kept: first, dropped: name }];
    kept.set(name.toLocaleLowerCase(), name);
    return [];
  });
}

/**
 * The shipped file of the extension with the old roles added: `admin` and `user`, whatever their
 * capitals, become the two the file already has, the others go under Admin. Each keeps its name to
 * the letter, since the rows of `auth_users` and the routes of the project name roles by it, and the
 * extension matches it exactly: of two spellings of one name, only the first can be kept (a file
 * refuses two names that differ by their capitals). Returns the text unchanged when there is
 * nothing to add.
 */
export function adoptRoles(shipped: string, rolesFile: string | undefined): string {
  const names = oldRoleNames(rolesFile);
  if (names.length === 0) return shipped;
  const file = JSON.parse(shipped) as {
    roles: { id: string; name: string; system?: boolean; parent?: string }[];
  };
  const taken = new Set(file.roles.map((role) => role.id));
  const adopted = new Set<string>();
  for (const name of names) {
    const same = file.roles.find(
      (role) => role.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    if (same) {
      if (!adopted.has(same.id)) same.name = name;
      adopted.add(same.id);
      continue;
    }
    let id = slugOf(name);
    for (let n = 2; taken.has(id) || id === "r_"; n += 1) id = `${slugOf(name)}_${n}`;
    taken.add(id);
    adopted.add(id);
    file.roles.push({ id, name, parent: "r_admin" });
  }
  return `${JSON.stringify(file, null, 2)}\n`;
}

export const SCOPE_ID = "neithly-com/scope";
export const PERMISSIONS_FILE = "packages/neithly-com--permissions/data/permissions.json";

/**
 * The rules file marked as made to be narrowed by Scope (`scoped: true`), written with the install of
 * Scope: if Scope is gone later, every right closes, on every database, since the mark is versioned
 * with the rules (ADR 0092). `undefined` when the file cannot be read: the check of the project says.
 */
export function markScoped(text: string): string | undefined {
  try {
    const file = JSON.parse(text) as Record<string, unknown>;
    if (file.scoped === true) return text;
    return `${JSON.stringify({ ...file, scoped: true }, null, 2)}\n`;
  } catch {
    return undefined;
  }
}
