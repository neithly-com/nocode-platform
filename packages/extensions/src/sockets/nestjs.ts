import { eventName, KEPT_IN_PACKAGE } from "../event-files";
import { type Lock, moduleOf } from "../lock";
import { messageText } from "../messages";
import { eventConstant, nodeFunction, nodeName, nodesObject } from "../node-names";
import { workflowName } from "../workflow-files";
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

/** The workflow engine in an API the generator wrote, and its file. */
const ENGINE_MODULE = "#src/workflows/workflows.module";
export const engineFile = (folder: string) => `apps/${folder}/src/workflows/workflows.module.ts`;

/** Where the engine of the project says what may start a workflow. */
export const ENGINE_REGISTRY = "packages/workflow/src/registry.ts";

/** The list of the extensions of an application, which it hands to `ExtensionsModule`. */
export function appRegistry(lock: Lock, folder: string, hasDatabase: boolean) {
  const imports: string[] = [];
  const entries: string[] = [];
  const calls: string[] = [];
  const constants: string[] = [];
  let runs = false;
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
    const events: string[] = [];
    const declared = (locked.events ?? []).map(({ file, label }) => {
      const name = local();
      const constant = eventConstant(slug, file);
      const key = `${slug}.${eventName(file)}`;
      imports.push(`import ${name} from "${moduleOf(slug, file)}";`);
      // One a release dropped is no longer sent: only the workflows still on it need it declared.
      if (!file.startsWith(KEPT_IN_PACKAGE)) {
        events.push(`${JSON.stringify(eventName(file))}: ${name}`);
      }
      constants.push(
        `/** ${label.replaceAll("*/", "* /")}: sent by ${locked.id}. */`,
        `export const ${constant} = engineEvent(${JSON.stringify(key)}, ${name});`,
      );
      return constant;
    });
    const workflows = (locked.workflows ?? []).map(({ file }) => {
      const name = local();
      imports.push(`import ${name} from "${moduleOf(slug, file)}";`);
      return `${JSON.stringify(workflowName(file))}: ${name}`;
    });
    runs ||= workflows.length > 0;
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
        ...(events.length > 0 ? [`    events: { ${events.join(", ")} },`] : []),
        ...(declared.length > 0
          ? [`    modules: [eventsModule([${declared.join(", ")}], ENGINE_PARTS)],`]
          : []),
        ...(workflows.length > 0
          ? [
              `    workflows: (own) => workflowsModule(own, { ${workflows.join(", ")} }, WORKFLOW_PARTS),`,
            ]
          : []),
        `    overrides: ${JSON.stringify(locked.overrides)},`,
        ...(locked.baseAddress ? [`    baseAddress: ${JSON.stringify(locked.baseAddress)},`] : []),
        ...(uses.length > 0 ? [`    uses: ${JSON.stringify(uses)},`] : []),
        "  },",
      ].join("\n"),
    );
  }
  const bound = constants.length > 0;
  const fromSdk = [
    ...(bound ? ["engineEvent", "eventsModule"] : []),
    ...(runs ? ["workflowsModule"] : []),
  ];
  const fromEngine = [...(bound ? ["emit"] : []), ...(runs ? ["sleep", "step", "stepInfo"] : [])];
  return [
    "// Written by the tool from neithly-studio.extensions.json (ADR 0051), again on each install, update",
    "// or removal of an extension: change the extensions from the console, not here.",
    `import { type InstalledExtension, ${calls.length > 0 ? "nodeCalls, " : ""}nodeRunner } from "@repo/extension-sdk/nestjs";`,
    ...(bound || runs
      ? [
          `import { ${fromSdk.join(", ")} } from "@repo/extension-sdk/workflow";`,
          `import { ${fromEngine.join(", ")} } from "@repo/workflow";`,
        ]
      : []),
    ...(hasDatabase ? [`import { DB } from "#src/database";`] : []),
    ...(runs ? [`import { Workflow } from "#src/workflows/workflow.decorator";`] : []),
    ...(bound ? [`import { ENGINE, WorkflowsModule } from "${ENGINE_MODULE}";`] : []),
    ...imports,
    "",
    // Before the list, whose modules declare them to the engine.
    ...(runs ? ["const WORKFLOW_PARTS = { Workflow, sleep, step, stepInfo };", ""] : []),
    ...(bound
      ? ["const ENGINE_PARTS = { ENGINE, WorkflowsModule, emit };", "", ...constants, ""]
      : []),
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
  // What a kind alone cannot tell: an API may have been made without the engine, or before it.
  const here = Object.values(lock.extensions).filter((locked) => locked.apps.includes(folder));
  const sender = here.find((locked) => (locked.events ?? []).length > 0);
  const runner = here.find((locked) => (locked.workflows ?? []).length > 0);
  if ((sender ?? runner) && !read(engineFile(folder))?.includes("static forFeature(")) {
    return {
      files: [list],
      problem: sender
        ? messageText({ code: "noEngine", folder, id: sender.id })
        : messageText({ code: "noEngineRuns", folder, id: runner!.id }),
    };
  }
  const scheduled = here.find((locked) =>
    (locked.workflows ?? []).some(({ scheduled }) => scheduled),
  );
  // An engine from before ADR 0077: its type refuses `schedule`, and nothing would start it.
  if (scheduled && !/\bschedule\?:\s*string/.test(read(ENGINE_REGISTRY) ?? "")) {
    return { files: [list], problem: messageText({ code: "noSchedules", id: scheduled.id }) };
  }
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
