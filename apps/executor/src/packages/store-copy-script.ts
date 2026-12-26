/**
 * Copies the manifests and the lockfile of a folder into the scratch folder. A script of its own
 * for Node, run as the project's user: the executor is root, and what the project's code put on
 * the way (a link, a FIFO, a file swapped while it is read) must lead nowhere it may not go. Each
 * file is opened without following a link and without blocking, checked on its descriptor, and
 * read no further than the limit. Exits 1 when there is no lockfile, a file is not a regular
 * one, or the tree is too large.
 */
export const COPY_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const [work, scratch, maxFiles, maxBytes, maxDepth, ...skipped] = process.argv.slice(1);
const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
let files = 0;
let bytes = 0;
const fail = () => process.exit(1);
const read = (file) => {
  const fd = fs.openSync(file, flags);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile()) fail();
    files += 1;
    bytes += info.size;
    if (files > Number(maxFiles) || bytes > Number(maxBytes)) fail();
    const buffer = Buffer.alloc(info.size);
    let done = 0;
    while (done < info.size) {
      const n = fs.readSync(fd, buffer, done, info.size - done, null);
      if (n === 0) break;
      done += n;
    }
    return buffer.subarray(0, done);
  } finally {
    fs.closeSync(fd);
  }
};
const copy = (file) => {
  const data = read(file);
  const to = path.join(scratch, path.relative(work, file));
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, data, { flag: "wx" });
};
const walk = (folder, depth) => {
  if (depth > Number(maxDepth)) return;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      if (!skipped.includes(entry.name)) walk(file, depth + 1);
      continue;
    }
    const wanted = entry.name === "package.json" ||
      (folder === work && entry.name === "pnpm-workspace.yaml");
    if (wanted && entry.isFile()) copy(file);
  }
};
copy(path.join(work, "pnpm-lock.yaml"));
walk(work, 0);
`;
