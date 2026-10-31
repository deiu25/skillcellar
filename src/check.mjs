/**
 * A field of the site's answer as one line of the terminal: whatever the site, or a marketplace
 * through it, put there, it cannot forge a line of this output. Line breaks become spaces.
 */
export const field = (value, max = 160) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

const placeOf = (item) => (item.project ? `in ${field(item.project.name, 80) || "a project"}` : "globally");

/** A hash cut to what tells it apart in a line; a version as it is. */
const short = (value) => (typeof value === "string" && /^[0-9a-f]{40,64}$/.test(value) ? value.slice(0, 7) : field(value, 64));

/** What moved, in a few words: a folder's tree, a marketplace's version, or a version on the site. */
function moved(item) {
  if (item.kind === "plugin") return `${short(item.installed)} here, ${short(item.latest)} in its marketplace`;
  if (item.update?.method === "pull") return "an older version of the skill on the site";
  return `${short(item.installed)} here, ${short(item.latest)} in ${field(item.source) || "its repository"}`;
}

/** When the site last heard from the computer, as the check reads it, to the minute. */
const syncedLine = (check) => {
  const at = typeof check.syncedAt === "string" ? new Date(check.syncedAt) : null;
  return at && !Number.isNaN(at.getTime()) ? `As of the last sync, ${at.toISOString().slice(0, 16).replace("T", " ")} UTC; run skillcellar sync first for the computer as it is now.` : null;
};

/** The site's check as lines a person reads: what is outdated, with its command, then what could not be checked. */
export function describeCheck(check) {
  const items = Array.isArray(check.items) ? check.items : [];
  const name = field(check.device?.name, 80) || "this computer";
  if (!items.length) return [`Nothing on ${name} to check: no skill or plugin whose source the site can read.`];
  const outdated = items.filter((item) => item?.status === "outdated");
  const unknown = items.filter((item) => item?.status === "unknown");
  const current = items.filter((item) => item?.status === "current").length;
  const lines = [];
  if (!outdated.length) lines.push(`Nothing outdated on ${name}: ${current} ${current === 1 ? "item is" : "items are"} current.`);
  else {
    lines.push(`${outdated.length} of ${items.length} checked ${items.length === 1 ? "item" : "items"} on ${name} ${outdated.length === 1 ? "is" : "are"} outdated:`, "");
    outdated.forEach((item, index) => {
      lines.push(`${index + 1}. ${field(item.kind, 20)} ${field(item.name)}, ${placeOf(item)}: ${moved(item)}`);
      if (item.update?.command) {
        const where = item.project ? `inside ${field(item.project.name, 80) || "the project"}` : "";
        const warning = item.update.method === "pull" ? "replaces the folder with the site's latest version" : "";
        const notes = [where, warning].filter(Boolean).join("; ");
        lines.push(`   ${field(item.update.command, 300)}${notes ? `   (${notes})` : ""}`);
      }
    });
    lines.push("", `${current} ${current === 1 ? "item is" : "items are"} current.`);
  }
  if (unknown.length) {
    lines.push("", `${unknown.length} could not be checked:`);
    for (const item of unknown) lines.push(`- ${field(item.kind, 20)} ${field(item.name)}, ${placeOf(item)}: ${field(item.note) || "no way to compare it"}`);
  }
  const synced = syncedLine(check);
  if (synced) lines.push("", synced);
  return lines;
}
