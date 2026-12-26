/**
 * A table of the extension: a Drizzle table, its name starting with the prefix of the extension
 * (`basic_auth_users`). Given back as it is, so that it is used as any table of the project.
 */
export function defineTable<T>(table: T): T {
  return table;
}

/**
 * Marks a column private: `passwordHash: privateColumn(text().notNull())`. The console of the tool
 * hides it by default; nothing is withheld by the API. The project's own `privateColumn` of
 * `@repo/db` does the same (drizzle keeps the mark in the `config` of the builder, and its column
 * reads it there): the tool's index recognises the call by its name, from either.
 */
export function privateColumn<TBuilder extends object>(builder: TBuilder): TBuilder {
  const { config } = builder as { config?: Record<string, unknown> };
  if (config === undefined) throw new Error("privateColumn takes a column: privateColumn(text())");
  config["private"] = true;
  return builder;
}
