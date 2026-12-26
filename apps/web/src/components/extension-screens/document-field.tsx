import { Menu } from "@base-ui/react/menu";
import { type ExtensionScreenComponent, type Messages, sayIn } from "@repo/schemas";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Circle, Eye, Minus, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  getListDraftsQueryKey,
  getReadExtensionScreensQueryKey,
  writeExtensionDocument,
} from "#src/api/generated/api";
import type { ExtensionScreens } from "#src/api/generated/api.schemas";
import { useIndexWithDrafts } from "#src/components/index-with-drafts";
import { readShown } from "#src/components/new-element";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { MultiCombobox } from "#src/components/ui/multi-combobox";
import { Select } from "#src/components/ui/select";
import { Switch } from "#src/components/ui/switch";
import {
  EXTENSION_PACKAGE,
  dataPath,
  filling,
  isInstalled,
  readAt,
  type ScreenOf,
  writeAt,
} from "#src/lib/extension-screens";
import { useCanWrite } from "#src/lib/rights";
import { cn } from "#src/lib/utils";

/** What a screen draws it with: the extension it belongs to, and where its data is read and written. */
export interface Where {
  projectId: string;
  branch: string;
  extension: string;
  /** The texts of the extension whose screen is drawn. */
  messages: Messages;
  screens: readonly ScreenOf[];
  /** What each extension declares, to know which documents others may read. */
  documents: ExtensionScreens["documents"];
}

type FieldComponent = Extract<ExtensionScreenComponent, { type: "field" }>;

/** The file name of a document, as a screen names it: one plain `.json` file in `data/`. */
const DOCUMENT_FILE = /^[a-z0-9][a-z0-9-]*\.json$/;

/**
 * A document of the extension, read as the editor shows the file (its draft, else the branch) and
 * written back as a draft of the branch, never as a commit. It reaches only
 * `packages/<extension>/data/`, whichever file a screen names.
 */
/** A document as last read or written, and the draft its next write is worked out over. */
interface ReadDocument {
  shown: Awaited<ReturnType<typeof readShown>>;
  value: unknown;
  previous: string | null;
}

/** The query of a document of an extension, shared by every field and table that reads it. */
export function documentQuery(
  where: Pick<Where, "projectId" | "branch" | "extension">,
  file: string,
) {
  const path = DOCUMENT_FILE.test(file) ? dataPath(where.extension, file) : undefined;
  return {
    queryKey: ["extension-document", where.projectId, where.branch, path],
    enabled: path !== undefined,
    queryFn: async (): Promise<ReadDocument> => {
      const shown = await readShown(where.projectId, where.branch, path ?? "");
      // `previous`: the draft the value comes from, said by the next write (#1713).
      return shown
        ? { shown, value: JSON.parse(shown.text) as unknown, previous: shown.previous }
        : { shown: null, value: {}, previous: null };
    },
  };
}

/** The writes of a document wait for each other: each says the draft the one before it left. */
const writing = new Map<string, { written: Promise<string>; value: unknown }>();

/**
 * Writes a whole document of an extension as a draft, then refreshes what shows it. `change` works
 * over what was last read or written, shown at once. Refused when another saved the document since.
 */
function useWriteDocument() {
  const client = useQueryClient();
  return async (where: Where, file: string, change: (value: unknown) => unknown) => {
    const { queryKey } = documentQuery(where, file);
    await client.cancelQueries({ queryKey });
    const read = client.getQueryData<ReadDocument>(queryKey);
    if (!read) return;
    const id = JSON.stringify(queryKey);
    const pending = writing.get(id);
    // Over the value on its way, not the cache: a reading in between may lack it.
    const value = change(pending ? pending.value : read.value);
    client.setQueryData<ReadDocument>(queryKey, { ...read, value });
    const before = pending?.written ?? Promise.resolve(read.previous);
    const written = before.then(async (previous) => {
      // The tool makes the path from the extension and the file, and refuses a screen it hides.
      const { updatedAt } = await writeExtensionDocument(where.projectId, {
        branch: where.branch,
        extension: where.extension,
        file,
        value: value as never,
        previous,
        baseSha: read.shown?.baseSha ?? null,
      });
      client.setQueryData<ReadDocument>(queryKey, (now) => now && { ...now, previous: updatedAt });
      return updatedAt;
    });
    writing.set(id, { written, value });
    try {
      await written;
    } finally {
      // The last one reads the document again: what was refused is replaced by what is there.
      if (writing.get(id)?.written === written) {
        writing.delete(id);
        await Promise.all([
          client.invalidateQueries({ queryKey }),
          client.invalidateQueries({
            queryKey: getListDraftsQueryKey(where.projectId, { branch: where.branch }),
          }),
          client.invalidateQueries({
            queryKey: getReadExtensionScreensQueryKey(where.projectId, { branch: where.branch }),
          }),
        ]);
      }
    }
  };
}

export function useExtensionDocument(where: Where, file: string) {
  const write = useWriteDocument();
  const [failed, setFailed] = useState(false);
  const path = DOCUMENT_FILE.test(file) ? dataPath(where.extension, file) : undefined;
  const document = useQuery(documentQuery(where, file));

  /** Replaces the whole document: a change of several places at once is one draft. */
  async function apply(change: (value: unknown) => unknown) {
    setFailed(false);
    try {
      await write(where, file, change);
    } catch {
      setFailed(true);
    }
  }
  const replace = (value: unknown) => apply(() => value);
  const save = (at: string, value: unknown) => apply((now) => writeAt(now, at, value));
  return { available: path !== undefined, document, save, replace, failed };
}

/**
 * A new row may ask for an identifier made once, when it is added: `{ "$generate": "id" }`
 * becomes a short random id that is kept for good (a role or a permission must keep its own).
 */
export function generated(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(generated);
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    // `{ "$generate": "id", "prefix": "r_" }`: the prefix is kept, a short random id follows.
    const prefix = typeof object.prefix === "string" ? object.prefix : "";
    if (
      object.$generate === "id" &&
      Object.keys(object).every((key) => key === "$generate" || key === "prefix") &&
      /^[a-z][a-z0-9_]{0,10}$|^$/.test(prefix)
    ) {
      return `${prefix}${crypto.randomUUID().slice(0, 8).replaceAll("-", "")}`;
    }
    return Object.fromEntries(
      Object.entries(object).map(([key, inner]) => [key, generated(inner)]),
    );
  }
  return value;
}

/** The keys a cell may use in its paths: its row, its column, and the `key` of its field. */
export interface Vars {
  row?: string;
  column?: string;
  field?: string;
  /** The place of the row a tree card stands for (`roles.2`). */
  node?: string;
}

export function fill(template: string, vars: Vars) {
  return template
    .replaceAll("{row}", vars.row ?? "")
    .replaceAll("{column}", vars.column ?? "")
    .replaceAll("{field}", vars.field ?? "")
    .replaceAll("{node}", vars.node ?? "");
}

/**
 * The tables of the project, or the columns of the one another field holds, as the tool knows its
 * code at the branch (changes included): the options of a `select` that names what the database has.
 */
function useProjectNames(
  where: Where,
  from: FieldComponent["from"],
  value: unknown,
  vars: Vars,
): string[] {
  const index = useIndexWithDrafts(where.projectId, where.branch, { enabled: from !== undefined });
  if (from === undefined) return [];
  const tables = (index.data?.elements ?? []).flatMap((element) =>
    element.kind === "table" && element.name !== undefined
      ? [{ ...element, name: element.name }]
      : [],
  );
  if (from.tool === "tables") {
    return tables
      .filter((table) => from.extensionTables || !EXTENSION_PACKAGE.test(table.path))
      .map((table) => table.name)
      .toSorted((a, b) => a.localeCompare(b));
  }
  const chosen = readAt(value, fill(from.table, vars));
  return typeof chosen === "string"
    ? (tables.find((table) => table.name === chosen)?.columns.map((column) => column.name) ?? [])
    : [];
}

export function DocumentField({
  component,
  where,
  vars = {},
  context,
  bare = false,
}: {
  component: FieldComponent;
  where: Where;
  vars?: Vars;
  /** Which row and column of a table the field is in: said before the name of its button. */
  context?: string | undefined;
  /**
   * No label beside the field: a header above says it for every row (a list drawn as a table). The
   * label stays its accessible name.
   */
  bare?: boolean;
}) {
  const { t, i18n } = useTranslation("screens");
  // A reader sees the value, and cannot change it (ADR 0066).
  const canWrite = useCanWrite();
  const label = sayIn(i18n.language, component.label, where.messages);
  const {
    available,
    document,
    save: saveAt,
    failed,
  } = useExtensionDocument(where, component.document);
  const fromProject = useProjectNames(where, component.from, document.data?.value, vars);
  if (!available || !isInstalled(where, component.when)) return null;
  const here = { ...vars, field: component.key ?? vars.field };
  const fieldPath = fill(component.path, here);
  const current = document.data ? readAt(document.data.value, fieldPath) : undefined;
  const save = (value: unknown) => saveAt(fieldPath, value);

  const id = `field-${where.extension}-${component.document}-${fieldPath}`;
  // An icon says what it is for in its own name and tooltip: no label beside it.
  const iconOnly = component.control === "choice";
  return (
    <div
      className={
        iconOnly
          ? "flex items-center"
          : component.control === "cards"
            ? "flex flex-col gap-2"
            : bare
              ? "flex items-center"
              : "flex items-center justify-between gap-6"
      }
    >
      {!iconOnly && !bare && (
        <label htmlFor={id} className="text-sm">
          {label}
        </label>
      )}
      {document.isError ? (
        <span role="alert" className="text-xs text-status-failed">
          {t("field.loadFailed")}
        </span>
      ) : component.control === "toggle" ? (
        <Switch
          id={id}
          aria-label={bare ? label : undefined}
          checked={current === true}
          disabled={!document.data || !canWrite}
          onCheckedChange={(checked) => void save(checked)}
        />
      ) : component.control === "choice" ? (
        <ChoiceIcon
          component={component}
          where={where}
          current={current}
          context={context}
          vars={here}
          disabled={!document.data || !canWrite}
          onPick={(value) => void save(value)}
        />
      ) : component.control === "multiselect" ? (
        <MultiChoice
          id={id}
          component={component}
          where={where}
          current={current}
          disabled={!document.data || !canWrite}
          onChange={(value) => void save(value)}
        />
      ) : component.control === "cards" ? (
        <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-3">
          {(component.options ?? [])
            .filter((option) => isInstalled(where, option.when))
            .map((option) => {
              const chosen = current === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={chosen}
                  disabled={!document.data || !canWrite}
                  onClick={() => void save(option.value)}
                  className={cn(
                    "flex w-56 flex-col gap-1 rounded-xl border p-3 text-left text-sm transition-colors disabled:opacity-60",
                    chosen ? "border-primary bg-primary/5" : "hover:bg-muted/40",
                  )}
                >
                  <span className="font-medium">
                    {sayIn(i18n.language, option.label, where.messages)}
                  </span>
                  {option.hint && (
                    <span className="text-xs text-muted-foreground">
                      {sayIn(i18n.language, option.hint, where.messages)}
                    </span>
                  )}
                </button>
              );
            })}
        </div>
      ) : component.control === "select" ? (
        <Select
          id={id}
          aria-label={bare ? label : undefined}
          className={bare ? "w-full min-w-32" : "w-48"}
          disabled={!document.data || !canWrite}
          value={typeof current === "string" ? current : ""}
          onChange={(event) => void save(event.target.value)}
        >
          {(component.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {sayIn(i18n.language, option.label, where.messages)}
            </option>
          ))}
          {fromProject.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
          {/* What is saved but no longer in the database stays, so that nothing is dropped unsaid. */}
          {typeof current === "string" &&
            current !== "" &&
            !fromProject.includes(current) &&
            !(component.options ?? []).some((option) => option.value === current) &&
            component.from !== undefined && <option value={current}>{current}</option>}
        </Select>
      ) : (
        <Input
          id={id}
          aria-label={bare ? label : undefined}
          className={bare ? "w-full min-w-32" : "w-48"}
          type={component.control === "number" ? "number" : "text"}
          disabled={!document.data || !canWrite}
          defaultValue={typeof current === "string" || typeof current === "number" ? current : ""}
          key={String(current)}
          onBlur={(event) =>
            void save(
              component.control === "number" ? Number(event.target.value) : event.target.value,
            )
          }
        />
      )}
      {failed && (
        <span role="alert" className="text-xs text-status-failed">
          {t("field.saveFailed")}
        </span>
      )}
    </div>
  );
}

export const ICONS = {
  eye: Eye,
  plus: Plus,
  pencil: Pencil,
  trash: Trash2,
  check: Check,
  circle: Circle,
  minus: Minus,
};

/** A refused action: the red of an error, turned down, so that the icon is not taken for an allowed one. */
const DENIED_CLASS = "border-status-failed/25 bg-status-failed/5 text-status-failed/50";

const TONE_CLASS = {
  neutral: "border-border text-muted-foreground",
  info: "border-status-running/50 bg-status-running/10 text-status-running",
  success: "border-status-completed/50 bg-status-completed/10 text-status-completed",
  warning: "border-status-waiting/50 bg-status-waiting/10 text-status-waiting",
  danger: "border-status-failed/50 bg-status-failed/10 text-status-failed",
} as const;

// One colour per scope, as in the mockup: all green, group orange, own blue. The shape says it too, so
// the colour is never the only sign.
export const MARK_COLORS = {
  dot: "bg-status-completed",
  triangle: "bg-status-waiting",
  square: "bg-status-running",
} as const;

export const MARKS = {
  dot: "rounded-full",
  triangle: "[clip-path:polygon(50%_0,100%_100%,0_100%)]",
  square: "rounded-[1px]",
} as const;

/**
 * A value among options, drawn as one icon: its tone, a corner mark and a dotted or muted-red look say
 * which option is chosen, and its tooltip says it in words. A click, or Enter on the focused icon,
 * opens the menu of the options (ADR 0090).
 */
function ChoiceIcon({
  component,
  where,
  current,
  vars,
  context,
  disabled,
  onPick,
}: {
  component: FieldComponent;
  where: Where;
  current: unknown;
  context?: string | undefined;
  vars: Vars;
  disabled: boolean;
  onPick: (value: string) => void;
}) {
  const { t, i18n } = useTranslation("screens");
  const write = useWriteDocument();
  const say = (words: Parameters<typeof sayIn>[1], from: Pick<Where, "messages"> = where) =>
    sayIn(i18n.language, words, from.messages);
  const allOptions = component.options ?? [];
  // An option that needs an extension is offered only where it is installed.
  const options = allOptions.filter((each) => isInstalled(where, each.when));
  const kept = allOptions.find((each) => each.value === current && !options.includes(each));
  const chosen =
    options.find((each) => each.value === current) ??
    kept ??
    options.find((each) => each.state === "none");

  // What other extensions add to this icon: a second choice each, in a document of their own.
  const groups = component.extend
    ? filling(where.screens, component.extend.at, "multiple").flatMap((contribution) =>
        contribution.screen.body.flatMap((part) =>
          part.type === "choice-group"
            ? [
                {
                  part,
                  from: {
                    ...where,
                    extension: contribution.extension,
                    messages: contribution.messages,
                  },
                },
              ]
            : [],
        ),
      )
    : [];
  const groupDocuments = useQueries({
    queries: groups.map(({ part, from }) => documentQuery(from, part.document)),
  });
  const groupValue = (at: number) => {
    const group = groups[at];
    return group ? readAt(groupDocuments[at]?.data?.value, fill(group.part.path, vars)) : undefined;
  };
  // The corner mark of the icon is that of the option a group has chosen, else that of the state.
  const marked = groups
    .map((group, at) => group.part.options.find((each) => each.value === groupValue(at)))
    .find((each) => each?.mark !== undefined);
  const mark = marked?.mark ?? chosen?.mark;

  const Icon = ICONS[component.icon ?? "circle"];
  const label = say(component.label);
  const said = chosen ? say(chosen.label) : "";
  const hint = chosen?.hint ? say(chosen.hint) : said;
  const scoped =
    (marked ? `, ${say(marked.label, groups[0]?.from)}` : "") +
    // A value saved while its extension was there, no longer offered: still shown, and said.
    (kept ? `, ${t("field.notOffered")}` : "");
  return (
    <MenuRoot>
      <Menu.Trigger
        disabled={disabled}
        render={
          <IconButton
            label={[context, said ? `${label}: ${said}${scoped}` : label]
              .filter(Boolean)
              .join(", ")}
            title={hint ? `${label} : ${hint}${scoped}` : label}
            variant="outline"
            className={cn(
              "relative",
              chosen?.state === "none" || !chosen
                ? "border-dashed text-muted-foreground/60"
                : TONE_CLASS[chosen.tone ?? "neutral"],
              // Refused: the action stays readable, in a muted red; its tooltip and its name say it.
              chosen?.state === "denied" && DENIED_CLASS,
            )}
          />
        }
      >
        <Icon aria-hidden />
        {mark && (
          <span
            aria-hidden
            className={cn("absolute right-0.5 bottom-0.5 size-1.5", MARK_COLORS[mark], MARKS[mark])}
          />
        )}
      </Menu.Trigger>
      <MenuPopup className="min-w-44">
        {options.map((each) => (
          <Menu.Item key={each.value} className={menuItem} onClick={() => onPick(each.value)}>
            <span className={cn("grow", TONE_CLASS[each.tone ?? "neutral"].split(" ").pop())}>
              {say(each.label)}
            </span>
            {each.value === chosen?.value && <Check aria-hidden className="size-3.5" />}
          </Menu.Item>
        ))}
        {groups.map(({ part, from }, at) => (
          // Each group is one extension's: its choice is written in its document, never the host's.
          <div key={`${from.extension}/${part.path}`}>
            <Menu.Separator className="-mx-1 my-1 h-px bg-border" />
            <div className="px-2 py-1 text-xs text-muted-foreground">{say(part.label, from)}</div>
            {part.options
              .filter((each) => isInstalled(where, each.when))
              .map((each) => (
                <Menu.Item
                  key={each.value}
                  className={menuItem}
                  onClick={() =>
                    groupDocuments[at]?.data &&
                    void write(from, part.document, (now) =>
                      writeAt(now, fill(part.path, vars), each.value),
                    )
                  }
                >
                  <span className="grow">{say(each.label, from)}</span>
                  {each.value === groupValue(at) && <Check aria-hidden className="size-3.5" />}
                </Menu.Item>
              ))}
          </div>
        ))}
      </MenuPopup>
    </MenuRoot>
  );
}

/**
 * What other extensions add before the icons of a cell, once per (row, column): a `choice` or a
 * `choice-group`, each written in the document of the extension that brought it. The mark of the
 * option chosen shows on its button.
 */
export function RowExtension({
  at,
  where,
  vars,
  context,
}: {
  at: string;
  where: Where;
  vars: Vars;
  context?: string | undefined;
}) {
  const parts = filling(where.screens, at, "multiple").flatMap((contribution) =>
    contribution.screen.body.map((part) => ({
      part,
      from: { ...where, extension: contribution.extension, messages: contribution.messages },
    })),
  );
  return (
    <>
      {parts.map(({ part, from }) =>
        part.type === "field" ? (
          <DocumentField
            key={`${from.extension}/${part.path}`}
            where={from}
            component={part}
            vars={vars}
            context={context}
          />
        ) : part.type === "choice-group" ? (
          <GroupButton
            key={`${from.extension}/${part.path}`}
            part={part}
            from={from}
            vars={vars}
            context={context}
          />
        ) : null,
      )}
    </>
  );
}

type GroupPart = Extract<ExtensionScreenComponent, { type: "choice-group" }>;

function GroupButton({
  part,
  from,
  vars,
  context,
}: {
  part: GroupPart;
  from: Where;
  vars: Vars;
  context?: string | undefined;
}) {
  const { t, i18n } = useTranslation("screens");
  const disabled = !useCanWrite();
  const write = useWriteDocument();
  const query = useQuery(documentQuery(from, part.document));
  const path = fill(part.path, vars);
  const value = readAt(query.data?.value, path);
  const chosen = part.options.find((each) => each.value === value);
  const say = (words: Parameters<typeof sayIn>[1]) => sayIn(i18n.language, words, from.messages);
  const label = say(part.label);
  return (
    <MenuRoot>
      <Menu.Trigger
        disabled={disabled}
        render={
          <IconButton
            label={[
              context,
              chosen ? `${label}: ${say(chosen.label)}` : `${label}, ${t("field.notSet")}`,
            ]
              .filter(Boolean)
              .join(", ")}
            title={chosen ? `${label} : ${say(chosen.label)}` : label}
            variant="outline"
            className={cn("relative", !chosen && "border-dashed text-muted-foreground/60")}
          />
        }
      >
        <Circle aria-hidden />
        {chosen?.mark && (
          <span
            aria-hidden
            className={cn(
              "absolute right-0.5 bottom-0.5 size-1.5",
              MARK_COLORS[chosen.mark],
              MARKS[chosen.mark],
            )}
          />
        )}
      </Menu.Trigger>
      <MenuPopup className="min-w-44">
        <div className="px-2 py-1 text-xs text-muted-foreground">{label}</div>
        {part.options
          .filter((each) => isInstalled(from, each.when))
          .map((each) => (
            <Menu.Item
              key={each.value}
              className={menuItem}
              onClick={() =>
                query.data &&
                void write(from, part.document, (now) => writeAt(now, path, each.value))
              }
            >
              <span className="grow">{say(each.label)}</span>
              {each.value === value && <Check aria-hidden className="size-3.5" />}
            </Menu.Item>
          ))}
      </MenuPopup>
    </MenuRoot>
  );
}

/**
 * A choice of several, whose options are the elements of an array of a document: another
 * extension's too, read only and only if it declares that document shared. A key that is saved and
 * no longer among the options is still shown, so that nothing is dropped without a word.
 */
function MultiChoice({
  id,
  component,
  where,
  current,
  disabled,
  onChange,
}: {
  id: string;
  component: FieldComponent;
  where: Where;
  current: unknown;
  disabled: boolean;
  onChange: (value: string[]) => void;
}) {
  const { t, i18n } = useTranslation("screens");
  const source = component.choices;
  const from: Where = { ...where, extension: source?.extension ?? where.extension };
  const shared =
    source?.extension === undefined ||
    source.extension === where.extension ||
    where.documents
      .find((one) => one.extension === source.extension)
      ?.declarations.some((one) => one.file === source.document && one.shared);
  const read = useQuery({
    ...documentQuery(from, source?.document ?? ""),
    enabled: source !== undefined && shared === true,
  });
  const found = source && shared ? readAt(read.data?.value, source.path) : undefined;
  const options = (Array.isArray(found) ? found : []).flatMap((element) => {
    const value = source ? readAt(element, source.key) : undefined;
    const title = source ? readAt(element, source.title) : undefined;
    return typeof value === "string" && typeof title === "string" ? [{ value, label: title }] : [];
  });
  const picked = Array.isArray(current)
    ? current.filter((one): one is string => typeof one === "string")
    : [];
  const known = new Set(options.map((one) => one.value));
  // What is saved but gone from the options stays in the field, said as such.
  const all = [
    ...options,
    ...picked.filter((one) => !known.has(one)).map((one) => ({ value: one, label: one })),
  ];
  if (source && shared === false) {
    return <span className="text-xs text-muted-foreground">{t("table.notShared")}</span>;
  }
  return (
    <MultiCombobox
      id={id}
      className="w-72"
      options={all}
      value={picked}
      onValueChange={onChange}
      disabled={disabled}
      searchLabel={sayIn(i18n.language, component.label, where.messages)}
    />
  );
}
