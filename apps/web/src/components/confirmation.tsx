import { Dialog } from "@base-ui/react/dialog";
import {
  CircleAlert,
  GitMerge,
  Info,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { DialogActions } from "#src/components/ui/dialog";
import { InlineCode } from "#src/components/ui/inline-code";
import { cn } from "#src/lib/utils";

// The common base of the dialogs that ask before something is lost or changed: a heading with the
// icon of its risk, what it concerns, then what happens in blocks, each with its own colour. A
// dialog says its consequences by these blocks, never as a wall of sentences (R62).

/** How a block of consequences is drawn: what is lost, what to look at, what is kept, a note. */
export type ConsequenceTone = "lost" | "warning" | "kept" | "note" | "error";

const TONE: Record<
  ConsequenceTone,
  { icon: LucideIcon; frame: string; tint: string; title: string }
> = {
  lost: {
    icon: Trash2,
    frame: "border-status-failed/30 bg-status-failed/10",
    tint: "text-status-failed",
    title: "text-status-failed",
  },
  // Something is wrong and must be put right before going on: the red of a loss, with the circle of an error.
  error: {
    icon: CircleAlert,
    frame: "border-status-failed/30 bg-status-failed/10",
    tint: "text-status-failed",
    title: "text-status-failed",
  },
  warning: {
    icon: TriangleAlert,
    frame: "border-status-waiting/30 bg-status-waiting/10",
    tint: "text-status-waiting",
    title: "text-status-waiting",
  },
  kept: {
    icon: ShieldCheck,
    frame: "border-status-completed/30 bg-status-completed/10",
    tint: "text-status-completed",
    title: "text-status-completed",
  },
  note: {
    icon: Info,
    frame: "border-border bg-muted/40",
    tint: "text-muted-foreground",
    title: "text-muted-foreground",
  },
};

/**
 * The top of a confirmation: the icon of its risk in a tinted disc, its question, and what it
 * concerns (a name, a path) in a chip under it. `step` is the small line above the question of a
 * dialog in several steps.
 */
export function ConfirmHeading({
  title,
  target,
  risk = "lost",
  step,
}: {
  title: ReactNode;
  /** What it is about: a path, a name, a branch. */
  target?: ReactNode;
  risk?: "lost" | "warning" | "merge";
  step?: ReactNode;
}) {
  const tone = TONE[risk === "merge" ? "note" : risk];
  const Icon = { lost: Trash2, warning: TriangleAlert, merge: GitMerge }[risk];
  return (
    <div className="mb-2 flex items-start gap-3">
      <span
        aria-hidden
        className={cn(
          "grid size-10 shrink-0 place-items-center rounded-full border",
          tone.frame,
          tone.tint,
        )}
      >
        <Icon className="size-5" />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        {step !== undefined && (
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {step}
          </p>
        )}
        <Dialog.Title className="text-base leading-snug font-semibold wrap-anywhere">
          {title}
        </Dialog.Title>
        {target !== undefined && (
          <p className="min-w-0 break-all">
            <InlineCode>{target}</InlineCode>
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * One block of consequences: a heading with its icon, then its lines. A block with one line is that
 * line under its heading; with several, a list. `role="alert"` for a block the person must read
 * before going on.
 */
export function Consequence({
  tone,
  title,
  icon,
  alert = false,
  label,
  listLabel,
  children,
}: {
  tone: ConsequenceTone;
  /** Its accessible name as a region, when it has no heading; its lines are then always a list. */
  label?: string;
  /** The accessible name of its list, for a list that is the point of the block. */
  listLabel?: string;
  title?: ReactNode;
  /** Another icon than the tone's. */
  icon?: LucideIcon;
  alert?: boolean;
  /** Its lines: a list of nodes is drawn as a list. */
  children: ReactNode | ReactNode[];
}) {
  const look = TONE[tone];
  const Icon = icon ?? look.icon;
  const lines = Array.isArray(children) ? children : [children];
  return (
    <section
      role={alert ? "alert" : undefined}
      aria-label={label}
      className={cn("flex gap-3 rounded-lg border px-3 py-2.5 text-sm", look.frame)}
    >
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", look.tint)} />
      <div className="flex min-w-0 flex-col gap-1">
        {title !== undefined && <p className={cn("font-medium", look.title)}>{title}</p>}
        {lines.length === 1 && label === undefined && listLabel === undefined ? (
          <div className="wrap-anywhere">{lines[0]}</div>
        ) : (
          <ul
            aria-label={listLabel}
            className="flex list-disc flex-col gap-0.5 pl-4 wrap-anywhere marker:text-muted-foreground"
          >
            {lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** The blocks of consequences of a dialog, one under the other: what describes the dialog. */
export function Consequences({ children }: { children: ReactNode }) {
  return (
    <Dialog.Description render={<div />} className="flex min-h-0 flex-col gap-2.5 overflow-y-auto">
      {children}
    </Dialog.Description>
  );
}

/** The buttons of a confirmation: the way back first (left), the action at the end. */
export function ConfirmActions({ children }: { children: ReactNode }) {
  return (
    <DialogActions className="mt-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
      {children}
    </DialogActions>
  );
}
