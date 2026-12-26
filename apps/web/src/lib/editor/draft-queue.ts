// The writes of a file's draft, one after the other: a text typed while a save is on its way
// waits for it, and only the latest text waiting is sent. A discard goes the same way, never
// before a save sent earlier, which would bring the draft back once the discard is done. A save
// the tool did not answer is tried again by itself, until it lands or a later write replaces it.

import { statusOf, answeredProblem } from "#src/lib/api-error";

/**
 * Where the writes of a file's draft stand, as the editor says it. A save the tool did not answer
 * is tried again at `retryAt` (a time of `Date.now()`); one it refused is not.
 */
type DraftSaveState =
  | { state: "idle" | "saving" | "saved" }
  | { state: "failed"; error: unknown; retryAt?: number };

/** A write of the draft: a save of a text, or the draft given up. */
type Job = () => Promise<unknown>;

interface Waiting {
  job: Job;
  /** The text a save writes, when it is a text: shown again by a pane that opens the file. */
  text?: string | undefined;
  kind: "save" | "discard" | "merge";
  /** The save a merge makes first: the text waiting, or one that waits to be tried again. */
  before?: Job | undefined;
  /** Told once the job ran (true), or once a later one took its place before it ran (false). */
  settle?: (ran: boolean) => void;
  fail?: (error: unknown) => void;
}

const IDLE: DraftSaveState = { state: "idle" };
const SAVING: DraftSaveState = { state: "saving" };
const SAVED: DraftSaveState = { state: "saved" };

/**
 * How long a save the tool did not answer waits before it is tried again, after each try that
 * failed: then every 30 s, with no limit (F-editeur-etats). The text stays in the page meanwhile.
 */
const RETRY_DELAYS_MS = [2000, 5000, 10_000, 30_000];

/**
 * The tool did not answer, as opposed to refusing: no response at all, a gateway with nothing
 * behind it, or the execution server down. Trying again may work; a refusal would only repeat.
 */
function unanswered(error: unknown) {
  const status = statusOf(error);
  if (status === undefined) return true;
  return [502, 503, 504].includes(status) || answeredProblem(error) === "executor_unavailable";
}

/**
 * The queue of a file's draft: one write at a time, the latest waiting in place of the others.
 * Its state says « saving » until it drains, then how the last write went.
 */
class DraftQueue {
  private waiting: Waiting | undefined;
  private running = false;
  private state: DraftSaveState = IDLE;
  private locked = false;
  /** The save that failed unanswered, and the timer that tries it again. */
  private retry:
    | { job: Job; text: string | undefined; timer: ReturnType<typeof setTimeout> }
    | undefined;
  /** The text of the save on its way, if it is a text. */
  private sending: string | undefined;
  /** The tries that failed unanswered since the last save that landed. */
  private failures = 0;
  private readonly listeners = new Set<() => void>();
  private readonly drained: (() => void)[] = [];

  /**
   * The draft the text of this page was typed over, by the `updatedAt` the tool gave it; null: no
   * draft, the file as the branch has it; undefined: not known, and a save then wins whatever is
   * there. A save says it, and is refused when another tab, or someone else, saved the draft
   * since (test of 2026-12-13). Kept with the queue, not the pane: a save still on its way when
   * the file is opened again moves it on.
   */
  private based: string | null | undefined = undefined;

  /** The draft the text of this page was typed over: see `based`. */
  readonly basedOn = () => this.based;

  /**
   * The text of the draft it was typed over (ADR 0034): a save says it, for the server to merge it
   * with the draft saved since, as git does, in place of refusing the save. Undefined: not known.
   */
  private ancestor: string | undefined = undefined;

  readonly ancestorText = () => this.ancestor;

  /**
   * The text of this page is now typed over this draft: one it saved, or one it shows, with its
   * text when it has one.
   */
  moveOn(draft: string | null, text?: string) {
    this.based = draft;
    this.ancestor = text;
  }

  /** Whether a save waits behind the one on its way. */
  readonly hasWaiting = () => this.waiting !== undefined;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      // Drained, and nobody shows it: the file opened again starts afresh. A merge on its way
      // keeps its lock: the file opened again takes no edit either. A save to try again goes on
      // being tried, and the file opened again says it.
      if (this.listeners.size === 0 && !this.running && this.retry === undefined) {
        this.state = IDLE;
      }
    };
  };

  readonly read = () => this.state;

  /**
   * Resolves once no write is on its way nor waits, whichever way they went: a writer that reads
   * the draft then, to change it elsewhere than in its pane (a new element listed in its module),
   * reads the latest text, not one a save would then write over.
   */
  idle() {
    if (!this.running && this.waiting === undefined) return Promise.resolve();
    return new Promise<void>((resolve) => this.drained.push(resolve));
  }

  /**
   * A save failed unanswered and waits to be tried again: the server's draft lacks its text, and
   * whoever writes the draft elsewhere would have that save write over it once it lands.
   */
  readonly unsaved = () => this.retry !== undefined;

  /**
   * Whether a write is on its way, waits, or waits to be tried again: what closing the page would
   * lose, whether a pane still shows the file or not.
   */
  readonly busy = () => this.running || this.waiting !== undefined || this.retry !== undefined;

  /**
   * The latest text not yet in the server's draft: the one waiting, the one on its way, or the one
   * to try again. A pane that opens the file again starts from it: from the server's draft, the
   * next keystroke would save a text without it.
   */
  readonly unsavedText = () =>
    this.waiting?.kind === "save" && this.waiting.text !== undefined
      ? this.waiting.text
      : (this.sending ?? this.retry?.text);

  /** Tries at once the save that waits to be tried again, if there is one. */
  retryNow() {
    const retry = this.retry;
    if (retry === undefined) return;
    this.push({ job: retry.job, text: retry.text, kind: "save" });
  }

  /** A merge is on its way: no pane of the file takes an edit, the one that merges or another. */
  readonly merging = () => this.locked;

  /**
   * Locks the draft for a merge, or frees it: whoever merges locks it before it reads what waits,
   * and frees it once the merged draft is in the cache, whether its pane is still there or not.
   */
  lock(on: boolean) {
    if (this.locked === on) return;
    this.locked = on;
    for (const listener of this.listeners) listener();
  }

  /**
   * Saves the latest text with `job`, after the write on its way, in place of the text waiting;
   * `text` is that text, when the save writes one.
   */
  save(job: Job, text?: string) {
    this.push({ job, text, kind: "save" });
  }

  /**
   * Gives the draft up with `job`: the text waiting is dropped, and the discard goes after the
   * write on its way. True once it ran, false when a later save took its place; rejects with its
   * error.
   */
  giveUp(job: Job) {
    return new Promise<boolean>((settle, fail) => {
      this.push({ job, kind: "discard", settle, fail });
    });
  }

  /**
   * Merges the draft with `job`, after the write on its way and the save waiting, or the one to
   * try again, which goes first: the server merges a draft that holds it. A save pushed while the
   * server merges runs after the merge, and would undo it: whoever merges holds the `lock`
   * meanwhile, and no pane of the file takes an edit, the one that asked or one opened again. True
   * once it ran, false when a later write took its place; rejects with its error, or with that of
   * the save before it when it fails: the server would merge a draft without the text it held.
   */
  merge(job: Job) {
    const before = this.waiting?.kind === "save" ? this.waiting.job : this.retry?.job;
    return new Promise<boolean>((settle, fail) => {
      this.push({ job, kind: "merge", before, settle, fail });
    });
  }

  /**
   * Moves the draft to another path with `job` (F-deplacer), in the order of a merge: the write on
   * its way and the text waiting go first, and the move carries them; when that save fails, the
   * move is refused with its error, as it would leave the text behind.
   */
  move(job: Job) {
    return this.merge(job);
  }

  private push(next: Waiting) {
    // The save to try again: a later save carries the whole text, a discard drops it, and a merge
    // makes it first.
    if (this.retry !== undefined) {
      clearTimeout(this.retry.timer);
      this.retry = undefined;
    }
    this.waiting?.settle?.(false);
    this.waiting = next;
    this.set(SAVING);
    if (!this.running) void this.drain();
  }

  private async drain() {
    this.running = true;
    let outcome = IDLE;
    /** The save that failed last, to try again if the tool did not answer it. */
    let failedSave: { job: Job; text: string | undefined } | undefined;
    while (this.waiting !== undefined) {
      const { job, text, kind, before, settle, fail } = this.waiting;
      this.waiting = undefined;
      this.sending = kind === "save" ? text : undefined;
      // A merge after a save that failed would drop the text it held: refused with its error.
      if (kind === "merge" && outcome.state === "failed") {
        fail?.(outcome.error);
        continue;
      }
      let saving = kind === "save" ? job : before;
      try {
        if (before !== undefined) {
          await before();
          this.failures = 0;
        }
        saving = kind === "save" ? job : undefined;
        await job();
        if (kind === "save") this.failures = 0;
        // A draft given up is no draft saved: nothing to say of it.
        outcome = kind === "save" ? SAVED : IDLE;
        failedSave = undefined;
        settle?.(true);
      } catch (error) {
        // A save that fails, alone or before a merge, says it, and is tried again if the tool did
        // not answer it. A discard or a merge that fails says it to whoever asked for it.
        outcome = saving === undefined ? IDLE : { state: "failed", error };
        failedSave = saving === undefined ? undefined : { job: saving, text: this.sending };
        fail?.(error);
      }
    }
    this.running = false;
    this.sending = undefined;
    if (outcome.state === "failed" && failedSave !== undefined && unanswered(outcome.error)) {
      outcome = { ...outcome, retryAt: this.tryAgain(failedSave) };
    }
    this.set(this.listeners.size > 0 || this.retry !== undefined ? outcome : IDLE);
    for (const resolve of this.drained.splice(0)) resolve();
  }

  /** Stops trying again the save that waits for it. */
  forget() {
    if (this.retry !== undefined) clearTimeout(this.retry.timer);
    this.retry = undefined;
  }

  /** Tries a save again later, the longer the more tries failed; when, as a time of `Date.now()`. */
  private tryAgain({ job, text }: { job: Job; text: string | undefined }) {
    const delay = RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)]!;
    this.failures += 1;
    const timer = setTimeout(() => {
      this.retry = undefined;
      this.push({ job, text, kind: "save" });
    }, delay);
    this.retry = { job, text, timer };
    return Date.now() + delay;
  }

  private set(state: DraftSaveState) {
    notifyBusy();
    if (state === this.state) return;
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

/** Whoever watches whether any draft has a write left: the hold on closing the page. */
const busyListeners = new Set<() => void>();

function notifyBusy() {
  for (const listener of busyListeners) listener();
}

/** Watches {@link anyDraftUnsaved}, for `useSyncExternalStore`. */
export function subscribeDraftsUnsaved(listener: () => void) {
  busyListeners.add(listener);
  return () => busyListeners.delete(listener);
}

/**
 * Whether a draft of any file has a write on its way, waiting, or to try again: a file left in
 * the editor still saves, and closing the page would lose it.
 */
export function anyDraftUnsaved() {
  for (const queue of queues.values()) if (queue.busy()) return true;
  return false;
}

/** The queues of the drafts, by file: few, one per file written in the life of the page. */
const queues = new Map<string, DraftQueue>();

/**
 * Forgets every queue, as a page opened afresh has none, and the saves they would try again: for
 * the tests, where one page renders the app again and again.
 */
export function forgetDraftQueues() {
  for (const queue of queues.values()) queue.forget();
  queues.clear();
}

/**
 * The queue of the draft of a file of a branch: the same for whatever writes it, the editor's pane
 * or the Changements dialog, and for a pane that leaves the file while a save is on its way.
 */
export function draftQueue(projectId: string, branch: string, path: string) {
  const key = [projectId, branch, path].join("\u0000");
  let queue = queues.get(key);
  if (queue === undefined) {
    queue = new DraftQueue();
    queues.set(key, queue);
  }
  return queue;
}
