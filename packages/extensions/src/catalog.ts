/** The entries of the `catalog:` of a `pnpm-workspace.yaml`, by name. */
export function catalogOf(yaml: string): Map<string, string> {
  const entries = new Map<string, string>();
  const lines = yaml.split("\n");
  const start = lines.findIndex((line) => /^catalog:\s*$/.test(line));
  if (start < 0) return entries;
  for (const line of lines.slice(start + 1)) {
    if (!/^\s/.test(line) && line.trim() !== "") break;
    const match = /^\s+"?([^"\s:]+(?::[^"\s:]+)?)"?\s*:\s*(.+?)\s*$/.exec(line);
    if (match) entries.set(match[1]!, match[2]!.replace(/^["']|["']$/g, ""));
  }
  return entries;
}

/** The catalog with `added` entries, each after `catalog:` in the order of its names. */
export function withCatalog(yaml: string, added: Record<string, string>) {
  const names = Object.keys(added).sort();
  if (names.length === 0) return yaml;
  const lines = yaml.split("\n");
  let start = lines.findIndex((line) => /^catalog:\s*$/.test(line));
  if (start < 0) {
    lines.push("catalog:");
    start = lines.length - 1;
  }
  const quote = (name: string) => (/^[a-z0-9-]+$/.test(name) ? name : `"${name}"`);
  lines.splice(start + 1, 0, ...names.map((name) => `  ${quote(name)}: ${added[name]}`));
  return lines.join("\n");
}
