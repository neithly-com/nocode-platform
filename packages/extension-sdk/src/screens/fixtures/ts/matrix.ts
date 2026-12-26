import type { Cell, Icon } from "../../fields";
import {
  boolean,
  byColumn,
  byField,
  byId,
  byRow,
  choice,
  column,
  data,
  every,
  generated,
  grid,
  heatmap,
  list,
  project,
  record,
  screen,
  shape,
  simulate,
  slot,
  string,
  tabs,
  text,
  tree,
} from "../../index";

const permissions = data(
  "permissions",
  {
    adminBypass: boolean(),
    defaultRole: string(),
    roles: list(shape({ id: string(), name: string(), parent: string(), system: boolean() })),
    rules: record(byRow, record(byColumn, record(byField, string()))),
  },
  { shared: true },
);
const profiles = data("profiles", { profiles: list(shape({ id: string(), name: string() })) });
const scenarios = data("scenarios", { scenarios: list(shape({ id: string(), name: string() })) });

type Action = "read" | "create" | "update" | "delete";
const actions: readonly { action: Action; label: string; icon: Icon; weight: number }[] = [
  { action: "read", label: "Read", icon: "eye", weight: 25 },
  { action: "create", label: "Create", icon: "plus", weight: 50 },
  { action: "update", label: "Modify", icon: "pencil", weight: 75 },
  { action: "delete", label: "Delete", icon: "trash", weight: 100 },
];

/** One right in a cell; in the overview, `heat` is the weight of the right when it is allowed. */
const roleCell = (action: Action, options: { extend?: boolean; heat?: number }) => {
  const one = actions.find((it) => it.action === action);
  if (one === undefined) throw new Error(action);
  const { heat } = options;
  return choice(
    one.label,
    {
      icon: one.icon,
      key: action,
      value: (cell: Cell) => permissions.rules[cell.row][cell.column][cell.field],
      ...(options.extend === true ? { extend: "permissions#matrix.cell@1" as const } : {}),
    },
    {
      none: { name: "No rule", state: "none", ...(heat === undefined ? {} : { weight: 0 }) },
      denied: { name: "Refused", state: "denied", ...(heat === undefined ? {} : { weight: 0 }) },
      granted: {
        name: "Allowed",
        tone: "success",
        ...(heat === undefined ? {} : { weight: heat }),
      },
    },
  );
};

const bypass = {
  when: "system",
  text: "Passes every rule",
  with: permissions.adminBypass,
} as const;
const scale = [
  { max: 0, tone: "neutral", icon: "minus", label: "No right" },
  { max: 25, tone: "info", icon: "eye", label: "Read" },
  { max: 50, tone: "success", icon: "plus", label: "Create" },
  { max: 75, tone: "warning", icon: "pencil", label: "Modify" },
  { max: 100, tone: "danger", icon: "trash", label: "Delete" },
] as const;

const rights = [
  text("What each role may do on each table. A refusal wins over the profiles."),
  grid(
    project.tables,
    {
      rowTitle: "Table",
      legend: [
        { text: "Dotted: no rule, the profiles decide." },
        { text: "Red: refused by the role, whatever the profiles say.", tone: "danger" },
      ],
    },
    [
      column(
        permissions.roles,
        {
          badges: { system: "System" },
          badgesAt: [{ at: permissions.defaultRole, text: "By default" }],
          bypass,
          extend: "permissions#matrix.row@1",
        },
        actions.map((one) => roleCell(one.action, { extend: true })),
      ),
      slot("permissions#matrix.column@1"),
    ],
  ),
];

const overview = [
  text(
    "The strongest right each role has on each table: from nothing to delete. Change a right in the Rights tab.",
  ),
  heatmap(
    project.tables,
    [
      column(
        permissions.roles,
        { badges: { system: "System" }, bypass },
        actions.map((one) => roleCell(one.action, { heat: one.weight })),
      ),
    ],
    { rowTitle: "Table", search: true, scale },
  ),
];

const roles = [
  text(
    "A role gives or takes back only the roles under it. The default role stands apart: whoever can give a role can move a person to and from it.",
  ),
  tree(permissions.roles, {
    title: "name",
    badges: [{ when: "system", text: "System" }],
    apart: { id: permissions.defaultRole, label: "Default role" },
    actions: ["rename", "add", "remove"],
    add: { label: "Add a role", default: { name: "New role", id: generated("r_") } },
    movable: true,
    lock: "system",
    removeAlso: [permissions.rules[every][byId]],
  }),
  slot("permissions#roles.section@1"),
];

const simulation = [
  text(
    "Choose a role and some profiles: the rows each one would see, counted on Dev, nothing is changed.",
  ),
  simulate("What this role and these profiles can do", {
    roles: { list: permissions.roles, key: "id", title: "name" },
    profiles: { list: profiles.profiles, key: "id", title: "name", from: "neithly-com--profiles" },
    scenarios: scenarios.scenarios,
    person: false,
    choose: {
      person: { label: "User", rows: { table: "auth_users", label: "name", value: "id" } },
      group: {
        label: "Group",
        when: "neithly-com--scope",
        rows: { table: "scope_groups", label: "name", value: "id" },
      },
    },
  }),
];

export const page = screen(
  "Permissions",
  { at: "project", id: "matrix", rank: 40, width: "wide" },
  [
    tabs(
      "Sections",
      [
        { id: "rights", label: "Rights", body: rights },
        { id: "roles", label: "Roles", body: roles },
        { id: "preview", label: "Overview", body: overview },
        { id: "simulation", label: "Simulation", body: simulation },
      ],
      { extend: "permissions#tabs.tab@1" },
    ),
  ],
);
