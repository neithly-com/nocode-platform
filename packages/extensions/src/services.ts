import { importsOf, tokensOf } from "./event-files";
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
  const local = /\bexport\s+default\s+([\w$]+)\s*\.\s*answer\s*\(/.exec(text)?.[1];
  return importedIn(text).find((each) => each.local === local)?.service;
}

/** The services a file asks for: those it imports, but the one it answers. */
export function servicesAsked(file: string, text: string): string[] {
  if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) return [];
  const answered = file.endsWith(".answer.ts") ? serviceAnswered(text) : undefined;
  return importedIn(text)
    .map((each) => each.service)
    .filter((service) => service !== answered);
}

/** The `import` statements at the start of a line, with what ends them. */
const IMPORT = /^import\b[^;"']*(?:\bfrom\s*)?(["'])[^"'\n]+\1[^\S\n]*;?[^\S\n]*(?:\/\/.*)?$/gm;

/**
 * A file of the extension `key` that keeps files, as a project holds it: `files` is made of `filesOf`
 * with its key, so that the files of two extensions never meet. As the start of the name of a table,
 * it is written in the code, where a person reads it.
 */
export function withOwnFiles(text: string, key: string) {
  const kept = importedIn(text).find((each) => each.service === "files");
  if (!kept) return text;
  // An answer is given for everybody: it is the service itself that it needs.
  if (serviceAnswered(text) === "files") return text;
  const said = kept.local === "files" ? "files" : `files\\s+as\\s+${RegExp.escape(kept.local)}`;
  let end = 0;
  const renamed = text.replace(IMPORT, (statement) =>
    /["'](?:@neithly-com\/sdk|@repo\/extension-sdk)["']/.test(statement)
      ? statement.replace(new RegExp(`(?<=[{,]\\s*)${said}(?=\\s*[,}])`), "filesOf")
      : statement,
  );
  if (renamed === text) return text;
  for (const found of renamed.matchAll(IMPORT)) end = found.index + found[0].length;
  const own = `\n\n// The files of this extension, apart from those of the others.\nconst ${kept.local} = filesOf(${JSON.stringify(key)});`;
  return `${renamed.slice(0, end)}${own}${renamed.slice(end)}`;
}

/** Whether `key` answers a service in the application `folder`. */
const answersIn = (lock: Lock, folder: string, service: string) => {
  const who = lock.services?.[service];
  return (
    who === PROJECT_ANSWERS || (who !== undefined && !!lock.extensions[who]?.apps.includes(folder))
  );
};

/**
 * The services an extension asks for in an application where no one answers: each call fails. An
 * extension answers where it is installed only.
 */
export function unanswered(lock: Lock) {
  return Object.entries(lock.extensions).flatMap(([key, locked]) =>
    (locked.asks ?? []).flatMap((service) =>
      locked.apps
        .filter((folder) => !answersIn(lock, folder, service))
        .map((folder) => ({ key, id: locked.id, service, folder })),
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
