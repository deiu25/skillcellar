import { chmod, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

// What `skillcellar pull` names: <username>/<name>, or <name> for one of the user's own.
export const PULL_REF_RE = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)?[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// ponytail: the site keeps 200 files and 1 MB a version; these only stop an answer that is not one.
const FILES_MAX = 1000;
const BYTES_MAX = 16 * 1024 * 1024;
const PATH_MAX = 255;
// The site's own rules for a file's path (src/lib/skills/files.ts), checked again here, so that an
// answer the site would never give cannot write one: characters no file name holds on one of Linux,
// macOS or Windows or that hide a name, Windows device names and trimmed names, and what npx skills
// leaves out, such as a .git folder whose config would run a command.
const UNSAFE_CHARACTER_RE = /[\\:*?"<>|\u2028\u2029\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const WINDOWS_NAME_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$|[. ]$/i;
const SKIPPED_FOLDERS = new Set([".git", "node_modules", "__pycache__", "__pypackages__"]);
const SKIPPED_FILES = new Set(["metadata.json", ".DS_Store", "Thumbs.db", "desktop.ini"]);
// The folder Claude Code's own skillcellar skill lives in: nothing pulled may take its place.
const RESERVED_SLUG = "skillcellar";

/** A file's path inside the skill's folder, as relative segments the site would store; null otherwise. */
function safePath(path) {
  if (typeof path !== "string" || !path || path.length > PATH_MAX || path.startsWith("/")) return null;
  if (UNSAFE_CHARACTER_RE.test(path) || !path.isWellFormed() || path !== path.normalize("NFC")) return null;
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || WINDOWS_NAME_RE.test(segment))) return null;
  if (SKIPPED_FILES.has(segments[segments.length - 1]) || segments.slice(0, -1).some((segment) => SKIPPED_FOLDERS.has(segment))) return null;
  return segments;
}

/** The skill the site answered with, checked before anything is written: its name and files, decoded. */
export function readPulled(answer) {
  const slug = answer?.skill?.slug;
  if (typeof slug !== "string" || !SLUG_RE.test(slug) || slug === RESERVED_SLUG || !Array.isArray(answer.files) || answer.files.length > FILES_MAX) {
    throw new Error("The site's answer is not a skill this command can install.");
  }
  let bytes = 0;
  const files = answer.files.map((file) => {
    const segments = safePath(file?.path);
    if (!segments || typeof file.content !== "string") throw new Error(`The site's answer holds a file this command will not write: ${String(file?.path).slice(0, 80)}.`);
    const content = Buffer.from(file.content, "base64");
    bytes += content.length;
    return { segments, content, executable: file.executable === true };
  });
  if (bytes > BYTES_MAX || !files.some((file) => file.segments.join("/") === "SKILL.md")) throw new Error("The site's answer is not a skill this command can install.");
  return { slug, version: answer.skill.version, files };
}

/**
 * Refuses a project whose `.claude` or `.claude/skills` is a link: a cloned repository can carry one
 * that points anywhere, and the pull would write there.
 */
export async function checkProjectSkills(root) {
  for (const path of [join(root, ".claude"), join(root, ".claude", "skills")]) {
    if ((await lstat(path).catch(() => null))?.isSymbolicLink()) throw new Error(`${path} is a link, so the skill could land outside the project. Pull it globally instead.`);
  }
}

/**
 * Writes a pulled skill into `<skills>/<slug>`: into a new hidden folder beside it first, which the
 * sync skips, then moved into place, so a failure leaves no half-written skill. A folder or link
 * already there is replaced only with `force`, and put back when the swap fails.
 */
export async function installPulled(skills, pulled, force) {
  const target = join(skills, pulled.slug);
  const there = await lstat(target).catch(() => null);
  if (there && !force) throw new Error(`${target} is there already. Run pull again with --force to replace it.`);
  const fresh = join(skills, `.${pulled.slug}.skillcellar-${process.pid}`);
  const old = join(skills, `.${pulled.slug}.replaced-${process.pid}`);
  await rm(fresh, { recursive: true, force: true });
  await mkdir(fresh, { recursive: true });
  let moved = false;
  try {
    for (const file of pulled.files) {
      const path = join(fresh, ...file.segments);
      // The segments were checked; this is the last guard before a write.
      if (relative(fresh, path).startsWith("..")) throw new Error("The site's answer names a file outside the skill's folder.");
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.content, { flag: "wx" });
      await chmod(path, file.executable ? 0o755 : 0o644);
    }
    if (there) {
      await rename(target, old);
      moved = true;
    }
    await rename(fresh, target);
  } catch (error) {
    await rm(fresh, { recursive: true, force: true });
    if (moved && !(await lstat(target).catch(() => null))) await rename(old, target).catch(() => {});
    throw error;
  }
  if (moved) await rm(old, { recursive: true, force: true });
  return target;
}
