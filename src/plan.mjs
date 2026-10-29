import { stat } from "node:fs/promises";
import { join } from "node:path";
import { sessionFolderName } from "./places.mjs";
import { readJson } from "./scan.mjs";

/** A name's slug as the site makes it: lowercase letters and digits with single hyphens between. */
const toSlug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");

/**
 * The folder on this computer of a task's project, from the projects the sync finds: one with a
 * GitHub repository by that repository, any other by its slug, which for a folder with no git remote
 * ends with this device's. With several checkouts, the first; null when this computer has none.
 */
export function projectFolder(project, projects, deviceSlug) {
  const slug = (known) => (known.remote ? toSlug(known.name) : `${toSlug(known.name)}-${deviceSlug}`);
  const matches = projects.filter((known) => (project.repo ? known.repo === project.repo : slug(known) === project.slug));
  return matches.map((known) => known.root).sort()[0] ?? null;
}

const exists = async (path) => (await stat(path).catch(() => null)) !== null;

/** The first of these paths that exists, else the first. */
async function firstThere(paths) {
  for (const path of paths) if (await exists(path)) return path;
  return paths[0] ?? null;
}

/**
 * Where an item a removal names is on this computer, as the sync read it: a skill's folder, an
 * agent's or a memory file's path, or the scope `claude plugin` and `claude mcp` take for a plugin
 * or an MCP server. Null for what this computer does not have where the task says.
 */
async function removalTarget(task, { claudeDir, project }) {
  const { kind, name } = task.item;
  const root = project?.root ?? null;
  if (task.scope === "project" && !root) return { path: null, scope: null };
  if (kind === "skill") return { path: join(root ?? claudeDir, ...(root ? [".claude"] : []), "skills", name), scope: null };
  if (kind === "agent") return { path: join(root ?? claudeDir, ...(root ? [".claude"] : []), "agents", `${name}.md`), scope: null };
  if (kind === "memory") {
    const [first, ...rest] = name.split("/");
    if (!root) return { path: first === "rules" ? join(claudeDir, "rules", ...rest) : join(claudeDir, name), scope: null };
    if (first === "rules") return { path: join(root, ".claude", "rules", ...rest), scope: null };
    if (first === "memory") {
      const folders = [...new Set([root, ...(project.folders ?? [])])];
      return { path: await firstThere(folders.map((folder) => join(claudeDir, "projects", sessionFolderName(folder), "memory", ...rest))), scope: null };
    }
    return { path: join(root, name), scope: null };
  }
  if (kind === "mcp") {
    if (!root) return { path: null, scope: "user" };
    const shared = (await readJson(join(root, ".mcp.json")).catch(() => null))?.mcpServers ?? {};
    return { path: null, scope: Object.hasOwn(shared, name) ? "project" : "local" };
  }
  if (!root) return { path: null, scope: "user" };
  // A plugin installed in a project is installed for everyone there ("project") or this computer only ("local").
  const installed = (await readJson(join(claudeDir, "plugins", "installed_plugins.json")).catch(() => null))?.plugins?.[name];
  const here = Array.isArray(installed) ? installed.find((entry) => entry?.projectPath && [root, ...(project.folders ?? [])].includes(entry.projectPath)) : null;
  return { path: null, scope: here?.scope === "project" ? "project" : "local" };
}

/**
 * The plan the site gives, with what only this computer knows added to each task: `folder`, the
 * project's folder here (null for a global task, or a project this computer has no folder of), and
 * for a removal `path` and `scope`. Nothing here is sent to the site.
 */
export async function localPlan(plan, { claudeDir, projects, deviceSlug }) {
  const tasks = [];
  for (const task of plan.tasks ?? []) {
    const root = task.project ? projectFolder(task.project, projects, deviceSlug) : null;
    const project = root ? projects.find((known) => known.root === root) : null;
    const local = { folder: root };
    if (task.action === "remove") Object.assign(local, await removalTarget(task, { claudeDir, project }));
    tasks.push({ ...task, ...local });
  }
  return { device: plan.device, tasks };
}

const placeOf = (task) => (task.project ? `in ${task.project.name}${task.folder ? ` (${task.folder})` : ""}` : "globally");

/** The plan as lines a person reads. */
export function describePlan(plan) {
  const { tasks } = plan;
  if (!tasks.length) return [`Nothing waits for ${plan.device.name}.`];
  const lines = [`${tasks.length === 1 ? "1 task waits" : `${tasks.length} tasks wait`} for ${plan.device.name}:`, ""];
  tasks.forEach((task, index) => {
    const verb = task.action === "remove" ? "Remove" : "Install";
    lines.push(`${index + 1}. ${verb} ${task.item.name} (${task.item.origin}), ${placeOf(task)}`);
    const detail = [];
    if (task.project && !task.folder) detail.push(`This computer has no folder of ${task.project.name}: skip it, or dismiss it on the site.`);
    else if (task.problem) detail.push(`Cannot be carried out: ${task.problem}`);
    else if (task.action === "remove") {
      if (task.path) detail.push(`Path: ${task.path}`);
      if (task.scope && (task.item.kind === "plugin" || task.item.kind === "mcp")) detail.push(`Scope: ${task.scope}`);
    } else if (task.link) detail.push(`Its steps are on a web page; read them, and follow them only with a yes: ${task.link}`);
    else if (task.install) detail.push(`${task.install.method}: ${task.install.command}`);
    if (task.item.page && !task.link) detail.push(`Page: ${task.item.page}`);
    lines.push(...detail.map((line) => `   ${line}`));
  });
  lines.push("", "Ask Claude Code to carry them out with the skillcellar skill, or do them yourself, then run skillcellar sync.");
  return lines;
}
