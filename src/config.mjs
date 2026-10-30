import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readJson } from "./scan.mjs";

/**
 * Where the key and this computer's device are kept: SKILLCELLAR_CONFIG, else the platform's config
 * folder. A relative XDG_CONFIG_HOME is ignored, as the XDG spec says.
 */
export function configPath(env = process.env) {
  if (env.SKILLCELLAR_CONFIG) return resolve(env.SKILLCELLAR_CONFIG);
  const xdg = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : null;
  const base = process.platform === "win32" ? env.APPDATA || join(homedir(), "AppData", "Roaming") : xdg || join(homedir(), ".config");
  return join(base, "skillcellar", "config.json");
}

/** The saved login, or null before the first one. A saved backup repository rides along when it is there. */
export async function readConfig(path = configPath()) {
  const config = await readJson(path).catch((error) => {
    throw new Error(`${error.message} Run skillcellar login to save it again.`);
  });
  return typeof config?.site === "string" && typeof config.key === "string" && typeof config.device?.id === "string" ? config : null;
}

/**
 * Saves the login readable by its owner only (mode 0600, in a 0700 folder): written to a new file
 * first, then moved over the old one, so the key never sits in a file anyone else can read.
 */
export async function writeConfig(config, path = configPath()) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const next = `${path}.${process.pid}.tmp`;
  await writeFile(next, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await chmod(next, 0o600);
  await rename(next, path);
}
