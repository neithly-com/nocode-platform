import { callerless } from "./caller-checks";
import { KEPT_VERSION } from "./keep-version";
import { columnsGoneForOldVersions } from "./old-versions";
import { turnProblems } from "./one-at-a-time";
import type { PermissionUse } from "./permission-uses";
import { PERMISSIONS_PATH, permissionsProblems, type RoleAsked } from "./permissions-problems";
import { placeOf, placesOf, withoutExtension } from "./places";
import { EXTENSIONS_FILE, readFile } from "./read-file";
import { type KnownElement, resolveWorkflow } from "./resolve";
import { rolesOf, ROLES_PATH } from "./roles";
import { routeRolesOf } from "./route-access";
import { capturedRoutes, unservedRoutes } from "./routes";
import { said, type Said } from "./say";
import type {
  IndexedElement,
  IndexedEvent,
  IndexedFile,
  IndexedFunction,
  IndexedWorkflow,
  NodeCall,
  Problem,
  ProjectIndex,
} from "./types";

export { resolveImport } from "./places";

const appOf = (path: string) => /^apps\/([^/]+)\//.exec(path)?.[1];

function duplicates<T>(items: T[], keyOf: (item: T) => string | undefined) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key !== undefined) groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups].filter(([, group]) => group.length > 1);
}

const nameOfFile = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Reads a whole branch: each element file and module, then what only the project can say. */
export function indexProject(files: { path: string; text: string }[]): ProjectIndex {
  const index = combine(files.map((file) => readFile(file.path, file.text)));
  // The rules of the Permissions extension (ADR 0092), when the project has them: the roles its
  // routes ask for are judged against them.
  const rules = files.find((file) => file.path === PERMISSIONS_PATH);
  if (!rules) return index;
  const asked: RoleAsked[] = [];
  for (const file of files) {
    for (const route of readFile(file.path, file.text).routes ?? []) {
      if (route.access !== "user" || route.runs === undefined) continue;
      const roles = routeRolesOf(file, route.runs);
      if (roles && roles.length > 0) {
        asked.push({ path: file.path, route: `${route.method} ${route.route}`, roles });
      }
    }
  }
  const codeRoles = rolesOf(files.find((file) => file.path === ROLES_PATH)?.text ?? "");
  index.problems.push(
    ...permissionsProblems({
      file: rules.text,
      asked,
      codeRoles,
      scopeInstalled: scopeInstalledIn(files),
    }),
  );
  return index;
}

/**
 * Whether Scope is installed, from the list of the extensions the tool wrote for each application
 * (`src/extensions.ts`): the lock is the truth, not a file of Scope. Undefined when no list was read.
 */
function scopeInstalledIn(files: { path: string; text: string }[]): boolean | undefined {
  const lists = files.filter((file) => EXTENSIONS_FILE.test(file.path));
  if (lists.length === 0) return undefined;
  return lists.some((file) => file.text.includes('slug: "neithly-com--scope"'));
}

/** What the decorator of a workflow says it does, against what its code does. */
export interface DeclarationGap {
  problem: Problem;
  /** The event its decorator lacks, and the list it goes in. */
  missing?: { field: "emits" | "waits"; event: string };
}

/**
 * The gaps between what a workflow's decorator declares and what its code emits and waits for:
 * the console draws its events from the decorator. The workflow is one resolved in its project,
 * its events named.
 */
export function declarationGaps(workflow: IndexedWorkflow): DeclarationGap[] {
  const name = workflow.slug ?? nameOfFile(workflow.path);
  const problemOf = (code: string, words: Said): Problem => ({
    severity: "warning",
    code,
    ...words,
    path: workflow.path,
    at: workflow.at,
  });
  return (["emits", "waits"] as const).flatMap((field): DeclarationGap[] => {
    const declared = workflow.declared[field];
    const done = workflow[field];
    return [
      ...declared
        .filter((event) => !done.includes(event))
        .map((event) => ({
          problem: problemOf(
            `declared-${field}-unused`,
            said(`problem.declaredUnused.${field}`, { name, event }),
          ),
        })),
      // A list written in part in code may declare it there.
      ...(workflow.declared.inCode?.includes(field) ? [] : done)
        .filter((event) => !declared.includes(event))
        .map((event) => ({
          problem: problemOf(
            `undeclared-${field}`,
            said(`problem.undeclared.${field}`, { name, event }),
          ),
          missing: { field, event },
        })),
    ];
  });
}

/**
 * What a block is told of the steps whose code is in another file, as `checks.ts` tells it of those
 * written in the workflow: an HTTP call or `attempts` in a function, an HTTP call in a node.
 */
function blockProblems(workflow: IndexedWorkflow, elements: readonly IndexedElement[]) {
  const callsService = (call: NodeCall, path: string) =>
    elements.some(
      (element) =>
        element.kind === "node" &&
        element.http === true &&
        ((element.extension === call.extension && element.slug === call.node) ||
          element.calledAs?.some(
            (each) =>
              each.app === appOf(path) &&
              each.object === call.calls?.object &&
              each.function === call.calls?.function,
          )),
    );
  return (workflow.blockCalls ?? []).flatMap((call): Problem[] => {
    const problem = (code: string, key: "problem.httpInBlock" | "problem.attemptsInBlock") => ({
      severity: "warning" as const,
      code,
      ...said(key, { step: call.step }),
      path: workflow.path,
      at: call.at,
    });
    const place = call.function && placeOf(workflow.path, call.function.reference);
    const owner = elements.find(
      (element): element is IndexedFunction =>
        element.kind === "function" && place !== undefined && placeOfElement(element) === place,
    );
    const step = owner?.steps.find(({ method }) => method === call.function?.method);
    const http = call.node
      ? callsService(call.node, workflow.path)
      : step?.http === true || step?.nodes?.some((node) => callsService(node, owner!.path));
    return [
      ...(http ? [problem("http-in-transaction", "problem.httpInBlock")] : []),
      ...(step?.retried ? [problem("attempts-in-transaction", "problem.attemptsInBlock")] : []),
    ];
  });
}

/**
 * A transaction of a route that calls a method of a service which calls over HTTP in its own code
 * (`httpMethods`): the same warning as for a call written in the route. A call the index cannot
 * follow (a method that calls another, a class it does not read) says nothing.
 */
function serviceProblems(read: readonly IndexedFile[]): Problem[] {
  const http = new Map(
    read.flatMap((file) => file.httpMethods ?? []).map((each) => [each.place, each.methods]),
  );
  return read.flatMap((file) =>
    (file.serviceCalls ?? []).flatMap((call): Problem[] =>
      http.get(placeOf(file.path, call.reference))?.includes(call.method)
        ? [
            {
              severity: "warning",
              code: "http-in-transaction",
              ...said("problem.httpInBlock", {
                step: `${call.step}: ${call.reference.local}.${call.method}`,
              }),
              path: file.path,
              at: call.at,
            },
          ]
        : [],
    ),
  );
}

/** The files of elements that clash, as a sentence lists them. */
const filesOf = (group: readonly { path: string }[]) =>
  group.map((each) => nameOfFile(each.path)).join(", ");

/** Puts files read one by one together (the branch's, with the drafts read again over them). */
export function combine(read: IndexedFile[]): ProjectIndex {
  // Copies: a trigger gets the name of its event here, and the files read stay as they were.
  const found = read.flatMap((file) => file.elements);
  // The modules whose providers list each class, by its place: a workflow can inject what a
  // module that provides it provides too.
  const modulesOf = new Map<string, string[]>();
  for (const file of read) {
    for (const module of file.modules) {
      for (const provider of module.providers) {
        const place = placeOf(file.path, provider);
        const listed = modulesOf.get(place) ?? [];
        if (!listed.includes(file.path)) modulesOf.set(place, [...listed, file.path]);
      }
    }
  }
  const providing = (element: { path: string; declaredAs?: string }) => {
    const modules = element.declaredAs
      ? modulesOf.get(`${withoutExtension(element.path)}#${element.declaredAs}`)
      : undefined;
    return modules ? { modules } : {};
  };
  // What only the project knows in an outline: events given by their definition, function slugs.
  const nodeFunctions = read.flatMap((file) => file.nodeFunctions ?? []);
  const eventConstants = read.flatMap((file) => file.eventConstants ?? []);
  const known = found.map((element) => {
    if (element.kind === "event" && element.extension !== undefined) {
      const constants = eventConstants
        .filter((each) => each.event === element.name)
        .map(({ app, constant }) => ({ app, name: constant }));
      return constants.length > 0 ? { ...element, constants } : element;
    }
    if (element.kind !== "node") return element;
    const calledAs = nodeFunctions
      .filter((each) => each.extension === element.extension && each.node === element.slug)
      .map(({ app, object, function: name }) => ({ app, object, function: name }));
    return calledAs.length > 0 ? { ...element, calledAs } : element;
  });
  const elements = known.map((element) => {
    if (element.kind === "function") return { ...element, ...providing(element) };
    if (element.kind !== "workflow") return element;
    const resolved = resolveWorkflow(element, known);
    return { ...resolved, trigger: { ...resolved.trigger }, ...providing(element) };
  });
  const problems: Problem[] = read.flatMap((file) => file.problems);
  const workflows = elements.filter(
    (element): element is IndexedWorkflow => element.kind === "workflow",
  );
  // Who may call the route of each HTTP workflow: the controller that runs its class says it.
  const accessOfClass = new Map(
    read.flatMap((file) =>
      (file.routes ?? []).flatMap((route) =>
        route.runs === undefined ? [] : [[route.runs, route.access] as const],
      ),
    ),
  );
  for (const workflow of workflows) {
    const access = workflow.declaredAs ? accessOfClass.get(workflow.declaredAs) : undefined;
    if (workflow.trigger.type === "http" && access !== undefined) workflow.access = access;
  }
  const events = elements.filter((element): element is IndexedEvent => element.kind === "event");

  // Triggers: `orderCreatedEvent.name` becomes the name of that event.
  const eventsByPlace = new Map(
    events.flatMap((event) => placesOf(event).map((place) => [place, event] as const)),
  );
  for (const workflow of workflows) {
    const { trigger } = workflow;
    if (trigger.type !== "event" || trigger.event !== undefined || !trigger.reference) continue;
    const event = eventsByPlace.get(placeOf(workflow.path, trigger.reference));
    if (event?.name) {
      trigger.event = event.name;
    } else {
      problems.push({
        severity: "warning",
        code: "trigger-event-unknown",
        ...said("problem.triggerUnknown", {
          name: workflow.slug ?? nameOfFile(workflow.path),
          event: trigger.reference.local,
        }),
        path: workflow.path,
        at: workflow.at,
      });
    }
  }

  // The same identity twice.
  for (const [key, group] of duplicates(workflows, (workflow) =>
    workflow.slug === undefined ? undefined : `${workflow.slug}@${workflow.version}`,
  )) {
    const [slug, version] = key.split("@");
    for (const workflow of group) {
      problems.push({
        severity: "error",
        code: "duplicate-workflow",
        ...said("problem.twoWorkflows", { slug: slug!, version: version!, files: filesOf(group) }),
        path: workflow.path,
        at: workflow.at,
      });
    }
  }
  for (const [name, group] of duplicates(events, (event) => event.name)) {
    for (const event of group) {
      problems.push({
        severity: "error",
        code: "duplicate-event",
        ...said("problem.twoEvents", { name, files: filesOf(group) }),
        path: event.path,
        at: event.at,
      });
    }
  }
  for (const [name, group] of duplicates(
    elements.filter((element) => element.kind === "table"),
    (table) => table.name,
  )) {
    for (const table of group) {
      problems.push({
        severity: "error",
        code: "duplicate-table",
        ...said("problem.twoTables", { name, files: filesOf(group) }),
        path: table.path,
        at: table.at,
      });
    }
  }

  // A workflow class that no module of its application registers never runs.
  for (const workflow of workflows) {
    if (!workflow.declaredAs || appOf(workflow.path) === undefined) continue;
    if (!workflow.modules) {
      problems.push({
        severity: "warning",
        code: "workflow-in-no-module",
        ...said("problem.inNoModule", { class: workflow.declaredAs }),
        path: workflow.path,
        at: workflow.at,
      });
    }
  }

  problems.push(...workflows.flatMap(declarationGaps).map((gap) => gap.problem));

  // An old version starts no run.
  problems.push(
    ...workflows
      .filter((workflow) => !KEPT_VERSION.test(workflow.path))
      .flatMap((workflow) => turnProblems(workflow, elements)),
  );

  problems.push(...workflows.flatMap((workflow) => blockProblems(workflow, elements)));
  problems.push(...serviceProblems(read));
  problems.push(...callerless(workflows));
  problems.push(...columnsGoneForOldVersions(elements));
  const routes = read.flatMap((file) => file.routes ?? []);
  problems.push(...capturedRoutes(routes));
  // An old version starts no run, and keeps the route it had.
  // An application with a path written as code may serve a route under it: it is not judged.
  const unjudged = new Set(read.flatMap((file) => (file.unreadRoute ? [appOf(file.path)] : [])));
  problems.push(
    ...unservedRoutes(
      workflows.filter(
        (workflow) => !KEPT_VERSION.test(workflow.path) && !unjudged.has(appOf(workflow.path)),
      ),
      routes,
    ),
  );
  return { elements, problems, permissionUses: read.flatMap((file) => file.permissionUses ?? []) };
}

/**
 * The permissions the code asks for, with the drafts over them: the files a draft changes or
 * deletes give way to what each draft says. The answer of a tool older than this field has none
 * (the console and the desktop application may talk to one): no uses, not an error.
 */
export function usesWithDrafts(
  uses: readonly PermissionUse[] = [],
  drafts: readonly IndexedFile[],
  deleted: readonly string[] = [],
): PermissionUse[] {
  const touched = new Set([...drafts.map((file) => file.path), ...deleted]);
  return [
    ...uses.filter((use) => !touched.has(use.path)),
    ...drafts.flatMap((file) => file.permissionUses ?? []),
  ];
}

/** Where a class or a constant of an element stands, as `path-without-extension#name`. */
const placeOfElement = (element: { path: string; declaredAs?: string }) =>
  element.declaredAs === undefined
    ? undefined
    : `${withoutExtension(element.path)}#${element.declaredAs}`;

/**
 * The elements of a branch with its drafts over them (V3-ajouter-etape): those of the files the
 * drafts change or delete give way to what each draft declares, and a module a draft changes
 * provides what its draft lists. What a creation saves as drafts (a table, an event, a function and
 * its module) is known at once, before its commit. The problems between files stay as the branch
 * had them, and a workflow of the branch keeps the name of its trigger's event.
 */
export function withDrafts<Element extends KnownElement & { modules?: string[] }>(
  elements: readonly Element[],
  /** Each draft of an element file, a module or a list of extensions, read. */
  drafts: readonly IndexedFile[],
  /** The files drafts delete. */
  deleted: readonly string[] = [],
): (Element | IndexedElement)[] {
  const touched = new Set([...drafts.map((file) => file.path), ...deleted]);
  if (touched.size === 0) return [...elements];
  // The modules that provided a class on the branch: its file read again from its draft keeps
  // those no draft changes.
  const before = new Map<string, string[]>();
  for (const element of elements) {
    const place = placeOfElement(element);
    if (place !== undefined && touched.has(element.path) && element.modules) {
      before.set(place, element.modules);
    }
  }
  // What the modules the drafts change provide, by place.
  const provided = new Map<string, string[]>();
  for (const file of drafts) {
    for (const module of file.modules) {
      for (const provider of module.providers) {
        const place = placeOf(file.path, provider);
        const listed = provided.get(place) ?? [];
        if (!listed.includes(file.path)) provided.set(place, [...listed, file.path]);
      }
    }
  }
  const modulesOf = (element: { path: string; declaredAs?: string; modules?: string[] }) => {
    const place = placeOfElement(element);
    const own = touched.has(element.path)
      ? place === undefined
        ? undefined
        : before.get(place)
      : element.modules;
    const modules = [
      ...(own ?? []).filter((module) => !touched.has(module)),
      ...(place === undefined ? [] : (provided.get(place) ?? [])),
    ];
    return modules.length > 0 ? { modules } : {};
  };
  // A node read again from its draft is called as on the branch: another file says it.
  const calledAs = new Map(elements.map((element) => [element.path, element.calledAs]));
  // An event of an extension has a constant in each application that has it: as the draft of its
  // list says, which adding the extension writes, or else as on the branch.
  const onBranch = new Map(elements.map((element) => [element.path, element.constants]));
  const written = drafts.flatMap((file) => file.eventConstants ?? []);
  const withConstants = <Known extends KnownElement>(element: Known): Known => {
    if (element.kind !== "event" || element.extension === undefined) return element;
    const { constants: _was, ...rest } = element;
    const constants = [
      ...(onBranch.get(element.path) ?? []).filter(
        ({ app }) => !touched.has(`apps/${app}/src/extensions.ts`),
      ),
      ...written
        .filter((each) => each.event === element.name)
        .map(({ app, constant }) => ({ app, name: constant })),
    ];
    return (constants.length > 0 ? { ...rest, constants } : rest) as Known;
  };
  const kept = elements.filter((element) => !touched.has(element.path)).map(withConstants);
  const read = drafts
    .flatMap((file) => file.elements)
    .map((element) => {
      if (element.kind === "event") return withConstants(element);
      const names = element.kind === "node" ? calledAs.get(element.path) : undefined;
      return names ? { ...element, calledAs: [...names] } : element;
    });
  const found: readonly KnownElement[] = [...kept, ...read];
  const events = new Map(
    found.flatMap((element) => {
      return element.kind === "event"
        ? placesOf(element).map((place) => [place, element.name] as const)
        : [];
    }),
  );
  return [
    ...kept.map((element) => {
      if (element.kind !== "function" && element.kind !== "workflow") return element;
      const { modules: _was, ...rest } = element;
      return { ...rest, ...modulesOf(element) } as Element;
    }),
    ...read.map((element): IndexedElement => {
      if (element.kind === "function") {
        const { modules: _was, ...rest } = element;
        return { ...rest, ...modulesOf(element) };
      }
      if (element.kind !== "workflow") return element;
      const { modules: _was, ...resolved } = resolveWorkflow(element, found);
      const { trigger } = resolved;
      const event =
        trigger.type === "event" && trigger.event === undefined && trigger.reference
          ? events.get(placeOf(element.path, trigger.reference))
          : undefined;
      return {
        ...resolved,
        trigger:
          trigger.type === "event" && event !== undefined ? { ...trigger, event } : { ...trigger },
        ...modulesOf(element),
      };
    }),
  ];
}
