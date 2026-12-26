import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Transport } from "@repo/environment-reader";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";

import { readCode } from "#src/code";
import { run } from "#src/main";

const KEY = "k".repeat(40);
const SECRET_VALUE = "sk_live_must_never_be_printed";

const workflowSource = (version: number) => `import { step, Workflow } from "@repo/workflow";

@Workflow({
  slug: "ship-order",
  version: ${version},
  trigger: { type: "event", event: "order.paid" },
})
export class ShipOrder${version === 1 ? "V1" : ""}Workflow {
  async run() {
    await step("label", async () => "label");
  }
}
`;

let root: string;
const put = async (path: string, text: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "neithly-studio-cli-"));
  await put(
    "neithly-studio.json",
    JSON.stringify({
      environments: {
        staging: { applications: { api: "http://api.test", billing: "http://billing.test" } },
      },
    }),
  );
  await put(
    "apps/api/.env.example",
    `DATABASE_URL=postgres://u:p@localhost/db\nSTRIPE_KEY=${SECRET_VALUE}\nADMIN_API_KEY=\n`,
  );
  await put("apps/billing/.env.example", "APPS_SECRET=changeme\n");
  await put("apps/api/src/orders/ship-order.workflow.ts", workflowSource(2));
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** What a running environment says: its variables lacking by slug, its versions, its blocked runs. */
function environment({
  lacking = {} as Record<string, string[]>,
  versions = [{ version: 2, unfinished: 3 }] as { version: number; unfinished?: number }[],
  blocked = 0,
  features = ["meta", "explicit", "workflows", "variables", "versions.unfinished"],
  down = [] as string[],
} = {}): Transport {
  return async (target, url) => {
    const slug = new URL(target.url).hostname.replace(".test", "");
    if (down.includes(slug)) {
      return new Response("no", { status: 401 });
    }
    if (url.pathname.endsWith("/meta")) {
      return Response.json({
        api: "admin",
        version: 1,
        revision: 21,
        features,
        limits: { runs: 100, steps: 2000 },
        now: null,
      });
    }
    if (url.pathname.endsWith("/variables")) {
      const names = url.searchParams.get("names")?.split(",") ?? [];
      return Response.json({ missing: names.filter((name) => lacking[slug]?.includes(name)) });
    }
    return Response.json({
      workflows: [
        {
          slug: "ship-order",
          name: "ship-order",
          enabled: true,
          currentVersion: 2,
          versions: versions.map((version) => ({
            ...version,
            status: "active",
            trigger: "event",
            createdAt: null,
          })),
          runs: blocked > 0 ? { blocked } : {},
        },
      ],
    });
  };
}

async function check(
  transport: Transport,
  args = ["check", "--env", "staging"],
  env = { NEITHLY_STUDIO_KEY_STAGING: KEY },
) {
  let out = "";
  let err = "";
  const code = await run(
    [...args, "--root", root],
    env,
    { out: (t) => (out += t), err: (t) => (err += t) },
    { transport },
  );
  return { code, out, err };
}

describe("neithly-studio check --env", () => {
  it("says nothing is in the way, and exits 0, when every variable is set and every run has its code", async () => {
    const { code, out, err } = await check(environment());

    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("api: all 2 variables set");
    expect(out).toContain("billing: all 1 variable set");
    expect(out).toContain("versions: every unfinished run has its code");
  });

  it("names the variables an application has no value for, and exits 1, never printing a value", async () => {
    const { code, out } = await check(environment({ lacking: { api: ["STRIPE_KEY"] } }));

    expect(code).toBe(1);
    expect(out).toContain("api: no value for 1 variable: STRIPE_KEY");
    expect(out).not.toContain(SECRET_VALUE);
    expect(out).not.toContain("postgres://");
    // The optional variable (no value in .env.example) is not asked.
    expect(out).not.toContain("ADMIN_API_KEY");
  });

  it("says which runs a deployment would leave without code: blocked, version missing", async () => {
    const { code, out } = await check(
      environment({
        versions: [
          { version: 1, unfinished: 4 },
          { version: 2, unfinished: 1 },
        ],
      }),
    );

    expect(code).toBe(1);
    expect(out).toContain(
      "ship-order v1: 4 unfinished runs, and no code for this version: blocked, version missing",
    );
    expect(out).not.toContain("ship-order v2");
  });

  it("keeps an old version that the code still has beside the new one", async () => {
    await put("apps/api/src/orders/ship-order.v1.workflow.ts", workflowSource(1));

    const { code } = await check(environment({ versions: [{ version: 1, unfinished: 4 }] }));

    expect(code).toBe(0);
  });

  it("ignores a version with no unfinished run, and one that revision 14 does not count", async () => {
    const { code } = await check(
      environment({ versions: [{ version: 1, unfinished: 0 }, { version: 0 }] }),
    );

    expect(code).toBe(0);
  });

  it("tells the runs already blocked without failing: the code to deploy may be what brings them back", async () => {
    const { code, out } = await check(environment({ blocked: 2 }));

    expect(code).toBe(0);
    expect(out).toContain("already blocked, version missing: 2 runs");
  });

  it("exits 2 and never says all is set when an application does not answer", async () => {
    const { code, out } = await check(environment({ down: ["billing"] }));

    expect(code).toBe(2);
    expect(out).toContain("billing: variables not read (refused)");
    expect(out).not.toContain("billing: all");
    expect(out).toContain("could not be checked");
  });

  it("reads the versions from the next application when the first does not answer", async () => {
    const { out } = await check(environment({ down: ["api"] }));

    expect(out).toContain("versions: every unfinished run has its code");
  });

  it("exits 2 for an application of an older revision", async () => {
    const { code, out } = await check(environment({ features: ["meta", "explicit", "workflows"] }));

    expect(code).toBe(2);
    expect(out).toContain("variables not read (outdated)");
    expect(out).toContain("versions not read (outdated)");
  });

  it("gives the check as JSON, with names and counts only", async () => {
    const { code, out } = await check(environment({ lacking: { api: ["STRIPE_KEY"] } }), [
      "check",
      "--env",
      "staging",
      "--json",
    ]);
    const json = JSON.parse(out);

    expect(code).toBe(1);
    expect(json).toMatchObject({
      environment: "staging",
      exitCode: 1,
      applications: [
        { slug: "api", variables: { state: "checked", declared: 2, missing: ["STRIPE_KEY"] } },
        { slug: "billing", variables: { state: "checked", missing: [] } },
      ],
      versions: { state: "checked", atRisk: [] },
    });
    expect(out).not.toContain(SECRET_VALUE);
    expect(out).not.toContain(KEY);
  });

  it("sends the key to the addresses of neithly-studio.json and nowhere else", async () => {
    const seen: { url: string; key: string }[] = [];
    const inner = environment();

    await check(async (target, url, sent) => {
      seen.push({ url: url.origin, key: target.key });
      return inner(target, url, sent);
    });

    expect(new Set(seen.map((call) => call.url))).toEqual(
      new Set(["http://api.test", "http://billing.test"]),
    );
    expect(seen.every((call) => call.key === KEY)).toBe(true);
  });
});

describe("what the command refuses", () => {
  it("asks for the check, and for a command it knows", async () => {
    expect((await check(environment(), ["deploy", "--env", "staging"])).code).toBe(2);
    expect((await check(environment(), [])).code).toBe(2);
  });

  it("refuses an option it does not know, and gives its usage on --help", async () => {
    const unknown = await check(environment(), ["check", "--env", "staging", "--nope"]);
    const help = await check(environment(), ["--help"]);

    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("Usage: neithly-studio check");
    expect(help).toMatchObject({ code: 0, err: "" });
    expect(help.out).toContain("Usage: neithly-studio check");
  });

  it("says which environments exist when the one asked for does not", async () => {
    const { code, err } = await check(environment(), ["check", "--env", "production"]);

    expect(code).toBe(2);
    expect(err).toContain("No environment production in neithly-studio.json: staging");
  });

  it("names the variable that must hold the key, never printing a key", async () => {
    const { code, err } = await check(
      environment(),
      undefined,
      {} as { NEITHLY_STUDIO_KEY_STAGING: string },
    );

    expect(code).toBe(2);
    expect(err).toContain("NEITHLY_STUDIO_KEY_STAGING");
  });

  it("says what neithly-studio.json lacks, or holds that is wrong", async () => {
    await rm(join(root, "neithly-studio.json"));
    expect((await check(environment())).err).toContain("No neithly-studio.json");

    await put("neithly-studio.json", "{");
    expect((await check(environment())).err).toContain("is not JSON");

    await put(
      "neithly-studio.json",
      JSON.stringify({ environments: { staging: { applications: { api: "ftp://x" } } } }),
    );
    const refused = await check(environment());
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("neithly-studio.json: environments.staging.applications.api");
  });
});

describe("readCode", () => {
  it("reads the .env.example of each application and the versions of the workflows of apps/", async () => {
    await put("apps/api/node_modules/dep/ghost.workflow.ts", workflowSource(9));

    const code = await readCode(root);

    expect([...code.examples.keys()].toSorted()).toEqual(["api", "billing"]);
    expect([...code.versions]).toEqual(["ship-order@2"]);
  });

  it("reads the modules and the applications whose routes ask the key", async () => {
    const root = await mkdtemp(join(tmpdir(), "neithly-studio-keys-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "apps/api/src"), { recursive: true });
    await mkdir(join(root, "apps/open/src"), { recursive: true });
    await writeFile(join(root, "apps/api/.env.example"), "API_KEY=\n");
    await writeFile(join(root, "apps/open/.env.example"), "API_KEY=\n");
    await writeFile(join(root, "apps/api/src/a.controller.ts"), "  @ForKey()\n");
    await writeFile(join(root, "neithly-studio.extensions.json"), "{}");

    const code = await readCode(root);

    expect(code.lock).toBe("{}");
    expect(code.keyed).toEqual(new Set(["api"]));
  });

  it("reads the key a route file of a module asks, where nobody chose another access", async () => {
    const root = await mkdtemp(join(tmpdir(), "nocode-module-keys-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "apps/api"), { recursive: true });
    await mkdir(join(root, "packages/demo/src"), { recursive: true });
    await writeFile(join(root, "apps/api/.env.example"), "API_KEY=\n");
    await writeFile(join(root, "packages/demo/src/stats.route.ts"), `  access: "key",\n`);
    const route = { method: "GET", path: "/stats", file: "src/stats.route.ts" };
    await writeFile(
      join(root, "neithly-studio.extensions.json"),
      JSON.stringify({
        version: 1,
        extensions: { demo: { apps: ["api"], env: [], routes: [route] } },
      }),
    );

    expect((await readCode(root)).keyed).toEqual(new Set(["api"]));
  });

  it("reads a project with no apps/ as one that expects nothing", async () => {
    await rm(join(root, "apps"), { recursive: true });

    expect(await readCode(root)).toEqual({
      examples: new Map(),
      lock: null,
      keyed: new Set(),
      versions: new Set(),
    });
  });
});

describe("neithly-studio check", () => {
  const offline: Transport = () => {
    throw new Error("the static check reads files only");
  };
  const project = (args: string[] = ["check"]) => check(offline, args, {} as never);

  it("says no problem and exits 0 for code that holds, without any network or key", async () => {
    await rm(join(root, "apps/api/src"), { recursive: true });

    const { code, out, err } = await project();

    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("no problem");
  });

  it("shows a warning and does not fail on it", async () => {
    const { code, out } = await project();

    expect(code).toBe(0);
    expect(out).toContain("ship-order.workflow.ts:3  warning  workflow-in-no-module");
    expect(out).toContain("0 errors, 1 warning");
  });

  it("names each error with its file and line, and exits 1", async () => {
    await put("apps/api/src/orders/ship-order-again.workflow.ts", workflowSource(2));

    const { code, out } = await project();

    expect(code).toBe(1);
    expect(out).toMatch(
      /apps\/api\/src\/orders\/ship-order(-again)?\.workflow\.ts:\d+ {2}error {2}duplicate-workflow/,
    );
    expect(out).toMatch(/2 errors/);
  });

  it("prints the problems as JSON for a CI", async () => {
    await put("apps/api/src/orders/ship-order-again.workflow.ts", workflowSource(2));

    const { code, out } = await project(["check", "--json"]);

    expect(code).toBe(1);
    const parsed = JSON.parse(out) as { exitCode: number; problems: { code: string }[] };
    expect(parsed.exitCode).toBe(1);
    expect(parsed.problems.map((problem) => problem.code)).toContain("duplicate-workflow");
  });

  it("reads a project with no apps/ as one with no problem", async () => {
    await rm(join(root, "apps"), { recursive: true });

    expect((await project()).code).toBe(0);
  });

  it("skips node_modules and exits 2 when the folder cannot be read", async () => {
    await put("apps/api/node_modules/dep/ship-order.workflow.ts", workflowSource(2));
    expect((await project()).code).toBe(0);

    let err = "";
    const code = await run(
      ["check", "--root", join(root, "nowhere")],
      {},
      { out: () => {}, err: (t) => (err += t) },
    );
    expect(code).toBe(2);
    expect(err).toContain("Cannot read the folder");
  });
});

describe("neithly-studio extension", () => {
  const output = () => {
    const io = {
      text: "",
      errors: "",
      out: (t: string) => (io.text += t),
      err: (t: string) => (io.errors += t),
    };
    return io;
  };
  it("starts a module that builds and passes the check right away", async () => {
    const folder = join(root, "hello");
    const io = output();
    expect(await run(["extension", "init", folder, "--id", "alice/hello"], {}, io)).toBe(0);
    expect(io.text).toBe("Wrote plans/default.json\n");

    // H11: `init` then `check` said the icon it had named was not there.
    const checked = output();
    expect(await run(["extension", "check", folder], {}, checked)).toBe(0);
    expect(checked.text).toBe("The extension passes the first level of the check.\n");
  });

  it.each(["nodes", "sign-in"])(
    "starts from the model %s, by the names of its author",
    async (model) => {
      const folder = join(root, "my-shop");
      const args = ["extension", "init", folder, "--id", "bob/my-shop", "--model", model];
      expect(await run(args, {}, output())).toBe(0);
      const checked = output();
      expect(await run(["extension", "check", folder], {}, checked)).toBe(0);

      const read = (path: string) => readFile(join(folder, path), "utf8");
      const sources = await readdir(folder, { recursive: true, withFileTypes: true });
      for (const file of sources.filter((each) => each.isFile() && !each.name.endsWith(".png"))) {
        const text = await readFile(join(file.parentPath, file.name), "utf8");
        expect(text, file.name).not.toMatch(/my[-_ ]extension|ada\//i);
      }
      // What the author's folder has for itself never enters a project.
      for (const plan of await readdir(join(folder, "plans"))) {
        const { paths } = JSON.parse(await read(`plans/${plan}`)).operations[0];
        expect(paths.every((path: string) => /^src\/(?!.*\.test\.)/.test(path))).toBe(true);
      }
      if (model === "sign-in") {
        expect(JSON.parse(await read("extension.json")).permissions).toEqual({
          tables: ["my_shop_users"],
          routes: ["POST /auth/login", "GET /auth/me", "POST /auth/register"],
          env: ["MY_SHOP_TOKEN_TTL", "MY_SHOP_SECRET"],
        });
      }
    },
  );

  it("names what is gone since the version before in git, until the changelog explains it", async () => {
    const folder = join(root, "shop");
    const read = (path: string) => readFile(join(folder, path), "utf8");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder });
    const save = () => {
      git("add", "-A");
      git("-c", "user.name=a", "-c", "user.email=a@b.c", "commit", "-qm", "a version");
    };
    const check = async () => {
      const io = output();
      const code = await run(["extension", "check", folder], {}, io);
      return { code, text: io.text };
    };
    const args = ["extension", "init", folder, "--id", "bob/shop", "--model", "sign-in"];
    expect(await run(args, {}, output())).toBe(0);
    git("init", "-q");
    save();

    const manifest = JSON.parse(await read("extension.json"));
    manifest.permissions.tables = ["shop_accounts"];
    await writeFile(
      join(folder, "extension.json"),
      JSON.stringify({ ...manifest, version: "2.0.0" }),
    );
    const file = "src/users.table.ts";
    await writeFile(join(folder, file), (await read(file)).replace('"users"', '"accounts"'));
    expect(await run(["extension", "build", folder], {}, output())).toBe(0);
    // Committed or not, the version compared with is the other one.
    for (const commit of [() => undefined, save]) {
      commit();
      const { code, text } = await check();
      expect(code).toBe(1);
      expect(text).toBe(
        "✗ CHANGELOG.md: the table shop_users of 0.1.0 is gone, say under ## 2.0.0 whether it is renamed, with `shop_users` written as code\n",
      );
    }
    await writeFile(
      join(folder, "CHANGELOG.md"),
      "## 2.0.0 - 2026-12-26\n\n- The table `users` is now `accounts`: rename it.\n",
    );
    expect(await check()).toMatchObject({ code: 0 });

    // A part of the history only, as a CI clones it: said, not taken for a first version.
    save();
    execFileSync("git", ["clone", "-q", "--depth=1", `file://${folder}`, join(root, "part")]);
    const io = output();
    expect(await run(["extension", "check", join(root, "part")], {}, io)).toBe(0);
    expect(io.text).toContain("The git history is shallow");
  });

  it("names a module whose name holds that of the model", async () => {
    const folder = join(root, "pro");
    const args = ["extension", "init", folder, "--id", "bob/my-extension-pro"];
    expect(await run([...args, "--model", "sign-in"], {}, output())).toBe(0);
    const { id, permissions } = JSON.parse(await readFile(join(folder, "extension.json"), "utf8"));
    expect(id).toBe("bob/my-extension-pro");
    expect(permissions.env).toContain("MY_EXTENSION_PRO_SECRET");
    expect(await readFile(join(folder, "extension.ts"), "utf8")).toContain(`"${id}"`);
    expect(await readFile(join(folder, "src/token.provider.ts"), "utf8")).toContain(
      `"MY_EXTENSION_PRO_SECRET"`,
    );
  });

  it("names the models it has when asked for another", async () => {
    const io = output();
    const args = ["extension", "init", join(root, "y"), "--id", "bob/y", "--model", "toString"];
    expect(await run(args, {}, io)).toBe(2);
    expect(io.errors).toBe("There is no model toString: screens, nodes, sign-in\n");
  });

  it("starts with a screen, a document and two languages that the check reads and the editor completes", async () => {
    const folder = join(root, "shown");
    await run(["extension", "init", folder, "--id", "alice/shown"], {}, output());
    const screen = JSON.parse(await readFile(join(folder, "screens", "shown.screen.json"), "utf8"));
    expect(screen.$schema).toBe("./screen.schema.json");
    const schema = JSON.parse(
      await readFile(join(folder, "screens", "screen.schema.json"), "utf8"),
    );
    expect(schema.type).toBe("object");
    expect(
      Object.keys(JSON.parse(await readFile(join(folder, "locales", "fr.json"), "utf8"))),
    ).toEqual(Object.keys(JSON.parse(await readFile(join(folder, "locales", "en.json"), "utf8"))));
    // The schema is for the editor: a project that installs the extension does not get it.
    expect(await readFile(join(folder, "extension.ts"), "utf8")).toContain(
      "screens/screen.schema.json",
    );
    const checked = output();
    expect(await run(["extension", "check", folder], {}, checked)).toBe(0);
    // A key the screen uses and the English file lacks is named, with the file to write it in.
    await writeFile(join(folder, "locales", "en.json"), "{}\n");
    const broken = output();
    expect(await run(["extension", "check", folder], {}, broken)).toBe(1);
    expect(broken.text).toContain("locales/en.json");
  });

  it("says a folder is not an extension, and what to give, rather than read its whole tree", async () => {
    const folder = join(root, "repository");
    await mkdir(folder);
    await writeFile(join(folder, "README.md"), "# not an extension\n");
    for (const command of ["build", "check"]) {
      const io = output();
      expect(await run(["extension", command, folder], {}, io)).toBe(2);
      expect(io.errors).toContain("is not the folder of an extension");
      expect(io.errors).toContain("neithly-studio extension build <folder>");
    }
  });

  it("writes the licence files of a module in its plans, with or without an extension", async () => {
    const folder = join(root, "licensed");
    await run(["extension", "init", folder, "--id", "alice/licensed"], {}, output());
    for (const name of ["LICENSE", "COPYING", "NOTICE.md"]) {
      await writeFile(join(folder, name), "Some licence\n");
    }
    await run(["extension", "build", folder], {}, output());
    const plan = await readFile(join(folder, "plans", "default.json"), "utf8");
    expect(JSON.parse(plan).operations[0].paths).toEqual(
      expect.arrayContaining(["LICENSE", "COPYING", "NOTICE.md"]),
    );
  });

  it("builds the plans of an extension in short functions, and its settings with their variables", async () => {
    const folder = join(root, "short");
    await cp(join(import.meta.dirname, "../../extension-sdk/fixtures/author"), folder, {
      recursive: true,
    });
    await writeFile(join(folder, "extension.json"), `{ "manifest": 2 }\n`);
    await writeFile(
      join(folder, "src", "register.route.ts"),
      `export default route.post("/auth/register", { access: "public" }, () => 1);\n`,
    );

    const io = output();
    expect(await run(["extension", "build", folder], {}, io)).toBe(0);
    expect(io.text).not.toContain("✗");
    const read = async (path: string) => JSON.parse(await readFile(join(folder, path), "utf8"));
    const { operations } = await read("plans/hashing=scrypt,registration=true.json");
    expect(operations.slice(1)).toEqual([
      { op: "table", name: "basic_auth_users", file: "src/users.table.ts" },
      { op: "env", name: "BASIC_AUTH_TOKEN_TTL", default: "3600" },
      { op: "env", name: "BASIC_AUTH_SECRET", secret: true },
      { op: "node", file: "src/hash-password.node.ts", category: "basic-auth" },
      { op: "route", method: "POST", path: "/auth/login", file: "src/login.route.ts" },
      { op: "route", method: "GET", path: "/auth/me", file: "src/me.route.ts" },
      { op: "route", method: "POST", path: "/auth/register", file: "src/register.route.ts" },
      { op: "route", method: "GET", path: "/auth/key", file: "src/secret-key.route.ts" },
      { op: "route", method: "POST", path: "/webhook", file: "src/webhook.route.ts" },
      { op: "event", file: "src/payment-received.event.ts", label: "Payment received" },
    ]);
    expect(operations[0].paths).not.toContain("neithly.d.ts");
    expect((await read("extension.json")).settings.secret).toMatchObject({
      env: "BASIC_AUTH_SECRET",
      generate: 32,
    });
  });

  it("builds the plans from extension.ts, its conditions run, and the check sees them out of date", async () => {
    const folder = join(root, "greet");
    await run(["extension", "init", folder, "--id", "alice/greet"], {}, output());
    await writeFile(
      join(folder, "extension.ts"),
      `import { defineExtension, setting } from "@repo/extension-sdk";

type Settings = { loud: boolean };

export default defineExtension({
  id: "alice/greet",
  name: "Greet",
  version: "0.1.0",
  targets: ["nestjs"],
  settings: { loud: setting.boolean({ default: false }) },
  include: { "src/shout.route.ts": ({ settings }: { settings: Settings }) => settings.loud },
});
`,
    );
    await writeFile(
      join(folder, "src", "shout.route.ts"),
      `export default defineRoute({ method: "POST", path: "/greet/shout" });\n`,
    );
    const stale = output();
    expect(await run(["extension", "check", folder], {}, stale)).toBe(1);
    expect(stale.text).toContain(
      "✗ plans/loud=false.json is missing: run neithly-studio extension build\n",
    );

    const io = output();
    expect(await run(["extension", "build", folder], {}, io)).toBe(0);
    // The setting is written in extension.json too, and the plan of the days before is gone (E2, E3).
    expect(io.text).toBe(
      "Wrote plans/loud=false.json\nWrote plans/loud=true.json\nWrote the settings of extension.json\n",
    );
    expect(existsSync(join(folder, "plans", "default.json"))).toBe(false);
    expect(JSON.parse(await readFile(join(folder, "extension.json"), "utf8")).settings).toEqual({
      loud: { type: "boolean", default: false },
    });
    const rebuilt = output();
    await run(["extension", "check", folder], {}, rebuilt);
    expect(rebuilt.text).not.toContain("settings are not what extension.ts says");
    expect(rebuilt.text).not.toContain("default.json");
    const plan = (key: string) =>
      readFile(join(folder, "plans", `${key}.json`), "utf8").then((text) => JSON.parse(text));
    // The example screen of `init` is part of the extension: its screen, document and texts travel.
    const started = [
      "documents/settings.document.json",
      "locales/en.json",
      "locales/fr.json",
      "screens/greet.screen.json",
      "screens/screen.schema.json",
      "src/hello.route.ts",
    ];
    expect((await plan("loud=false")).operations[0].paths).toEqual(started);
    expect((await plan("loud=true")).operations[0].paths).toEqual([
      ...started,
      "src/shout.route.ts",
    ]);
  });

  it("refuses an extension.ts that imports anything but the SDK, and a folder taken or an id wrong", async () => {
    const folder = join(root, "odd");
    await run(["extension", "init", folder, "--id", "alice/odd"], {}, output());
    await writeFile(
      join(folder, "extension.ts"),
      `import { z } from "zod";\nexport default defineExtension({ id: "alice/odd" });\n`,
    );
    const io = output();
    expect(await run(["extension", "build", folder], {}, io)).toBe(2);
    expect(io.errors).toBe("extension.ts imports only from @repo/extension-sdk\n");

    const taken = output();
    expect(await run(["extension", "init", folder, "--id", "alice/odd"], {}, taken)).toBe(2);
    expect(taken.errors).toBe(`${folder} is not empty\n`);
    const wrong = output();
    expect(await run(["extension", "init", join(root, "x"), "--id", "Odd"], {}, wrong)).toBe(2);
    expect(wrong.errors).toMatch(/^Odd is not owner\/name/);
    const misused = output();
    expect(await run(["extension", "publish"], {}, misused)).toBe(2);
  });
});
