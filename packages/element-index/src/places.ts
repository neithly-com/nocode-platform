import type { Reference } from "./types";

export const withoutExtension = (path: string) => path.replace(/\.ts$/, "");

/** The folder of a path, without its last part. */
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/**
 * The file an import names, as the project's conventions resolve it: `#src/…` in the app (or the
 * package) of the importing file, `@repo/<name>/…` in `packages/<name>/src`, `./…` next to it.
 */
export function resolveImport(from: string, specifier: string) {
  if (specifier.startsWith("#src/")) {
    const root = /^((?:apps|packages)\/[^/]+)\//.exec(from)?.[1];
    return root ? `${root}/src/${specifier.slice("#src/".length)}` : undefined;
  }
  const scoped = /^@repo\/([^/]+)\/(.+)$/.exec(specifier);
  if (scoped) return `packages/${scoped[1]}/src/${scoped[2]}`;
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const parts = folderOf(from).split("/");
    for (const part of specifier.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    return parts.join("/");
  }
  return undefined;
}

/** Where a name stands, as `path-without-extension#name`. */
export const placeOf = (file: string, reference: Reference) =>
  reference.from === undefined
    ? `${withoutExtension(file)}#${reference.local}`
    : `${resolveImport(file, reference.from) ?? reference.from}#${reference.local}`;

/**
 * Where the code of the project finds an element, as `placeOf` says it: its class or its constant,
 * and for the event of an extension the constant each application has for it.
 */
export const placesOf = (element: {
  path: string;
  declaredAs?: string | undefined;
  constants?: readonly { app: string; name: string }[] | undefined;
}) => [
  ...(element.declaredAs === undefined
    ? []
    : [`${withoutExtension(element.path)}#${element.declaredAs}`]),
  ...(element.constants ?? []).map(({ app, name }) => `apps/${app}/src/extensions#${name}`),
];
