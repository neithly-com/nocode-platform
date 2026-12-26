import type { Cell, ChoiceOption } from "../../fields";
import {
  boolean,
  byColumn,
  byRow,
  choice,
  column,
  data,
  extend,
  generated,
  grid,
  heading,
  list,
  record,
  rowList,
  shape,
  string,
  text,
  textInput,
} from "../../index";

const named = data("named-permissions", {
  permissions: list(
    shape({ id: string(), name: string(), table: string(), description: string() }),
  ),
  roles: record(byColumn, record(byRow, string())),
  profiles: record(byColumn, record(byRow, string())),
});

/** Read only: the roles and their bypass belong to the Permissions extension. */
const permissions = data(
  "permissions",
  {
    adminBypass: boolean(),
    roles: list(shape({ id: string(), name: string(), system: boolean() })),
  },
  { shared: true },
);
const profiles = data("profiles", { profiles: list(shape({ id: string(), name: string() })) });

const limited = (name: string): ChoiceOption => ({
  name,
  tone: "warning",
  mark: "triangle",
  hint: "Needs the Scope extension; without it the permission refuses",
  when: "neithly-com--scope",
});

/** What a permission can be given as; the group and own choices come with the Scope extension. */
const reach: Readonly<Record<string, ChoiceOption>> = {
  all: { name: "All rows", tone: "success", mark: "dot" },
  group: limited("Their group"),
  "group+1": limited("Their group and 1 level below"),
  "group+2": limited("Their group and 2 levels below"),
  "group+3": limited("Their group and 3 levels below"),
  "group-1": limited("Their group and 1 level above"),
  "group-2": limited("Their group and 2 levels above"),
  "group-3": limited("Their group and 3 levels above"),
  own: { ...limited("Their own"), tone: "info", mark: "square" },
};

const none: ChoiceOption = { name: "No rule", state: "none" };
const denied: ChoiceOption = {
  name: "Refused",
  state: "denied",
  hint: "Refused by the role: no profile can allow it",
};

export const page = extend(
  "permissions#tabs.tab@1",
  { title: "Named permissions", id: "named-permissions", rank: 20 },
  [
    text(
      "Actions the code checks by name, such as orders.cancel. A permission can be limited to some rows of its table.",
    ),
    grid(
      named.permissions,
      {
        rowTitle: "Permission",
        legend: [
          {
            text: "Dotted: the role or profile says nothing. A role that says something wins over the profiles.",
          },
          {
            text: "The Admin of the application passes every rule, unless that is turned off in Permissions.",
          },
          { text: "\u25cf all rows \u00b7 \u25b2 their group \u00b7 \u25a0 their own" },
          { text: "A permission with no table cannot be limited to some rows." },
        ],
        usedBy: { title: "Used by", tool: "permissions" },
      },
      [
        column(
          permissions.roles,
          {
            from: "neithly-com--permissions",
            badges: { system: "system" },
            bypass: { when: "system", text: "Passes every rule", with: permissions.adminBypass },
          },
          [
            choice(
              "Permission",
              { icon: "check", value: (cell: Cell) => named.roles[cell.column][cell.row] },
              { none, denied, ...reach },
            ),
          ],
        ),
        column(profiles.profiles, { from: "neithly-com--profiles", badge: "profile" }, [
          choice(
            "Permission",
            { icon: "check", value: (cell: Cell) => named.profiles[cell.column][cell.row] },
            { none, ...reach },
          ),
        ]),
      ],
    ),
    heading("Permissions"),
    rowList(named.permissions, {
      item: (row) => [
        textInput("Name", row.name),
        textInput("Table", row.table),
        textInput("What it allows", row.description),
      ],
      add: {
        label: "Add a permission",
        default: { id: generated(), name: "new.permission" },
        position: "top",
      },
      removable: true,
      maxItems: 200,
      layout: "table",
    }),
  ],
);
