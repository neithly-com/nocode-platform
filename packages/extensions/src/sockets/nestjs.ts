import { type Lock, moduleOf } from "../lock";
import { nodeFunction, nodeName, nodesObject } from "../node-names";
import type { Socket } from "./index";

/**
 * How a NestJS application is linked to its extensions (ADR 0051, 0076): `src/extensions.ts`, their
 * list, which the tool owns whole, and once the import of `ExtensionsModule` in its `app.module.ts`.
 */

const identifier = (text: string) =>
  text.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) => (next ?? "").toUpperCase());

/**
 * The extensions of the application that `locked` may ask for a service (`context.use`, ADR 0091):
 * those it requires or integrates with, by id or by the capability they give, and that are installed
 * on this application. The SDK refuses a service nobody declared, so the tool is the one to write it.
 */
function usedBy(lock: Lock, locked: Lock["extensions"][string], folder: string) {
  const here = Object.entries(lock.extensions).filter(([, other]) => other.apps.includes(folder));
  const named = (id: string) => here.filter(([, other]) => other.id === id).map(([key]) => key);
  const giving = (capability: string) =>
    here.filter(([, other]) => (other.provides ?? []).includes(capability)).map(([key]) => key);
  const keys = new Set<string>();
  for (const need of locked.requires ?? []) {
    for (const key of "extension" in need ? named(need.extension) : giving(need.capability)) {
      keys.add(key);
    }
  }
  for (const link of locked.integrates ?? []) {
    for (const key of named(link.extension)) keys.add(key);
  }
  return [...keys].sort();
}

/** The list of the extensions of an application, which it hands to `ExtensionsModule`. */
export function appRegistry(lock: Lock, folder: string, hasDatabase: boolean) {
  const imports: string[] = [];
  const entries: string[] = [];
  const calls: string[] = [];
  for (const [slug, locked] of Object.entries(lock.extensions).sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    if (!locked.apps.includes(folder)) continue;
    let index = 0;
    const local = () => `${identifier(slug)}${index++}`;
    const routes = locked.routes.map((route) => {
      const name = local();
      imports.push(`import ${name} from "${moduleOf(slug, route.file)}";`);
      return name;
    });
    const providers = locked.providers.map((provider) => {
      const name = local();
      imports.push(`import ${name} from "${moduleOf(slug, provider.file)}";`);
      return name;
    });
    const hooks = (locked.hooks ?? []).map((hook) => {
      const name = local();
      imports.push(`import ${name} from "${moduleOf(slug, hook.file)}";`);
      return name;
    });
    const functions: string[] = [];
    const nodes = locked.nodes.map((node) => {
      const name = local();
      imports.push(`import ${name} from "${moduleOf(slug, node.file)}";`);
      functions.push(`  ${nodeFunction(node.file)}: ${name},`);
      return `${JSON.stringify(nodeName(node.file))}: ${name}`;
    });
    if (functions.length > 0) {
      calls.push(
        "",
        `/** The nodes of ${locked.id}, called in a step of a workflow. */`,
        `export const ${nodesObject(slug)} = nodeCalls(EXTENSIONS, ${JSON.stringify(slug)}, {`,
        ...functions,
        "});",
      );
    }
    const uses = usedBy(lock, locked, folder);
    entries.push(
      [
        "  {",
        `    slug: ${JSON.stringify(slug)},`,
        `    settings: ${JSON.stringify(locked.settings)},`,
        ...(locked.variables ? [`    variables: ${JSON.stringify(locked.variables)},`] : []),
        `    env: ${JSON.stringify(locked.env.map((variable) => variable.name))},`,
        `    routes: [${routes.join(", ")}],`,
        `    providers: [${providers.join(", ")}],`,
        ...(nodes.length > 0 ? [`    nodes: { ${nodes.join(", ")} },`] : []),
        ...(hooks.length > 0 ? [`    hooks: [${hooks.join(", ")}],`] : []),
        `    overrides: ${JSON.stringify(locked.overrides)},`,
        ...(locked.baseAddress ? [`    baseAddress: ${JSON.stringify(locked.baseAddress)},`] : []),
        ...(uses.length > 0 ? [`    uses: ${JSON.stringify(uses)},`] : []),
        "  },",
      ].join("\n"),
    );
  }
  return [
    "// Written by the tool from neithly-studio.extensions.json (ADR 0051), again on each install, update",
    "// or removal of an extension: change the extensions from the console, not here.",
    `import { type InstalledExtension, ${calls.length > 0 ? "nodeCalls, " : ""}nodeRunner } from "@repo/extension-sdk/nestjs";`,
    ...(hasDatabase ? [`import { DB } from "#src/database";`] : []),
    ...imports,
    "",
    "export const EXTENSIONS: InstalledExtension[] = [",
    ...entries,
    "];",
    "",
    "/** The providers of the app the extensions are lent, by name. */",
    `export const EXTENSION_SERVICES = { ${hasDatabase ? "db: DB" : ""} };`,
    "",
    "/** Runs a node by its names: how the steps written before the functions below call one. */",
    "export const runExtensionNode = nodeRunner(EXTENSIONS);",
    ...calls,
    "",
  ].join("\n");
}

const MODULE_IMPORTS = [
  `import { ExtensionsModule } from "@repo/extension-sdk/nestjs";`,
  `import { EXTENSION_SERVICES, EXTENSIONS } from "#src/extensions";`,
];
const MODULE_ENTRY = "ExtensionsModule.forRoot(EXTENSIONS, { services: EXTENSION_SERVICES }), ";

/** `app.module.ts` that imports the extensions, once; undefined when its shape is not known. */
export function withExtensionsModule(source: string): string | undefined {
  if (source.includes("ExtensionsModule")) return source;
  const imports = /@Module\(\{[\s\S]*?imports:\s*\[/.exec(source);
  if (!imports) return undefined;
  const at = imports.index + imports[0].length;
  const withEntry = `${source.slice(0, at)}${MODULE_ENTRY}${source.slice(at)}`;
  const lines = withEntry.split("\n");
  let last = -1;
  lines.forEach((line, index) => {
    if (/^import .* from ".*";$/.test(line) || /^} from ".*";$/.test(line)) last = index;
  });
  lines.splice(last + 1, 0, ...MODULE_IMPORTS);
  return lines.join("\n");
}

export const nestjsSocket: Socket = (lock, folder, read) => {
  const hasDatabase = read(`apps/${folder}/src/database.ts`) !== undefined;
  const list = {
    path: `apps/${folder}/src/extensions.ts`,
    content: appRegistry(lock, folder, hasDatabase),
  };
  const path = `apps/${folder}/src/app.module.ts`;
  const module = read(path);
  if (module === undefined) {
    return {
      files: [list],
      problem: `apps/${folder} has no src/app.module.ts, which lists its extensions`,
    };
  }
  const content = withExtensionsModule(module);
  if (content === undefined) {
    return {
      files: [list],
      problem: `${path} has no @Module({ imports: [...] }): add ExtensionsModule.forRoot(EXTENSIONS) to it by hand`,
    };
  }
  return { files: [list, { path, content }] };
};
