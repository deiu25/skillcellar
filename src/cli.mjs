import { readFile, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ApiError, call } from "./api.mjs";
import { parseBackupRepo, runBackup } from "./backup.mjs";
import { describeCheck } from "./check.mjs";
import { configPath, readConfig, writeConfig } from "./config.mjs";
import { findProjects } from "./places.mjs";
import { describePlan, localPlan, projectIdentity } from "./plan.mjs";
import { applyPlaybook, cautionLine, describeStatus, readPlaybook } from "./playbook.mjs";
import { findProject, trackedFiles } from "./project.mjs";
import { ask, askSecret, firstLine, interactive } from "./prompt.mjs";
import { checkProjectSkills, installPulled, PULL_REF_RE, readPulled } from "./pull.mjs";
import { describeRecommendations, readRecommendations } from "./recommend.mjs";
import { runRestore } from "./restore.mjs";
import { accountItems, readJson, scanGlobal, scanProject } from "./scan.mjs";
import { installSkill, skillFolder, skillState } from "./skill.mjs";
import { detectTech, loadRules, techChoice, techServed } from "./tech.mjs";

const DEFAULT_SITE = "https://skillcellar.com";
const VERSION = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
// One sync takes the global place and up to this many projects, and this many items in all: the
// site's SYNC_PLACES_MAX less one, and its SYNC_ITEMS_TOTAL_MAX.
const PROJECTS_PER_SYNC = 299;
const ITEMS_PER_SYNC = 5000;
// The skills and plugins one sync takes from the claude.ai account: the site's ACCOUNT_ITEMS_MAX.
const ACCOUNT_ITEMS_PER_SYNC = 200;

const help = () => `skillcellar ${VERSION}: keeps your SkillCellar library's list of what this computer has installed,
and hands Claude Code the tasks you queue for it on the site.

Usage:
  skillcellar login [--device <name>] [--site <url>]
      Sign in with an API key from <site>/dashboard/keys, and choose which of your devices this
      computer is, or name a new one. Then offers to install Claude Code's skillcellar skill.
  skillcellar sync [--project <name>] [--dry-run]
      Report what this computer has, globally and in every project Claude Code knows: skills,
      plugins, MCP servers, memory files and agents, by name and hash, in one request. The site
      closes the tasks it then finds done. The skills and plugins Claude Code downloads from your
      claude.ai account are reported apart, by name only.
      --project <name>  report only the project you are in, under this name
      --dry-run         print what would be sent, and send nothing
  skillcellar plan [--json]
      List the tasks waiting for this computer, each with how to carry it out and, for a project,
      its folder here.
  skillcellar check [--json]
      List what this computer has that its source has moved past, as the site last synced it: a
      skill npx skills installed globally whose folder changed in its repository, a plugin whose
      marketplace declares another version, a skill from the site that is an older version of
      it; each with the command that updates it, then what the site cannot check.
  skillcellar pull <username>/<name> [--scope global|project] [--force]
      Install a skill from the site: one you wrote (<name> alone will do), one you bought, or a free
      Community skill, into ~/.claude/skills/<name>, or with --scope project into the skills folder
      of the project you are in. --force replaces a folder of that name.
  skillcellar playbook apply <username>/<name> [--global] [--dry-run] [--force] [--yes]
      Apply a playbook: one of yours (<name> alone will do) or one published in Community. Writes
      its skill into the project's .claude/skills/playbook-<name>, or ~/.claude/skills with --global,
      pulls the skills it uses from the site that this computer lacks, and prints an install prompt
      for the ones from elsewhere, whose installers it never runs. It writes nothing outside those
      skills folders, and keeps a folder that is there already unless you add --force. Someone
      else's playbook writes only after a yes at the terminal, or with --yes.
      --dry-run         list the files it would write, and write nothing
      --yes             write someone else's playbook without asking, once you have read what it writes
  skillcellar playbook status <username>/<name> [--global] [--json]
      List which of a playbook's skills this computer has, in the project you are in and globally
      (only globally with --global): installed, outdated with the command that updates it, or
      missing with how to install it. It reads this computer as sync does, and the site keeps none of it.
  skillcellar recommend [--json]
      List the catalog's skills, plugins and MCP servers that fit the project you are in, by the
      technologies this computer finds in it, leaving out what it has there or globally: each grouped
      pick with why, its install command and its page. It needs technologies on, sends the names of the
      skills, plugins and MCP servers sync would report here and globally, with where each skill or
      plugin came from, and the site keeps none of it. --json prints the site's answer as JSON,
      with the project's name and its folder here.
  skillcellar skill
      Install or update the skillcellar skill, which tells Claude Code how to carry out your tasks.
  skillcellar tech [on|off]
      Turn on or off reporting each project's technologies at sync and recommend, such as nextjs or
      postgres: this computer checks your projects against the site's public list at <site>/tech.json
      and sends only the ids that match, never a package's name, a file or a path. Off, the next
      sync of the whole computer removes the ones the site has. Alone, it says which it is.
  skillcellar backup [--repo <owner>/<repo>] [--ssh] [--allow <file>] [--dry-run]
      Push this computer's memory files, rules, agents, MCP config (every env and header value,
      address credential and key-like argument replaced by a \${NAME} placeholder) and skills'
      source files to a private GitHub repository you own, with your own git. It stops on anything
      that looks like a secret and refuses a public repository. --repo is remembered; --ssh clones
      and pushes over SSH; --allow <file> pushes a file you have read despite a finding in it,
      and once pushed is remembered while the file stays the same; --dry-run lists what would go.
  skillcellar restore [--from <device>] [--repo <owner>/<repo>] [--ssh] [--force] [--take-backup]
                     [--from-backup <skill>] [--dry-run]
      Carry out the copy tasks waiting for this computer: fetch the other computer's backup, write
      its skills, memory files and agents into place, and list the commands left to run. A backup
      in a repository this computer does not back up to is taken only with --repo, or a yes at the
      terminal. Each project folder it restores is remembered, so sync reports it from then on.
      --force           replace a folder or file that is there already
      --take-backup     copy a file whose backup copy is not the one the other computer last
                        reported, and what the backup holds that its last sync did not report
      --from-backup <skill>  copy this skill from the backup instead of printing its install
                        command, for one that has left its repository

login reads the key from SKILLCELLAR_API_KEY when it is set, else from the terminal or the first
line piped in. The key and the device are kept in ${configPath()}, written with mode 0600.`;

/** A mistake in how the command was called: printed with the usage, exit code 2. */
class UsageError extends Error {}

/** The site's origin: an https address, or http on this computer for development. */
function siteOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return (url.protocol === "https:" || local) && !url.username && !url.password ? url.origin : null;
}

/** The device a name gives: a new one, or the account's device of that name. */
async function namedDevice(site, key, name) {
  try {
    return (await call(site, key, "POST", "/api/v1/devices", { name }, VERSION)).device;
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && error.body?.device) return error.body.device;
    throw error;
  }
}

/** Asks which of the account's devices this computer is, or for a new one's name, offering the computer's own. */
async function chooseDevice(site, key, devices, print) {
  if (!interactive()) throw new UsageError("Choose this computer's device with --device <name>.");
  let choice = devices.length + 1;
  if (devices.length) {
    print("Which of your devices is this computer?");
    devices.forEach((device, index) => print(`  ${index + 1}) ${device.name}`));
    print(`  ${devices.length + 1}) A new device`);
    choice = Number(await ask(`Choose 1-${devices.length + 1}: `));
    if (!Number.isInteger(choice) || choice < 1 || choice > devices.length + 1) throw new UsageError("Choose one of the numbers listed.");
  }
  if (choice <= devices.length) return devices[choice - 1];
  // The computer's name is sent only when the user takes it.
  const suggested = plain(hostname());
  const name = (await ask(`Name this computer (Enter for "${suggested}"): `)) || suggested;
  return (await call(site, key, "POST", "/api/v1/devices", { name }, VERSION)).device;
}

/** Claude Code's own folder: CLAUDE_CONFIG_DIR when it is set, else ~/.claude. */
const claudeFolder = (home) => process.env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");

/** Stops a command that reads this computer when Claude Code's folder is not there: read from the wrong one, it would find nothing. */
async function checkClaudeFolder(claudeDir) {
  if (!(await stat(claudeDir).catch(() => null))?.isDirectory()) {
    throw new Error(`There is no Claude Code folder at ${claudeDir}. Set CLAUDE_CONFIG_DIR to the one Claude Code uses.`);
  }
}

/** The saved login and its site, for a command that calls the site. */
async function signedIn() {
  const config = await readConfig();
  if (!config) throw new Error("Run skillcellar login first.");
  const site = siteOrigin(config.site);
  if (!site) throw new Error(`The saved site, ${config.site}, is not an https address. Run skillcellar login again.`);
  return { config, site };
}

/** Offers to install or update the skillcellar skill, which only a yes at the terminal writes. */
async function offerSkill(print) {
  const claudeDir = claudeFolder(homedir());
  const state = await skillState(claudeDir);
  if (state === "current") return;
  const verb = state === "missing" ? "Install" : "Update";
  const yes = interactive() && /^y(es)?$/i.test(await ask(`${verb} the skillcellar skill, so Claude Code can carry out the tasks you queue on the site? It goes in ${skillFolder(claudeDir)}. [y/N] `));
  if (yes) print(`${verb === "Install" ? "Installed" : "Updated"} the skillcellar skill in ${await installSkill(claudeDir)}.`);
  else print(`The skillcellar skill is not ${state === "missing" ? "installed" : "up to date"}; run skillcellar skill to ${verb.toLowerCase()} it.`);
}

/** The one question that turns technologies on: nothing about them leaves this computer before a yes. */
const techQuestion = (site) =>
  `Also report each project's technologies, such as nextjs or postgres, so SkillCellar can show what fits each project? This computer checks your projects against the site's public list at ${new URL(site).host}/tech.json and sends only the ids that match, never a package's name, a file or a path. Change it any time with skillcellar tech on or off. [y/N] `;

const askTech = async (site) => /^y(es)?$/i.test(await ask(techQuestion(site)));

/** What turning technologies on or off just did, in one line. */
const techSaved = (tech, site) =>
  tech === "on" ? `Technologies on: sync and recommend send your projects' technologies as ids from ${new URL(site).host}/tech.json.` : "Technologies off: run skillcellar tech on to report them.";

async function login(flags, print) {
  const site = siteOrigin(flags.site ?? process.env.SKILLCELLAR_URL ?? DEFAULT_SITE);
  if (!site) throw new UsageError("--site must be an https address, such as https://skillcellar.com, or http on this computer for development.");
  const key = process.env.SKILLCELLAR_API_KEY?.trim() || (interactive() ? await askSecret(`API key (create one at ${site}/dashboard/keys): `) : await firstLine());
  if (!/^[A-Za-z0-9_]{1,200}$/.test(key)) throw new Error(`That is not an API key. Create one at ${site}/dashboard/keys.`);
  const library = await call(site, key, "GET", "/api/v1/library", undefined, VERSION);
  const device = flags.device !== undefined ? await namedDevice(site, key, flags.device) : await chooseDevice(site, key, library.devices ?? [], print);
  // A backup repository remembered for this site stays remembered across sign-ins, and the folders a restore wrote into always.
  const earlier = await readConfig().catch(() => null);
  const backup = earlier?.site === site && earlier.backup ? { backup: earlier.backup } : {};
  const folders = Array.isArray(earlier?.folders) ? { folders: earlier.folders } : {};
  // So is the answer about technologies, which is this site's to know.
  const tech = earlier?.site === site && typeof earlier.tech === "string" ? { tech: earlier.tech } : {};
  const saved = { site, key, device: { id: device.id, slug: device.slug, name: device.name }, ...backup, ...folders, ...tech };
  await writeConfig(saved);
  const who = library.account?.email ? ` as ${library.account.email}` : "";
  print(`Signed in to ${new URL(site).host}${who}. This computer syncs as ${device.name}.`);
  await offerSkill(print);
  // Asked here as well: a sync Claude Code runs has no terminal to ask at.
  if (!tech.tech && interactive()) {
    const on = (await askTech(site)) ? "on" : "off";
    await writeConfig({ ...saved, tech: on });
    print(techSaved(on, site));
  }
}

const plural = (n, word, words = `${word}s`) => `${n} ${n === 1 ? word : words}`;

const KINDS = [
  ["skill", "skill"],
  ["plugin", "plugin"],
  ["mcp", "MCP server"],
  ["memory", "memory file"],
  ["agent", "agent"],
];

/** What a payload holds by kind ("3 skills, 1 plugin"), or "nothing installed". */
function kindCounts(payload) {
  const items = payload.places.flatMap((place) => place.items);
  const counts = KINDS.flatMap(([kind, word]) => {
    const n = items.filter((item) => item.kind === kind).length;
    return n ? [plural(n, word)] : [];
  });
  return counts.join(", ") || "nothing installed";
}

/** One line on what a sync reported and changed. */
function summary(payload, result, deviceName, whole) {
  const projects = whole ? plural(result.projects.length, "project") : (result.projects[0] ?? "no project");
  const changes = [result.added && `${result.added} new`, result.removed && `${result.removed} no longer there`].filter(Boolean);
  const manual =
    result.skipped === 1
      ? " 1 was marked by hand already; that mark stays as it is."
      : result.skipped
        ? ` ${result.skipped} were marked by hand already; those marks stay as they are.`
        : "";
  return `Synced ${deviceName}, globally and in ${projects}: ${kindCounts(payload)}.${changes.length ? ` Since the last sync: ${changes.join(", ")}.` : ""}${manual}`;
}

/** One line on what the computer has from its claude.ai account, or why it has nothing. */
function accountLine(account) {
  if (account.signIn === "other") return "Nothing from a claude.ai account: Claude Code is signed in another way here (an API key, Bedrock, Vertex or Foundry).";
  if (!account.synced) return "Nothing from your claude.ai account yet: Claude Code has not downloaded its skills and plugins here.";
  const n = (kind) => account.items.filter((item) => item.kind === kind).length;
  return `From your claude.ai account, listed apart: ${plural(n("skill"), "skill")} and ${plural(n("plugin"), "plugin")}.`;
}

/**
 * Where Claude Code keeps its user settings, MCP servers and the projects it knows: ~/.claude.json,
 * or .claude.json in CLAUDE_CONFIG_DIR when that is set.
 */
const claudeJsonPath = (home) => (process.env.CLAUDE_CONFIG_DIR?.trim() ? join(process.env.CLAUDE_CONFIG_DIR.trim(), ".claude.json") : join(home, ".claude.json"));

/** The tasks a sync closed, in one line. */
function closedLine(closed) {
  const verb = (task) => (task.action === "remove" ? "removed" : task.action === "copy" ? "copied" : "installed");
  const done = closed.map((task) => `${verb(task)} ${task.name ?? "everything"} ${task.project ? `in ${task.project}` : "globally"}`);
  return `Closed ${plural(closed.length, "task")}: ${done.join("; ")}.`;
}

async function sync(flags, print, warn) {
  const home = homedir();
  const claudeDir = claudeFolder(home);
  const dryRun = flags["dry-run"] === true;
  const config = await readConfig();
  if (!config && !dryRun) throw new Error("Run skillcellar login first.");
  const site = config ? siteOrigin(config.site) : null;
  if (config && !site) throw new Error(`The saved site, ${config.site}, is not an https address. Run skillcellar login again.`);
  // Read from the wrong folder, a sync would report nothing and remove what the last one reported.
  await checkClaudeFolder(claudeDir);

  // Technologies go only after a yes, and only to a site that serves its list: one without it gets
  // the payload it always had, and keeps what it holds.
  const choice = await techChoice(config?.tech, Boolean(config) && !dryRun && interactive(), () => askTech(site));
  if (choice.asked) {
    await writeConfig({ ...config, tech: choice.tech });
    print(techSaved(choice.tech, site));
  }
  // Taking them back needs no rules, only a site that serves the list, whatever its version.
  const rules = choice.tech === "on" && site ? await loadRules(site, VERSION) : null;
  const clearing = choice.tech === "clearing" && site !== null && (await techServed(site, VERSION));
  if (site && ((choice.tech === "on" && !rules) || (choice.tech === "clearing" && !clearing))) {
    warn(`Technologies not ${choice.tech === "on" ? "reported" : "removed"} this time: ${new URL(site).host}/tech.json could not be read. The site keeps what it had.`);
  }
  const reportTech = rules !== null;

  const claudeJson = (await readJson(claudeJsonPath(home))) ?? {};
  const cwd = process.cwd();
  const whole = flags.project === undefined;
  let projects = await findProjects({ home, claudeDir, claudeJson, cwd, restored: config?.folders });
  if (!whole) {
    const here = await findProject(cwd, home);
    if (!here) throw new UsageError("Run sync --project inside the project's folder, not in your home folder.");
    if (!/[A-Za-z0-9]/.test(flags.project)) throw new UsageError("--project needs a letter a–z or a digit 0–9.");
    // Every checkout of the same repository is one project on the site, so all of them go together.
    const same = projects.filter((known) => known.root === here.root || (here.remote && known.remote && projectIdentity(known) === projectIdentity(here)));
    projects = (same.length ? same : [{ ...here, folders: new Set([cwd]) }]).map((known) => ({ ...known, name: flags.project }));
  }

  const global = await scanGlobal({ home, claudeDir, claudeJson });
  const fromAccount = await accountItems({ claudeDir, claudeJson, env: process.env });
  const skipped = [...global.skipped, ...fromAccount.skipped];
  let places = [];
  const empty = [];
  const unread = new Set();
  for (const project of projects) {
    if (!/[A-Za-z0-9]/.test(project.name)) {
      warn(`Not reported: ${project.name} has no letter a–z or digit 0–9 to name its project by. Sync it from its folder with --project <name>.`);
      continue;
    }
    let scanned;
    const tracked = await trackedFiles(project.root);
    try {
      scanned = await scanProject({ root: project.root, folders: [...project.folders], claudeDir, claudeJson, tracked });
    } catch (error) {
      // One project's broken file stops only that project in a sync of the whole computer.
      if (!whole) throw error;
      unread.add(projectIdentity(project));
      warn(`Not reported: ${project.name}, because ${error.message} The site keeps what it had there until a sync can read it.`);
      continue;
    }
    skipped.push(...scanned.skipped);
    // The site keeps a project's technologies only where the device reports something, so a place
    // with nothing lists none; one the CLI could not read lists nothing at all, and keeps what the site had.
    let tech = {};
    if (reportTech) {
      const found = scanned.items.length ? await detectTech(rules, project.root, tracked) : [];
      if (found) tech = { tech: found };
      else warn(`Technologies of ${project.name} not read this time. The site keeps what it had there.`);
    }
    const place = { scope: "project", project: { name: project.name, repo: project.repo, remote: project.remote }, items: scanned.items, ...tech };
    // A complete sync replaces every place on the device, so a project with nothing in it needs no place.
    if (whole && !scanned.items.length) empty.push(place);
    else places.push(place);
  }
  // With a project unread, the sync replaces only the places it sends, so the site keeps the unread
  // one as it was and closes no task there; an empty place is then sent, to empty it. Another
  // checkout of the unread project is left out too, or it would replace the project on its own.
  const complete = whole && !unread.size;
  if (!complete) places = [...places, ...empty].filter((place) => !unread.has(projectIdentity(place.project)));
  if (places.length > PROJECTS_PER_SYNC) {
    throw new Error(`This computer has ${places.length} projects to send, and one sync takes ${PROJECTS_PER_SYNC}. Sync each one you need from its folder with --project <name>.`);
  }
  places.sort((a, b) => (a.project.name < b.project.name ? -1 : a.project.name > b.project.name ? 1 : 0));
  if (skipped.length) {
    warn(
      `Not reported, because its name cannot be sent as it is (up to 128 letters, digits and . _ @ + -, starting with a letter or digit; a plugin's name reads <plugin>@<marketplace>) or its MCP transport is not stdio, http or sse: ${skipped.join(", ")}.`,
    );
  }

  const found = fromAccount.account;
  const account = found.items.length > ACCOUNT_ITEMS_PER_SYNC ? { ...found, items: found.items.slice(0, ACCOUNT_ITEMS_PER_SYNC) } : found;
  if (account !== found) {
    warn(`Reported the first ${ACCOUNT_ITEMS_PER_SYNC} of the ${found.items.length} skills and plugins from your claude.ai account: one sync takes ${ACCOUNT_ITEMS_PER_SYNC}.`);
  }

  const device = config?.device.id ?? null;
  const payload = {
    device,
    complete,
    ...(reportTech || clearing ? { tech: reportTech } : {}),
    account,
    places: [{ scope: "global", project: null, items: global.items }, ...places],
  };
  // A project's technologies and the account's items count as items on the site; past the cap with
  // technologies, the sync goes without them.
  const counted = (withTech) =>
    payload.account.items.length + payload.places.reduce((total, place) => total + place.items.length + (withTech ? (place.tech?.length ?? 0) : 0), 0);
  let items = counted(true);
  if (items > ITEMS_PER_SYNC && counted(false) <= ITEMS_PER_SYNC) {
    payload.places = payload.places.map((place) => Object.fromEntries(Object.entries(place).filter(([key]) => key !== "tech")));
    items = counted(false);
    warn(`Technologies not reported this time: with them, this sync passes the ${ITEMS_PER_SYNC} items one sync takes. The site keeps what it had.`);
  }
  if (items > ITEMS_PER_SYNC) {
    throw new Error(`This computer has ${items} items, and one sync takes ${ITEMS_PER_SYNC}. Sync the projects you need from their folders with --project <name>.`);
  }
  if (dryRun) {
    if (!device) warn("Not signed in: the device is filled in once you run skillcellar login.");
    print(JSON.stringify(payload, null, 2));
    // Counts alone, without a project's name or a server's address, so this line is safe to show;
    // on stderr, so the JSON on stdout still pipes into a parser.
    const projects = payload.places.filter((place) => place.scope === "project" && place.items.length).length;
    warn(`Not sent. A sync would report, globally and in ${plural(projects, "project")}: ${kindCounts(payload)}.`);
    return;
  }
  const result = await call(site, config.key, "POST", "/api/v1/sync", payload, VERSION);
  print(summary(payload, result, config.device.name, whole));
  print(accountLine(account));
  if (reportTech && typeof result.tech === "number") print(`Reported the technologies of ${plural(result.tech, "project")}.`);
  // Taken back everywhere once a sync of the whole computer has gone through.
  if (clearing && complete) {
    await writeConfig({ ...config, tech: "off" });
    print(`Removed this computer's technologies from ${new URL(site).host}.`);
  }
  for (const note of Array.isArray(result.left) ? result.left : []) warn(`Left out ${note}`);
  const closed = Array.isArray(result.closed) ? result.closed : [];
  if (closed.length) print(closedLine(closed));
  if (result.open > 0) print(`${plural(result.open, "task")} still ${result.open === 1 ? "waits" : "wait"} for ${config.device.name}: run skillcellar plan to see ${result.open === 1 ? "it" : "them"}.`);
  else if (closed.length) print(`No task waits for ${config.device.name} now.`);
}

/** Prints this computer's open tasks, with each project task's folder here. */
async function plan(flags, print) {
  const { config, site } = await signedIn();
  const answer = await call(site, config.key, "GET", `/api/v1/plan?device=${encodeURIComponent(config.device.id)}`, undefined, VERSION);
  const home = homedir();
  const claudeDir = claudeFolder(home);
  const projects = (answer.tasks ?? []).some((task) => task.project) ? await knownProjects(home, claudeDir, config) : [];
  // The device's slug as the site has it now: a rename changes the slugs of its folders' projects.
  const local = await localPlan(answer, { claudeDir, projects, deviceSlug: answer.device?.slug ?? config.device.slug });
  if (flags.json) print(JSON.stringify(local, null, 2));
  else for (const line of describePlan(local)) print(line);
}

/** Prints which of this computer's skills and plugins their sources have moved past, as the site checked them. */
async function check(flags, print) {
  const { config, site } = await signedIn();
  const answer = await call(site, config.key, "GET", `/api/v1/check?device=${encodeURIComponent(config.device.id)}`, undefined, VERSION);
  if (flags.json) print(JSON.stringify(answer, null, 2));
  else for (const line of describeCheck(answer)) print(line);
}

/** Installs a skill from the site into the global skills folder, or the project's. */
async function pull(flags, ref, print) {
  if (!ref || !PULL_REF_RE.test(ref)) throw new UsageError("Name the skill as <username>/<name>, or <name> for one of your own.");
  const scope = flags.scope ?? "global";
  if (scope !== "global" && scope !== "project") throw new UsageError("--scope is global or project.");
  const { config, site } = await signedIn();
  const home = homedir();
  let skills = join(claudeFolder(home), "skills");
  if (scope === "project") {
    const here = await findProject(process.cwd(), home);
    if (!here) throw new UsageError("Run pull --scope project inside the project's folder, not in your home folder.");
    await checkProjectSkills(here.root);
    skills = join(here.root, ".claude", "skills");
  }
  const pulled = readPulled(await call(site, config.key, "GET", `/api/v1/pull?ref=${encodeURIComponent(ref)}`, undefined, VERSION));
  print(`Pulled ${ref}, version ${pulled.version}, into ${await installPulled(skills, pulled, flags.force === true)}.`);
}

/**
 * What this computer has globally and, inside a project, there, scanned as a sync scans them, with
 * the project's files its git tracks; the project's are null outside one.
 */
async function scanHere(home, claudeDir, config, here) {
  const claudeJson = (await readJson(claudeJsonPath(home))) ?? {};
  const global = await scanGlobal({ home, claudeDir, claudeJson });
  if (!here) return { global, project: null, tracked: null };
  // The project as a sync reads it: every folder in it Claude Code ran in, as well as this one.
  const known = (await findProjects({ home, claudeDir, claudeJson, cwd: process.cwd(), restored: config.folders })).find((entry) => entry.root === here.root);
  const folders = [...new Set([here.root, ...(known?.folders ?? []), process.cwd()])];
  const tracked = await trackedFiles(here.root);
  return { global, project: await scanProject({ root: here.root, folders, claudeDir, claudeJson, tracked }), tracked };
}

/**
 * The catalog's picks for the project the command runs in, worked out on the site from the
 * technologies found in its files and what this computer has there and globally, of which the site
 * keeps nothing. The ids go only once technologies are on; with --json, the project's folder here is
 * added, which the site never gets.
 */
async function recommend(flags, print, warn) {
  const { config, site } = await signedIn();
  const home = homedir();
  const claudeDir = claudeFolder(home);
  await checkClaudeFolder(claudeDir);
  const here = await findProject(process.cwd(), home);
  if (!here) throw new UsageError("Run recommend inside a project's folder, not in your home folder.");
  const choice = await techChoice(config.tech, interactive(), () => askTech(site));
  if (choice.asked) {
    await writeConfig({ ...config, tech: choice.tech });
    (flags.json ? warn : print)(techSaved(choice.tech, site));
  }
  if (choice.tech !== "on") throw new Error("Recommendations come from a project's technologies, and this computer does not send them. Run skillcellar tech on, then recommend again.");
  const rules = await loadRules(site, VERSION);
  if (!rules) throw new Error(`${new URL(site).host}/tech.json could not be read, or this version cannot read it. Try again in a moment, or run npx skillcellar@latest recommend.`);

  const { global, project, tracked } = await scanHere(home, claudeDir, config, here);
  const tech = await detectTech(rules, here.root, tracked);
  if (!tech) throw new Error(`The technologies of ${here.name} could not be read this time. Try again.`);
  // Only what tells which catalog entry an item is: memory files, agents, hashes and what an MCP server runs stay here.
  const entries = (items) =>
    items.filter((item) => item.kind === "skill" || item.kind === "plugin" || item.kind === "mcp").map(({ kind, name, source, skillPath }) => ({ kind, name, source, skillPath }));
  const body = { tech, global: entries(global.items), project: entries(project.items) };
  const answer = readRecommendations(await call(site, config.key, "POST", "/api/v1/recommend", body, VERSION), site);
  if (flags.json) print(JSON.stringify({ project: { name: here.name, folder: here.root }, ...answer }, null, 2));
  else for (const line of describeRecommendations(answer, here.name)) print(line);
}

/**
 * Applies a playbook to the project the command runs in, or globally, or prints where this
 * computer stands with it. Either way the site checks it against what this computer has now,
 * scanned as a sync scans it, and keeps none of it.
 */
async function playbook(flags, action, ref, print, warn) {
  if (action !== "apply" && action !== "status") throw new UsageError("Run playbook apply <username>/<name>, or playbook status <username>/<name>.");
  if (!ref || !PULL_REF_RE.test(ref)) throw new UsageError("Name the playbook as <username>/<name>, or <name> for one of your own.");
  const { config, site } = await signedIn();
  const home = homedir();
  const claudeDir = claudeFolder(home);
  await checkClaudeFolder(claudeDir);
  const here = flags.global === true ? null : await findProject(process.cwd(), home);
  if (action === "apply" && flags.global !== true && !here) throw new UsageError("Run playbook apply inside the project's folder, or add --global to apply it in ~/.claude/skills.");
  if (action === "apply" && here) await checkProjectSkills(here.root);

  const { global, project } = await scanHere(home, claudeDir, config, here);
  const body = { ref, global: global.items, project: project?.items ?? null, updates: action === "status" };
  const answer = readPlaybook(await call(site, config.key, "POST", "/api/v1/playbook", body, VERSION));

  if (action === "status") {
    if (flags.json) print(JSON.stringify(answer, null, 2));
    else for (const line of describeStatus(answer, here?.name ?? null)) print(line);
    return;
  }
  const caution = cautionLine(answer);
  if (caution) warn(caution);
  const skills = here ? join(here.root, ".claude", "skills") : join(claudeDir, "skills");
  const fetchPull = (pullRef) => call(site, config.key, "GET", `/api/v1/pull?ref=${encodeURIComponent(pullRef)}`, undefined, VERSION);
  // Someone else's playbook writes what its author chose, scripts included: only after a yes.
  const confirm = answer.playbook?.own
    ? null
    : async (files) => {
        if (flags.yes === true) return true;
        if (!interactive()) throw new UsageError("This playbook is someone else's: read what --dry-run lists, then run apply again with --yes.");
        print(`It would write ${files.length === 1 ? "1 file" : `${files.length} files`}:`);
        for (const { path, executable } of files) print(`  ${path}${executable ? " (a program it can run)" : ""}`);
        return /^y(es)?$/i.test(await ask("Write them? [y/N] "));
      };
  const { lines, failed } = await applyPlaybook({ answer, skills, force: flags.force === true, dryRun: flags["dry-run"] === true, fetchPull, confirm });
  for (const line of lines) print(line);
  for (const note of failed) warn(`Not written: ${note}`);
  if (failed.length) throw new Error(`${failed.length === 1 ? "1 skill was" : `${failed.length} skills were`} not written; run playbook apply again once the reason above is fixed.`);
}

/** This computer's projects, as the sync finds them. */
async function knownProjects(home, claudeDir, config) {
  return findProjects({ home, claudeDir, claudeJson: (await readJson(claudeJsonPath(home))) ?? {}, cwd: process.cwd(), restored: config?.folders });
}

/**
 * Backs up this computer to a private GitHub repository the user owns, with their own git, and
 * reports the commit to the site. The repository is remembered from one run to the next.
 */
async function backup(flags, print, warn) {
  const home = homedir();
  const claudeDir = claudeFolder(home);
  const dryRun = flags["dry-run"] === true;
  const config = await readConfig();
  if (!config && !dryRun) throw new Error("Run skillcellar login first.");
  const site = config ? siteOrigin(config.site) : null;
  if (config && !site) throw new Error(`The saved site, ${config.site}, is not an https address. Run skillcellar login again.`);
  await checkClaudeFolder(claudeDir);
  const repoValue = flags.repo ?? config?.backup?.repo;
  if (repoValue === undefined) throw new UsageError("Name the private repository the backup goes to with --repo <owner>/<repo>, once; it is remembered.");
  const repo = parseBackupRepo(repoValue, flags.ssh === true || (flags.repo === undefined && config?.backup?.ssh === true));
  if (!repo) throw new UsageError("--repo takes a GitHub repository as <owner>/<repo>, its https address, or its git@github.com address.");
  // The device's slug as the site has it now: a rename changes the folder the backup goes under.
  const device = config
    ? ((await call(site, config.key, "GET", `/api/v1/plan?device=${encodeURIComponent(config.device.id)}`, undefined, VERSION)).device ?? config.device)
    : { id: null, slug: "this-computer", name: "this computer" };
  const claudeJson = (await readJson(claudeJsonPath(home))) ?? {};
  const projects = await knownProjects(home, claudeDir, config);
  const allowed = (Array.isArray(flags.allow) ? flags.allow : []).map((path) => path.trim()).filter(Boolean);
  // The repository is remembered as soon as a push has gone through, whatever the site answers after,
  // with the files the user allowed despite a finding, each by the hash of what was allowed.
  const remember = (commit, passed = []) => {
    if (!config) return Promise.resolve();
    const kept = passed.length ? { allowed: passed.map(({ file, sha256 }) => ({ file, sha256 })) } : {};
    return writeConfig({ ...config, device: { id: device.id, slug: device.slug, name: device.name }, backup: { repo: repo.name, ssh: repo.ssh, ...kept } });
  };
  const remembered = Array.isArray(config?.backup?.allowed) ? config.backup.allowed : [];
  const commit = await runBackup({ repo, device, claudeDir, claudeJson, projects, trackedOf: trackedFiles, version: VERSION, dryRun, allowed, remembered, print, onPushed: remember });
  if (dryRun || !commit) return;
  const recorded = await call(site, config.key, "POST", "/api/v1/backup", { device: device.id, repo: repo.name, commit }, VERSION);
  const slug = recorded.device?.slug ?? device.slug;
  if (slug !== device.slug) warn(`The site now calls this computer ${recorded.device.name}; the next backup goes under devices/${slug}.`);
}

/** Carries out this computer's copy tasks from the other computers' backups. */
async function restore(flags, print, warn) {
  const { config, site } = await signedIn();
  const home = homedir();
  const claudeDir = claudeFolder(home);
  const answer = await call(site, config.key, "GET", `/api/v1/plan?device=${encodeURIComponent(config.device.id)}`, undefined, VERSION);
  const projects = (answer.tasks ?? []).some((task) => task.project) ? await knownProjects(home, claudeDir, config) : [];
  const plan = await localPlan(answer, { claudeDir, projects, deviceSlug: answer.device?.slug ?? config.device.slug });
  const { folders } = await runRestore({ plan, claudeDir, config, flags, version: VERSION, print, warn });
  // A clone Claude Code has not been opened in yet is otherwise one no sync reads, and its copy task would never close.
  const remembered = Array.isArray(config.folders) ? config.folders : [];
  const added = [...folders].filter((folder) => !remembered.includes(folder));
  if (added.length) await writeConfig({ ...config, folders: [...remembered, ...added] });
}

/**
 * Turns reporting technologies on or off, or says which it is. Off after they were on, the site
 * still has them until a sync of the whole computer takes them back ("clearing").
 */
async function tech(word, print) {
  const { config, site } = await signedIn();
  const host = new URL(site).host;
  if (word === undefined) {
    const state = {
      on: `This computer sends each project's technologies at every sync, and the project's at every recommend, as ids from ${host}/tech.json. Run skillcellar tech off to stop.`,
      clearing: `Technologies are off. The next sync of the whole computer removes this computer's technologies from ${host}.`,
      off: "This computer does not report its projects' technologies. Run skillcellar tech on to start.",
    }[config.tech];
    print(state ?? "Technologies are not reported: you have not been asked yet. A sync or recommend at a terminal asks, or run skillcellar tech on.");
    return;
  }
  if (word !== "on" && word !== "off") throw new UsageError("Run tech on or tech off, or tech alone to see which it is.");
  const next = word === "on" ? "on" : config.tech === "on" || config.tech === "clearing" ? "clearing" : "off";
  await writeConfig({ ...config, tech: next });
  print(next === "clearing" ? `Technologies off: the next sync of the whole computer removes this computer's technologies from ${host}.` : techSaved(next, site));
}

/** Installs or updates the skillcellar skill without asking: the command itself is the yes. */
async function skill(print) {
  const claudeDir = claudeFolder(homedir());
  const state = await skillState(claudeDir);
  if (state === "current") print(`The skillcellar skill in ${skillFolder(claudeDir)} is up to date.`);
  else print(`${state === "missing" ? "Installed" : "Updated"} the skillcellar skill in ${await installSkill(claudeDir)}.`);
}

/**
 * Text as the terminal gets it: without control or format characters, which a site's answer, a
 * folder's name or a backup's file could use to move the cursor, recolour or reorder what follows.
 * Line breaks and tabs stay.
 */
const FORMAT_RE = /\p{Cf}|[\u2028\u2029]/u;
const plain = (text) =>
  Array.from(String(text))
    .filter((char) => {
      const code = char.codePointAt(0);
      return code === 9 || code === 10 || (code >= 32 && code !== 127 && (code < 128 || code >= 160) && !FORMAT_RE.test(char));
    })
    .join("");

/** Runs one command; the exit code: 0 done, 1 failed, 2 called wrongly. */
export async function main(argv, toOut = console.log, toErr = console.error) {
  const print = (text) => toOut(plain(text));
  const warn = (text) => toErr(plain(text));
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        site: { type: "string" },
        device: { type: "string" },
        project: { type: "string" },
        "dry-run": { type: "boolean" },
        json: { type: "boolean" },
        scope: { type: "string" },
        force: { type: "boolean" },
        global: { type: "boolean" },
        yes: { type: "boolean" },
        repo: { type: "string" },
        ssh: { type: "boolean" },
        from: { type: "string" },
        "take-backup": { type: "boolean" },
        "from-backup": { type: "string", multiple: true },
        allow: { type: "string", multiple: true },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (error) {
    warn(`skillcellar: ${error.message}\n\n${help()}`);
    return 2;
  }
  const { values: flags, positionals } = parsed;
  if (flags.version) {
    print(VERSION);
    return 0;
  }
  const [command, ...extra] = positionals;
  if (flags.help || !command) {
    print(help());
    return flags.help ? 0 : 2;
  }
  try {
    // Only pull and tech take an argument, the skill it installs or on or off, and playbook two: what to do, and with which playbook.
    const [action, ref, ...rest] = command === "playbook" ? extra : command === "pull" || command === "tech" ? [undefined, ...extra] : [undefined, undefined, ...extra];
    if (rest.length) throw new UsageError(`Unexpected ${rest.join(" ")}.`);
    if (command === "login") await login(flags, print);
    else if (command === "sync") await sync(flags, print, warn);
    else if (command === "plan") await plan(flags, print);
    else if (command === "check") await check(flags, print);
    else if (command === "pull") await pull(flags, ref, print);
    else if (command === "playbook") await playbook(flags, action, ref, print, warn);
    else if (command === "recommend") await recommend(flags, print, warn);
    else if (command === "skill") await skill(print);
    else if (command === "tech") await tech(ref, print);
    else if (command === "backup") await backup(flags, print, warn);
    else if (command === "restore") await restore(flags, print, warn);
    else throw new UsageError(`Unknown command ${command}.`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      warn(`skillcellar: ${error.message}\n\n${help()}`);
      return 2;
    }
    const hint = error instanceof ApiError && error.status === 401 ? " If you revoked it or reset your password, create a key at the site's /dashboard/keys and run skillcellar login again." : "";
    warn(`skillcellar: ${error.message}${hint}`);
    return 1;
  }
}
