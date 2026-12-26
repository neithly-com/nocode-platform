import { existsSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

/**
 * What a workflow does, out of its application: check-restarts.ts reads it once the application is
 * killed. Nowhere outside of that check.
 */
export async function say(line: string) {
  const file = process.env["WITNESS_LOG"];
  if (file) await appendFile(file, `${line}\n`);
}

/** Holds a step until the check lets it go: the time to kill the application in it. */
export async function letGo() {
  const file = process.env["WITNESS_LOG"];
  if (!file) return;
  while (!existsSync(`${file}.go`)) await delay(50);
}
