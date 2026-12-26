import { Toolbar } from "@base-ui/react/toolbar";
import type { IndexedWorkflow } from "@repo/element-index";
import { useDeferredValue, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation, Trans } from "react-i18next";

import type { LinkTargets } from "#src/components/element-links";
import { Markdown } from "#src/components/markdown";
import {
  LinkMenu,
  MarkButtons,
  useMarkdownMarks,
  WEB,
} from "#src/components/organigram/documentation-bar";
import { useCommit } from "#src/components/organigram/part-settings";
import type { MakeWorkflowEdit } from "#src/components/organigram/workflow-settings";
import { FieldError } from "#src/components/ui/field";
import { SplitPane } from "#src/components/ui/split-pane";
import { WritersOnly } from "#src/components/writers-only";
import { i18n } from "#src/i18n/i18n";
import { fileName } from "#src/lib/editor/files";
import { useHoldUnload } from "#src/lib/editor/hold-unload";
import { announce } from "#src/lib/ui/announce";

// The documentation of a workflow (maquette V2-workflow-reglages, onglet Documentation): its
// description in Markdown, typed beside its preview, written in its `@Workflow({ description })`
// a moment after the typing stops, when the field is left, and when the pane goes. A workflow
// written with `defineWorkflow` takes none: its type has no description. Its links can name the
// workflows, the routes and the events of the project (#src/components/element-links).

/** How long the typing stops before what is typed is written. */
const PAUSE_MS = 800;

/**
 * Whether the documentation of a workflow shows its source and its bar: not for `defineWorkflow`,
 * nor for a description written in code, which it only says.
 */
export const showsSource = (workflow: IndexedWorkflow) =>
  workflow.form !== "define" && workflow.asCode?.description === undefined;

/**
 * The documentation of a workflow: its source with a bar of the marks it knows, and its preview.
 * Read only on a protected branch; said, not shown, when its description is written in code, or
 * when the workflow is written with `defineWorkflow`.
 */
export function WorkflowDocumentation({
  workflow,
  targets,
  locked,
  onEdit,
}: {
  workflow: IndexedWorkflow;
  /** What a link can name in the project. */
  targets: LinkTargets;
  /** Nothing is written here now: the file is read only, or a merge is on its way. */
  locked: boolean;
  onEdit: MakeWorkflowEdit;
}) {
  const { t } = useTranslation("parts");
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const current = workflow.description ?? "";
  // What the code says as the writer writes it: without the line ends and spaces that end it. A
  // field left as the code says it writes nothing, whatever ends it there.
  const said = current.trimEnd();
  const [draft, setDraft] = useState(current);
  // Each key shows in the source at once; the preview follows when it can.
  const preview = useDeferredValue(draft);
  // What the field holds now, even before it is drawn again: a blur right after a link put in by
  // the menu writes the link, not the text before it.
  const latest = useRef(current);
  // What this field's writes sent, in the order sent, as the code reads it back: when the code
  // says one of them, it is this field's own writing coming back, maybe an older one while a newer
  // is on its way, and what is typed stays; those sent before it can no longer come back. Anything
  // else comes from elsewhere (the Code view, a draft given up, a merge) and takes the field. A
  // text queued behind a write on its way, then dropped, was never sent: not here.
  const wrote = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Something typed waits to be written: the pause runs, or the menu « Lien » is open.
  const waits = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const wait = (now: boolean) => {
    waits.current = now;
    setWaiting(now);
  };
  // The menu « Lien » is open: what waits is written with the link it puts in, or once it closes.
  const linking = useRef(false);
  const inCode = workflow.asCode?.description;
  const defined = workflow.form === "define";
  const disabled = locked || !showsSource(workflow);
  const { busy, error, commit } = useCommit<string>({
    current: said,
    disabled,
    // Called as the write goes out: at once, or once the write before it lands.
    onCommit: (description) => {
      wrote.current.push(description.trimEnd());
      return onEdit({ kind: "workflow-description", description });
    },
    onSync: () => {
      // Called in a render, twice in StrictMode: the second call finds what the first kept.
      const at = wrote.current.indexOf(said);
      if (at !== -1) {
        wrote.current = wrote.current.slice(at);
        return;
      }
      clearTimeout(timer.current);
      wrote.current = [];
      wait(false);
      latest.current = current;
      setDraft(current);
    },
  });
  const write = () => {
    clearTimeout(timer.current);
    // Locked (a merge on its way): « Fusionner » left the source first, and what it held is in the
    // merge. What waits all the same (the menu « Lien » open as it locked) is written once the lock
    // lifts.
    if (disabled) return;
    wait(false);
    commit(latest.current, latest.current.trimEnd());
  };
  // The pane goes (another file, Back) with something waiting: written all the same, the edit
  // lands in the draft of the file, and is said; under a merge's lock it cannot be, and its loss
  // is said. The pause writes by it too: by the latest render, in the code as it is then, never by
  // the one where the key was typed, before a lock.
  const flush = useRef(write);
  // The file, to name it once the pane is gone.
  const named = useRef(workflow.path);
  useEffect(() => {
    flush.current = write;
    named.current = workflow.path;
  });
  // Locked (a merge on its way), the pause stops, in the commit that locks: what it would write
  // would go in the code of before the merge. Once the lock lifts, it starts again.
  useLayoutEffect(() => {
    clearTimeout(timer.current);
    if (!disabled && waits.current && !linking.current) {
      timer.current = setTimeout(() => flush.current(), PAUSE_MS);
    }
  }, [disabled]);
  useEffect(
    () => () => {
      if (!waits.current) return;
      flush.current();
      // Still waiting: locked, it could not be written, and no lift comes once the pane is gone.
      if (waits.current) {
        announce(i18n.t("parts:documentation.lost", { file: fileName(named.current) }));
      }
    },
    [],
  );
  // Closing the browser tab while something waits asks first, as the code does.
  useHoldUnload(waiting);
  const change = (text: string) => {
    latest.current = text;
    setDraft(text);
    wait(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush.current(), PAUSE_MS);
  };

  const marks = useMarkdownMarks(area, disabled, change);
  const { insert } = marks;
  const link = (label: string, href: string) => {
    const field = area.current;
    if (!field) return;
    const text = field.value.slice(field.selectionStart, field.selectionEnd) || label;
    // An address of the web is chosen: what is typed next takes its place.
    const address = text.length + 3;
    insert(`[${text}](${href})`, href === WEB ? [address, address + WEB.length] : undefined);
  };
  const linkMenu = (open: boolean, linked: boolean) => {
    linking.current = open;
    if (open) {
      // The pause waits for the link: it is written with it.
      clearTimeout(timer.current);
    } else if (!linked && waits.current) {
      write();
    }
  };

  if (defined) {
    return (
      <p className="px-4 py-3 text-sm text-muted-foreground">
        <Trans
          t={t}
          i18nKey="documentation.notInDefine"
          components={{ code: <code className="font-mono" /> }}
        />
      </p>
    );
  }
  if (inCode !== undefined) {
    return (
      <p className="px-4 py-3 text-sm text-muted-foreground">
        <Trans
          t={t}
          i18nKey="documentation.inCode"
          values={{ code: inCode }}
          components={{ code: <code className="font-mono break-all" /> }}
        />
      </p>
    );
  }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <WritersOnly>
        {/* A press in the bar leaves the focus in the source: what it puts in is written once, with
          what was typed before it. Not in the menu « Lien », in a portal: its search takes the
          mouse, to place the caret or choose the text, and keeps its caret as the focus comes
          back to it from the menu, where the bar would choose all of its text, which the next key
          would replace. */}
        <Toolbar.Root
          ref={bar}
          aria-label={t("documentation.formatting")}
          aria-controls={id}
          disabled={disabled}
          className="flex flex-wrap items-center gap-0.5 border-b px-2 py-1"
          onMouseDown={(event) => {
            if (event.currentTarget.contains(event.target as Node)) event.preventDefault();
          }}
          onFocus={(event) => {
            if (!event.currentTarget.contains(event.target as Node)) event.preventBaseUIHandler();
          }}
          onBlur={(event) => {
            // The field is left through its bar (Maj Tab to the tabs, to « Fusionner », to
            // « Abandonner le brouillon »): what waits is written, as when the source is left, before
            // anything there can read the code. Not back to the source, nor within the bar, nor into
            // the menu « Lien », which writes it once it closes.
            const into = event.relatedTarget;
            if (linking.current || into === area.current) return;
            if (into !== null && event.currentTarget.contains(into)) return;
            if (waits.current) write();
          }}
        >
          <MarkButtons
            {...marks}
            link={<LinkMenu targets={targets} field={area} onLink={link} onOpenChange={linkMenu} />}
          />
          {/* Not a live region: the header of the pane says the draft saved, and an error is said
            under the source. */}
          <span className="ml-auto px-2 text-xs text-muted-foreground">
            {busy ? t("documentation.writing") : "Markdown"}
          </span>
        </Toolbar.Root>
      </WritersOnly>
      <SplitPane
        id="documentation"
        label={t("documentation.previewWidth")}
        start={
          <div className="flex min-h-0 min-w-0 flex-1 flex-col has-[textarea:focus-visible]:inset-ring-2 has-[textarea:focus-visible]:inset-ring-ring">
            <label
              htmlFor={id}
              className="px-4 pt-3 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase"
            >
              {t("documentation.source")}
            </label>
            <textarea
              ref={area}
              id={id}
              value={draft}
              readOnly={disabled}
              spellCheck
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              placeholder={disabled ? undefined : t("documentation.example")}
              className="min-h-0 flex-1 resize-none bg-transparent px-4 py-2 font-mono text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
              onChange={(event) => change(event.target.value)}
              onBlur={(event) => {
                // Into its bar or its menu of links: what they put in is written with what waits.
                const into = event.relatedTarget;
                if (linking.current || (into !== null && bar.current?.contains(into))) return;
                write();
              }}
            />
            <FieldError id={`${id}-error`} className="px-4 pb-2 text-xs">
              {error}
            </FieldError>
          </div>
        }
        // A stop of the keyboard, which scrolls a long documentation: what it shows holds none.
        end={
          <div
            role="region"
            aria-labelledby={`${id}-preview`}
            tabIndex={0}
            className="flex min-h-0 flex-1 flex-col overflow-auto outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
            data-scroll=""
          >
            <h2
              id={`${id}-preview`}
              className="px-4 pt-3 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase"
            >
              {t("documentation.preview")}
            </h2>
            <div className="px-4 py-2">
              {preview.trim() === "" ? (
                <p className="text-sm text-muted-foreground">{t("documentation.none")}</p>
              ) : (
                // Its headings come under « Aperçu ».
                <Markdown source={preview} level={3} />
              )}
            </div>
          </div>
        }
      />
    </div>
  );
}
