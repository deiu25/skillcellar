import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { folderHash } from "./hash.mjs";

// What the site accepts, checked here too, so a sync never fails on one odd folder: a name an
// install prompt can print as it is, a path inside a repository, and an https address.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const GITHUB_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const SOURCE_MAX = 200;
const PATH_MAX = 200;

/** Folders under a skills directory that Claude Code does not load as skills. */
const SKIPPED_FOLDERS = new Set(["learned", "synced"]);

/** Parsed JSON, or null when the file is missing or unreadable. */
export async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The skills in a skills directory as Claude Code loads them: each folder directly inside it, or a
 * link to one, with a SKILL.md of its own. Hidden folders, `learned`, `synced` and `*-workspace`
 * are skipped, and so is a folder whose skills sit deeper inside it.
 */
export async function skillFolders(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const folders = [];
  for (const entry of entries) {
    const { name } = entry;
    if (name.startsWith(".") || SKIPPED_FOLDERS.has(name) || name.endsWith("-workspace")) continue;
    const path = join(dir, name);
    const [folder, skillMd] = await Promise.all([stat(path).catch(() => null), stat(join(path, "SKILL.md")).catch(() => null)]);
    if (folder?.isDirectory() && skillMd?.isFile()) folders.push({ name, path });
  }
  return folders.sort(byName);
}

const githubRepository = (owner, repo) =>
  GITHUB_NAME_RE.test(owner) && GITHUB_NAME_RE.test(repo) && ![owner, repo].includes(".") && ![owner, repo].includes("..")
    ? `https://github.com/${owner.toLowerCase()}/${repo.toLowerCase()}`
    : null;

/** The GitHub repository of a skills-lock.json entry, as https://github.com/<owner>/<repo>. */
function lockSource(entry) {
  if (entry?.sourceType !== "github" || typeof entry.source !== "string") return null;
  const [owner, repo, ...rest] = entry.source.replace(/\.git$/, "").split("/");
  return rest.length || !owner || !repo ? null : githubRepository(owner, repo);
}

/** The folder a lock entry's SKILL.md sits in, relative to its repository; null at the root or when odd. */
function lockFolder(entry) {
  if (typeof entry?.skillPath !== "string") return null;
  const folder = entry.skillPath.replaceAll("\\", "/").replace(/(^|\/)SKILL\.md$/, "");
  const segments = folder.split("/");
  return folder && folder.length <= PATH_MAX && segments.every((s) => SEGMENT_RE.test(s) && s !== "." && s !== "..") ? folder : null;
}

/** An https address with no credentials, query or fragment, as the site keeps it; null for a path on disk or anything else. */
function httpsSource(value) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  if (url.hostname === "github.com" || url.hostname === "www.github.com") {
    const [owner, repo, ...rest] = url.pathname.split("/").filter(Boolean);
    return rest.length || !owner || !repo ? null : githubRepository(owner, repo.replace(/\.git$/, ""));
  }
  return url.href.length <= SOURCE_MAX ? url.href : null;
}

/** Where a marketplace in known_marketplaces.json comes from; a marketplace of local folders has no address to send. */
function marketplaceSource(source) {
  if (source?.source === "github" && typeof source.repo === "string") {
    const [owner, repo, ...rest] = source.repo.split("/");
    return rest.length || !owner || !repo ? null : githubRepository(owner, repo.replace(/\.git$/, ""));
  }
  if (source?.source === "git" || source?.source === "url") return httpsSource(source.url);
  return null;
}

/** The folder name `npx skills` installs a skill under: its sanitizeName, read in the skills CLI 1.7.2 source. */
const installFolderName = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 255) || "unnamed-skill";

/** A lock's entries by the folder each skill is installed in: a lock names a skill as its SKILL.md does, such as react:components. */
function lockEntries(lock) {
  const entries = new Map();
  for (const [name, entry] of Object.entries(lock?.skills ?? {})) if (!entries.has(installFolderName(name))) entries.set(installFolderName(name), entry);
  for (const [name, entry] of Object.entries(lock?.skills ?? {})) entries.set(name, entry);
  return entries;
}

/**
 * A skill folder as the sync sends it. A folder `npx skills` installed carries what its lock
 * records: the repository, the folder in it and its hash; any other is hashed here.
 */
async function skillItem(folder, locked, lockHashKind) {
  const entry = locked.get(folder.name);
  const source = lockSource(entry);
  const lockHash = lockHashKind === "git-tree" ? entry?.skillFolderHash : entry?.computedHash;
  if (source && typeof lockHash === "string" && /^[0-9a-f]+$/.test(lockHash) && lockHash.length === (lockHashKind === "git-tree" ? 40 : 64)) {
    return { kind: "skill", name: folder.name, source, skillPath: lockFolder(entry), hash: lockHash, hashKind: lockHashKind, version: null };
  }
  const hash = await folderHash(folder.path);
  return { kind: "skill", name: folder.name, source, skillPath: source ? lockFolder(entry) : null, hash, hashKind: hash ? "sha256" : null, version: null };
}

async function skillItems(dir, lock, lockHashKind, skipped) {
  const items = [];
  const locked = lockEntries(lock);
  for (const folder of await skillFolders(dir)) {
    if (!NAME_RE.test(folder.name)) {
      skipped.push(folder.name);
      continue;
    }
    items.push(await skillItem(folder, locked, lockHashKind));
  }
  return items;
}

const samePath = async (a, b) => (await realpath(a).catch(() => a)) === (await realpath(b).catch(() => b));

/**
 * The plugins Claude Code lists as installed, by `<plugin>@<marketplace>`: with no project, those
 * installed for the user; with one, those installed in that project. A plugin whose installed copy
 * is gone from disk is not counted.
 */
async function pluginItems(claudeDir, projectRoot, skipped) {
  const installed = await readJson(join(claudeDir, "plugins", "installed_plugins.json"));
  const marketplaces = (await readJson(join(claudeDir, "plugins", "known_marketplaces.json"))) ?? {};
  const items = [];
  for (const [key, installs] of Object.entries(installed?.plugins ?? {})) {
    if (!Array.isArray(installs)) continue;
    let install = null;
    for (const candidate of installs) {
      const here = projectRoot
        ? (candidate?.scope === "project" || candidate?.scope === "local") && typeof candidate.projectPath === "string" && (await samePath(candidate.projectPath, projectRoot))
        : candidate?.scope === "user";
      if (here && typeof candidate.installPath === "string" && (await stat(candidate.installPath).catch(() => null))?.isDirectory()) {
        install = candidate;
        break;
      }
    }
    if (!install) continue;
    if (!NAME_RE.test(key) || !key.includes("@")) {
      skipped.push(key);
      continue;
    }
    const version = typeof install.version === "string" && VERSION_RE.test(install.version) ? install.version : null;
    const marketplace = key.slice(key.lastIndexOf("@") + 1);
    items.push({
      kind: "plugin",
      name: key,
      source: marketplaceSource(marketplaces[marketplace]?.source),
      skillPath: null,
      hash: null,
      hashKind: version ? "version" : null,
      version,
    });
  }
  return items.sort(byName);
}

/** What is installed for every project on this computer: ~/.claude/skills, with ~/.agents/.skill-lock.json, and the user's plugins. */
export async function scanGlobal({ home, claudeDir }) {
  const skipped = [];
  const lock = await readJson(join(home, ".agents", ".skill-lock.json"));
  const skills = await skillItems(join(claudeDir, "skills"), lock, "git-tree", skipped);
  return { items: [...skills, ...(await pluginItems(claudeDir, null, skipped))], skipped };
}

/** What is installed in one project: its .claude/skills, with its skills-lock.json, and the plugins installed there. */
export async function scanProject({ root, claudeDir }) {
  const skipped = [];
  const lock = await readJson(join(root, "skills-lock.json"));
  const skills = await skillItems(join(root, ".claude", "skills"), lock, "sha256", skipped);
  return { items: [...skills, ...(await pluginItems(claudeDir, root, skipped))], skipped };
}
