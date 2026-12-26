import { useSyncExternalStore } from "react";

// The extensions being installed in this tab, by `repository` and folder. The install is a plain
// request, not a query: a page, a card and the button that started it all need to say "installing"
// at once, and the request goes on when the person leaves the page.
const running = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

export function installKey(repository: string, folder: string | null | undefined): string {
  return `${repository}#${folder ?? ""}`;
}

/** Marks an install as running until `work` ends, whichever way it ends. */
export async function trackInstall<T>(key: string, work: () => Promise<T>): Promise<T> {
  running.add(key);
  version += 1;
  for (const notify of listeners) notify();
  try {
    return await work();
  } finally {
    running.delete(key);
    version += 1;
    for (const notify of listeners) notify();
  }
}

/** Whether the extension is being installed, for whoever shows it. */
export function useInstalling(key: string): boolean {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
  return running.has(key);
}
