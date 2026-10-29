import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SKILL = new URL("../skill/SKILL.md", import.meta.url);

/** Where Claude Code's skillcellar skill goes: its own folder in the global skills folder. */
export const skillFolder = (claudeDir) => join(claudeDir, "skills", "skillcellar");

/** Whether the skill in Claude Code's folder is this version's ("current"), another ("other"), or not there ("missing"). */
export async function skillState(claudeDir) {
  const [wanted, installed] = await Promise.all([readFile(SKILL, "utf8"), readFile(join(skillFolder(claudeDir), "SKILL.md"), "utf8").catch(() => null)]);
  return installed === null ? "missing" : installed === wanted ? "current" : "other";
}

/** Writes this version's skill into Claude Code's skills folder, replacing an older copy. */
export async function installSkill(claudeDir) {
  const folder = skillFolder(claudeDir);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), await readFile(SKILL, "utf8"));
  return folder;
}
