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
  for (const skipped of ["learned", "synced", ".hidden"]) await skill(skills, skipped);
  await skill(join(skills, "collection"), "inner");
  // skill-creator's eval workspace: SKILL.md copies deeper inside, none of its own.
  await skill(join(skills, "drafts-workspace", "iteration-1"), "with_skill");
  await skill(skills, "bad name");
  // A SKILL.md can name a skill otherwise than its folder; npx skills matches on that name.
  await file(join(home, ".agents", "skills", "react-components", "SKILL.md"), "---\nname: react:components\ndescription: A test skill.\n---\n");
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

  // What Claude Code downloads from the claude.ai account it is signed in with, in a folder named
  // after the account's ids, and another account's folder left from an earlier sign-in.
  const bucket = `${PLANTED.organization}_${PLANTED.account}`;
  await skill(join(skills, "synced", bucket), "docx");
  await file(join(skills, "synced", bucket, "manifest.json"), JSON.stringify({ skills: [{ name: "docx", source: "anthropic" }] }));
  await file(join(plugins, "synced", bucket, "humanizer", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "humanizer" }));
  await file(join(plugins, "synced", bucket, "humanizer.meta.json"), JSON.stringify({ marketplace_kind: "account_uploads" }));
  await mkdir(join(plugins, "synced", bucket, ".in_use"), { recursive: true });
  await skill(join(skills, "synced", "other-organization_other-account"), "stale");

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

  // Memory and agents, globally and in the project, each holding text the sync must never send.
  const claude = join(home, ".claude");
  await file(join(claude, "CLAUDE.md"), `# Mine\n${PLANTED.content}\n`);
  await file(join(claude, "rules", "common", "testing.md"), `${PLANTED.content}\n`);
  await file(join(claude, "agents", "reviewer.md"), `---\nname: reviewer\n---\n${PLANTED.content}\n`);
  await file(join(claude, "agents", "team", "lead.md"), "---\nname: lead\n---\n");
  await file(join(project, "CLAUDE.md"), `${PLANTED.content}\n`);
  await file(join(project, "AGENTS.md"), "# Agents\n");
  await file(join(project, ".claude", "rules", "api.md"), "# API\n");
  await file(join(project, ".claude", "agents", "migrator.md"), "---\nname: migrator\n---\n");
  await file(join(claude, "projects", sessionName(project), "memory", "MEMORY.md"), `${PLANTED.content}\n`);

  // A folder with no git remote, known to Claude Code only by a session's transcript, and one gone since.
  const notes = join(base, "work", "notes");
  await file(join(notes, "CLAUDE.md"), "# Notes\n");
  await file(join(claude, "projects", sessionName(notes), "s1.jsonl"), `${JSON.stringify({ type: "user", cwd: notes, message: PLANTED.content })}\n`);

  // MCP servers in each of Claude Code's three places, with secrets in every field that may hold one.
  const secretServers = {
    docs: { type: "stdio", command: "/usr/local/bin/npx", args: ["-y", "@upstash/context7-mcp@latest", `--api-key=${PLANTED.arg}`], env: { CONTEXT7_KEY: PLANTED.env } },
    vercel: { type: "http", url: `https://user:${PLANTED.password}@mcp.vercel.com/mcp?token=${PLANTED.query}`, headers: { Authorization: `Bearer ${PLANTED.header}` } },
    zapier: { type: "sse", url: `https://actions.zapier.com/mcp/${PLANTED.path}/sse` },
    local: { command: "node", args: [join(home, "servers", "local.js")] },
    socket: { type: "ws", url: "wss://example.com/mcp" },
  };
  await file(
    join(home, ".claude.json"),
    JSON.stringify({
      oauthAccount: { accountUuid: PLANTED.account, organizationUuid: PLANTED.organization, emailAddress: PLANTED.email },
      mcpServers: secretServers,
      projects: {
        [home]: { mcpServers: {} },
        [project]: { mcpServers: { figma: { type: "http", url: "http://127.0.0.1:3845/mcp" } } },
        [join(base, "work", "gone")]: { mcpServers: {} },
      },
    }),
  );
  await file(join(project, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "uvx", args: ["--from", "git+https://example.com/x", "mcp-server-postgres"], env: { PGPASSWORD: PLANTED.env } } } }));
  // A Next.js app with a private package of its own, whose name a sync with technologies on may never send.
  await file(join(project, "package.json"), JSON.stringify({ name: "app", dependencies: { next: "16.0.0", [PLANTED.dependency]: "1.0.0" } }));
  return { base, home, project, notes };
}

/** Values planted in a made-up computer's files and MCP servers, none of which a sync may send. */
export const PLANTED = {
  content: "PLANTED-FILE-CONTENT",
  env: "PLANTED-ENV-VALUE",
  header: "PLANTED-HEADER-VALUE",
  arg: "PLANTED-ARGUMENT",
  query: "PLANTED-QUERY",
  password: "PLANTED-PASSWORD",
  path: "plantedPathKey0123456789",
  dependency: "planted-private-dependency",
  organization: "planted-organization-0001",
  account: "planted-account-0001",
  email: "planted@example.com",
};

/** Whether files keep POSIX modes here, such as 0600 or an executable bit: Windows keeps none. */
export const POSIX_MODES = process.platform !== "win32";

/** The folder name Claude Code keeps a folder's sessions under. */
export const sessionName = (path) => path.replace(/[^A-Za-z0-9]/g, "-");

/**
 * Runs the CLI as a user would, in `cwd`, with only the environment given (and PATH, for git). On
 * Windows the home folder comes from USERPROFILE and the config folder from APPDATA, not HOME, so both
 * point into the made-up home too: left out, a run reads and writes the real user's login and files.
 */
export function run(args, { cwd, env, input }) {
  if (!env?.HOME) throw new Error("run() needs a made-up HOME, or the CLI reads the real user's files.");
  const home = { USERPROFILE: env.HOME, APPDATA: join(env.HOME, ".config") };
  return new Promise((done) => {
    const child = execFile(process.execPath, [BIN, ...args], { cwd, env: { PATH: process.env.PATH, ...home, ...env } }, (error, stdout, stderr) =>
      done({ code: error ? error.code : 0, stdout, stderr }),
    );
    child.stdin.end(input ?? "");
  });
}
