import { chmod, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, isAbsolute } from "node:path";

// What `skillcellar pull` names: <username>/<name>, or <name> for one of the user's own.
export const PULL_REF_RE = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)?[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// ponytail: the site keeps 200 files and 1 MB a version; these only stop an answer that is not one.
const FILES_MAX = 1000;
const BYTES_MAX = 16 * 1024 * 1024;

/** A file's path inside the skill's folder, as relative segments that cannot leave it; null otherwise. */
function safePath(path) {
  if (typeof path !== "string" || !path || path.includes("\\") || path.includes("\0") || isAbsolute(path)) return null;
  const segments = path.split("/");
  return segments.every((segment) => segment && segment !== "." && segment !== "..") ? segments : null;
}

/** The skill the site answered with, checked before anything is written: its name and files, decoded. */
export function readPulled(answer) {
  const slug = answer?.skill?.slug;
  if (typeof slug !== "string" || !SLUG_RE.test(slug) || !Array.isArray(answer.files) || answer.files.length > FILES_MAX) {
    throw new Error("The site's answer is not a skill this command can install.");
  }
  let bytes = 0;
  const files = answer.files.map((file) => {
    const segments = safePath(file?.path);
    if (!segments || typeof file.content !== "string") throw new Error("The site's answer names a file outside the skill's folder.");
    const content = Buffer.from(file.content, "base64");
    bytes += content.length;
    return { segments, content, executable: file.executable === true };
  });
  if (bytes > BYTES_MAX || !files.some((file) => file.segments.join("/") === "SKILL.md")) throw new Error("The site's answer is not a skill this command can install.");
  return { slug, version: answer.skill.version, files };
}

/**
 * Writes a pulled skill into `<skills>/<slug>`: into a new hidden folder beside it first, which the
 * sync skips, then moved into place, so a failure leaves no half-written skill. A folder already
 * there is replaced only with `force`.
 */
export async function installPulled(skills, pulled, force) {
  const target = join(skills, pulled.slug);
  const there = await stat(target).catch(() => null);
  if (there && !force) throw new Error(`${target} is there already. Run pull again with --force to replace it.`);
  const fresh = join(skills, `.${pulled.slug}.skillcellar-${process.pid}`);
  await rm(fresh, { recursive: true, force: true });
  await mkdir(fresh, { recursive: true });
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
      const old = join(skills, `.${pulled.slug}.replaced-${process.pid}`);
      await rename(target, old);
      await rename(fresh, target);
      await rm(old, { recursive: true, force: true });
    } else {
      await rename(fresh, target);
    }
  } catch (error) {
    await rm(fresh, { recursive: true, force: true });
    throw error;
  }
  return target;
}
