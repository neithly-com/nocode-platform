import { APP_SOURCE } from "./edit-module";
import type { KnownElement } from "./resolve";

/** An event the code of an application may name: its name, the variable that holds it, its file. */
export interface EventOfApp<Element> {
  name: string;
  variable: string;
  /** What exports the variable: the file of the event, or the list of the extensions. */
  path: string;
  element: Element;
}

/**
 * The events the application of the file or the folder at `path` knows, by name: those its code
 * declares, since its engine runs only its own, and those of its extensions, by the constants the
 * tool writes for them (ADR 0097). Not the ones an extension no longer sends.
 */
export function eventsOfApp<
  Element extends Pick<
    KnownElement,
    "kind" | "path" | "name" | "declaredAs" | "extension" | "constants"
  > & { kept?: true | undefined },
>(elements: readonly Element[], path: string): EventOfApp<Element>[] {
  const root = APP_SOURCE.exec(path)?.[1];
  if (root === undefined) return [];
  return elements
    .flatMap((element): EventOfApp<Element>[] => {
      const { kind, name } = element;
      if (kind !== "event" || name === undefined || element.kept) return [];
      if (element.extension !== undefined) {
        const variable = element.constants?.find((each) => `apps/${each.app}` === root)?.name;
        return variable === undefined
          ? []
          : [{ name, variable, path: `${root}/src/extensions.ts`, element }];
      }
      return element.declaredAs !== undefined && element.path.startsWith(`${root}/`)
        ? [{ name, variable: element.declaredAs, path: element.path, element }]
        : [];
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
}
