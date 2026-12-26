import type { SyntaxNode } from "@lezer/common";

import { argumentsOf, children, findAll, type Source } from "./syntax";

/**
 * Where a file asks for a named permission (`orders.cancel`), by the kind of place it is: a route
 * of a controller, a workflow that a person or an app starts, one that an event or the clock
 * starts, or code of another kind (a function, an event, a service).
 */
export type PermissionUseKind = "route" | "workflow" | "event" | "schedule" | "code";

/** One place that asks for a permission, by its name. */
export interface PermissionUse {
  name: string;
  kind: PermissionUseKind;
  path: string;
  /** The line of the call, from 1. */
  line: number;
}

/**
 * The functions that take the name (or the names) of the permission as their first argument:
 * `@Requires("orders.cancel")` on a route, `can(user, "orders.cancel")` and its kin in code.
 */
const ASKING = new Set(["Requires", "can", "canSome", "assertCan"]);

/** The name a call is made by: `can` of `can(…)` and of `this.permissions.can(…)`. */
function calledName(call: SyntaxNode, source: Source) {
  const callee = call.firstChild;
  if (callee?.name === "VariableName") return source.of(callee);
  if (callee?.name === "MemberExpression") {
    const property = callee.getChildren("PropertyName").at(-1);
    return property ? source.of(property) : undefined;
  }
  return undefined;
}

/** The names a value gives: a string, a list of strings, or `{ any: […] }` / `{ all: […] }`. */
function namesOf(node: SyntaxNode, source: Source): string[] {
  const text = source.string(node);
  if (text !== undefined) return [text];
  if (node.name === "ArrayExpression")
    return children(node).flatMap((item) => namesOf(item, source));
  if (node.name !== "ObjectExpression") return [];
  const properties = source.properties(node);
  return ["any", "all"].flatMap((key) => {
    const value = properties.get(key);
    return value ? namesOf(value, source) : [];
  });
}

/**
 * The names of the permissions a file asks for, and the line of each call: the first strings of
 * the calls of {@link ASKING}, and the `permission` an object gives to any other call (the check
 * node of Named permissions: `{ permission: "orders.cancel" }`). A name that is not a string
 * written there (a constant, a template with `${}`) is not read. The kind of the file is given.
 */
export function readPermissionUses(
  path: string,
  source: Source,
  kind: PermissionUseKind,
): PermissionUse[] {
  const uses = new Map<string, PermissionUse>();
  const add = (name: string, at: SyntaxNode) => {
    const line = source.line(at.from);
    uses.set(`${name}\n${line}`, { name, kind, path, line });
  };
  for (const call of findAll(source.top, (node) => node.name === "CallExpression")) {
    const asking = ASKING.has(calledName(call, source) ?? "");
    for (const argument of argumentsOf(call)) {
      if (asking) {
        // `can(user, "orders.cancel", id)` gives the user first and a row after the name: only the
        // first argument that holds names is read, all the names of it (`{ any: [...] }`).
        const names = namesOf(argument, source);
        for (const name of names) add(name, call);
        if (names.length > 0) break;
        continue;
      }
      if (argument.name !== "ObjectExpression") continue;
      const given = source.properties(argument).get("permission");
      const name = given === undefined ? undefined : source.string(given);
      if (name !== undefined) add(name, call);
    }
  }
  return [...uses.values()];
}
