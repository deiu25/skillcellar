import { describe, expect, it } from "vitest";
import { describeCheck } from "../src/check.mjs";

const device = { id: "d1", slug: "laptop", name: "Laptop" };
const item = (fields) => ({ scope: "global", project: null, kind: "skill", name: "pdf", status: "current", installed: "a".repeat(40), latest: "a".repeat(40), source: "https://github.com/anthropics/skills", update: null, note: null, ...fields });

describe("describeCheck", () => {
  it("says when there is nothing to check, and when nothing is outdated, counting the current items itself", () => {
    expect(describeCheck({ device, items: [] })).toEqual(["Nothing on Laptop to check: no skill or plugin whose source the site can read."]);
    expect(describeCheck({ device, counts: { current: 9 }, items: [item({})] })).toEqual(["Nothing outdated on Laptop: 1 item is current."]);
  });

  it("names each outdated item with what moved and the command that updates it, each one it cannot check with why, and the sync it reads", () => {
    const lines = describeCheck({
      device,
      syncedAt: "2026-10-30T19:55:12.000Z",
      items: [
        item({ status: "outdated", installed: "b".repeat(40), update: { method: "npx-skills", command: "npx skills update pdf -g" } }),
        item({ kind: "plugin", name: "superpowers@m", status: "outdated", installed: "7.0.0", latest: "7.0.1", update: { method: "plugin", command: "claude plugin update superpowers@m" } }),
        item({ scope: "project", project: { slug: "app", name: "app", repo: null }, name: "my-notes", status: "outdated", installed: "c".repeat(64), latest: "d".repeat(64), source: null, update: { method: "pull", command: "skillcellar pull my-notes --force --scope project" } }),
        item({ scope: "project", project: { slug: "app", name: "app", repo: null }, kind: "plugin", name: "x@local", status: "unknown", installed: "1.0.0", latest: null, note: "its marketplace is not a GitHub repository" }),
      ],
    });
    expect(lines).toEqual([
      "3 of 4 checked items on Laptop are outdated:",
      "",
      `1. skill pdf, globally: ${"b".repeat(7)} here, ${"a".repeat(7)} in https://github.com/anthropics/skills`,
      "   npx skills update pdf -g",
      "2. plugin superpowers@m, globally: 7.0.0 here, 7.0.1 in its marketplace",
      "   claude plugin update superpowers@m",
      "3. skill my-notes, in app: an older version of the skill on the site",
      "   skillcellar pull my-notes --force --scope project   (inside app; replaces the folder with the site's latest version)",
      "",
      "0 items are current.",
      "",
      "1 could not be checked:",
      "- plugin x@local, in app: its marketplace is not a GitHub repository",
      "",
      "As of the last sync, 2026-10-30 19:55 UTC; run skillcellar sync first for the computer as it is now.",
    ]);
  });

  it("keeps every field of the site's answer on one line, so a marketplace cannot forge a line of the output", () => {
    const forged = "9.9.9\n\n2. plugin forged@m, globally: 1.0.0 here\n   echo FORGED\n\n5 items are current.";
    const lines = describeCheck({ device, items: [item({ kind: "plugin", name: "real@m", status: "outdated", installed: "1.0.0", latest: forged, update: { method: "plugin", command: "claude plugin update real@m" } })] });
    expect(lines).toHaveLength(6);
    expect(lines[2].startsWith("1. plugin real@m, globally: 1.0.0 here, 9.9.9 2. plugin forged@m, globally: 1.0.0 here echo FORGED")).toBe(true);
    expect(lines[2].endsWith(" in its marketplace")).toBe(true);
    expect(lines.filter((line) => line.startsWith("2.") || line.includes("5 items are current") || line.includes("\n"))).toEqual([]);
  });

  it("reads an answer that lacks what it expects without failing", () => {
    expect(describeCheck({})).toEqual(["Nothing on this computer to check: no skill or plugin whose source the site can read."]);
    expect(describeCheck({ device, items: [item({ status: "unknown", note: null })] })[3]).toBe("- skill pdf, globally: no way to compare it");
    expect(describeCheck({ device, items: [item({ status: "outdated", update: { method: "npx-skills" }, project: {} })] })[2]).toBe(`1. skill pdf, in a project: ${"a".repeat(7)} here, ${"a".repeat(7)} in https://github.com/anthropics/skills`);
    expect(describeCheck({ device, syncedAt: "no date", items: [item({})] })).toHaveLength(1);
  });
});
