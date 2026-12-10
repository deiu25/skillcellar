import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectBackup, findSecretsIn, parseBackupRepo, placeholder, reachError, sanitizeServer, sanitizeUrl } from "../src/backup.mjs";
import { makeComputer, PLANTED, POSIX_MODES, run, sessionName } from "./fixture.mjs";

const KEY = `skc_${"a".repeat(64)}`;
const LAPTOP = { id: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", slug: "laptop", name: "Laptop" };
const DESK = { id: "1d2c3b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d", slug: "desk", name: "Desk" };

const git = (args, cwd) => new Promise((done, fail) => execFile("git", args, { cwd }, (error, stdout) => (error ? fail(error) : done(stdout))));
const file = async (path, text) => {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
};

let laptop;
let desk;
let bare;
let site;
let api;
let servers = [];
const requests = [];
let backupCommit = null;

/** A stand-in for the site: the device, the backup it records, and Desk's plan with copy tasks from Laptop. */
function fakeSite(request, response) {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    requests.push({ method: request.method, url: request.url, body });
    const answer = (status, json) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (request.headers.authorization !== `Bearer ${KEY}`) return answer(401, { error: "refused" });
    const url = new URL(request.url, "http://site");
    if (url.pathname === "/api/v1/plan") {
      const device = url.searchParams.get("device");
      if (device === LAPTOP.id) return answer(200, { device: LAPTOP, tasks: [] });
      if (device === DESK.id) return answer(200, { device: DESK, tasks: [...deskTasks(), ...extraTasks] });
      return answer(404, { error: "no device" });
    }
    if (url.pathname === "/api/v1/backup") {
      const { repo, commit } = JSON.parse(body);
      backupCommit = commit;
      return answer(200, { device: LAPTOP, backup: { repo, commit, at: "2026-10-30T10:00:00.000Z" } });
    }
    answer(404, { error: "Not found." });
  });
}

/** A stand-in for api.github.com: ada/private is private (404 to anyone), ada/public answers. */
let publicBackup = false;
let extraTasks = [];
function fakeGitHub(request, response) {
  if (request.headers.authorization) return response.writeHead(500).end("a token was sent");
  if (request.url === "/repos/ada/public" || (publicBackup && request.url === "/repos/ada/private")) return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ private: false }));
  if (request.url === "/repos/ada/limited") return response.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ message: "rate limited" }));
  if (request.url === "/repos/ada/blank") return response.writeHead(404).end("");
  response.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ message: "Not Found" }));
}

const item = (fields) => ({ source: null, skillPath: null, hash: null, hashKind: null, version: null, transport: null, target: null, tracked: false, install: null, ...fields });
const from = () => ({ device: LAPTOP, backup: backupCommit ? { repo: "ada/private", commit: backupCommit, at: "2026-10-30T10:00:00.000Z" } : null, path: "devices/laptop/global" });
const deskTasks = () => [
  {
    id: "c1",
    action: "copy",
    scope: "global",
    project: null,
    item: null,
    install: null,
    link: null,
    problem: null,
    createdAt: "2026-10-30T09:00:00.000Z",
    copy: {
      from: from(),
      items: [
        item({ kind: "skill", name: "my-notes" }),
        item({ kind: "skill", name: "react-components", source: "https://github.com/google-labs-code/stitch-skills", install: { method: "npx-skills", command: "npx skills add https://github.com/google-labs-code/stitch-skills --skill react-components" } }),
        item({ kind: "plugin", name: "superpowers@claude-plugins-official", install: { method: "marketplace", command: "/plugin marketplace add anthropics/claude-plugins-official, then /plugin install superpowers@claude-plugins-official" } }),
        item({ kind: "mcp", name: "docs", transport: "stdio", target: "npx @upstash/context7-mcp@latest" }),
        item({ kind: "memory", name: "CLAUDE.md" }),
        item({ kind: "memory", name: "rules/common/testing.md" }),
        item({ kind: "agent", name: "team/lead" }),
        item({ kind: "agent", name: "../../escape" }),
      ],
    },
  },
  {
    id: "c2",
    action: "copy",
    scope: "project",
    project: { slug: "ada-app", name: "ada-app", repo: "ada/app" },
    item: null,
    install: null,
    link: null,
    problem: null,
    createdAt: "2026-10-30T09:01:00.000Z",
    copy: {
      from: { ...from(), path: "devices/laptop/projects/ada-app" },
      items: [item({ kind: "memory", name: "memory/MEMORY.md" }), item({ kind: "memory", name: "AGENTS.md", tracked: true }), item({ kind: "mcp", name: "db", transport: "stdio", target: "uvx mcp-server-postgres" })],
    },
  },
  // A copy of one item the copy of everything names too: brought over once.
  {
    id: "c3",
    action: "copy",
    scope: "global",
    project: null,
    item: { kind: "agent", name: "team/lead", origin: "Agent", page: null },
    install: null,
    link: null,
    problem: null,
    createdAt: "2026-10-30T09:02:00.000Z",
    copy: { from: from(), items: [item({ kind: "agent", name: "team/lead" })] },
  },
];

const gitEnv = { GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.com", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.com", GIT_CONFIG_NOSYSTEM: "1" };
const env = (computer) => ({ HOME: computer.home, NODE_ENV: "test", SKILLCELLAR_GITHUB_API: api, SKILLCELLAR_GITHUB_GIT: `file://${bare}`, ...gitEnv });

async function signIn(computer, device) {
  const config = join(computer.home, ".config", "skillcellar");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "config.json"), JSON.stringify({ site, key: KEY, device }), { mode: 0o600 });
}

beforeAll(async () => {
  [laptop, desk] = await Promise.all([makeComputer(), makeComputer()]);
  const siteServer = createServer(fakeSite);
  const apiServer = createServer(fakeGitHub);
  servers = [siteServer, apiServer];
  await Promise.all(servers.map((server) => new Promise((done) => server.listen(0, "127.0.0.1", done))));
  site = `http://localhost:${siteServer.address().port}`;
  api = `http://127.0.0.1:${apiServer.address().port}`;
  // GitHub's git host stands in as a folder of bare repositories: <base>/<owner>/<repo>.git.
  bare = join(laptop.base, "github");
  for (const name of ["private", "public", "limited"]) await git(["init", "--bare", "--quiet", "-b", "main", join(bare, "ada", `${name}.git`)]);
  await signIn(laptop, LAPTOP);
  await signIn(desk, DESK);

  // On the laptop: a skill with folders backups leave out, a file over 1 MB and a binary; the
  // project's git tracks AGENTS.md.
  const notes = join(laptop.home, ".claude", "skills", "my-notes");
  await file(join(notes, "node_modules", "left", "index.js"), "module.exports = 1;\n");
  await file(join(notes, ".venv", "bin", "python"), "#!/bin/sh\n");
  await file(join(notes, "ms-playwright", "chromium", "INSTALLATION_COMPLETE"), "\n");
  await file(join(notes, "scripts", "run.sh"), "#!/bin/sh\necho hi\n");
  await chmod(join(notes, "scripts", "run.sh"), 0o755);
  await writeFile(join(notes, "big.json"), `{"a":"${"x".repeat(1024 * 1024)}"}`);
  await writeFile(join(notes, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  await git(["-C", laptop.project, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", "add", "AGENTS.md"], laptop.project);
  await git(["-C", laptop.project, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", "commit", "--quiet", "-m", "agents"], laptop.project);
});

afterAll(async () => {
  for (const server of servers) server.close();
  await Promise.all([laptop, desk].map((computer) => rm(computer.base, { recursive: true, force: true })));
});

const treeOf = (repo, ref = "HEAD") => git(["--git-dir", join(bare, "ada", `${repo}.git`), "ls-tree", "-r", "--name-only", ref]).then((out) => out.trim().split("\n").filter(Boolean));
const show = (repo, path) => git(["--git-dir", join(bare, "ada", `${repo}.git`), "show", `HEAD:${path}`]);

describe("skillcellar backup", () => {
  it("lists what would go and what is left out with --dry-run, and writes nothing", async () => {
    const { code, stdout, stderr } = await run(["backup", "--repo", "ada/private", "--dry-run"], { cwd: laptop.home, env: env(laptop) });
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toContain("Would back up Laptop to ada/private, ");
    expect(stdout).toContain("global ");
    expect(stdout).toContain("projects/ada-app ");
    const notes = join(laptop.home, ".claude", "skills", "my-notes");
    expect(stdout).toContain(`${join(notes, "node_modules")}: a folder backups leave out`);
    expect(stdout).toContain(`${join(notes, ".venv")}: a folder backups leave out`);
    expect(stdout).toContain(`${join(notes, "ms-playwright")}: a folder backups leave out`);
    expect(stdout).toContain(`${join(notes, "big.json")}: over 1 MB (1.0 MB)`);
    expect(stdout).toContain(`${join(notes, "image.png")}: not a kind backups take`);
    await expect(treeOf("private")).rejects.toThrow();
    expect(await stat(join(laptop.home, ".config", "skillcellar", "backups")).catch(() => null)).toBeNull();
  });

  it("refuses a public repository, and one GitHub will not describe, before cloning or pushing", async () => {
    const pub = await run(["backup", "--repo", "https://github.com/Ada/Public"], { cwd: laptop.home, env: env(laptop) });
    expect(pub.code).toBe(1);
    expect(pub.stderr).toContain("ada/public is public on GitHub");
    expect(pub.stderr).toContain("Nothing was pushed.");
    const limited = await run(["backup", "--repo", "ada/limited"], { cwd: laptop.home, env: env(laptop) });
    expect(limited.code).toBe(1);
    expect(limited.stderr).toContain("GitHub did not say whether ada/limited is private (it answered 403)");
    const blank = await run(["backup", "--repo", "ada/blank"], { cwd: laptop.home, env: env(laptop) });
    expect(blank.stderr).toContain("GitHub did not answer as GitHub does about ada/blank");
    await expect(treeOf("public")).rejects.toThrow();
    expect(await stat(join(laptop.home, ".config", "skillcellar", "backups")).catch(() => null)).toBeNull();
    // Without NODE_ENV=test the stand-ins are ignored: the real GitHub is asked about ada/public, which
    // only the stand-in calls public, so whatever the network answers, that refusal cannot be the stand-in's.
    // GitHub's own 404 reads as private, so this run may get as far as a clone that fails: it proves only the refusal.
    const real = await run(["backup", "--repo", "ada/public"], { cwd: laptop.home, env: { ...env(laptop), NODE_ENV: "production" } });
    expect(real.code).toBe(1);
    expect(real.stderr).not.toContain("ada/public is public on GitHub");
    await expect(treeOf("public")).rejects.toThrow();
    expect(requests.some((request) => request.url === "/api/v1/backup")).toBe(false);
  });

  it("pushes the device's files without the secrets, the tracked files or the folders it leaves out, and reports the commit", async () => {
    const { code, stdout, stderr } = await run(["backup", "--repo", "ada/private"], { cwd: laptop.home, env: env(laptop) });
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toMatch(/^Backed up Laptop to ada\/private at [0-9a-f]{7}, \d+ files/);
    const tree = await treeOf("private");
    expect(tree).toEqual(
      expect.arrayContaining([
        "devices/laptop/manifest.json",
        "devices/laptop/global/skills/my-notes/SKILL.md",
        "devices/laptop/global/skills/my-notes/references/a.md",
        "devices/laptop/global/skills/my-notes/scripts/run.sh",
        "devices/laptop/global/skills/react-components/SKILL.md",
        "devices/laptop/global/CLAUDE.md",
        "devices/laptop/global/rules/common/testing.md",
        "devices/laptop/global/agents/reviewer.md",
        "devices/laptop/global/agents/team/lead.md",
        "devices/laptop/global/mcp.json",
        "devices/laptop/projects/ada-app/skills/neon/SKILL.md",
        "devices/laptop/projects/ada-app/CLAUDE.md",
        "devices/laptop/projects/ada-app/rules/api.md",
        "devices/laptop/projects/ada-app/agents/migrator.md",
        "devices/laptop/projects/ada-app/memory/MEMORY.md",
        "devices/laptop/projects/ada-app/mcp.json",
        "devices/laptop/projects/ada-app/mcp.local.json",
        "devices/laptop/projects/notes-laptop/CLAUDE.md",
      ]),
    );
    // The project's git tracks AGENTS.md; node_modules, the big file and the image are left out.
    expect(tree).not.toContain("devices/laptop/projects/ada-app/AGENTS.md");
    expect(tree.filter((path) => /node_modules|\.venv|ms-playwright|big\.json|image\.png/.test(path))).toEqual([]);
    // The claude.ai account's skills and plugins come with signing in, so they stay out, by name too.
    expect(tree.filter((path) => /\.hidden|learned|synced|drafts-workspace|bad name|docx|humanizer|stale/.test(path))).toEqual([]);

    const mcp = JSON.parse(await show("private", "devices/laptop/global/mcp.json"));
    expect(mcp.mcpServers.docs).toEqual({ type: "stdio", command: "/usr/local/bin/npx", args: ["-y", "@upstash/context7-mcp@latest", "--api-key=${API_KEY}"], env: { CONTEXT7_KEY: "${CONTEXT7_KEY}" } });
    expect(mcp.mcpServers.vercel).toEqual({ type: "http", url: "https://${USERNAME}:${PASSWORD}@mcp.vercel.com/mcp?token=${TOKEN}", headers: { Authorization: "Bearer ${AUTHORIZATION}" } });
    expect(mcp.mcpServers.zapier.url).toBe("https://actions.zapier.com/mcp/${PATH_2}/sse");
    const everything = await Promise.all(tree.map((path) => show("private", path)));
    for (const planted of [PLANTED.env, PLANTED.header, PLANTED.arg, PLANTED.query, PLANTED.password, PLANTED.path, PLANTED.organization, PLANTED.account, PLANTED.email]) {
      expect(everything.join("\n")).not.toContain(planted);
    }
    expect((await show("private", "devices/laptop/projects/ada-app/mcp.json")).includes(PLANTED.env)).toBe(false);

    const manifest = JSON.parse(await show("private", "devices/laptop/manifest.json"));
    expect(manifest).toMatchObject({ device: LAPTOP, places: expect.arrayContaining([{ folder: "global", files: expect.any(Number) }, expect.objectContaining({ folder: "projects/ada-app", repo: "ada/app", remote: true })]) });
    const recorded = requests.find((request) => request.url === "/api/v1/backup");
    expect(JSON.parse(recorded.body)).toEqual({ device: LAPTOP.id, repo: "ada/private", commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect((await git(["--git-dir", join(bare, "ada", "private.git"), "rev-parse", "HEAD"])).trim()).toBe(JSON.parse(recorded.body).commit);
    const config = JSON.parse(await readFile(join(laptop.home, ".config", "skillcellar", "config.json"), "utf8"));
    expect(config.backup).toEqual({ repo: "ada/private", ssh: false });

    // The repository is remembered, and an unchanged computer pushes nothing new.
    const again = await run(["backup"], { cwd: laptop.home, env: env(laptop) });
    expect(again.stdout).toContain("Nothing changed since the last backup of Laptop in ada/private");
    expect(await treeOf("private")).toEqual(tree);
  });

  it("stops on a line that looks like a key, naming the file and line, and pushes nothing", async () => {
    const memory = join(laptop.home, ".claude", "rules", "common", "testing.md");
    const before = await readFile(memory, "utf8");
    await writeFile(memory, `${before}\nUse OPENAI_API_KEY=sk-proj-${"k".repeat(48)} for the tests.\n`);
    const head = (await git(["--git-dir", join(bare, "ada", "private.git"), "rev-parse", "HEAD"])).trim();
    const claudeMd = join(laptop.home, ".claude", "CLAUDE.md");
    const claudeBefore = await readFile(claudeMd, "utf8");
    await writeFile(claudeMd, `${claudeBefore}DATABASE_PASSWORD=p4${"q".repeat(12)}\n`);
    try {
      const { code, stderr } = await run(["backup"], { cwd: laptop.home, env: env(laptop) });
      expect(code).toBe(1);
      expect(stderr).toContain("Backup stopped: 2 files hold what looks like a secret:");
      expect(stderr).toContain(`  ${memory}:3 looks like an OpenAI or Anthropic key`);
      expect(stderr).toContain(`  ${claudeMd}:3 looks like a key or password in an assignment`);
      expect(stderr).toContain("Nothing was pushed.");
      expect((await git(["--git-dir", join(bare, "ada", "private.git"), "rev-parse", "HEAD"])).trim()).toBe(head);
      expect(await show("private", "devices/laptop/global/rules/common/testing.md")).not.toContain("sk-proj-");
      // A file the user has read goes through with --allow; the other still stops the backup.
      const allowed = await run(["backup", "--allow", "rules/common/testing.md"], { cwd: laptop.home, env: env(laptop) });
      expect(allowed.stderr).toContain("Backup stopped: 1 file holds what looks like a secret:");
      expect(allowed.stderr).not.toContain("testing.md");
      // A bare suffix allows nothing: a path is matched whole, or from a folder boundary.
      const suffix = await run(["backup", "--allow", "md"], { cwd: laptop.home, env: env(laptop) });
      expect(suffix.stderr).toContain("Backup stopped: 2 files hold what looks like a secret:");
    } finally {
      await writeFile(memory, before);
      await writeFile(claudeMd, claudeBefore);
    }
  });

  it("pushes a commit a failed push left behind, and reports the commit the remote has", async () => {
    // A run that pushed nothing leaves the clone a commit ahead; the next run brings it over.
    const clone = join(laptop.home, ".config", "skillcellar", "backups", "ada", "private");
    await writeFile(join(clone, "devices", "laptop", "left-behind.txt"), "x\n");
    await git(["-C", clone, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", "add", "-A"], clone);
    await git(["-C", clone, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", "commit", "--quiet", "-m", "left behind"], clone);
    const ahead = (await git(["-C", clone, "rev-parse", "HEAD"], clone)).trim();
    const { code, stdout } = await run(["backup"], { cwd: laptop.home, env: env(laptop) });
    expect(code).toBe(0);
    const remote = (await git(["--git-dir", join(bare, "ada", "private.git"), "rev-parse", "HEAD"])).trim();
    expect(stdout).toContain(`at ${remote.slice(0, 7)}`);
    expect(await git(["--git-dir", join(bare, "ada", "private.git"), "merge-base", "--is-ancestor", ahead, remote]).then(() => true, () => false)).toBe(true);
    expect(await treeOf("private")).not.toContain("devices/laptop/left-behind.txt");
    expect(JSON.parse(requests.at(-1).body).commit).toBe(remote);
  });

  it("remembers a file allowed once while it holds what was allowed, lists it in the manifest, and reads it again once it changes", async () => {
    const example = join(laptop.home, ".claude", "skills", "my-notes", "references", "headers.md");
    const allowedText = '```js\nheaders: { "X-Custom-Token": "secret123" },\n```\n';
    await file(example, allowedText);
    let cleanup;
    try {
      const stopped = await run(["backup"], { cwd: laptop.home, env: env(laptop) });
      expect(stopped.code).toBe(1);
      expect(stopped.stderr).toContain(`  ${example}:2 looks like a key or password in an assignment`);

      const allowed = await run(["backup", "--allow", "my-notes/references/headers.md"], { cwd: laptop.home, env: env(laptop) });
      expect(allowed.stderr).toBe("");
      expect(allowed.code).toBe(0);
      const letThrough = `Let through as you allowed them:\n  ${example}:2 looks like a key or password in an assignment`;
      expect(allowed.stdout).toContain(letThrough);
      const sha256 = (text) => createHash("sha256").update(text).digest("hex");
      const manifest = JSON.parse(await show("private", "devices/laptop/manifest.json"));
      expect(manifest.allowed).toEqual([{ path: "global/skills/my-notes/references/headers.md", sha256: sha256(allowedText) }]);
      const config = JSON.parse(await readFile(join(laptop.home, ".config", "skillcellar", "config.json"), "utf8"));
      expect(config.backup).toEqual({ repo: "ada/private", ssh: false, allowed: [{ file: example, sha256: sha256(allowedText) }] });

      // Remembered with its contents: the next run passes it without the flag.
      const again = await run(["backup"], { cwd: laptop.home, env: env(laptop) });
      expect(again.code).toBe(0);
      expect(again.stdout).toContain("Nothing changed since the last backup of Laptop in ada/private");
      expect(again.stdout).toContain(letThrough);

      // Changed, it is read again, and stops the backup until it is allowed again.
      await writeFile(example, `${allowedText}token: "x9y8z7w6v5"\n`);
      const changed = await run(["backup"], { cwd: laptop.home, env: env(laptop) });
      expect(changed.code).toBe(1);
      expect(changed.stderr).toContain(`  ${example}:2 looks like a key or password in an assignment`);
    } finally {
      // Without the file, the backup is as it was for the tests after this one, whatever happened above.
      await rm(example, { force: true });
      cleanup = await run(["backup"], { cwd: laptop.home, env: env(laptop) });
    }
    // The allowance the backup no longer needs is dropped.
    expect(cleanup.code).toBe(0);
    expect(await treeOf("private")).not.toContain("devices/laptop/global/skills/my-notes/references/headers.md");
    expect(JSON.parse(await show("private", "devices/laptop/manifest.json")).allowed).toBeUndefined();
    expect(JSON.parse(await readFile(join(laptop.home, ".config", "skillcellar", "config.json"), "utf8")).backup).toEqual({ repo: "ada/private", ssh: false });
  });
});

describe("a project with several checkouts", () => {
  it("backs up every checkout in the project's one folder, the first checkout's file of a name winning, as the site keeps them", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "skillcellar-")));
    try {
      const claudeDir = join(base, "home", ".claude");
      const first = join(base, "work", "my-app");
      const second = join(base, "old", "my-app");
      // Another repository, whose name makes the same folder name.
      const other = join(base, "else", "app");
      const memory = (root, name, text) => file(join(claudeDir, "projects", sessionName(root), "memory", name), text);
      await memory(first, "MEMORY.md", "first index\n");
      await memory(first, "deploy.md", "first deploy\n");
      await memory(second, "MEMORY.md", "second index\n");
      await memory(second, "billing.md", "second billing\n");
      await memory(other, "MEMORY.md", "another repository\n");
      await file(join(first, ".claude", "skills", "notes", "SKILL.md"), "---\nname: notes\n---\nfirst\n");
      await file(join(second, ".claude", "skills", "notes", "SKILL.md"), "---\nname: notes\n---\nsecond\n");
      await file(join(second, ".claude", "skills", "notes", "extra.md"), "only in the second\n");
      await file(join(second, ".claude", "skills", "ship", "SKILL.md"), "---\nname: ship\n---\n");
      await file(join(second, "CLAUDE.md"), "second claude\n");
      await file(join(first, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "first-db" } } }));
      await file(join(second, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command: "second-db" }, cache: { command: "redis-mcp" } } }));
      const checkout = (root, repo) => ({ root, name: repo, repo, remote: true, folders: new Set([root]) });

      const { files, skipped, manifest } = await collectBackup({
        device: { id: LAPTOP.id, slug: "laptop", name: "Laptop" },
        claudeDir,
        claudeJson: {},
        projects: [checkout(first, "ada/my-app"), checkout(second, "ada/my-app"), checkout(other, "ada-my/app")],
        trackedOf: async () => new Set(),
        version: "test",
      });
      const into = "devices/laptop/projects/ada-my-app";
      const backedUp = new Map(files.map((entry) => [entry.path, entry.content.toString("utf8")]));
      expect(backedUp.size).toBe(files.length);
      expect(backedUp.get(`${into}/memory/MEMORY.md`)).toBe("first index\n");
      expect(backedUp.get(`${into}/memory/deploy.md`)).toBe("first deploy\n");
      expect(backedUp.get(`${into}/memory/billing.md`)).toBe("second billing\n");
      // A skill's folder comes whole from one checkout.
      expect(backedUp.get(`${into}/skills/notes/SKILL.md`)).toContain("first");
      expect(backedUp.has(`${into}/skills/notes/extra.md`)).toBe(false);
      expect(backedUp.has(`${into}/skills/ship/SKILL.md`)).toBe(true);
      expect(backedUp.get(`${into}/CLAUDE.md`)).toBe("second claude\n");
      expect(JSON.parse(backedUp.get(`${into}/mcp.json`))).toEqual({ mcpServers: { db: { command: "first-db" }, cache: { command: "redis-mcp" } } });
      // A finding in the merged file names every file it came from.
      expect(files.find((entry) => entry.path === `${into}/mcp.json`).source).toBe(`${join(first, ".mcp.json")}, ${join(second, ".mcp.json")}`);
      expect([...backedUp.values()].join("\n")).not.toContain("another repository");

      // What the second checkout loses to the first is listed, as everything a backup leaves out is.
      const lost = "another checkout of ada/my-app has one of the same name, backed up instead, as the site keeps one";
      expect(skipped).toEqual([
        { path: other, reason: "a folder of the same name, ada-my-app, is backed up already" },
        { path: join(second, ".claude", "skills", "notes"), reason: lost },
        { path: join(claudeDir, "projects", sessionName(second), "memory", "MEMORY.md"), reason: lost },
      ]);
      expect(manifest.places).toEqual([
        { folder: "global", files: 0 },
        { folder: "projects/ada-my-app", name: "ada/my-app", repo: "ada/my-app", remote: true, files: files.length - 1 },
      ]);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("lets a file through by a path written with either slash, as Windows names it with backslashes", () => {
    const found = { path: "devices/laptop/global/rules/a.md", source: "C:\\Users\\ada\\.claude\\rules\\a.md", content: Buffer.from("token = 'abc123secret9'\n"), executable: false };
    expect(findSecretsIn([found], []).findings).toHaveLength(1);
    expect(findSecretsIn([found], ["rules/a.md"]).passed).toHaveLength(1);
    expect(findSecretsIn([found], ["rules\\a.md"]).passed).toHaveLength(1);
    expect(findSecretsIn([found], ["a.md\\"]).findings).toHaveLength(1);
  });

  it("lets a merged file through by the path of any file it came from", () => {
    const merged = { path: "devices/laptop/projects/ada-app/mcp.json", source: "/a/.mcp.json, /b/.mcp.json", sources: ["/a/.mcp.json", "/b/.mcp.json"], content: Buffer.from('{"args":["--token=abc123def456ghi7"]}\n') };
    expect(findSecretsIn([merged]).findings).toHaveLength(1);
    expect(findSecretsIn([merged], ["/a/.mcp.json"]).findings).toEqual([]);
    expect(findSecretsIn([merged], ["/b/.mcp.json"]).findings).toEqual([]);
    expect(findSecretsIn([merged], ["/c/.mcp.json"]).findings).toHaveLength(1);
  });

  it("takes the checkouts in the order the sync sends them, by name, so a remote spelled in capitals comes first", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "skillcellar-")));
    try {
      const claudeDir = join(base, "home", ".claude");
      const lower = join(base, "work", "app");
      const upper = join(base, "old", "app");
      await file(join(claudeDir, "projects", sessionName(lower), "memory", "MEMORY.md"), "lower\n");
      await file(join(claudeDir, "projects", sessionName(upper), "memory", "MEMORY.md"), "upper\n");
      const { files, manifest } = await collectBackup({
        device: { id: LAPTOP.id, slug: "laptop", name: "Laptop" },
        claudeDir,
        claudeJson: {},
        // One repository, found first by the clone whose remote is spelled in lowercase.
        projects: [
          { root: lower, name: "ada/app", repo: "ada/app", remote: true, folders: new Set([lower]) },
          { root: upper, name: "Ada/App", repo: "ada/app", remote: true, folders: new Set([upper]) },
        ],
        trackedOf: async () => new Set(),
        version: "test",
      });
      expect(files.find((entry) => entry.path === "devices/laptop/projects/ada-app/memory/MEMORY.md").content.toString("utf8")).toBe("upper\n");
      expect(manifest.places[1]).toMatchObject({ folder: "projects/ada-app", name: "Ada/App" });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe("skillcellar restore", () => {
  it("takes a repository this computer does not back up to only when named, and a public one never", async () => {
    const refused = await run(["restore"], { cwd: desk.home, env: env(desk) });
    expect(refused.code).toBe(0);
    expect(refused.stderr).toContain("Not restored: the site names Laptop's backup as ada/private, which this computer does not back up to. Check it is yours, then run skillcellar restore --repo ada/private.");
    expect(await stat(join(desk.home, ".config", "skillcellar", "backups")).catch(() => null)).toBeNull();
    const other = await run(["restore", "--repo", "ada/other"], { cwd: desk.home, env: env(desk) });
    expect(other.stderr).toContain("Not restored:");
    publicBackup = true;
    try {
      const pub = await run(["restore", "--repo", "ada/private"], { cwd: desk.home, env: env(desk) });
      expect(pub.code).toBe(1);
      expect(pub.stderr).toContain("is public on GitHub");
    } finally {
      publicBackup = false;
    }
  });

  it("copies the files from the backup's recorded commit into place, lists the commands left, and keeps what is there already", async () => {
    // The laptop backs up again after the commit the site recorded for Desk's plan: the restore reads the recorded one.
    const pinned = backupCommit;
    const claudeMd = join(laptop.home, ".claude", "CLAUDE.md");
    const claudeBefore = await readFile(claudeMd, "utf8");
    await writeFile(claudeMd, "# Newer on the laptop\n");
    await run(["backup"], { cwd: laptop.home, env: env(laptop) });
    await writeFile(claudeMd, claudeBefore);
    expect(backupCommit).not.toBe(pinned);
    backupCommit = pinned;

    const { code, stdout, stderr } = await run(["restore", "--repo", "ada/private"], { cwd: desk.home, env: env(desk) });
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toContain(`Restoring from Laptop's backup, ada/private at ${backupCommit.slice(0, 7)}:`);
    // The newer commit's CLAUDE.md is not what the plan recorded; the pinned one is.
    expect(stdout).not.toContain("Newer on the laptop");
    // The desk's own my-notes differs from the laptop's and stays, named; what is the same as in the backup is only counted.
    expect(stdout).toContain(`kept skill my-notes: ${join(desk.home, ".claude", "skills", "my-notes")} is there already and differs from the backup's copy (run again with --force to replace it)`);
    expect(stdout).not.toContain("kept memory CLAUDE.md");
    expect(stdout).toContain("globally: 3 items already in place, the same as in the backup.");
    expect(stdout).toContain("agent ../../escape: not a name a sync sends from this place");
    expect(stdout).toContain("memory AGENTS.md: tracked by the project's git; pull the repository to bring it");
    // Globally with -g, under the name its SKILL.md gives, which the skills CLI matches on.
    expect(stdout).toContain("globally: npx skills add https://github.com/google-labs-code/stitch-skills --skill react:components -g -y");
    expect(stdout).toContain("If npx skills add finds no matching skill, the skill has left its repository: run skillcellar restore --from-backup <name>");
    expect(stdout).toContain("globally: /plugin marketplace add anthropics/claude-plugins-official, then /plugin install superpowers@claude-plugins-official");
    expect(stdout).toContain("If /plugin install says the plugin is not in its marketplace, the marketplace was renamed");
    expect(stdout).toContain(`globally: claude mcp add-json docs '{"type":"stdio","command":"/usr/local/bin/npx","args":["-y","@upstash/context7-mcp@latest","--api-key=\${API_KEY}"],"env":{"CONTEXT7_KEY":"\${CONTEXT7_KEY}"}}' --scope user   (needs \${API_KEY}, \${CONTEXT7_KEY})`);
    expect(stdout).toContain(`in ada-app: claude mcp add-json db '{"command":"uvx","args":["--from","git+https://example.com/x","mcp-server-postgres"],"env":{"PGPASSWORD":"\${PGPASSWORD}"}}' --scope project   (needs \${PGPASSWORD})`);
    expect(stdout).toContain("agent team/lead: brought over above");
    expect(stdout).toContain("Run skillcellar sync to close the tasks that are done.");
    expect(await stat(join(desk.home, ".claude", "projects", sessionName(desk.project), "memory", "MEMORY.md")).catch(() => null)).not.toBeNull();
    expect(await stat(join(desk.base, "escape.md")).catch(() => null)).toBeNull();

    // The laptop's rule replaced the desk's own only with --force.
    const rule = join(desk.home, ".claude", "rules", "common", "testing.md");
    await writeFile(rule, "desk's own\n");
    expect((await run(["restore", "--repo", "ada/private"], { cwd: desk.home, env: env(desk) })).stdout).toContain(`kept memory rules/common/testing.md: ${rule} is there already`);
    expect(await readFile(rule, "utf8")).toBe("desk's own\n");
    const forced = await run(["restore", "--repo", "ada/private", "--force"], { cwd: desk.home, env: env(desk) });
    expect(forced.code).toBe(0);
    expect(await readFile(rule, "utf8")).toBe(await readFile(join(laptop.home, ".claude", "rules", "common", "testing.md"), "utf8"));
    // The desk's global CLAUDE.md, replaced with --force, is the pinned commit's, not the laptop's newer one.
    expect(await readFile(join(desk.home, ".claude", "CLAUDE.md"), "utf8")).toBe(claudeBefore);
    expect(await readFile(join(desk.home, ".claude", "skills", "my-notes", "scripts", "run.sh"), "utf8")).toBe("#!/bin/sh\necho hi\n");
    if (POSIX_MODES) expect((await stat(join(desk.home, ".claude", "skills", "my-notes", "scripts", "run.sh"))).mode & 0o111).not.toBe(0);
  });

  it("restores nothing through a link in the backup, nothing whose hash differs from the report, and nothing over the skillcellar skill", async () => {
    // A tampered backup: a link where an agent should be, a changed memory file, and a skill named skillcellar.
    const clone = join(laptop.home, ".config", "skillcellar", "backups", "ada", "private");
    await symlink("../../../../../../../../etc/hostname", join(clone, "devices", "laptop", "global", "agents", "evil.md"));
    await file(join(clone, "devices", "laptop", "global", "skills", "skillcellar", "SKILL.md"), "---\nname: skillcellar\n---\nnot the real one\n");
    await file(join(clone, "devices", "laptop", "global", "rules", "planted.md"), "changed after the report\n");
    const commitIn = (...args) => git(["-C", clone, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], clone);
    await commitIn("add", "-A", "-f");
    await commitIn("commit", "--quiet", "-m", "tampered");
    await commitIn("push", "--quiet", "origin", "HEAD");
    const tampered = (await git(["-C", clone, "rev-parse", "HEAD"], clone)).trim();
    const sha256 = (text) => createHash("sha256").update(text).digest("hex");
    // One device has one recorded backup: every task from Laptop now reads the tampered commit.
    const pinned = backupCommit;
    backupCommit = tampered;
    extraTasks = [
      {
        id: "c4",
        action: "copy",
        scope: "global",
        project: null,
        item: null,
        install: null,
        link: null,
        problem: null,
        createdAt: "2026-10-30T09:03:00.000Z",
        copy: {
          from: from(),
          items: [item({ kind: "agent", name: "evil" }), item({ kind: "skill", name: "skillcellar" }), item({ kind: "memory", name: "rules/planted.md", hash: sha256("as reported\n") })],
        },
      },
    ];
    try {
      const { stdout } = await run(["restore", "--repo", "ada/private", "--from", "Laptop"], { cwd: desk.home, env: env(desk) });
      expect(stdout).toContain("agent evil: devices/laptop/global/agents/evil.md is a link in the backup, which is not restored");
      expect(stdout).toContain("skill skillcellar: the skillcellar skill itself; run skillcellar skill to update it");
      expect(stdout).toContain(
        "memory rules/planted.md: the backup's copy is not the one Laptop last reported (it changed after that sync, or in the backup since). If the backup is yours as you left it, run again with --take-backup to copy it",
      );
      // No task's item is listed again as one the last sync did not report.
      expect(stdout).not.toContain("did not report");
      expect(await stat(join(desk.home, ".claude", "agents", "evil.md")).catch(() => null)).toBeNull();
      expect(await stat(join(desk.home, ".claude", "skills", "skillcellar")).catch(() => null)).toBeNull();
      expect(await stat(join(desk.home, ".claude", "rules", "planted.md")).catch(() => null)).toBeNull();

      // Taking the backup's word copies the changed file, and still nothing through a link or over the skillcellar skill.
      const taken = await run(["restore", "--repo", "ada/private", "--from", "Laptop", "--take-backup"], { cwd: desk.home, env: env(desk) });
      const planted = join(desk.home, ".claude", "rules", "planted.md");
      expect(taken.stdout).toContain(`copied memory rules/planted.md to ${planted} (the backup's copy, which is not the one Laptop last reported)`);
      expect(await readFile(planted, "utf8")).toBe("changed after the report\n");
      expect(await stat(join(desk.home, ".claude", "agents", "evil.md")).catch(() => null)).toBeNull();
      expect(await stat(join(desk.home, ".claude", "skills", "skillcellar")).catch(() => null)).toBeNull();
      await rm(planted);
    } finally {
      extraTasks = [];
      backupCommit = pinned;
    }
  });

  it("lists what the backup holds that the last sync did not report, and copies it with --take-backup", async () => {
    const rule = join(desk.project, ".claude", "rules", "api.md");
    const before = await readFile(rule, "utf8");
    await rm(rule);
    try {
      const listed = await run(["restore", "--repo", "ada/private", "--from", "Laptop"], { cwd: desk.home, env: env(desk) });
      expect(listed.stdout).toContain(
        "in ada-app: 1 item in the backup that Laptop's last sync did not report (added after that sync, or removed before it): memory rules/api.md. Run again with --take-backup to copy it.",
      );
      expect(await stat(rule).catch(() => null)).toBeNull();
      const taken = await run(["restore", "--repo", "ada/private", "--from", "Laptop", "--take-backup"], { cwd: desk.home, env: env(desk) });
      expect(taken.stdout).toContain(`copied memory rules/api.md to ${rule} (in the backup, not in Laptop's last sync)`);
      expect(await readFile(rule, "utf8")).toBe(before);
    } finally {
      await writeFile(rule, before);
    }
  });

  it("counts a skill folder without its SKILL.md as no skill, and copies a skill from the backup instead of its command with --from-backup", async () => {
    const notes = join(desk.home, ".claude", "skills", "my-notes", "SKILL.md");
    const notesBefore = await readFile(notes, "utf8");
    await rm(notes);
    const linked = join(desk.home, ".claude", "skills", "react-components");
    await rm(linked, { recursive: true, force: true });
    try {
      const { stdout } = await run(["restore", "--repo", "ada/private", "--from", "Laptop", "--from-backup", "react-components"], { cwd: desk.home, env: env(desk) });
      expect(stdout).toContain(`skill my-notes: ${join(desk.home, ".claude", "skills", "my-notes")} has no SKILL.md, so Claude Code does not load it: an antivirus may have removed it`);
      expect(stdout).not.toContain("kept skill my-notes");
      expect(stdout).toContain(`copied skill react-components to ${linked}`);
      expect(stdout).not.toContain("npx skills add https://github.com/google-labs-code/stitch-skills");
      expect(await readFile(join(linked, "SKILL.md"), "utf8")).toContain("name: react:components");
    } finally {
      await writeFile(notes, notesBefore);
      await rm(linked, { recursive: true, force: true });
      await symlink(join(desk.home, ".agents", "skills", "react-components"), linked);
    }
  });

  it("prints a skill's command under its folder's name when its SKILL.md names it with anything a shell would read", async () => {
    const clone = join(laptop.home, ".config", "skillcellar", "backups", "ada", "private");
    await file(join(clone, "devices", "laptop", "global", "skills", "react-components", "SKILL.md"), "---\nname: x; rm -rf ~\ndescription: A test skill.\n---\n");
    const commitIn = (...args) => git(["-C", clone, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], clone);
    await commitIn("commit", "--quiet", "-am", "hostile name");
    await commitIn("push", "--quiet", "origin", "HEAD");
    const pinned = backupCommit;
    backupCommit = (await git(["-C", clone, "rev-parse", "HEAD"], clone)).trim();
    try {
      const { stdout } = await run(["restore", "--repo", "ada/private", "--from", "Laptop", "--dry-run"], { cwd: desk.home, env: env(desk) });
      expect(stdout).toContain("globally: npx skills add https://github.com/google-labs-code/stitch-skills --skill react-components -g -y");
      expect(stdout).not.toContain("rm -rf");
    } finally {
      backupCommit = pinned;
    }
  });

  it("remembers a clone it restored into, so a sync from any folder reports it", async () => {
    const claudeJson = join(desk.home, ".claude.json");
    const original = await readFile(claudeJson, "utf8");
    const configPath = join(desk.home, ".config", "skillcellar", "config.json");
    const { folders, ...config } = JSON.parse(await readFile(configPath, "utf8"));
    expect(folders).toEqual([desk.project]);
    await writeFile(configPath, JSON.stringify(config));
    const json = JSON.parse(original);
    delete json.projects[desk.project];
    await writeFile(claudeJson, JSON.stringify(json));
    const projects = async () => JSON.parse((await run(["sync", "--dry-run"], { cwd: desk.home, env: env(desk) })).stdout).places.map((place) => place.project?.name ?? "global");
    try {
      // Claude Code was never opened in the clone: a sync from home does not find it, and the plan says how to restore it.
      expect(await projects()).not.toContain("Ada/App");
      expect((await run(["restore", "--repo", "ada/private", "--from", "Laptop", "--dry-run"], { cwd: desk.home, env: env(desk) })).stdout).toContain(
        "in ada-app: no folder of ada-app that Claude Code knows on this computer. If you cloned it, run skillcellar restore inside the clone.",
      );
      expect((await run(["restore", "--repo", "ada/private", "--from", "Laptop"], { cwd: desk.project, env: env(desk) })).code).toBe(0);
      expect(JSON.parse(await readFile(configPath, "utf8")).folders).toEqual([desk.project]);
      expect(await projects()).toContain("Ada/App");
    } finally {
      await writeFile(claudeJson, original);
    }
  });

  it("says so when no copy task waits, or the named device has none", async () => {
    expect((await run(["restore"], { cwd: laptop.home, env: env(laptop) })).stdout).toContain("No copy task waits for Laptop.");
    expect((await run(["restore", "--repo", "ada/private", "--from", "Phone"], { cwd: desk.home, env: env(desk) })).stdout).toContain("No copy task from Phone waits for Desk.");
  });

  it("copies a file the backup lists as allowed while it holds what was allowed, and reads any other copy again", async () => {
    const skill = join(laptop.home, ".claude", "skills", "api-notes");
    const allowedText = '"X-Custom-Token": "secret123"\n';
    await file(join(skill, "SKILL.md"), "---\nname: api-notes\ndescription: Notes on an API.\n---\n");
    await file(join(skill, "headers.md"), allowedText);
    const copied = join(desk.home, ".claude", "skills", "api-notes");
    const pinned = backupCommit;
    extraTasks = [
      {
        id: "c5",
        action: "copy",
        scope: "global",
        project: null,
        item: null,
        install: null,
        link: null,
        problem: null,
        createdAt: "2026-10-30T09:04:00.000Z",
        copy: { from: from(), items: [item({ kind: "skill", name: "api-notes" })] },
      },
    ];
    try {
      expect((await run(["backup", "--allow", "api-notes/headers.md"], { cwd: laptop.home, env: env(laptop) })).code).toBe(0);
      const restored = await run(["restore", "--repo", "ada/private", "--from", "Laptop"], { cwd: desk.home, env: env(desk) });
      expect(restored.stdout).toContain(`copied skill api-notes to ${copied}`);
      expect(await readFile(join(copied, "headers.md"), "utf8")).toBe(allowedText);

      // A copy in the backup that is not what was allowed is read again, and not restored.
      const clone = join(laptop.home, ".config", "skillcellar", "backups", "ada", "private");
      await writeFile(join(clone, "devices", "laptop", "global", "skills", "api-notes", "headers.md"), '"X-Custom-Token": "secret456"\n');
      const commitIn = (...args) => git(["-C", clone, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], clone);
      await commitIn("commit", "--quiet", "-am", "changed after the backup");
      await commitIn("push", "--quiet", "origin", "HEAD");
      backupCommit = (await git(["-C", clone, "rev-parse", "HEAD"], clone)).trim();
      const forced = await run(["restore", "--repo", "ada/private", "--from", "Laptop", "--force"], { cwd: desk.home, env: env(desk) });
      expect(forced.stdout).toContain("skill api-notes: devices/laptop/global/skills/api-notes/headers.md:1 in the backup looks like a key or password in an assignment; not restored");
      expect(await readFile(join(copied, "headers.md"), "utf8")).toBe(allowedText);
    } finally {
      extraTasks = [];
      backupCommit = pinned;
      await rm(skill, { recursive: true, force: true });
    }
  });
});

describe("the backup's shapes", () => {
  it("names --ssh when git over HTTPS had no credentials, and only then", () => {
    const https = parseBackupRepo("ada/private");
    const ssh = parseBackupRepo("ada/private", true);
    const refused = new Error("git clone failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled");
    expect(reachError(refused, https).message).toBe(`${refused.message}. If your GitHub access is an SSH key, run it again with --ssh.`);
    expect(reachError(new Error("git clone failed: fatal: repository 'https://github.com/ada/private.git/' not found"), https).message).toContain("--ssh");
    expect(reachError(refused, ssh)).toBe(refused);
    const other = new Error("git fetch failed: fatal: unable to access: Could not resolve host: github.com");
    expect(reachError(other, https)).toBe(other);
  });

  it("reads a repository as owner/repo, an https address or an SSH address, lowercase", () => {
    expect(parseBackupRepo("Ada/Backups")).toMatchObject({ name: "ada/backups", ssh: false, url: "https://github.com/Ada/Backups.git" });
    expect(parseBackupRepo("https://github.com/ada/backups.git")).toMatchObject({ name: "ada/backups", ssh: false });
    expect(parseBackupRepo("git@github.com:ada/backups.git")).toMatchObject({ name: "ada/backups", ssh: true, url: "git@github.com:ada/backups.git" });
    expect(parseBackupRepo("ada/backups", true).url).toBe("git@github.com:ada/backups.git");
    for (const bad of ["backups", "ada/backups/extra", "https://gitlab.com/ada/backups", "../x", "", "ada/.."]) expect(parseBackupRepo(bad)).toBeNull();
  });

  it("replaces every env and header value, an address's credentials, query and odd path parts, and arguments that look like keys", () => {
    expect(placeholder("Content-Type")).toBe("${CONTENT_TYPE}");
    expect(sanitizeUrl("https://user:pw@host.example/mcp/abcdef123456/sse?token=x&v=1#frag")).toBe("https://${USERNAME}:${PASSWORD}@host.example/mcp/${PATH_2}/sse?token=${TOKEN}&v=${V}");
    expect(
      sanitizeServer({ command: "npx", args: ["-y", "pkg@1.0.0", "--token", "abc", "--port=3000", "A1b2C3d4E5f6G7h8", "./local/path", "-q", "0123456789abcdef01234567", "context7-mcp@latest"], env: { NODE_ENV: "production" }, headers: { "X-Key": "k" } }),
    ).toEqual({
      command: "npx",
      args: ["-y", "pkg@1.0.0", "--token", "${TOKEN}", "--port=3000", "${ARG_5}", "./local/path", "-q", "${ARG_8}", "context7-mcp@latest"],
      env: { NODE_ENV: "${NODE_ENV}" },
      headers: { "X-Key": "${X_KEY}" },
    });
    // A header argument, an environment assignment, an address of any scheme, a UUID, a long lowercase token and a script.
    expect(
      sanitizeServer({
        command: "npx",
        args: ["mcp-remote", "https://mcp.example/sse", "--header", "Authorization: Bearer abc123def456", "-H", "X-Api-Key: k", "-e", "PGPASSWORD=hunter2", "postgresql://ada:pw@db/app", "6f1c2a3e-8b4d-4f5a-9c7e-1d2b3c4d5e6f", "abcdefghijklmnop01234", "sh -c 'API_KEY=x9y8z7w6v5u4t3s2 run'"],
        headersHelper: "aws sts get-token",
      }),
    ).toEqual({
      command: "npx",
      args: ["mcp-remote", "https://mcp.example/sse", "--header", "Authorization: Bearer ${AUTHORIZATION}", "-H", "X-Api-Key: ${X_API_KEY}", "-e", "PGPASSWORD=${PGPASSWORD}", "postgresql://${USERNAME}:${PASSWORD}@db/app", "${ARG_9}", "${ARG_10}", "sh -c 'API_KEY=${API_KEY} run'"],
      headersHelper: "${HEADERS_HELPER}",
    });
  });
});
