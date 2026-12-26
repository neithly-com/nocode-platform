import { stat } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { Transport } from "@repo/environment-reader";

import { checkEnvironment } from "#src/check";
import { readCode } from "#src/code";
import { CONFIG_FILE, ConfigError, keyOf, keyVariable, readConfig } from "#src/config";
import { runDev, spawnCommand } from "#src/dev";
import { devAssets } from "#src/dev-assets";
import { buildExtension, checkExtensionFolder, ExtensionError } from "#src/extension";
import { initExtension, isModel, MODELS } from "#src/init";
import { assetsFromFolder, embeddedAssets, startPreview } from "#src/preview";
import { report, reportProject } from "#src/report";
import { checkProject } from "#src/static";
import { fetchTransport } from "#src/transport";

const USAGE = `Usage: neithly-studio check [--root <folder>] [--json]
       neithly-studio check --env <environment> [--root <folder>] [--json]

Without --env, reads the code in the working tree as the editor does and reports its problems: the
duplicated slugs, the workflows that cannot be replayed, the declarations that do not match the
code, the tables and routes that clash. It needs no network and runs nothing.
Exit code: 0 no error (warnings do not fail), 1 at least one error, 2 the command was misused or
the folder could not be read.

With --env, compares the code in the working tree with a running environment: the variables each
application expects and has no value for, and the unfinished runs of versions the code no longer has.

  The environments and the address of each application are in ${CONFIG_FILE} at the root.
  The admin key of an environment is read from NEITHLY_STUDIO_KEY_<ENVIRONMENT> (NEITHLY_STUDIO_KEY_STAGING).

Exit code: 0 nothing breaks, 1 a deployment would break something, 2 something could not be checked
or the command was misused.

       neithly-studio extension init <folder> --id <owner/name> [--model screens|nodes|sign-in]
       neithly-studio extension build [<folder>]
       neithly-studio extension check [<folder>]
       neithly-studio extension preview [<folder>]
       neithly-studio extension dev [<folder>] [--with <folder>]... [--set <name>=<value>]... [--port <port>]

For the author of an extension (ADR 0051). init starts a module in an empty folder, from
a model: a screen (screens, the default), nodes of the editor (nodes) or a sign-in. build writes
plans/<settings>.json of a module from its extension.ts and the suffixes of its files. check reads
the extension without building a project: its manifest, its description, icon, README and license,
its plans against those build writes, its permissions against what its plans do.
dev makes a test project in <folder>/.neithly-studio (an API, with pnpm), installs the extension in it as the
tool does and installs it again at each save, with the server of the project running. The extensions it
requires are installed too, from the folders beside it or --with. --set chooses the setting a plan is
for (booleans and choices), --port the port of the API (3000).
Exit code: 0 it passes, 1 it does not, 2 the command was misused or the folder could not be read.
`;

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
}

export interface Deps {
  transport?: Transport;
}

/** The command, with its output and its network given: what the tests run. */
export async function run(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: Io,
  { transport = fetchTransport }: Deps = {},
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        env: { type: "string" },
        id: { type: "string" },
        with: { type: "string", multiple: true },
        set: { type: "string", multiple: true },
        port: { type: "string" },
        model: { type: "string" },
        root: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    io.err(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.out(USAGE);
    return 0;
  }
  if (positionals[0] === "extension") return runExtension(positionals.slice(1), values, io, env);
  if (positionals[0] !== "check" || positionals.length > 1) {
    io.err(USAGE);
    return 2;
  }
  if (values.env === undefined) {
    try {
      const check = await checkProject(values.root ?? process.cwd());
      io.out(values.json ? `${JSON.stringify(check, null, 2)}\n` : reportProject(check));
      return check.exitCode;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        io.err(`Cannot read the folder: ${(error as Error).message}\n`);
        return 2;
      }
      throw error;
    }
  }
  try {
    const root = values.root ?? process.cwd();
    const config = await readConfig(root);
    const environment = config.environments[values.env];
    if (!environment) {
      io.err(
        `No environment ${values.env} in ${CONFIG_FILE}: ${Object.keys(config.environments).join(", ") || "none"}.\n`,
      );
      return 2;
    }
    const variable = keyVariable(values.env);
    const key = keyOf(env, values.env) ?? "";
    if (key === "") {
      io.err(`The admin key of ${values.env} is read from ${variable}, which is not set.\n`);
      return 2;
    }
    const check = await checkEnvironment({
      environment: values.env,
      applications: environment.applications,
      key,
      code: await readCode(root),
      transport,
    });
    io.out(values.json ? `${JSON.stringify(check, null, 2)}\n` : report(check));
    return check.exitCode;
  } catch (error) {
    if (error instanceof ConfigError) {
      io.err(`${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

/**
 * The built page of the preview: the folder `NEITHLY_STUDIO_PREVIEW_DIR` names, else the one the
 * console's build writes in this repository (`apps/web/dist-preview`), from the source or from the
 * bundle of the command.
 */
async function previewAssets(env: Readonly<Record<string, string | undefined>>) {
  const embedded = embeddedAssets();
  if (embedded && !env.NEITHLY_STUDIO_PREVIEW_DIR) return embedded;
  const candidates = [
    env.NEITHLY_STUDIO_PREVIEW_DIR,
    join(import.meta.dirname, "../../apps/web/dist-preview"),
    join(import.meta.dirname, "../../../apps/web/dist-preview"),
  ].filter((folder): folder is string => folder !== undefined && folder !== "");
  for (const folder of candidates) {
    if (
      await stat(join(folder, "preview.html")).then(
        () => true,
        () => false,
      )
    ) {
      return assetsFromFolder(folder);
    }
  }
  return undefined;
}

/** `neithly-studio extension <command> [<folder>]`. */
async function runExtension(
  args: readonly string[],
  {
    id,
    model = "screens",
    with: withFolders = [],
    set = [],
    port = "3000",
  }: {
    id?: string | undefined;
    model?: string | undefined;
    with?: string[] | undefined;
    set?: string[] | undefined;
    port?: string | undefined;
  },
  io: Io,
  env: Readonly<Record<string, string | undefined>>,
) {
  const [command, folder = process.cwd(), ...more] = args;
  if (more.length > 0 || !["init", "build", "check", "preview", "dev"].includes(command ?? "")) {
    io.err(USAGE);
    return 2;
  }
  try {
    if (command === "check") {
      const problems = await checkExtensionFolder(folder);
      if (problems.length === 0) {
        io.out("The extension passes the first level of the check.\n");
        return 0;
      }
      io.out(problems.map((problem) => `✗ ${problem}\n`).join(""));
      return 1;
    }
    if (command === "dev") {
      if (!/^\d+$/.test(port) || Number(port) > 65535) {
        io.err(`--port ${port} is not a port\n`);
        return 2;
      }
      return await runDev({
        folder,
        with: withFolders,
        settings: set,
        port: Number(port),
        assets: devAssets(),
        command: spawnCommand,
        out: io.out,
        err: io.err,
      });
    }
    if (command === "preview") {
      const assets = await previewAssets(env);
      if (!assets) {
        io.err(
          "The page of the preview is not built. Run `pnpm --filter @repo/web build:preview`, or give its folder in NEITHLY_STUDIO_PREVIEW_DIR.\n",
        );
        return 2;
      }
      const { url, close } = await startPreview({ folder, assets });
      io.out(
        `Preview of ${folder}: ${url}\nIt only reads the folder and writes nothing. Press Ctrl+C to stop.\n`,
      );
      await new Promise<void>((resolve) => {
        process.once("SIGINT", resolve);
        process.once("SIGTERM", resolve);
      });
      await close();
      return 0;
    }
    if (command === "init" && id === undefined) {
      io.err(`neithly-studio extension init needs --id <owner/name>\n\n${USAGE}`);
      return 2;
    }
    if (command === "init" && !isModel(model)) {
      io.err(`There is no model ${model}: ${Object.keys(MODELS).join(", ")}\n`);
      return 2;
    }
    const built =
      command === "init" && isModel(model)
        ? await initExtension(folder, id!, model)
        : await buildExtension(folder);
    io.out(built.plans.map((plan) => `Wrote ${plan}\n`).join(""));
    if (built.settingsWritten) io.out("Wrote the settings of extension.json\n");
    io.out(built.problems.map((problem) => `✗ ${problem}\n`).join(""));
    return built.problems.length === 0 ? 0 : 1;
  } catch (error) {
    if (error instanceof ExtensionError || (error as NodeJS.ErrnoException).code === "ENOENT") {
      io.err(`${(error as Error).message}\n`);
      return 2;
    }
    throw error;
  }
}
