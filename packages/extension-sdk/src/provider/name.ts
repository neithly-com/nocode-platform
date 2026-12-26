/**
 * What the plan names a provider by: its text in lower case, the words joined by dashes. The tool
 * reads the text in the source of the file and says the same, `providerName` in `@repo/extensions`.
 */
export const providerName = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
