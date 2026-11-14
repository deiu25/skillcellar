import { lstat, open, readdir, realpath } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { dependencyNames, manifestEcosystem, normalizeName } from "./manifests.mjs";

// Finds a project's technologies on this computer. The rules come from the site's public list at
// /tech.json; they are names and paths compared by prefix and suffix, never a pattern the code
// compiles, and only the ids they match leave the computer.

export const RULES_BYTES_MAX = 512 * 1024;
const RULES_VERSION = 1;
const ECOSYSTEMS = ["npm", "pypi", "go", "cargo", "gem", "composer", "pub"];
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_MAX = 32;
// The site's SYNC_TECH_MAX: the most one project reports.
const PER_PROJECT_MAX = 32;
const RULES_MAX = 500;
const PATTERNS_MAX = 200;
const PATTERN_MAX = 214;
const SEGMENTS_MAX = 3;
// A path counts up to this many segments deep: the manifests and markers that say what a project is sit near its root.
const PATH_SEGMENTS_MAX = 4;
const MANIFESTS_MAX = 40;
const MANIFEST_BYTES_MAX = 1024 * 1024;
const PROJECT_MS_MAX = 2000;
// Never counted, whatever the list says.
const ALWAYS_IGNORED = ["node_modules", ".git"];

/** Whether a rule's name or path is one this code compares safely: one `*` at most, no `..`, no backslash, no control character. */
const usable = (value) => typeof value === "string" && value !== "" && value.length <= PATTERN_MAX && value.split("*").length <= 2 && !value.includes("..") && !/[\\\s\p{Cc}]/u.test(value);

/** A package name or a prefix of one ending in `*`, normalised as its registry compares names. */
function namePattern(ecosystem, name) {
  if (!usable(name)) return null;
  const star = name.endsWith("*");
  if (name.includes("*") && !star) return null;
  const prefix = normalizeName(ecosystem, star ? name.slice(0, -1) : name);
  return prefix ? { prefix, star } : null;
}

/** A path of 1 to 3 segments, tied to the project's root when it starts with `/`, a segment holding at most one `*`. */
function filePattern(path) {
  if (!usable(path)) return null;
  const anchored = path.startsWith("/");
  const segments = (anchored ? path.slice(1) : path).split("/");
  if (segments.length > SEGMENTS_MAX || segments.some((segment) => segment === "" || segment === ".")) return null;
  return {
    anchored,
    segments: segments.map((segment) => {
      const at = segment.indexOf("*");
      return at === -1 ? { literal: segment } : { prefix: segment.slice(0, at), suffix: segment.slice(at + 1) };
    }),
  };
}

/**
 * The list the site serves, as rules this code can use, or null for a list of another version.
 * It comes from the network, so every field is checked, and a rule it cannot read is left out.
 */
export function readRules(json) {
  if (json?.version !== RULES_VERSION || !Array.isArray(json.tech)) return null;
  const listed = Array.isArray(json.ignore) ? json.ignore.filter((name) => typeof name === "string" && name !== "" && name.length <= 64 && !name.includes("/")) : [];
  const ignore = new Set([...ALWAYS_IGNORED, ...listed.slice(0, PATTERNS_MAX)]);
  const tech = [];
  const seen = new Set();
  for (const entry of json.tech.slice(0, RULES_MAX)) {
    if (typeof entry?.id !== "string" || entry.id.length > ID_MAX || !ID_RE.test(entry.id) || seen.has(entry.id)) continue;
    const deps = {};
    for (const ecosystem of ECOSYSTEMS) {
      const names = Array.isArray(entry.deps?.[ecosystem]) ? entry.deps[ecosystem].slice(0, PATTERNS_MAX) : [];
      const patterns = names.flatMap((name) => namePattern(ecosystem, name) ?? []);
      if (patterns.length) deps[ecosystem] = patterns;
    }
    const files = (Array.isArray(entry.files) ? entry.files.slice(0, PATTERNS_MAX) : []).flatMap((path) => filePattern(path) ?? []);
    if (!files.length && !Object.keys(deps).length) continue;
    seen.add(entry.id);
    tech.push({ id: entry.id, deps, files });
  }
  return { ignore, tech };
}

/**
 * The site's list of technologies, downloaded without the key and never through a redirect, or
 * null when it cannot be had: missing, moved, too large, not JSON, too slow or of another version.
 */
export async function loadRules(site, version, { timeout = 10_000 } = {}) {
  try {
    const response = await fetch(new URL("/tech.json", site), {
      headers: { accept: "application/json", "user-agent": `skillcellar/${version}` },
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok || !response.body) return null;
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > RULES_BYTES_MAX) return null;
      chunks.push(chunk);
    }
    return readRules(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    return null;
  }
}

/**
 * Whether the site serves /tech.json at all, whatever the list's version: it then takes `tech: false`,
 * which needs no rules. A site without it, from before 0.8.0's server, would refuse the key.
 */
export async function techServed(site, version, { timeout = 10_000 } = {}) {
  try {
    const response = await fetch(new URL("/tech.json", site), {
      headers: { accept: "application/json", "user-agent": `skillcellar/${version}` },
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Whether this computer reports technologies: what the config says, or the answer to the one
 * question, asked only where it can be. `asked` says the answer is new, for the config to keep.
 */
export async function techChoice(saved, canAsk, askYes) {
  if (saved === "on" || saved === "off" || saved === "clearing") return { tech: saved, asked: false };
  if (!canAsk) return { tech: null, asked: false };
  return { tech: (await askYes()) ? "on" : "off", asked: true };
}

/** A folder or file name a pattern's segment matches; a name starting with a dot only where the rule names the dot. */
function segmentMatches(pattern, segment) {
  const named = pattern.literal ?? pattern.prefix;
  if (segment.startsWith(".") && !named.startsWith(".")) return false;
  if (pattern.literal !== undefined) return segment === pattern.literal;
  return segment.length >= pattern.prefix.length + pattern.suffix.length && segment.startsWith(pattern.prefix) && segment.endsWith(pattern.suffix);
}

/** Whether a path, as its segments, is one a file rule names: the whole path for a rule tied to the root, else its end, with no dot folder before it. */
function pathMatches(pattern, path) {
  const count = pattern.segments.length;
  if (pattern.anchored ? path.length !== count : path.length < count) return false;
  const tail = path.slice(-count);
  if (!pattern.anchored && path.slice(0, -count).some((segment) => segment.startsWith("."))) return false;
  return pattern.segments.every((segment, index) => segmentMatches(segment, tail[index]));
}

const nameMatches = (pattern, name) => (pattern.star ? name.startsWith(pattern.prefix) : name === pattern.prefix);

/** The project's files as segments, from the list git tracks, or the root's own files when it lists none. */
async function projectPaths(root, tracked, ignore) {
  let listed = tracked?.size ? [...tracked] : [];
  if (!listed.length) {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    listed = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  }
  return listed.map((path) => path.split("/")).filter((path) => path.length <= PATH_SEGMENTS_MAX && path.every((segment) => segment !== "" && !ignore.has(segment)));
}

/** Whether a path, its links resolved, is the project's folder or inside it: a linked parent folder can point anywhere. */
async function inside(base, path) {
  const real = await realpath(path).catch(() => null);
  return real !== null && (real === base || real.startsWith(base + sep));
}

/** A file or folder at the root, which git may not track, such as .neon; a link is not followed. */
async function isThere(base, path) {
  const found = await lstat(path).catch(() => null);
  return Boolean(found && (found.isFile() || found.isDirectory()) && (await inside(base, dirname(path))));
}

/** A manifest's text, or null when it is missing, a link or under one, not a plain file, or over 1 MiB. */
async function readManifest(base, path) {
  const found = await lstat(path).catch(() => null);
  if (!found?.isFile() || found.size > MANIFEST_BYTES_MAX || !(await inside(base, path))) return null;
  let handle;
  try {
    handle = await open(path, "r");
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > MANIFEST_BYTES_MAX) return null;
    return await handle.readFile("utf8");
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * The ids of the technologies a project uses, as the rules find them in its files and manifests,
 * in the rules' order, at most 32. Nothing it reads leaves this function but those ids, and it
 * never throws. Null when it could not tell, because a read failed or took past its time: the
 * sync then sends nothing for the project, and the site keeps what it had, rather than fewer ids.
 */
export async function detectTech(rules, root, tracked) {
  try {
    const started = Date.now();
    const base = await realpath(root);
    const paths = await projectPaths(root, tracked, rules.ignore);
    const found = new Set();
    for (const rule of rules.tech) {
      if (rule.files.some((pattern) => paths.some((path) => pathMatches(pattern, path)))) found.add(rule.id);
    }
    // A file the rule ties to the root by its whole name is looked for on disk too: .neon and .vercel are rarely tracked.
    for (const rule of rules.tech) {
      if (found.has(rule.id)) continue;
      for (const pattern of rule.files) {
        if (pattern.anchored && pattern.segments.every((segment) => segment.literal !== undefined) && (await isThere(base, join(root, ...pattern.segments.map((segment) => segment.literal))))) {
          found.add(rule.id);
          break;
        }
      }
    }

    const wanted = new Set(rules.tech.flatMap((rule) => Object.keys(rule.deps)));
    // A manifest in a dot folder belongs to a tool, such as a skill in .claude or a dev container, not the project.
    const ecosystemOf = (path) => (path.slice(0, -1).some((segment) => segment.startsWith(".")) ? null : manifestEcosystem(path.at(-1), path.at(-2)));
    const manifests = paths
      .filter((path) => wanted.has(ecosystemOf(path)))
      .sort((a, b) => a.length - b.length || (a.join("/") < b.join("/") ? -1 : 1))
      .slice(0, MANIFESTS_MAX);
    const names = new Map(ECOSYSTEMS.map((ecosystem) => [ecosystem, new Set()]));
    for (const path of manifests) {
      if (Date.now() - started > PROJECT_MS_MAX) return null;
      const ecosystem = ecosystemOf(path);
      const text = await readManifest(base, join(root, ...path));
      if (text === null) continue;
      for (const name of dependencyNames(ecosystem, path.at(-1), text)) names.get(ecosystem).add(normalizeName(ecosystem, name));
    }
    for (const rule of rules.tech) {
      if (found.has(rule.id)) continue;
      const uses = Object.entries(rule.deps).some(([ecosystem, patterns]) => [...names.get(ecosystem)].some((name) => patterns.some((pattern) => nameMatches(pattern, name))));
      if (uses) found.add(rule.id);
    }
    return rules.tech.filter((rule) => found.has(rule.id)).map((rule) => rule.id).slice(0, PER_PROJECT_MAX);
  } catch {
    return null;
  }
}
