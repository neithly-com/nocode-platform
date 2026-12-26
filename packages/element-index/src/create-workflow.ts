import type { SyntaxNode } from "@lezer/common";

import { CALLER_TYPE } from "./caller-type";
import { applyChanges } from "./edit";
import { ensureValue, syncImports } from "./edit-imports";
import {
  addToModule,
  aliasOf,
  APP_SOURCE,
  camel,
  edited,
  imported,
  listOf,
  moduleIn,
  pascal,
} from "./edit-module";
import { quoted, Refusal, refuse, Writer } from "./edit-writer";
import { resolveImport } from "./places";
import { classes, importsOf } from "./read-file";
import { withRouteAccess, withRouteRoles } from "./route-access";
import { takeCaller } from "./route-caller";
import {
  checkRoutePath,
  NEW_ROUTE_METHODS,
  type NewRouteMethod,
  parameterZod,
  pathParametersOf,
} from "./route-path";
import { say } from "./say";
import { children } from "./syntax";

export { checkRoutePath, NEW_ROUTE_METHODS, type NewRouteMethod, pathParametersOf };

// A new workflow, written where the project's conventions want it (V3-nouvel-element, lot 8 of
// the big test): its file, its class in the providers of its module, and, for an HTTP trigger, its
// route in the controller of that module, created and listed when the module has none. In a
// generated app `route` only describes the workflow to the admin API: the controller serves it.

/**
 * The codes the route of a new workflow may answer. Nest answers 201 to a POST and 200 to the
 * others: an action (« terminer », « valider ») answered 201 Created, with no way to change it in
 * the form (test of 2026-12-13, J41).
 */
export const NEW_ROUTE_STATUSES = [200, 201, 202, 204] as const;
export type NewRouteStatus = (typeof NEW_ROUTE_STATUSES)[number];

/** What Nest answers a route of `method` with, unless `@HttpCode` says otherwise. */
export const defaultStatusOf = (method: NewRouteMethod): NewRouteStatus =>
  method === "POST" ? 201 : 200;

export const NEW_ROUTE_ACCESSES = ["key", "user", "public"] as const;
export type NewRouteAccess = (typeof NEW_ROUTE_ACCESSES)[number];

/** What starts a new workflow: a request, an event of its application, or the clock. */
export type NewTrigger =
  | {
      type: "http";
      method: NewRouteMethod;
      path: string;
      /** The code its route answers; Nest's own (`defaultStatusOf`) without one. */
      status?: NewRouteStatus;
      /**
       * Who may call the route (ADR 0041): `key` writes `@ForKey()` on it, where the project serves
       * it (see {@link servesKey}); `user`, `@ForUser()`, and gives the workflow its caller (ADR
       * 0069); `public` and none write nothing.
       */
      access?: NewRouteAccess;
      /** The roles `@ForUser()` accepts, those of the project; any signed-in user without one. */
      roles?: readonly string[];
    }
  | {
      type: "event";
      /** The event: its name, the variable that holds it and the file that exports it. */
      event: { name: string; variable: string; path: string };
    }
  | {
      type: "cron";
      /** When it starts: a cron expression of five fields, `0 6 * * *` each day at 6 (ADR 0077). */
      schedule: string;
      /** The time zone the expression is read in, `Europe/Paris`. */
      timezone: string;
    };

export interface NewWorkflow {
  /** The folder its file goes in: `apps/<application>/src/…`. */
  folder: string;
  slug: string;
  name: string;
  trigger: NewTrigger;
}

/** A file the creation writes: added, or changed. */
export interface WrittenFile {
  path: string;
  text: string;
  added: boolean;
}

export type Creation = { files: WrittenFile[] } | { refused: string };

/** The controller that serves the route of a new HTTP workflow. */
export interface ControllerPlace {
  path: string;
  className: string;
  /** Whether the module lists it already; otherwise it is created and listed. */
  listed: boolean;
}

/** As the engine wants a slug: `notify-carrier`. */
const SLUG = /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/;
const DECORATOR = "#src/workflows/workflow.decorator";
const WORKFLOWS = "#src/workflows/workflows.module";
const NEST = "@nestjs/common";
const KEY_GUARD = "#src/apps/api-key.guard";
/** The methods whose input comes in the body; the others take it from the query. */
const WITH_BODY = new Set<NewRouteMethod>(["POST", "PUT", "PATCH"]);

/** Whether a text is written as the engine wants a slug. */
export const isSlug = (text: string) => SLUG.test(text);

/** The slug a name suggests: `Prévenir le transporteur` gives `prevenir-le-transporteur`. */
export function slugOf(name: string) {
  return name
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replace(/^[-0-9]+/, "")
    .replace(/-+$/, "");
}

/** The names the file of a new workflow declares. */
export function namesOf(slug: string) {
  return {
    className: `${pascal(slug)}Workflow`,
    input: `${camel(slug)}Input`,
    method: camel(slug),
  };
}

/** The file of a new workflow. */
export const workflowPathOf = (workflow: Pick<NewWorkflow, "folder" | "slug">) =>
  `${workflow.folder}/${workflow.slug}.workflow.ts`;

/** Why a new workflow cannot be written as given, or nothing. */
export function checkNewWorkflow(workflow: NewWorkflow): string | undefined {
  if (!APP_SOURCE.test(`${workflow.folder}/`)) {
    return say("create.workflowPlace");
  }
  const name = workflow.name.trim();
  if (name === "") return say("create.noName");
  if (/[\n\r]/.test(name)) return say("create.workflowName");
  if (!isSlug(workflow.slug)) {
    return say("create.slug");
  }
  if (workflow.trigger.type === "http") {
    const { method, path, status } = workflow.trigger;
    if (!(NEW_ROUTE_METHODS as readonly string[]).includes(method)) {
      return say("create.method", { method, methods: NEW_ROUTE_METHODS.join(", ") });
    }
    if (status !== undefined && !(NEW_ROUTE_STATUSES as readonly number[]).includes(status)) {
      return say("create.status", { status, statuses: NEW_ROUTE_STATUSES.join(", ") });
    }
    return checkRoutePath(path);
  }
  if (workflow.trigger.type === "cron") return checkSchedule(workflow.trigger);
  if (
    APP_SOURCE.exec(workflow.trigger.event.path)?.[1] !==
    APP_SOURCE.exec(`${workflow.folder}/`)?.[1]
  ) {
    return say("create.eventElsewhere", { name: workflow.trigger.event.name });
  }
  return undefined;
}

/**
 * Why a schedule cannot be written: not five fields, or a zone that does not exist. What the
 * fields hold is for who reads cron expressions to say: this package has no reader of them.
 */
function checkSchedule({ schedule, timezone }: { schedule: string; timezone: string }) {
  // Five: a sixth field would be read as seconds, which the engine does not promise.
  if (schedule.trim().split(/\s+/).length !== 5) return say("create.schedule");
  try {
    Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    return say("create.timezone", { timezone });
  }
  return undefined;
}

/** The text of a new workflow: its settings, and a `run` with nothing in it yet. */
function workflowSource(workflow: NewWorkflow) {
  const { className, input } = namesOf(workflow.slug);
  const settings = [`slug: ${quoted(workflow.slug)}`, `name: ${quoted(workflow.name.trim())}`];
  const imports: string[] = [];
  const declarations: string[] = [];
  if (workflow.trigger.type === "http") {
    const { method, path } = workflow.trigger;
    imports.push(
      'import { z } from "zod";',
      "",
      `import { Workflow, type WorkflowRun } from ${quoted(DECORATOR)};`,
    );
    // Exported: the controller validates the request with it. A parameter of the path is a field
    // of it, an uuid when it names a row (`:id`, `:orderId`), as the keys of the tables are: a
    // malformed one is refused before the database. Its type is changed in the fields of the input.
    const fields = pathParametersOf(path).map((name) => `${name}: ${parameterZod(name)}`);
    declarations.push(
      `export const ${input} = z.object(${fields.length > 0 ? `{ ${fields.join(", ")} }` : "{}"});`,
      `type Input = z.output<typeof ${input}>;`,
    );
    settings.push(
      'trigger: { type: "http" }',
      `route: { method: ${quoted(method)}, path: ${quoted(path)} }`,
      `input: ${input}`,
    );
  } else if (workflow.trigger.type === "cron") {
    const { schedule, timezone } = workflow.trigger;
    imports.push(
      'import { z } from "zod";',
      "",
      `import { Workflow, type WorkflowRun } from ${quoted(DECORATOR)};`,
    );
    // Empty: a scheduled run is given nothing, and the engine refuses an input that wants a field.
    declarations.push(`const ${input} = z.object({});`, `type Input = z.output<typeof ${input}>;`);
    settings.push(
      `trigger: { type: "cron", schedule: ${quoted(schedule.trim())}, timezone: ${quoted(timezone)} }`,
      `input: ${input}`,
    );
  } else {
    const { variable, path } = workflow.trigger.event;
    const event = aliasOf(path)!;
    const own: [string, string][] = [
      [event, `import { ${variable} } from ${quoted(event)};`],
      [DECORATOR, `import { Workflow, type WorkflowRun } from ${quoted(DECORATOR)};`],
    ];
    imports.push(
      'import type { z } from "zod";',
      "",
      // In the order of their modules, as the other imports of the project.
      ...own.toSorted(([a], [b]) => a.localeCompare(b)).map(([, line]) => line),
    );
    declarations.push(`type Input = z.output<typeof ${variable}.schema>;`);
    settings.push(
      `trigger: { type: "event", event: ${variable}.name }`,
      `input: ${variable}.schema`,
    );
  }
  return [
    ...imports,
    "",
    ...declarations,
    "",
    "@Workflow({",
    ...settings.map((setting) => `  ${setting},`),
    "})",
    // `run` takes its input once a step reads it: an unused parameter fails the lint of the app.
    `export class ${className} implements WorkflowRun<Input> {`,
    "  async run() {}",
    "}",
    "",
  ].join("\n");
}

/** Where the module's own controller goes when it has none: `orders.module.ts` gives `orders.controller.ts`. */
export function ownController(modulePath: string, moduleClass: string | undefined) {
  const base = modulePath.replace(/\.module\.ts$/, "");
  const name = moduleClass?.replace(/Module$/, "") || pascal(base.slice(base.lastIndexOf("/") + 1));
  return { path: `${base}.controller.ts`, className: `${name}Controller` };
}

/**
 * The controllers a module lists whose file is known, its own first; its own, to create, when it
 * lists none. Where a route may be put (`controllerOf` picks the one a new workflow goes in).
 */
export function controllersOf(module: {
  path: string;
  text: string;
}): ControllerPlace[] | { refused: string } {
  try {
    const writer = new Writer(module.path, module.text);
    const read = moduleIn(writer);
    const imports = importsOf(writer.source);
    const own = ownController(module.path, read.className);
    const places = listOf(writer, read.settings.get("controllers"), "controllers").flatMap(
      (name): ControllerPlace[] => {
        const from = imports[name];
        const file = from === undefined ? undefined : resolveImport(module.path, from);
        return file === undefined ? [] : [{ path: `${file}.ts`, className: name, listed: true }];
      },
    );
    if (places.length === 0) return [{ ...own, listed: false }];
    return places.toSorted((a, b) => Number(b.path === own.path) - Number(a.path === own.path));
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/**
 * The file and the class of a new controller of `folder`, named `name`: `Refunds` in
 * `apps/api/src/orders` gives `refunds.controller.ts` and `RefundsController`. Nothing when the
 * name holds no letter.
 */
export function controllerPlaceOf(folder: string, name: string): ControllerPlace | undefined {
  const slug = slugOf(name);
  if (slug === "") return undefined;
  return {
    path: `${folder}/${slug}.controller.ts`,
    className: `${pascal(slug)}Controller`,
    listed: false,
  };
}

/**
 * A new, empty controller `place` for the routes of `module`, with the `prefix` its paths start
 * with, and the module as it is once it lists it: where a route goes when the module has no
 * controller to hold it, or another is wanted. The routes are added to it as to any controller.
 */
export function createController(
  module: { path: string; text: string },
  place: ControllerPlace,
  prefix: string,
): { moduleText: string; controller: WrittenFile } | { refused: string } {
  const alias = aliasOf(place.path);
  if (alias === undefined) return { refused: say("create.notInApplication", { path: place.path }) };
  try {
    const tag = /^apps\/[^/]+\/src\/(.+)\/[^/]+$/.exec(module.path)?.[1];
    const path = prefix.replaceAll(/^\/+|\/+$/g, "");
    const text = [
      `import { Controller } from ${quoted(NEST)};`,
      ...(tag === undefined ? [] : [`import { ApiTags } from "@nestjs/swagger";`]),
      "",
      ...(tag === undefined ? [] : [`@ApiTags(${quoted(tag)})`]),
      `@Controller(${path === "" ? "" : quoted(path)})`,
      `export class ${place.className} {}`,
      "",
    ].join("\n");
    let [moduleText] = edited(module.path, module.text, (writer) =>
      syncImports(writer, [], [place.className], alias),
    );
    [moduleText] = edited(module.path, moduleText, (writer) =>
      addToModule(writer, moduleIn(writer), "controllers", place.className),
    );
    return { moduleText, controller: { path: place.path, text, added: true } };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/**
 * The controller of a module that serves the route of a new workflow: the one named as the module
 * among those it lists, or its first; one to create when it lists none.
 */
export function controllerOf(module: {
  path: string;
  text: string;
}): ControllerPlace | { refused: string } {
  try {
    const writer = new Writer(module.path, module.text);
    const read = moduleIn(writer);
    const imports = importsOf(writer.source);
    const own = ownController(module.path, read.className);
    const listed = listOf(writer, read.settings.get("controllers"), "controllers").map((name) => {
      const from = imports[name];
      const file = from === undefined ? undefined : resolveImport(module.path, from);
      return { name, path: file === undefined ? undefined : `${file}.ts` };
    });
    const chosen = listed.find((controller) => controller.path === own.path) ?? listed[0];
    if (!chosen) return { ...own, listed: false };
    if (chosen.path === undefined) {
      return {
        refused: say("create.controllerNotImported", { name: chosen.name }),
      };
    }
    return { path: chosen.path, className: chosen.name, listed: true };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/** One level of indentation in a file: that of its first indented line, two spaces else. */
function unitOf(text: string) {
  const indent = /^([ \t]+)\S/m.exec(text)?.[1];
  return indent !== undefined && indent.length <= 8 ? indent : "  ";
}

/** The text of a new controller that serves the route of `workflow`. */
function controllerSource(
  place: ControllerPlace,
  modulePath: string,
  workflow: NewWorkflow,
  documented: boolean,
  keyed: boolean,
) {
  const tag = /^apps\/[^/]+\/src\/(.+)\/[^/]+$/.exec(modulePath)?.[1];
  const writer = new Writer(
    place.path,
    [
      ...(tag === undefined ? [] : [`@ApiTags(${quoted(tag)})`]),
      "@Controller()",
      `export class ${place.className} {`,
      "  constructor(@Inject(Workflows) private readonly workflows: Workflows) {}",
      "}",
      "",
    ].join("\n"),
  );
  routeIn(writer, place, workflow, documented, keyed);
  const text = applyChanges(writer.text, writer.changes);
  const swagger = [
    ...(tag === undefined ? [] : ["ApiTags"]),
    ...(documented ? ["ApiOperation"] : []),
  ];
  const imports = [
    `import { ${[...new Set(["Controller", "Inject", ...nestNames(workflow)])].toSorted().join(", ")} } from ${quoted(NEST)};`,
    ...(swagger.length === 0
      ? []
      : [`import { ${swagger.toSorted().join(", ")} } from "@nestjs/swagger";`]),
    'import { z } from "zod";',
    "",
    // The project's in the order of their modules.
    ...[
      [
        aliasOf(workflowPathOf(workflow))!,
        `${namesOf(workflow.slug).input}, ${namesOf(workflow.slug).className}`,
      ],
      [WORKFLOWS, "Workflows"],
      ...(documented ? [[DECORATOR, "operationOf"]] : []),
      ...(guardsRoute(workflow, keyed) ? [[KEY_GUARD, "ForKey"]] : []),
    ]
      .toSorted(([a], [b]) => a!.localeCompare(b!))
      .map(([from, names]) => `import { ${names} } from ${quoted(from!)};`),
  ];
  return `${imports.join("\n")}\n\n${text}`;
}

/** The path of the decorator of the workflows of an API, beside the folder of its app. */
export const decoratorPathOf = (folder: string) =>
  `${/^apps\/[^/]+\/src/.exec(folder)?.[0] ?? "apps/api/src"}/workflows/workflow.decorator.ts`;

/**
 * Whether the decorator of the workflows of a project serves `operationOf`, which a route reads
 * its name and its documentation from: a project generated before it does not.
 */
export const servesOperations = (decoratorText: string) =>
  /export\s+(?:function|const)\s+operationOf\b/.test(decoratorText);

/**
 * Whether the project's `api-key.guard.ts` serves `ForKey`, which protects a route with the key of
 * its API: a project generated before it does not.
 */
export const servesKey = (guardText: string) => /export\s+const\s+ForKey\b/.test(guardText);

/** The file of the workflow engine that says what a trigger may hold. */
export const ENGINE_REGISTRY_PATH = "packages/workflow/src/registry.ts";

/**
 * Whether the engine of the project starts workflows on a schedule (ADR 0077): one made before it
 * would refuse `schedule` at the type check, and needs an update of the code of the tool first.
 */
export const servesSchedules = (registryText: string) =>
  /\bschedule\?:\s*string/.test(registryText);

/** What a project's engine exports, as its entry file says it. */
export const ENGINE_INDEX_PATH = "packages/workflow/src/index.ts";

/** The names a text imports from the engine (`@repo/workflow`), `type` marks and aliases apart. */
const engineNamesOf = (text: string) =>
  new Set(
    [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@repo\/workflow["']/g)].flatMap(
      ([, names]) =>
        (names ?? "")
          .split(",")
          .map((name) =>
            name
              .trim()
              .replace(/^type\s+/, "")
              .split(/\s+as\s+/)[0]!
              .trim(),
          )
          .filter(Boolean),
    ),
  );

/**
 * The names an edit starts importing from the engine, which the engine of the project may not have:
 * one made before `lock` or `transaction` would write an import that fails the type check, and a
 * one-click fix must never write code that does not compile. Only the names `engineText` (its
 * entry file) does not mention are given.
 */
export function namesMissingFromEngine(before: string, after: string, engineText: string) {
  const had = engineNamesOf(before);
  return [...engineNamesOf(after)].filter(
    (name) => !had.has(name) && !new RegExp(`\\b${name}\\b`).test(engineText),
  );
}

/** The path of the guard of the key of an API, beside the folder of its app. */
export const guardPathOf = (folder: string) =>
  `${/^apps\/[^/]+\/src/.exec(folder)?.[0] ?? "apps/api/src"}/apps/api-key.guard.ts`;

/** The path of the guard of the signed-in users of an API: there once a route asked for one. */
export const userGuardPathOf = (folder: string) =>
  guardPathOf(folder).replace(/api-key\.guard\.ts$/, "user.guard.ts");

/** The path of the module that runs the workflows of an API. */
export const workflowsModulePathOf = (folder: string) =>
  decoratorPathOf(folder).replace(/workflow\.decorator\.ts$/, "workflows.module.ts");

/**
 * Whether the project's `workflows.module.ts` gives a workflow the caller of its route (ADR 0069):
 * one made before it needs an update of the code of the tool first.
 */
export const servesCaller = (moduleText: string) => /\bCallerOf\b/.test(moduleText);

/** Whether the route of `workflow` is written with `@ForKey()`. */
const guardsRoute = (workflow: NewWorkflow, keyed: boolean) =>
  keyed && workflow.trigger.type === "http" && workflow.trigger.access === "key";

/** The decorators of `@nestjs/common` a route of `workflow` needs. */
function nestNames(workflow: NewWorkflow) {
  if (workflow.trigger.type !== "http") return [];
  const { method, path } = workflow.trigger;
  return [
    method[0] + method.slice(1).toLowerCase(),
    WITH_BODY.has(method) ? "Body" : "Query",
    ...(pathParametersOf(path).length > 0 ? ["Param"] : []),
    ...(httpCodeOf(workflow.trigger) === undefined ? [] : ["HttpCode"]),
  ];
}

/** The code the route of `trigger` is written to answer: none when it is Nest's own. */
function httpCodeOf(trigger: NewTrigger) {
  if (trigger.type !== "http" || trigger.status === undefined) return undefined;
  return trigger.status === defaultStatusOf(trigger.method) ? undefined : trigger.status;
}

/**
 * The method of a controller that serves the route of a workflow, its decorators aside: what it
 * takes from the request, by the method and the path, and the run it asks of `Workflows`.
 */
export function handlerOf(
  route: {
    handler: string;
    className: string;
    input: string;
    method: NewRouteMethod;
    path: string;
    /** The field of the controller that holds `Workflows`. */
    field: string;
    /** What the signed-in user it gives to the workflow is called, on a route that asks for one. */
    caller?: string;
  },
  unit: string,
) {
  const { handler, className, input, method, path, field, caller } = route;
  const from = WITH_BODY.has(method) ? "Body" : "Query";
  const value = from === "Body" ? "body" : "query";
  const parameters = pathParametersOf(path);
  const taken = caller === undefined ? "" : `, @Caller() ${caller}: ${CALLER_TYPE}`;
  const given = caller === undefined ? "" : `, ${caller}`;
  if (parameters.length === 0) {
    return [
      `async ${handler}(@${from}({ schema: ${input} }) ${value}: z.output<typeof ${input}>${taken}) {`,
      `${unit}return this.${field}.run(${className}, ${value}${given});`,
      "}",
    ];
  }
  // The path gives its parameters, the body or the query the rest of the input: both are
  // derived from the input, so a field added to it later reaches the route without a change.
  // From its fields alone, as zod cuts no object that has a rule of its own (« Contrainte sur
  // l'ensemble »): the app would not start. `Workflows.run` checks the whole, rules included.
  const fields = `z.object(${input}.shape)`;
  const picked = `{ ${parameters.map((name) => `${name}: true`).join(", ")} }`;
  const names = parameters.map((name) => quoted(name)).join(" | ");
  const output = `z.output<typeof ${input}>`;
  return [
    `async ${handler}(`,
    `${unit}@Param({ schema: ${fields}.pick(${picked}) }) params: Pick<${output}, ${names}>,`,
    `${unit}@${from}({ schema: ${fields}.omit(${picked}) }) ${value}: Omit<${output}, ${names}>${taken},`,
    ") {",
    `${unit}return this.${field}.run(${className}, { ...${value}, ...params }${given});`,
    "}",
  ];
}

/**
 * The route of `workflow` at the end of the class of a controller, which receives `Workflows` in
 * its constructor, one made when it has none: whether it was made. Its imports are not written:
 * the caller writes them.
 */
function routeIn(
  writer: Writer,
  place: ControllerPlace,
  workflow: NewWorkflow,
  documented: boolean,
  keyed: boolean,
  again = false,
): boolean {
  if (workflow.trigger.type !== "http") return false;
  const { method, path } = workflow.trigger;
  const { className, input, method: first } = namesOf(workflow.slug);
  let handler = first;
  const controller = classes(writer.source).find((declared) => declared.name === place.className);
  const body = controller?.body;
  if (!body) return refuse(say("create.noClassIn", { path: place.path, name: place.className }));
  const members = children(body);
  const nameOf = (member: SyntaxNode) => {
    const name = member.getChild("PropertyDefinition");
    return name ? writer.source.of(name) : undefined;
  };
  // A second route to a workflow that exists takes a name of its own: `checkout2`.
  if (again) {
    for (let count = 2; members.some((member) => nameOf(member) === handler); count += 1) {
      handler = `${first}${count}`;
    }
  }
  if (members.some((member) => nameOf(member) === handler)) {
    refuse(say("create.controllerMethod", { name: place.className, method: handler }));
  }
  const unit = unitOf(writer.text);
  // `Workflows` as the constructor receives it: `this.workflows`.
  const constructor = members.find((member) => nameOf(member) === "constructor");
  let field = "workflows";
  const made = `${unit}constructor(@Inject(Workflows) private readonly workflows: Workflows) {}`;
  if (constructor) {
    const typed = constructor
      .getChild("ParamList")
      ?.getChildren("VariableDefinition")
      .find((name) => {
        const type = name.nextSibling;
        return (
          type?.name === "TypeAnnotation" &&
          writer.source.of(type).replace(/^:\s*/, "") === "Workflows"
        );
      });
    if (!typed) {
      refuse(say("create.controllerConstructor", { name: place.className }));
    }
    field = writer.source.of(typed);
  } else if (members.length > 0) {
    // First in the class, as Nest writes it.
    const open = body.firstChild!;
    writer.change(open.to, open.to, `\n${made}\n`);
  }
  const code = httpCodeOf(workflow.trigger);
  const decorators = [
    // Its name and its documentation, read in the decorator of the workflow when the app starts:
    // what the editor writes there reaches the OpenAPI of the route.
    ...(documented ? [`@ApiOperation(operationOf(${className}))`] : []),
    `@${method[0]}${method.slice(1).toLowerCase()}(${quoted(path)})`,
    ...(code === undefined ? [] : [`@HttpCode(${code})`]),
    ...(guardsRoute(workflow, keyed) ? ["@ForKey()"] : []),
  ];
  let route = [
    ...decorators,
    ...handlerOf({ handler, className, input, method, path, field }, unit),
  ];
  route = route.map((line) => `${unit}${line}`);
  // After the last member, a blank line between; in an empty class, after the constructor made.
  const close = body.lastChild!;
  const at = writer.text.slice(0, close.from).trimEnd().length;
  const lines = members.length > 0 ? ["", "", ...route] : ["", made, "", ...route];
  writer.change(at, close.from, `${lines.join("\n")}\n`);
  return !constructor;
}

/** The files of a new workflow whose route asks for a signed-in user, and gives it to it. */
function askingForUser(
  [own, module, controller]: WrittenFile[],
  className: string,
  roles: readonly string[],
): Creation {
  const [text] = edited(own!.path, own!.text, (writer) => takeCaller(writer, className, true));
  const guarded = withRouteAccess(controller!, className, "user");
  if ("refused" in guarded) return guarded;
  const kept = withRouteRoles({ ...controller!, ...guarded }, className, roles);
  if ("refused" in kept) return kept;
  return { files: [{ ...own!, text }, module!, { ...controller!, ...kept }] };
}

/**
 * The route of an HTTP `workflow`, added to the controller that serves its module, one made and
 * listed when the module has none: that controller, and the module as it then is.
 */
export function addRoute(
  workflow: NewWorkflow,
  module: { path: string; text: string },
  controller: (ControllerPlace & { text: string | undefined }) | undefined,
  { documented, keyed, again = false }: { documented: boolean; keyed: boolean; again?: boolean },
): { moduleText: string; controller: WrittenFile } | { refused: string } {
  // Read again from the workflow: what follows takes an HTTP trigger only.
  if (workflow.trigger.type !== "http") return { refused: say("create.noController") };
  const own = aliasOf(workflowPathOf(workflow))!;
  const { className, input } = namesOf(workflow.slug);
  let moduleText = module.text;
  if (!controller) return { refused: say("create.noController") };
  if (controller.listed && controller.text === undefined) {
    return {
      refused: say("create.controllerMissing", {
        name: controller.className,
        path: controller.path,
      }),
    };
  }
  if (!controller.listed && controller.text !== undefined) {
    return {
      refused: say("create.controllerUnlisted", { path: controller.path }),
    };
  }
  if (controller.text === undefined) {
    const alias = aliasOf(controller.path);
    if (alias === undefined) {
      return { refused: say("create.notInApplication", { path: controller.path }) };
    }
    [moduleText] = edited(module.path, moduleText, (writer) =>
      syncImports(writer, [], [controller.className], alias),
    );
    [moduleText] = edited(module.path, moduleText, (writer) =>
      addToModule(writer, moduleIn(writer), "controllers", controller.className),
    );
    return {
      moduleText,
      controller: {
        path: controller.path,
        text: controllerSource(controller, module.path, workflow, documented, keyed),
        added: true,
      },
    };
  } else {
    const at = controller.path;
    let [text, constructed] = edited(at, controller.text, (writer) =>
      routeIn(writer, controller, workflow, documented, keyed, again),
    );
    const needs: [string[], string][] = [
      [[...nestNames(workflow), ...(constructed ? ["Inject"] : [])], NEST],
      [[className, input], own],
      [constructed ? ["Workflows"] : [], WORKFLOWS],
      [documented ? ["ApiOperation"] : [], "@nestjs/swagger"],
      [documented ? ["operationOf"] : [], DECORATOR],
      [guardsRoute(workflow, keyed) ? ["ForKey"] : [], KEY_GUARD],
    ];
    for (const [names, from] of needs) {
      [text] = edited(at, text, (writer) => syncImports(writer, [], names, from));
    }
    // A type is enough to read `z.output`: `import type { z }` does, unless the route has
    // parameters, and makes its schemas with `z`.
    const asValue = pathParametersOf(workflow.trigger.path).length > 0;
    [text] = edited(at, text, (writer) => {
      if (asValue) ensureValue(writer, "z", "zod");
      else if (!imported(writer, "zod").includes("z")) syncImports(writer, [], ["z"], "zod");
    });
    return { moduleText, controller: { path: at, text, added: false } };
  }
}

/**
 * A route that runs a workflow that already exists, in `controller` as {@link addRoute} writes a
 * new workflow's: the workflow is read from its file name (`<folder>/<slug>.workflow.ts`, as the
 * tool writes it). The workflow keeps its own trigger: a second route runs it too, the first stays.
 */
export function routeToWorkflow(
  workflow: { path: string; method: NewRouteMethod; route: string; summary?: string } & Pick<
    Extract<NewTrigger, { type: "http" }>,
    "status" | "access"
  >,
  module: { path: string; text: string },
  controller: (ControllerPlace & { text: string | undefined }) | undefined,
  options: { documented: boolean; keyed: boolean },
): { moduleText: string; controller: WrittenFile } | { refused: string } {
  const named = /^(.*)\/([^/]+)\.workflow\.ts$/.exec(workflow.path);
  if (!named) return { refused: say("create.notInApplication", { path: workflow.path }) };
  const { method, route, status, access, summary } = workflow;
  const made = addRoute(
    {
      folder: named[1]!,
      slug: named[2]!,
      name: named[2]!,
      trigger: {
        type: "http",
        method,
        path: route,
        ...(status === undefined ? {} : { status }),
        ...(access === undefined ? {} : { access }),
      },
    },
    module,
    controller,
    { ...options, again: true },
  );
  const said = summary?.trim();
  if ("refused" in made || !said) return made;
  // The summary of this route alone: the workflow's own documentation stays for the others. The
  // route just written is the last of its class.
  const { className } = namesOf(named[2]!);
  const text = made.controller.text;
  const documented = `@ApiOperation(operationOf(${className}))`;
  const at = text.lastIndexOf(documented);
  if (at >= 0) {
    const own = `@ApiOperation({ ...operationOf(${className}), summary: ${quoted(said)} })`;
    return {
      ...made,
      controller: {
        ...made.controller,
        text: text.slice(0, at) + own + text.slice(at + documented.length),
      },
    };
  }
  const verb = `@${method[0]}${method.slice(1).toLowerCase()}(`;
  const lastRoute = text.lastIndexOf(verb);
  if (lastRoute < 0) return made;
  const lineStart = text.lastIndexOf("\n", lastRoute) + 1;
  const indent = text.slice(lineStart, lastRoute);
  let [withSummary] = [
    `${text.slice(0, lineStart)}${indent}@ApiOperation({ summary: ${quoted(said)} })\n${text.slice(lineStart)}`,
  ];
  [withSummary] = edited(made.controller.path, withSummary, (writer) =>
    syncImports(writer, [], ["ApiOperation"], "@nestjs/swagger"),
  );
  return { ...made, controller: { ...made.controller, text: withSummary } };
}

/**
 * Writes a new workflow: its file, its class in the providers of `module`, and, for an HTTP
 * trigger, its route in `controller` (as {@link controllerOf} chose it, with its text, none when
 * the file does not exist). The files are not formatted: the API formats what it saves.
 * `documented`: the project's `workflow.decorator.ts` serves `operationOf` (see
 * {@link servesOperations}), and the route reads its name and documentation there; a project made
 * before it gets none, as before, rather than an import that does not exist. `keyed`: the project
 * serves `ForKey` (see {@link servesKey}), which a route of `access: "key"` is written with.
 * `scheduled`: its engine starts workflows on a schedule (see {@link servesSchedules}), without
 * which a `cron` trigger is refused.
 * `users`: it has the guard of the signed-in users ({@link userGuardPathOf}), without which a
 * route of `access: "user"` is refused.
 */
export function createWorkflow(
  workflow: NewWorkflow,
  module: { path: string; text: string },
  controller?: ControllerPlace & { text: string | undefined },
  {
    documented = false,
    keyed = false,
    scheduled = false,
    users = false,
  }: { documented?: boolean; keyed?: boolean; scheduled?: boolean; users?: boolean } = {},
): Creation {
  const refusal = checkNewWorkflow(workflow);
  if (refusal) return { refused: refusal };
  if (workflow.trigger.type === "cron" && !scheduled) {
    return { refused: say("create.noSchedules") };
  }
  const forUser = workflow.trigger.type === "http" && workflow.trigger.access === "user";
  const roles = (workflow.trigger.type === "http" && workflow.trigger.roles) || [];
  if (forUser && !users) return { refused: say("create.noUsers") };
  try {
    const path = workflowPathOf(workflow);
    const own = aliasOf(path)!;
    const { className } = namesOf(workflow.slug);
    const files: WrittenFile[] = [{ path, text: workflowSource(workflow), added: true }];

    // The module: what it imports, then what it lists.
    let [moduleText] = edited(module.path, module.text, (writer) => {
      moduleIn(writer);
      syncImports(writer, [], [className], own);
    });
    [moduleText] = edited(module.path, moduleText, (writer) =>
      addToModule(writer, moduleIn(writer), "providers", className),
    );

    if (workflow.trigger.type === "http") {
      const served = addRoute(workflow, { path: module.path, text: moduleText }, controller, {
        documented,
        keyed,
      });
      if ("refused" in served) return served;
      moduleText = served.moduleText;
      files.push(served.controller);
    }
    files.splice(1, 0, { path: module.path, text: moduleText, added: false });
    return forUser ? askingForUser(files, className, roles) : { files };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}
