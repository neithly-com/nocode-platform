import { Body, Controller, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createOpenApiDocument } from "#src/app.setup";
import { Route } from "#src/routes/route";

const item = z.object({ name: z.string() });
type Item = z.output<typeof item>;

@Controller("things")
class ThingsController {
  @Route.get(undefined, { access: "reader", returns: { schema: item, id: "Thing" } })
  read() {
    return { name: "a" };
  }

  @Route.post(undefined, {
    returns: { schema: item, id: "Thing" },
    errors: { 403: "Not for a key" },
  })
  make(@Body({ schema: item }) body: Item) {
    return body;
  }

  @Route.get("go", { returns: { redirect: "To elsewhere" } })
  go() {}

  @Route.get("image", { returns: { raw: "The image" }, errors: { 404: "No image" } })
  image() {}

  @Route.delete(":id", { returns: { none: "Gone" }, errors: { 404: "No such thing" } })
  remove() {}
}

@Module({ controllers: [ThingsController] })
class ThingsModule {}

describe("Route", () => {
  it("writes what a route answers and refuses in the OpenAPI document", async () => {
    const app = await NestFactory.create(ThingsModule, { preview: true, logger: false });
    const paths = createOpenApiDocument(app).paths ?? {};
    await app.close();

    const read = paths["/things"]?.get?.responses;
    expect(Object.keys(read ?? {})).toEqual(["200"]);
    const make = paths["/things"]?.post?.responses;
    expect(Object.keys(make ?? {}).sort()).toEqual(["201", "403"]);
    // A redirect says its 302 and no body; a raw answer says its 200 and no schema.
    expect(Object.keys(paths["/things/go"]?.get?.responses ?? {})).toEqual(["302"]);
    expect(Object.keys(paths["/things/image"]?.get?.responses ?? {}).sort()).toEqual([
      "200",
      "404",
    ]);
    const remove = paths["/things/{id}"]?.delete?.responses;
    expect(Object.keys(remove ?? {}).sort()).toEqual(["204", "404"]);
  });
});
