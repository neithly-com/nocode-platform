import type { SyntaxNode } from "@lezer/common";

import { argumentsOf, children, importedBy, type Source } from "./syntax";
import type { CodeRule, SchemaField, SchemaShape } from "./types";
import { calleeOf } from "./workflow";

// The fields of a zod schema, read without running it (G3): what the field tables of the editor
// show. Zod 4, as the projects write it: `z.object({ quantity: z.int().min(1) })`. What the reader
// does not read stays in the code of its field: a `code` type, or a rule named by its method.

/**
 * What the reader reads of a schema; the field gives it its name, its code and its place. An
 * object holds its fields until they are laid flat after it.
 */
export type Read = Omit<SchemaField, "name" | "parent" | "code" | "at"> & {
  fields?: SchemaField[];
};

/** The constructors of a text, by their zod name, and the format each says. */
const TEXT: Record<string, string | undefined> = {
  string: undefined,
  email: "email",
  url: "url",
  httpUrl: "url",
  uuid: "uuid",
  uuidv4: "uuid",
  uuidv6: "uuid",
  uuidv7: "uuid",
  guid: "uuid",
  "iso.date": "date",
  "iso.datetime": "datetime",
  ipv4: "ip",
  ipv6: "ip",
};

/** Formats of a text with no word of their own in the editor: they keep their zod name. */
export const OTHER_FORMATS = new Set([
  "cuid",
  "cuid2",
  "ulid",
  "xid",
  "ksuid",
  "nanoid",
  "emoji",
  "base64",
  "base64url",
  "e164",
  "jwt",
  "hostname",
  "mac",
  "cidrv4",
  "cidrv6",
  "iso.time",
  "iso.duration",
]);

/** The methods of a text that give its format (deprecated in zod 4, still written). */
const TEXT_METHODS: Record<string, string> = {
  email: "email",
  url: "url",
  uuid: "uuid",
  uuidv4: "uuid",
  uuidv6: "uuid",
  uuidv7: "uuid",
  guid: "uuid",
  date: "date",
  datetime: "datetime",
  ipv4: "ip",
  ipv6: "ip",
};

const NUMBERS = new Set(["number", "int", "int32", "uint32", "float32", "float64"]);
const INTEGERS = new Set(["int", "int32", "uint32"]);
const OBJECTS = new Set(["object", "strictObject", "looseObject"]);
/** Methods of an object that change its fields: what the reader read would be wrong. */
const RESHAPES = new Set([
  "extend",
  "safeExtend",
  "merge",
  "pick",
  "omit",
  "partial",
  "required",
  "keyof",
]);
/** Methods that say what an object does with fields it does not name: no field changes. */
const UNKNOWN_KEYS = new Set(["strict", "passthrough", "strip", "loose", "catchall"]);
const REFINES = new Set(["refine", "superRefine", "check"]);

/** The names a file imports from zod (`z`), by file: a schema starts from one of them. */
const ZOD = new WeakMap<Source, Set<string>>();

function zodNames(source: Source) {
  let names = ZOD.get(source);
  if (!names) {
    names = new Set();
    for (const declaration of source.top.getChildren("ImportDeclaration")) {
      const from = source.string(declaration.getChild("String"));
      if (from !== "zod" && !from?.startsWith("zod/")) continue;
      for (const name of importedBy(declaration)) names.add(source.of(name));
    }
    ZOD.set(source, names);
  }
  return names;
}

/** A method called on a schema: `.min(1)`. */
export interface Method {
  name: string;
  args: SyntaxNode[];
  /** As written, from its dot. */
  code: string;
  /** Where it is, from the end of what it is called on (its dot, and any line before) to its end. */
  from: number;
  to: number;
}

/**
 * The constructor a schema starts from, and the methods called on it, in the order of the code:
 * `z.int().min(1)` is `int` then `min`. `coerce` is left out: `z.coerce.number()` is a number.
 */
export function chainOf(node: SyntaxNode, source: Source) {
  const methods: Method[] = [];
  let call: SyntaxNode | null = node;
  while (call?.name === "CallExpression") {
    const callee = calleeOf(call);
    const object = callee?.name === "MemberExpression" ? callee.firstChild : null;
    if (!callee || !object || object.name !== "CallExpression") {
      // `z.int`, `z.iso.datetime`: the namespace, then the constructor.
      const path = source.path(callee);
      if (!callee || !path || path.length < 2 || !zodNames(source).has(path[0] ?? "")) {
        return undefined;
      }
      const head = path
        .slice(1)
        .join(".")
        .replace(/^coerce\./, "");
      return { head, callee, call, args: argumentsOf(call), methods: methods.toReversed() };
    }
    const name = callee.lastChild;
    if (name?.name !== "PropertyName") return undefined;
    methods.push({
      name: source.of(name),
      args: argumentsOf(call),
      code: source.text.slice(object.to, call.to).trim(),
      from: object.to,
      to: call.to,
    });
    call = object;
  }
  return undefined;
}

/** A number written as it is: `20`, `-5`. */
function numberOf(node: SyntaxNode | undefined, source: Source) {
  if (!node) return undefined;
  if (node.name === "UnaryExpression" && source.of(node).startsWith("-")) {
    const value = source.literal(node.lastChild);
    return typeof value === "number" ? -value : undefined;
  }
  const value = source.literal(node);
  return typeof value === "number" ? value : undefined;
}

/** A date as « Après » and « Avant » take it: `2026-01-31`, or a moment with its offset. */
const DATE_TEXT =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** Whether a text is a date « Après » and « Avant » take, one that is in the calendar. */
export function isDateText(text: string) {
  if (!DATE_TEXT.test(text) || Number.isNaN(Date.parse(text))) return false;
  // `2026-02-31` parses as March: the day must be the one written.
  const [year, month, day] = text.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  return date.getUTCDate() === day && date.getUTCMonth() + 1 === month;
}

/** The date of `new Date("2026-01-31")`, written as a text the popover takes; none otherwise. */
function dateOf(node: SyntaxNode | undefined, source: Source) {
  if (node?.name !== "NewExpression" || source.of(node.getChild("VariableName") ?? node) !== "Date")
    return undefined;
  const args = argumentsOf(node);
  const text = args.length === 1 ? source.string(args[0]) : undefined;
  return text !== undefined && isDateText(text) ? text : undefined;
}

/** The types of a list « Sans doublon » takes: those `new Set` tells apart by their value. */
export const UNIQUE_TYPES: ReadonlySet<string> = new Set(["text", "number", "enum", "boolean"]);

/** « Sans doublon » as the tool writes it, and the message it gives. */
export const UNIQUE_CHECK = "(items) => new Set(items).size === items.length";
export const UNIQUE_MESSAGE = "Expected no duplicates";

/**
 * Whether a method is « Sans doublon »: `.refine((items) => new Set(items).size === items.length)`,
 * its parameter named as one likes, its message any. Another rule stays a rule in code.
 */
export function isUnique(method: Method, source: Source) {
  const [check] = method.args;
  if (method.name !== "refine" || check?.name !== "ArrowFunction") return false;
  const text = source.of(check).replace(/\s+/g, "");
  const [, wrapped, bare, set, length] =
    /^(?:\((\w+)\)|(\w+))=>newSet\((\w+)\)\.size===(\w+)\.length$/.exec(text) ?? [];
  const name = wrapped ?? bare;
  return name !== undefined && set === name && length === name;
}

/** Whether a rule only checks, by a check the popover changes: `.refine`, `.superRefine`. */
export function isCheck(method: Method) {
  const count = method.args.length;
  return (
    count >= 1 &&
    ((method.name === "refine" && count <= 2) || (method.name === "superRefine" && count === 1))
  );
}

/**
 * A rule named by the function it is given (`.refine(isWorkday)`), else by its method. A
 * `.refine` with its message, or none, and a `.superRefine` give their check, which the popover
 * changes; a rule that changes the value (`.trim()`, `.transform(…)`) stays code.
 */
function ruleOf(method: Method, source: Source): CodeRule {
  const [first, second] = method.args;
  const named = REFINES.has(method.name) ? source.path(first)?.join(".") : undefined;
  // From its dot: what is before it, a line and its indentation, is the chain's.
  const from = method.to - method.code.length;
  const rule: CodeRule = {
    name: named ?? method.name,
    code: method.code,
    at: { from, to: method.to, line: source.line(from), endLine: source.line(method.to) },
  };
  if (!first || !isCheck(method)) return rule;
  rule.check = source.of(first);
  const message = source.string(second);
  if (message !== undefined) rule.message = message;
  else if (second) rule.messageCode = source.of(second);
  return rule;
}

/**
 * Reads a method as a constraint of what is read so far: `read` when it is one, `rule` when it is
 * not (a rule in code), `unread` when the fields read would be wrong (`.extend(…)`).
 */
export function apply(read: Read, method: Method, source: Source): "read" | "rule" | "unread" {
  const [first] = method.args;
  const value = numberOf(first, source);
  switch (method.name) {
    case "optional":
      read.optional = true;
      return "read";
    case "default":
    case "prefault":
      // The caller may leave it out: the schema gives it then.
      read.optional = true;
      read.defaultCode = first ? source.of(first) : "";
      return "read";
    case "describe": {
      // Its documentation, not a constraint: the last one, as zod keeps it.
      const text = source.string(first);
      delete read.description;
      delete read.descriptionCode;
      if (text !== undefined) read.description = text;
      else if (first) read.descriptionCode = source.of(first);
      return "read";
    }
    case "meta":
      return "read";
    case "array":
      if (read.array || read.optional) return "rule";
      read.array = true;
      return "read";
  }
  if (read.array) {
    const items = (read.items ??= {});
    switch (method.name) {
      case "nonempty":
        items.min = 1;
        return "read";
      case "min":
      case "max":
      case "length":
        if (value === undefined) return "rule";
        if (method.name !== "max") items.min = value;
        if (method.name !== "min") items.max = value;
        return "read";
      case "refine":
        // « Sans doublon », on elements `new Set` tells apart; another check is a rule in code.
        if (!UNIQUE_TYPES.has(read.type) || !isUnique(method, source)) return "rule";
        items.unique = true;
        return "read";
    }
    return "rule";
  }
  switch (read.type) {
    case "text": {
      const format = TEXT_METHODS[method.name];
      if (format !== undefined || OTHER_FORMATS.has(method.name)) {
        read.format = format ?? method.name;
        return "read";
      }
      switch (method.name) {
        case "nonempty":
          read.min = { value: 1 };
          return "read";
        case "min":
        case "max":
        case "length":
          if (value === undefined) return "rule";
          if (method.name !== "max") read.min = { value };
          if (method.name !== "min") read.max = { value };
          return "read";
        case "regex":
          if (first?.name !== "RegExp") return "rule";
          read.pattern = source.of(first);
          return "read";
      }
      return "rule";
    }
    case "number": {
      const bounds: Record<string, [side: "min" | "max", value?: number, exclusive?: true]> = {
        min: ["min", value],
        gte: ["min", value],
        gt: ["min", value, true],
        positive: ["min", 0, true],
        nonnegative: ["min", 0],
        max: ["max", value],
        lte: ["max", value],
        lt: ["max", value, true],
        negative: ["max", 0, true],
        nonpositive: ["max", 0],
      };
      const bound = bounds[method.name];
      if (bound) {
        const [side, at, exclusive] = bound;
        if (at === undefined) return "rule";
        read[side] = exclusive ? { value: at, exclusive } : { value: at };
        return "read";
      }
      switch (method.name) {
        case "int":
          read.int = true;
          return "read";
        case "multipleOf":
        case "step":
          if (value === undefined) return "rule";
          read.multipleOf = value;
          return "read";
        case "finite":
          // A no-op in zod 4: every number it accepts is finite.
          return "read";
      }
      return "rule";
    }
    case "date": {
      // « Après » and « Avant », each included: a date written as such, else a rule in code.
      if (method.name !== "min" && method.name !== "max") return "rule";
      const day = dateOf(first, source);
      if (day === undefined) return "rule";
      read[method.name === "min" ? "after" : "before"] = day;
      return "read";
    }
    case "object":
      if (RESHAPES.has(method.name)) return "unread";
      return UNKNOWN_KEYS.has(method.name) ? "read" : "rule";
    default:
      return "rule";
  }
}

/** What a schema is, before the methods called on it. */
function startOf(head: string, args: SyntaxNode[], source: Source): Read | undefined {
  const [first] = args;
  if (head in TEXT) {
    const format = TEXT[head];
    return format === undefined ? { type: "text" } : { type: "text", format };
  }
  if (OTHER_FORMATS.has(head)) return { type: "text", format: head };
  if (NUMBERS.has(head))
    return INTEGERS.has(head) ? { type: "number", int: true } : { type: "number" };
  if (OBJECTS.has(head)) {
    const fields = fieldsOf(first, source);
    return fields ? { type: "object", fields } : undefined;
  }
  switch (head) {
    case "boolean":
      return { type: "boolean" };
    case "date":
      return { type: "date" };
    case "enum": {
      const values = source.strings(first);
      // Values written as strings, each of them: an enum of TypeScript, a constant, are not read.
      const written = first?.name === "ArrayExpression" && children(first).length === values.length;
      return written ? { type: "enum", values } : { type: "enum" };
    }
    case "array": {
      const element = first && readOf(first, source);
      // A list of lists, of fields that may be left out: the code says it.
      if (!element || element.array || element.optional) return undefined;
      return { ...element, array: true };
    }
    case "optional": {
      const inner = first && readOf(first, source);
      return inner && { ...inner, optional: true };
    }
    default:
      return undefined;
  }
}

/** A schema read: its type, then the constraints its methods add, in the order of the code. */
export function readOf(node: SyntaxNode, source: Source): Read | undefined {
  const chain = chainOf(node, source);
  if (!chain) return undefined;
  const read = startOf(chain.head, chain.args, source);
  if (!read) return undefined;
  for (const method of chain.methods) {
    const how = apply(read, method, source);
    if (how === "unread") return undefined;
    if (how === "rule") (read.rules ??= []).push(ruleOf(method, source));
  }
  return read;
}

/**
 * The fields of an object literal of plain `name: schema` properties, those of an object after it;
 * none when it holds a spread, a shorthand, a method or a computed key: the fields read would not
 * be all of them. `schemaIn` finds the schema in a value that wraps it.
 */
export function fieldsOf(
  object: SyntaxNode | undefined,
  source: Source,
  schemaIn: (value: SyntaxNode) => SyntaxNode = (value) => value,
): SchemaField[] | undefined {
  if (object?.name !== "ObjectExpression") return undefined;
  const fields: SchemaField[] = [];
  for (const property of children(object)) {
    const named = property.firstChild;
    const entry = property.name === "Property" ? source.entry(property) : undefined;
    if (
      !entry?.colon ||
      !entry.value ||
      !named ||
      !["PropertyDefinition", "String", "Number"].includes(named.name)
    ) {
      return undefined;
    }
    const value = schemaIn(entry.value);
    const { fields: inner, ...read } = readOf(value, source) ?? { type: "code" as const };
    fields.push({
      name: entry.key,
      ...read,
      code: source.of(value),
      at: source.at(value),
    });
    // Its own fields, under the path of the list or the object it is: `items[]`.
    const path = `${entry.key}${read.array ? "[]" : ""}`;
    for (const field of inner ?? []) {
      fields.push({ ...field, parent: field.parent ? `${path}.${field.parent}` : path });
    }
  }
  return fields;
}

/**
 * A schema written as `z.object({ … })` read field by field, with the rules it checks on all of
 * them; none for another schema, or an object the reader cannot read whole.
 */
export function shapeOf(
  node: SyntaxNode | null | undefined,
  source: Source,
): SchemaShape | undefined {
  const read = node ? readOf(node, source) : undefined;
  if (read?.type !== "object" || !read.fields || read.array || read.optional) return undefined;
  return { fields: read.fields, ...(read.rules ? { rules: read.rules } : {}) };
}
