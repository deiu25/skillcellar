import { describe, expect, it } from "vitest";
import { lockFolder } from "../src/scan.mjs";

describe("lockFolder", () => {
  it("names the folder a lock entry's SKILL.md sits in, the root as no folder, and refuses one the sync cannot send", () => {
    expect(lockFolder({ skillPath: "skills/pdf/SKILL.md" })).toEqual({ folder: "skills/pdf" });
    expect(lockFolder({ skillPath: ".claude\\skills\\x\\SKILL.md" })).toEqual({ folder: ".claude/skills/x" });
    expect(lockFolder({ skillPath: "SKILL.md" })).toEqual({ folder: null });
    expect(lockFolder({ skillPath: "skills/my skill/SKILL.md" })).toBeNull();
    expect(lockFolder({ skillPath: "../x/SKILL.md" })).toBeNull();
    expect(lockFolder({ skillPath: `${"x".repeat(201)}/SKILL.md` })).toBeNull();
    expect(lockFolder({})).toBeNull();
    expect(lockFolder(undefined)).toBeNull();
  });
});
