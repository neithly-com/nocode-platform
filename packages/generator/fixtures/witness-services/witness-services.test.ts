// Copied into the API of the project once the extension that asks for services is added to it.
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";

import { startApp } from "#src/testing";

let app: INestApplication;
beforeAll(async () => {
  app = await startApp();
});
afterAll(() => app.close());

const write = (text: string) =>
  request(app.getHttpServer()).post("/letters").send({ to: "ada@example.com", text });

it("reaches who answers a service, with a path of the extension that asks", async () => {
  const { body } = await write("Hello");
  expect(body).toEqual({
    link: "https://files.example.com/nocode--letters/ada@example.com.txt?seconds=3600",
  });
});

it("fails as long as the project has not written its answer", async () => {
  expect((await write("send")).status).toBe(500);
});
