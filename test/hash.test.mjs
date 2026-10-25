import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { contentHash } from "@/lib/skills/content-hash";
import { folderHash } from "../src/hash.mjs";
import { remoteName } from "../src/project.mjs";

const dirs = [];
afterAll(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));

describe("folderHash", () => {
  it("is the site's content hash of the same folder, leaving out .git and node_modules", async () => {
    const dir = await mkdtemp(join(tmpdir(), "skillcellar-hash-"));
    dirs.push(dir);
    const files = { "SKILL.md": "---\nname: pdf\n---\n", "references/forms.md": "Forms.\n", "scripts/fill.py": "print(1)\n" };
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    for (const skipped of [".git/HEAD", "node_modules/x/index.js"]) {
      await mkdir(join(dir, skipped, ".."), { recursive: true });
      await writeFile(join(dir, skipped), "not hashed");
    }
    const others = Object.entries(files)
      .filter(([path]) => path !== "SKILL.md")
      .map(([path, text]) => ({ path, content: new TextEncoder().encode(text) }));
    expect(await folderHash(dir)).toBe(contentHash(files["SKILL.md"], others));
  });
});

describe("remoteName", () => {
  it("names a project owner/repo from any remote, and marks a GitHub one as its repository", () => {
    expect(remoteName("git@github.com:Ada/App.git")).toEqual({ name: "Ada/App", repo: "ada/app" });
    expect(remoteName("https://token:x@github.com/ada/app")).toEqual({ name: "ada/app", repo: "ada/app" });
    expect(remoteName("https://gitlab.com/group/sub/app.git")).toEqual({ name: "sub/app", repo: null });
    expect(remoteName("ssh://git@github.com/ada/app.git")).toEqual({ name: "ada/app", repo: "ada/app" });
    expect(remoteName("https://github.com/ada/app/")).toEqual({ name: "ada/app", repo: "ada/app" });
    for (const remote of [null, "", "/srv/git/app.git", "../app.git", "https://github.com/ada"]) expect(remoteName(remote)).toBeNull();
  });

  it("names nothing from a path on disk, a file: address, an ssh alias or a remote that climbs out", () => {
    for (const remote of ["../work/app", "../../work/app.git", "file:///srv/git/ada/app.git", "C:/repos/ada/app", "gh:ada/app", "git@gh:ada/app.git", "https://example.com/../.."]) {
      expect(remoteName(remote)).toBeNull();
    }
  });
});
