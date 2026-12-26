import { contextOf, type InstalledExtension } from "../extension/installed";
import type { Allowed, LentAnswers } from "./service";

/** Who answers each service, from the list the tool wrote: what the project chose, and no one else. */
export function answersOf(
  extensions: readonly InstalledExtension[],
  /** Read at each call: the providers of the application do not exist yet as this is made. */
  services: () => Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): LentAnswers {
  return new Map(
    extensions.flatMap((extension) =>
      (extension.answers ?? []).map(
        (answer) =>
          [
            answer.service,
            { answer, context: () => contextOf(extension, services(), environment) },
          ] as const,
      ),
    ),
  );
}

/** The services each extension may use, from the same list. */
export const allowedIn = (extensions: readonly InstalledExtension[]): Allowed =>
  new Map(extensions.map((extension) => [extension.slug, extension.allows ?? []]));
