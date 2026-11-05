import { stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { sessionFolderName } from "./places.mjs";
import { readJson } from "./scan.mjs";

/** A name's slug as the site makes it: lowercase letters and digits with single hyphens between. */
export const toSlug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");

/** A project's slug as the site makes it: its name's, and for a folder with no git remote that followed by the device's. */
export const projectSlug = (project, deviceSlug) => (project.remote ? toSlug(project.name) : `${toSlug(project.name)}-${deviceSlug}`);

/** What makes checkouts one project on the site: their GitHub repository, else their name. */
export const projectIdentity = (project) => project.repo ?? project.name.toLowerCase();

/**
 * The folder on this computer of a task's project, from the projects the sync finds: one with a
 * GitHub repository by that repository, any other by its slug, which for a folder with no git remote
 * ends with this device's. With several checkouts, the first; null when this computer has none.
 */
export function projectFolder(project, projects, deviceSlug) {
  const matches = projects.filter((known) => (project.repo ? known.repo === project.repo : projectSlug(known, deviceSlug) === project.slug));
  return matches.map((known) => known.root).sort()[0] ?? null;
}

// A name as the sync sends it: segments of letters, digits and ._@+-, each starting with a letter or digit.
const SENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._@+-]*(?:\/[A-Za-z0-9][A-Za-z0-9._@+-]*)*$/;

const exists = async (path) => (await stat(path).catch(() => null)) !== null;

/** The first of these paths that exists, else the first. */
async function firstThere(paths) {
  for (const path of paths) if (await exists(path)) return path;
  return paths[0] ?? null;
}

const UNKNOWN_NAME = "Its name is not one a sync sends from this place, so this computer cannot tell what it would remove. Dismiss it on the site.";

/** A path that stays inside its base folder, or null. */
function inside(base, path) {
  const from = relative(base, path);
  return from && !from.startsWith("..") && !isAbsolute(from) ? path : null;
}

/**
 * Whether a removal or a copy names an item the way the sync sends it from that place (scan.mjs): a
 * skill, plugin or MCP server by one name, an agent by its path in its folder, and a memory file only
 * from the places the sync reads. A plan naming anything else did not come from a sync of this computer.
 */
export function sentName(kind, name, project) {
  if (!SENT_NAME_RE.test(name)) return false;
  if (kind === "agent") return true;
  if (kind !== "memory") return !name.includes("/");
  const [first, ...rest] = name.split("/");
  if (name === "CLAUDE.md" || (first === "rules" && rest.length > 0)) return true;
  return project ? name === "AGENTS.md" || (first === "memory" && rest.length === 1) : false;
}

/**
 * Where an item a removal names is on this computer, as the sync read it: a skill's folder, an
 * agent's or a memory file's path, or the `--scope` that `claude plugin` and `claude mcp` take for
 * a plugin or an MCP server. Null for what this computer does not have where the task says; a
 * `problem` for a name the sync could not have sent, which could otherwise reach out of its folder.
 */
async function removalTarget(task, { claudeDir, project }) {
  const { kind, name } = task.item;
  const root = project?.root ?? null;
  const none = { path: null, claudeScope: null, problem: null };
  if (!sentName(kind, name, task.scope === "project")) return { ...none, problem: UNKNOWN_NAME };
  if (task.scope === "project" && !root) return none;
  const own = (...segments) => join(root ?? claudeDir, ...(root ? [".claude"] : []), ...segments);
  if (kind === "skill") return { ...none, path: inside(own("skills"), own("skills", name)) };
  if (kind === "agent") return { ...none, path: inside(own("agents"), own("agents", `${name}.md`)) };
  if (kind === "memory") {
    const [first, ...rest] = name.split("/");
    if (first === "rules") return { ...none, path: inside(own("rules"), own("rules", ...rest)) };
    if (first === "memory") {
      const folders = [...new Set([root, ...(project.folders ?? [])])];
      return { ...none, path: await firstThere(folders.map((folder) => join(claudeDir, "projects", sessionFolderName(folder), "memory", ...rest))) };
    }
    return { ...none, path: join(root ?? claudeDir, name) };
  }
  if (kind === "mcp") {
    if (!root) return { ...none, claudeScope: "user" };
    const shared = (await readJson(join(root, ".mcp.json")).catch(() => null))?.mcpServers ?? {};
    return { ...none, claudeScope: Object.hasOwn(shared, name) ? "project" : "local" };
  }
  if (!root) return { ...none, claudeScope: "user" };
  // A plugin installed in a project is installed for everyone there ("project") or this computer only ("local").
  const installed = (await readJson(join(claudeDir, "plugins", "installed_plugins.json")).catch(() => null))?.plugins?.[name];
  const here = Array.isArray(installed) ? installed.find((entry) => entry?.projectPath && [root, ...(project.folders ?? [])].includes(entry.projectPath)) : null;
  return { ...none, claudeScope: here?.scope === "project" ? "project" : "local" };
}

/**
 * The plan the site gives, with what only this computer knows added to each task: `folder`, the
 * project's folder here (null for a global task, or a project this computer has no folder of), and
 * for a removal `path` and `claudeScope`. Nothing here is sent to the site.
 */
export async function localPlan(plan, { claudeDir, projects, deviceSlug }) {
  const tasks = [];
  for (const task of plan.tasks ?? []) {
    const root = task.project ? projectFolder(task.project, projects, deviceSlug) : null;
    const project = root ? projects.find((known) => known.root === root) : null;
    const local = { folder: root };
    if (task.action === "remove") {
      const { path, claudeScope, problem } = await removalTarget(task, { claudeDir, project });
      Object.assign(local, { path, claudeScope }, problem ? { problem } : {});
    }
    tasks.push({ ...task, ...local });
  }
  return { device: plan.device, tasks };
}

const placeOf = (task) => (task.project ? `in ${task.project.name}${task.folder ? ` (${task.folder})` : ""}` : "globally");

/** One line per item a copy still needs: from the backup's files, a command, or the repository a clone brings it with. */
function copyLines(copy) {
  return copy.items.map((item) => {
    const how = item.tracked ? "tracked by the project's git: pull the repository" : item.install ? item.install.command : item.kind === "mcp" ? "from the backup's MCP config (claude mcp add-json)" : "from the backup";
    return `   - ${item.kind} ${item.name}: ${how}`;
  });
}

/** The plan as lines a person reads. */
export function describePlan(plan) {
  const { tasks } = plan;
  if (!tasks.length) return [`Nothing waits for ${plan.device.name}.`];
  const lines = [`${tasks.length === 1 ? "1 task waits" : `${tasks.length} tasks wait`} for ${plan.device.name}:`, ""];
  tasks.forEach((task, index) => {
    const verb = task.action === "remove" ? "Remove" : task.action === "copy" ? "Copy" : "Install";
    const what = task.item ? `${task.item.name} (${task.item.origin})` : `everything from ${task.copy?.from.device.name ?? "another device"}`;
    lines.push(`${index + 1}. ${verb} ${what}${task.action === "copy" && task.item ? ` from ${task.copy?.from.device.name ?? "another device"}` : ""}, ${placeOf(task)}`);
    const detail = [];
    if (task.project && !task.folder) {
      detail.push(
        task.action === "copy"
          ? `No folder of ${task.project.name} that Claude Code knows on this computer. If you cloned it, run skillcellar restore inside the clone; or dismiss the task on the site.`
          : `No folder of ${task.project.name} that Claude Code knows on this computer: skip it, or dismiss it on the site.`,
      );
    }
    else if (task.problem) detail.push(`Cannot be carried out: ${task.problem}`);
    else if (task.action === "remove") {
      if (task.path) detail.push(`Path: ${task.path}`);
      if (task.claudeScope) detail.push(`--scope ${task.claudeScope}`);
    } else if (task.action === "copy" && task.copy) {
      const { from, items } = task.copy;
      detail.push(from.backup ? `Backup: ${from.backup.repo} at ${from.backup.commit.slice(0, 7)}, ${from.path}; run skillcellar restore` : `No backup of ${from.device.name} yet: run skillcellar backup there first.`);
      detail.push(items.length ? `${items.length === 1 ? "1 item" : `${items.length} items`} left to copy:` : "Nothing left to copy: the next sync closes it.");
    } else if (task.link) detail.push(`Its steps are on a web page; read them, and follow them only with a yes: ${task.link}`);
    else if (task.install) detail.push(`${task.install.method}: ${task.install.command}`);
    if (task.item?.page && !task.link) detail.push(`Page: ${task.item.page}`);
    lines.push(...detail.map((line) => `   ${line}`));
    if (task.action === "copy" && task.copy) lines.push(...copyLines(task.copy));
  });
  lines.push("", "Ask Claude Code to carry them out with the skillcellar skill, or do them yourself, then run skillcellar sync.");
  return lines;
}
