import { open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { findProject } from "./project.mjs";

// How much of a session's transcript is read for the folder it ran in, which its first lines name.
const TRANSCRIPT_HEAD_BYTES = 64 * 1024;
const CWD_RE = /"cwd":("(?:[^"\\]|\\.)*")/;

/** The folder name Claude Code keeps a project's sessions and memory under: its path, with each character but a letter or digit as `-`. */
export const sessionFolderName = (path) => path.replace(/[^A-Za-z0-9]/g, "-");

/** The folder a session of `~/.claude/projects/<name>` ran in, read from the start of its newest transcript; null without one. */
async function sessionFolder(dir) {
  let names;
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return null;
  }
  const dated = await Promise.all(names.map(async (name) => ({ name, at: (await stat(join(dir, name)).catch(() => null))?.mtimeMs ?? 0 })));
  for (const { name } of dated.sort((a, b) => b.at - a.at)) {
    const file = await open(join(dir, name), "r").catch(() => null);
    if (!file) continue;
    try {
      const buffer = Buffer.alloc(TRANSCRIPT_HEAD_BYTES);
      const { bytesRead } = await file.read(buffer, 0, TRANSCRIPT_HEAD_BYTES, 0);
      const match = CWD_RE.exec(buffer.subarray(0, bytesRead).toString("utf8"));
      if (match) return JSON.parse(match[1]);
    } catch {
      // A transcript cut mid-escape names no folder; the next one may.
    } finally {
      await file.close();
    }
  }
  return null;
}

/**
 * Every folder Claude Code knows on this computer: the projects `~/.claude.json` lists, the folder
 * each of `~/.claude/projects/*` ran in, and those a restore wrote into, which Claude Code may never
 * have been opened in. Folders that are gone are skipped.
 */
async function knownFolders(claudeDir, claudeJson, restored) {
  const folders = new Set([...Object.keys(claudeJson?.projects ?? {}), ...restored.filter((folder) => typeof folder === "string" && isAbsolute(folder))]);
  const sessions = join(claudeDir, "projects");
  const names = await readdir(sessions).catch(() => []);
  const listed = new Set([...folders].map(sessionFolderName));
  for (const name of names) {
    if (listed.has(name)) continue;
    const folder = await sessionFolder(join(sessions, name));
    if (typeof folder === "string") folders.add(folder);
  }
  const present = [];
  for (const folder of folders) if ((await stat(folder).catch(() => null))?.isDirectory()) present.push(folder);
  return present;
}

const real = (path) => realpath(path).catch(() => path);

/**
 * The projects on this computer, one per checkout or folder, each with the folders Claude Code ran
 * in inside it: their local MCP servers and session memory belong to it. `cwd` is added when it is
 * in a project, and so is each folder in `restored`, the config's list of folders a restore wrote
 * into. The home folder, those above it and Claude Code's own folder are never one.
 */
export async function findProjects({ home, claudeDir, claudeJson, cwd, restored = [] }) {
  const projects = new Map();
  const own = await real(claudeDir);
  for (const folder of [...(await knownFolders(claudeDir, claudeJson, Array.isArray(restored) ? restored : [])), cwd]) {
    const project = await findProject(folder, home);
    const inside = project && relative(own, project.root);
    if (!project || inside === "" || (inside && !inside.startsWith("..") && !isAbsolute(inside))) continue;
    const known = projects.get(project.root) ?? { ...project, folders: new Set() };
    known.folders.add(folder);
    projects.set(project.root, known);
  }
  return [...projects.values()];
}
