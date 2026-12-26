import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { type Command, chosenSettings, DEV_FOLDER, type DevInput, startDev } from "#src/dev";
import { devAssets } from "#src/dev-assets";
import { readExtension } from "#src/extension";
import { initExtension } from "#src/init";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

/** Runs nothing: says what it was asked, so that a test needs neither pnpm nor the network. */
function fakeInput(folder: string, extra: Partial<DevInput> = {}) {
  const commands: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const command: Command = async (program, args) => {
    commands.push(`${program} ${args.join(" ")}`);
    return { ok: true, output: "" };
  };
  const input: DevInput = {
    folder,
    with: [],
    settings: [],
    port: 3000,
    assets: devAssets(),
    command,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    ...extra,
  };
  return { input, commands, out, err };
}

async function extension(model: "nodes" | "sign-in" | "screens" = "nodes") {
  const parent = await mkdtemp(join(tmpdir(), "dev-"));
  folders.push(parent);
  const folder = join(parent, "my-extension");
  await initExtension(folder, "ada/my-extension", model);
  return folder;
}

describe("extension dev", () => {
  it("makes the test project and installs the extension in it", async () => {
    const folder = await extension();
    const { input, commands, err } = fakeInput(folder);
    const dev = await startDev(input);
    expect(err).toEqual([]);
    expect(dev?.project).toBe(join(folder, DEV_FOLDER, "dev-project"));
    const lock = await readFile(join(dev!.project, "neithly-studio.extensions.json"), "utf8").catch(
      () => undefined,
    );
    expect(lock ?? "").toContain("ada--my-extension");
    expect(commands).toEqual(["pnpm install --no-frozen-lockfile", "pnpm bootstrap"]);
    // The folder of the project is kept out of git, and out of what `build` reads.
    expect(await readFile(join(folder, DEV_FOLDER, ".gitignore"), "utf8")).toBe("*\n");
    const { files } = await readExtension(folder);
    expect(Object.keys(files).filter((path) => path.includes(DEV_FOLDER))).toEqual([]);
  });

  it("installs again what was saved, without installing the packages again", async () => {
    const folder = await extension();
    const { input, commands, out } = fakeInput(folder);
    const dev = await startDev(input);
    commands.length = 0;
    const nodeFile = join(folder, "src/count-words.node.ts");
    const before = await readFile(nodeFile, "utf8").catch(() => undefined);
    expect(before).toBeDefined();
    await writeFile(nodeFile, `${before}\n// saved\n`);
    expect(await dev!.refresh()).toBe(true);
    const installed = await readFile(
      join(dev!.project, "packages/ada--my-extension/src/count-words.node.ts"),
      "utf8",
    );
    expect(installed).toContain("// saved");
    expect(commands).toEqual([]);
    expect(out.at(-1)).toMatch(/Installed ada\/my-extension/);
  });

  it("names the file and the line of an extension.ts that fails", async () => {
    const folder = await extension();
    const { input, err } = fakeInput(folder);
    const dev = await startDev(input);
    const text = await readFile(join(folder, "extension.ts"), "utf8");
    await writeFile(join(folder, "extension.ts"), `${text}\n\nthrow new Error("boom");\n`);
    await expect(dev!.refresh()).rejects.toThrow(/extension\.ts:\d+ fails: boom/);
    expect(err).toEqual([]);
  });

  it("asks for the extensions it requires, and installs them first", async () => {
    const folder = await extension();
    const manifest = JSON.parse(await readFile(join(folder, "extension.json"), "utf8"));
    await writeFile(
      join(folder, "extension.json"),
      JSON.stringify({ ...manifest, requires: [{ extension: "ada/other" }] }),
    );
    const missing = fakeInput(folder);
    await expect(startDev(missing.input)).rejects.toThrow(/requires ada\/other.*--with/);

    // Two folders beside it with the id it requires: which one is told, not picked by chance.
    for (const name of ["other", "other-copy"]) {
      await initExtension(join(folder, "..", name), "ada/other", "nodes");
    }
    await expect(startDev(fakeInput(folder).input)).rejects.toThrow(/in two folders/);
    await rm(join(folder, "..", "other-copy"), { recursive: true });
    await rm(join(folder, "..", "other"), { recursive: true });

    const other = join(folder, "..", "other");
    await initExtension(other, "ada/other", "nodes");
    const { input, err } = fakeInput(folder);
    const dev = await startDev(input);
    expect(err).toEqual([]);
    const lock = await readFile(join(dev!.project, "neithly-studio.extensions.json"), "utf8");
    expect(lock).toContain("ada--other");
    expect(lock).toContain("ada--my-extension");
  });

  it("says a bootstrap that fails, and tries it again the next time", async () => {
    const folder = await extension();
    const failing: Command = async (program, args) => ({ ok: args[0] !== "bootstrap", output: "" });
    const first = fakeInput(folder, { command: failing });
    expect(await startDev(first.input)).toBeUndefined();
    expect(first.err.join("")).toMatch(/pnpm bootstrap failed/);
    const second = fakeInput(folder);
    expect(await startDev(second.input)).toBeDefined();
    expect(second.commands).toContain("pnpm bootstrap");
  });

  it("starts a database for an extension with tables, makes its tables, and stops it", async () => {
    const folder = await extension("sign-in");
    const started: string[] = [];
    let stopped = 0;
    const { input, commands, err } = fakeInput(folder, {
      database: async ({ root }) => {
        started.push(root);
        return { port: 54329, url: () => "postgres://x", stop: async () => void (stopped += 1) };
      },
    });
    const dev = await startDev(input);
    expect(err).toEqual([]);
    expect(started).toEqual([join(folder, DEV_FOLDER)]);
    expect(commands.filter((line) => line.includes("drizzle-kit/bin.cjs push"))).toHaveLength(1);
    // The project has the database piece, and bootstrap (which asks Docker for one) is left out.
    expect(commands).not.toContain("pnpm bootstrap");
    expect(await readFile(join(dev!.project, "packages/db/package.json"), "utf8")).toContain(
      "drizzle",
    );

    // A save that changes no table does not make them again, nor start a second database.
    commands.length = 0;
    expect(await dev!.refresh()).toBe(true);
    expect(commands.filter((line) => line.includes("push"))).toEqual([]);
    expect(started).toHaveLength(1);
    await dev!.stop();
    expect(stopped).toBe(1);
  });

  it("says when the tables cannot be made", async () => {
    const folder = await extension("sign-in");
    const failing: Command = async (program, args) => ({
      ok: !args.includes("push"),
      output: "relation exists",
    });
    const { input, err } = fakeInput(folder, {
      command: failing,
      database: async () => ({ port: 1, url: () => "postgres://x", stop: async () => {} }),
    });
    expect(await startDev(input)).toBeUndefined();
    expect(err.join("")).toMatch(/The tables could not be made: relation exists/);
  });

  it("takes the settings of a plan from --set, and refuses what is not one", () => {
    const definition = {
      id: "ada/x",
      settings: {
        loud: { type: "boolean" as const, default: false },
        mode: { type: "choice" as const, options: ["a", "b"], default: "a" },
        key: { type: "secret" as const, env: "X_KEY" },
      },
    };
    expect(chosenSettings(definition, [])).toEqual({ loud: false, mode: "a" });
    expect(chosenSettings(definition, ["loud=true", "mode=b"])).toEqual({ loud: true, mode: "b" });
    expect(() => chosenSettings(definition, ["mode=c"])).toThrow(/one of a, b/);
    expect(() => chosenSettings(definition, ["loud=yes"])).toThrow(/true or false/);
    expect(() => chosenSettings(definition, ["key=1"])).toThrow(/booleans and choices/);
  });
});
