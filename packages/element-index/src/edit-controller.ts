import type { SyntaxNode } from "@lezer/common";

import type { TextChange } from "./edit";
import { applyChanges, guarded } from "./edit";
import { ensureImports } from "./edit-imports";
import {
  addBlock,
  type BlockPlace,
  removeBlock,
  type RouteBlock,
  setBlock,
} from "./edit-route-block";
import { type RouteDocItem, writeDocItem } from "./edit-route-doc";
import { indentOf, Refusal, refuse, Writer } from "./edit-writer";
import { classes, decoratorSettings } from "./read-file";
import { checkRoutePath, pathParametersOf } from "./route-path";
import {
  bodyTypeOf,
  checkBodyOf,
  checkColumns,
  checkOrder,
  holdsSecrets,
  keyOf,
  projectionOf,
  type RouteColumn,
} from "./route-table";
import { handledRoutes, normalRoute, pathOf } from "./routes";
import { say } from "./say";
import { argumentsOf, children } from "./syntax";

/**
 * What the editor writes in a controller (the organigram of a route): the documentation of a
 * route for Swagger, what it reads, its removal, and a new route. A route is named by its method
 * and its path as the index reads them (`GET /clients`), which an edit does not move.
 */
export type ControllerEdit =
  /** `@ApiOperation({ summary, description })`; both undefined takes the decorator off. */
  | {
      kind: "route-doc";
      route: string;
      summary?: string | undefined;
      description?: string | undefined;
    }
  /** The body of an empty route answers with the rows of a table, in the order of a column. */
  | {
      kind: "route-read";
      route: string;
      table: string;
      orderBy?: string | undefined;
      columns?: RouteColumn[] | undefined;
    }
  | { kind: "route-remove"; route: string }
  /**
   * What a route says of itself that is not its code: who may call it (and the roles of a
   * signed-in user), the status of its answer, its method and its path. Each one left out stays.
   */
  | {
      kind: "route-set";
      route: string;
      access?: "public" | "key" | "user" | undefined;
      roles?: string[] | undefined;
      status?: number | undefined;
      method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | undefined;
      path?: string | undefined;
    }
  /** An input (`@ApiQuery`, `@ApiParam`) or a response (`@ApiResponse`) of the route documented, or taken off. */
  | ({ kind: "route-doc-item"; route: string; remove?: true } & RouteDocItem)
  /** A block of the route (a query, the launch of a workflow) added, changed or taken off. */
  | { kind: "route-block-add"; route: string; place: BlockPlace; block: RouteBlock }
  | { kind: "route-block-set"; route: string; at: number; block: RouteBlock }
  | { kind: "route-block-remove"; route: string; at: number }
  /** A route with its method; with `crud`, the five routes of a table. */
  | {
      kind: "route-new";
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      path: string;
      table?: string | undefined;
      crud?: boolean | undefined;
      /** One route that does that to `table`, as the five routes of `crud` write it. */
      does?: "list" | "read" | "insert" | "update" | "delete" | undefined;
      summary?: string | undefined;
      /**
       * Who may call it: the key of the API, a signed-in user (of `roles`, any without them), or
       * everyone. Without it, the key of the API guards it, reads included. With `crud`, it guards all five.
       */
      access?: "public" | "key" | "user" | undefined;
      roles?: string[] | undefined;
      /**
       * The columns of `table` (its key, its secret ones): a route on a table reads only the
       * readable ones and accepts only the writable ones, and asks for none it does not know.
       */
      columns?: RouteColumn[] | undefined;
      /** Said to make public a route on a table that holds secret columns. */
      /** The status of its answer, when it is not the one Nest gives (`@HttpCode`). */
      status?: number | undefined;
    };

export const isControllerEdit = (edit: { kind: string }): edit is ControllerEdit =>
  edit.kind.startsWith("route-");

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const PATH = /^[\w\-/:.]*$/;
const SWAGGER = "@nestjs/swagger";
const COMMON = "@nestjs/common";

/** The names a write needs from each module, imported once the write is made. */
const needed = new WeakMap<Writer, Map<string, Set<string>>>();
function needImport(writer: Writer, name: string, module: string) {
  const modules = needed.get(writer) ?? new Map<string, Set<string>>();
  needed.set(writer, modules);
  modules.set(module, (modules.get(module) ?? new Set()).add(name));
}
const writeImports = (writer: Writer) => {
  for (const [module, names] of needed.get(writer) ?? []) ensureImports(writer, [...names], module);
};

const quoted = (text: string) => JSON.stringify(text);

/** The decorator that says who may call a route; none for everyone. */
const guardOf = (access: "public" | "key" | "user", roles: readonly string[]) =>
  access === "key"
    ? "@ForKey()"
    : access === "user"
      ? roles.length === 0
        ? "@ForUser()"
        : `@ForUser({ roles: [${roles.map((role) => quoted(role)).join(", ")}] })`
      : "";

/** The route an edit names, with its method and the class that holds it. */
function routeOf(writer: Writer, name: string) {
  const found = handledRoutes(writer.path, writer.source).find(
    ({ route }) => `${route.method} ${route.route}` === name,
  );
  return found ?? refuse(say("controller.gone"));
}

/** The decorator `name` of a method, if it has one. */
const decoratorOf = (member: SyntaxNode, name: string, writer: Writer) =>
  member.getChildren("Decorator").find((decorator) => {
    const callee = decorator.getChild("CallExpression")?.firstChild;
    return callee?.name === "VariableName" && writer.source.of(callee) === name;
  });

function writeDoc(writer: Writer, edit: Extract<ControllerEdit, { kind: "route-doc" }>) {
  const { member } = routeOf(writer, edit.route);
  const existing = decoratorOf(member, "ApiOperation", writer);
  const said = [
    edit.summary === undefined || edit.summary === ""
      ? undefined
      : `summary: ${quoted(edit.summary)}`,
    edit.description === undefined || edit.description === ""
      ? undefined
      : `description: ${quoted(edit.description)}`,
  ].filter((part) => part !== undefined);
  if (existing) {
    const call = existing.getChild("CallExpression");
    const object = call?.getChild("ArgList")?.getChild("ObjectExpression");
    const keys = [...writer.source.properties(object).keys()];
    if (
      !object ||
      object.getChildren("Property").length !== keys.length ||
      keys.some((key) => key !== "summary" && key !== "description")
    ) {
      refuse(say("controller.docInCode"));
    }
    if (said.length === 0) {
      // The decorator goes with its line.
      const line = writer.lineAt(existing.from);
      writer.change(line.from, Math.min(writer.text.length, line.to + 1), "");
      return;
    }
    writer.change(existing.from, existing.to, `@ApiOperation({ ${said.join(", ")} })`);
    return;
  }
  if (said.length === 0) return;
  const first = member.getChildren("Decorator")[0] ?? member;
  const indent = indentOf(writer.lineAt(first.from).text);
  writer.change(first.from, first.from, `@ApiOperation({ ${said.join(", ")} })\n${indent}`);
  needImport(writer, "ApiOperation", SWAGGER);
}

/** The first controller class of the file: its body, its prefix and its methods. */
function controllerOf(writer: Writer) {
  for (const declared of classes(writer.source)) {
    const controller = decoratorSettings(declared.decorators, "Controller", writer.source);
    if (controller && declared.body) {
      return { body: declared.body, prefix: pathOf(controller.call, writer.source) ?? "" };
    }
  }
  return refuse(say("controller.noController"));
}

/**
 * Makes sure the controller holds the database as `db`, imported: its constructor, or one added.
 * `Db` is a type, which Nest cannot read when the code runs: the generated API provides the
 * database under the `DB` token of `#src/database`, so it is asked for with `@Inject(DB)`.
 */
function ensureDb(writer: Writer, body: SyntaxNode) {
  needImport(writer, "type Db", "@repo/db");
  needImport(writer, "Inject", COMMON);
  needImport(writer, "DB", "#src/database");
  const constructor = body
    .getChildren("MethodDeclaration")
    .find(
      (method) =>
        writer.source.of(method.getChild("PropertyDefinition") ?? method) === "constructor",
    );
  if (!constructor) {
    const open = body.firstChild as SyntaxNode;
    const indent = `${indentOf(writer.lineAt(body.from).text)}${writer.unit}`;
    writer.change(
      open.to,
      open.to,
      `\n${indent}constructor(@Inject(DB) private readonly db: Db) {}\n`,
    );
    return;
  }
  const list = constructor.getChild("ParamList");
  if (!list) return refuse(say("controller.noDb"));
  const params = writer.source.of(list);
  if (/\bdb\s*:\s*Db\b/.test(params)) return;
  // The database is held under another name: a second one would be written beside it.
  if (/:\s*Db\b/.test(params)) return refuse(say("controller.noDb"));
  const close = list.lastChild as SyntaxNode;
  const empty = children(list).length === 0;
  writer.change(close.from, close.from, `${empty ? "" : ", "}@Inject(DB) private readonly db: Db`);
}

/** Whether a body does nothing yet: no statement, or `return [];`, `return {};`, `return null;`. */
function isEmptyBody(writer: Writer, block: SyntaxNode) {
  const statements = children(block);
  if (statements.length === 0) return true;
  const [only] = statements;
  return (
    statements.length === 1 &&
    only?.name === "ReturnStatement" &&
    /^return\s*(\[\s*\]|\{\s*\}|null|undefined)?\s*;?$/.test(writer.source.of(only))
  );
}

function writeRead(writer: Writer, edit: Extract<ControllerEdit, { kind: "route-read" }>) {
  const { member, body } = routeOf(writer, edit.route);
  const block = member.getChild("Block");
  if (!block || !isEmptyBody(writer, block)) refuse(say("controller.bodyNotEmpty"));
  for (const name of [edit.table, edit.orderBy ?? "x"]) {
    if (!IDENTIFIER.test(name)) refuse(say("controller.notIdentifier", { name }));
  }
  if (edit.columns === undefined) refuse(say("controller.noColumns"));
  checkColumns(edit.columns);
  checkOrder(edit.columns, edit.orderBy);
  const indent = indentOf(writer.lineAt(member.from).text);
  const order = edit.orderBy === undefined ? "" : `.orderBy(${edit.table}.${edit.orderBy})`;
  writer.change(
    block.from,
    block.to,
    `{\n${indent}${writer.unit}return this.db.select(${projectionOf(edit.table, edit.columns)}).from(${edit.table})${order};\n${indent}}`,
  );
  ensureDb(writer, body);
  needImport(writer, edit.table, "@repo/db");
}

function removeRoute(writer: Writer, edit: Extract<ControllerEdit, { kind: "route-remove" }>) {
  const { member } = routeOf(writer, edit.route);
  const first = member.getChildren("Decorator")[0] ?? member;
  const from = writer.lineAt(first.from).from;
  let to = member.to;
  // The line break after it, and the blank line that set it apart.
  while (writer.text[to] === "\n" && to < member.to + 2) to += 1;
  writer.change(from, to, "");
}

const VERBS = ["Get", "Post", "Put", "Patch", "Delete"];

/** The line of a decorator, with its break, so that taking it off leaves no empty line. */
function lineOf(writer: Writer, node: SyntaxNode) {
  const from = writer.lineAt(node.from).from;
  const to = writer.lineAt(node.to).to;
  return { from, to: Math.min(writer.text.length, to + 1) };
}

/** Who may call a route, the status of its answer, its method and its path, as a developer writes them. */
function writeSet(writer: Writer, edit: Extract<ControllerEdit, { kind: "route-set" }>) {
  const { member, route, body } = routeOf(writer, edit.route);
  const decorators = member.getChildren("Decorator");
  const callOf = (decorator: SyntaxNode) => decorator.getChild("CallExpression");
  const nameOf = (decorator: SyntaxNode) => {
    const callee = callOf(decorator)?.firstChild;
    return callee?.name === "VariableName" ? writer.source.of(callee) : undefined;
  };
  const verb = decorators.find((decorator) => VERBS.includes(nameOf(decorator) ?? ""))!;
  // What goes in front of the verb: the guard and the status that are new.
  let lead = "";
  const indent = indentOf(writer.lineAt(verb.from).text);
  const names: string[] = [];

  if (edit.access !== undefined) {
    const owner = classes(writer.source).find((declared) => declared.body?.from === body.from);
    const classGuarded = owner?.decorators.some((decorator) =>
      ["ForKey", "ForUser"].includes(nameOf(decorator) ?? ""),
    );
    if (classGuarded) refuse(say("controller.classGuard"));
    const guard = decorators.find((decorator) =>
      ["ForKey", "ForUser"].includes(nameOf(decorator) ?? ""),
    );
    const written = guardOf(edit.access, edit.access === "user" ? (edit.roles ?? []) : []);
    if (guard) {
      if (written === "") {
        const line = lineOf(writer, guard);
        writer.change(line.from, line.to, "");
      } else writer.change(guard.from, guard.to, written);
    } else if (written !== "") lead += `${written}\n${indent}`;
    if (written !== "") names.push(edit.access === "user" ? "ForUser" : "ForKey");
  }

  const verbName = edit.method
    ? `${edit.method[0]}${edit.method.slice(1).toLowerCase()}`
    : undefined;
  const method = (verbName ?? nameOf(verb)!).toUpperCase();
  if (edit.status !== undefined || edit.method !== undefined) {
    const code = decorators.find((decorator) => nameOf(decorator) === "HttpCode");
    const natural = method === "POST" ? 201 : 200;
    const was = code
      ? writer.source.literal(callOf(code)?.getChild("ArgList")?.firstChild?.nextSibling)
      : undefined;
    const wanted = edit.status ?? (typeof was === "number" ? was : natural);
    if (!Number.isInteger(wanted) || wanted < 200 || wanted > 299)
      refuse(say("controller.badStatus"));
    if (code) {
      if (wanted === natural) {
        const line = lineOf(writer, code);
        writer.change(line.from, line.to, "");
      } else writer.change(code.from, code.to, `@HttpCode(${wanted})`);
    } else if (wanted !== natural) {
      lead += `@HttpCode(${wanted})\n${indent}`;
      names.push("HttpCode");
    }
  }

  if (edit.method !== undefined || edit.path !== undefined) {
    const call = callOf(verb)!;
    const prefix = route.route.slice(
      0,
      route.route.length - normalRoute(pathOf(call, writer.source) ?? "").length + 1,
    );
    const full = normalRoute(edit.path ?? route.route);
    if (edit.path !== undefined) {
      const reason = checkRoutePath(edit.path);
      if (reason) refuse(reason);
      const had = pathParametersOf(route.route).sort().join();
      if (pathParametersOf(full).sort().join() !== had) refuse(say("controller.pathParams"));
    }
    const base = normalRoute(prefix);
    if (full !== base && !full.startsWith(`${base === "/" ? "" : base}/`)) {
      refuse(say("controller.pathOutside"));
    }
    const own = full.slice(base === "/" ? 1 : base.length + 1);
    const next = edit.method ?? route.method;
    const clash = handledRoutes(writer.path, writer.source).find(
      (other) =>
        other.member.from !== member.from &&
        other.route.method === next &&
        normalRoute(other.route.route) === full,
    );
    if (clash) refuse(say("controller.taken", { route: `${next} ${full}` }));
    const callee = call.firstChild!;
    if (verbName !== undefined) {
      // The new verb is a name to import; the old one stays imported, as other routes may use it.
      needImport(writer, verbName, COMMON);
      writer.change(callee.from, callee.to, verbName);
    }
    if (edit.path !== undefined) {
      const [given] = argumentsOf(call);
      if (!given) {
        const open = call.getChild("ArgList")!;
        writer.change(open.from + 1, open.from + 1, quoted(own));
      } else if (writer.source.string(given) !== undefined) {
        writer.change(given.from, given.to, quoted(own));
      } else refuse(say("controller.pathInCode"));
    }
  }

  if (lead !== "") writer.change(verb.from, verb.from, lead);
  for (const name of names) {
    if (name === "ForKey") needImport(writer, name, "#src/apps/api-key.guard");
    else if (name === "ForUser") needImport(writer, name, "#src/apps/user.guard");
    else needImport(writer, name, COMMON);
  }
}

const camel = (text: string) =>
  text
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part, index) =>
      index === 0 ? part.toLowerCase() : part[0]?.toUpperCase() + part.slice(1),
    )
    .join("");

/** The methods of a table as five routes: the code, as a developer would write them. */
function crudOf(table: string, path: string, names: Set<string>, columns: readonly RouteColumn[]) {
  const base = path.replace(/\/+$/, "");
  const byId = `${base}/:id`.replace(/^\//, "");
  const unique = (name: string) => {
    let candidate = name;
    for (let count = 2; names.has(candidate); count += 1) candidate = `${name}${count}`;
    names.add(candidate);
    return candidate;
  };
  const plain = base.replace(/^\//, "");
  const word = camel(plain) || "item";
  const pascal = `${word[0]?.toUpperCase()}${word.slice(1)}`;
  const shown = projectionOf(table, columns);
  const key = `${table}.${keyOf(columns)}`;
  const check = checkBodyOf(columns);
  return [
    `@Get(${quoted(plain)})\nasync ${unique(`list${pascal}`)}() {\nreturn this.db.select(${shown}).from(${table});\n}`,
    `@Get(${quoted(byId)})\nasync ${unique(`read${pascal}`)}(@Param("id") id: string) {\nconst [row] = await this.db.select(${shown}).from(${table}).where(eq(${key}, id)).limit(1);\nif (!row) throw new NotFoundException();\nreturn row;\n}`,
    `@Post(${quoted(plain)})\nasync ${unique(`create${pascal}`)}(@Body() body: ${bodyTypeOf(table, columns, false)}) {\n${check}\nconst [row] = await this.db.insert(${table}).values(body).returning(${shown});\nreturn row;\n}`,
    `@Patch(${quoted(byId)})\nasync ${unique(`update${pascal}`)}(@Param("id") id: string, @Body() body: ${bodyTypeOf(table, columns, true)}) {\n${check}\nconst [row] = await this.db.update(${table}).set(body).where(eq(${key}, id)).returning(${shown});\nif (!row) throw new NotFoundException();\nreturn row;\n}`,
    `@Delete(${quoted(byId)})\nasync ${unique(`remove${pascal}`)}(@Param("id") id: string) {\nconst [row] = await this.db.delete(${table}).where(eq(${key}, id)).returning(${shown});\nif (!row) throw new NotFoundException();\nreturn row;\n}`,
  ];
}

function newRoute(writer: Writer, edit: Extract<ControllerEdit, { kind: "route-new" }>) {
  const { body, prefix } = controllerOf(writer);
  if (!PATH.test(edit.path)) refuse(say("controller.badPath"));
  if (edit.table !== undefined && !IDENTIFIER.test(edit.table)) {
    refuse(say("controller.notIdentifier", { name: edit.table }));
  }
  const taken = new Set(
    handledRoutes(writer.path, writer.source).map(({ route }) => `${route.method} ${route.route}`),
  );
  const names = new Set(
    body
      .getChildren("MethodDeclaration")
      .map((method) => writer.source.of(method.getChild("PropertyDefinition") ?? method)),
  );
  const wanted = { list: "GET", read: "GET", insert: "POST", update: "PATCH", delete: "DELETE" };
  if (edit.does !== undefined && wanted[edit.does] !== edit.method) {
    refuse(say("controller.methodIs", { does: edit.does, method: wanted[edit.does] }));
  }
  if (edit.table !== undefined && edit.does === undefined && edit.crud !== true) {
    refuse(say("controller.tableNeedsDoes"));
  }
  // The routes of a row add `/:id` themselves.
  const addsId = edit.crud === true || ["read", "update", "delete"].includes(edit.does ?? "");
  const route = { ...edit, path: addsId ? edit.path.replace(/\/:id\/?$/, "") : edit.path };
  const verb = edit.method[0] + edit.method.slice(1).toLowerCase();
  const methods: string[] = [];
  if (edit.table !== undefined) {
    if (edit.columns === undefined) refuse(say("controller.noColumns"));
    checkColumns(edit.columns);
  }
  const columns = edit.columns ?? [];
  // Stricter by default: the key of the API guards every route, the reads included. Public is a choice.
  const access = edit.access ?? "key";
  if (access === "public" && holdsSecrets(columns)) {
    refuse(say("controller.publicSecret"));
  }
  const whole =
    edit.table !== undefined ? crudOf(edit.table, route.path, names, columns) : undefined;
  if (whole && edit.crud === true) {
    methods.push(...whole);
  } else if (whole && edit.does !== undefined) {
    const place = ["list", "read", "insert", "update", "delete"].indexOf(edit.does);
    methods.push(whole[place] as string);
  } else {
    const name = (() => {
      let candidate = camel(`${edit.method} ${route.path}`) || edit.method.toLowerCase();
      for (let count = 2; names.has(candidate); count += 1) candidate = `${candidate}${count}`;
      return candidate;
    })();
    methods.push(
      `@${verb}(${quoted(route.path.replace(/^\//, ""))})\nasync ${name}() {\nreturn null;\n}`,
    );
  }
  if (edit.summary !== undefined && edit.summary.trim() !== "" && methods.length === 1) {
    methods[0] = `@ApiOperation({ summary: ${quoted(edit.summary.trim())} })\n${methods[0]}`;
  }
  const guard = guardOf(access, edit.roles ?? []);
  for (const [at, method] of methods.entries()) {
    const bare = method.replace(/^@For(?:Key|User)\(.*\)\n/gm, "");
    const summary = /^@ApiOperation\(.*\)\n/.exec(bare)?.[0] ?? "";
    methods[at] = guard === "" ? bare : `${summary}${guard}\n${bare.slice(summary.length)}`;
  }
  if (methods.length === 1) {
    let method = methods[0] as string;
    const verbOf = /(?:^|\n)@(Get|Post|Put|Patch|Delete)\(/.exec(method)?.[1];
    const natural = verbOf === "Post" ? 201 : 200;
    if (edit.status !== undefined && edit.status !== natural) {
      if (!Number.isInteger(edit.status) || edit.status < 200 || edit.status > 299) {
        refuse(say("controller.badStatus"));
      }
      method = `@HttpCode(${edit.status})\n${method}`;
    }
    methods[0] = method;
  }
  // A route the controller already has would never answer: Express takes the first.
  for (const method of methods) {
    const decorator =
      /^(?:@HttpCode\(\d+\)\n)?(?:@ApiOperation\(.*\)\n)?(?:@For(?:Key|User)\(.*\)\n)?@(\w+)\("([^"]*)"\)/.exec(
        method,
      );
    if (!decorator) continue;
    const route = `${decorator[1]?.toUpperCase()} ${normalRoute(prefix, decorator[2] ?? "")}`;
    if (taken.has(route)) refuse(say("controller.taken", { route }));
    taken.add(route);
  }
  const indent = `${indentOf(writer.lineAt(body.from).text)}${writer.unit}`;
  const written = methods
    .map((method) => {
      let depth = 0;
      return method
        .split("\n")
        .map((line) => {
          if (line.startsWith("}")) depth -= 1;
          const out = `${indent}${writer.unit.repeat(Math.max(depth, 0))}${line}`;
          if (line.endsWith("{")) depth += 1;
          return out;
        })
        .join("\n");
    })
    .join("\n\n");
  const close = body.lastChild as SyntaxNode;
  const empty = children(body).length === 0;
  writer.change(close.from, close.from, `${empty ? "" : "\n"}${written}\n`);
  const code = methods.join("\n");
  for (const name of code.match(/(?<=@)[A-Z]\w*(?=\()/g) ?? []) {
    if (name === "ForKey") needImport(writer, name, "#src/apps/api-key.guard");
    else if (name === "ForUser") needImport(writer, name, "#src/apps/user.guard");
    else if (name === "ApiOperation") needImport(writer, name, SWAGGER);
    else needImport(writer, name, COMMON);
  }
  for (const name of ["NotFoundException", "BadRequestException"]) {
    if (code.includes(name)) needImport(writer, name, COMMON);
  }
  if (
    edit.table !== undefined &&
    new RegExp(`\\(${edit.table.replaceAll("$", "\\$")}[).,]`).test(code)
  ) {
    ensureDb(writer, body);
    needImport(writer, edit.table, "@repo/db");
    if (/\beq\(/.test(code)) needImport(writer, "eq", "drizzle-orm");
  }
}

/** Writes an edit of a controller in the text of its file; or why it cannot be written. */
export function editController(
  path: string,
  text: string,
  edit: ControllerEdit,
): { changes: TextChange[] } | { refused: string } {
  try {
    const writer = new Writer(path, text);
    if (edit.kind === "route-doc") writeDoc(writer, edit);
    else if (edit.kind === "route-read") writeRead(writer, edit);
    else if (edit.kind === "route-remove") removeRoute(writer, edit);
    else if (edit.kind === "route-set") writeSet(writer, edit);
    else if (edit.kind === "route-doc-item") {
      const needs = writeDocItem(
        writer,
        routeOf(writer, edit.route).member,
        edit,
        edit.remove === true,
      );
      for (const [name, module] of needs) needImport(writer, name, module);
    } else if (edit.kind === "route-block-add" || edit.kind === "route-block-set") {
      const { member, body } = routeOf(writer, edit.route);
      const needs =
        edit.kind === "route-block-add"
          ? addBlock(writer, member, body, edit.place, edit.block)
          : setBlock(writer, member, body, edit.at, edit.block);
      for (const [name, module] of needs) needImport(writer, name, module);
      if (!["launch", "http", "code"].includes(edit.block.does)) ensureDb(writer, body);
    } else if (edit.kind === "route-block-remove") {
      removeBlock(writer, routeOf(writer, edit.route).member, edit.at);
    } else newRoute(writer, edit);
    writeImports(writer);
    return guarded(text, writer.changes, writer.source);
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    console.error(error);
    return { refused: say("edit.notHere") };
  }
}

export { applyChanges };
