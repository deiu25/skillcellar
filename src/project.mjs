import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";

/** The folder holding the nearest .git above `cwd`, or null. */
async function gitRoot(cwd) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (await stat(join(dir, ".git")).catch(() => null)) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/** The address of a checkout's `origin` remote, read by git itself, so worktrees and includes work; null without one. */
function originUrl(root) {
  return new Promise((done) => {
    execFile("git", ["-C", root, "config", "--get", "remote.origin.url"], { timeout: 5000 }, (error, stdout) => done(error ? null : stdout.trim() || null));
  });
}

/**
 * A remote's last two path segments, `owner/repo`, from an https, ssh or scp-style address, and
 * whether it is a GitHub repository. Credentials in an https remote are never read.
 */
export function remoteName(url) {
  const match = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+?)(?:\.git)?\/?$/i.exec(url ?? "");
  if (!match) return null;
  const segments = match[2].split("/").filter(Boolean);
  if (segments.length < 2) return null;
  const name = segments.slice(-2).join("/");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name)) return null;
  const github = /^(www\.)?github\.com$/i.test(match[1]) && segments.length === 2;
  return { name, repo: github ? name.toLowerCase() : null };
}

/**
 * The project the current folder is part of: its git checkout, or the folder itself. The home
 * folder and the folders above it are never a project, since ~/.claude/skills is the global one.
 * The project is named by its git remote's owner/repo, else by its folder; `named` overrides both.
 */
export async function findProject(cwd, home, named) {
  const root = (await gitRoot(cwd)) ?? resolve(cwd);
  const fromHome = relative(root, resolve(home));
  if (fromHome === "" || !fromHome.startsWith("..")) return null;
  const remote = remoteName(await originUrl(root));
  return { root, name: named ?? remote?.name ?? basename(root), repo: remote?.repo ?? null };
}
