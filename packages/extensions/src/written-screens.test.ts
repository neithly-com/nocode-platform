import {
  boolean,
  byColumn,
  byRow,
  type Column,
  choice,
  column,
  columns,
  data,
  extend,
  grid,
  heading,
  heatmap,
  list,
  project,
  record,
  type Row,
  screen,
  screenFiles,
  section,
  select,
  shape,
  slot,
  string,
  tab,
  tabs,
  text,
} from "@repo/extension-sdk/screens";
import { describe, expect, it } from "vitest";

import { readScreens, screen as screenSchema } from "./screens";

// The screens written with the SDK, against the format this package validates: it depends on the SDK, which
// cannot depend on it in return.

type Cell = { readonly row: Row; readonly column: Column };

const permissions = data("permissions", {
  roles: list(shape({ id: string(), name: string(), system: boolean() })),
  rules: record(byRow, record(byColumn, shape({ read: string() }))),
  whenNoRule: string(),
});

const read = (cell: Cell) => permissions.rules[cell.row][cell.column].read;
const rights = choice(
  "Read",
  { icon: "eye", value: read },
  {
    none: { name: "No rule", state: "none" },
    denied: { name: "Refused", state: "denied" },
    granted: { name: "Allowed", tone: "success", weight: 25 },
  },
);
const roles = column(permissions.roles, { badges: { system: "System" } }, [rights]);

const built = screen("Permissions", { at: "project", width: "wide" }, [
  heading("Rights on tables"),
  select("Without a rule", permissions.whenNoRule, {
    deny: "Refuse",
    allow: "Allow",
  }),
  tabs("Sections", [
    tab("Rights", [
      text("What each role may do on each table."),
      grid(project.tables, { rowTitle: "Table", search: true }, [
        roles,
        slot("permissions#matrix.column@1"),
      ]),
    ]),
  ]),
]);

/** The same screen as a `*.screen.json` that someone writes by hand. */
const byHand = {
  ui: 1,
  id: "permissions",
  title: "Permissions",
  at: "ui.project-page@1",
  width: "wide",
  body: [
    { type: "heading", text: "Rights on tables" },
    {
      type: "field",
      document: "permissions.json",
      path: "whenNoRule",
      label: "Without a rule",
      control: "select",
      options: [
        { value: "deny", label: "Refuse" },
        { value: "allow", label: "Allow" },
      ],
    },
    {
      type: "tabs",
      label: "Sections",
      tabs: [
        {
          id: "rights",
          label: "Rights",
          body: [
            { type: "text", text: "What each role may do on each table." },
            {
              type: "table",
              rows: { tool: "tables" },
              rowTitle: "Table",
              search: true,
              columns: [
                {
                  type: "column",
                  each: {
                    document: "permissions.json",
                    path: "roles",
                    key: "id",
                    title: "name",
                    badges: [{ when: "system", text: "System" }],
                  },
                  cells: [
                    {
                      type: "field",
                      document: "permissions.json",
                      path: "rules.{row}.{column}.read",
                      label: "Read",
                      control: "choice",
                      icon: "eye",
                      options: [
                        { value: "none", label: "No rule", state: "none" },
                        { value: "denied", label: "Refused", state: "denied" },
                        {
                          value: "granted",
                          label: "Allowed",
                          tone: "success",
                          weight: 25,
                        },
                      ],
                    },
                  ],
                },
                { type: "slot", at: "permissions#matrix.column@1" },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe("a screen written in TypeScript", () => {
  it("gives the same JSON as the one written by hand", () => {
    expect(screenSchema.parse(built.screen)).toEqual(screenSchema.parse(byHand));
  });

  it("is read by the tool like a file of the extension", () => {
    const files = screenFiles("permissions", built);
    const { screens, problems } = readScreens(files);
    expect(problems).toEqual([]);
    expect(screens).toHaveLength(1);
    expect(Object.keys(files).toSorted()).toEqual([
      "permissions.document.json",
      "screens/permissions.screen.json",
    ]);
  });

  it("declares the documents it uses, once each, with the shape as its first content", () => {
    expect(built.documents.map((one) => one.id)).toEqual(["permissions"]);
    expect(built.documents[0]?.initial).toEqual({
      roles: [],
      rules: {},
      whenNoRule: "",
    });
  });

  it("writes the same JSON twice", () => {
    expect(JSON.stringify(built.screen)).toBe(JSON.stringify(built.screen));
  });
});

describe("a section and columns of different widths", () => {
  const page = screen("Sign-in", { at: "settings" }, [
    section("Passwords", { description: "How long they must be.", tone: "warning" }, [
      columns([[text("Rules")], [text("Example")]], { widths: [2, 1] }),
    ]),
  ]);

  it("keeps the title, the description and the color of the section", () => {
    const parsed = screenSchema.parse(page.screen);
    expect(parsed.body[0]).toMatchObject({
      type: "section",
      title: "Passwords",
      description: "How long they must be.",
      tone: "warning",
    });
  });

  it("keeps the width of each column", () => {
    const parsed = screenSchema.parse(page.screen);
    const inside = parsed.body[0];
    expect(inside?.type === "section" && inside.children[0]).toMatchObject({
      type: "stack",
      columns: 2,
      widths: [2, 1],
    });
  });

  it("refuses a width missing for a column, or one column alone", () => {
    expect(() => columns([[text("a")], [text("b")]], { widths: [1] })).toThrow(/one width/);
    expect(() => columns([[text("a")]])).toThrow(/two or three/);
  });
});

describe("a heat map and a screen that fills a slot", () => {
  it("tints the cells by the strongest weight", () => {
    const map = screen("Overview", { at: "project" }, [
      heatmap(project.tables, [roles], {
        search: true,
        scale: [
          { max: 0, tone: "neutral", label: "Nothing" },
          { max: 100, tone: "success", label: "Allowed", icon: "check" },
        ],
      }),
    ]);
    expect(() => screenSchema.parse(map.screen)).not.toThrow();
    expect(map.screen.body[0]).toMatchObject({ type: "table", search: true });
  });

  it("is plugged into the slot of another extension", () => {
    const extra = extend("permissions#matrix.column@1", { title: "Scope", rank: 20 }, [
      select("Default scope", permissions.whenNoRule, {
        all: "All rows",
        own: "Own rows",
      }),
    ]);
    expect(screenSchema.parse(extra.screen)).toMatchObject({
      id: "scope",
      at: "permissions#matrix.column@1",
      rank: 20,
    });
  });
});

describe("the names a grid may use are typed", () => {
  it("refuses a name that is not in the document, and a column that is not a list", () => {
    // @ts-expect-error `colour` is not a field of the document
    void permissions.colour;
    // @ts-expect-error the rights are not a list of rows: no column can be made of them
    void column(permissions.rules, {}, []);
    // @ts-expect-error `name` is text, a badge asks for a yes or no
    void column(permissions.roles, { badges: { name: "Name" } }, []);
    // @ts-expect-error a title is read from a field that holds text
    void column(permissions.roles, { key: "system", title: "system" }, []);
    expect(true).toBe(true);
  });
});
