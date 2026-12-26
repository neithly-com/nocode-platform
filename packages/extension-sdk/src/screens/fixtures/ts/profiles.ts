import type { Cell } from "../../fields";
import {
  boolean,
  byColumn,
  byId,
  byRow,
  callout,
  choice,
  column,
  data,
  dialog,
  every,
  extend,
  generated,
  list,
  multiselect,
  record,
  screen,
  shape,
  string,
  text,
  textInput,
  toggle,
  tree,
} from "../../index";

/** The roles of the Permissions extension: read only here. */
export const permissions = data(
  "permissions",
  { roles: list(shape({ id: string(), name: string() })) },
  { shared: true },
);

export const profiles = data(
  "profiles",
  {
    profiles: list(
      shape({
        id: string(),
        name: string(),
        parent: string(),
        autoGive: boolean(),
        availableFor: list(string()),
        givenByRoles: list(string()),
      }),
    ),
    rules: record(
      byRow,
      record(
        byColumn,
        shape({ read: string(), create: string(), update: string(), delete: string() }),
      ),
    ),
  },
  { shared: true },
);

const removeProfile = dialog(
  "remove-profile",
  "Remove this profile?",
  [
    text(
      "Its rights are removed and the profiles under it move up one place. People who held it lose its rights: the role decides again, and nothing opens.",
    ),
  ],
  { label: "Remove the profile", tone: "danger", does: "remove-node" },
);

const roles = {
  list: permissions.roles,
  key: "id",
  title: "name",
  from: "neithly-com--permissions",
} as const;

export const page = screen("Profiles", { at: "project", id: "profiles", rank: 60 }, [
  text(
    "A person has one role and may have several profiles. A profile gives and takes away the profiles under it.",
  ),
  callout(
    'The role wins on a table and an action. When the role says nothing, the rights of the profiles add up. A profile with no role ticked in "Available for" is open to every role.',
    "info",
  ),
  tree(profiles.profiles, {
    title: "name",
    actions: ["rename", "add"],
    add: {
      label: "Add a profile",
      default: {
        id: generated("p_"),
        name: "New profile",
        autoGive: false,
        givenByRoles: [],
      },
    },
    movable: true,
    removeAlso: [profiles.rules[every][byId]],
    menu: [{ label: "Remove", tone: "danger", opens: removeProfile }],
    detail: (node) => [
      textInput("Name", node.name),
      toggle("Can be given automatically", node.autoGive),
      multiselect("Available for", node.availableFor, roles),
      multiselect("Given by", node.givenByRoles, roles),
    ],
  }),
  removeProfile,
]);

const right = (action: "read" | "create" | "update" | "delete") => (cell: Cell) =>
  profiles.rules[cell.row][cell.column][action];

const granted = (
  label: string,
  icon: "eye" | "plus" | "pencil" | "trash",
  action: "read" | "create" | "update" | "delete",
) =>
  choice(
    label,
    { icon, value: right(action), extend: "profiles#matrix.cell@1" },
    {
      none: { name: "No rule", state: "none" },
      granted: {
        name: "Allowed",
        tone: "success",
        hint: "Granted by the profile; a role that refuses still wins",
      },
    },
  );

export const columns = extend(
  "permissions#matrix.column@1",
  { title: "Profile columns", id: "profile-columns", rank: 60 },
  [
    column(profiles.profiles, { badge: "profile", startsGroup: true }, [
      granted("Read", "eye", "read"),
      granted("Create", "plus", "create"),
      granted("Edit", "pencil", "update"),
      granted("Delete", "trash", "delete"),
    ]),
  ],
);
