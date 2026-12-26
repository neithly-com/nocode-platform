import type { SyntaxNode } from "@lezer/common";

import { callsHttp } from "./checks";
import { databaseFieldOf } from "./database";
import { classInfoOf } from "./read-file";
import { said } from "./say";
import { argumentsOf, findAll, importedBy, type Source } from "./syntax";
import type { IndexedWorkflow, Problem, Reference, ServiceCall } from "./types";
import { calleeOf, functionParts, pathOf, thisMember } from "./workflow";

// What the types do not catch of the signed-in users (ADR 0069): a workflow that would run without
// its caller, and code that writes who people are and their role.

/** The table of the signed-in users, as `@repo/db` exports it. */
const USERS_TABLE = "authUsersTable";
const WRITES = new Set(["insert", "update", "delete"]);
/** The controller the tool adds with the signed-in users (the `users` piece). */
const TOOL_FILES = /(^|\/)admin\/data\/people\.controller\.ts$/;

/** The names a file gives the table of the users: `import { authUsersTable as users }` too. */
function usersNames(source: Source) {
  const names = new Set([USERS_TABLE]);
  for (const declaration of source.top.getChildren("ImportDeclaration")) {
    for (const local of importedBy(declaration)) {
      const imported = local.prevSibling?.prevSibling;
      if (local.prevSibling?.name === "as" && imported && source.of(imported) === USERS_TABLE) {
        names.add(source.of(local));
      }
    }
  }
  return names;
}

/**
 * The writes of a file in the table of the users: only the code of the tool makes a row of it, and
 * only the action of the console gives a role. A safety net: raw SQL is not read.
 */
export function usersWritten(path: string, source: Source): Problem[] {
  if (!source.text.includes(USERS_TABLE)) return [];
  // The file the tool writes with the signed-in users (« Modify access » of the console) is the
  // one action allowed to give a role: flagging it left an error nobody could fix (D1, campaign 3).
  if (TOOL_FILES.test(path)) return [];
  const names = usersNames(source);
  return findAll(source.top, (node) => {
    if (node.name !== "CallExpression") return false;
    const method = calleeOf(node)?.lastChild;
    const table = source.path(argumentsOf(node)[0])?.at(-1);
    return (
      method?.name === "PropertyName" &&
      WRITES.has(source.of(method)) &&
      table !== undefined &&
      names.has(table)
    );
  }).map((call) => ({
    severity: "error",
    code: "users-written",
    ...said("problem.usersWritten"),
    path,
    at: source.at(call),
  }));
}

/** The workflows that take their caller and that something other than their route starts. */
export function callerless(workflows: readonly IndexedWorkflow[]): Problem[] {
  return workflows
    .filter((workflow) => workflow.takesCaller)
    .flatMap((workflow): Problem[] => {
      const name = workflow.slug ?? workflow.path.slice(workflow.path.lastIndexOf("/") + 1);
      const problem = { severity: "error", code: "caller-without-route" } as const;
      const launched = workflows
        .filter(({ launches }) => workflow.slug !== undefined && launches?.includes(workflow.slug))
        .map((launcher) => ({
          ...problem,
          ...said("problem.callerLaunched", { name }),
          path: launcher.path,
          at: launcher.at,
        }));
      // A manual one may have a route written by hand, which gives it the caller.
      const { type } = workflow.trigger;
      if (type === "http" || type === "manual") return launched;
      return [
        {
          ...problem,
          ...said("problem.callerNoRoute", { name }),
          path: workflow.path,
          at: workflow.at,
        },
        ...launched,
      ];
    });
}

/** A `this.db.transaction(async (tx) => …)` of a route: its call, its function and its route's name. */
interface RouteTransaction {
  call: SyntaxNode;
  body: SyntaxNode;
  route: string;
  fields: ReadonlyMap<string, Reference>;
}

/** The transactions of the database of the class: another `transaction` (a cache, a service) is not its own. */
function routeTransactionsIn(source: Source, imports: Record<string, string>): RouteTransaction[] {
  const found: RouteTransaction[] = [];
  for (const call of findAll(source.top, (node) => node.name === "CallExpression")) {
    const callee = calleeOf(call);
    if (callee?.name !== "MemberExpression" || callee.lastChild?.name !== "PropertyName") continue;
    if (source.of(callee.lastChild) !== "transaction") continue;
    const field = thisMember(callee.firstChild, source);
    let body: SyntaxNode | null = call.parent;
    while (body && body.name !== "ClassBody") body = body.parent;
    if (field === undefined || !body) continue;
    const { fields } = classInfoOf(body, source, imports);
    if (databaseFieldOf(fields) !== field) continue;
    const fn = functionParts(argumentsOf(call)[0], source);
    if (!fn) continue;
    const method = findAll(source.top, (node) => node.name === "MethodDeclaration").find(
      (candidate) => candidate.from <= call.from && call.to <= candidate.to,
    );
    const name = method?.getChild("PropertyDefinition");
    found.push({ call, body: fn.body, route: name ? source.of(name) : "route", fields });
  }
  return found;
}

/**
 * What a transaction of a route, `this.db.transaction(async (tx) => …)`, holds that it cannot undo:
 * a workflow run (it uses the engine's own connection) and an HTTP call. Said where they are, as
 * the engine's `transaction(…)` block says it of its own (`checkTransactions`, ADR 0062).
 */
export function inRouteTransactions(
  path: string,
  source: Source,
  imports: Record<string, string>,
): Problem[] {
  const problems: Problem[] = [];
  // A run in a transaction in a transaction is one mistake, said once.
  const flagged = new Set<number>();
  for (const { call, body, route } of routeTransactionsIn(source, imports)) {
    for (const inner of findAll(body, (node) => node.name === "CallExpression")) {
      const target = calleeOf(inner);
      if (
        !flagged.has(inner.from) &&
        target?.name === "MemberExpression" &&
        source.of(target.lastChild as SyntaxNode) === "run" &&
        thisMember(target.firstChild, source) === "workflows"
      ) {
        flagged.add(inner.from);
        problems.push({
          severity: "error",
          code: "launch-in-transaction",
          ...said("part.routeLaunch"),
          path,
          at: source.at(inner),
        });
      }
    }
    if (callsHttp(body, source)) {
      problems.push({
        severity: "warning",
        code: "http-in-transaction",
        ...said("problem.httpInBlock", { step: route }),
        path,
        at: source.at(call),
      });
    }
  }
  return problems;
}

/**
 * The calls of a transaction of a route to a method of an injected class, `this.mailer.send(…)`:
 * the project says whether that method calls a service over HTTP (`project.ts`), as the class is
 * in another file. The database, the engine and what is not injected are left out.
 */
export function serviceCallsInRouteTransactions(
  source: Source,
  imports: Record<string, string>,
): ServiceCall[] {
  const found = new Map<number, ServiceCall>();
  for (const { body, route, fields } of routeTransactionsIn(source, imports)) {
    for (const inner of findAll(body, (node) => node.name === "CallExpression")) {
      const path = pathOf(calleeOf(inner), source);
      const reference =
        path?.length === 3 && path[0] === "this" ? fields.get(path[1] as string) : undefined;
      if (!reference || found.has(inner.from)) continue;
      found.set(inner.from, {
        at: source.at(inner),
        step: route,
        reference,
        method: path![2] as string,
      });
    }
  }
  return [...found.values()];
}
