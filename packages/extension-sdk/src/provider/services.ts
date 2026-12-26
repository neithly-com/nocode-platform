import {
  contextOf,
  FAILED,
  INSTALLED,
  type InstalledExtension,
  LENT,
} from "../extension/installed";

/** The services an extension declared (`uses`) and that failed to build: the application must not start. */
export function servicesMissing(
  extensions: readonly InstalledExtension[],
  lent: Record<string, unknown>,
): string[] {
  const failed = (lent as { [FAILED]?: readonly string[] })[FAILED] ?? [];
  return failed.filter((slug) => extensions.some((extension) => extension.uses?.includes(slug)));
}

/**
 * What the extensions lend to each other: the object each `service` provider builds, under the
 * folder key of its extension (read through `context.use`). A provider that throws lends nothing, and the others still do: a service is a convenience,
 * never what a right depends on being open.
 */
export function lentServices(
  extensions: readonly InstalledExtension[],
  services: Record<string, unknown>,
  environment: Record<string, string | undefined> = process.env,
): Record<string, unknown> {
  const lent: Record<string, Record<string, unknown>> = {};
  const failed: string[] = [];
  Object.defineProperty(lent, FAILED, { value: failed, enumerable: false });
  Object.defineProperty(lent, INSTALLED, {
    value: new Set(extensions.map((extension) => extension.slug)),
    enumerable: false,
  });
  // The contexts given to `build` see what is lent as it fills: a service reads the others when it
  // is called, not as it is built, so the order of the extensions does not matter.
  const view = { ...services };
  Object.defineProperty(view, LENT, { value: lent, enumerable: false });
  for (const extension of extensions) {
    for (const provider of extension.providers ?? []) {
      if (provider.kind !== "service") continue;
      try {
        lent[extension.slug] = {
          ...lent[extension.slug],
          ...provider.build(contextOf(extension, view, environment)),
        };
      } catch (error) {
        // Lends nothing: whoever asks for it finds it missing and refuses, and the application
        // does not start if an extension declared it (`servicesMissing`).
        failed.push(extension.slug);
        console.error(`The service of ${extension.slug} could not be built: ${String(error)}`);
      }
    }
  }
  return lent;
}
