import { describe, expect, it } from "vitest";

import { indexProject } from "./index";

const CONTROLLER = "apps/api/src/clients/clients.controller.ts";
const MAILER = "apps/api/src/mail/mailer.service.ts";

const controller = (
  inside: string,
  mailerImport = '"#src/mail/mailer.service"',
) => `import { Body, Controller, Post } from "@nestjs/common";
import { clientsTable, type Db } from "@repo/db";
import { Mailer } from ${mailerImport};

@Controller("clients")
export class ClientsController {
  constructor(
    private readonly db: Db,
    private readonly mailer: Mailer,
  ) {}

  @Post()
  async add(@Body() body: { name: string }) {
    await this.db.transaction(async (tx) => {
${inside}
    });
    return { ok: true };
  }
}
`;

const MAIL = `export class Mailer {
  async send(to: string) {
    await fetch("https://mail.example.com/send", { method: "POST", body: to });
  }

  async render(to: string) {
    return \`Hello \${to}\`;
  }

  async relay(to: string) {
    return this.send(to);
  }
}
`;

const codes = (files: { path: string; text: string }[]) =>
  indexProject(files)
    .problems.filter((problem) => problem.code === "http-in-transaction")
    .map((problem) => problem.path);

describe("a service that calls over HTTP, called in a transaction of a route", () => {
  const insert = "      await tx.insert(clientsTable).values({ name: body.name });";

  it("is flagged where the route calls it", () => {
    const files = [
      { path: CONTROLLER, text: controller(`${insert}\n      await this.mailer.send(body.name);`) },
      { path: MAILER, text: MAIL },
    ];
    expect(codes(files)).toEqual([CONTROLLER]);
    const sentence = JSON.stringify(indexProject(files).problems);
    expect(sentence).toContain("add: Mailer.send");
  });

  it("is not flagged when the method does not call over HTTP itself", () => {
    const files = [
      {
        path: CONTROLLER,
        text: controller(`${insert}\n      await this.mailer.render(body.name);`),
      },
      { path: MAILER, text: MAIL },
    ];
    expect(codes(files)).toEqual([]);
  });

  it("says nothing of a method that only calls another one: the index does not follow it", () => {
    const files = [
      {
        path: CONTROLLER,
        text: controller(`${insert}\n      await this.mailer.relay(body.name);`),
      },
      { path: MAILER, text: MAIL },
    ];
    expect(codes(files)).toEqual([]);
  });

  it("is not flagged outside of the transaction", () => {
    const text = controller(insert).replace(
      "    return { ok: true };",
      "    await this.mailer.send(body.name);\n    return { ok: true };",
    );
    expect(
      codes([
        { path: CONTROLLER, text },
        { path: MAILER, text: MAIL },
      ]),
    ).toEqual([]);
  });

  it("says nothing when the service file is not in the project", () => {
    const text = controller(`${insert}\n      await this.mailer.send(body.name);`);
    expect(codes([{ path: CONTROLLER, text }])).toEqual([]);
  });
});
