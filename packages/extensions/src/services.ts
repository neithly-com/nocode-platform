import { importsOf, placedTokens, tokensOf } from "./event-files";
import type { Lock } from "./lock";

/**
 * The services an extension asks of the project (ADR 0104), read from its text without running it:
 * what it asks for by what it imports, what it answers by its `*.answer.ts`. The project says once
 * who answers each, in `services` of its lock file.
 */

/** The services of the tool, by the name the SDK gives them. */
export const SERVICES = ["email", "files", "notify", "ai"] as const;

/** The point of an application that takes the answers of an extension. */
export const ANSWERS_POINT = "api.answers@1";

/** Who answers a service with the code of the project: no extension has a key without its owner. */
export const PROJECT_ANSWERS = "project";

const SDK = /^"(?:@neithly-com\/sdk|@repo\/extension-sdk)"#/;

/** The services a file imports, each with the name it has there: `files`, or `files as kept`. */
function importedIn(text: string) {
  if (!SERVICES.some((service) => text.includes(service))) return [];
  return [...importsOf(tokensOf(text)).names].flatMap(([local, from]) => {
    const name = SDK.test(from) ? from.slice(from.indexOf("#") + 1) : undefined;
    const service = SERVICES.find((each) => each === name);
    return service === undefined ? [] : [{ local, service }];
  });
}

/** The service a `*.answer.ts` answers: that of `export default email.answer(…)`. */
export function serviceAnswered(text: string): string | undefined {
  const tokens = tokensOf(text);
  const at = tokens.findIndex(
    (token, index) =>
      token === "export" &&
      tokens[index + 1] === "default" &&
      tokens.slice(index + 3, index + 6).join("") === ".answer(",
  );
  return at < 0
    ? undefined
    : importedIn(text).find((each) => each.local === tokens[at + 2])?.service;
}

const SDK_NAME = /^"(?:@neithly-com\/sdk|@repo\/extension-sdk)"$/;

/**
 * What is wrong with how a file takes the SDK, if anything: written otherwise than
 * `import { files } from "@neithly-com/sdk"`, what it asks for would not be seen, and its files would
 * not be set apart.
 */
export function sdkImportProblem(file: string, text: string): string | undefined {
  if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) return undefined;
  const tokens = tokensOf(text);
  const hidden = tokens.some((token, index) => {
    if (!SDK_NAME.test(token)) return false;
    const [two, one] = [tokens[index - 2], tokens[index - 1]];
    // `import("…")`, `require("…")`.
    if (one === "(") return two === "import" || two === "require";
    if (one !== "from") return false;
    // `* as sdk from`, `export * from`.
    if (two === "*" || tokens[index - 4] === "*") return true;
    const open = tokens.lastIndexOf("{", index);
    const names = tokens.slice(open, index);
    return tokens[open - 1] === "export" && SERVICES.some((service) => names.includes(service));
  });
  return hidden
    ? `${file}: it takes the SDK whole or hands a service on; write import { email } from "@neithly-com/sdk" in each file that uses it`
    : undefined;
}

/** The services a file asks for: those it imports, but the one it answers. */
export function servicesAsked(file: string, text: string): string[] {
  if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) return [];
  const answered = file.endsWith(".answer.ts") ? serviceAnswered(text) : undefined;
  return importedIn(text)
    .map((each) => each.service)
    .filter((service) => service !== answered);
}

/** The name the service itself has in an installed file, where the extension has its own under its name. */
const ofProject = (service: string) => `project${service[0]!.toUpperCase()}${service.slice(1)}`;

/**
 * A file of the extension `key` that asks for services, as a project holds it: `email` is made of the
 * service of the project with that key, by which the project agrees to it or not, and by which the
 * files of two extensions never meet. As the start of the name of a table, it is written in the code,
 * where a person reads it.
 */
export function withOwnServices(text: string, key: string) {
  const answered = serviceAnswered(text);
  const tokens = placedTokens(text);
  const edits: { at: number; end: number; service: string; local: string }[] = [];
  for (const [index, { token }] of tokens.entries()) {
    if (!SDK_NAME.test(token) || tokens[index - 1]?.token !== "from") continue;
    const open = tokens.findLastIndex(
      (each, before) => before < index && /^(?:import|export)$/.test(each.token),
    );
    if (tokens[open]?.token !== "import") continue;
    for (let at = open + 1; at < index; at += 1) {
      const service = SERVICES.find((each) => each === tokens[at]!.token);
      // An answer is given for everybody: it is the service itself that it needs.
      if (service === undefined || service === answered || tokens[at - 1]!.token === "as") continue;
      const last = tokens[at + 1]!.token === "as" ? tokens[at + 2]! : tokens[at]!;
      const local = last.token;
      edits.push({ at: tokens[at]!.at, end: last.at + last.length, service, local });
    }
  }
  if (edits.length === 0) return text;
  let imported = text;
  for (const { at, end, service } of edits.toReversed()) {
    imported = `${imported.slice(0, at)}${service} as ${ofProject(service)}${imported.slice(end)}`;
  }
  const end = endOfImports(imported);
  const own = [
    "\n\n// What this extension asks of the project, which agrees to it in Project settings, Services.",
    ...edits.map(
      ({ local, service }) => `const ${local} = ${ofProject(service)}.of(${JSON.stringify(key)});`,
    ),
  ].join("\n");
  return `${imported.slice(0, end)}${own}\n${imported.slice(end).replace(/^\n/, "")}`;
}

/** Where the imports of a file end: after the last one, what closes it and the comment of its line. */
function endOfImports(text: string) {
  const tokens = placedTokens(text);
  let end = 0;
  for (const [index, { token, at, length }] of tokens.entries()) {
    const before = tokens[index - 1]?.token;
    if (!token.startsWith('"') || (before !== "from" && before !== "import")) continue;
    // `export { x } from "./x"` is not one.
    const open = tokens.findLast((each, i) => i < index && /^(?:import|export)$/.test(each.token));
    if (open?.token === "import") end = at + length;
  }
  return end + /^(?:[^\S\n]*;)?(?:[^\S\n]*\/\/.*)?/.exec(text.slice(end))![0].length;
}

/** Whether someone answers a service in the application `folder`: who is chosen has to be there. */
const answersIn = (lock: Lock, folder: string, service: string) => {
  const who = lock.services?.[service];
  return (
    who === PROJECT_ANSWERS || (who !== undefined && !!lock.extensions[who]?.apps.includes(folder))
  );
};

/** Who can answer a service in a project: the extensions there that do, and the code of the project. */
export const answerersOf = (lock: Lock, service: string) => [
  ...Object.entries(lock.extensions).flatMap(([key, locked]) =>
    locked.answers?.some((answer) => answer.service === service) ? [key] : [],
  ),
  PROJECT_ANSWERS,
];

/** The services the extension `key` asks for, those the tool knows. */
export const servicesAskedBy = (lock: Lock, key: string) =>
  SERVICES.filter((service) => lock.extensions[key]?.asks?.includes(service));

/** The applications of the extension `key` where no one answers a service. */
export const unansweredIn = (lock: Lock, key: string, service: string) =>
  (lock.extensions[key]?.apps ?? []).filter((folder) => !answersIn(lock, folder, service));

/**
 * The services an extension may use in an application where no one answers: each call fails. An
 * extension answers where it is installed only.
 */
export function unanswered(lock: Lock) {
  return Object.entries(lock.extensions).flatMap(([key, { id, allows = [] }]) =>
    allows.flatMap((service) =>
      unansweredIn(lock, key, service).map((folder) => ({ key, id, service, folder })),
    ),
  );
}

/** Where the project answers a service in an application: a file of its own code. */
export const answerFile = (folder: string, service: string) =>
  `apps/${folder}/src/${service}.answer.ts`;

const FUNCTIONS: Record<(typeof SERVICES)[number], Record<string, string>> = {
  email: { send: "to, subject, text, html" },
  files: { save: "path, content", read: "path", link: "path, seconds", remove: "path" },
  notify: { send: "to, text" },
  ai: { ask: "question, context, output" },
};

/** The file the project fills in to answer a service: until then, each call fails and says so. */
export function answerTemplate(service: string) {
  const functions = FUNCTIONS[service as (typeof SERVICES)[number]];
  return [
    `import { ${service} } from "@repo/extension-sdk";`,
    "",
    `// What the extensions of the project ask of ${service} comes here (Project settings, Services).`,
    `const todo = () => {`,
    `  throw new Error("${service}.answer.ts answers nothing yet: write it");`,
    "};",
    "",
    `export default ${service}.answer({`,
    ...Object.entries(functions).flatMap(([name, fields]) => [
      `  // ${name}: async ({ ${fields} }) => { … }`,
      `  ${name}: todo,`,
    ]),
    "});",
    "",
  ].join("\n");
}
