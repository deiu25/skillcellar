import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative } from "node:path";

// A name the site takes: segments of letters, digits and ._@+-, each starting with a letter or
// digit, joined by slashes for a file in a folder.
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._@+-]*$/;
const NAME_MAX = 128;
// ponytail: a file past this is reported without a hash; memory and agents are small text.
const HASH_BYTES_MAX = 1024 * 1024;
// How deep a rules folder is read, so a link back to a folder above cannot loop.
const DEPTH_MAX = 8;

const sendable = (name) => name.length <= NAME_MAX && name.split("/").every((segment) => SEGMENT_RE.test(segment));

/** The SHA-256 of a file's bytes, or null for one too large or gone meanwhile. */
async function fileHash(path) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || info.size > HASH_BYTES_MAX) return null;
  const content = await readFile(path).catch(() => null);
  return content ? createHash("sha256").update(content).digest("hex") : null;
}

/** A memory file or an agent as the sync sends it: its name and its SHA-256, never its content. */
async function fileItem(kind, name, path, tracked) {
  const hash = await fileHash(path);
  return { kind, name, source: null, skillPath: null, hash, hashKind: hash ? "sha256" : null, version: null, tracked };
}

/** Whether a project's git tracks the file: `own` holds the project's root and its tracked paths, or is null outside a project. */
const trackedBy = (own, path) => (own ? own.tracked.has(relative(own.root, path).split("\\").join("/")) : false);

/**
 * The `.md` files in a folder and, with `deep`, in the folders inside it, by their path from it.
 * Each folder is read once, so a link back to one above cannot loop. A folder that is not there
 * holds none; one that cannot be read stops the sync, rather than report less than is there.
 */
async function markdownFiles(dir, deep, prefix = "", depth = 0, seen = new Set()) {
  const real = await realpath(dir).catch(() => dir);
  if (seen.has(real)) return [];
  seen.add(real);
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return [];
    throw new Error(`Could not read ${dir}: ${error?.code ?? error}.`);
  }
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    const info = entry.isSymbolicLink() ? await stat(path).catch(() => null) : entry;
    if (info?.isDirectory() && deep && depth < DEPTH_MAX) files.push(...(await markdownFiles(path, deep, `${prefix}${entry.name}/`, depth + 1, seen)));
    else if (info?.isFile() && entry.name.endsWith(".md")) files.push({ name: `${prefix}${entry.name}`, path });
  }
  return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Memory files, each named by the label of the folder it comes from and its path there, such as
 * rules/common/testing.md; a single file is named as it is, such as CLAUDE.md.
 */
export async function memoryItems(sources, skipped, own = null) {
  const items = [];
  for (const source of sources) {
    const files = source.file
      ? (await stat(source.file).catch(() => null))?.isFile()
        ? [{ name: source.name, path: source.file }]
        : []
      : (await markdownFiles(source.dir, source.deep)).map((file) => ({ name: `${source.name}/${file.name}`, path: file.path }));
    for (const file of files) {
      if (sendable(file.name)) items.push(await fileItem("memory", file.name, file.path, trackedBy(own, file.path)));
      else skipped.push(file.name);
    }
  }
  return items;
}

/** The agents in a folder and the folders inside it, as Claude Code reads them: each `.md` file, by its path from the folder without `.md`. */
export async function agentItems(dir, skipped, own = null) {
  const items = [];
  for (const file of await markdownFiles(dir, true)) {
    const name = file.name.slice(0, -".md".length);
    if (sendable(name)) items.push(await fileItem("agent", name, file.path, trackedBy(own, file.path)));
    else skipped.push(file.name);
  }
  return items;
}

/** The `.md` files of a folder, for a backup: the same files a sync names, with their paths. */
export { markdownFiles };
