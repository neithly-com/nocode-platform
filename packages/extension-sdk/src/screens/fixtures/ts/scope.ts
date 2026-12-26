import type { Cell } from "../../fields";
import type { ChoiceOption } from "../../fields";
import {
  badge,
  boolean,
  both,
  byColumn,
  byField,
  byRow,
  cards,
  choiceGroup,
  data,
  extend,
  heading,
  iff,
  record,
  screen,
  selectFrom,
  shape,
  stack,
  string,
  text,
  toggle,
} from "../../index";

const scope = data("scope", {
  groups: shape({
    source: string(),
    peopleTable: string(),
    peopleIdColumn: string(),
    peopleGroupColumn: string(),
    hierarchical: boolean(),
  }),
  rules: record(byRow, record(byColumn, both(shape({ row: string() }), record(byField, string())))),
  profileRules: record(byRow, record(byColumn, record(byField, string()))),
});

const reach = (tone: boolean): Readonly<Record<string, ChoiceOption>> => {
  const only = (one: ChoiceOption, toned: Pick<ChoiceOption, "tone">): ChoiceOption =>
    tone ? { ...one, ...toned } : one;
  return {
    all: only({ name: "All rows", mark: "dot" }, { tone: "success" }),
    group: only({ name: "Their group (n)", mark: "triangle" }, { tone: "warning" }),
    "group+1": only(
      { name: "Their group and 1 level below (n+1)", mark: "triangle" },
      { tone: "warning" },
    ),
    "group+2": only(
      { name: "Their group and 2 levels below (n+2)", mark: "triangle" },
      { tone: "warning" },
    ),
    "group+3": only(
      { name: "Their group and 3 levels below (n+3)", mark: "triangle" },
      { tone: "warning" },
    ),
    "group-1": only(
      { name: "Their group and 1 level above (n\u22121)", mark: "triangle" },
      { tone: "warning" },
    ),
    "group-2": only(
      { name: "Their group and 2 levels above (n\u22122)", mark: "triangle" },
      { tone: "warning" },
    ),
    "group-3": only(
      { name: "Their group and 3 levels above (n\u22123)", mark: "triangle" },
      { tone: "warning" },
    ),
    own: only({ name: "Their own rows", mark: "square" }, { tone: "info" }),
  };
};

const level = (mark: string, sentence: string) =>
  stack({ direction: "row" }, [badge(mark, "warning"), text(sentence)]);

export const page = screen("Scope", { at: "project", id: "scope", rank: 20, width: "wide" }, [
  text(
    'How "their own" and "the group" are worked out. The rows each role reaches are set in Permissions.',
  ),
  stack({ columns: 2 }, [
    stack({ panel: true }, [
      heading("The groups"),
      cards("Where does the group of a person come from?", scope.groups.source, {
        none: { name: "No group: the group choices are not offered" },
        column: {
          name: "A column of the table of the people",
          hint: "The group of a person is a column of the table of the people.",
        },
        table: {
          name: "A table of groups, several groups per person",
          hint: "A table of groups: several groups per person.",
        },
      }),
      iff(scope.groups.source, "column", [
        stack({ direction: "row" }, [
          selectFrom("Table of the people", scope.groups.peopleTable, { tool: "tables" }),
          selectFrom("Id column", scope.groups.peopleIdColumn, {
            tool: "columns",
            table: scope.groups.peopleTable,
          }),
          selectFrom("Group column", scope.groups.peopleGroupColumn, {
            tool: "columns",
            table: scope.groups.peopleTable,
          }),
        ]),
        text(
          "Used with a column of the table of the people. The group of a row is a column of each table, chosen per table.",
        ),
      ]),
      heading("The hierarchy of the groups"),
      toggle("Groups have a parent (a group with no parent is a root)", scope.groups.hierarchical),
      text("In the rights, a row can then be given by group level:"),
      level("\u25b2 n", "their group"),
      level(
        "\u25b2 n+1 \u00b7 n+2 \u00b7 n+3",
        "their group and the sub-groups down to x levels below (x up to 3)",
      ),
      level(
        "\u25b2 n\u22121 \u00b7 n\u22122 \u00b7 n\u22123",
        "their group and the groups up to x levels above (x up to 3)",
      ),
      text("A tree has at most 10 levels below a root. A cycle is refused."),
    ]),
    stack({ panel: true }, [
      heading("What it gives"),
      text("Direction \u2014 North region \u2014 Lille agency"),
      text(
        'Camille is in "Lille agency": n: Lille agency \u00b7 n\u22121: + North region \u00b7 n\u22122: + Direction',
      ),
      text('Marc is in "North region": n+1: + all the agencies of the region'),
    ]),
  ]),
]);

const inCell = (cell: Cell) => scope.rules[cell.row][cell.column][cell.field];
const inProfileCell = (cell: Cell) => scope.profileRules[cell.row][cell.column][cell.field];

export const cell = extend(
  "permissions#matrix.cell@1",
  { title: "Scope", id: "scope-cell", rank: 20 },
  [choiceGroup("Rows", inCell, reach(true))],
);
export const profileCell = extend(
  "profiles#matrix.cell@1",
  { title: "Scope", id: "scope-profile-cell", rank: 20 },
  [choiceGroup("Rows", inProfileCell, reach(true))],
);
export const row = extend(
  "permissions#matrix.row@1",
  { title: "Scope of the line", id: "scope-row", rank: 20 },
  [choiceGroup("Rows of the line", (at) => scope.rules[at.row][at.column].row, reach(false))],
);
