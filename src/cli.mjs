import { readFile, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ApiError, call } from "./api.mjs";
import { configPath, readConfig, writeConfig } from "./config.mjs";
import { findProjects } from "./places.mjs";
import { describePlan, localPlan } from "./plan.mjs";
import { findProject } from "./project.mjs";
import { ask, askSecret, firstLine, interactive } from "./prompt.mjs";
import { checkProjectSkills, installPulled, PULL_REF_RE, readPulled } from "./pull.mjs";
import { readJson, scanGlobal, scanProject } from "./scan.mjs";
import { installSkill, skillFolder, skillState } from "./skill.mjs";

const DEFAULT_SITE = "https://skillcellar.com";
const VERSION = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;
// One sync takes the global place and up to this many projects, and this many items in all: the
// site's SYNC_PLACES_MAX less one, and its SYNC_ITEMS_TOTAL_MAX.
const PROJECTS_PER_SYNC = 299;
const ITEMS_PER_SYNC = 5000;

const help = () => `skillcellar ${VERSION}: keeps your SkillCellar library's list of what this computer has installed,
and hands Claude Code the tasks you queue for it on the site.

Usage:
  skillcellar login [--device <name>] [--site <url>]
      Sign in with an API key from <site>/dashboard/keys, and choose which of your devices this
      computer is, or name a new one. Then offers to install Claude Code's skillcellar skill.
  skillcellar sync [--project <name>] [--dry-run]
      Report what this computer has, globally and in every project Claude Code knows: skills,
      plugins, MCP servers, memory files and agents, by name and hash, in one request. The site
      closes the tasks it then finds done.
      --project <name>  report only the project you are in, under this name
      --dry-run         print what would be sent, and send nothing
  skillcellar plan [--json]
      List the tasks waiting for this computer, each with how to carry it out and, for a project,
      its folder here.
  skillcellar pull <username>/<name> [--scope global|project] [--force]
      Install a skill from the site: one you wrote (<name> alone will do), one you bought, or a free
      Community skill, into ~/.claude/skills/<name>, or with --scope project into the skills folder
      of the project you are in. --force replaces a folder of that name.
  skillcellar skill
      Install or update the skillcellar skill, which tells Claude Code how to carry out your tasks.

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

async function login(flags, print) {
  const site = siteOrigin(flags.site ?? process.env.SKILLCELLAR_URL ?? DEFAULT_SITE);
  if (!site) throw new UsageError("--site must be an https address, such as https://skillcellar.com, or http on this computer for development.");
  const key = process.env.SKILLCELLAR_API_KEY?.trim() || (interactive() ? await askSecret(`API key (create one at ${site}/dashboard/keys): `) : await firstLine());
  if (!/^[A-Za-z0-9_]{1,200}$/.test(key)) throw new Error(`That is not an API key. Create one at ${site}/dashboard/keys.`);
  const library = await call(site, key, "GET", "/api/v1/library", undefined, VERSION);
  const device = flags.device !== undefined ? await namedDevice(site, key, flags.device) : await chooseDevice(site, key, library.devices ?? [], print);
  await writeConfig({ site, key, device: { id: device.id, slug: device.slug, name: device.name } });
  const who = library.account?.email ? ` as ${library.account.email}` : "";
  print(`Signed in to ${new URL(site).host}${who}. This computer syncs as ${device.name}.`);
  await offerSkill(print);
}

const plural = (n, word, words = `${word}s`) => `${n} ${n === 1 ? word : words}`;

const KINDS = [
  ["skill", "skill"],
  ["plugin", "plugin"],
  ["mcp", "MCP server"],
  ["memory", "memory file"],
  ["agent", "agent"],
];

/** One line on what a sync reported and changed. */
function summary(payload, result, deviceName, whole) {
  const items = payload.places.flatMap((place) => place.items);
  const counts = KINDS.flatMap(([kind, word]) => {
    const n = items.filter((item) => item.kind === kind).length;
    return n ? [plural(n, word)] : [];
  });
  const projects = whole ? plural(result.projects.length, "project") : (result.projects[0] ?? "no project");
  const changes = [result.added && `${result.added} new`, result.removed && `${result.removed} no longer there`].filter(Boolean);
  const manual =
    result.skipped === 1
      ? " 1 was marked by hand already; that mark stays as it is."
      : result.skipped
        ? ` ${result.skipped} were marked by hand already; those marks stay as they are.`
        : "";
  return `Synced ${deviceName}, globally and in ${projects}: ${counts.join(", ") || "nothing installed"}.${changes.length ? ` Since the last sync: ${changes.join(", ")}.` : ""}${manual}`;
}

/**
 * Where Claude Code keeps its user settings, MCP servers and the projects it knows: ~/.claude.json,
 * or .claude.json in CLAUDE_CONFIG_DIR when that is set.
 */
const claudeJsonPath = (home) => (process.env.CLAUDE_CONFIG_DIR?.trim() ? join(process.env.CLAUDE_CONFIG_DIR.trim(), ".claude.json") : join(home, ".claude.json"));

/** What makes checkouts one project on the site: their GitHub repository, else their name. */
const identity = (project) => project.repo ?? project.name.toLowerCase();

/** The tasks a sync closed, in one line. */
function closedLine(closed) {
  const done = closed.map((task) => `${task.action === "remove" ? "removed" : "installed"} ${task.name} ${task.project ? `in ${task.project}` : "globally"}`);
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
  if (!(await stat(claudeDir).catch(() => null))?.isDirectory()) {
    throw new Error(`There is no Claude Code folder at ${claudeDir}. Set CLAUDE_CONFIG_DIR to the one Claude Code uses.`);
  }

  const claudeJson = (await readJson(claudeJsonPath(home))) ?? {};
  const cwd = process.cwd();
  const whole = flags.project === undefined;
  let projects = await findProjects({ home, claudeDir, claudeJson, cwd });
  if (!whole) {
    const here = await findProject(cwd, home);
    if (!here) throw new UsageError("Run sync --project inside the project's folder, not in your home folder.");
    if (!/[A-Za-z0-9]/.test(flags.project)) throw new UsageError("--project needs a letter a–z or a digit 0–9.");
    // Every checkout of the same repository is one project on the site, so all of them go together.
    const same = projects.filter((known) => known.root === here.root || (here.remote && known.remote && identity(known) === identity(here)));
    projects = (same.length ? same : [{ ...here, folders: new Set([cwd]) }]).map((known) => ({ ...known, name: flags.project }));
  }

  const global = await scanGlobal({ home, claudeDir, claudeJson });
  const skipped = [...global.skipped];
  let places = [];
  const empty = [];
  const unread = new Set();
  for (const project of projects) {
    if (!/[A-Za-z0-9]/.test(project.name)) {
      warn(`Not reported: ${project.name} has no letter a–z or digit 0–9 to name its project by. Sync it from its folder with --project <name>.`);
      continue;
    }
    let scanned;
    try {
      scanned = await scanProject({ root: project.root, folders: [...project.folders], claudeDir, claudeJson });
    } catch (error) {
      // One project's broken file stops only that project in a sync of the whole computer.
      if (!whole) throw error;
      unread.add(identity(project));
      warn(`Not reported: ${project.name}, because ${error.message} The site keeps what it had there until a sync can read it.`);
      continue;
    }
    skipped.push(...scanned.skipped);
    const place = { scope: "project", project: { name: project.name, repo: project.repo, remote: project.remote }, items: scanned.items };
    // A complete sync replaces every place on the device, so a project with nothing in it needs no place.
    if (whole && !scanned.items.length) empty.push(place);
    else places.push(place);
  }
  // With a project unread, the sync replaces only the places it sends, so the site keeps the unread
  // one as it was and closes no task there; an empty place is then sent, to empty it. Another
  // checkout of the unread project is left out too, or it would replace the project on its own.
  const complete = whole && !unread.size;
  if (!complete) places = [...places, ...empty].filter((place) => !unread.has(identity(place.project)));
  if (places.length > PROJECTS_PER_SYNC) {
    throw new Error(`This computer has ${places.length} projects to send, and one sync takes ${PROJECTS_PER_SYNC}. Sync each one you need from its folder with --project <name>.`);
  }
  places.sort((a, b) => (a.project.name < b.project.name ? -1 : a.project.name > b.project.name ? 1 : 0));
  if (skipped.length) {
    warn(
      `Not reported, because its name cannot be sent as it is (up to 128 letters, digits and . _ @ + -, starting with a letter or digit; a plugin's name reads <plugin>@<marketplace>) or its MCP transport is not stdio, http or sse: ${skipped.join(", ")}.`,
    );
  }

  const device = config?.device.id ?? null;
  const payload = { device, complete, places: [{ scope: "global", project: null, items: global.items }, ...places] };
  const items = payload.places.reduce((total, place) => total + place.items.length, 0);
  if (items > ITEMS_PER_SYNC) {
    throw new Error(`This computer has ${items} items, and one sync takes ${ITEMS_PER_SYNC}. Sync the projects you need from their folders with --project <name>.`);
  }
  if (dryRun) {
    if (!device) warn("Not signed in: the device is filled in once you run skillcellar login.");
    print(JSON.stringify(payload, null, 2));
    return;
  }
  const result = await call(site, config.key, "POST", "/api/v1/sync", payload, VERSION);
  print(summary(payload, result, config.device.name, whole));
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
  const projects = (answer.tasks ?? []).some((task) => task.project)
    ? await findProjects({ home, claudeDir, claudeJson: (await readJson(claudeJsonPath(home))) ?? {}, cwd: process.cwd() })
    : [];
  // The device's slug as the site has it now: a rename changes the slugs of its folders' projects.
  const local = await localPlan(answer, { claudeDir, projects, deviceSlug: answer.device?.slug ?? config.device.slug });
  if (flags.json) print(JSON.stringify(local, null, 2));
  else for (const line of describePlan(local)) print(line);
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

/** Installs or updates the skillcellar skill without asking: the command itself is the yes. */
async function skill(print) {
  const claudeDir = claudeFolder(homedir());
  const state = await skillState(claudeDir);
  if (state === "current") print(`The skillcellar skill in ${skillFolder(claudeDir)} is up to date.`);
  else print(`${state === "missing" ? "Installed" : "Updated"} the skillcellar skill in ${await installSkill(claudeDir)}.`);
}

/**
 * Text as the terminal gets it: without control characters, which a site's answer or a folder's
 * name could use to move the cursor or recolour what follows. Line breaks and tabs stay.
 */
const plain = (text) =>
  Array.from(String(text))
    .filter((char) => {
      const code = char.codePointAt(0);
      return code === 9 || code === 10 || (code >= 32 && code !== 127 && (code < 128 || code >= 160));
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
    // Only pull takes an argument: the skill it installs.
    const [ref, ...rest] = command === "pull" ? extra : [undefined, ...extra];
    if (rest.length) throw new UsageError(`Unexpected ${rest.join(" ")}.`);
    if (command === "login") await login(flags, print);
    else if (command === "sync") await sync(flags, print, warn);
    else if (command === "plan") await plan(flags, print);
    else if (command === "pull") await pull(flags, ref, print);
    else if (command === "skill") await skill(print);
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
