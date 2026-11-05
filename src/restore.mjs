import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { ensureMirror, git, gitBuffer, parseBackupRepo, refusePublic } from "./backup.mjs";
import { sessionFolderName } from "./places.mjs";
import { sentName, toSlug } from "./plan.mjs";
import { ask, interactive } from "./prompt.mjs";
import { checkProjectSkills, installPulled } from "./pull.mjs";
import { findSecret, oddReferencesIn, placeholdersIn } from "./secrets.mjs";

// The folder Claude Code's own skillcellar skill lives in: nothing restored may take its place.
const RESERVED_SLUG = "skillcellar";
// What a restore reads from the backup at most, as a backup's caps.
const FILES_MAX = 20_000;
const BYTES_MAX = 256 * 1024 * 1024;
// The install commands a copy may hand over, in the shapes the site's plan gives them.
const NPX_SKILLS_RE = /^npx skills add https:\/\/github\.com\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}(?: --skill [A-Za-z0-9][A-Za-z0-9._@+-]{0,127})?$/;
const PLUGIN_RE = /^\/plugin (?:marketplace add [A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}, then \/plugin install |marketplace add https:\/\/[A-Za-z0-9._~:/%+-]+, then \/plugin install |install )[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$/;
// A skill's name as its SKILL.md gives it, which `npx skills add --skill` matches on; printed in a command, so only these characters.
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/;
const ANTIVIRUS = "an antivirus may have removed it (on Windows, see Windows Security, Protection history)";

/** A path that stays inside its base folder, or null. */
function inside(base, ...segments) {
  const path = join(base, ...segments);
  const from = relative(base, path);
  return from && !from.startsWith("..") && !isAbsolute(from) ? path : null;
}

const isFile = async (path) => (await stat(path).catch(() => null))?.isFile() === true;

/**
 * The backup's files at one commit, by path: the mode and the blob of each entry. Read from the
 * mirror's objects, never a checkout, so a link in the repository is listed and never followed.
 */
async function treeAt(mirror, commit) {
  const listing = await git(["--git-dir", mirror, "ls-tree", "-r", "-z", commit, "--", "devices"]);
  const entries = new Map();
  for (const line of listing.split("\0").filter(Boolean)) {
    const match = /^(\d{6}) (\w+) ([0-9a-f]{40})\t(.+)$/s.exec(line);
    if (match) entries.set(match[4], { mode: match[1], type: match[2], sha: match[3] });
  }
  return entries;
}

const regular = (entry) => entry?.type === "blob" && (entry.mode === "100644" || entry.mode === "100755");

/** A blob's bytes, counted against the caps. */
async function blobOf(mirror, entry, budget) {
  const content = await gitBuffer(["--git-dir", mirror, "cat-file", "blob", entry.sha]);
  budget.files += 1;
  budget.bytes += content.length;
  if (budget.files > FILES_MAX || budget.bytes > BYTES_MAX) throw new Error(`The backup holds more than ${FILES_MAX.toLocaleString("en")} files or ${BYTES_MAX / 1024 / 1024} MB: nothing more is restored.`);
  return content;
}

const readJsonBlob = async (mirror, entry, budget) => {
  if (!regular(entry)) return null;
  try {
    return JSON.parse((await blobOf(mirror, entry, budget)).toString("utf8"));
  } catch {
    return null;
  }
};

/** The folder of a device in the backup: the one whose manifest names its id, else the one of its slug. */
async function deviceFolder(mirror, tree, device, budget) {
  for (const path of tree.keys()) {
    const match = /^devices\/([^/]+)\/manifest\.json$/.exec(path);
    if (!match) continue;
    const manifest = await readJsonBlob(mirror, tree.get(path), budget);
    if (manifest?.device?.id === device.id) return { folder: `devices/${match[1]}`, manifest };
  }
  const manifest = await readJsonBlob(mirror, tree.get(`devices/${device.slug}/manifest.json`), budget);
  return manifest ? { folder: `devices/${device.slug}`, manifest } : null;
}

/** The backup folder of a task's place: global, or the project's by its repository, its slug or its name. */
function placeFolder(found, task) {
  if (!task.project) return `${found.folder}/global`;
  const places = Array.isArray(found.manifest?.places) ? found.manifest.places : [];
  const place =
    (task.project.repo && places.find((entry) => entry.repo === task.project.repo)) ??
    places.find((entry) => entry.folder === `projects/${task.project.slug}`) ??
    places.find((entry) => typeof entry.name === "string" && toSlug(entry.name) === task.project.slug);
  if (!place || typeof place.folder !== "string" || !/^projects\/[a-z0-9-]+$/.test(place.folder)) return null;
  return `${found.folder}/${place.folder}`;
}

/**
 * What the backup holds in one place, as the items a sync reports: each skill folder, agent and
 * memory file (CLAUDE.md, AGENTS.md, rules and session memory). MCP servers are left out: their
 * config is one file per place, read only for a server the site names.
 */
function backupItems(tree, place, project) {
  const items = new Map();
  for (const path of tree.keys()) {
    if (!path.startsWith(`${place}/`)) continue;
    const rest = path.slice(place.length + 1);
    const [first, ...more] = rest.split("/");
    let item = null;
    if (first === "skills") item = more.length > 1 ? { kind: "skill", name: more[0] } : null;
    else if (first === "agents") item = rest.endsWith(".md") ? { kind: "agent", name: more.join("/").slice(0, -3) } : null;
    else if (first !== "mcp.json" && first !== "mcp.local.json") item = { kind: "memory", name: rest };
    if (item && sentName(item.kind, item.name, project)) items.set(`${item.kind}/${item.name}`, item);
  }
  return [...items.values()];
}

/**
 * Where a skill, agent or memory file goes on this computer: a skill's folder, or a file's path;
 * null for a name that would leave its folder.
 */
function targetOf({ kind, name }, { root, claudeDir }) {
  const own = (...segments) => join(root ?? claudeDir, ...(root ? [".claude"] : []), ...segments);
  if (kind === "skill") return join(own("skills"), name);
  if (kind === "agent") return inside(own("agents"), `${name}.md`);
  const [first, ...rest] = name.split("/");
  if (first === "rules") return inside(own("rules"), ...rest);
  if (first === "memory" && root) return inside(join(claudeDir, "projects", sessionFolderName(root), "memory"), ...rest);
  return join(root ?? claudeDir, name);
}

/** Whether an item is on this computer already: a skill as a folder with its SKILL.md, a file as anything at its path. */
const presentAt = async (target, kind) => (kind === "skill" ? isFile(join(target, "SKILL.md")) : (await lstat(target).catch(() => null)) !== null);

const sha256 = (content) => createHash("sha256").update(content).digest("hex");

/** Writes one file into place; "exists" when one is there already and `force` is not set, "link" when the target is a link. */
async function placeFile(content, target, force) {
  const there = await lstat(target).catch(() => null);
  if (there?.isSymbolicLink()) return "link";
  if (there && !force) return "exists";
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
  return "copied";
}

/** Whether every file of the backup's copy of a skill is in its folder here, byte for byte. */
async function sameFiles(target, files) {
  for (const file of files) {
    const there = await readFile(join(target, ...file.segments)).catch(() => null);
    if (!there?.equals(file.content)) return false;
  }
  return true;
}

const ENVIRONMENTS = [
  ["package.json", "npm install"],
  ["requirements.txt", "pip install -r requirements.txt"],
  ["pyproject.toml", "pip install . (or uv sync)"],
  ["playwright.config.ts", "npx playwright install"],
  ["playwright.config.js", "npx playwright install"],
];

/** The environments a restored skill folder names, each with the command that rebuilds it. */
async function environmentsOf(folder) {
  const hints = [];
  for (const [file, command] of ENVIRONMENTS) if (await isFile(join(folder, file))) hints.push(`${file} (${command})`);
  return hints;
}

/** Refuses a project whose `.claude` or the folder written into is a link: a cloned repository can carry one that points anywhere. */
async function checkProjectFolder(root, sub) {
  await checkProjectSkills(root);
  const path = join(root, ".claude", sub);
  if ((await lstat(path).catch(() => null))?.isSymbolicLink()) throw new Error(`${path} is a link, so a file could land outside the project.`);
}

/** The name a SKILL.md's frontmatter gives, when a command can print it as it is; null otherwise. */
async function skillMdName(mirror, entry, budget) {
  if (!regular(entry)) return null;
  const text = (await blobOf(mirror, entry, budget)).toString("utf8");
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const name = /^name:[ \t]*["']?([^"'\r\n]*?)["']?[ \t]*$/m.exec(front)?.[1];
  return name && SKILL_NAME_RE.test(name) ? name : null;
}

/**
 * The `npx skills add` command of a skill from a repository, under the name its SKILL.md gives in the
 * backup: the skills CLI matches on that name, which can differ from the folder's (react:components
 * installs as react-components). Globally it adds -g, without which the skills CLI installs into the
 * folder it runs in, and -y.
 */
async function skillCommand(command, name, { mirror, tree, budget, place, scope }) {
  const named = await skillMdName(mirror, tree.get(`${place}/skills/${name}/SKILL.md`), budget);
  const renamed = named && / --skill \S+$/.test(command) ? command.replace(/ --skill \S+$/, () => ` --skill ${named}`) : command;
  return scope === "global" ? `${renamed} -g -y` : renamed;
}

/**
 * One item of a copy, in one place: files from the backup are written into Claude Code's folders,
 * once they match what the source reported (or the user takes the backup's copy) and hold nothing
 * that looks like a secret, and what a command installs, a plugin, a skill from a repository or an
 * MCP server, is answered as that command for Claude Code or the user to run. Nothing is run here.
 */
async function restoreItem(item, { mirror, tree, budget, place, scope, root, claudeDir, force, dryRun, allowed, takeBackup, fromBackup }) {
  // A file that looks like it holds a secret is copied only as the source's user allowed it, byte for byte.
  const secretIn = (path, content) => {
    const found = findSecret(content.toString("utf8"));
    return found && allowed.get(path) !== sha256(content) ? found : null;
  };
  const { kind, name } = item;
  if (item.tracked) return { outcome: "repository" };
  if (kind === "plugin" || (kind === "skill" && item.install && !fromBackup.has(name))) {
    const command = item.install?.command;
    if (typeof command !== "string") return { outcome: "missing" };
    if (!(kind === "plugin" ? PLUGIN_RE : NPX_SKILLS_RE).test(command)) return { outcome: "odd-command", command };
    if (kind === "plugin") return { outcome: "command", command, plugin: true };
    return { outcome: "command", command: await skillCommand(command, name, { mirror, tree, budget, place, scope }), inBackup: tree.has(`${place}/skills/${name}/SKILL.md`) };
  }
  if (!["skill", "mcp", "memory", "agent"].includes(kind)) return { outcome: "unknown-kind" };
  if (!sentName(kind, name, scope === "project")) return { outcome: "unsendable" };
  if (kind === "mcp") {
    const local = await readJsonBlob(mirror, tree.get(`${place}/mcp.local.json`), budget);
    const shared = await readJsonBlob(mirror, tree.get(`${place}/mcp.json`), budget);
    const holds = (json) => json?.mcpServers && typeof json.mcpServers === "object" && Object.hasOwn(json.mcpServers, name);
    const fromLocal = holds(local);
    const server = fromLocal ? local.mcpServers[name] : holds(shared) ? shared.mcpServers[name] : null;
    if (!server || typeof server !== "object") return { outcome: "missing" };
    const json = JSON.stringify(server);
    const claudeScope = scope === "global" ? "user" : fromLocal ? "local" : "project";
    const review = [...oddReferencesIn(json), ...("headersHelper" in server ? ["headersHelper, a command that fetches a credential"] : [])];
    return { outcome: "command", command: `claude mcp add-json ${name} '${json.replaceAll("'", "'\\''")}' --scope ${claudeScope}`, placeholders: placeholdersIn(json), review };
  }
  if (kind === "skill") {
    if (name === RESERVED_SLUG) return { outcome: "reserved" };
    const prefix = `${place}/skills/${name}/`;
    const files = [];
    for (const [path, entry] of tree) {
      if (!path.startsWith(prefix)) continue;
      if (!regular(entry)) return { outcome: "link", path };
      const content = await blobOf(mirror, entry, budget);
      const found = secretIn(path, content);
      if (found) return { outcome: "secret", path, line: found.line, kind: found.kind };
      files.push({ segments: path.slice(prefix.length).split("/"), content, executable: entry.mode === "100755" });
    }
    if (!files.length) return { outcome: "missing" };
    if (root) await checkProjectFolder(root, "skills");
    const skills = join(root ?? claudeDir, ...(root ? [".claude"] : []), "skills");
    const target = targetOf(item, { root, claudeDir });
    if ((await lstat(target).catch(() => null)) && !force) {
      // A folder without its SKILL.md is not a skill Claude Code loads, so it is not "there already".
      if (!(await isFile(join(target, "SKILL.md")))) return { outcome: "incomplete", target };
      return { outcome: "exists", target, same: await sameFiles(target, files) };
    }
    if (dryRun) return { outcome: "copied", target };
    try {
      await installPulled(skills, { slug: name, files }, force);
    } catch (error) {
      if (/is there already/.test(error.message)) return { outcome: "exists", target, same: false };
      throw error;
    }
    if (!(await isFile(join(target, "SKILL.md")))) return { outcome: "vanished", target };
    return { outcome: "copied", target, environments: await environmentsOf(target) };
  }
  if (kind === "agent" && root) await checkProjectFolder(root, "agents");
  if (kind === "memory" && name.startsWith("rules/") && root) await checkProjectFolder(root, "rules");
  const path = kind === "agent" ? `${place}/agents/${name}.md` : `${place}/${name}`;
  const target = targetOf(item, { root, claudeDir });
  const entry = tree.get(path);
  if (!entry) return { outcome: "missing" };
  if (!regular(entry)) return { outcome: "link", path };
  if (!target) return { outcome: "unsendable" };
  const content = await blobOf(mirror, entry, budget);
  // The site holds the file's hash as the source reported it: a copy that differs is taken only on the user's word.
  const differs = Boolean(item.hash) && sha256(content) !== item.hash;
  if (differs && !takeBackup) return { outcome: "differs" };
  const found = secretIn(path, content);
  if (found) return { outcome: "secret", path, line: found.line, kind: found.kind };
  const there = await lstat(target).catch(() => null);
  if (there && !force && !there.isSymbolicLink()) return { outcome: "exists", target, same: (await readFile(target).catch(() => null))?.equals(content) === true };
  if (dryRun) return { outcome: there?.isSymbolicLink() ? "link" : "copied", target, differs };
  return { outcome: await placeFile(content, target, force), target, differs };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Whether this computer may take the backup from the repository the site names: it is the one this
 * computer backs up to, the user named it with --repo, or the user says yes at the terminal. The
 * site's word alone is not enough: a key that could write it could name another repository.
 */
async function trustedRepo(repo, source, config, flags) {
  if (config?.backup?.repo === repo.name) return true;
  if (typeof flags.repo === "string") return parseBackupRepo(flags.repo)?.name === repo.name;
  if (!interactive()) return false;
  return /^y(es)?$/i.test(await ask(`The site names ${source.device.name}'s backup as ${repo.name}. Clone it and restore from it? [y/N] `));
}

/** What one restored item came to, as a line. */
function describe(result, label, source, dryRun) {
  switch (result.outcome) {
    case "copied":
      return `${dryRun ? "would copy" : "copied"} ${label} to ${result.target}${result.differs ? ` (the backup's copy, which is not the one ${source.device.name} last reported)` : ""}`;
    case "exists":
      return `kept ${label}: ${result.target} is there already and differs from the backup's copy (run again with --force to replace it)`;
    case "incomplete":
      return `${label}: ${result.target} has no SKILL.md, so Claude Code does not load it: ${ANTIVIRUS}. Run again with --force to copy it again`;
    case "vanished":
      return `copied ${label} to ${result.target}, but its SKILL.md is gone already: ${ANTIVIRUS}`;
    case "odd-command":
      return `${label}: its install command is not one this tool hands over (${result.command.slice(0, 80)}); install it from the site's page`;
    case "repository":
      return `${label}: tracked by the project's git; pull the repository to bring it`;
    case "unsendable":
      return `${label}: not a name a sync sends from this place; dismiss the task on the site`;
    case "unknown-kind":
      return `${label}: not a kind this tool restores`;
    case "reserved":
      return `${label}: the skillcellar skill itself; run skillcellar skill to update it`;
    case "link":
      return result.path ? `${label}: ${result.path} is a link in the backup, which is not restored` : `kept ${label}: ${result.target} is a link`;
    case "secret":
      return `${label}: ${result.path}:${result.line} in the backup looks like ${result.kind}; not restored`;
    case "differs":
      return `${label}: the backup's copy is not the one ${source.device.name} last reported (it changed after that sync, or in the backup since). If the backup is yours as you left it, run again with --take-backup to copy it`;
    default:
      return `${label}: not in the backup`;
  }
}

/**
 * Carries out the copy tasks of the plan whose source has a backup: refuses a public repository and
 * one this computer was not told to trust, fetches the backup into a bare mirror with the user's own
 * git, reads the commit the site recorded, writes skills, memory files and agents into place, and
 * lists the commands left to run. Answers the project folders it restored, whatever was missing there, so a sync reads them and closes their tasks.
 */
export async function runRestore({ plan, claudeDir, config, flags, version, print, warn }) {
  const force = flags.force === true;
  const dryRun = flags["dry-run"] === true;
  const takeBackup = flags["take-backup"] === true;
  const fromBackup = new Set(Array.isArray(flags["from-backup"]) ? flags["from-backup"] : []);
  const from = typeof flags.from === "string" ? flags.from.trim().toLowerCase() : null;
  const folders = new Set();
  const wanted = (plan.tasks ?? []).filter(
    (task) => task.action === "copy" && task.copy && (!from || task.copy.from.device.slug === from || task.copy.from.device.name.toLowerCase() === from),
  );
  if (!wanted.length) {
    print(from ? `No copy task from ${flags.from} waits for ${plan.device.name}.` : `No copy task waits for ${plan.device.name}.`);
    return { folders };
  }
  const bySource = new Map();
  for (const task of wanted) bySource.set(task.copy.from.device.id, [...(bySource.get(task.copy.from.device.id) ?? []), task]);

  const commands = [];
  const environments = [];
  // Two tasks can name one item in one place, such as a copy of it and a copy of everything there: it is brought over once.
  const done = new Set();
  let copied = 0;
  for (const tasks of bySource.values()) {
    const source = tasks[0].copy.from;
    if (!source.backup) {
      warn(`No backup of ${source.device.name} yet: run skillcellar backup there, then skillcellar restore here again. Its ${plural(tasks.length, "copy task")} wait.`);
      continue;
    }
    const repo = parseBackupRepo(source.backup.repo, flags.ssh === true || config?.backup?.ssh === true);
    if (!repo) {
      warn(`The site names ${source.device.name}'s backup as ${source.backup.repo}, which is not a GitHub repository. Its tasks wait.`);
      continue;
    }
    if (!(await trustedRepo(repo, source, config, flags))) {
      warn(`Not restored: the site names ${source.device.name}'s backup as ${repo.name}, which this computer does not back up to. Check it is yours, then run skillcellar restore --repo ${repo.name}.`);
      continue;
    }
    await refusePublic(repo, version);
    const mirror = await ensureMirror(repo);
    const commit = source.backup.commit;
    const known = await git(["--git-dir", mirror, "cat-file", "-e", `${commit}^{commit}`]).then(() => true, () => false);
    if (!known) {
      warn(`The backup's commit ${commit.slice(0, 7)} is not in ${repo.name}: run skillcellar backup on ${source.device.name} again, then restore here. Its tasks wait.`);
      continue;
    }
    const budget = { files: 0, bytes: 0 };
    const tree = await treeAt(mirror, commit);
    const found = await deviceFolder(mirror, tree, source.device, budget);
    if (!found) {
      warn(`${repo.name} at ${commit.slice(0, 7)} holds no backup of ${source.device.name}. Run skillcellar backup there, then restore here again.`);
      continue;
    }
    const listed = Array.isArray(found.manifest?.allowed) ? found.manifest.allowed : [];
    const allowed = new Map(listed.filter((entry) => typeof entry?.path === "string" && typeof entry.sha256 === "string").map((entry) => [`${found.folder}/${entry.path}`, entry.sha256]));
    print(`${dryRun ? "Would restore" : "Restoring"} from ${source.device.name}'s backup, ${repo.name} at ${commit.slice(0, 7)}:`);
    // What any task names in a place, so the backup's other items there are told apart from them.
    const reported = new Set(
      tasks.flatMap((task) => {
        const place = placeFolder(found, task);
        return place ? task.copy.items.map((item) => `${place}/${item.kind}/${item.name}`) : [];
      }),
    );
    for (const task of tasks) {
      const where = task.project ? `in ${task.project.name}` : "globally";
      if (task.problem) {
        print(`  ${where}: ${task.problem} Dismiss the task on the site.`);
        continue;
      }
      if (task.project && !task.folder) {
        print(`  ${where}: no folder of ${task.project.name} that Claude Code knows on this computer. If you cloned it, run skillcellar restore inside the clone.`);
        continue;
      }
      const place = placeFolder(found, task);
      if (!place) {
        print(`  ${where}: the backup holds nothing for this place.`);
        continue;
      }
      if (task.folder && !dryRun) folders.add(task.folder);
      const context = { mirror, tree, budget, place, scope: task.scope, root: task.folder, claudeDir, force, dryRun, allowed, takeBackup, fromBackup };
      let inPlace = 0;
      const bring = async (item, note = "") => {
        const label = `${item.kind} ${item.name}`;
        const key = `${place}/${label}`;
        if (done.has(key)) {
          print(`  ${label}: brought over above`);
          return;
        }
        done.add(key);
        const result = await restoreItem(item, context);
        if (result.outcome === "command") {
          commands.push({ task: where, label, ...result });
          return;
        }
        if (result.outcome === "exists" && result.same) {
          inPlace += 1;
          return;
        }
        if (result.outcome === "copied") {
          copied += 1;
          for (const hint of result.environments ?? []) environments.push(`${item.name} has ${hint}`);
        }
        print(`  ${describe(result, label, source, dryRun)}${note}`);
      };
      if (!task.copy.items.length) print(`  ${where}: nothing left to copy; the next sync closes the task.`);
      for (const item of task.copy.items) await bring(item);
      // A copy of everything also finds what the backup holds that the source's last sync did not report.
      if (!task.item) {
        const unlisted = [];
        for (const item of backupItems(tree, place, task.scope === "project")) {
          if (reported.has(`${place}/${item.kind}/${item.name}`)) continue;
          const target = targetOf(item, { root: task.folder, claudeDir });
          if (target && !(await presentAt(target, item.kind))) unlisted.push(item);
        }
        if (unlisted.length && !takeBackup) {
          print(
            `  ${where}: ${plural(unlisted.length, "item")} in the backup that ${source.device.name}'s last sync did not report (added after that sync, or removed before it): ${unlisted.map((item) => `${item.kind} ${item.name}`).join(", ")}. Run again with --take-backup to copy ${unlisted.length === 1 ? "it" : "them"}.`,
          );
        }
        if (takeBackup) for (const item of unlisted) await bring(item, ` (in the backup, not in ${source.device.name}'s last sync)`);
      }
      if (inPlace) print(`  ${where}: ${plural(inPlace, "item")} already in place, the same as in the backup.`);
    }
  }
  if (commands.length) {
    print("To run, each in the folder of its task (a command with a ${NAME} placeholder, or one marked for review, is for the user to run):");
    for (const entry of commands) {
      const notes = [...(entry.placeholders?.length ? [`needs ${entry.placeholders.join(", ")}`] : []), ...(entry.review?.length ? [`review: ${entry.review.join(", ")}`] : [])];
      print(`  ${entry.task}: ${entry.command}${notes.length ? `   (${notes.join("; ")})` : ""}`);
    }
    if (commands.some((entry) => entry.inBackup)) {
      print("If npx skills add finds no matching skill, the skill has left its repository: run skillcellar restore --from-backup <name> to copy the backup's copy instead.");
    }
    if (commands.some((entry) => entry.plugin)) {
      print("If /plugin install says the plugin is not in its marketplace, the marketplace was renamed after the old computer added it: install the plugin under the name /plugin marketplace list shows for it.");
    }
  }
  if (environments.length) print(`Rebuild: ${environments.join("; ")}.`);
  if (!dryRun) print(`${copied ? `Copied ${plural(copied, "item")}. ` : ""}Run skillcellar sync to close the tasks that are done.`);
  return { folders };
}
