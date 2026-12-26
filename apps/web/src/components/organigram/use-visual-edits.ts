import {
  applyChanges,
  type Edit,
  type EditResult,
  editWorkflow,
  isControllerEdit,
  ENGINE_INDEX_PATH,
  freeNamed,
  type KnownElement,
  namesMissingFromEngine,
  type NewPart,
  type OutlineNode,
  type PartPlace,
  readFile,
  type TextChange,
  walkOutline,
} from "@repo/element-index";
import { Trash2, Undo2 } from "lucide-react";
import {
  createElement,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { formatRepositoryFile } from "#src/api/generated/api";
import type { FileEditorHandle } from "#src/components/file-editor";
import { readShown } from "#src/components/new-element";
import {
  atPlace,
  describe,
  findChosen,
  nodeId,
  partAt,
  type PartRef,
  refOf,
  unkeyed,
} from "#src/components/organigram/outline-words";
import { type MakeEdit, writeFailed } from "#src/components/organigram/part-settings";
import { forgetPickedImports, withPickedImports } from "#src/components/organigram/picked-imports";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { i18n } from "#src/i18n/i18n";
import { answeredProblem } from "#src/lib/api-error";
import { fileName } from "#src/lib/editor/files";
import { hideToast, showToast } from "#src/lib/toasts";
import { announce } from "#src/lib/ui/announce";

// The visual edits of a workflow (ADR 0019, revised 2026-11-25): the part whose drawer is open,
// the part being added, and the edits themselves, one at a time, each carried over those that
// landed since its part was read.

/** Where an offset of the text before an edit is in the text after; undefined: it went. */
export type OffsetMap = (offset: number) => number | undefined;

/**
 * Through the writer's changes, which do not overlap: an offset in a replaced range went with it,
 * one where something is inserted moves after what is inserted.
 */
export function throughChanges(changes: readonly TextChange[]): OffsetMap {
  return (offset) => {
    let delta = 0;
    for (const change of changes) {
      if (change.to <= offset) delta += change.insert.length - (change.to - change.from);
      else if (change.from <= offset) return undefined;
    }
    return offset + delta;
  };
}

/**
 * Through a change known only by its two texts (the formatter's): what they share at the start
 * stays, what they share at the end moves by the difference, what is between went.
 */
export function throughText(before: string, after: string): OffsetMap {
  if (before === after) return (offset) => offset;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    start += 1;
  }
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1;
  }
  const endInBefore = before.length - end;
  const delta = after.length - before.length;
  return (offset) => (offset < start ? offset : offset >= endInBefore ? offset + delta : undefined);
}

/** The outline of the workflow of a text, as the pane reads it. */
function outlineOf(path: string, text: string): OutlineNode[] | undefined {
  const workflow = readFile(path, text).elements.find((element) => element.kind === "workflow");
  return workflow?.kind === "workflow" ? workflow.outline : undefined;
}

/**
 * Through the formatter's change: as `throughText`, and where that loses an offset, the part that
 * starts there is found again by its ref in the formatted text. The formatter changes no part, so
 * each keeps its place in the outline; an offset where no part starts went.
 */
export function throughFormat(path: string, before: string, after: string): OffsetMap {
  const byText = throughText(before, after);
  // Read only when an offset is lost: most formats change nothing around the parts.
  let outlines: { before?: OutlineNode[]; after?: OutlineNode[] } | undefined;
  return (offset) => {
    const moved = byText(offset);
    if (moved !== undefined) return moved;
    outlines ??= { before: outlineOf(path, before), after: outlineOf(path, after) };
    const was = outlines.before;
    const part = was && partAt(was, offset);
    if (!part || !outlines.after) return undefined;
    return atPlace(outlines.after, refOf(was, part))?.at.from;
  };
}

/**
 * The part an insertion added, in the outline of the text it left: the one that no part of the
 * text before it became, known by its key, or by where it starts once moved (`map`).
 */
export function insertedPart(
  path: string,
  before: string,
  after: string,
  map: OffsetMap,
): OutlineNode | undefined {
  const was = outlineOf(path, before);
  const now = outlineOf(path, after);
  if (!was || !now) return undefined;
  const known = new Set<string>();
  walkOutline(was, (node) => {
    known.add("fullKey" in node ? node.fullKey : `${node.kind}@${map(node.at.from)}`);
  });
  let found: OutlineNode | undefined;
  walkOutline(now, (node) => {
    if (!found && !known.has(nodeId(node))) found = node;
  });
  return found;
}

/** The code a new part writes, its imports aside: its statement, then its method, unindented. */
function writtenCode(text: string, changes: readonly TextChange[]) {
  const imports = [...text.matchAll(/^import\b[^;]*;/gm)].at(-1);
  const end = imports ? imports.index + imports[0].length : 0;
  return changes
    .filter((change) => change.from > end)
    .map((change) => {
      const lines = change.insert.split("\n").filter((line) => line.trim() !== "");
      const indent = Math.min(...lines.map((line) => line.length - line.trimStart().length));
      return lines.map((line) => line.slice(indent)).join("\n");
    })
    .filter(Boolean)
    .join("\n\n");
}

/** What adding a part would write where the menu adds: the part named, its row, its code. */
export type AddPreview =
  | {
      part: NewPart;
      /** The part as the pile will show it, and those around it in its block. */
      node: OutlineNode | undefined;
      before: OutlineNode | undefined;
      next: OutlineNode | undefined;
      code: string;
    }
  | { refused: string };

/**
 * The parts on either side of a part in its block of the outline, known by its id: the outline may
 * be another reading of the same text.
 */
function besideOf(outline: OutlineNode[], target: OutlineNode) {
  const id = nodeId(target);
  let beside: { before: OutlineNode | undefined; next: OutlineNode | undefined } | undefined;
  const visit = (nodes: OutlineNode[]) => {
    const index = nodes.findIndex((node) => nodeId(node) === id);
    if (index >= 0) beside = { before: nodes[index - 1], next: nodes[index + 1] };
  };
  visit(outline);
  walkOutline(outline, (node) => {
    if (beside) return;
    switch (node.kind) {
      case "step":
        visit(node.undo);
        break;
      case "try":
        for (const nodes of [node.try, node.catch, node.finally]) visit(nodes);
        break;
      case "if":
        for (const nodes of [node.whenTrue, node.whenFalse]) visit(nodes);
        break;
      case "switch":
        for (const one of node.cases) visit(one.body);
        break;
      case "for":
      case "group":
      case "transaction":
        visit(node.body);
        break;
      default:
        break;
    }
  });
  return beside ?? { before: undefined, next: undefined };
}

/** An edit that landed: the text it was made in, the text it left, and how offsets moved. */
export interface Landed {
  base: string;
  next: string;
  map: OffsetMap;
}

/**
 * How the offsets of a text an edit was read in move to the text the editor has now, through the
 * edits that landed since; undefined when something else changed it (typing, a reading).
 */
export function carry(
  landed: readonly Landed[],
  readIn: string,
  now: string,
): OffsetMap | undefined {
  if (readIn === now) return (offset) => offset;
  const from = landed.findLastIndex((step) => step.base === readIn);
  if (from < 0) return undefined;
  const chain = landed.slice(from);
  if (chain.some((step, index) => index > 0 && step.base !== chain[index - 1]?.next)) {
    return undefined;
  }
  if (chain.at(-1)?.next !== now) return undefined;
  return (offset) =>
    chain.reduce<number | undefined>(
      (moved, step) => (moved === undefined ? undefined : step.map(moved)),
      offset,
    );
}

/** A place whose offset is moved; undefined when the part it names went. */
function movePlace(place: PartPlace, map: OffsetMap): PartPlace | undefined {
  if ("after" in place) {
    const after = map(place.after);
    return after === undefined ? undefined : { ...place, after };
  }
  if ("first" in place && typeof place.first === "number") {
    const first = map(place.first);
    return first === undefined ? undefined : { ...place, first };
  }
  return place;
}

/** An edit whose offsets are moved; undefined when its part went. */
export function moveEdit(edit: Edit, map: OffsetMap): Edit | undefined {
  // A workflow is named by its place among those of its file, which an edit does not move; so are
  // the schema a field is added to, the table a column is added to, and a column constrained (by
  // its table and its name).
  if (
    "workflow" in edit ||
    // A route of a controller is named by its method and its path.
    isControllerEdit(edit) ||
    edit.kind === "field-add" ||
    edit.kind === "column-add" ||
    edit.kind === "column-constraints" ||
    edit.kind === "column-unique" ||
    edit.kind === "column-private" ||
    edit.kind === "column-default" ||
    edit.kind === "index-add" ||
    edit.kind === "index-remove" ||
    edit.kind === "check-add" ||
    edit.kind === "check-remove" ||
    edit.kind === "documentation" ||
    edit.kind === "column-type"
  ) {
    return edit;
  }
  // A rule added to a field moves with it; one on all the fields of a schema is named as one is.
  if (edit.kind === "rule-add") {
    if (!("at" in edit.on)) return edit;
    const at = map(edit.on.at);
    return at === undefined ? undefined : { ...edit, on: { ...edit.on, at } };
  }
  if (edit.kind === "move" || edit.kind === "wrap") {
    const at = map(edit.at);
    const last = edit.last === undefined ? undefined : map(edit.last);
    if (at === undefined || (edit.last !== undefined && last === undefined)) return undefined;
    const range = { at, ...(last === undefined ? {} : { last }) };
    if (edit.kind === "wrap") return { ...edit, ...range };
    const place = movePlace(edit.place, map);
    return place && { ...edit, ...range, place };
  }
  if (edit.kind !== "insert") {
    const at = map(edit.at);
    return at === undefined ? undefined : { ...edit, at };
  }
  const place = movePlace(edit.place, map);
  return place && { ...edit, place };
}

/** Whether two refs name the same part of the same reading. */
const samePart = (one: PartRef, other: PartRef) =>
  one.id === other.id && one.path.join() === other.path.join();

/**
 * Where the menu adds a part: next to a part, found again when it is sent, or at the end; and what
 * opened it, which it shows under.
 */
interface Adding {
  where: string;
  anchor?: PartRef;
  place: (node: OutlineNode | undefined) => PartPlace;
  opener?: HTMLElement | undefined;
}

/**
 * What a preview or a check knows of the branch: its tables, for their secret columns (#1622). Not
 * its events, which would make the edit declare them in the decorator, as only a written edit does.
 */
const tablesOnly = (elements: readonly KnownElement[] | undefined) =>
  (elements ?? NO_ELEMENTS).filter((element) => element.kind === "table");

/** No elements known: the events of a step are not declared in its decorator. */
const NO_ELEMENTS: readonly KnownElement[] = [];

/**
 * The visual edits of the workflow a pane shows: the part chosen (its `serial` changes only when
 * another is chosen, so its drawer starts afresh), the part being added, and `edit`, which writes
 * one edit at a time in the editor, as typing would. An edit that lands once the pane is gone (the
 * file or the branch changed) is saved in its draft, and said; one that fails then is said too.
 */
export function useVisualEdits({
  projectId,
  branch,
  path,
  outline,
  editor,
  readOnly,
  locked,
  saveDetached,
  elements,
}: {
  projectId: string;
  branch: string;
  path: string;
  /** The outline as last read, and the text it was read in. */
  outline: { text: string; nodes: OutlineNode[] } | undefined;
  editor: RefObject<FileEditorHandle | null>;
  /** Why the file is read only here; nothing is written then. */
  readOnly: string | undefined;
  /** A merge on its way: nothing is written until it ends, the views kept as they are. */
  locked: boolean;
  /** Saves a text as the draft of the file once the pane is gone. */
  saveDetached: (text: string) => void;
  /**
   * The elements of the branch, drafts included: they name the events a step emits or waits for,
   * which the edit declares in the workflow's decorator (`emits`, `waits`).
   */
  elements?: readonly KnownElement[] | undefined;
}) {
  const { t } = useTranslation("parts");
  // `awaiting`: a part just added, chosen in the text its edit left, found once that is read.
  const [chosenRef, setChosenRef] = useState<PartRef & { serial: number; awaiting?: string }>();
  const serial = useRef(0);
  // The notice of a part just removed goes with the pane: its « Annuler » writes in this editor.
  const removedToast = `removed:${path}`;
  useEffect(() => () => hideToast(removedToast), [removedToast]);
  // The text an edit renamed a part in: the chosen part is then found by its place once.
  const [renamedIn, setRenamedIn] = useState<string>();
  const [adding, setAdding] = useState<Adding>();
  const nodes = outline?.nodes;
  const awaited = chosenRef?.awaiting !== undefined && outline?.text !== chosenRef.awaiting;
  const chosen =
    nodes && chosenRef && !awaited
      ? findChosen(nodes, chosenRef, unkeyed(chosenRef) || outline?.text === renamedIn)
      : undefined;
  // Each reading: the chosen part as it is known now, or none when it is gone.
  if (nodes && chosenRef && !awaited) {
    if (!chosen) setChosenRef(undefined);
    else {
      const now = refOf(nodes, chosen);
      if (!samePart(now, chosenRef) || chosenRef.awaiting !== undefined) {
        setChosenRef({ ...now, serial: chosenRef.serial });
        // The dialog opened from its drawer adds next to it: a rename its click left lands after.
        if (adding?.anchor && samePart(adding.anchor, chosenRef)) {
          setAdding({ ...adding, anchor: now });
        }
      }
    }
  }
  // What the formatter said of the last edit, written as the writer wrote it.
  const [notice, setNotice] = useState<string>();

  // The action of the chosen step chosen from its row (P11), by its place among its rows.
  const [action, setAction] = useState<number>();

  const pick = (node: OutlineNode | undefined) => {
    setNotice(undefined);
    setAction(undefined);
    serial.current += 1;
    setChosenRef(node && nodes ? { ...refOf(nodes, node), serial: serial.current } : undefined);
  };
  /**
   * Chooses a part, or takes it off when it is chosen; an action of a step chosen from its row opens
   * the step's drawer on it, which stays as it is for another of its actions. The step's own row,
   * an action of it chosen, chooses the step alone.
   */
  const choose = (node: OutlineNode, row?: number) => {
    const same = chosen !== undefined && nodeId(chosen) === nodeId(node);
    if (row === undefined) {
      if (same && action !== undefined) setAction(undefined);
      else pick(same ? undefined : node);
    } else if (same && action === row) pick(undefined);
    else {
      if (!same) pick(node);
      setAction(row);
    }
  };
  const close = () => pick(undefined);
  /**
   * Opens the drawer of a part, chosen or not, drawn afresh (the menu of a right click); the serial
   * its drawer is drawn under.
   */
  const open = (node: OutlineNode) => {
    pick(node);
    return serial.current;
  };

  const [addOpen, setAddOpen] = useState(false);
  const startAdding = (next: Adding) => {
    setAdding(next);
    setAddOpen(true);
  };
  const add = (
    node: OutlineNode,
    place: (node: OutlineNode) => PartPlace,
    where: string,
    opener?: HTMLElement,
  ) => {
    if (!nodes) return;
    startAdding({
      where,
      anchor: refOf(nodes, node),
      place: (found) => place(found ?? node),
      opener,
    });
  };
  // First in `run`, or last, before what ends it: no part to find again.
  const addInRun =
    readOnly === undefined
      ? (place: "first" | "last", where: string, opener?: HTMLElement) =>
          startAdding({
            where,
            place: () => (place === "first" ? { first: "run" } : { last: "run" }),
            opener,
          })
      : undefined;
  const stopAdding = () => setAddOpen(false);
  /** Opens the menu again where it adds: back from the dialog that created what it needed. */
  const reopenAdding = () => {
    if (adding) setAddOpen(true);
  };

  // One edit at a time; each runs once the one before it has landed.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const landed = useRef<Landed[]>([]);
  // The text saved as the draft once the pane is gone: the edits after it start from it.
  const detached = useRef<string | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const latest = useRef({ saveDetached, elements });
  useEffect(() => {
    latest.current = { saveDetached, elements };
  });
  // The lock as it is when an edit is asked: a late write (a pause, a queued commit) holds the
  // `edit` of an older render. Set in the commit that locks, before the merge reads what waits.
  const lockedNow = useRef(locked);
  useLayoutEffect(() => {
    lockedNow.current = locked;
  });
  const [inFlight, setInFlight] = useState(0);

  /** Why the engine of the project cannot take what an edit imports; undefined when it can. */
  const engineLacks = async (before: string, after: string) => {
    // Most edits import nothing new: no read for those.
    if (namesMissingFromEngine(before, after, "").length === 0) return undefined;
    let engine: Awaited<ReturnType<typeof readShown>>;
    try {
      engine = await readShown(projectId, branch, ENGINE_INDEX_PATH);
    } catch (error) {
      console.error(error);
      return repositoryRefusal(error);
    }
    // No engine file to read: the project has none to import from, the type check says it.
    if (!engine) return undefined;
    const names = namesMissingFromEngine(before, after, engine.text);
    return names.length === 0
      ? undefined
      : i18n.t("parts:edits.engineOld", { names: names.join(", ") });
  };

  const writeEdit = async (
    asked: Edit,
    readIn: string | undefined,
  ): Promise<string | undefined> => {
    const handle = editor.current;
    if (!handle || readIn === undefined) return i18n.t("parts:edits.notRead");
    const text = detached.current ?? handle.text();
    const map = carry(landed.current, readIn, text);
    if (!map) return i18n.t("parts:edits.stillChanging");
    const edit = withPickedImports(moveEdit(asked, map));
    if (!edit) return i18n.t("parts:edits.gone");
    // A route is guarded by the columns of the tables the index knows: without the index, no edit.
    if (path.endsWith(".controller.ts") && latest.current.elements === undefined) {
      return i18n.t("parts:edits.notRead");
    }
    let result: EditResult;
    try {
      // A new part takes the name of its kind, numbered when the code already has it.
      const named =
        edit.kind === "insert"
          ? { ...edit, part: freeNamed(path, text, edit.place, edit.part) }
          : edit;
      result = editWorkflow(path, text, named, latest.current.elements ?? NO_ELEMENTS);
    } catch (error) {
      console.error(error);
      return writeFailed();
    }
    if ("refused" in result) return result.refused;
    const { changes } = result;
    const written = applyChanges(text, changes);
    // A project made before the engine had a name (`lock`, `transaction`) would fail its type
    // check on the import: the edit is not written, and the update of the code of the tool said.
    const absent = await engineLacks(text, written);
    if (absent) return absent;
    let next = written;
    let unformatted: string | undefined;
    try {
      next = (await formatRepositoryFile(projectId, { branch, path, content: written })).content;
    } catch (error) {
      // A file the formatter cannot read: the writer's code parses, so it did not before the edit
      // (an error of its own, the settings of the branch). Written as it is, and said. With no
      // formatter to be had, it is written as it is, which the code reads alike.
      const problem = answeredProblem(error);
      if (problem === "unformatted" || problem === "too_nested") {
        unformatted = repositoryRefusal(error);
      }
    }
    if ((detached.current ?? handle.text()) !== text) return i18n.t("parts:edits.changedMeanwhile");
    const byWriter = throughChanges(changes);
    const byFormatter = throughFormat(path, written, next);
    const moves: OffsetMap = (offset) => {
      const moved = byWriter(offset);
      return moved === undefined ? undefined : byFormatter(moved);
    };
    landed.current = [...landed.current.slice(-7), { base: text, next, map: moves }];
    if (!mounted.current) {
      detached.current = next;
      latest.current.saveDetached(next);
      announce(t("edits.saved", { file: fileName(path) }));
      return undefined;
    }
    if (edit.kind === "rename") setRenamedIn(next);
    setNotice(
      unformatted === undefined ? undefined : t("edits.unformatted", { reason: unformatted }),
    );
    handle.replace(next);
    // The part added is chosen: its drawer opens on what is left to set, once its text is read.
    const added = edit.kind === "insert" && insertedPart(path, text, next, moves);
    const after = added && outlineOf(path, next);
    if (added && after) {
      serial.current += 1;
      setChosenRef({ ...refOf(after, added), serial: serial.current, awaiting: next });
    }
    return undefined;
  };

  /** One write takes the imports picked before it, and only that one. */
  const write = async (asked: Edit, readIn: string | undefined) => {
    try {
      return await writeEdit(asked, readIn);
    } finally {
      forgetPickedImports();
    }
  };

  /**
   * Says a part went, with « Annuler » for as long as the notice stays (G31): no question before,
   * and the whole text of before comes back, its method and its imports with it.
   */
  const sayRemoved = (node: OutlineNode, { base, next }: Landed) => {
    const { title } = describe(node);
    const close = () => hideToast(removedToast);
    showToast(removedToast, {
      text: t(node.kind === "step" ? "removed.step" : "removed.part", { name: title }),
      emphasis: title,
      icon: createElement(Trash2, { "aria-hidden": true, className: "size-4 flex-none" }),
      closeLabel: t("removed.close"),
      onClose: close,
      action: {
        label: t("removed.undo"),
        icon: createElement(Undo2, { "aria-hidden": true }),
        onClick: () => {
          const handle = editor.current;
          // What was written since would go with it: the code view takes it back step by step.
          if (!handle || lockedNow.current || handle.text() !== next) {
            showToast(removedToast, {
              text: t("removed.tooLate"),
              tone: "error",
              closeLabel: t("removed.close"),
              onClose: close,
            });
            return;
          }
          handle.replace(base);
          close();
        },
      },
    });
  };

  const edit: MakeEdit = (asked) => {
    const reason = readOnly ?? (lockedNow.current ? t("edits.merging") : undefined);
    if (reason !== undefined) return Promise.resolve(i18n.t("parts:drawer.readOnly", { reason }));
    // The text its offsets were read in: that of the outline of this render, as its drawer's.
    const readIn = outline?.text;
    const shownSerial = chosenRef?.serial;
    setInFlight((count) => count + 1);
    const run = chain.current.then(() => write(asked, readIn));
    chain.current = run.catch(() => undefined);
    // Once the pane is gone, no field is there to say why: said as a landed edit is.
    const failed = (why: string) => {
      if (!mounted.current) {
        announce(t("edits.failed", { file: fileName(path), reason: why }));
      }
      return why;
    };
    return run
      .then(
        (why) => {
          if (why !== undefined) return failed(why);
          // A part removed: its drawer closes, unless another was chosen meanwhile.
          if (asked.kind === "remove") {
            const removed = outline && partAt(outline.nodes, asked.at);
            const step = landed.current.at(-1);
            if (removed && step && mounted.current) sayRemoved(removed, step);
            setChosenRef((now) => (now?.serial === shownSerial ? undefined : now));
          }
          return why;
        },
        (error: unknown) => {
          console.error(error);
          return failed(writeFailed());
        },
      )
      .finally(() => setInFlight((count) => count - 1));
  };

  /** Removes a part with no drawer open to say why it could not be. */
  const remove = async (node: OutlineNode) => {
    const why = await edit({ kind: "remove", at: node.at.from });
    if (why === undefined) return;
    showToast(removedToast, {
      text: why,
      tone: "error",
      closeLabel: t("removed.close"),
      onClose: () => hideToast(removedToast),
    });
  };

  const text = outline?.text;
  /** What an edit would do in the text of the latest reading, nothing written: why not, else. */
  const check = (asked: Edit): "same" | "moves" | { refused: string } => {
    if (text === undefined) return { refused: i18n.t("parts:edits.notRead") };
    const result = editWorkflow(path, text, asked, tablesOnly(latest.current.elements));
    if ("refused" in result) return result;
    return result.changes.length === 0 ? "same" : "moves";
  };

  /** What adding a part where the menu adds would write, in the text of the latest reading. */
  const previewAdd = useCallback(
    (part: NewPart): AddPreview => {
      if (!adding || !nodes || text === undefined)
        return { refused: i18n.t("parts:edits.notRead") };
      const anchor = adding.anchor && findChosen(nodes, adding.anchor);
      if (adding.anchor && !anchor) return { refused: i18n.t("parts:edits.gone") };
      const place = adding.place(anchor);
      const named = freeNamed(path, text, place, part);
      const result = editWorkflow(
        path,
        text,
        { kind: "insert", place, part: named },
        tablesOnly(latest.current.elements),
      );
      if ("refused" in result) return result;
      const after = applyChanges(text, result.changes);
      const node = insertedPart(path, text, after, throughChanges(result.changes));
      const outlineAfter = node && outlineOf(path, after);
      return {
        part: named,
        node,
        ...(node && outlineAfter
          ? besideOf(outlineAfter, node)
          : { before: undefined, next: undefined }),
        code: writtenCode(text, result.changes),
      };
    },
    [adding, nodes, text, path],
  );

  /** Adds the part where the menu was opened for, found again in the latest reading. */
  const submitAdd = (part: NewPart): Promise<string | undefined> => {
    if (!adding || !nodes) return Promise.resolve(i18n.t("parts:edits.notRead"));
    const anchor = adding.anchor && findChosen(nodes, adding.anchor);
    if (adding.anchor && !anchor) return Promise.resolve(i18n.t("parts:edits.gone"));
    return edit({ kind: "insert", place: adding.place(anchor), part });
  };

  return {
    chosen,
    /** Changes only when another part is chosen: its drawer is drawn afresh. */
    serial: chosenRef?.serial,
    /** The action of the chosen step chosen from its row, by its place among its rows. */
    action: chosen ? action : undefined,
    choose,
    open,
    close,
    edit,
    remove,
    check,
    /** An edit is on its way. */
    editing: inFlight > 0,
    /**
     * Once the edits asked so far have landed, or failed, and those the fields queued behind them:
     * a field gives what it held behind an edit on its way once that edit lands.
     */
    settled: async () => {
      for (let last: Promise<unknown> | undefined; last !== chain.current;) {
        last = chain.current;
        await last;
        // A field gives what it held in the microtasks after the edit before it lands.
        await new Promise((resolve) => setTimeout(resolve));
      }
    },
    /** What the formatter said of the last edit, written without it. */
    notice,
    /** Where the menu adds a part, and what opened it, kept while it closes. */
    adding: adding && { where: adding.where, open: addOpen, opener: adding.opener },
    add,
    addInRun,
    stopAdding,
    reopenAdding,
    submitAdd,
    previewAdd,
  };
}
