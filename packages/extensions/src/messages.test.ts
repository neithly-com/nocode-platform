import { describe, expect, it } from "vitest";

import { type Message, messageText, readMessage, saidOf } from "./messages";

describe("messages the console says in its own words (#1730)", () => {
  it.each<Message>([
    { code: "neededBy", needers: ["neithly-com--scope"], needed: "neithly-com--permissions" },
    {
      code: "neededBy",
      needers: ["neithly-com--scope", "neithly-com--profiles"],
      needed: "neithly-com--permissions",
    },
    { code: "brokenPlan", extension: "Named permissions" },
    { code: "missingPackage", package: "drizzle-orm", extension: "Basic Auth" },
    { code: "noDatabase" },
    { code: "sameRoute", key: "POST /auth/login", other: "GET /auth/me", route: "GET /a" },
    { code: "noRoute", key: "neithly-com--basic-auth", route: "GET /auth/gone" },
    { code: "spellingDropped", kept: "admin", dropped: "Admin" },
    { code: "noApplication" },
    { code: "notModule", id: "alice/go" },
    { code: "nameTaken", other: "Some other", id: "alice/go" },
    { code: "folderTaken", folder: "web", id: "alice/go" },
    {
      code: "wrongKind",
      folder: "web",
      kind: "Some kind",
      name: "Basic Auth",
      kinds: "Some kinds",
    },
    {
      code: "wrongKindSet",
      name: "Basic Auth",
      kinds: "Some kinds",
      folder: "web",
      kind: "Some kind",
    },
    { code: "hookTakes", point: "Some point", operation: "table" },
    { code: "noHookPointHook", where: "Some where", point: "Some point" },
    { code: "noHookPointProvider", where: "Some where", kind: "Some kind" },
    { code: "noHookPoint", where: "Some where", operation: "table", file: "Some file" },
    { code: "lacksFile", path: "apps/api/src/a.ts" },
    { code: "replaced", path: "apps/api/src/a.ts" },
    { code: "scopeNoRules" },
    { code: "scopeUnmarked", path: "apps/api/src/a.ts" },
    { code: "removedWithChanges", path: "apps/api/src/a.ts" },
    { code: "catalogKept", package: "Some package", kept: "Some kept", asked: "Some asked" },
    { code: "noManifest", folder: "web" },
    { code: "tableTaken", table: "posts_items", other: "Some other" },
    { code: "tableTwice", table: "posts_items" },
    { code: "notRenamable", table: "posts_items" },
    { code: "badTableName", table: "posts_items", name: "Basic Auth" },
    { code: "noColumn", table: "posts_items", column: "Some column" },
    { code: "badColumnName", table: "posts_items", name: "Basic Auth" },
    { code: "columnNotRenamable", table: "posts_items", column: "Some column" },
    { code: "columnTwice", table: "posts_items", name: "Basic Auth" },
    { code: "plugs", point: "Some point" },
    { code: "unplugs", point: "Some point" },
    { code: "overrideGone", route: "GET /a" },
    { code: "noExtension", key: "Some key" },
    { code: "sameObject", key: "Some key", other: "Some other", object: "Some object" },
    { code: "sameFunction", file: "Some file", other: "Some other", name: "Basic Auth" },
    { code: "routeTaken", key: "Some key", other: "Some other", route: "GET /a" },
    { code: "noAppModule", folder: "web" },
    { code: "noModuleImports", path: "apps/api/src/a.ts" },
    { code: "tableNotThere", path: "apps/api/src/a.ts", table: "posts_items" },
    { code: "keptImports", file: "Some file", folder: "web" },
    { code: "rulesMissing", path: "apps/api/src/a.ts" },
    { code: "rulesUnreadable", path: "apps/api/src/a.ts" },
    { code: "stillImports", app: "Some app", package: "Some package" },
    { code: "noProvider", name: "Basic Auth", capability: "Some capability" },
    { code: "stuck", name: "Basic Auth", version: "1.2.0", wanted: "Some wanted" },
    { code: "noneListed", id: "alice/go" },
    { code: "noRelease", id: "alice/go", wanted: "Some wanted" },
    { code: "tooMany", name: "Basic Auth", max: "20" },
    { code: "goingAway", name: "Basic Auth", version: "1.2.0", broken: "Some broken" },
    { code: "cycle", loop: "Some loop" },
    { code: "tooDeep", name: "Basic Auth", length: "Some length", max: "20" },
    { code: "unverified", name: "Basic Auth", id: "alice/go" },
    {
      code: "saysCannot",
      name: "Basic Auth",
      other: "Some other",
      reason: "both write the same table.",
    },
    {
      code: "cannot",
      name: "Basic Auth",
      other: "Some other",
      reason: "both write the same table.",
    },
    { code: "exclusive", names: "Some names", capability: "Some capability" },
    { code: "missingExtension", name: "Basic Auth", needed: "alice/base" },
    {
      code: "wrongRange",
      name: "Basic Auth",
      needed: "alice/base",
      range: "Some range",
      version: "1.2.0",
    },
    { code: "noGiver", name: "Basic Auth", capability: "Some capability" },
    { code: "chooseGiver", capability: "Some capability" },
    { code: "importFirst", id: "alice/go", version: "1.2.0" },
    { code: "nothingToChange" },
    { code: "pendingImports", ids: "Some ids" },
    { code: "githubUnread", name: "Basic Auth" },
    { code: "typedCallsCut" },
    { code: "stepStillCalls", path: "apps/api/src/a.ts", step: "load", call: "Some call" },
    { code: "stillCalls", path: "apps/api/src/a.ts", call: "Some call" },
    { code: "stillUses", path: "apps/api/src/a.ts", event: "payment-received" },
    { code: "noEngine", folder: "web", id: "acme/stripe" },
    {
      code: "eventField",
      name: "Basic Auth",
      version: "1.2.0",
      field: "amount",
      event: "payment-received",
    },
    { code: "eventContent", name: "Basic Auth", version: "1.2.0", event: "payment-received" },
    {
      code: "eventKept",
      name: "Basic Auth",
      version: "1.2.0",
      event: "payment-received",
      files: "apps/api/src/a.ts, apps/api/src/b.ts",
    },
    { code: "eventMaybeKept", name: "Basic Auth", version: "1.2.0", event: "payment-received" },
    { code: "callsCut" },
  ])("reads back what it writes: $code", (message) => {
    expect(readMessage(messageText(message))).toEqual(message);
  });

  it("gives a code to the sentences it knows, and leaves the others out", () => {
    const text = messageText({ code: "noDatabase" });
    expect(saidOf(["A sentence of its own", text])).toEqual([
      { text, message: { code: "noDatabase" } },
    ]);
  });

  it("reads nothing in another sentence", () => {
    expect(readMessage("A sentence of its own")).toBeUndefined();
  });
});
