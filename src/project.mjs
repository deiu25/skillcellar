import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

/** The folder holding the nearest .git above `cwd`, or null. */
async function gitRoot(cwd) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (await stat(join(dir, ".git")).catch(() => null)) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/**
 * The address of a checkout's `origin` remote, read by git itself, so worktrees and includes work;
 * null without one. On Windows git is looked up on PATH only, never in the checkout.
 */
function originUrl(root) {
  return new Promise((done) => {
    execFile(
      "git",
      ["-C", root, "config", "--get", "remote.origin.url"],
      { timeout: 5000, env: { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" } },
      (error, stdout) => done(error ? null : stdout.trim() || null),
    );
  });
}

/**
 * The files a checkout's git tracks, by their path from its root with forward slashes; an empty set
 * when git is missing or the folder is no checkout. A clone brings these, so a backup leaves them out.
 */
export function trackedFiles(root) {
  return new Promise((done) => {
    execFile(
      "git",
      ["-C", root, "ls-files", "-z"],
      { timeout: 10_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" } },
      (error, stdout) => done(new Set(error ? [] : stdout.split("\0").filter(Boolean))),
    );
  });
}

/**
 * A remote's last two path segments, `owner/repo`, and whether it is a GitHub repository: from an
 * https, ssh or git address, or an scp-style user@host:path whose host has a dot. Anything else, a
 * path on disk or a file: address included, names nothing. Credentials are never read.
 */
export function remoteName(url) {
  const text = url ?? "";
  const scheme = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(text);
  const scp = /^[^@/\s:]+@([^/:\s]+\.[^/:\s]+):(?!\/)(.+)$/.exec(text);
  const [, host, path] = scheme ?? scp ?? [];
  if (!host || !path) return null;
  const segments = path.replace(/\/+$/, "").replace(/\.git$/, "").split("/").filter(Boolean);
  const last = segments.slice(-2);
  if (last.length < 2 || last.some((segment) => !/^[A-Za-z0-9_.-]+$/.test(segment) || segment === "." || segment === "..")) return null;
  const name = last.join("/");
  const github = /^(www\.)?github\.com$/i.test(host) && segments.length === 2;
  return { name, repo: github ? name.toLowerCase() : null };
}

/**
 * The project a folder is part of: its git checkout, or the folder itself. The home folder and
 * the folders above it are never a project, since ~/.claude/skills is the global one. The project
 * is named by its git remote's owner/repo, else by its folder; `named` overrides both. One with no
 * remote belongs to this computer alone.
 */
export async function findProject(cwd, home, named) {
  const real = (path) => realpath(path).catch(() => resolve(path));
  const start = await real(cwd);
  const root = (await gitRoot(start)) ?? start;
  // On another drive, relative() answers with an absolute path: that folder is outside home too.
  const fromHome = relative(root, await real(home));
  if (fromHome === "" || (!fromHome.startsWith("..") && !isAbsolute(fromHome))) return null;
  const remote = remoteName(await originUrl(root));
  return { root, name: named ?? remote?.name ?? basename(root), repo: remote?.repo ?? null, remote: remote !== null };
}
