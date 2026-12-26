import type { MigrationFix, MigrationHint } from "@repo/schemas";

/** A thing of the schema as a sentence names it: its table and its name, the schema if not public. */
const schemaName = (entity: string[]) => entity.join(".").replace(/^public\./, "");

/** The message of a migration written with answers: what was renamed, what is new. */
export function migrationMessage(hints: MigrationHint[]) {
  const renamed = hints.flatMap((hint) =>
    hint.type === "rename" ? [`${schemaName(hint.from)} → ${schemaName(hint.to)}`] : [],
  );
  const created = hints.flatMap((hint) =>
    hint.type === "create" ? [schemaName(hint.entity)] : [],
  );
  return [
    "chore: database migration",
    ...(hints.length > 0 ? [""] : []),
    ...(renamed.length > 0 ? [`Renamed: ${renamed.join(", ")}`] : []),
    ...(created.length > 0 ? [`Added: ${created.join(", ")}`] : []),
  ].join("\n");
}

/** The message of the commit that corrects the columns Dev refuses: what each fix does. */
export const fixMessage = (fixes: MigrationFix[], undoAll: boolean | undefined) =>
  undoAll
    ? "fix: undo the changes of the tables that Dev refuses"
    : [
        "fix: correct the columns that Dev refuses",
        "",
        ...fixes.map((fix) =>
          fix.action === "value"
            ? `- ${fix.table}.${fix.column}: rows there take a value`
            : fix.action === "optional"
              ? `- ${fix.table}.${fix.column}: made optional`
              : `- ${fix.table}.${fix.column}: put back as it was`,
        ),
      ].join("\n");

/** The message of the commit that removes migrations: which ones. */
export const removalMessage = (names: string[]) =>
  [
    "chore: remove the migrations that block Dev",
    "",
    "No environment applied them:",
    ...names.map((name) => `- ${name}`),
  ].join("\n");
