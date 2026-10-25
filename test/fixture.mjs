import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const BIN = fileURLToPath(new URL("../bin/skillcellar.mjs", import.meta.url));
export const TREE_HASH = "c201fcfad2b656a7e4276bd2a4d10611a79321f8";
export const LOCK_HASH = "72813af523242dc39715b225fb3b37d255e3dbf4ea276e7f01ef6064b53b47af";

const git = (...args) => new Promise((done, fail) => execFile("git", args, (error) => (error ? fail(error) : done())));

async function file(path, text) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
}

const skill = (dir, name) => file(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: A test skill.\n---\n`);

/**
 * A made-up computer: a home with global skills, the skills CLI's lock and Claude Code's plugins,
 * and a project checkout with its own skills, lock and plugin.
 */
export async function makeComputer() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "skillcellar-")));
  const home = join(base, "home", "ada");
  const skills = join(home, ".claude", "skills");
  const project = join(base, "work", "app");

  await skill(skills, "my-notes");
  await file(join(skills, "my-notes", "references", "a.md"), "A reference.\n");
  for (const skipped of ["learned", "synced", ".hidden", "drafts-workspace"]) await skill(skills, skipped);
  await skill(join(skills, "collection"), "inner");
  await skill(skills, "bad name");
  await skill(join(home, ".agents", "skills"), "react-components");
  await symlink(join(home, ".agents", "skills", "react-components"), join(skills, "react-components"));
  await file(
    join(home, ".agents", ".skill-lock.json"),
    JSON.stringify({
      version: 3,
      skills: {
        // A lock names a skill as its SKILL.md does; npx skills installs it under a folder name.
        "react:components": {
          source: "google-labs-code/stitch-skills",
          sourceType: "github",
          sourceUrl: "https://github.com/google-labs-code/stitch-skills.git",
          skillPath: "skills/react-components/SKILL.md",
          skillFolderHash: TREE_HASH,
        },
      },
    }),
  );

  const plugins = join(home, ".claude", "plugins");
  const installed = (name) => join(plugins, "cache", name);
  for (const name of ["superpowers", "local-tool", "app-helper"]) await mkdir(installed(name), { recursive: true });
  await file(
    join(plugins, "installed_plugins.json"),
    JSON.stringify({
      version: 2,
      plugins: {
        "superpowers@claude-plugins-official": [{ scope: "user", installPath: installed("superpowers"), version: "7.0.0" }],
        "local-tool@my-folder": [{ scope: "user", installPath: installed("local-tool"), version: "58267944f921" }],
        "gone@claude-plugins-official": [{ scope: "user", installPath: installed("gone"), version: "1.0.0" }],
        "app-helper@team": [{ scope: "project", projectPath: project, installPath: installed("app-helper"), version: "2.1.0" }],
      },
    }),
  );
  await file(
    join(plugins, "known_marketplaces.json"),
    JSON.stringify({
      "claude-plugins-official": { source: { source: "github", repo: "anthropics/claude-plugins-official" } },
      "my-folder": { source: { source: "directory", path: join(home, "marketplaces", "mine") } },
      team: { source: { source: "git", url: "https://gitlab.com/team/plugins.git" } },
    }),
  );

  await git("init", "-q", project);
  await git("-C", project, "remote", "add", "origin", "git@github.com:Ada/App.git");
  await skill(join(project, ".claude", "skills"), "neon");
  await file(
    join(project, "skills-lock.json"),
    JSON.stringify({
      version: 1,
      skills: { neon: { source: "neondatabase/agent-skills", sourceType: "github", skillPath: "skills/neon/SKILL.md", computedHash: LOCK_HASH } },
    }),
  );
  return { base, home, project };
}

/** Runs the CLI as a user would, in `cwd`, with only the environment given (and PATH, for git). */
export function run(args, { cwd, env, input }) {
  return new Promise((done) => {
    const child = execFile(process.execPath, [BIN, ...args], { cwd, env: { PATH: process.env.PATH, ...env } }, (error, stdout, stderr) =>
      done({ code: error ? error.code : 0, stdout, stderr }),
    );
    child.stdin.end(input ?? "");
  });
}
