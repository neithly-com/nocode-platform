import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

describe("the licences distributed with the image", () => {
  // The licence files are copies, named by the version they come from: a new version of the
  // program may change its licence, so whoever raises it reads it again.
  it("keeps the licences of the versions the image copies", async () => {
    const dockerfile = await read("Dockerfile");

    expect(dockerfile).toContain("FROM valkey/valkey:9.1.3 AS valkey");
    expect(dockerfile).toContain("FROM caddy:2.11.7-alpine AS caddy");
    expect(await read("docker/licenses/valkey.txt")).toContain(
      "SPDX-License-Identifier: BSD-3-Clause",
    );
    expect(await read("docker/licenses/caddy.txt")).toContain("Apache License");
    // Written by `node scripts/binary-licences.ts`, to run again with a new version.
    expect(await read("docker/licenses/valkey-deps.txt")).toContain("compiled into Valkey 9.1.3.");
    expect(await read("docker/licenses/caddy-modules.txt")).toContain(
      "compiled into Caddy 2.11.7.",
    );
    expect(dockerfile).toContain("COPY docker/licenses /app/licenses");
  });

  // Apache-2.0, section 4 (d): the notice goes with the console, which bundles ECharts.
  it("serves the notice of the ECharts of the console", async () => {
    const notice = await read("apps/web/node_modules/echarts/NOTICE");

    expect(await read("apps/web/public/notices.txt")).toBe(notice);
  });
});

describe("the licences of the packages of npm", () => {
  // The owner put the SDK alone under MIT: the command is the tool, and keeps its licence.
  it("gives the SDK the MIT licence, and leaves the command that of the tool", async () => {
    const licence = async (name: string) =>
      (JSON.parse(await read(`packages/${name}/package.json`)) as { license: string }).license;

    expect(await licence("extension-sdk")).toBe("MIT");
    expect(await read("packages/extension-sdk/LICENSE")).toMatch(/^MIT License\n/);
    expect(await licence("cli")).toBe("LicenseRef-PolyForm-Internal-Use-1.0.0");
    expect(await read("LICENSING.md")).toContain("[MIT License](packages/extension-sdk/LICENSE)");
  });
});

describe("the licences distributed with the desktop application", () => {
  it("installs the licence of the tool with it", async () => {
    const config = await read("apps/desktop/electron-builder.yml");

    expect(config).toContain("from: ../../LICENSE\n    to: LICENSE\n");
    expect(config).toContain("from: ../../LICENSING.md");
  });
});
