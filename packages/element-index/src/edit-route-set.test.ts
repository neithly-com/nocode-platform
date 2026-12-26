import { describe, expect, it } from "vitest";

import type { ControllerEdit } from "./edit-controller";
import { applyChanges, editWorkflow, readFile } from "./index";

// What a route says of itself that is not its code: who may call it, the status of its answer,
// its method and its path (the Settings tab of a route). Each write leaves a file the reader
// reads again as the route that was asked for.

const PATH = "apps/api/src/clients/clients.controller.ts";
const FILE = `import { Body, Controller, Get, Param, Post } from "@nestjs/common";

@Controller("clients")
export class ClientsController {
  @Get()
  async list() {
    return [];
  }

  @Get(":id")
  async read(@Param("id") id: string) {
    return { id };
  }

  @Post()
  async create(@Body() body: object) {
    return body;
  }
}
`;
const made = (edit: Omit<Extract<ControllerEdit, { kind: "route-set" }>, "kind">, text = FILE) => {
  const result = editWorkflow(PATH, text, { kind: "route-set", ...edit });
  return "refused" in result ? { refused: result.refused } : applyChanges(text, result.changes);
};
const flow = (text: string, name: string) =>
  readFile(PATH, text).flows?.find((each) => each.name === name);

describe("who may call a route", () => {
  it("guards it with the key, a signed-in user of some roles, or no one, and reads it again", () => {
    const key = made({ route: "GET /clients", access: "key" }) as string;
    expect(key).toContain("@ForKey()\n  @Get()");
    expect(key).toContain('import { ForKey } from "#src/apps/api-key.guard"');
    expect(flow(key, "GET /clients")).toMatchObject({ access: "key" });
    const user = made({ route: "GET /clients", access: "user", roles: ["admin"] }, key) as string;
    expect(user).toContain('@ForUser({ roles: ["admin"] })');
    expect(user).not.toContain("@ForKey()");
    expect(flow(user, "GET /clients")).toMatchObject({ access: "user", roles: ["admin"] });
    const open = made({ route: "GET /clients", access: "public" }, user) as string;
    expect(open).not.toContain("@For");
    expect(flow(open, "GET /clients")).toMatchObject({ access: "public" });
  });

  it("leaves the other routes alone", () => {
    const written = made({ route: "GET /clients", access: "key" }) as string;
    expect(flow(written, "GET /clients/:id")).toMatchObject({ access: "public" });
  });

  it("refuses a route whose controller guards them all", () => {
    const guarded = FILE.replace('@Controller("clients")', '@ForKey()\n@Controller("clients")');
    expect(made({ route: "GET /clients", access: "public" }, guarded)).toHaveProperty("refused");
  });
});

describe("the status of the answer", () => {
  it("writes @HttpCode, and takes it off for the one Nest gives", () => {
    const written = made({ route: "POST /clients", status: 202 }) as string;
    expect(written).toContain("@HttpCode(202)\n  @Post()");
    expect(written).toContain("HttpCode");
    expect(flow(written, "POST /clients")).toMatchObject({ status: 202 });
    const natural = made({ route: "POST /clients", status: 201 }, written) as string;
    expect(natural).not.toContain("HttpCode(");
    expect(flow(natural, "POST /clients")).toMatchObject({ status: 201 });
    expect(flow(FILE, "GET /clients")).toMatchObject({ status: 200 });
  });

  it("refuses a status that is not a success", () => {
    expect(made({ route: "POST /clients", status: 404 })).toHaveProperty("refused");
  });
});

describe("the method and the path", () => {
  it("changes the path under the controller, keeping its parameters", () => {
    const written = made({ route: "GET /clients/:id", path: "/clients/:id/profile" }) as string;
    expect(written).toContain('@Get(":id/profile")');
    expect(flow(written, "GET /clients/:id/profile")).toBeDefined();
    expect(flow(written, "GET /clients/:id")).toBeUndefined();
  });

  it("changes the method, and the natural status follows it", () => {
    const written = made({ route: "POST /clients", method: "PUT" }) as string;
    expect(written).toContain("@Put()");
    expect(written).toMatch(/import \{[^}]*\bPut\b[^}]*\} from "@nestjs\/common"/);
    expect(flow(written, "PUT /clients")).toMatchObject({ status: 200 });
  });

  it("refuses a path that leaves the controller, changes the parameters, or takes another route's", () => {
    expect(made({ route: "GET /clients", path: "/orders" })).toHaveProperty("refused");
    expect(made({ route: "GET /clients/:id", path: "/clients/:name" })).toHaveProperty("refused");
    expect(made({ route: "GET /clients/:id", path: "clients" })).toHaveProperty("refused");
    expect(made({ route: "POST /clients", method: "GET" })).toHaveProperty("refused");
  });
});
