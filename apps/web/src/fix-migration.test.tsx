import "./styles.css";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { MigrationTrial } from "#src/api/generated/api.schemas";
import { health, project, signedIn } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

// The page that fixes the migrations Dev would refuse (H4, ADR 0087): what it shows of the trial,
// what it sends for each column, and what it refuses to send. docs/test-plan/migrations.md.

const SOON = { timeout: 5000 };
const FILE = "packages/db/migrations/20261223100000_customers_and_orders/migration.sql";
const column = {
  migration: FILE,
  tableRows: 50,
  rows: 50,
};

const dev = { ...project.environments[0]!, slug: "dev", name: "Dev", deployedByTool: true };
const withDev = { ...project, environments: [dev, ...project.environments.slice(1)] };

const blocked: MigrationTrial = {
  pending: ["20261223100000_customers_and_orders"],
  heldBy: null,
  trial: {
    state: "blocked",
    blockers: [
      { kind: "required", table: "clients", column: "phone", type: "text", ...column },
      { kind: "required", table: "clients", column: "birth_date", type: "date", ...column },
      { kind: "required", table: "orders", column: "quantity", type: "integer", ...column },
      {
        kind: "reference",
        table: "orders",
        column: "client_id",
        type: "uuid",
        migration: FILE,
        tableRows: 120,
        rows: 3,
      },
      {
        kind: "type",
        table: "products",
        column: "price",
        type: "integer",
        migration: FILE,
        tableRows: 12,
        rows: 12,
      },
    ],
  },
};

let answer: MigrationTrial;
const sent: unknown[] = [];

const worker = mockApi(
  getListProjectsMockHandler({ projects: [withDev] }),
  http.get("*/projects/:projectId/repository/migrations/trial", () => HttpResponse.json(answer)),
  http.post("*/projects/:projectId/repository/migrations", async ({ request }) => {
    sent.push(await request.json());
    return HttpResponse.json(
      {
        id: "0198f0b2-0000-7000-8000-0000000000bc",
        kind: "migrations",
        branch: "add-customers",
        commit: null,
        status: "queued",
        createdAt: "2026-12-23T10:00:00.000Z",
        startedAt: null,
        endedAt: null,
        steps: [],
      },
      { status: 202 },
    );
  }),
);

async function open(trial: MigrationTrial) {
  answer = trial;
  sent.length = 0;
  return renderApp("/projects/boutique/environments/dev/migration?branch=add-customers");
}

describe("the page that fixes the migrations Dev would refuse", () => {
  it("lists every column by table, each with what can be done about it", async () => {
    const screen = await open(blocked);
    await expect
      .element(screen.getByText(/elle refuserait 5 colonnes dans 3 tables/), SOON)
      .toBeVisible();
    const table = screen.getByRole("table");
    await expect.element(table.getByText("50 lignes n'ont pas de valeur").first()).toBeVisible();
    await expect
      .element(table.getByText("1 valeur ne peut pas devenir integer", { exact: false }))
      .not.toBeInTheDocument();
    await expect
      .element(table.getByText(/12 valeurs ne peuvent pas devenir integer/))
      .toBeVisible();
    // A foreign key starts on undoing, never on emptying the rows: that loses a datum.
    const key = screen.getByRole("combobox", { name: "Que faire de client_id" });
    await expect.element(key).toHaveValue("undo");
    await expect
      .element(table.getByText("La colonne redevient comme elle était").first())
      .toBeVisible();
    // A required column starts on a value of its type.
    await expect
      .element(screen.getByRole("combobox", { name: "Que faire de phone" }))
      .toHaveValue("value");
    await expect
      .element(screen.getByRole("textbox", { name: "Valeur de phone" }))
      .toHaveValue("unknown");
    // A type that no value can fix has one way out.
    await expect
      .element(screen.getByRole("combobox", { name: "Que faire de price" }))
      .toBeDisabled();
  });

  it("offers a required relation no value: none can point at a row (scenario 13, R5)", async () => {
    const screen = await open({
      pending: blocked.pending,
      heldBy: null,
      trial: {
        state: "blocked",
        blockers: [
          {
            kind: "required",
            table: "tmp_log",
            column: "book_id",
            type: "uuid",
            references: true,
            migration: FILE,
            tableRows: 20,
            rows: 20,
          },
        ],
      },
    });
    const action = screen.getByRole("combobox", { name: "Que faire de book_id" });
    await expect.element(action, SOON).toHaveValue("undo");
    expect(screen.getByRole("option", { name: "Donner une valeur" }).query()).toBeNull();
    await expect
      .element(screen.getByRole("option", { name: "Rendre facultative" }))
      .toBeInTheDocument();
  });

  it("says nothing is merged to wait for once Dev runs the branch (scenario 13, R6)", async () => {
    answer = blocked;
    const screen = await renderApp("/projects/boutique/environments/dev/migration?branch=dev");
    await expect.element(screen.getByText(/que Dev exécute/), SOON).toBeVisible();
    expect(screen.getByText(/la branche que vous fusionnez/).query()).toBeNull();
    expect(screen.getByText(/Rien n'est appliqué avant la fusion/).query()).toBeNull();
    await expect.element(screen.getByText(/déjà fusionnée/)).toBeVisible();
  });

  it("sends one fix per column, as chosen", async () => {
    const screen = await open(blocked);
    await expect
      .element(screen.getByRole("textbox", { name: "Valeur de phone" }), SOON)
      .toBeVisible();
    await userEvent.fill(screen.getByRole("textbox", { name: "Valeur de phone" }), "inconnu");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Que faire de client_id" }),
      "optional",
    );
    await expect.element(screen.getByText("3 lignes perdent leur client_id")).toBeVisible();
    await expect
      .element(screen.getByText(/Staging et Production la jouent sur leurs propres lignes/))
      .toBeVisible();
    await screen.getByRole("button", { name: "Enregistrer les corrections" }).click();
    await expect.element(screen.getByText(/Les corrections sont enregistrées/), SOON).toBeVisible();
    expect(sent).toEqual([
      {
        branch: "add-customers",
        fix: {
          undoAll: false,
          fixes: [
            { table: "clients", column: "phone", action: "value", value: "inconnu" },
            { table: "clients", column: "birth_date", action: "value", value: "2000-01-01" },
            { table: "orders", column: "quantity", action: "value", value: "0" },
            { table: "orders", column: "client_id", action: "optional" },
            { table: "products", column: "price", action: "undo" },
          ],
        },
      },
    ]);
  });

  it("does not send a value its column cannot hold", async () => {
    const screen = await open({
      ...blocked,
      trial: {
        state: "blocked",
        blockers: [
          { kind: "required", table: "orders", column: "quantity", type: "integer", ...column },
        ],
      },
    });
    const field = screen.getByRole("textbox", { name: "Valeur de quantity" });
    await expect.element(field, SOON).toHaveValue("0");
    await userEvent.fill(field, "beaucoup");
    await expect
      .element(screen.getByRole("button", { name: "Enregistrer les corrections" }))
      .toBeDisabled();
    expect(sent).toEqual([]);
  });

  it("asks before it undoes the migration, then sends no fix", async () => {
    const screen = await open(blocked);
    await screen.getByRole("button", { name: "Annuler la migration" }).click({ timeout: 5000 });
    const dialog = screen.getByRole("alertdialog", { name: "Annuler la migration ?" });
    await expect.element(dialog).toBeVisible();
    expect(sent).toEqual([]);
    await dialog.getByRole("button", { name: "Annuler la migration" }).click();
    await expect.element(screen.getByText(/Les corrections sont enregistrées/), SOON).toBeVisible();
    expect(sent).toEqual([{ branch: "add-customers", fix: { fixes: [], undoAll: true } }]);
  });

  it("offers no fix for a refusal no fix settles, only to undo", async () => {
    const screen = await open({
      pending: ["20261223100000_customers_and_orders"],
      heldBy: null,
      trial: {
        state: "blocked",
        blockers: [
          { kind: "other", migration: FILE, table: null, message: 'relation "x" does not exist' },
        ],
      },
    });
    await expect.element(screen.getByText(/aucune correction ne règle/), SOON).toBeVisible();
    // A statement fails, not a column: no « 0 colonne dans 0 table » (R9).
    await expect.element(screen.getByText(/aucune colonne ne la bloque/), SOON).toBeVisible();
    expect(screen.getByText(/0 colonne/).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Enregistrer les corrections" }).query()).toBeNull();
    await expect
      .element(screen.getByRole("button", { name: "Annuler la migration" }))
      .toBeEnabled();
  });

  it("says why nothing was tried, and runs nothing", async () => {
    const screen = await open({
      pending: ["20261223100000_customers_and_orders"],
      heldBy: null,
      trial: { state: "untried", reason: "hand_written", migration: FILE },
    });
    await expect
      .element(screen.getByText(/écrite à la main : l'outil ne sait pas l'essayer/), SOON)
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Enregistrer les corrections" }).query()).toBeNull();
  });

  it("does not touch what another environment may have applied", async () => {
    const screen = await open({ ...blocked, heldBy: "Staging" });
    await expect.element(screen.getByText(/Staging a peut-être déjà appliqué/), SOON).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Annuler la migration" }))
      .toBeDisabled();
  });

  it("shows a reader what it holds and none of the buttons that write", async () => {
    worker.use(
      http.get("*/session", () =>
        HttpResponse.json({ ...signedIn, account: { ...signedIn.account, role: "reader" } }),
      ),
    );
    const screen = await open(blocked);
    await expect.element(screen.getByRole("table"), SOON).toBeVisible();
    expect(screen.getByRole("button", { name: "Enregistrer les corrections" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Annuler la migration" }).query()).toBeNull();
  });

  it("says when Dev would accept the migrations", async () => {
    const screen = await open({ pending: [], heldBy: null, trial: { state: "none" } });
    await expect.element(screen.getByText("Rien à corriger"), SOON).toBeVisible();
  });
});

describe("the uniqueness that rows already break (#1957)", () => {
  const duplicates: MigrationTrial = {
    pending: ["20261223100000_customers_and_orders"],
    heldBy: null,
    trial: {
      state: "blocked",
      blockers: [
        {
          kind: "duplicate",
          migration: FILE,
          table: "clients",
          column: "email",
          columns: ["email"],
          ignoreCase: true,
          tableRows: 430,
          rows: 430,
        },
        {
          kind: "duplicate",
          migration: FILE,
          table: "orders",
          column: "city, code",
          columns: ["city", "code"],
          tableRows: 50,
          rows: 2,
        },
      ],
    },
  };
  /** An API of Dev that answers, with the features it lists. */
  const apiWith = (features: string[]) =>
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/health", () =>
        HttpResponse.json({
          ...health,
          applications: [
            {
              applicationId: project.applications[0]!.id,
              state: "up",
              self: null,
              revision: features.length > 0 ? 29 : 28,
              features,
              http: { status: 200 },
              figures: null,
            },
          ],
        }),
      ),
    );

  it("says how many rows share a value, never a value, with a link to those rows and one way out", async () => {
    apiWith(["explicit", "rows.duplicates"]);
    const screen = await open(duplicates);
    const table = screen.getByRole("table");
    await expect
      .element(
        table.getByText(
          "430 lignes partagent leur valeur avec une autre ligne, sans tenir compte des majuscules, et cette colonne doit être unique",
        ),
        SOON,
      )
      .toBeVisible();
    await expect
      .element(
        table.getByText(
          "2 lignes partagent leur valeur avec une autre ligne, et cette colonne doit être unique",
        ),
      )
      .toBeVisible();
    // The tool never picks which row stays: undoing the change is the only fix.
    await expect
      .element(screen.getByRole("combobox", { name: "Que faire de email" }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("combobox", { name: "Que faire de email" }))
      .toHaveValue("undo");
    const links = screen.getByRole("link", { name: "Voir les lignes" });
    await expect.element(links.first(), SOON).toBeVisible();
    const hrefs = links.elements().map((one) => decodeURIComponent(one.getAttribute("href") ?? ""));
    expect(hrefs[0]).toContain("/environments/dev/database");
    expect(hrefs[0]).toContain("table=clients");
    expect(hrefs[0]).toContain('"op":"duplicate"');
    // The scope names columns, not rows: the same link for 2 rows as for 430.
    expect(hrefs[1]).toContain("with");
    await screen.getByRole("button", { name: "Enregistrer les corrections" }).click();
    await expect.element(screen.getByText(/Les corrections sont enregistrées/), SOON).toBeVisible();
    expect(sent).toEqual([
      {
        branch: "add-customers",
        fix: {
          undoAll: false,
          fixes: [
            { table: "clients", column: "email", action: "undo" },
            { table: "orders", column: "city, code", action: "undo" },
          ],
        },
      },
    ]);
  });

  it("keeps the count and shows no link when the API of the project is older than revision 29", async () => {
    apiWith([]);
    const screen = await open(duplicates);
    await expect.element(screen.getByText(/430 lignes partagent leur valeur/), SOON).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Voir les lignes" }))
      .not.toBeInTheDocument();
  });
});

describe("the banner of a Dev blocked by a migration (H4)", () => {
  const stopped = (output: string) => ({
    branch: "dev",
    head: "b".repeat(40),
    commit: "a".repeat(40),
    deployedAt: "2026-12-23T10:00:00.000Z",
    applications: [],
    job: {
      id: "0198f0b2-0000-7000-8000-0000000000d2",
      kind: "dev",
      branch: "dev",
      commit: "b".repeat(40),
      status: "failed",
      createdAt: "2026-12-23T10:00:00.000Z",
      startedAt: "2026-12-23T10:00:00.000Z",
      endedAt: "2026-12-23T10:01:00.000Z",
      steps: [
        {
          name: "migrate",
          status: "failed",
          startedAt: null,
          endedAt: null,
          exitCode: 1,
          output,
        },
      ],
    },
  });

  it("says what stops Dev, with the way to the page, on every page of the project", async () => {
    answer = blocked;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/dev", () =>
        HttpResponse.json(
          stopped("Migration 20261223100000_customers_and_orders failed: column contains nulls\n"),
        ),
      ),
    );
    const screen = await renderApp("/projects/boutique/environments/dev/workflows");

    const banner = screen.getByRole("alert", { name: "Dev est bloqué" });
    await expect
      .element(banner, SOON)
      .toMatchTextContent(
        /^Dev est bloqué : après le push sur dev, la migration 20261223100000_customers_and_orders échoue sur 5 colonnes dans 3 tables\./,
      );
    await expect
      .element(banner.getByRole("link", { name: "Corriger la migration" }))
      .toHaveAttribute("href", expect.stringContaining("/environments/dev/migration?branch=dev"));
  });

  it("is also at the top of the editor", async () => {
    answer = blocked;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/dev", () =>
        HttpResponse.json(
          stopped("Migration 20261223100000_customers_and_orders failed: column contains nulls\n"),
        ),
      ),
    );
    const screen = await renderApp("/projects/boutique/editor");

    await expect.element(screen.getByRole("alert", { name: "Dev est bloqué" }), SOON).toBeVisible();
  });

  it("says nothing when the deploy failed for another reason", async () => {
    answer = blocked;
    worker.use(
      http.get("*/projects/:projectId/environments/:environmentId/dev", () =>
        HttpResponse.json(stopped("build failed\n")),
      ),
    );
    const screen = await renderApp("/projects/boutique/environments/dev/workflows");

    await expect.element(screen.getByRole("heading", { name: "Workflows" }), SOON).toBeVisible();
    expect(screen.getByRole("alert", { name: "Dev est bloqué" }).query()).toBeNull();
  });
});
