import { readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

// What the editor offers as an extension is written: the completions of TypeScript, asked in an
// extension of its own folder (`fixtures/author`), whose types `typecheck` also checks.

const FOLDER = join(import.meta.dirname, "../fixtures/author");
const FILE = join(FOLDER, "src/typed.ts");
const HEAD = `import { error, event, field, node, route, workflow } from "@neithly-com/sdk";
import { z } from "zod";
import "./users.table";
`;

let service: ts.LanguageService;
let text = "";
let version = 0;

beforeAll(() => {
  const read = ts.readConfigFile(join(FOLDER, "tsconfig.json"), (path) => ts.sys.readFile(path));
  const { options, fileNames } = ts.parseJsonConfigFileContent(read.config, ts.sys, FOLDER);
  service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getScriptFileNames: () => [...fileNames, FILE],
    getScriptVersion: (path) => (path === FILE ? String(version) : "1"),
    getScriptSnapshot: (path) => {
      if (path === FILE) return ts.ScriptSnapshot.fromString(text);
      return ts.sys.fileExists(path)
        ? ts.ScriptSnapshot.fromString(readFileSync(path, "utf8"))
        : undefined;
    },
    getCurrentDirectory: () => FOLDER,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: (path) => path === FILE || ts.sys.fileExists(path),
    readFile: (path) => ts.sys.readFile(path),
    readDirectory: (...asked) => ts.sys.readDirectory(...asked),
    directoryExists: (path) => ts.sys.directoryExists(path),
    getDirectories: (path) => ts.sys.getDirectories(path),
  });
});

/** The names offered where `code` has a `|`, those of the place and not the words of the language. */
function offered(code: string) {
  const at = HEAD.length + code.indexOf("|");
  text = HEAD + code.replace("|", "");
  version += 1;
  const found = service.getCompletionsAtPosition(FILE, at, {});
  if (found?.isGlobalCompletion) return [];
  return (found?.entries ?? []).map((entry) => entry.name.replaceAll('"', "")).toSorted();
}

const inRoute = (parameter: string, body = "") =>
  `export default route.post("/shops/:shopId/orders/:orderId",
  { access: "user", body: { email: z.email(), age: z.number() } },
  async (${parameter}) => { ${body} });`;

describe("the editor", { timeout: 30_000 }, () => {
  it("offers what a route is given, and nothing else", () => {
    expect(offered(inRoute("{ | }"))).toEqual(
      ["body", "db", "emit", "error", "headers", "params", "query", "request", "settings", "user"], //
    );
  });

  it("offers the fields of the body, the names of the path and those of the person", () => {
    expect(offered(inRoute("{ body }", "body.|"))).toEqual(["age", "email"]);
    expect(offered(inRoute("{ params }", "params.|"))).toEqual(["orderId", "shopId"]);
    expect(offered(inRoute("{ user }", "user.|"))).toEqual(["id", "roles"]);
  });

  it("offers the settings of the extension by their names, each with its values", () => {
    expect(offered(inRoute("{ settings }", "settings.|"))).toEqual([
      "hashing",
      "registration",
      "secret",
      "tokenTtl",
    ]);
    expect(offered(inRoute("{ settings }", 'settings.hashing === "|"'))).toEqual([
      "argon2",
      "scrypt",
    ]);
  });

  it("offers the requests of the database in an extension with a table", () => {
    expect(offered(inRoute("{ db }", "db.|"))).toEqual(
      expect.arrayContaining(["delete", "insert", "select", "transaction", "update"]),
    );
  });

  it("offers the options of a route, and who may call it", () => {
    expect(offered(`route.post("/a", { access: "public", | }, () => 1);`)).toEqual([
      "body",
      "errors",
      "headers",
      "limit",
      "output",
      "params",
      "query",
      "status",
      "summary",
    ]);
    expect(offered(`route.post("/a", { access: "|" }, () => 1);`)).toEqual([
      "key",
      "public",
      "user",
    ]);
  });

  it("offers what a node is given, and the fields of its input", () => {
    const inNode = (parameter: string, body = "") =>
      `node("Hash", { input: { password: field("Password", z.string()) } }, async (${parameter}) => { ${body} });`;
    expect(offered(inNode("{ | }"))).toEqual(["caller", "db", "emit", "input", "settings"]);
    expect(offered(inNode("{ input }", "input.|"))).toEqual(["password"]);
  });

  it("offers the fields of the event sent", () => {
    const sent = inRoute("{ emit }", "await emit(paid, { | });");
    const paid = `const paid = event("Paid", { orderId: z.string(), amount: z.number() });\n`;
    expect(offered(paid + sent)).toEqual(["amount", "orderId"]);
  });

  it("offers what a workflow is given, the fields of its event and the options of a step", () => {
    const paid = `const paid = event("Paid", { orderId: z.string(), amount: z.number() });\n`;
    const inWorkflow = (parameter: string, body = "") =>
      `${paid}workflow("Thank", { on: paid }, async (${parameter}) => { ${body} });`;
    expect(offered(inWorkflow("{ | }"))).toEqual(
      ["db", "emit", "input", "settings", "sleep", "step"], //
    );
    expect(offered(inWorkflow("{ input }", "input.|"))).toEqual(["amount", "orderId"]);
    expect(offered(inWorkflow("{ step }", 'await step("Send", () => 1, { | });'))).toEqual(
      ["attempts", "key"], //
    );
  });

  it("offers the times a workflow may start at", () => {
    expect(offered(`workflow("Clean", { every: "|" }, () => 1);`)).toEqual(
      expect.arrayContaining(["hour", "15 minutes"]),
    );
  });
});
