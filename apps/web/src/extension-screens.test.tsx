// The screens extensions bring (ADR 0090), opened as the console shows them: a page of the menu,
// a slot another extension fills, and a value written back as a draft of the branch.
import "./styles.css";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { page } from "vitest/browser";

import type { Project, Repository } from "#src/api/generated/api.schemas";
import { signedIn } from "#src/test-fixtures";
import { linkedRepository, project as fixture } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const SHA = "a".repeat(40);
const SETTINGS = "packages/hello/data/settings.json";

const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};
const project: Project = {
  ...fixture,
  environments: [
    ...fixture.environments,
    {
      ...fixture.environments[0]!,
      id: "0d0d0d0d-0000-4000-8000-000000000001",
      slug: "dev",
      name: "Dev",
      branch: "main",
      deployedByTool: true,
    },
  ],
};

const screens = {
  branch: "main",
  screens: [
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "settings",
        title: { key: "settings.title" },
        at: "ui.project-page@1",
        rank: 50,
        body: [
          {
            type: "text",
            text: { key: "settings.applies" },
          },
          {
            type: "field",
            document: "settings.json",
            path: "strict",
            label: { en: "Refuse when no rule", fr: "Refuser sans règle" },
            control: "toggle",
          },
          { type: "slot", at: "hello#settings.section@1", mode: "multiple" },
        ],
      },
    },
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "layout",
        title: { en: "Layout", fr: "Mise en page" },
        at: "ui.project-page@1",
        rank: 60,
        width: "wide",
        body: [
          {
            type: "tabs",
            label: { en: "Sections", fr: "Sections" },
            extend: { at: "hello#tabs.tab@1" },
            tabs: [{ id: "own", label: { en: "Own", fr: "Propre" }, body: [] }],
          },
        ],
      },
    },
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "sim",
        width: "wide",
        title: { en: "Simulation", fr: "Simulation" },
        at: "ui.project-page@1",
        rank: 70,
        body: [
          {
            type: "picker",
            name: "person",
            label: { en: "Person", fr: "Personne" },
            rows: { table: "app_people", label: "name", value: "id" },
          },
          {
            type: "simulate",
            title: { en: "Simulate", fr: "Simuler" },
            roles: { document: "settings.json", path: "roles", key: "id", title: "name" },
            personFrom: "person",
            scenarios: { document: "settings.json", path: "scenarios" },
          },
        ],
      },
    },
    {
      // A user or, where another extension brings groups, a group, with a switch (#1907).
      extension: "hello",
      screen: {
        ui: 1,
        id: "choose",
        width: "wide",
        title: { en: "Counting for", fr: "Compter pour" },
        at: "ui.project-page@1",
        rank: 75,
        body: [
          {
            type: "simulate",
            title: { en: "Simulate", fr: "Simuler" },
            roles: { document: "settings.json", path: "roles", key: "id", title: "name" },
            choose: {
              person: {
                label: { en: "User", fr: "Utilisateur" },
                rows: { table: "app_people", label: "name", value: "id" },
              },
              group: {
                when: { extension: "hello-teams" },
                label: { en: "Group", fr: "Groupe" },
                rows: { table: "app_teams", label: "name", value: "id" },
              },
            },
          },
        ],
      },
    },
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "who",
        width: "wide",
        title: { en: "One person", fr: "Une personne" },
        at: "ui.project-page@1",
        rank: 80,
        body: [
          {
            type: "picker",
            name: "person",
            label: { en: "Person", fr: "Personne" },
            rows: { table: "app_people", label: "name", value: "id" },
          },
          {
            type: "simulate",
            title: { en: "Rights of the person", fr: "Droits de la personne" },
            roles: { document: "settings.json", path: "roles", key: "id", title: "name" },
            profiles: { document: "settings.json", path: "profiles", key: "id", title: "name" },
            personFrom: "person",
            roleFrom: { table: "app_user_roles", user: "user_id", value: "role_id" },
            profilesFrom: { table: "app_user_profiles", user: "user_id", value: "profile_id" },
          },
        ],
      },
    },
    {
      extension: "hello-teams",
      screen: {
        ui: 1,
        id: "extra",
        title: { en: "Extra tab", fr: "Onglet ajouté" },
        at: "hello#tabs.tab@1",
        rank: 50,
        body: [
          {
            type: "stack",
            columns: 2,
            panel: true,
            children: [
              {
                type: "field",
                document: "settings.json",
                path: "mode",
                label: { en: "Mode", fr: "Mode" },
                control: "cards",
                options: [
                  { value: "all", label: { en: "Everyone", fr: "Tout le monde" } },
                  {
                    value: "teams",
                    label: { en: "By team", fr: "Par équipe" },
                    hint: { en: "Groups", fr: "Groupes" },
                  },
                ],
              },
              {
                type: "if",
                document: "settings.json",
                path: "mode",
                equals: "teams",
                children: [{ type: "text", text: { en: "Team table", fr: "Table des équipes" } }],
              },
            ],
          },
        ],
      },
    },
    {
      extension: "hello-teams",
      screen: {
        ui: 1,
        id: "teams",
        title: { en: "Teams", fr: "Équipes" },
        at: "hello#settings.section@1",
        rank: 50,
        body: [
          {
            type: "field",
            document: "settings.json",
            path: "team",
            label: { en: "Team column", fr: "Colonne d'équipe" },
            control: "text",
          },
        ],
      },
    },
    {
      // The same rows drawn as a table: labels once as headers, the add button above (#1910).
      extension: "hello",
      screen: {
        ui: 1,
        id: "profiles-table",
        title: "Profiles table",
        at: "ui.project-page@1",
        rank: 61,
        body: [
          {
            type: "list",
            layout: "table",
            document: "profiles.json",
            path: "profiles",
            item: [
              {
                type: "field",
                document: "profiles.json",
                path: "name",
                label: "Name",
                control: "text",
              },
              {
                type: "field",
                document: "profiles.json",
                path: "about",
                label: "About",
                control: "text",
              },
            ],
            add: { label: "Add a profile", default: { name: "New" }, position: "top" },
            removable: true,
            maxItems: 50,
          },
        ],
      },
    },
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "profiles",
        title: "Profiles",
        at: "ui.project-page@1",
        rank: 60,
        body: [
          { type: "callout", text: "Profiles add up.", tone: "info" },
          { type: "badge", text: "extension", tone: "info" },
          {
            type: "list",
            document: "profiles.json",
            path: "profiles",
            item: [
              {
                type: "field",
                document: "profiles.json",
                path: "name",
                label: "Name",
                control: "text",
              },
            ],
            add: { label: "Add a profile", default: { name: "New" } },
            removable: true,
            maxItems: 50,
          },
        ],
      },
    },
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "roles",
        title: "Roles",
        at: "ui.project-page@1",
        rank: 80,
        body: [
          {
            type: "tree",
            views: true,
            document: "rights.json",
            path: "tree",
            id: "id",
            parent: "parent",
            card: {
              title: "name",
              subtitle: "about",
              badges: [{ when: "system", text: "System" }],
              count: { table: "auth_users", column: "role" },
            },
            apart: { id: "defaultRole", label: "Outside the tree", badge: "Default" },
            lock: "system",
            removeAlso: ["rules.*.{id}"],
            menu: [{ label: "Delete…", tone: "danger", opens: "delete-role" }],
            actions: ["rename", "add"],
            add: { label: "Add a role", default: { name: "New role" } },
            movable: true,
            maxItems: 100,
            detail: [
              {
                type: "field",
                document: "rights.json",
                path: "{node}.about",
                label: "About",
                control: "text",
              },
            ],
          },
          {
            type: "dialog",
            id: "delete-role",
            title: "Delete this role?",
            body: [{ type: "text", text: "Its rules are removed with it." }],
            confirm: { label: "Delete the role", tone: "danger", does: "remove-node" },
          },
        ],
      },
    },
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "heat",
        title: "Heat",
        at: "ui.project-page@1",
        rank: 90,
        body: [
          {
            type: "table",
            rows: { tool: "tables" },
            search: true,
            heat: {
              scale: [
                { max: 0, tone: "neutral", label: "Nothing" },
                { max: 50, tone: "warning", label: "Some", icon: "eye" },
                { max: 100, tone: "success", label: "All" },
              ],
            },
            columns: [
              {
                type: "column",
                key: "manager",
                title: "Manager",
                cells: [
                  {
                    type: "field",
                    document: "rights.json",
                    path: "rules.{row}.{column}.{field}",
                    key: "read",
                    label: "Read",
                    control: "choice",
                    options: [
                      { value: "none", label: "No rule", weight: 0 },
                      { value: "allow", label: "Allowed", weight: 50 },
                      { value: "all", label: "Everything", weight: 100 },
                    ],
                  },
                ],
              },
              {
                // A role that goes beyond every rule is drawn as the strongest step.
                type: "column",
                each: {
                  document: "rights.json",
                  path: "roles",
                  key: "id",
                  title: "name",
                  bypass: { when: "system", text: "Goes beyond every rule" },
                },
                cells: [
                  {
                    type: "field",
                    document: "rights.json",
                    path: "rules.{row}.{column}.{field}",
                    key: "read",
                    label: "Read",
                    control: "choice",
                    options: [{ value: "none", label: "No rule", weight: 0 }],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "sections",
        title: "Sections",
        at: "ui.project-page@1",
        rank: 84,
        body: [
          {
            type: "section",
            title: "Sign-in",
            description: "How people prove who they are.",
            tone: "warning",
            children: [
              {
                type: "stack",
                direction: "column",
                columns: 2,
                widths: [2, 1],
                panel: false,
                children: [
                  { type: "text", text: "Wide side" },
                  { type: "text", text: "Narrow side" },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "tabs",
        title: "Tabs",
        at: "ui.project-page@1",
        rank: 85,
        body: [
          {
            type: "tabs",
            label: "Parts",
            tabs: [
              {
                id: "first",
                label: "First",
                body: [
                  { type: "text", text: "Body of the first tab" },
                  { type: "button", label: "Choose profiles", opens: "pick" },
                  { type: "menu", label: "More", items: [{ label: "Details", opens: "side" }] },
                ],
              },
              {
                id: "second",
                label: "Second",
                body: [{ type: "text", text: "Body of the second" }],
              },
            ],
          },
          {
            type: "drawer",
            id: "side",
            title: "Details",
            body: [{ type: "text", text: "Seen from the side" }],
          },
          {
            type: "dialog",
            id: "pick",
            title: "Available for",
            body: [
              {
                type: "field",
                document: "rights.json",
                path: "availableFor",
                label: "Roles",
                control: "multiselect",
                choices: { document: "rights.json", path: "tree", key: "id", title: "name" },
              },
            ],
          },
        ],
      },
    },
    {
      extension: "hello",
      screen: {
        ui: 1,
        id: "matrix",
        title: "Rights",
        at: "ui.project-page@1",
        rank: 70,
        body: [
          {
            type: "table",
            rows: { tool: "tables" },
            rowTitle: "Table",
            columns: [
              {
                type: "column",
                // Said under the title of every role the column makes (#1904).
                badge: "Role",
                each: {
                  document: "rights.json",
                  path: "roles",
                  key: "id",
                  title: "name",
                  // Said under the title of the default role only (#1904).
                  badges: [{ keyAt: "defaultRole", text: "By default" }],
                  bypass: { when: "system", text: "Passes every rule", with: "adminBypass" },
                },
                extend: { at: "hello#matrix.row@1" },
                // The rights of a role are a list of actions per table, in the role itself.
                cells: ["read", "create", "update", "delete"].map((action, at) => ({
                  type: "field",
                  document: "rights.json",
                  path: "rules.{row}.{column}.{field}",
                  key: action,
                  label: action[0]!.toUpperCase() + action.slice(1),
                  control: "choice",
                  icon: ["eye", "plus", "pencil", "trash"][at],
                  extend: { at: "hello#matrix.cell@1" },
                  options: [
                    { value: "none", label: "No rule", state: "none" },
                    {
                      value: "denied",
                      label: "Refused",
                      state: "denied",
                      hint: "Refused by the role",
                    },
                    { value: "allow", label: "Allowed", tone: "success" },
                    // Needs an extension that is not installed here.
                    {
                      value: "review",
                      label: "Under review",
                      when: { extension: "hello-absent" },
                    },
                  ],
                })),
              },
              { type: "slot", at: "hello#matrix.column@1", mode: "multiple" },
            ],
            legend: [{ text: "Dotted: no rule." }],
          },
        ],
      },
    },
    {
      // Rows read from a document, each with a muted line under its name (#1908).
      extension: "hello",
      screen: {
        ui: 1,
        id: "named",
        title: "Named",
        at: "ui.project-page@1",
        rank: 80,
        body: [
          {
            type: "table",
            rows: {
              document: "rights.json",
              path: "named",
              key: "id",
              title: "id",
              subtitle: [{ path: "description" }, { path: "table", text: "table {value}" }],
            },
            columns: [
              {
                type: "column",
                key: "manager",
                title: "Manager",
                cells: [
                  {
                    type: "field",
                    document: "rights.json",
                    path: "named.{row}.{column}",
                    label: "Granted",
                    control: "choice",
                    icon: "check",
                    options: [
                      { value: "none", label: "No rule", state: "none" },
                      { value: "allow", label: "Allowed", tone: "success" },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      // The scope: another extension adds a second choice to each icon, in its own document.
      extension: "hello-scope",
      screen: {
        ui: 1,
        id: "scope-choice",
        title: "Scope",
        at: "hello#matrix.cell@1",
        rank: 50,
        body: [
          {
            type: "choice-group",
            document: "scope.json",
            path: "rules.{row}.{column}.{field}",
            label: "Scope",
            options: [
              { value: "all", label: "Everyone", mark: "dot" },
              { value: "group", label: "Their group", mark: "triangle" },
              { value: "group+1", label: "Their group and 1 level below", mark: "triangle" },
              { value: "own", label: "Their own rows", mark: "square" },
            ],
          },
        ],
      },
    },
    {
      // The scope of a whole row of icons, once per table and role.
      extension: "hello-scope",
      screen: {
        ui: 1,
        id: "row-scope",
        title: "Row scope",
        at: "hello#matrix.row@1",
        rank: 50,
        body: [
          {
            type: "choice-group",
            document: "scope.json",
            path: "rows.{row}.{column}",
            label: "Row scope",
            options: [
              { value: "all", label: "Everyone", mark: "dot" },
              { value: "own", label: "Their own rows", mark: "square" },
            ],
          },
        ],
      },
    },
    {
      extension: "hello-profiles",
      screen: {
        ui: 1,
        id: "profile-columns",
        title: "Profile columns",
        at: "hello#matrix.column@1",
        rank: 50,
        body: [
          {
            type: "column",
            each: {
              document: "rights.json",
              path: "profiles",
              key: "id",
              title: "name",
              badge: "kind",
            },
            cells: [
              {
                type: "field",
                document: "rights.json",
                path: "rules.{row}.{column}.{field}",
                key: "read",
                label: "Read",
                control: "choice",
                icon: "eye",
                options: [
                  { value: "none", label: "No rule", state: "none" },
                  { value: "allow", label: "Allowed", tone: "success" },
                ],
              },
            ],
          },
        ],
      },
    },
  ],
  hidden: [],
  problems: [],
  // One file per language, keys in the screens: "hello-teams" still writes `{ en, fr }`.
  documents: [
    {
      extension: "hello-profiles",
      declarations: [
        { id: "rights", file: "rights.json", maxBytes: 100000, shared: true, default: {} },
      ],
    },
  ],
  locales: [
    {
      extension: "hello",
      messages: {
        en: { "settings.title": "Hello settings", "settings.applies": "Applies to every table." },
        fr: {
          "settings.title": "Réglages de Hello",
          "settings.applies": "S'applique à toutes les tables.",
        },
      },
    },
  ],
  stale: false,
};

let written: { path: string; content: string }[];
let simulated: unknown[];
let counted: unknown[];
let asked: { table: string; columns: string | null; filter: { column: string; value: string }[] }[];
let people: { sort: string | null; columns: string | null; filter: { op: string }[] }[];
let document = JSON.stringify({ strict: false }, null, 2);
let peopleFail = false;
let profilesFail = false;
// The file of another extension, read at its own path.
let scope = "{}";

const worker = mockApi(
  http.get("*/projects", () => HttpResponse.json({ projects: [project] })),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/extension-screens", () => HttpResponse.json(screens)),
  http.get("*/projects/:projectId/repository/drafts/file", () =>
    HttpResponse.json({ statusCode: 404, problem: "not_found" }, { status: 404 }),
  ),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.get("*/projects/:projectId/repository/file", ({ request }) =>
    HttpResponse.json({
      branch: "main",
      path: new URL(request.url).searchParams.get("path"),
      sha: SHA,
      commit: HEAD,
      ...(() => {
        const content = new URL(request.url).searchParams.get("path")?.endsWith("/scope.json")
          ? scope
          : document;
        return { size: content.length, encoding: "utf-8", content };
      })(),
    }),
  ),
  http.get(
    "*/projects/:projectId/environments/:environmentId/tables/:table/rows",
    ({ request, params }) => {
      const query = new URL(request.url).searchParams;
      const filter = JSON.parse(query.get("filter") ?? "[]") as {
        column: string;
        op: string;
        value: string;
      }[];
      if (params.table === "app_people" && peopleFail) {
        return HttpResponse.json({ statusCode: 502, problem: "unreachable" }, { status: 502 });
      }
      if (params.table === "app_people") {
        // The people of the app: searched by name, or one by its id.
        people.push({ sort: query.get("sort"), columns: query.get("columns"), filter });
        const everyone = [
          { id: "u1", name: "Camille Roche" },
          { id: "u2", name: "Alex Martin" },
        ];
        const found = everyone.filter((row) =>
          filter.every((each) =>
            each.op === "contains"
              ? row[each.column as "name"].toLowerCase().includes(each.value.toLowerCase())
              : row[each.column as "id"] === each.value,
          ),
        );
        return HttpResponse.json({ rows: found, total: found.length });
      }
      if (params.table === "app_teams") {
        return HttpResponse.json({ rows: [{ id: "g1", name: "Team A" }], total: 1 });
      }
      if (params.table === "app_user_roles" || params.table === "app_user_profiles") {
        // What a person has: their one role, their profiles. Asked for one column, by user.
        asked.push({ table: params.table as string, columns: query.get("columns"), filter });
        if (profilesFail && params.table === "app_user_profiles") {
          return HttpResponse.json({ statusCode: 500, problem: "unreachable" }, { status: 500 });
        }
        const user = filter.find((each) => each.column === "user_id")?.value;
        const rows =
          user !== "u2"
            ? []
            : params.table === "app_user_roles"
              ? [{ role_id: "manager" }]
              : [{ profile_id: "seller" }, { profile_id: "accountant" }];
        return HttpResponse.json({ rows, total: rows.length });
      }
      counted.push(filter);
      // Admin has three people, Manager one; Support has none and says "0 people".
      const total = { admin: 3, manager: 1, support: 0 }[filter[0]?.value ?? ""];
      return total === undefined
        ? HttpResponse.json({ statusCode: 502, problem: "unreachable" }, { status: 502 })
        : HttpResponse.json({ rows: [], total });
    },
  ),
  http.post("*/projects/:projectId/extension-screens/simulate", async ({ request }) => {
    const body = (await request.json()) as { profiles: string[]; group?: string };
    simulated.push(body);
    return HttpResponse.json({
      rules: "running",
      draftChanges: 2,
      tooLong: false,
      rows: [
        {
          table: "orders",
          count: "exact",
          visible: 128,
          total: 412,
          cost: { index: "none", ms: 62 },
          // Told only for a person with profiles: what gives each answer, and what the role turns down.
          ...(body.profiles.length > 0 && {
            from: { read: "role", update: "seller" },
            refused: ["delete"],
          }),
          // Nobody chosen: the scope that narrows the delete says it, in a mark alone.
          scopes: { delete: "own" },
          actions: { read: "yes", create: "no", update: "yes", delete: "depends" },
        },
        {
          table: "clients",
          count: body.group ? "at-most" : "depends",
          visible: body.group ? 25 : null,
          total: 340,
          scopes: { read: "group" },
          cost: { index: "used", ms: 0.4 },
          actions: { read: "depends", create: "no", update: "no", delete: "no" },
        },
      ],
    });
  }),
  http.put("*/projects/:projectId/extension-screens/documents", async ({ request }) => {
    const body = (await request.json()) as { extension: string; file: string; value: unknown };
    const path = `packages/${body.extension}/data/${body.file}`;
    written.push({ path, content: JSON.stringify(body.value) });
    if (body.file === "scope.json") scope = JSON.stringify(body.value, null, 2);
    else document = JSON.stringify(body.value, null, 2);
    return HttpResponse.json({ path, updatedAt: "2026-12-24T07:00:00.000Z" });
  }),
);

beforeEach(() => {
  peopleFail = false;
  profilesFail = false;
  written = [];
  simulated = [];
  counted = [];
  people = [];
  asked = [];
  document = JSON.stringify({ strict: false }, null, 2);
  scope = "{}";
});

describe("the screens of extensions", () => {
  it("shows a page of the menu, with what another extension adds to it", async () => {
    const screen = await renderApp("/projects/boutique/screens/hello/settings?branch=main");
    await expect.element(screen.getByRole("heading", { name: "Réglages de Hello" })).toBeVisible();
    await expect.element(screen.getByText("S'applique à toutes les tables.")).toBeVisible();
    // What the other extension fills in, named for what it comes from.
    const section = screen.getByRole("region", { name: "Équipes" });
    await expect.element(section.getByText("Fourni par hello-teams")).toBeVisible();
    await expect.element(section.getByLabelText("Colonne d'équipe")).toBeVisible();
    // Its page is in the menu, under a group of its own.
    const entry = screen.getByRole("link", { name: /Réglages de Hello/ });
    await expect.element(entry).toBeVisible();
    // The group's title says it is an extension: no pill is repeated on each line.
    await expect.element(entry.getByText("Extension", { exact: true })).not.toBeInTheDocument();
    await page.screenshot({ path: "./.shots/extension-screen.png" });
  });

  it("keeps a screen shown and says the list is not rechecked once the signed list is past its date", async () => {
    screens.stale = true;
    onTestFinished(() => {
      screens.stale = false;
    });
    const screen = await renderApp("/projects/boutique/screens/hello/settings?branch=main");
    await expect.element(screen.getByRole("heading", { name: "Réglages de Hello" })).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "La liste des extensions officielles est périmée et n'a pas pu être revérifiée.",
        ),
      )
      .toBeVisible();
  });

  it("writes a value as a draft of the branch, in the data of its own extension", async () => {
    const screen = await renderApp("/projects/boutique/screens/hello/settings?branch=main");
    const toggle = screen.getByRole("switch", { name: "Refuser sans règle" });
    // It waits for the value it changes.
    await expect.element(toggle).toBeEnabled();
    await toggle.click();
    await expect.poll(() => written.length).toBe(1);
    expect(written[0]?.path).toBe(SETTINGS);
    expect(JSON.parse(written[0]!.content)).toEqual({ strict: true });
  });

  it("draws the rows of a list, adds one and removes one, as a draft of the whole document", async () => {
    document = JSON.stringify({ profiles: [{ name: "Seller" }, { name: "Driver" }] });
    const screen = await renderApp("/projects/boutique/screens/hello/profiles?branch=main");
    await expect.element(screen.getByText("Profiles add up.")).toBeVisible();
    await expect
      .element(screen.getByRole("textbox", { name: "Name" }).first())
      .toHaveValue("Seller");
    await screen.getByRole("button", { name: "Add a profile" }).click();
    await expect.poll(() => written.length).toBe(1);
    expect(JSON.parse(written[0]!.content)).toEqual({
      profiles: [{ name: "Seller" }, { name: "Driver" }, { name: "New" }],
    });
    await expect.element(screen.getByRole("textbox", { name: "Name" }).nth(2)).toBeVisible();
    await screen.getByRole("button", { name: "Retirer" }).first().click();
    await expect.poll(() => written.length).toBe(2);
    expect(JSON.parse(written[1]!.content)).toEqual({
      profiles: [{ name: "Driver" }, { name: "New" }],
    });
    await page.screenshot({ path: "./.shots/extension-list.png" });
  });

  it("draws a list as a table: the labels once as headers, the add button above, a name for each field", async () => {
    document = JSON.stringify({
      profiles: [{ name: "Seller", about: "Sells" }, { name: "Driver" }],
    });
    const screen = await renderApp("/projects/boutique/screens/hello/profiles-table?branch=main");
    // One header per field, not one label per row.
    await expect.element(screen.getByText("Name", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("About", { exact: true })).toBeVisible();
    expect(screen.getByText("Name", { exact: true }).elements()).toHaveLength(1);
    expect(screen.getByText("Name", { exact: true }).element().tagName).toBe("TH");
    // Each field still has its own name, for a screen reader and for a test.
    await expect
      .element(screen.getByRole("textbox", { name: "Name" }).first())
      .toHaveValue("Seller");
    await expect
      .element(screen.getByRole("textbox", { name: "About" }).first())
      .toHaveValue("Sells");
    // The button is over the table, at the right.
    const add = screen.getByRole("button", { name: "Add a profile" });
    const table = screen.getByRole("table");
    await expect.element(add).toBeVisible();
    expect(
      add.element().compareDocumentPosition(table.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await add.click();
    await expect.poll(() => written.length).toBe(1);
    expect(JSON.parse(written[0]!.content)).toEqual({
      profiles: [{ name: "Seller", about: "Sells" }, { name: "Driver" }, { name: "New" }],
    });
    await screen.getByRole("button", { name: "Retirer" }).first().click();
    await expect.poll(() => written.length).toBe(2);
    expect(JSON.parse(written[1]!.content).profiles[0]).toEqual({ name: "Driver" });
    await page.screenshot({ path: "./.shots/extension-list-table.png" });
  });

  it("draws a grid of icons: rows from the tables, columns from a document and from another extension", async () => {
    document = JSON.stringify({
      roles: [{ id: "manager", name: "Manager" }],
      profiles: [{ id: "seller", name: "Seller", kind: "profile" }],
      rules: {
        clients: {
          manager: { read: "allow", update: "review", delete: "denied" },
          seller: { read: "allow" },
        },
      },
    });
    scope = JSON.stringify({ rules: { clients: { manager: { read: "group" } } } });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          oldVersionColumns: [],
          truncated: false,
          problems: [],
          elements: ["orders", "clients"].map((name) => ({
            kind: "table",
            path: `packages/db/src/tables/${name}.table.ts`,
            at: { line: 1, column: 1 },
            declaredAs: name,
            name,
            columns: [],
          })),
        }),
      ),
    );
    const screen = await renderApp("/projects/boutique/screens/hello/matrix?branch=main");
    await expect.element(screen.getByText("Manager", { exact: true })).toBeVisible();
    // The column of another extension, with its badge.
    await expect.element(screen.getByText("Seller", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("profile", { exact: true })).toBeVisible();
    // The right is in the list of the role, and its scope comes from the other extension's file.
    await expect
      .element(screen.getByRole("button", { name: "clients, Manager, Read: Allowed, Their group" }))
      .toBeVisible();
    // A screen reader hears which row and column a button sets (#1727).
    const refused = screen.getByRole("button", { name: "clients, Manager, Delete: Refused" });
    await expect.element(refused).toBeVisible();
    // Refused, the button still shows its action, in a muted red, without a bar over it (#1728).
    expect(refused.element().querySelector(".lucide-trash-2")).not.toBeNull();
    // A saved value whose extension is gone is still shown, and said.
    await expect
      .element(
        screen.getByRole("button", {
          name: "clients, Manager, Update: Under review, n'est plus proposé",
        }),
      )
      .toBeVisible();
    await page.screenshot({ path: "./.shots/extension-table.png" });
    // Choosing "No rule" takes the action out of the list of that role, and only there.
    await screen
      .getByRole("button", { name: "clients, Manager, Read: Allowed, Their group" })
      .click();
    await screen.getByRole("menuitem", { name: "No rule" }).click();
    await expect.poll(() => written.length).toBe(1);
    expect(JSON.parse(written[0]!.content).rules.clients.manager.read).toBe("none");
    expect(written[0]!.path).toBe("packages/hello/data/rights.json");
    // Choosing a scope writes in the file of the extension that brought it.
    const taken = screen.getByRole("button", {
      name: "clients, Manager, Read: No rule, Their group",
    });
    await expect.element(taken).toBeVisible();
    await taken.click();
    await screen.getByRole("menuitem", { name: "Their own rows" }).click();
    await expect.poll(() => written.length).toBe(2);
    expect(written[1]!.path).toBe("packages/hello-scope/data/scope.json");
    // The scope of the whole row sits before the icons and is written in the same file.
    await screen
      .getByRole("button", { name: "clients, Manager, Row scope, rien de choisi" })
      .first()
      .click();
    await screen.getByRole("menuitem", { name: "Everyone" }).click();
    await expect.poll(() => written.length).toBe(3);
    expect(JSON.parse(written[2]!.content).rows.clients.manager).toBe("all");
    expect(JSON.parse(written[1]!.content).rules.clients.manager.read).toBe("own");
  });

  it("says a system role passes every rule only while the option of the document holds (#1879)", async () => {
    const index = () =>
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          oldVersionColumns: [],
          truncated: false,
          problems: [],
          elements: [
            {
              kind: "table",
              path: "packages/db/src/tables/clients.table.ts",
              at: { line: 1, column: 1 },
              declaredAs: "clients",
              name: "clients",
              columns: [],
            },
          ],
        }),
      );
    const roles = [
      { id: "admin", name: "Admin", system: true },
      { id: "manager", name: "Manager" },
    ];
    worker.use(index());
    // The option is on: only the system role says it.
    document = JSON.stringify({ adminBypass: true, roles, rules: {} });
    const on = await renderApp("/projects/boutique/screens/hello/matrix?branch=main");
    await expect.element(on.getByText("Admin", { exact: true })).toBeVisible();
    await expect.element(on.getByText("Passes every rule")).toBeVisible();
    expect(on.container.textContent?.split("Passes every rule").length).toBe(2);
    await on.unmount();
    // The option is off: the role is still a system role, and says nothing.
    document = JSON.stringify({ adminBypass: false, roles, rules: {} });
    const off = await renderApp("/projects/boutique/screens/hello/matrix?branch=main");
    await expect.element(off.getByText("Admin", { exact: true })).toBeVisible();
    expect(off.container.textContent).not.toContain("Passes every rule");
  });

  it("says a column and the default role, and the marks (#1904, #1906)", async () => {
    document = JSON.stringify({
      defaultRole: "user",
      roles: [
        { id: "user", name: "User" },
        { id: "manager", name: "Manager" },
      ],
      rules: {},
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          oldVersionColumns: [],
          truncated: false,
          problems: [],
          elements: [],
        }),
      ),
    );
    const matrix = await renderApp("/projects/boutique/screens/hello/matrix?branch=main");
    await expect.element(matrix.getByText("Manager", { exact: true })).toBeVisible();
    // The column's own badge is on every role, the default one says so on top.
    expect(matrix.getByText("Role", { exact: true }).elements()).toHaveLength(2);
    expect(matrix.getByText("By default", { exact: true }).elements()).toHaveLength(1);
    // The marks of the scope are explained under the table, once each, by the label of their option.
    await expect.element(matrix.getByText("Their group", { exact: true })).toBeVisible();
    await expect.element(matrix.getByText("Their own rows", { exact: true })).toBeVisible();
    // A mark is said by its first option, the general one: not by a later refinement of the same shape.
    expect(matrix.getByText("Their group and 1 level below").elements()).toHaveLength(0);
  });

  it("says, under the name of a row, what it allows (#1908)", async () => {
    document = JSON.stringify({
      named: [{ id: "orders.cancel", description: "Cancel an order", table: "orders" }],
    });
    const named = await renderApp("/projects/boutique/screens/hello/named?branch=main");
    // The title, then the muted line under it, in the name of the row.
    await expect
      .element(
        named.getByRole("rowheader", { name: "orders.cancel Cancel an order · table orders" }),
      )
      .toBeVisible();
  });

  it("draws cards nested by their parent, moves one under another and keeps one apart", async () => {
    document = JSON.stringify({
      defaultRole: "user",
      tree: [
        { id: "admin", name: "Admin", system: true },
        { id: "manager", name: "Manager", parent: "admin", about: "Runs a team" },
        { id: "support", name: "Support" },
        { id: "user", name: "User" },
      ],
      rules: { clients: { manager: { read: "allow" }, support: { read: "allow" } } },
    });
    const screen = await renderApp("/projects/boutique/screens/hello/roles?branch=main");
    await expect.element(screen.getByText("Manager", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Outside the tree")).toBeVisible();
    await expect.element(screen.getByText("System", { exact: true })).toBeVisible();
    // The people of each role, counted on Dev: none is said for a card Dev cannot count (User).
    await expect.element(screen.getByText("3 personnes sur Dev")).toBeVisible();
    await expect.element(screen.getByText("1 personne sur Dev")).toBeVisible();
    await expect.element(screen.getByText("0 personne sur Dev")).toBeVisible();
    expect(screen.getByText(/sur Dev/).elements()).toHaveLength(3);
    await expect.element(screen.getByText("Default", { exact: true })).toBeVisible();
    expect(counted).toContainEqual([{ column: "role", op: "eq", value: "admin" }]);
    await page.screenshot({ path: "./.shots/extension-tree.png" });
    // The same cards as a flat list: the child shows without being nested under its parent.
    await screen.getByRole("button", { name: "Liste" }).click();
    await expect.element(screen.getByText("Manager", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Arbre" }).click();
    // A locked card (Admin) has no place to take and no removal; the one apart has neither.
    await screen.getByRole("button", { name: "Menu de Admin" }).click();
    expect(screen.getByRole("menuitem", { name: "Support" }).elements()).toHaveLength(0);
    await screen.getByRole("menuitem", { name: "Delete…" }).click();
    await screen.getByRole("button", { name: "Delete the role" }).click();
    // The tool refuses to remove a locked card, whatever the dialog says.
    expect(written).toHaveLength(0);
    // "Place under…" offers only the places that are valid: never itself or what is under it.
    await screen.getByRole("button", { name: "Menu de Manager" }).click();
    await expect.element(screen.getByRole("menuitem", { name: "Support" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "User" }).elements()).toHaveLength(0);
    await screen.getByRole("menuitem", { name: "Support" }).click();
    await expect.poll(() => written.length).toBe(1);
    const moved = JSON.parse(written[0]!.content).tree;
    expect(moved.find((row: { id: string }) => row.id === "manager").parent).toBe("support");
    // Removing a card, once the dialog is confirmed, takes its rules with it and lifts its children.
    await screen.getByRole("button", { name: "Menu de Support" }).click();
    await screen.getByRole("menuitem", { name: "Delete…" }).click();
    await expect.element(screen.getByText("Its rules are removed with it.")).toBeVisible();
    await screen.getByRole("button", { name: "Delete the role" }).click();
    await expect.poll(() => written.length).toBe(2);
    const kept = JSON.parse(written[1]!.content);
    expect(kept.tree.map((row: { id: string }) => row.id)).toEqual(["admin", "manager", "user"]);
    expect(kept.tree.find((row: { id: string }) => row.id === "manager").parent).toBeUndefined();
    expect(kept.rules.clients).toEqual({ manager: { read: "allow" } });
  });

  it("draws a heat map by the strongest weight, and searches the rows", async () => {
    document = JSON.stringify({
      roles: [{ id: "admin", name: "Admin", system: true }],
      rules: { clients: { manager: { read: "all" } }, orders: { manager: { read: "allow" } } },
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          oldVersionColumns: [],
          truncated: false,
          problems: [],
          elements: ["orders", "clients"].map((name) => ({
            kind: "table",
            path: `packages/db/src/tables/${name}.table.ts`,
            at: { line: 1, column: 1 },
            declaredAs: name,
            name,
            columns: [],
          })),
        }),
      ),
    );
    const screen = await renderApp("/projects/boutique/screens/hello/heat?branch=main");
    await expect.element(screen.getByRole("img", { name: "clients, Manager: All" })).toBeVisible();
    await expect.element(screen.getByRole("img", { name: "orders, Manager: Some" })).toBeVisible();
    // A cell of the grid is a plain block of colour, never an icon (the owner asked for a map, not
    // a table of badges); its name says the step, and its legend does too.
    const some = screen.getByRole("img", { name: "orders, Manager: Some" }).element();
    expect(some.querySelector("svg")).toBeNull();
    const all = screen.getByRole("img", { name: "clients, Manager: All" }).element();
    expect(all.querySelector("svg")).toBeNull();
    // A role that goes beyond every rule is the strongest step, like the others.
    await expect.element(screen.getByRole("img", { name: "clients, Admin: All" })).toBeVisible();
    // Two columns: the grid keeps a minimum width of 5 rem for each, and scrolls inside its frame.
    expect(screen.getByRole("table").element().style.minWidth).toBe("19rem");
    // The detail of a cell is its tooltip: the rights it holds, one per line.
    await screen.getByRole("img", { name: "orders, Manager: Some" }).hover();
    await expect.element(screen.getByText("Read: Allowed")).toBeVisible();
    await page.screenshot({ path: "./.shots/extension-heat.png" });
    await screen.getByRole("searchbox").fill("ord");
    expect(screen.getByRole("img", { name: /clients/ }).elements()).toHaveLength(0);
    await expect.element(screen.getByRole("img", { name: "orders, Manager: Some" })).toBeVisible();
  });

  it("draws a section with its title and description, and columns of different widths", async () => {
    const screen = await renderApp("/projects/boutique/screens/hello/sections?branch=main");
    const section = screen.getByRole("region", { name: "Sign-in" });
    await expect.element(section.getByRole("heading", { name: "Sign-in" })).toBeVisible();
    await expect.element(section.getByText("How people prove who they are.")).toBeVisible();
    const wide = section.getByText("Wide side").element().getBoundingClientRect().width;
    const narrow = section.getByText("Narrow side").element().getBoundingClientRect().width;
    // `widths: [2, 1]`: the first column is about twice the second.
    expect(wide / narrow).toBeGreaterThan(1.5);
  });

  it("draws tabs, opens a dialog with a button and picks several among another list", async () => {
    document = JSON.stringify({
      tree: [
        { id: "admin", name: "Admin" },
        { id: "support", name: "Support" },
      ],
      availableFor: ["support"],
    });
    const screen = await renderApp("/projects/boutique/screens/hello/tabs?branch=main");
    await expect.element(screen.getByText("Body of the first tab")).toBeVisible();
    await screen.getByRole("tab", { name: "Second" }).click();
    await expect.element(screen.getByText("Body of the second")).toBeVisible();
    await screen.getByRole("tab", { name: "First" }).click();
    await screen.getByRole("button", { name: "More" }).click();
    await screen.getByRole("menuitem", { name: "Details" }).click();
    await expect.element(screen.getByText("Seen from the side")).toBeVisible();
    await page.screenshot({ path: "./.shots/extension-drawer.png" });
    await screen.getByRole("button", { name: "Fermer" }).click();
    await screen.getByRole("button", { name: "Choose profiles" }).click();
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    await page.screenshot({ path: "./.shots/extension-dialog.png" });
    // The options are the elements of another list; what is saved is the array of their keys.
    await screen.getByRole("combobox").click();
    await screen.getByRole("option", { name: "Admin" }).click();
    await expect.poll(() => written.length).toBe(1);
    expect(JSON.parse(written[0]!.content).availableFor).toEqual(["support", "admin"]);
  });

  it("adds the tab another extension plugs in, picks a card and shows what depends on it", async () => {
    document = JSON.stringify({ mode: "all" });
    const screen = await renderApp("/projects/boutique/screens/hello/layout?branch=main");
    await screen.getByRole("tab", { name: "Onglet ajouté" }).click();
    await expect.element(screen.getByRole("radio", { name: /Tout le monde/ })).toBeChecked();
    await expect.element(screen.getByText("Table des équipes")).not.toBeInTheDocument();
    await screen.getByRole("radio", { name: /Par équipe/ }).click();
    await expect.poll(() => written.length).toBe(1);
    expect(JSON.parse(written[0]!.content).mode).toBe("teams");
    await expect.element(screen.getByText("Table des équipes")).toBeVisible();
  });

  it("simulates a role on Dev, says which rules were counted and the scope that narrows a right (#1907)", async () => {
    document = JSON.stringify({ roles: [{ id: "manager", name: "Manager" }] });
    const screen = await renderApp("/projects/boutique/screens/hello/sim?branch=main");
    await screen.getByRole("button", { name: "Lancer la simulation" }).click();
    await expect.element(screen.getByText("128 sur 412")).toBeVisible();
    // Nobody chosen: the mark of the scope and the total, never a sentence that says it depends.
    await expect.element(screen.getByText("sur 340")).toBeVisible();
    await expect
      .element(screen.getByRole("img", { name: "Lire : Les lignes du groupe" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("img", { name: "Supprimer : Les siennes" }))
      .toBeVisible();
    expect(screen.container.textContent?.toLowerCase()).not.toContain("dépend");
    await expect.element(screen.getByText(/règles qui tournent sur Dev/)).toBeVisible();
    await expect.element(screen.getByText(/2 fichiers de cette extension/)).toBeVisible();
    await expect.element(screen.getByText(/Base de Dev, lecture seule/)).toBeVisible();
    // The cost of each count: an index that serves it, or a warning where none can, with the time.
    await expect.element(screen.getByText("sans index ⚠ 62 ms")).toBeVisible();
    await expect.element(screen.getByText("index ✓ 0,4 ms")).toBeVisible();
    await page.screenshot({ path: "./.shots/extension-simulation.png" });
    expect(simulated).toEqual([
      { branch: "main", extension: "hello", role: "manager", profiles: [] },
    ]);
  });

  it("says so when the person of a scenario no longer exists", async () => {
    const kept = (id: string, person: string) => ({
      id,
      name: `Scenario ${id}`,
      role: "manager",
      profiles: [],
      person,
      expect: { table: "orders", read: "yes" },
    });
    document = JSON.stringify({
      roles: [{ id: "manager", name: "Manager" }],
      scenarios: [kept("s1", "u2"), kept("s2", "u9")],
    });
    const screen = await renderApp("/projects/boutique/screens/hello/sim?branch=main");
    await screen.getByRole("button", { name: "Lancer la simulation" }).click();
    await expect.element(screen.getByText(/personne u9/)).toBeVisible();
    await expect
      .element(screen.getByText("Cette personne n'existe plus", { exact: false }))
      .toBeVisible();
    // The person who is there is not flagged: the line shows once, for u9 only.
    await expect
      .poll(() => screen.getByText("Cette personne n'existe plus", { exact: false }).all().length)
      .toBe(1);
  });

  it("says nothing of a person when Dev could not be asked", async () => {
    peopleFail = true;
    document = JSON.stringify({
      roles: [{ id: "manager", name: "Manager" }],
      scenarios: [
        {
          id: "s1",
          name: "Read orders",
          role: "manager",
          profiles: [],
          person: "u9",
          expect: { table: "orders", read: "yes" },
        },
      ],
    });
    const screen = await renderApp("/projects/boutique/screens/hello/sim?branch=main");
    await screen.getByRole("button", { name: "Lancer la simulation" }).click();
    await expect.element(screen.getByText(/personne u9/)).toBeVisible();
    await expect
      .element(screen.getByText("Cette personne n'existe plus", { exact: false }))
      .not.toBeInTheDocument();
  });

  it("keeps the answers of a simulation as a scenario, then replays them and says what differs", async () => {
    const kept = (id: string, name: string, create: string) => ({
      id,
      name,
      role: "manager",
      profiles: [],
      person: "u2",
      expect: { table: "orders", read: "yes", create, update: "yes", delete: "depends" },
    });
    document = JSON.stringify({
      roles: [{ id: "manager", name: "Manager" }],
      scenarios: [
        kept("s1", "Read orders", "no"),
        kept("s2", "Export orders", "yes"),
        // Not a scenario this form knows: it must survive an Add.
        { id: "s3", note: "by hand" },
      ],
    });
    const screen = await renderApp("/projects/boutique/screens/hello/sim?branch=main");
    await screen.getByRole("button", { name: "Lancer la simulation" }).click();
    await expect.element(screen.getByText("128 sur 412")).toBeVisible();
    await screen.getByRole("button", { name: "Rejouer" }).click();
    await expect
      .element(screen.getByText(/Créer sur orders : attendu « oui », obtenu « non »/))
      .toBeVisible();
    await expect.element(screen.getByRole("img", { name: "Mêmes réponses" })).toBeVisible();
    // A scenario holds the id of a person, never their name.
    await expect.element(screen.getByText(/personne u2/).first()).toBeVisible();
    await page.screenshot({ path: "./.shots/extension-scenarios.png" });
    await screen.getByLabelText("Nom").fill("Orders again");
    await screen.getByRole("button", { name: "Ajouter" }).click();
    await expect.poll(() => written.length).toBe(1);
    const saved = JSON.parse(written[0]!.content).scenarios;
    expect(saved.map((one: { name?: string }) => one.name)).toEqual([
      "Read orders",
      "Export orders",
      undefined,
      "Orders again",
    ]);
    expect(saved[2]).toEqual({ id: "s3", note: "by hand" });
    expect(JSON.parse(written[0]!.content).roles).toEqual([{ id: "manager", name: "Manager" }]);
    expect(saved[3]).toMatchObject({
      role: "manager",
      profiles: [],
      expect: { table: "orders", read: "yes", create: "no", update: "yes", delete: "depends" },
    });
    expect(JSON.stringify(saved[3])).not.toContain('name":"Alex');
  });

  it("simulates one person with the role and profiles read on Dev, and says what each answer comes from", async () => {
    document = JSON.stringify({
      roles: [{ id: "manager", name: "Manager" }],
      profiles: [
        { id: "seller", name: "Vendeur" },
        { id: "accountant", name: "Compta" },
      ],
    });
    const screen = await renderApp("/projects/boutique/screens/hello/who?branch=main");
    const field = screen.getByRole("combobox", { name: "Personne" });
    await field.click();
    await screen.getByRole("option", { name: "Alex Martin" }).click();
    await expect.element(screen.getByText(/ceux de la personne choisie/)).toBeVisible();
    // The selectors are not there: the role and profiles are the person's own.
    await expect.element(screen.getByRole("button", { name: "Vendeur" })).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Lancer la simulation" }).click();
    await expect.element(screen.getByText("128 sur 412")).toBeVisible();
    expect(simulated).toEqual([
      {
        branch: "main",
        extension: "hello",
        role: "manager",
        profiles: ["seller", "accountant"],
        person: "u2",
      },
    ]);
    // Each read asks for one column only, for this person.
    expect(asked.map((one) => [one.table, one.columns])).toEqual(
      expect.arrayContaining([
        ["app_user_roles", "role_id"],
        ["app_user_profiles", "profile_id"],
      ]),
    );
    await expect.element(screen.getByText("Vient de")).toBeVisible();
    await expect.element(screen.getByText("Lire : Rôle")).toBeVisible();
    await expect.element(screen.getByText("Modifier : Vendeur")).toBeVisible();
    await expect.element(screen.getByText("Le rôle écarte : Supprimer")).toBeVisible();
    await page.screenshot({ path: "./.shots/extension-person.png" });
  });

  it("does not simulate a person whose profiles could not be read", async () => {
    document = JSON.stringify({ roles: [{ id: "manager", name: "Manager" }] });
    profilesFail = true;
    window.history.replaceState(null, "", "/projects/boutique/screens/hello/who?branch=main");
    const screen = await renderApp("/projects/boutique/screens/hello/who?branch=main");
    await screen.getByRole("combobox", { name: "Personne" }).click();
    await screen.getByRole("option", { name: "Alex Martin" }).click();
    await expect.element(screen.getByText(/n'ont pas pu être lus/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Lancer la simulation" }))
      .toBeDisabled();
    expect(simulated).toEqual([]);
  });

  it("asks for a person before simulating when the role is theirs", async () => {
    document = JSON.stringify({ roles: [{ id: "manager", name: "Manager" }] });
    // The person of the test before stays in the address of the page: start from none.
    window.history.replaceState(null, "", "/projects/boutique/screens/hello/who?branch=main");
    const screen = await renderApp("/projects/boutique/screens/hello/who?branch=main");
    await expect.element(screen.getByText(/Choisissez une personne au-dessus/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Lancer la simulation" }))
      .toBeDisabled();
  });

  it("picks a person among the rows of a table, searched by name, and simulates for them", async () => {
    document = JSON.stringify({ roles: [{ id: "manager", name: "Manager" }] });
    const screen = await renderApp("/projects/boutique/screens/hello/sim?branch=main");
    const field = screen.getByRole("combobox", { name: "Personne" });
    await field.click();
    await field.fill("alex");
    // Typing asks the table again, by the label column the screen names (once typing has rested).
    await expect.poll(() => people.some((ask) => ask.filter[0]?.op === "contains")).toBe(true);
    await page.screenshot({ path: "./.shots/extension-picker.png" });
    await screen.getByRole("option", { name: "Alex Martin" }).click();
    // The person is the row's value, kept in the address, and in no document.
    await expect.poll(() => new URL(window.location.href).searchParams.get("person")).toBe("u2");
    expect(written).toHaveLength(0);
    // Searched by the label column the screen names, by the tool, with a sort on it.
    expect(people.some((ask) => ask.sort === "name")).toBe(true);
    // And it asks for the two columns it uses, never the others.
    expect(people.every((ask) => ask.columns === "id,name")).toBe(true);
    expect(people.some((ask) => ask.filter[0]?.op === "contains")).toBe(true);
    await screen.getByRole("button", { name: "Lancer la simulation" }).click();
    await expect.poll(() => simulated.length).toBe(1);
    expect(simulated[0]).toMatchObject({ role: "manager", person: "u2" });
    window.history.replaceState(null, "", window.location.pathname);
  });

  it("counts for a user or, where groups are brought, for a group chosen with a switch (#1907)", async () => {
    document = JSON.stringify({ roles: [{ id: "manager", name: "Manager" }] });
    const screen = await renderApp("/projects/boutique/screens/hello/choose?branch=main");
    await expect.element(screen.getByRole("combobox", { name: "Utilisateur" })).toBeVisible();
    await screen.getByRole("button", { name: "Groupe" }).click();
    const field = screen.getByRole("combobox", { name: "Groupe" });
    await field.click();
    await screen.getByRole("option", { name: "Team A" }).click();
    await expect
      .poll(() => new URL(window.location.href).searchParams.get("simulate-group"))
      .toBe("g1");
    await screen.getByRole("button", { name: "Lancer la simulation" }).click();
    await expect.poll(() => simulated.length).toBe(1);
    expect(simulated[0]).toMatchObject({ role: "manager", group: "g1" });
    expect(simulated[0]).not.toHaveProperty("person");
    // The rows of the group are the most their own rows could be.
    await expect.element(screen.getByText("au plus 25 sur 340")).toBeVisible();
    window.history.replaceState(null, "", window.location.pathname);
  });

  it("shows a reader the value and does not let them change it", async () => {
    worker.use(
      http.get("*/session", () =>
        HttpResponse.json({ ...signedIn, account: { ...signedIn.account, role: "reader" } }),
      ),
    );
    const screen = await renderApp("/projects/boutique/screens/hello/settings?branch=main");
    await expect.element(screen.getByRole("heading", { name: "Réglages de Hello" })).toBeVisible();
    await expect.element(screen.getByRole("switch", { name: "Refuser sans règle" })).toBeDisabled();
  });

  it("lets a writer add a first card to an empty tree, from the toolbar", async () => {
    document = JSON.stringify({ tree: [] });
    const screen = await renderApp("/projects/boutique/screens/hello/roles?branch=main");
    await screen.getByRole("button", { name: "Add a role" }).click();
    await expect.poll(() => written.length).toBe(1);
    expect(JSON.parse(written[0]!.content).tree).toHaveLength(1);
  });

  it("lets a reader see the tree but neither open a menu nor change a card", async () => {
    document = JSON.stringify({ tree: [{ id: "admin", name: "Admin" }] });
    worker.use(
      http.get("*/session", () =>
        HttpResponse.json({ ...signedIn, account: { ...signedIn.account, role: "reader" } }),
      ),
    );
    const screen = await renderApp("/projects/boutique/screens/hello/roles?branch=main");
    await expect.element(screen.getByText("Admin", { exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "Menu de Admin" }).elements()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Add a role" }).elements()).toHaveLength(0);
  });

  it("says why an extension is hidden and puts its official version back as changes", async () => {
    const restored: unknown[] = [];
    worker.use(
      http.get("*/projects/:projectId/extension-screens", () =>
        HttpResponse.json({
          ...screens,
          hidden: [{ extension: "wrecked", reason: "modified", version: "1.0.0" }],
        }),
      ),
      http.post("*/projects/:projectId/extension-screens/restore", async ({ request }) => {
        restored.push(await request.json());
        return HttpResponse.json({
          written: ["packages/wrecked/screens/a.screen.json"],
          deleted: [],
        });
      }),
    );
    const screen = await renderApp("/projects/boutique/screens/wrecked/hidden?branch=main");
    await expect
      .element(screen.getByText(/ne correspondent plus à la version officielle 1\.0\.0/))
      .toBeVisible();
    await page.screenshot({ path: "./.shots/extension-hidden.png" });
    await screen.getByRole("button", { name: "Rétablir la version officielle" }).click();
    await expect.poll(() => restored.length).toBe(1);
    expect(restored[0]).toEqual({ branch: "main", extension: "wrecked" });
    await expect
      .element(screen.getByText(/Les fichiers officiels sont dans les changements/))
      .toBeVisible();
  });

  it("says why, under the extension's name, when nothing changed in the project (#1732)", async () => {
    worker.use(
      http.get("*/projects/:projectId/extension-screens", () =>
        HttpResponse.json({
          ...screens,
          hidden: [{ extension: "wrecked", reason: "no_registry", version: "1.0.0" }],
        }),
      ),
      http.get("*/api/extensions", () =>
        HttpResponse.json({ extensions: [{ id: "wrecked", name: "Épave" }], unread: 0 }),
      ),
    );
    const screen = await renderApp("/projects/boutique/screens/wrecked/hidden?branch=main");
    await expect
      .element(screen.getByRole("heading", { name: "Épave : écrans non affichés" }))
      .toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Épave (masquée)" })).toBeVisible();
    expect(screen.getByText("non officielle").elements()).toHaveLength(0);
  });

  it("says that the screen is gone when the branch no longer has it", async () => {
    const screen = await renderApp("/projects/boutique/screens/hello/nothing?branch=main");
    await expect
      .element(screen.getByText(/Cet écran n'existe pas sur la branche main/))
      .toBeVisible();
  });
});
