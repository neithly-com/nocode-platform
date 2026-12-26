import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { envOf, freePort, rolesScript, writeEnvFiles } from "#src/dev-database";
import { binariesPackage, binariesVersion } from "#src/postgres-binaries";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

const urls = {
  rw: "postgres://app_rw:RW@127.0.0.1:54329/app",
  ro: "postgres://app_ro:RO@127.0.0.1:54329/app",
};

describe("the .env files of the test project", () => {
  it("puts the database and fresh keys in what an .env.example leaves empty, and keeps the rest", () => {
    const text = envOf(
      "PORT=3000\nDATABASE_URL=postgres://app_rw:app_rw@localhost:5432/app\nDATABASE_URL_RO=postgres://x\nADMIN_API_KEY=\nAPI_KEY=\nAPPS_SECRET=keep\n# note=\n",
      urls,
    );
    const lines = Object.fromEntries(
      text.split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)),
    );
    expect(lines.PORT).toBe("3000");
    expect(lines.DATABASE_URL).toBe(urls.rw);
    expect(lines.DATABASE_URL_RO).toBe(urls.ro);
    expect(lines.ADMIN_API_KEY).toMatch(/^[0-9a-f]{36}$/);
    expect(lines.API_KEY).toMatch(/^[0-9a-f]{36}$/);
    expect(lines.APPS_SECRET).toBe("keep");
  });

  it("writes one for the database package and each application, from their examples", async () => {
    const project = await mkdtemp(join(tmpdir(), "env-"));
    folders.push(project);
    for (const folder of ["packages/db", "apps/api", "apps/none"]) {
      await mkdir(join(project, folder), { recursive: true });
    }
    await writeFile(join(project, "packages/db/.env.example"), "DATABASE_URL=x\n");
    await writeFile(join(project, "apps/api/.env.example"), "DATABASE_URL=x\nAPI_KEY=\n");
    await writeEnvFiles(project, urls);
    expect(await readFile(join(project, "packages/db/.env"), "utf8")).toBe(
      `DATABASE_URL=${urls.rw}\n`,
    );
    expect(await readFile(join(project, "apps/api/.env"), "utf8")).toContain(
      `DATABASE_URL=${urls.rw}`,
    );
    await expect(readFile(join(project, "apps/none/.env"), "utf8")).rejects.toThrow(/ENOENT/);
  });
});

describe("the roles of the database", () => {
  it("are those of docker/postgres/init: a role that owns the database, one that reads it", () => {
    const script = rolesScript(
      { port: 1, super: "S", rw: "RW", ro: "RO" },
      "postgres://s/postgres",
      (db) => `postgres://s/${db}`,
    );
    expect(script).toContain("CREATE ROLE app_rw LOGIN PASSWORD 'RW'");
    expect(script).toContain("CREATE ROLE app_ro LOGIN PASSWORD 'RO'");
    expect(script).toContain("default_transaction_read_only = on");
    expect(script).toContain("CREATE DATABASE app OWNER app_rw");
    expect(script).toContain("ALTER DEFAULT PRIVILEGES FOR ROLE app_rw");
  });
});

describe("freePort", () => {
  it("takes the next port when the first is in use", async () => {
    const holder = createServer();
    const taken = await new Promise<number>((resolve) =>
      holder.listen(0, "127.0.0.1", () => resolve((holder.address() as { port: number }).port)),
    );
    try {
      expect(await freePort(taken)).toBeGreaterThan(taken);
    } finally {
      holder.close();
    }
  });
});

describe("the binaries of Postgres", () => {
  it("name the package of the machine and the build of the version asked", () => {
    expect(binariesPackage("win32", "x64")).toBe("@embedded-postgres/windows-x64");
    expect(binariesPackage("darwin", "arm64")).toBe("@embedded-postgres/darwin-arm64");
    expect(binariesPackage("freebsd", "x64")).toBeUndefined();
    expect(binariesVersion(["18.5.0-beta.1", "18.6.0-beta.19"], "18.6")).toBe("18.6.0-beta.19");
  });
});
