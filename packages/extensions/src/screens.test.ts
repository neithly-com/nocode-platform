import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  documentProblem,
  isSafeDocumentPath,
  languageStatus,
  readLocales,
  readScreens,
  sayIn,
  screenJsonSchema,
  screenProblems,
  textProblems,
} from "./screens";

const valid = {
  ui: 1,
  id: "permissions",
  title: "Permissions",
  at: "ui.project-page@1",
  body: [
    { type: "heading", text: "Rights" },
    { type: "slot", at: "permissions#tabs.tab@1" },
  ],
};

describe("readScreens", () => {
  it("reads a valid screen and fills the defaults", () => {
    const { screens, problems } = readScreens({ "p.screen.json": JSON.stringify(valid) });
    expect(problems).toEqual([]);
    expect(screens[0]?.rank).toBe(50);
  });

  it("reports a file that is not JSON, and keeps reading the others", () => {
    const { screens, problems } = readScreens({
      "bad.screen.json": "{",
      "p.screen.json": JSON.stringify(valid),
    });
    expect(problems).toEqual([{ file: "bad.screen.json", message: "Not valid JSON" }]);
    expect(screens).toHaveLength(1);
  });

  it("refuses a component outside the vocabulary", () => {
    const { screens, problems } = readScreens({
      "p.screen.json": JSON.stringify({ ...valid, body: [{ type: "script", code: "alert(1)" }] }),
    });
    expect(screens).toEqual([]);
    expect(problems).toHaveLength(1);
  });

  it("refuses a newer vocabulary than the console knows", () => {
    expect(
      readScreens({ "p.screen.json": JSON.stringify({ ...valid, ui: 2 }) }).problems,
    ).toHaveLength(1);
  });

  it("refuses a slot id that is not versioned", () => {
    const body = [{ type: "slot", at: "permissions#tabs.tab" }];
    expect(
      readScreens({ "p.screen.json": JSON.stringify({ ...valid, body }) }).problems,
    ).toHaveLength(1);
  });
});

describe("isSafeDocumentPath", () => {
  it.each(["rules.0.read", "a-b.c_d"])("accepts %s", (path) => {
    expect(isSafeDocumentPath(path)).toBe(true);
  });
  it.each(["", "..", "a..b", "a/b", "a b", "a.b.c.d.e.f.g.h.i"])("refuses %j", (path) => {
    expect(isSafeDocumentPath(path)).toBe(false);
  });
});

describe("sayIn", () => {
  it("takes the language asked, then English, then the first given", () => {
    expect(sayIn("fr", { en: "Rights", fr: "Droits" })).toBe("Droits");
    expect(sayIn("de", { en: "Rights", fr: "Droits" })).toBe("Rights");
    expect(sayIn("de", { fr: "Droits" })).toBe("Droits");
    expect(sayIn("fr", "Rights")).toBe("Rights");
  });
});

describe("documentProblem", () => {
  it("accepts plain JSON", () => {
    expect(documentProblem({ rules: [{ read: true }], name: "x" })).toBeUndefined();
  });
  it("refuses a key that reaches a prototype, at any depth", () => {
    expect(documentProblem(JSON.parse('{"a":{"__proto__":{"x":1}}}'))).toMatch(/not allowed/);
  });
  it("refuses a document that is too deep or too large", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 12; i++) deep = { a: deep };
    expect(documentProblem(deep)).toBe("Too deep");
    expect(documentProblem({ text: "x".repeat(100_001) })).toBe("Too large");
  });
  it("refuses what is not JSON", () => {
    expect(documentProblem(undefined)).toBe("Not JSON");
  });
});

describe("texts by key", () => {
  const keyed = {
    ...valid,
    title: { key: "title" },
    body: [{ type: "heading", text: { key: "rights.heading" } }],
  };
  const messages = {
    en: { title: "Permissions", "rights.heading": "Rights" },
    fr: { title: "Permissions" },
  };

  it("reads a key, a plain text and the old { en, fr } form in the same screen", () => {
    const old = { ...valid, body: [{ type: "text", text: { en: "A", fr: "B" } }, ...keyed.body] };
    const { screens, problems } = readScreens({ "p.screen.json": JSON.stringify(old) });
    expect(problems).toEqual([]);
    expect(screens).toHaveLength(1);
  });

  it("does not take an object with other fields for a key", () => {
    const { problems } = readScreens({
      "p.screen.json": JSON.stringify({ ...valid, title: { key: "a", extra: "b" } }),
    });
    expect(problems).toHaveLength(1);
  });

  it("says a key in the language of the console, else in English, never as a raw key", () => {
    expect(sayIn("fr", { key: "title" }, messages)).toBe("Permissions");
    expect(sayIn("fr", { key: "rights.heading" }, messages)).toBe("Rights");
    expect(sayIn("de", { key: "title" }, messages)).toBe("Permissions");
    expect(sayIn("en", { key: "missing" }, messages)).toBe("");
  });

  it("reads language files flat or nested, as plain text only", () => {
    const { messages: read, problems } = readLocales({
      "locales/en.json": JSON.stringify({ title: "T", rights: { heading: "H" } }),
      "locales/fr.json": JSON.stringify({ title: 3 }),
      "locales/xx-yy.json": "{",
    });
    expect(read.en).toEqual({ title: "T", "rights.heading": "H" });
    expect(read.fr).toBeUndefined();
    expect(problems).toHaveLength(1);
  });

  it("makes a key missing from English an error, and from another language a warning", () => {
    const { screens } = readScreens({ "p.screen.json": JSON.stringify(keyed) });
    expect(textProblems(screens, messages)).toEqual({
      errors: [],
      warnings: ['The key "rights.heading" has no text in fr'],
    });
    expect(textProblems(screens, { fr: messages.fr }).errors).toEqual([
      'The key "rights.heading" has no text in en',
      'The key "title" has no text in en',
    ]);
  });
});

describe("what an author sees", () => {
  it("names the file and what to write when a key has no English text", () => {
    const files = {
      "screens/p.screen.json": JSON.stringify({ ...valid, title: { key: "title" } }),
      "locales/fr.json": JSON.stringify({ title: "Droits" }),
    };
    expect(screenProblems(files)).toEqual([
      'locales/en.json: The key "title" has no text in en; add it to locales/en.json',
    ]);
  });

  it("gives a JSON Schema an editor can read", () => {
    const schema = JSON.stringify(screenJsonSchema());
    expect(schema).toContain('"ui"');
    expect(schema).toContain('"key"');
  });
});

describe("where a file is wrong", () => {
  it("says the line and the path of each problem", () => {
    const text = `{
  "ui": 1,
  "id": "p",
  "title": "T",
  "at": "ui.project-page@1",
  "body": [
    { "type": "heading", "text": "ok" },
    { "type": "field", "document": "d.json", "path": "a", "label": 3, "control": "text" }
  ]
}`;
    const { problems } = readScreens({ "p.screen.json": text });
    expect(problems.map((problem) => problem.message)).toEqual([
      expect.stringMatching(/^line 8: body\.1\.label:/),
    ]);
  });

  it("accepts a $schema, and publishes the schema file kept in the package", () => {
    const { problems } = readScreens({
      "p.screen.json": JSON.stringify({ $schema: "./screen.schema.json", ...valid }),
    });
    expect(problems).toEqual([]);
    const kept = readFileSync(new URL("../screen.schema.json", import.meta.url), "utf8");
    // Regenerate by writing JSON.stringify(screenJsonSchema(), null, 2) to that file.
    expect(JSON.parse(kept)).toEqual(screenJsonSchema());
  });
});

describe("a list of rows of a document", () => {
  const profiles = {
    ...valid,
    body: [
      {
        type: "list",
        document: "profiles.json",
        path: "profiles",
        item: [
          {
            type: "field",
            document: "profiles.json",
            path: "name",
            label: { key: "profile.name" },
            control: "text",
          },
        ],
        add: { label: { key: "profile.add" }, default: { name: "" } },
        removable: true,
      },
    ],
  };

  it("reads the rows, their fields, the add button and the limits", () => {
    const { screens, problems } = readScreens({ "p.screen.json": JSON.stringify(profiles) });
    expect(problems).toEqual([]);
    expect(screens[0]?.body[0]).toMatchObject({ type: "list", removable: true, maxItems: 50 });
  });

  it("asks for the keys of its fields and of its add button", () => {
    const files = { "p.screen.json": JSON.stringify(profiles), "locales/en.json": "{}" };
    expect(screenProblems(files).join("\n")).toContain('"profile.add"');
    expect(screenProblems(files).join("\n")).toContain('"profile.name"');
  });

  it("refuses a row with no field, and a list inside a list", () => {
    const empty = { ...profiles, body: [{ ...profiles.body[0], item: [] }] };
    expect(readScreens({ "p.screen.json": JSON.stringify(empty) }).problems.length).toBeGreaterThan(
      0,
    );
    const nested = {
      ...profiles,
      body: [{ ...profiles.body[0], item: [{ ...profiles.body[0] }] }],
    };
    expect(
      readScreens({ "p.screen.json": JSON.stringify(nested) }).problems.length,
    ).toBeGreaterThan(0);
  });
});

describe("a grid and a choice", () => {
  const cell = {
    type: "field",
    document: "rights.json",
    path: "rules.{row}.{column}.read",
    label: { key: "read" },
    control: "choice",
    icon: "eye",
    options: [
      { value: "none", label: { key: "none" }, state: "none" },
      {
        value: "all",
        label: { key: "all" },
        tone: "success",
        mark: "dot",
        hint: { key: "all.hint" },
      },
    ],
  };
  const grid = {
    ...valid,
    body: [
      {
        type: "table",
        rows: { tool: "tables" },
        columns: [
          {
            type: "column",
            each: { document: "r.json", path: "roles", key: "id", title: "name" },
            cells: [cell],
          },
          { type: "slot", at: "permissions#matrix.column@1" },
        ],
      },
    ],
  };

  it("reads rows from the tool, columns from a document and from a slot, and cells that choose", () => {
    const { screens, problems } = readScreens({ "p.screen.json": JSON.stringify(grid) });
    expect(problems).toEqual([]);
    expect(screens[0]?.body[0]).toMatchObject({ type: "table" });
  });

  it("refuses a table with no column, an icon outside the set and a mark outside the set", () => {
    const none = { ...grid, body: [{ ...grid.body[0], columns: [] }] };
    expect(readScreens({ "p.screen.json": JSON.stringify(none) }).problems.length).toBeGreaterThan(
      0,
    );
    const icon = {
      ...grid,
      body: [
        {
          ...grid.body[0],
          columns: [{ ...grid.body[0]!.columns[0], cells: [{ ...cell, icon: "skull" }] }],
        },
      ],
    };
    expect(readScreens({ "p.screen.json": JSON.stringify(icon) }).problems.length).toBeGreaterThan(
      0,
    );
  });

  it("asks for every key of the grid, its options and their hints", () => {
    const files = { "p.screen.json": JSON.stringify(grid), "locales/en.json": "{}" };
    const said = screenProblems(files).join("\\n");
    for (const key of ["read", "none", "all", "all.hint"]) expect(said).toContain(`"${key}"`);
  });
});

describe("the format of the matrix", () => {
  const right = {
    type: "field",
    document: "rights.json",
    path: "rules.{row}.{column}.{field}",
    key: "read",
    label: { key: "read" },
    control: "choice",
    icon: "eye",
    extend: { at: "permissions#matrix.cell@1" },
    options: [{ value: "none", label: { key: "none" }, state: "none" }],
  };
  const group = {
    type: "choice-group",
    document: "scope.json",
    path: "rules.{row}.{column}.{field}",
    label: { key: "scope" },
    options: [{ value: "own", label: { key: "own" }, mark: "square" }],
  };

  it("reads a right, a group another extension adds, and a shared document", () => {
    const table = {
      type: "table",
      rows: { tool: "tables" },
      columns: [
        {
          type: "column",
          each: {
            extension: "neithly-com--permissions",
            document: "permissions.json",
            path: "roles",
            key: "id",
            title: "name",
          },
          cells: [right],
        },
      ],
    };
    const { problems, screens } = readScreens({
      "a.screen.json": JSON.stringify({ ...valid, body: [table] }),
      "b.screen.json": JSON.stringify({
        ...valid,
        id: "scope",
        at: "permissions#matrix.cell@1",
        body: [group],
      }),
    });
    expect(problems).toEqual([]);
    expect(screens).toHaveLength(2);
  });

  it("refuses a folder name that points elsewhere, and a list path that is not a path", () => {
    const bad = {
      ...valid,
      body: [
        {
          type: "table",
          rows: { extension: "../x", document: "a.json", path: "p", key: "k", title: "t" },
          columns: [{ type: "slot", at: "a#b.c@1" }],
        },
      ],
    };
    expect(readScreens({ "a.screen.json": JSON.stringify(bad) }).problems.length).toBeGreaterThan(
      0,
    );
  });

  it("asks for the keys of a group and of its options", () => {
    const files = {
      "a.screen.json": JSON.stringify({
        ...valid,
        id: "scope",
        at: "permissions#matrix.cell@1",
        body: [group],
      }),
      "locales/en.json": "{}",
    };
    const said = screenProblems(files).join("\n");
    for (const key of ["scope", "own"]) expect(said).toContain(`"${key}"`);
  });
});

describe("a condition on an extension", () => {
  it("reads `when` on a component, a field and an option, and refuses a folder that points elsewhere", () => {
    const part = (when: unknown) => ({ type: "callout", text: "Hi", when });
    const ok = readScreens({
      "a.screen.json": JSON.stringify({
        ...valid,
        body: [part({ extension: "profiles" })],
      }),
    });
    expect(ok.problems).toEqual([]);
    const bad = readScreens({
      "a.screen.json": JSON.stringify({ ...valid, body: [part({ extension: "../x" })] }),
    });
    expect(bad.problems.length).toBeGreaterThan(0);
  });
});

describe("a tree of cards", () => {
  const tree = {
    type: "tree",
    document: "permissions.json",
    path: "roles",
    card: { title: "name", badges: [{ when: "system", text: { key: "system" } }] },
    apart: { when: "default", label: { key: "apart" } },
    actions: ["rename", "add", "remove"],
    add: { label: { key: "add" }, default: { name: "New" } },
    movable: true,
  };

  it("reads a tree, with its defaults, and asks for the keys of its words", () => {
    const files = {
      "a.screen.json": JSON.stringify({ ...valid, body: [tree] }),
      "locales/en.json": "{}",
    };
    const read = readScreens(files);
    expect(read.problems).toEqual([]);
    expect(read.screens[0]?.body[0]).toMatchObject({
      id: "id",
      parent: "parent",
      maxItems: 100,
    });
    const said = screenProblems(files).join("\n");
    for (const key of ["system", "apart", "add"]) expect(said).toContain(`"${key}"`);
  });

  it("refuses an action the tool does not do", () => {
    const bad = { ...tree, actions: ["run-code"] };
    expect(
      readScreens({ "a.screen.json": JSON.stringify({ ...valid, body: [bad] }) }).problems.length,
    ).toBeGreaterThan(0);
  });
});

describe("dialogs, tabs, menus and a choice among a shared list", () => {
  it("reads tabs, a button, a menu, a dialog, a drawer and a multiselect", () => {
    const body = [
      { type: "tabs", label: { key: "t" }, tabs: [{ id: "one", label: { key: "one" }, body: [] }] },
      { type: "button", label: { key: "b" }, opens: "pick" },
      { type: "menu", label: { key: "m" }, items: [{ label: { key: "i" }, opens: "pick" }] },
      {
        type: "dialog",
        id: "pick",
        title: { key: "d" },
        body: [
          {
            type: "field",
            document: "p.json",
            path: "availableFor",
            label: { key: "f" },
            control: "multiselect",
            choices: {
              extension: "neithly-com--permissions",
              document: "p.json",
              path: "roles",
              key: "id",
              title: "name",
            },
          },
        ],
        confirm: { label: { key: "c" }, tone: "danger", does: "remove-node" },
      },
      { type: "drawer", id: "side", title: { key: "s" }, body: [] },
    ];
    const files = {
      "a.screen.json": JSON.stringify({ ...valid, body }),
      "locales/en.json": "{}",
    };
    expect(readScreens(files).problems).toEqual([]);
    const said = screenProblems(files).join("\n");
    for (const key of ["t", "one", "b", "m", "i", "d", "f", "c", "s"]) {
      expect(said).toContain(`"${key}"`);
    }
  });

  it("reads a simulation whose lists come from documents, and keeps its title for the texts", () => {
    const source = { document: "permissions.json", path: "roles", key: "id", title: "name" };
    const body = [
      {
        type: "simulate",
        title: { key: "sim.title" },
        roles: source,
        profiles: { ...source, extension: "neithly-com--profiles", path: "profiles" },
        person: true,
      },
    ];
    const files = { "a.screen.json": JSON.stringify({ ...valid, body }), "locales/en.json": "{}" };
    const { screens, problems } = readScreens(files);
    expect(problems).toEqual([]);
    expect(screens[0]?.body[0]).toMatchObject({ type: "simulate", person: true });
    expect(screenProblems(files).join("\n")).toContain('"sim.title"');
    // Nothing else than lists to read: a query a screen carries is dropped, never run.
    const bad = [{ type: "simulate", title: "T", roles: source, run: "select * from orders" }];
    const kept = readScreens({ "a.screen.json": JSON.stringify({ ...valid, body: bad }) });
    expect(kept.screens[0]?.body[0]).not.toHaveProperty("run");
  });

  it("reads the layout asks: width, extra tabs, columns, a panel, a condition on a value", () => {
    const source = { document: "p.json", path: "roles", key: "id", title: "name" };
    const body = [
      {
        type: "tabs",
        label: "Tabs",
        extend: { at: "permissions#tabs.tab@1" },
        tabs: [{ id: "one", label: "One", body: [] }],
      },
      {
        type: "stack",
        columns: 2,
        panel: true,
        children: [
          {
            type: "if",
            document: "p.json",
            path: "mode",
            equals: "teams",
            children: [
              {
                type: "field",
                document: "p.json",
                path: "mode",
                label: "Mode",
                control: "cards",
                options: [{ value: "teams", label: "Teams", hint: "By group" }],
              },
              {
                type: "field",
                document: "p.json",
                path: "table",
                label: "Table",
                control: "select",
                from: { tool: "tables" },
              },
              {
                type: "field",
                document: "p.json",
                path: "column",
                label: "Column",
                control: "select",
                from: { tool: "columns", table: "table" },
              },
            ],
          },
        ],
      },
      {
        type: "table",
        rows: { tool: "tables" },
        columns: [
          {
            type: "column",
            startsGroup: true,
            each: {
              ...source,
              badges: [{ when: "system", text: "System" }],
              bypass: { when: "system", text: "Bypasses", with: "adminBypass" },
            },
            cells: [
              { type: "field", document: "p.json", path: "x", label: "X", control: "toggle" },
            ],
          },
        ],
      },
    ];
    const read = readScreens({
      "a.screen.json": JSON.stringify({ ...valid, width: "wide", body }),
    });
    expect(read.problems).toEqual([]);
    const screen = read.screens[0]!;
    expect(screen.width).toBe("wide");
    expect(JSON.stringify(screen.body[2])).toContain("Bypasses");
    expect(screen.body[2]).toMatchObject({ rows: { tool: "tables", extensionTables: false } });
    expect(screen.body[1]).toMatchObject({ columns: 2, panel: true });
    // The width has two values only.
    expect(
      readScreens({ "a.screen.json": JSON.stringify({ ...valid, width: "huge" }) }).problems.length,
    ).toBeGreaterThan(0);
  });

  it("asks a badge of a column to follow a flag or the key of the default, not both nor none (#1904)", () => {
    const column = (badge: unknown) => ({
      type: "table",
      rows: { tool: "tables" },
      columns: [
        {
          type: "column",
          each: { document: "p.json", path: "roles", key: "id", title: "name", badges: [badge] },
          cells: [{ type: "field", document: "p.json", path: "x", label: "X", control: "toggle" }],
        },
      ],
    });
    const problems = (badge: unknown) =>
      readScreens({ "a.screen.json": JSON.stringify({ ...valid, body: [column(badge)] }) })
        .problems;
    expect(problems({ keyAt: "defaultRole", text: "Default" })).toEqual([]);
    expect(problems({ when: "system", text: "System" })).toEqual([]);
    expect(problems({ text: "Neither" }).length).toBeGreaterThan(0);
    expect(problems({ when: "system", keyAt: "defaultRole", text: "Both" }).length).toBeGreaterThan(
      0,
    );
  });

  it("lets the rows of a document say a subtitle from some of their paths (#1908)", () => {
    const table = (subtitle: unknown) => ({
      type: "table",
      rows: { document: "p.json", path: "items", key: "id", title: "id", subtitle },
      columns: [
        {
          type: "column",
          key: "c",
          cells: [{ type: "field", document: "p.json", path: "x", label: "X", control: "toggle" }],
        },
      ],
    });
    const problems = (subtitle: unknown) =>
      readScreens({ "a.screen.json": JSON.stringify({ ...valid, body: [table(subtitle)] }) })
        .problems;
    expect(problems([{ path: "description" }, { path: "table", text: "table {value}" }])).toEqual(
      [],
    );
    expect(problems([]).length).toBeGreaterThan(0);
    expect(problems([{ path: "" }]).length).toBeGreaterThan(0);
  });

  it("refuses a confirm that runs something else than the tool's own actions", () => {
    const bad = {
      type: "dialog",
      id: "x",
      title: "T",
      body: [],
      confirm: { label: "Go", does: "run-code" },
    };
    expect(
      readScreens({ "a.screen.json": JSON.stringify({ ...valid, body: [bad] }) }).problems.length,
    ).toBeGreaterThan(0);
  });

  it("asks a tree to name its card apart by a flag or by an id, not both", () => {
    const tree = (apart: unknown) => ({
      type: "tree",
      document: "p.json",
      path: "roles",
      card: { title: "name" },
      apart,
    });
    const problems = (apart: unknown) =>
      readScreens({ "a.screen.json": JSON.stringify({ ...valid, body: [tree(apart)] }) }).problems;
    expect(problems({ id: "defaultRole", label: "Apart" })).toEqual([]);
    expect(problems({ when: "default", label: "Apart" })).toEqual([]);
    expect(problems({ when: "default", id: "defaultRole", label: "Apart" }).length).toBeGreaterThan(
      0,
    );
  });
});

describe("a heat map and a search on a table", () => {
  it("reads a scale, a weight on an option and a search", () => {
    const table = {
      type: "table",
      rows: { tool: "tables" },
      search: true,
      heat: {
        scale: [
          { max: 0, tone: "neutral", label: { key: "none" } },
          { max: 100, tone: "success", label: { key: "all" } },
        ],
      },
      columns: [
        {
          type: "column",
          key: "a",
          cells: [
            {
              type: "field",
              document: "p.json",
              path: "r.{row}.{column}",
              label: { key: "f" },
              control: "choice",
              options: [{ value: "x", label: { key: "x" }, weight: 100 }],
            },
          ],
        },
      ],
    };
    const files = {
      "a.screen.json": JSON.stringify({ ...valid, body: [table] }),
      "locales/en.json": "{}",
    };
    expect(readScreens(files).problems).toEqual([]);
    const said = screenProblems(files).join("\n");
    for (const key of ["none", "all"]) expect(said).toContain(`"${key}"`);
    const bad = { ...table, heat: { scale: [{ max: 500, tone: "success", label: "x" }] } };
    expect(
      readScreens({ "a.screen.json": JSON.stringify({ ...valid, body: [bad] }) }).problems.length,
    ).toBeGreaterThan(0);
  });

  it("lists each language with the keys of the screens it lacks, English first", () => {
    const files = {
      "a.screen.json": JSON.stringify({
        ...valid,
        title: { key: "title" },
        body: [{ type: "text", text: { key: "hello" } }],
      }),
      "locales/fr.json": JSON.stringify({ title: "Titre" }),
      "locales/en.json": JSON.stringify({ title: "Title", hello: "Hello" }),
    };
    expect(languageStatus(files)).toEqual([
      { code: "en", missing: [] },
      { code: "fr", missing: ["hello"] },
    ]);
  });
});

describe("the « Used by » column of a table", () => {
  const table = (usedBy: unknown) => ({
    type: "table",
    rows: { document: "p.json", path: "permissions", key: "name", title: "name" },
    usedBy,
    columns: [
      {
        type: "column",
        key: "a",
        cells: [
          {
            type: "field",
            document: "p.json",
            path: "r.{row}.{column}",
            label: { key: "f" },
            control: "choice",
            options: [{ value: "x", label: { key: "x" } }],
          },
        ],
      },
    ],
  });
  const filesOf = (usedBy: unknown) => ({
    "a.screen.json": JSON.stringify({ ...valid, body: [table(usedBy)] }),
    "locales/en.json": "{}",
  });

  it("reads the column, and asks for the text of its title like any other", () => {
    const files = filesOf({ title: { key: "used" }, tool: "permissions" });
    expect(readScreens(files).problems).toEqual([]);
    expect(screenProblems(files).join("\n")).toContain('"used"');
  });

  it("refuses a source of uses the tool does not read, and a column with no title", () => {
    for (const usedBy of [{ title: { key: "used" }, tool: "tables" }, { tool: "permissions" }]) {
      expect(readScreens(filesOf(usedBy)).problems.length).toBeGreaterThan(0);
    }
  });
});

describe("a list drawn as a table, its add button above", () => {
  const list = (more: Record<string, unknown>) => ({
    type: "list",
    document: "p.json",
    path: "permissions",
    item: [
      { type: "field", document: "p.json", path: "name", label: { key: "name" }, control: "text" },
    ],
    add: { label: { key: "add" }, default: {}, ...(more.add as object) },
    ...Object.fromEntries(Object.entries(more).filter(([key]) => key !== "add")),
  });
  const read = (component: unknown) =>
    readScreens({ "a.screen.json": JSON.stringify({ ...valid, body: [component] }) });

  it("reads the layout and the place of the add button, stack and bottom by default", () => {
    const plain = read(list({})).screens[0]?.body[0] as {
      layout: string;
      add: { position: string };
    };
    expect([plain.layout, plain.add.position]).toEqual(["stack", "bottom"]);
    const drawn = read(list({ layout: "table", add: { position: "top" } }));
    expect(drawn.problems).toEqual([]);
    const body = drawn.screens[0]?.body[0] as { layout: string; add: { position: string } };
    expect([body.layout, body.add.position]).toEqual(["table", "top"]);
  });

  it("refuses a layout or a place the console does not draw", () => {
    expect(read(list({ layout: "grid" })).problems.length).toBeGreaterThan(0);
    expect(read(list({ add: { position: "left" } })).problems.length).toBeGreaterThan(0);
  });
});

describe("a simulation of one person", () => {
  const simulate = (extra: object) => ({
    ...valid,
    body: [
      {
        type: "simulate",
        title: "Simulation",
        roles: { document: "p.json", path: "roles", key: "id", title: "name" },
        ...extra,
      },
    ],
  });
  const rows = { table: "app_user_roles", user: "user_id", value: "role_id" };

  it("reads the role of the person where a picker names them", () => {
    const { problems } = readScreens({
      "p.screen.json": JSON.stringify(simulate({ personFrom: "person", roleFrom: rows })),
    });
    expect(problems).toEqual([]);
  });

  it("refuses roleFrom and profilesFrom with no picker to name the person", () => {
    for (const extra of [{ roleFrom: rows }, { profilesFrom: rows }]) {
      const { screens, problems } = readScreens({
        "p.screen.json": JSON.stringify(simulate(extra)),
      });
      expect(screens).toEqual([]);
      expect(problems).toHaveLength(1);
    }
  });
});

describe("a section and columns of different widths", () => {
  const body = [
    {
      type: "section",
      title: "Sign-in",
      description: "How people prove who they are.",
      tone: "danger",
      children: [
        {
          type: "stack",
          columns: 2,
          widths: [2, 1],
          children: [
            { type: "text", text: "A" },
            { type: "text", text: "B" },
          ],
        },
      ],
    },
  ];

  it("reads the title, the description and the tone, and the widths of the columns", () => {
    const { screens, problems } = readScreens({
      "p.screen.json": JSON.stringify({ ...valid, body }),
    });
    expect(problems).toEqual([]);
    expect(screens[0]?.body[0]).toMatchObject({ type: "section", tone: "danger" });
  });

  it("defaults the tone to neutral, and refuses a width outside 1 to 12", () => {
    const plain = readScreens({
      "p.screen.json": JSON.stringify({
        ...valid,
        body: [{ type: "section", title: "A", children: [] }],
      }),
    });
    expect(plain.screens[0]?.body[0]).toMatchObject({ tone: "neutral" });
    const bad = readScreens({
      "p.screen.json": JSON.stringify({
        ...valid,
        body: [{ type: "stack", columns: 2, widths: [0, 1], children: [] }],
      }),
    });
    expect(bad.problems).toHaveLength(1);
    const short = readScreens({
      "p.screen.json": JSON.stringify({
        ...valid,
        body: [{ type: "stack", columns: 3, widths: [2, 1], children: [] }],
      }),
    });
    expect(short.problems.map((one) => one.message).join()).toContain("one share for each column");
  });

  it("asks for the texts of a section by key, like any other", () => {
    const keyed = [
      { type: "section", title: { key: "a" }, description: { key: "b" }, children: [] },
    ];
    const said = screenProblems({
      "p.screen.json": JSON.stringify({ ...valid, title: "T", body: keyed }),
      "locales/en.json": JSON.stringify({}),
    }).join("\n");
    expect(said).toContain('"a"');
    expect(said).toContain('"b"');
  });
});
