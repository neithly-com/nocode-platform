/**
 * The notes of a release for the console, whose Markdown reads no HTML: the lists that
 * `scripts/release.ts` folds for GitHub become plain ones, under their name, and what GitHub hides
 * in a comment goes.
 */
export function unfolded(notes: string) {
  return notes
    .replaceAll("\r\n", "\n")
    .replaceAll(/^<details>\n<summary><b>(.*)<\/b>(.*)<\/summary>$/gm, "**$1**$2")
    .replaceAll(/\n+<\/details>$/gm, "")
    .replaceAll(/\n*<!--[\s\S]*?-->/g, "");
}
