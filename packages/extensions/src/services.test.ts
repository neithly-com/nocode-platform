import { describe, expect, it } from "vitest";

import {
  type InstallInput,
  LOCK_FILE,
  planInstall,
  planInstallSet,
  planRemove,
  planRemoveSet,
  planServices,
  readLock,
} from "./apply";
import { buildPlans } from "./build";
import { extensionSchema } from "./extension";
import { messageText } from "./messages";
import { serviceAnswered, servicesAsked, withOwnServices } from "./services";

// The services an extension asks of the project (ADR 0104): what its text says, and who answers.

const PROJECT: Record<string, string> = {
  "pnpm-workspace.yaml": "catalog:\n  zod: ^4.6.7\n",
  ...Object.fromEntries(
    ["api", "shipping"].flatMap((folder) => [
      [`apps/${folder}/package.json`, `{ "name": "${folder}" }\n`],
      [
        `apps/${folder}/src/app.module.ts`,
        `import { Module } from "@nestjs/common";\n\n@Module({ imports: [] })\nexport class AppModule {}\n`,
      ],
    ]),
  ),
};
const LIST = "apps/api/src/extensions.ts";

const ASKS = {
  "src/receipt.ts": `import { email } from "@neithly-com/sdk";\n\nexport const send = email.send;\n`,
};
const ANSWERS = {
  "src/smtp.answer.ts": `import { email } from "@neithly-com/sdk";\n\nexport default email.answer({ send: () => {} });\n`,
};

const inputOf = (
  project: Record<string, string>,
  id: string,
  files: Record<string, string>,
  { version = "1.0.0", folder = "api", allow = ["email"] } = {},
): InstallInput => ({
  extension: extensionSchema.parse({
    manifest: 2,
    kind: "module",
    id,
    name: id,
    version,
    targets: ["nestjs"],
  }),
  plan: buildPlans({ id, targets: ["nestjs"] }, files).plans[0]!.plan,
  settings: {},
  allow,
  apps: [{ folder, kind: "nestjs" }],
  source: { repository: id, folder: "", commit: "c".repeat(40) },
  extensionFile: (path) => files[path],
  projectFile: (path) => project[path],
  sdkFiles: [{ path: "src/index.ts", content: "export {};\n" }],
});

function applied(
  project: Record<string, string>,
  { changes, problems }: ReturnType<typeof planServices>,
) {
  expect(problems).toEqual([]);
  const next = { ...project };
  for (const { path, content } of changes) {
    if (content === null) delete next[path];
    else next[path] = content;
  }
  return next;
}
const add = (
  project: Record<string, string>,
  ...input: Parameters<typeof inputOf> extends [unknown, ...infer Rest] ? Rest : never
) => {
  const result = planInstall(inputOf(project, ...input));
  return { ...result, after: applied(project, result) };
};
const reading = (project: Record<string, string>) => ({
  projectFile: (path: string) => project[path],
  sdkFiles: [{ path: "src/index.ts", content: "export {};\n" }],
});
const choose = (project: Record<string, string>, services: Record<string, string | null>) => {
  const result = planServices({ services, ...reading(project) });
  return { ...result, after: applied(project, result) };
};
const servicesOf = (project: Record<string, string>) => readLock(project[LOCK_FILE]).services;
const missing = (id: string, folder = "api") =>
  messageText({ code: "serviceMissing", id, service: "email", folder });

describe("the text of an extension", () => {
  it.each([
    [`import { email } from "@neithly-com/sdk";`, ["email"]],
    [
      `import "./types";\nimport { route, files as kept, ai } from "@repo/extension-sdk";`,
      ["files", "ai"],
    ],
    [`import {\n  notify,\n  route,\n} from '@neithly-com/sdk'`, ["notify"]],
    [`import { email } from "./email";\nimport { route } from "@neithly-com/sdk";`, []],
    [`// import { email } from "@neithly-com/sdk";\nexport const email = "ada@example.com";`, []],
  ])("says what it asks for by its imports: %j", (text, services) => {
    expect(servicesAsked("src/a.ts", text)).toEqual(services);
  });

  it("asks for nothing by a test, nor for what it answers", () => {
    expect(servicesAsked("src/a.test.ts", ASKS["src/receipt.ts"])).toEqual([]);
    expect(servicesAsked("src/smtp.answer.ts", ANSWERS["src/smtp.answer.ts"])).toEqual([]);
    const both = `import { email as mail, files } from "@neithly-com/sdk";\nexport default mail.answer({});`;
    expect(serviceAnswered(both)).toBe("email");
    expect(servicesAsked("src/smtp.answer.ts", both)).toEqual(["files"]);
    expect(serviceAnswered("export default other.answer({});")).toBeUndefined();
  });

  it.each([
    `import * as sdk from "@neithly-com/sdk";`,
    `export { files } from "@neithly-com/sdk";`,
    `export * from "@repo/extension-sdk";`,
    `export * as sdk from "@neithly-com/sdk";`,
    `const { files } = await import("@neithly-com/sdk");`,
  ])("is refused when a service cannot be read in it: %s", (text) => {
    const { problems } = buildPlans({ id: "acme/stripe" }, { "src/sdk.ts": text });
    expect(problems).toEqual([expect.stringMatching(/^src\/sdk\.ts: it takes the SDK whole/)]);
  });

  it("may hand on what is no service, and use the other parts of the SDK", () => {
    const text = `export { error } from "@neithly-com/sdk";\nimport { files, reply } from "@neithly-com/sdk";\nimport * as all from "./files";\n`;
    expect(buildPlans({ id: "acme/stripe" }, { "src/a.ts": text }).problems).toEqual([]);
  });

  it("makes a plan, and names an answer that says no service", () => {
    const { plans, problems } = buildPlans(
      { id: "acme/stripe" },
      { ...ASKS, ...ANSWERS, "src/x.answer.ts": "export default 1;\n" },
    );
    expect(plans[0]!.plan.operations.slice(1)).toEqual([
      { op: "ask", service: "email" },
      { op: "answer", service: "email", file: "src/smtp.answer.ts" },
    ]);
    expect(problems).toEqual([expect.stringMatching(/^src\/x\.answer\.ts: no export default/)]);
  });
});

const NOTE =
  "// What this extension asks of the project, which agrees to it in Project settings, Services.";

describe("what an extension asks, in the project", () => {
  it("carry its key, wherever its imports are", () => {
    const text = [
      `import { z } from "zod";`,
      "",
      `import { files as kept, route } from "@neithly-com/sdk";`,
      `import {`,
      `  a,`,
      `} from "./a";`,
      "",
      `export default kept;`,
      "",
    ].join("\n");
    expect(withOwnServices(text, "acme--stripe")).toBe(
      [
        `import { z } from "zod";`,
        "",
        `import { files as projectFiles, route } from "@neithly-com/sdk";`,
        `import {`,
        `  a,`,
        `} from "./a";`,
        "",
        NOTE,
        `const kept = projectFiles.of("acme--stripe");`,
        "",
        `export default kept;`,
        "",
      ].join("\n"),
    );
  });

  it.each([
    [
      `import { /* those of the shop */ files } from "@neithly-com/sdk";`,
      `import { /* those of the shop */ files as projectFiles } from "@neithly-com/sdk";`,
    ],
    [
      `import { z } from "zod"; import { route, files } from "@neithly-com/sdk"; // both`,
      `import { z } from "zod"; import { route, files as projectFiles } from "@neithly-com/sdk"; // both`,
    ],
    [
      `import { files } from "@neithly-com/sdk";\n// Not export default files.answer(…)`,
      `import { files as projectFiles } from "@neithly-com/sdk";`,
      "// Not export default files.answer(…)",
    ],
  ])("carry its key however the import is written: %j", (text, imports, rest = "") => {
    expect(withOwnServices(text, "acme--stripe")).toBe(
      `${imports}\n\n${NOTE}\nconst files = projectFiles.of("acme--stripe");\n${rest}`,
    );
  });

  it("are left alone in the answer of who keeps them, and where there is none", () => {
    const answer = `import { files } from "@neithly-com/sdk";\n\nexport default files.answer({});\n`;
    expect(withOwnServices(answer, "acme--s3")).toBe(answer);
    const other = `import { route } from "@neithly-com/sdk";\nimport { email } from "./email";\n`;
    expect(withOwnServices(other, "acme--stripe")).toBe(other);
    // Who sends the e-mails asks for the files of the project as any other.
    const both = `import { email, files } from "@neithly-com/sdk";\n\nexport default email.answer({});\n`;
    expect(withOwnServices(both, "acme--smtp")).toBe(
      `import { email, files as projectFiles } from "@neithly-com/sdk";\n\n${NOTE}\nconst files = projectFiles.of("acme--smtp");\n\nexport default email.answer({});\n`,
    );
  });
});

describe("who may use a service", () => {
  const allowed = (project: Record<string, string>, key = "acme--stripe") =>
    readLock(project[LOCK_FILE]).extensions[key]!.allows;
  const notAllowed = (service: string) =>
    messageText({ code: "serviceNotAllowed", id: "acme/stripe", service });

  it("is an extension the person agreed to, one service at a time", () => {
    const without = add(PROJECT, "acme/stripe", ASKS, { allow: [] });
    expect(without.warnings).toEqual([notAllowed("email")]);
    expect(allowed(without.after)).toBeUndefined();
    expect(without.after[LIST]).not.toContain("allows:");
    expect(without.after["packages/acme--stripe/src/receipt.ts"]).toContain(
      `const email = projectEmail.of("acme--stripe");`,
    );

    const agreed = planServices({
      allows: { "acme--stripe": ["email"] },
      ...reading(without.after),
    });
    // It may call it now, and no one is there to answer.
    expect(agreed.warnings).toEqual([missing("acme/stripe")]);
    const after = applied(without.after, agreed);
    expect(allowed(after)).toEqual(["email"]);
    expect(after[LIST]).toContain(`allows: ["email"],`);

    const refused = planServices({ allows: { "acme--stripe": [] }, ...reading(after) });
    expect(applied(after, refused)[LIST]).not.toContain("allows:");
  });

  it("keeps the agreement at an update, which waits for one for a new service only", () => {
    const { after } = add(add(PROJECT, "acme/smtp", ANSWERS).after, "acme/stripe", ASKS);
    const more = {
      ...ASKS,
      "src/keep.ts": `import { files } from "@neithly-com/sdk";\nexport const keep = files.save;\n`,
    };
    const updated = add(after, "acme/stripe", more, { version: "1.1.0", allow: [] });
    expect(updated.warnings).toEqual([notAllowed("files")]);
    expect(allowed(updated.after)).toEqual(["email"]);
    // Said once: left refused, it is not asked again. No longer asked for, it is no longer agreed to.
    const next = add(updated.after, "acme/stripe", more, { version: "1.2.0", allow: [] });
    expect(next.warnings).toEqual([]);
    const less = add(next.after, "acme/stripe", { "src/a.ts": "export {};\n" }, { allow: [] });
    expect(allowed(less.after)).toBeUndefined();
  });

  it("cannot be one that does not ask for it", () => {
    const { after } = add(PROJECT, "acme/stripe", ASKS);
    for (const [id, service] of [
      ["acme--stripe", "files"],
      ["acme--gone", "email"],
    ] as const) {
      expect(planServices({ allows: { [id]: [service] }, ...reading(after) })).toMatchObject({
        changes: [],
        problems: [messageText({ code: "notAsked", id, service })],
      });
    }
  });
});

describe("who answers a service", () => {
  it("is nobody at first: the install goes on, and says each call fails", () => {
    const { warnings, after } = add(PROJECT, "acme/stripe", ASKS);
    expect(warnings).toEqual([missing("acme/stripe")]);
    expect(servicesOf(after)).toBeUndefined();
    expect(readLock(after[LOCK_FILE]).extensions["acme--stripe"]!.asks).toEqual(["email"]);
    // An older tool would drop what it asks for as it writes the file back.
    expect(JSON.parse(after[LOCK_FILE]!).version).toBe(7);
  });

  it("is the first extension that can, and the choice of the project after", () => {
    const { after: asked } = add(PROJECT, "acme/stripe", ASKS);
    const first = add(asked, "acme/smtp", ANSWERS);
    expect(first.warnings).toEqual([]);
    expect(servicesOf(first.after)).toEqual({ email: "acme--smtp" });
    expect(first.after[LIST]).toContain(`from "@repo/acme--smtp/src/smtp.answer";`);
    expect(first.after[LIST]).toContain("    answers: [acmeSmtp0],");

    const second = add(first.after, "acme/resend", ANSWERS);
    expect(servicesOf(second.after)).toEqual({ email: "acme--smtp" });
    expect(second.after[LIST]).not.toContain("@repo/acme--resend/src/smtp.answer");

    // Nobody, chosen: the next version of one that could answer already does not undo it.
    const nobody = choose(second.after, { email: null });
    const updated = add(nobody.after, "acme/smtp", { ...ANSWERS, "src/more.ts": "export {};\n" });
    expect(servicesOf(updated.after)).toBeUndefined();

    const { after } = choose(second.after, { email: "acme--resend" });
    expect(after[LIST]).toContain("@repo/acme--resend/src/smtp.answer");
    expect(after[LIST]).not.toContain("@repo/acme--smtp/src/smtp.answer");
  });

  it("is the code of the project, in a file it fills in and that is never written again", () => {
    const { after: asked } = add(PROJECT, "acme/stripe", ASKS);
    const { after, warnings } = choose(asked, { email: "project" });
    expect(warnings).toEqual([]);
    const file = "apps/api/src/email.answer.ts";
    expect(after[file]).toContain("export default email.answer({");
    expect(after["apps/shipping/src/email.answer.ts"]).toBeUndefined();
    expect(after[LIST]).toContain(`import emailAnswer from "#src/email.answer";`);
    expect(after[LIST]).toContain(`{ slug: "project", settings: {}, answers: [emailAnswer] },`);

    const written = { ...after, [file]: "// ours\n" };
    const both = add(written, "acme/shop", ASKS, { folder: "shipping" });
    expect(both.after[file]).toBe("// ours\n");
    expect(both.after["apps/shipping/src/email.answer.ts"]).toContain("email.answer({");
    // Nobody any more: its file is the project's to remove.
    const none = choose(both.after, { email: null });
    expect(none.warnings).toEqual([missing("acme/stripe"), missing("acme/shop", "shipping")]);
    expect(none.after[file]).toBe("// ours\n");
    expect(none.after[LIST]).not.toContain("emailAnswer");
  });

  it("answers in the applications it is installed on only", () => {
    const { after } = add(PROJECT, "acme/smtp", ANSWERS);
    expect(add(after, "acme/stripe", ASKS, { folder: "shipping" }).warnings).toEqual([
      missing("acme/stripe", "shipping"),
    ]);
  });

  it("is said gone when it is removed, or no longer answers", () => {
    const { after } = add(add(PROJECT, "acme/stripe", ASKS).after, "acme/smtp", ANSWERS);
    const removed = planRemove({ slug: "acme--smtp", deleteTables: false, ...reading(after) });
    expect(removed.warnings).toEqual([missing("acme/stripe")]);
    expect(servicesOf(applied(after, removed))).toBeUndefined();

    const updated = add(after, "acme/smtp", { "src/a.ts": "export {};\n" }, { version: "2.0.0" });
    expect(updated.warnings).toEqual([missing("acme/stripe")]);
    expect(servicesOf(updated.after)).toBeUndefined();
  });

  it("is judged once for extensions added or removed together", () => {
    const together = planInstallSet([
      inputOf(PROJECT, "acme/stripe", ASKS),
      inputOf(PROJECT, "acme/smtp", ANSWERS),
    ]);
    expect(together.warnings).toEqual([]);
    const after = applied(PROJECT, together);
    const imported = () => false;
    const remove = (slug: string) => ({ slug, deleteTables: false, imported, ...reading(after) });
    expect(planRemoveSet([remove("acme--smtp"), remove("acme--stripe")]).warnings).toEqual([]);
  });

  it("cannot be an extension that does not answer it, nor of a service the tool has not", () => {
    const { after } = add(PROJECT, "acme/stripe", ASKS);
    const chosen = (services: Record<string, string>) =>
      planServices({ services, ...reading(after) });
    for (const [service, who] of [
      ["email", "acme--stripe"],
      ["email", "acme--gone"],
      ["pigeon", "project"],
    ] as const) {
      expect(chosen({ [service]: who })).toMatchObject({
        changes: [],
        problems: [messageText({ code: "cannotAnswer", who, service })],
      });
    }
  });
});
