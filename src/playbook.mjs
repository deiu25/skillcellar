import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { field } from "./check.mjs";
import { installPulled, PULL_REF_RE, readPulled } from "./pull.mjs";

// The playbook skill's folder, as the site names it: playbook-<slug>, up to a skill name's 64 characters.
const SKILL_NAME_RE = /^playbook-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKILL_BYTES_MAX = 1024 * 1024;
const STATUSES = new Set(["installed", "outdated", "missing"]);
const KINDS = { catalog: "catalog", skill: "this site", github: "GitHub", web: "web page" };

const plural = (n, word) => `${n} ${n === 1 ? word : `${word}s`}`;
const label = (skill) => `${field(skill.name, 80)} (${KINDS[skill.kind] ?? "skill"})`;
const placeOf = (skill) => (skill.where === "project" ? "in the project" : "globally");

/** The site's answer, checked before anything is written or printed: the playbook skill's name and text, and its skills. */
export function readPlaybook(answer) {
  const skill = answer?.skill;
  const skills = Array.isArray(answer?.skills) ? answer.skills : null;
  const valid =
    typeof skill?.name === "string" &&
    skill.name.length <= 64 &&
    SKILL_NAME_RE.test(skill.name) &&
    typeof skill.content === "string" &&
    Buffer.byteLength(skill.content) <= SKILL_BYTES_MAX &&
    (answer.installPrompt === null || typeof answer.installPrompt === "string") &&
    skills?.every((entry) => entry && STATUSES.has(entry.status) && (entry.pull === null || (typeof entry.pull === "string" && PULL_REF_RE.test(entry.pull))));
  if (!valid) throw new Error("The site's answer is not a playbook this command can apply.");
  return answer;
}

/** For someone else's playbook, the line that says nobody has reviewed it; null for one's own. */
export function cautionLine(answer) {
  if (answer.playbook?.own) return null;
  return `${field(answer.playbook?.name, 80)} is published by ${field(answer.playbook?.author, 40)}, not curated: nobody at the site has reviewed it. Read each step before you let Claude Code run it.`;
}

/**
 * Applies a playbook into the skills folder `skills`: writes the playbook skill, and pulls the
 * skills of the site it uses that the computer lacks, each checked as `pull` checks it and written
 * into a hidden folder first, then moved into place. A folder already there is kept unless `force`.
 * Nothing it writes leaves `skills`. With `dryRun`, it lists the files it would write and writes
 * none; otherwise `confirm`, when given, sees each file first and can refuse them all. Answers the
 * lines to print and the pulls and writes that failed.
 */
export async function applyPlaybook({ answer, skills, force, dryRun, fetchPull, confirm = null }) {
  const lines = [];
  const writes = [];
  const kept = [];
  const failed = [];

  const folder = join(skills, answer.skill.name);
  const there = await lstat(folder).catch(() => null);
  // Up to date is the folder apply writes, as status hashes it: that SKILL.md alone, read only as a
  // file of a skill's size, since a checkout can put a link to a device or a pipe there.
  const only = there?.isDirectory() ? (await readdir(folder).catch(() => [])).join("/") === "SKILL.md" : false;
  const file = only ? await lstat(join(folder, "SKILL.md")).catch(() => null) : null;
  const current = file?.isFile() && file.size <= SKILL_BYTES_MAX ? await readFile(join(folder, "SKILL.md"), "utf8").catch(() => null) : null;
  if (current === answer.skill.content) lines.push(`The playbook skill in ${folder} is up to date.`);
  else if (there && !force) kept.push(`${folder}, which differs from the playbook on the site; run playbook apply again with --force to replace it`);
  else {
    const files = [{ segments: ["SKILL.md"], content: Buffer.from(answer.skill.content), executable: false }];
    writes.push({ ref: null, pulled: { slug: answer.skill.name, version: null, files }, replace: !!there });
  }

  // Each folder is written once: a pulled skill never takes the playbook skill's place, or another's.
  const folders = new Set([answer.skill.name]);
  for (const skill of answer.skills) {
    if (skill.status !== "missing" || !skill.pull || skill.forSale) continue;
    let pulled;
    try {
      pulled = readPulled(await fetchPull(skill.pull));
    } catch (error) {
      failed.push(`${skill.pull}: ${field(error.message, 300)}`);
      continue;
    }
    if (folders.has(pulled.slug)) {
      failed.push(`${skill.pull}: its folder, ${pulled.slug}, is another of this playbook's.`);
      continue;
    }
    folders.add(pulled.slug);
    const target = join(skills, pulled.slug);
    const exists = await lstat(target).catch(() => null);
    if (exists && !force) kept.push(`${target}, which is there already; run playbook apply again with --force to replace it`);
    else writes.push({ ref: skill.pull, pulled, replace: !!exists });
  }

  const files = writes.flatMap(({ pulled }) => pulled.files.map((entry) => ({ path: join(skills, pulled.slug, ...entry.segments), executable: entry.executable })));
  if (dryRun) {
    for (const { pulled, replace } of writes) if (replace) lines.push(`Would replace ${join(skills, pulled.slug)} and everything in it.`);
    lines.push(files.length ? `Would write ${plural(files.length, "file")}:` : "Would write nothing.", ...files.map(({ path }) => `  ${path}`));
  } else if (files.length && confirm && !(await confirm(files))) {
    return { lines: ["Nothing written."], failed };
  } else {
    for (const { ref, pulled, replace } of writes) {
      try {
        const target = await installPulled(skills, pulled, replace);
        lines.push(ref ? `Pulled ${ref}, version ${field(pulled.version, 20)}, into ${target}.` : `Wrote the playbook skill into ${target}.`);
      } catch (error) {
        failed.push(`${ref ?? "the playbook skill"}: ${field(error.message, 300)}`);
      }
    }
  }
  for (const note of kept) lines.push(`Kept ${note}.`);

  const here = answer.skills.filter((skill) => skill.status !== "missing");
  if (here.length) lines.push(`Already on this computer: ${here.map((skill) => `${field(skill.name, 80)}${skill.where === "global" ? " (globally)" : ""}`).join(", ")}.`);
  for (const skill of answer.skills.filter((entry) => entry.status === "missing" && entry.kind === "skill" && !entry.pull)) {
    lines.push(
      skill.forSale
        ? `Requires purchase: ${field(skill.name, 80)}. Buy it at ${field(skill.page, 200) || "its page"}, then run playbook apply again.`
        : `Not pulled: ${field(skill.name, 80)}, which the site names no way to pull. ${field(skill.install, 300)}.`,
    );
  }
  const elsewhere = answer.skills.filter((skill) => skill.status === "missing" && skill.kind !== "skill").length;
  if (answer.installPrompt && elsewhere) {
    lines.push(
      "",
      `${elsewhere === 1 ? "1 of its skills comes" : `${elsewhere} of its skills come`} from elsewhere, and this command never runs their installers. Paste this prompt into Claude Code to install ${elsewhere === 1 ? "it" : "them"}:`,
      "",
      answer.installPrompt,
    );
  }
  return { lines, failed };
}

/** The site's check of a playbook against this computer, as lines a person reads. `project` names the project the command ran in. */
export function describeStatus(answer, project) {
  const skills = answer.skills;
  const ref = field(answer.playbook?.ref, 120);
  const outdated = skills.filter((skill) => skill.status === "outdated");
  const missing = skills.filter((skill) => skill.status === "missing");
  const current = skills.filter((skill) => skill.status === "installed");
  const where = project ? `in ${field(project, 80)} and globally` : "globally";
  const lines = [
    `${field(answer.playbook?.name, 80)} (${ref}) on this computer, ${where}: ${skills.length - missing.length} of ${plural(skills.length, "skill")} installed${outdated.length ? `, ${outdated.length} of them outdated` : ""}.`,
  ];
  const state = answer.skill?.state;
  lines.push(
    state === "current"
      ? "The playbook skill is installed."
      : state === "other"
        ? `The playbook skill here is another copy, older or edited: skillcellar playbook apply ${ref} --force replaces it.`
        : `The playbook skill is not installed: skillcellar playbook apply ${ref} writes it.`,
  );
  if (current.length) lines.push("", "Installed:", ...current.map((skill) => `- ${label(skill)}, ${placeOf(skill)}`));
  if (outdated.length) {
    lines.push("", "Outdated:", ...outdated.map((skill) => `- ${label(skill)}, ${placeOf(skill)}${skill.update ? `: ${field(skill.update, 300)}` : ""}`));
  }
  if (missing.length) {
    lines.push(
      "",
      "Missing:",
      ...missing.map((skill) =>
        skill.forSale
          ? `- ${label(skill)}: requires purchase at ${field(skill.page, 200) || "its page"}`
          : skill.pull
            ? `- ${label(skill)}: skillcellar playbook apply ${ref} pulls it`
            : `- ${label(skill)}: ${field(skill.install, 300)}`,
      ),
    );
  }
  return lines;
}
