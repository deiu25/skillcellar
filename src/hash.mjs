import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";

// ponytail: a folder past this size is reported without a hash, so a stray virtualenv cannot stall
// a sync; read the files as a stream if large skills turn out to need one.
const HASH_BYTES_MAX = 20 * 1024 * 1024;

/**
 * The hash `npx skills` writes to skills-lock.json as `computedHash`, and the site stores as a
 * skill's content hash: SHA-256 over each file's path relative to the folder, then its bytes, the
 * paths sorted by localeCompare, skipping `.git` and `node_modules` folders and anything that is not
 * a regular file. Read from the skills CLI 1.7.2 source. Null for a folder past HASH_BYTES_MAX.
 */
export async function folderHash(dir) {
  const files = [];
  const budget = { left: HASH_BYTES_MAX };
  if (!(await collect(dir, dir, files, budget))) return null;
  files.sort((a, b) => a.path.localeCompare(b.path));
  const hash = createHash("sha256");
  for (const file of files) hash.update(file.path).update(file.content);
  return hash.digest("hex");
}

async function collect(base, current, files, budget) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      if (!(await collect(base, path, files, budget))) return false;
    } else if (entry.isFile()) {
      budget.left -= (await stat(path)).size;
      if (budget.left < 0) return false;
      files.push({ path: relative(base, path).split("\\").join("/"), content: await readFile(path) });
    }
  }
  return true;
}
