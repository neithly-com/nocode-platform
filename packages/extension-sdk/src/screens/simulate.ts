import type { ChoicesFrom } from "./fields";
import { choicesOf } from "./fields";
import { made, type Part } from "./json";
import { DOCUMENT, dotted, type ListRef } from "./refs";

/** Rows of a table of the app that tell what a person has: their role, their profiles. */
export type PersonRows = { table: string; user: string; value: string };

/**
 * A row of a table of the app, chosen with a search (a person among its users). What is chosen
 * is not a setting: it is kept in the address of the page, under `name`.
 */
export function picker(
  name: string,
  label: string,
  rows: { table: string; label: string; value?: string },
  placeholder?: string,
): Part {
  return {
    type: "picker",
    name,
    label,
    ...(placeholder === undefined ? {} : { placeholder }),
    rows: { table: rows.table, label: rows.label, value: rows.value ?? "id" },
  };
}

/** What a role and some profiles could do on Dev, counted by the app and read only. */
export function simulate<R, P = never>(
  title: string,
  options: {
    roles: ChoicesFrom<R>;
    profiles?: ChoicesFrom<P>;
    /** Gives the person to simulate through a picker of the screen, by its name. */
    personFrom?: string;
    roleFrom?: PersonRows;
    profilesFrom?: PersonRows;
    person?: boolean;
    /**
     * What the person chooses to simulate besides a role and profiles: a person and a group, each
     * one row of a table of the app. Waits for the format to know it (#1878).
     */
    choose?: {
      person?: { label: string; rows: { table: string; label: string; value: string } };
      group?: {
        label: string;
        rows: { table: string; label: string; value: string };
        /** The folder of the extension that must be installed for it to be offered. */
        when?: string;
      };
    };
    /** Scenarios kept to replay: a list of a document, one per element. */
    scenarios?: ListRef<unknown>;
  },
): Part {
  const used = [options.roles.list[DOCUMENT]];
  if (options.profiles !== undefined) used.push(options.profiles.list[DOCUMENT]);
  if (options.scenarios !== undefined) used.push(options.scenarios[DOCUMENT]);
  return made(
    {
      type: "simulate",
      title,
      roles: choicesOf(options.roles),
      ...(options.profiles === undefined ? {} : { profiles: choicesOf(options.profiles) }),
      person: options.person ?? options.personFrom !== undefined,
      ...(options.personFrom === undefined ? {} : { personFrom: options.personFrom }),
      ...(options.roleFrom === undefined ? {} : { roleFrom: options.roleFrom }),
      ...(options.profilesFrom === undefined ? {} : { profilesFrom: options.profilesFrom }),
      ...(options.choose === undefined ? {} : { choose: chosen(options.choose) }),
      ...(options.scenarios === undefined
        ? {}
        : {
            scenarios: {
              document: options.scenarios[DOCUMENT].file,
              path: dotted(options.scenarios),
            },
          }),
    },
    used,
    [],
  );
}

type Choose = NonNullable<Parameters<typeof simulate>[1]["choose"]>;

function chosen(choose: Choose) {
  const { group } = choose;
  return {
    ...(choose.person === undefined ? {} : { person: choose.person }),
    ...(group === undefined
      ? {}
      : {
          group: {
            ...(group.when === undefined ? {} : { when: { extension: group.when } }),
            label: group.label,
            rows: group.rows,
          },
        }),
  };
}
