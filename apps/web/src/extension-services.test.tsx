// The services the extensions ask of a project (ADR 0104): agreed to when one is added or updated,
// changed after on its page, and seen for the whole project in its settings, with who answers.
import "./styles.css";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import {
  getGetRepositoryMockHandler,
  getListExtensionsMockHandler,
  getListProjectsMockHandler,
} from "#src/api/generated/api.msw";
import type {
  ExtensionItem,
  ExtensionPreview,
  ProjectServices,
} from "#src/api/generated/api.schemas";
import { linkedRepository, MAIN_API, project as base, signedIn } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const STRIPE = "acme--stripe";
const stripe: ExtensionItem = {
  id: STRIPE,
  name: "Stripe",
  version: "1.2.0",
  description: "Encaisser des paiements et suivre les remboursements.",
  type: "module",
  tier: "community",
  source: {
    repository: "acme/stripe",
    folder: "",
    ref: "v1.2.0",
    commit: "a".repeat(40),
    installedAt: "2026-12-20T01:00:00.000Z",
  },
  family: null,
  language: null,
  model: false,
  targets: ["nestjs"],
  icon: null,
  banner: null,
  tools: [],
  uses: [],
  planSettings: [
    { name: "test", options: [], default: true, label: { en: "Test mode", fr: "Mode test" } },
  ],
};

// Production protects `main`: the changes of the extensions go to `dev`.
const project = {
  ...base,
  environments: base.environments.map((environment) =>
    environment.slug === "local"
      ? { ...environment, branch: "dev" }
      : { ...environment, branch: "main", protected: true },
  ),
};
const repository = {
  ...linkedRepository,
  workspace: {
    defaultBranch: "main",
    branches: [
      { name: "dev", head: "1".repeat(40), committedAt: "2026-12-20T00:00:00.000Z" },
      { name: "main", head: "2".repeat(40), committedAt: "2026-12-20T00:00:00.000Z" },
    ],
  },
};

const CODE = { key: "project", name: null };
const SMTP = { key: "neithly-com--smtp", name: "SMTP" };
const S3 = { key: "neithly-com--s3", name: "S3" };
type Asked = ExtensionPreview["services"][number];
const asks = (service: Asked["service"], given: Partial<Asked> = {}): Asked => ({
  extension: STRIPE,
  extensionName: "Stripe",
  service,
  allowed: null,
  who: CODE,
  options: [CODE],
  unanswered: [],
  ...given,
});
const EMAIL = asks("email", { who: SMTP, options: [SMTP, CODE] });
const FILES = asks("files", { who: S3, options: [S3, CODE] });

const installed = {
  slug: STRIPE,
  id: "acme/stripe",
  version: "1.2.0",
  apps: ["api"],
  settings: { test: true },
  tables: [],
  routes: [],
  providers: [],
  overrides: {},
  reason: "chosen",
  provides: [],
  requires: [],
};

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getGetRepositoryMockHandler(repository),
  getListExtensionsMockHandler({ extensions: [stripe], unread: 0 }),
  http.get("*/session", () => HttpResponse.json(signedIn)),
  http.get("*/marketplace", () =>
    HttpResponse.json({ fetchedAt: null, stale: false, extensions: [] }),
  ),
  http.get("*/projects/:projectId/applications", () =>
    HttpResponse.json({
      branch: "dev",
      devBranch: "dev",
      problem: null,
      changed: false,
      applications: project.applications,
      kinds: { [MAIN_API]: "nestjs" },
      unrecognised: [],
    }),
  ),
);

/** What the API was sent, by route. */
let sent: { previews: unknown[]; adds: unknown[]; choices: unknown[] };
beforeEach(async () => {
  sent = { previews: [], adds: [], choices: [] };
  await page.viewport(1280, 900);
});

/** A plan with nothing to say but what is `given`. */
const planOf = (given: Partial<ExtensionPreview>): ExtensionPreview => ({
  baseAddress: null,
  takenRoutes: [],
  plan: "test=true",
  settings: { test: true },
  installed: null,
  conflicts: [],
  files: [{ path: `packages/${STRIPE}/src/pay.ts`, change: "added" }],
  tables: ["stripe_payments"],
  renamable: [],
  routes: [],
  env: [],
  providers: [],
  hooks: [],
  dependencies: [],
  services: [],
  updates: [],
  set: [],
  choices: [],
  satisfied: [],
  declaredConflicts: [],
  adaptations: [],
  problems: [],
  warnings: [],
  said: [],
  ...given,
});

/** The branch has Stripe in `version`, or not; an add asks for `services`. */
function withPreview(services: Asked[], version?: string) {
  worker.use(
    http.get("*/projects/:projectId/extensions", () =>
      HttpResponse.json({
        branch: "dev",
        extensions: version === undefined ? [] : [{ ...installed, version }],
      }),
    ),
    http.post("*/projects/:projectId/extensions/:id/preview", async ({ request }) => {
      const body = (await request.json()) as { services?: Record<string, string | null> };
      sent.previews.push(body);
      return HttpResponse.json(
        planOf({
          installed: version ?? null,
          // As the API answers it: who is chosen answers from then on.
          services: services.map((asked) => {
            const who = body.services?.[asked.service];
            return who === undefined
              ? asked
              : {
                  ...asked,
                  who: asked.options.find((option) => option.key === who) ?? null,
                  unanswered: who === null ? ["api"] : [],
                };
          }),
        }),
      );
    }),
    http.post("*/projects/:projectId/extensions/:id", async ({ request }) => {
      sent.adds.push(await request.json());
      return HttpResponse.json(
        { branch: "dev", files: ["a.ts"], extensions: [STRIPE] },
        { status: 201 },
      );
    }),
  );
}

async function openStep(title: string) {
  const screen = await renderApp(`/extensions/${STRIPE}?project=boutique`);
  await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
  const dialog = screen.getByRole("dialog", { name: title });
  await dialog.getByRole("button", { name: "Continuer" }).click();
  await dialog.getByRole("button", { name: "Continuer" }).click();
  await expect.element(dialog.getByText(/^\d?Services$/)).toBeVisible();
  return { screen, dialog };
}

describe("the services an extension asks for when it is added", () => {
  it("are all allowed at the start, and the add says what the person refused", async () => {
    withPreview([EMAIL, FILES]);
    const { dialog } = await openStep("Ajouter Stripe à Boutique");
    await expect
      .element(dialog.getByText("Ce que Stripe pourra faire avec les services du projet."))
      .toBeVisible();
    await expect.element(dialog.getByText("Par SMTP")).toBeVisible();
    const email = dialog.getByRole("switch", { name: "Stripe : E-mails" });
    const files = dialog.getByRole("switch", { name: "Stripe : Fichiers" });
    await expect.element(email).toBeChecked();
    await expect.element(files).toBeChecked();

    await files.click();
    await expect
      .element(dialog.getByText("Refusé : elle ne pourra ni garder ni relire de fichier."))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Continuer" }).click();
    await dialog.getByRole("button", { name: "Ajouter en brouillons" }).click();
    await expect.element(page.getByText(/est ajouté en brouillons sur dev/)).toBeVisible();
    expect(sent.adds).toEqual([
      { branch: "dev", apps: ["api"], settings: { test: true }, allow: { [STRIPE]: ["email"] } },
    ]);
  });

  it("offers to choose who answers one that no one does, and says what fails meanwhile", async () => {
    withPreview([EMAIL, asks("files", { who: null, options: [CODE], unanswered: ["api"] })]);
    const { dialog } = await openStep("Ajouter Stripe à Boutique");
    const who = dialog.getByRole("combobox", { name: "Fichiers : qui répond" });
    await expect.element(who).toHaveValue("");
    const missing = dialog.getByText(/Personne ne garde les fichiers dans ce projet/);
    await expect.element(missing).toBeVisible();

    await who.selectOptions("Code du projet");
    await expect.element(missing).not.toBeInTheDocument();
    // Still there to change one's mind.
    await expect.element(who).toHaveValue("project");
    await dialog.getByRole("button", { name: "Continuer" }).click();
    await dialog.getByRole("button", { name: "Ajouter en brouillons" }).click();
    await expect.element(page.getByText(/est ajouté en brouillons sur dev/)).toBeVisible();
    expect(sent.adds).toEqual([
      expect.objectContaining({
        allow: { [STRIPE]: ["email", "files"] },
        services: { files: "project" },
      }),
    ]);
  });

  it("puts first the one an update asks for the first time, and keeps a refusal made before", async () => {
    withPreview([{ ...EMAIL, allowed: true }, { ...FILES, allowed: false }, asks("ai")], "1.1.0");
    const { dialog } = await openStep("Mettre à jour Stripe de 1.1.0 à 1.2.0");
    await expect.element(dialog.getByText("Stripe 1.2.0 demande un service de plus")).toBeVisible();
    await expect
      .element(dialog.getByText("La version 1.1.0 ne se servait pas de votre modèle d'IA."))
      .toBeVisible();
    await expect.element(dialog.getByText("Nouveau")).toBeVisible();
    const switches = dialog.getByRole("switch");
    await expect.element(switches.nth(0)).toHaveAccessibleName("Stripe : Modèle d'IA");
    await expect.element(switches.nth(0)).toBeChecked();
    await expect.element(switches.nth(1)).toBeChecked();
    await expect.element(switches.nth(2)).not.toBeChecked();
    await dialog.getByRole("button", { name: "Continuer" }).click();
    await dialog.getByRole("button", { name: "Mettre à jour en brouillons" }).click();
    await expect.poll(() => sent.adds).toHaveLength(1);
    expect(sent.adds[0]).toMatchObject({ allow: { [STRIPE]: ["email", "ai"] } });
  });

  it("has no step for an extension that asks for none", async () => {
    withPreview([]);
    const screen = await renderApp(`/extensions/${STRIPE}?project=boutique`);
    await screen.getByRole("button", { name: "Ajouter aux applications de Boutique" }).click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("button", { name: "Continuer" }).click();
    await dialog.getByRole("button", { name: "Continuer" }).click();
    await expect
      .element(dialog.getByRole("button", { name: "Ajouter en brouillons" }))
      .toBeVisible();
    expect(dialog.getByText(/^\d?Services$/).elements()).toHaveLength(0);
    expect(sent.previews[0]).not.toHaveProperty("allow");
  });
});

type Service = ProjectServices["services"][number];
const by = (id: string, name: string, allowed: boolean, unanswered: string[] = []) => ({
  key: id.replace("/", "--"),
  id,
  name,
  allowed,
  unanswered,
});
const services = (): Service[] => [
  {
    service: "email",
    who: SMTP,
    options: [SMTP, CODE],
    askedBy: [by("neithly-com/basic-auth", "Basic Auth", true), by("acme/stripe", "Stripe", true)],
  },
  { service: "files", who: S3, options: [S3, CODE], askedBy: [by("acme/stripe", "Stripe", true)] },
  { service: "ai", who: CODE, options: [CODE], askedBy: [by("acme/stripe", "Stripe", false)] },
];

/** The services of the branch, changed by what the API is sent as it changes them. */
function withServices(
  version = "1.2.0",
  now = services(),
  announced: () => Partial<ExtensionPreview> = () => ({}),
) {
  worker.use(
    http.get("*/projects/:projectId/extensions", () =>
      HttpResponse.json({ branch: "dev", extensions: [{ ...installed, version }] }),
    ),
    http.get("*/projects/:projectId/services", () =>
      HttpResponse.json({ branch: "dev", services: now }),
    ),
    http.put("*/projects/:projectId/services", async ({ request }) => {
      const body = (await request.json()) as {
        services?: Record<string, string | null>;
        allow?: Record<string, string[]>;
      };
      sent.choices.push(body);
      for (const each of now) {
        const who = body.services?.[each.service];
        if (who !== undefined) each.who = each.options.find(({ key }) => key === who) ?? null;
        for (const asked of each.askedBy) {
          const allowed = body.allow?.[asked.key];
          if (allowed) asked.allowed = allowed.includes(each.service);
          asked.unanswered = each.who === null ? ["api"] : [];
        }
      }
      const files = Object.values(body.services ?? {}).includes("project")
        ? ["apps/api/src/email.answer.ts"]
        : [];
      return HttpResponse.json(
        { branch: "dev", files: ["neithly-studio.extensions.json", ...files], extensions: [] },
        { status: 201 },
      );
    }),
    http.post("*/projects/:projectId/extensions/:id/preview", () =>
      HttpResponse.json(planOf({ installed: version, ...announced() })),
    ),
    http.post("*/projects/:projectId/extensions/:id", async ({ request }) => {
      sent.adds.push(await request.json());
      return HttpResponse.json({ branch: "dev", files: [], extensions: [STRIPE] }, { status: 201 });
    }),
  );
}

describe("the services of a project", () => {
  const open = () => renderApp("/projects/boutique/settings?tab=services");

  it("say who answers and who asks, and each choice is written as drafts at once", async () => {
    withServices();
    const screen = await open();
    const ai = screen.getByRole("switch", { name: "Stripe : Modèle d'IA" });
    await expect.element(ai).not.toBeChecked();
    await expect.element(screen.getByText("Refusé")).toBeVisible();
    await ai.click();
    await expect.element(ai).toBeChecked();
    await expect.element(screen.getByText(/C'est écrit en brouillons sur dev/)).toBeVisible();

    const who = screen.getByRole("combobox", { name: "E-mails : qui répond" });
    await who.click();
    await screen.getByRole("option", { name: "Code du projet" }).click();
    await expect
      .element(screen.getByText(/complétez apps\/api\/src\/email.answer.ts/))
      .toBeVisible();
    await who.click();
    await screen.getByRole("option", { name: "Personne" }).click();
    await expect
      .element(screen.getByText("Personne ne répond : chaque appel échoue."))
      .toBeVisible();
    expect(sent.choices).toEqual([
      { branch: "dev", allow: { [STRIPE]: ["email", "files", "ai"] } },
      { branch: "dev", services: { email: "project" } },
      { branch: "dev", services: { email: null } },
    ]);
  });

  it("says why a choice was not written, and keeps what the branch has", async () => {
    withServices();
    worker.use(
      http.put("*/projects/:projectId/services", () =>
        HttpResponse.json(
          { statusCode: 409, problem: "branch_protected", message: "The branch dev is protected" },
          { status: 409 },
        ),
      ),
    );
    const screen = await open();
    const files = screen.getByRole("switch", { name: "Stripe : Fichiers" });
    await files.click();
    await expect.element(screen.getByText(/Le choix n'a pas été écrit/)).toBeVisible();
    await expect.element(files).toBeChecked();
  });

  it("are read by a reader, who changes nothing", async () => {
    withServices();
    worker.use(
      http.get("*/session", () =>
        HttpResponse.json({ ...signedIn, account: { ...signedIn.account, role: "reader" } }),
      ),
    );
    const screen = await open();
    await expect.element(screen.getByRole("switch", { name: "Stripe : Fichiers" })).toBeDisabled();
    await expect
      .element(screen.getByRole("combobox", { name: "E-mails : qui répond" }))
      .toBeDisabled();
  });

  it("says when no extension asks for any", async () => {
    withServices("1.2.0", []);
    const screen = await open();
    await expect
      .element(screen.getByText("Aucune extension de dev ne demande de service."))
      .toBeVisible();
  });
});

describe("the settings of an extension in a project", () => {
  const open = () => renderApp(`/extensions/${STRIPE}?project=boutique&tab=settings`);

  it("change the services it may use alone, without installing it again", async () => {
    withServices();
    const screen = await open();
    const apply = screen.getByRole("button", { name: "Appliquer en brouillons" });
    await expect.element(apply).toBeDisabled();
    await expect.element(screen.getByText("Par le code du projet")).toBeVisible();
    await screen.getByRole("switch", { name: "Stripe : Fichiers" }).click();
    await apply.click();
    await expect.element(screen.getByText(/C'est écrit en brouillons sur dev/)).toBeVisible();
    expect(sent.choices).toEqual([{ branch: "dev", allow: { [STRIPE]: ["email"] } }]);
    expect(sent.adds).toEqual([]);
    // It starts again from what the branch says now.
    await expect
      .element(screen.getByRole("switch", { name: "Stripe : Fichiers" }))
      .not.toBeChecked();
    await expect.element(apply).toBeDisabled();
  });

  it("send its settings with the services, and give them back with « Annuler »", async () => {
    withServices();
    const screen = await open();
    const test = screen.getByRole("switch", { name: "Mode test" });
    await test.click();
    await screen.getByRole("button", { name: "Annuler" }).click();
    await expect.element(test).toBeChecked();
    // An application is only added: the one that has it stays, and why is said.
    await screen.getByRole("button", { name: "Retirer API principale" }).click();
    await expect.element(screen.getByText(/Pour la retirer d'une application/)).toBeVisible();
    await test.click();
    await screen.getByRole("button", { name: "Appliquer en brouillons" }).click();
    await expect
      .poll(() => sent.adds)
      .toEqual([
        {
          branch: "dev",
          apps: ["api"],
          settings: { test: false },
          allow: { [STRIPE]: ["email", "files"] },
        },
      ]);
  });

  it("say before writing the files left in conflict, the warnings, and what stops it", async () => {
    let announced: Partial<ExtensionPreview> = {
      conflicts: ["packages/acme--stripe/src/pay.ts"],
      warnings: ["apps/api still imports zod"],
    };
    withServices(undefined, undefined, () => announced);
    const screen = await open();
    await screen.getByRole("switch", { name: "Mode test" }).click();
    await expect.element(screen.getByText("packages/acme--stripe/src/pay.ts")).toBeVisible();
    await expect.element(screen.getByText("apps/api still imports zod")).toBeVisible();
    const apply = screen.getByRole("button", { name: "Appliquer en brouillons" });
    await expect.element(apply).toBeEnabled();

    announced = { problems: ["two routes answer /pay"] };
    await screen.getByRole("switch", { name: "Stripe : Fichiers" }).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("two routes answer /pay");
    await expect.element(apply).toBeDisabled();
    expect(sent.adds).toEqual([]);
  });

  it("keep the settings of an older version closed, the services open", async () => {
    withServices("1.1.0");
    const screen = await open();
    await expect.element(screen.getByText(/Cette branche a la version 1.1.0/)).toBeVisible();
    await expect.element(screen.getByRole("switch", { name: "Mode test" })).toBeDisabled();
    await expect.element(screen.getByRole("switch", { name: "Stripe : E-mails" })).toBeEnabled();
  });
});
