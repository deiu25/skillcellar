import { field } from "./check.mjs";

const isText = (value) => typeof value === "string";
const isCount = (value) => Number.isInteger(value) && value >= 0;
const listOf = (value, check) => Array.isArray(value) && value.every(check);
const isPage = (value) => isText(value) && /^\/(skills|playbooks)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const isEntry = (pick) =>
  isText(pick?.slug) && isText(pick.name) && isText(pick.tagline) && isPage(pick.page) && isText(pick.install?.method) && isText(pick.install?.command) && listOf(pick.whenToUse, isText);
const list = (names) => new Intl.ListFormat("en", { type: "conjunction" }).format(names);
// As the project's page words it.
const fitMore = (n) => (n === 1 ? "1 more fits" : `${n} more fit`);

/**
 * The site's answer, checked before anything is printed: the project's technologies and the
 * catalog's picks for it, with each page, which the site sends as a path, on `site`.
 */
export function readRecommendations(answer, site) {
  const valid =
    listOf(answer?.tech, (entry) => isText(entry?.id) && isText(entry.name)) &&
    listOf(answer.groups, (group) => isText(group?.reason) && isText(group.because) && listOf(group.picks, isEntry) && isCount(group.more)) &&
    isCount(answer.more) &&
    listOf(answer.similar, (entry) => isEntry(entry?.pick) && listOf(entry.like, isText)) &&
    isCount(answer.similarMore) &&
    listOf(answer.playbooks, (entry) => isText(entry?.name) && isPage(entry.page) && isCount(entry.skills) && isCount(entry.installed));
  if (!valid) throw new Error("The site's answer is not a list of recommendations this command can read.");
  const onSite = (entry) => ({ ...entry, page: `${site}${entry.page}` });
  return {
    ...answer,
    groups: answer.groups.map((group) => ({ ...group, picks: group.picks.map(onSite) })),
    similar: answer.similar.map((entry) => ({ ...entry, pick: onSite(entry.pick) })),
    playbooks: answer.playbooks.map(onSite),
  };
}

const pickLines = (pick) => [`  ${field(pick.name, 80)}: ${field(pick.tagline)}`, `    ${field(pick.install.command, Infinity)}`, `    ${field(pick.page)}`];

/** The site's answer for the project named `project`, as lines for the terminal. */
export function describeRecommendations(answer, project) {
  const name = field(project, 80);
  if (!answer.tech.length) return [`Found none of the technologies on the site's list in ${name}, so there is nothing to recommend.`];
  const lines = [`Found in ${name}: ${answer.tech.map((entry) => field(entry.name, 40)).join(", ")}.`];
  if (!answer.groups.length && !answer.more && !answer.similar.length && !answer.playbooks.length) {
    return [...lines, "Nothing in the catalog fits these technologies that this computer lacks here or globally."];
  }
  for (const group of answer.groups) {
    lines.push("", `${field(group.because, 80)}:`, ...group.picks.flatMap(pickLines));
    if (group.more) lines.push(`  ${fitMore(group.more)} this.`);
  }
  if (answer.more) lines.push("", `${fitMore(answer.more)} other technologies it uses.`);
  if (answer.similar.length) {
    lines.push("", "Similar to what you have:");
    for (const { pick, like } of answer.similar) {
      lines.push(`  ${field(pick.name, 80)}: does the job of ${list(like.map((other) => field(other, 80)))}, which ${like.length === 1 ? "is" : "are"} installed.`, `    ${field(pick.page)}`);
    }
    if (answer.similarMore) lines.push(`  ${fitMore(answer.similarMore)} this.`);
  }
  if (answer.playbooks.length) {
    lines.push("", "Playbooks that fit:");
    for (const playbook of answer.playbooks) {
      lines.push(`  ${field(playbook.name, 80)}: ${playbook.installed} of its ${playbook.skills} ${playbook.skills === 1 ? "skill" : "skills"} here or globally. ${field(playbook.page)}`);
    }
  }
  if (answer.groups.length || answer.similar.length) {
    lines.push("", "Ask Claude Code which of these fit: with the skillcellar skill it reads the project, says why each one fits, and installs the ones you choose.");
  }
  return lines;
}
