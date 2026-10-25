import { readFile, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ApiError, call } from "./api.mjs";
import { configPath, readConfig, writeConfig } from "./config.mjs";
import { findProject } from "./project.mjs";
import { ask, askSecret, firstLine, interactive } from "./prompt.mjs";
import { scanGlobal, scanProject } from "./scan.mjs";

const DEFAULT_SITE = "https://skillcellar.com";
const VERSION = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;

const help = () => `skillcellar ${VERSION}: keeps your SkillCellar library's list of what this computer has installed.

Usage:
  skillcellar login [--device <name>] [--site <url>]
      Sign in with an API key from <site>/dashboard/keys, and choose which of your devices this
      computer is, or name a new one.
  skillcellar sync [--project <name>] [--dry-run]
      Report the skills and plugins installed globally and, inside a project's folder, in that project.
      --project <name>  name the project, instead of its git remote's owner/repo or its folder
      --dry-run         print what would be sent, and send nothing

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
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** One line on what a sync of one place reported and changed. */
function summary(payload, result, deviceName) {
  const where = payload.scope === "global" ? `Globally on ${deviceName}` : `In ${result.project ?? payload.project.name} on ${deviceName}`;
  if (payload.scope === "project" && result.project === null) return `${where}: nothing installed.`;
  const skills = payload.items.filter((item) => item.kind === "skill").length;
  const changes = [result.added && `${result.added} new`, result.removed && `${result.removed} no longer installed`].filter(Boolean);
  const manual =
    result.skipped === 1
      ? " 1 was marked by hand already; that mark stays as it is."
      : result.skipped
        ? ` ${result.skipped} were marked by hand already; those marks stay as they are.`
        : "";
  return `${where}: ${plural(skills, "skill")} and ${plural(payload.items.length - skills, "plugin")}${changes.length ? ` (${changes.join(", ")})` : ""}.${manual}`;
}

async function sync(flags, print, warn) {
  const home = homedir();
  const claudeDir = process.env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
  const dryRun = flags["dry-run"] === true;
  const config = await readConfig();
  if (!config && !dryRun) throw new Error("Run skillcellar login first.");
  const site = config ? siteOrigin(config.site) : null;
  if (config && !site) throw new Error(`The saved site, ${config.site}, is not an https address. Run skillcellar login again.`);
  // Read from the wrong folder, a sync would report nothing and remove what the last one reported.
  if (!(await stat(claudeDir).catch(() => null))?.isDirectory()) {
    throw new Error(`There is no Claude Code folder at ${claudeDir}. Set CLAUDE_CONFIG_DIR to the one Claude Code uses.`);
  }

  const device = config?.device.id ?? null;
  const global = await scanGlobal({ home, claudeDir });
  const payloads = [{ device, scope: "global", project: null, items: global.items }];
  const skipped = [...global.skipped];
  const project = await findProject(process.cwd(), home, flags.project);
  if (flags.project !== undefined && !project) throw new UsageError("Run sync --project inside the project's folder, not in your home folder.");
  if (project && !/[A-Za-z0-9]/.test(project.name)) {
    throw new UsageError(
      flags.project !== undefined
        ? "--project needs a letter a–z or a digit 0–9."
        : `${project.name} has no letter a–z or digit 0–9 to name this project by. Name it with --project <name>.`,
    );
  }
  if (project) {
    const scanned = await scanProject({ root: project.root, claudeDir });
    payloads.push({ device, scope: "project", project: { name: project.name, repo: project.repo }, items: scanned.items });
    skipped.push(...scanned.skipped);
  }
  if (skipped.length) {
    warn(
      `Not reported, because a name may hold only up to 128 letters, digits and . _ @ + -, starting with a letter or digit, and a plugin's must read <plugin>@<marketplace>: ${skipped.join(", ")}.`,
    );
  }

  if (dryRun) {
    if (!device) warn("Not signed in: the device is filled in once you run skillcellar login.");
    print(JSON.stringify(payloads, null, 2));
    return;
  }
  for (const payload of payloads) {
    const result = await call(site, config.key, "POST", "/api/v1/sync", payload, VERSION);
    print(summary(payload, result, config.device.name));
  }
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
    if (extra.length) throw new UsageError(`Unexpected ${extra.join(" ")}.`);
    if (command === "login") await login(flags, print);
    else if (command === "sync") await sync(flags, print, warn);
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
