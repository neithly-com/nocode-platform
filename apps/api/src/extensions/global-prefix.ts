/**
 * The prefix a project gives to all the routes of an application, read from the call that sets it
 * (`app.setGlobalPrefix("api")`). Only a literal is read: a prefix computed in code is not seen, and
 * the field of the base address then shows no prefix (nothing blocking, the preview is the same).
 */
export function globalPrefixOf(text: string): string | undefined {
  const found = /\bsetGlobalPrefix\(\s*(["'`])([^"'`$]*)\1/.exec(text);
  if (found === null) return undefined;
  const segments = (found[2] ?? "").split("/").filter((segment) => segment !== "");
  return segments.length === 0 ? undefined : `/${segments.join("/")}`;
}
