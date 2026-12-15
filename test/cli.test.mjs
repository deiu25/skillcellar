import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncPayloadSchema } from "@/lib/sync/schemas";
import { LOCK_HASH, makeComputer, PLANTED, POSIX_MODES, run, sessionName, TREE_HASH } from "./fixture.mjs";

const KEY = `skc_${"a".repeat(64)}`;
const REVOKED = `skc_${"b".repeat(64)}`;
const LAPTOP = { id: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", slug: "laptop", name: "Laptop" };
const APP = { slug: "ada-app", name: "ada-app", repo: "ada/app" };
/** What the site's check answers for Laptop: two outdated items, two current, one it cannot tell. */
const CHECK = {
  device: LAPTOP,
  syncedAt: "2026-10-30T19:55:00.000Z",
  checkedAt: "2026-10-30T20:00:00.000Z",
  counts: { current: 2, outdated: 2, unknown: 1 },
  items: [
    {
      scope: "global",
      project: null,
      kind: "skill",
      name: "react-components",
      status: "outdated",
      installed: TREE_HASH,
      latest: "6369f4649de69bd6857c9bc3b058a77206009238",
      source: "https://github.com/google-labs-code/stitch-skills",
      update: { method: "npx-skills", command: "npx skills update react-components -g" },
      note: null,
    },
    { scope: "global", project: null, kind: "plugin", name: "superpowers@claude-plugins-official", status: "current", installed: "7.0.0", latest: "7.0.0", source: "https://github.com/anthropics/claude-plugins-official", update: null, note: null },
    { scope: "project", project: APP, kind: "skill", name: "my-notes", status: "outdated", installed: LOCK_HASH, latest: "b".repeat(64), source: null, update: { method: "pull", command: "skillcellar pull my-notes --force --scope project" }, note: null },
    { scope: "project", project: APP, kind: "skill", name: "neon", status: "unknown", installed: LOCK_HASH, latest: null, source: "https://github.com/neondatabase/agent-skills", update: null, note: "npx skills installed it in a project, which the site cannot compare" },
    { scope: "project", project: APP, kind: "plugin", name: "app-helper@team", status: "current", installed: "2.1.0", latest: "2.1.0", source: "https://gitlab.com/team/plugins.git", update: null, note: null },
  ],
};

let computer;
let site;
let server;
const received = [];

/** A stand-in for the site's /api/v1 routes, answering the way they do. */
function fakeSite(request, response) {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const answer = (status, json) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (request.headers.authorization !== `Bearer ${KEY}`) return answer(401, { error: "The site refused this API key: it was revoked or mistyped, its account is suspended, or the site could not check it just now." });
    if (request.method === "GET" && request.url === "/api/v1/library") return answer(200, { account: { email: "ada@example.com" }, devices: [LAPTOP] });
    if (request.method === "GET" && request.url.startsWith("/api/v1/check?")) {
      received.push(request.url);
      return new URL(request.url, "http://localhost").searchParams.get("device") === LAPTOP.id ? answer(200, CHECK) : answer(404, { error: "This computer's device is no longer in your account." });
    }
    if (request.method === "POST" && request.url === "/api/v1/devices") {
      const { name } = JSON.parse(body);
      return name.toLowerCase() === "laptop" ? answer(409, { error: "You have a device with that name.", device: LAPTOP }) : answer(201, { device: { id: "d2", slug: "desk", name } });
    }
    if (request.method === "POST" && request.url === "/api/v1/sync") {
      const payload = JSON.parse(body);
      received.push(payload);
      const projects = payload.places.flatMap((place) => (place.project ? [place.project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")] : []));
      const items = payload.places.reduce((n, place) => n + place.items.length, 0);
      return answer(200, { projects, added: items, kept: 0, removed: 0, skipped: 0, left: ["notes: your project notes-laptop is a project with a git remote; sync this folder on its own with --project <another name>."] });
    }
    answer(404, { error: "Not found." });
  });
}

beforeAll(async () => {
  computer = await makeComputer();
  server = createServer(fakeSite);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://localhost:${server.address().port}`;
});

const others = [];

afterAll(async () => {
  server.close();
  await Promise.all([computer.base, ...others].map((dir) => rm(dir, { recursive: true, force: true })));
});

const env = () => ({ HOME: computer.home });

/** A computer of its own, for a test that changes it. */
async function another(change) {
  const other = await makeComputer();
  others.push(other.base);
  await change(other);
  return other;
}

const notesFile = (home) => join(home, ".claude", "skills", "my-notes", "references", "a.md");
const names = (place) => place.items.map((item) => `${item.kind}:${item.name}`);

describe("skillcellar sync --dry-run", () => {
  it("prints one payload for the whole computer: the global place, then every project Claude Code knows", async () => {
    const { code, stdout, stderr } = await run(["sync", "--dry-run"], { cwd: computer.home, env: env() });
    expect(code).toBe(0);
    expect(stderr).toContain("bad name");
    expect(stderr).toContain("socket");
    const payload = JSON.parse(stdout);
    expect(payload).toMatchObject({ device: null, complete: true });
    const [global, app, notes, ...rest] = payload.places;
    expect(rest).toEqual([]);

    expect(global).toMatchObject({ scope: "global", project: null });
    expect(names(global)).toEqual([
      "skill:my-notes",
      "skill:react-components",
      "plugin:local-tool@my-folder",
      "plugin:superpowers@claude-plugins-official",
      "mcp:docs",
      "mcp:vercel",
      "mcp:zapier",
      "mcp:local",
      "memory:CLAUDE.md",
      "memory:rules/common/testing.md",
      "agent:reviewer",
      "agent:team/lead",
    ]);
    expect(global.items[0]).toMatchObject({ source: null, skillPath: null, hashKind: "sha256", hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(global.items[1]).toEqual({
      kind: "skill",
      name: "react-components",
      source: "https://github.com/google-labs-code/stitch-skills",
      skillPath: "skills/react-components",
      hash: TREE_HASH,
      hashKind: "git-tree",
      version: null,
      tracked: false,
    });
    // A marketplace of local folders is named, never located.
    expect(global.items[2]).toMatchObject({ source: null, hashKind: "version", version: "58267944f921" });
    expect(global.items[3]).toMatchObject({ source: "https://github.com/anthropics/claude-plugins-official", version: "7.0.0" });
    // An MCP server by what it runs: the command's name and the package, or the address up to a key in its path.
    expect(global.items.filter((item) => item.kind === "mcp").map((item) => [item.name, item.transport, item.target])).toEqual([
      ["docs", "stdio", "npx @upstash/context7-mcp@latest"],
      ["vercel", "http", "https://mcp.vercel.com/mcp"],
      ["zapier", "sse", "https://actions.zapier.com/mcp"],
      ["local", "stdio", "node"],
    ]);
    expect(global.items.find((item) => item.name === "CLAUDE.md")).toMatchObject({ hashKind: "sha256", hash: expect.stringMatching(/^[0-9a-f]{64}$/) });

    expect(app).toMatchObject({ scope: "project", project: { name: "Ada/App", repo: "ada/app", remote: true } });
    expect(app.items.slice(0, 2)).toEqual([
      { kind: "skill", name: "neon", source: "https://github.com/neondatabase/agent-skills", skillPath: "skills/neon", hash: LOCK_HASH, hashKind: "sha256", version: null, tracked: false },
      { kind: "plugin", name: "app-helper@team", source: "https://gitlab.com/team/plugins.git", skillPath: null, hash: null, hashKind: "version", version: "2.1.0", tracked: false },
    ]);
    expect(names(app).slice(2)).toEqual(["mcp:db", "mcp:figma", "memory:CLAUDE.md", "memory:AGENTS.md", "memory:rules/api.md", "memory:memory/MEMORY.md", "agent:migrator"]);
    expect(app.items.filter((item) => item.kind === "mcp").map((item) => item.target)).toEqual(["uvx mcp-server-postgres", "http://127.0.0.1:3845/mcp"]);

    // A folder with no git remote, which Claude Code knows only from a session, is this computer's own.
    expect(notes).toMatchObject({ scope: "project", project: { name: "notes", repo: null, remote: false } });
    expect(names(notes)).toEqual(["memory:CLAUDE.md"]);

    // After the payload, counts alone: no project's name, so the line can be shown to anyone.
    const counts = stderr.trim().split("\n").at(-1);
    expect(counts).toBe("Not sent. A sync would report, globally and in 2 projects: 3 skills, 3 plugins, 6 MCP servers, 7 memory files, 3 agents.");
    expect(stdout).not.toContain("Not sent.");
  });

  it("marks the project files its git tracks, which a clone brings and a backup leaves out", async () => {
    const other = await another(async (computer) => {
      const commit = (...args) => new Promise((done, fail) => execFile("git", ["-C", computer.project, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], (error) => (error ? fail(error) : done())));
      await commit("add", "CLAUDE.md", ".claude/skills/neon/SKILL.md");
      await commit("commit", "--quiet", "-m", "tracked");
    });
    const { stdout } = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    const [global, app] = JSON.parse(stdout).places;
    expect(global.items.every((item) => item.tracked === false)).toBe(true);
    expect(app.items.filter((item) => item.tracked).map((item) => `${item.kind}:${item.name}`)).toEqual(["skill:neon", "memory:CLAUDE.md"]);
  });

  it("sends no path, file content, environment or header value, argument, query or credentials", async () => {
    const { stdout } = await run(["sync", "--dry-run"], { cwd: computer.project, env: env() });
    expect(stdout).not.toContain(computer.base);
    expect(stdout).not.toMatch(/"(\/|[A-Za-z]:\\)/);
    for (const planted of Object.values(PLANTED)) expect(stdout).not.toContain(planted);
    expect(stdout).not.toContain("?");
  });

  it("prints a payload the site's own schema takes as it is", async () => {
    const { stdout } = await run(["sync", "--dry-run"], { cwd: computer.project, env: env() });
    expect(syncPayloadSchema.safeParse({ ...JSON.parse(stdout), device: LAPTOP.id }).error).toBeUndefined();
  });

  it("reports the skills and plugins Claude Code downloaded from the signed-in claude.ai account apart, by kind and name, and no other account's", async () => {
    const { stdout } = await run(["sync", "--dry-run"], { cwd: computer.home, env: env() });
    const payload = JSON.parse(stdout);
    expect(payload.account).toEqual({
      signIn: "claude-ai",
      synced: true,
      items: [
        { kind: "skill", name: "docx" },
        { kind: "plugin", name: "humanizer" },
      ],
    });
    const everywhere = payload.places.flatMap(names);
    for (const name of ["skill:docx", "skill:stale", "plugin:humanizer", "skill:synced"]) expect(everywhere).not.toContain(name);
    expect(stdout).not.toContain("stale");
  });

  it("says a computer signed in another way has none: no claude.ai account in .claude.json, or Bedrock, Vertex or Foundry turned on", async () => {
    const account = async (home, extra = {}) => JSON.parse((await run(["sync", "--dry-run"], { cwd: home, env: { HOME: home, ...extra } })).stdout).account;
    const other = { signIn: "other", synced: false, items: [] };
    expect(await account(computer.home, { CLAUDE_CODE_USE_BEDROCK: "1" })).toEqual(other);
    expect(await account(computer.home, { CLAUDE_CODE_USE_VERTEX: "true" })).toEqual(other);
    expect(await account(computer.home, { CLAUDE_CODE_USE_FOUNDRY: "1" })).toEqual(other);
    expect((await account(computer.home, { CLAUDE_CODE_USE_BEDROCK: "0" })).synced).toBe(true);

    const keyed = await another(async ({ home }) => {
      const json = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
      await writeFile(join(home, ".claude.json"), JSON.stringify({ ...json, oauthAccount: undefined }));
    });
    expect(await account(keyed.home)).toEqual(other);

    const waiting = await another(async ({ home }) => {
      await rm(join(home, ".claude", "skills", "synced"), { recursive: true });
      await rm(join(home, ".claude", "plugins", "synced"), { recursive: true });
    });
    expect(await account(waiting.home)).toEqual({ signIn: "claude-ai", synced: false, items: [] });
  });

  it("reports only the project it is run in with --project, under that name, and refuses a name with no letter or digit, or one given outside a project", async () => {
    const named = await run(["sync", "--dry-run", "--project", "Work"], { cwd: join(computer.project, ".claude"), env: env() });
    const payload = JSON.parse(named.stdout);
    expect(payload.complete).toBe(false);
    expect(payload.places.map((place) => place.project)).toEqual([null, { name: "Work", repo: "ada/app", remote: true }]);
    // Its session memory comes with it, though the session ran in the project's root.
    expect(names(payload.places[1])).toContain("memory:memory/MEMORY.md");

    const blank = await run(["sync", "--dry-run", "--project", "!!!"], { cwd: computer.project, env: env() });
    expect(blank.code).toBe(2);
    expect(blank.stderr).toContain("--project needs a letter a–z or a digit 0–9.");
    expect((await run(["sync", "--dry-run", "--project", "Work"], { cwd: computer.home, env: env() })).code).toBe(2);
  });

  it("reports a skill whose folder ends in -workspace, and skips skill-creator's eval workspace, which has no SKILL.md of its own", async () => {
    const other = await another(async ({ home }) => {
      await mkdir(join(home, ".claude", "skills", "gsd-workspace"), { recursive: true });
      await writeFile(join(home, ".claude", "skills", "gsd-workspace", "SKILL.md"), "---\nname: gsd-workspace\ndescription: Workspaces.\n---\n");
    });
    const { stdout } = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    const skills = names(JSON.parse(stdout).places[0]).filter((name) => name.startsWith("skill:"));
    expect(skills).toEqual(["skill:gsd-workspace", "skill:my-notes", "skill:react-components"]);
  });

  it("counts the home folder, a folder that is gone and Claude Code's own folder as no project, also through a link to home", async () => {
    const other = await another(async ({ home }) => {
      const json = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
      json.projects[join(home, ".claude", "homunculus")] = { mcpServers: {} };
      await mkdir(join(home, ".claude", "homunculus", ".claude", "skills", "x"), { recursive: true });
      await writeFile(join(home, ".claude", "homunculus", "CLAUDE.md"), "# Not a project\n");
      await writeFile(join(home, ".claude.json"), JSON.stringify(json));
    });
    const { stdout } = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    expect(JSON.parse(stdout).places.map((place) => place.project?.name ?? "global")).toEqual(["global", "Ada/App", "notes"]);

    const link = join(other.base, "home-link");
    await symlink(other.home, link);
    const linked = await run(["sync", "--dry-run", "--project", "x"], { cwd: other.home, env: { HOME: link } });
    expect(linked.code).toBe(2);
  });

  it("sends every checkout of the repository it runs in with --project, so none loses what only another reported", async () => {
    const other = await another(async ({ base, home }) => {
      const worktree = join(base, "work", "app-two");
      await new Promise((done, fail) => execFile("git", ["init", "-q", worktree], (error) => (error ? fail(error) : done())));
      await new Promise((done, fail) => execFile("git", ["-C", worktree, "remote", "add", "origin", "https://github.com/ada/app.git"], (error) => (error ? fail(error) : done())));
      const json = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
      json.projects[worktree] = { mcpServers: {} };
      await writeFile(join(home, ".claude.json"), JSON.stringify(json));
    });
    const { stdout } = await run(["sync", "--dry-run", "--project", "App"], { cwd: other.project, env: { HOME: other.home } });
    const payload = JSON.parse(stdout);
    expect(payload.complete).toBe(false);
    expect(payload.places.slice(1).map((place) => place.project)).toEqual([
      { name: "App", repo: "ada/app", remote: true },
      { name: "App", repo: "ada/app", remote: true },
    ]);
  });

  it("merges two checkouts of one repository into one place on the site, sending each", async () => {
    const other = await another(async ({ base, home, project }) => {
      const worktree = join(base, "work", "app-two");
      await new Promise((done, fail) => execFile("git", ["init", "-q", worktree], (error) => (error ? fail(error) : done())));
      await new Promise((done, fail) => execFile("git", ["-C", worktree, "remote", "add", "origin", "https://github.com/ada/app.git"], (error) => (error ? fail(error) : done())));
      await writeFile(join(worktree, "CLAUDE.md"), "# Two\n");
      const json = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
      json.projects[worktree] = { mcpServers: {} };
      json.projects[project] = json.projects[project] ?? { mcpServers: {} };
      await writeFile(join(home, ".claude.json"), JSON.stringify(json));
    });
    const { stdout } = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    const projects = JSON.parse(stdout).places.slice(1).map((place) => place.project);
    expect(projects.filter((project) => project.repo === "ada/app")).toHaveLength(2);
  });

  it("reads the skills CLI's lock under XDG_STATE_HOME when that is set, where the skills CLI writes it then", async () => {
    const state = join(computer.base, "state");
    const lock = JSON.parse(await readFile(join(computer.home, ".agents", ".skill-lock.json"), "utf8"));
    const entry = { ...lock.skills["react:components"], skillFolderHash: "d".repeat(40) };
    await mkdir(join(state, "skills"), { recursive: true });
    await writeFile(join(state, "skills", ".skill-lock.json"), JSON.stringify({ ...lock, skills: { "react:components": entry } }));

    const { stdout } = await run(["sync", "--dry-run"], { cwd: computer.home, env: { ...env(), XDG_STATE_HOME: state } });
    expect(JSON.parse(stdout).places[0].items.find((item) => item.name === "react-components").hash).toBe("d".repeat(40));
  });

  it("sends no hash for a folder with a file it cannot read, and stops at a file it cannot parse rather than report less", async () => {
    const other = await another(({ home }) => chmod(notesFile(home), 0));
    // Run as root, the file can be read after all.
    const unreadable = await readFile(notesFile(other.home)).then(
      () => false,
      () => true,
    );
    const { code, stdout } = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    expect(code).toBe(0);
    const notes = JSON.parse(stdout).places[0].items.find((item) => item.name === "my-notes");
    expect(notes).toMatchObject(unreadable ? { hash: null, hashKind: null } : { hashKind: "sha256" });

    for (const broken of [join(other.home, ".claude", "plugins", "installed_plugins.json"), join(other.home, ".claude.json")]) {
      const before = await readFile(broken, "utf8");
      await writeFile(broken, "{");
      const result = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain("is not valid JSON.");
      await writeFile(broken, before);
    }
  });

  it("leaves out only the project whose own file cannot be parsed, unless --project names it", async () => {
    const other = await another(({ project }) => writeFile(join(project, ".mcp.json"), "{"));
    const whole = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    expect(whole.code).toBe(0);
    expect(whole.stderr).toContain("Not reported: Ada/App, because");
    expect(whole.stderr).toContain("The site keeps what it had there until a sync can read it.");
    const payload = JSON.parse(whole.stdout);
    expect(payload.places.map((place) => place.project?.name ?? "global")).toEqual(["global", "notes"]);
    // Replacing only the places it sends, it leaves the unread project's items, and their tasks, as they were.
    expect(payload.complete).toBe(false);
    const one = await run(["sync", "--dry-run", "--project", "App"], { cwd: other.project, env: { HOME: other.home } });
    expect(one.code).toBe(1);
    expect(one.stderr).toContain("is not valid JSON.");
  });

  it("with a project unread, sends an emptied project to empty it, and leaves out every other checkout of the unread one", async () => {
    const other = await another(async ({ base, home, project, notes }) => {
      await writeFile(join(project, ".mcp.json"), "{");
      await rm(join(notes, "CLAUDE.md"));
      // A second checkout of the same repository, readable, which alone would stand for the project.
      const second = join(base, "work", "app-two");
      await new Promise((done, fail) => execFile("git", ["init", "-q", second], (error) => (error ? fail(error) : done())));
      await new Promise((done, fail) => execFile("git", ["-C", second, "remote", "add", "origin", "git@github.com:Ada/App.git"], (error) => (error ? fail(error) : done())));
      await writeFile(join(second, "CLAUDE.md"), "# Second checkout\n");
      const json = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
      json.projects[second] = { mcpServers: {} };
      await writeFile(join(home, ".claude.json"), JSON.stringify(json));
    });
    const { code, stdout } = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    expect(code).toBe(0);
    const payload = JSON.parse(stdout);
    expect(payload.complete).toBe(false);
    expect(payload.places.map((place) => [place.project?.name ?? "global", place.items.length > 0])).toEqual([
      ["global", true],
      ["notes", false],
    ]);
  });

  it("reads a rules folder with a link back to itself once", async () => {
    const other = await another(({ home }) => symlink(join(home, ".claude", "rules"), join(home, ".claude", "rules", "common", "loop")));
    const { code, stdout } = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    expect(code).toBe(0);
    expect(names(JSON.parse(stdout).places[0]).filter((name) => name.startsWith("memory:"))).toEqual(["memory:CLAUDE.md", "memory:rules/common/testing.md"]);
  });

  it("reads Claude Code's folder and its .claude.json from CLAUDE_CONFIG_DIR, and stops when that folder is not there", async () => {
    const other = await another(async ({ base, home }) => {
      const custom = join(base, "custom");
      await mkdir(join(custom, "agents"), { recursive: true });
      await writeFile(join(custom, "agents", "solo.md"), "---\nname: solo\n---\n");
      await writeFile(join(custom, ".claude.json"), JSON.stringify({ mcpServers: { only: { type: "http", url: "https://mcp.example.com/" } } }));
      await rm(join(home, ".claude.json"));
    });
    const custom = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home, CLAUDE_CONFIG_DIR: join(other.base, "custom") } });
    expect(names(JSON.parse(custom.stdout).places[0])).toEqual(["mcp:only", "agent:solo"]);

    const { code, stderr } = await run(["sync", "--dry-run"], { cwd: computer.home, env: { ...env(), CLAUDE_CONFIG_DIR: join(computer.base, "nowhere") } });
    expect(code).toBe(1);
    expect(stderr).toContain("There is no Claude Code folder at");
  });

  // Windows refuses a control character in a file's name, so no folder can carry one there.
  it.skipIf(!POSIX_MODES)("prints a folder's name without the control characters in it", async () => {
    const escape = String.fromCharCode(27);
    const other = await another(async ({ home }) => {
      const folder = join(home, ".claude", "skills", `odd${escape}[2Jname`);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "SKILL.md"), "---\nname: odd\n---\n");
    });
    const { stderr } = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    expect(stderr).toContain("odd[2Jname");
    expect(stderr).not.toContain(escape);
  });
});

describe("skillcellar login and sync", () => {
  it("keeps the key readable by its owner only, and ties the computer to the device it names", async () => {
    const { code, stdout } = await run(["login", "--site", site, "--device", "Laptop"], { cwd: computer.home, env: env(), input: `${KEY}\n` });
    expect(code).toBe(0);
    expect(stdout).toContain("Signed in to localhost");
    expect(stdout).toContain("This computer syncs as Laptop.");

    const path = join(computer.home, ".config", "skillcellar", "config.json");
    if (POSIX_MODES) {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(join(path, ".."))).mode & 0o777).toBe(0o700);
    }
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ site, key: KEY, device: LAPTOP });
  });

  it("sends the whole computer in one request, from the device it logged in as, the same every time, and says what the site left out", async () => {
    received.length = 0;
    const first = await run(["sync"], { cwd: computer.project, env: env() });
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("Synced Laptop, globally and in 2 projects: 3 skills, 3 plugins, 6 MCP servers, 7 memory files, 3 agents. Since the last sync: 22 new.");
    expect(first.stdout).toContain("From your claude.ai account, listed apart: 1 skill and 1 plugin.");
    expect(first.stderr).toContain("Left out notes: your project notes-laptop is a project with a git remote");
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ device: LAPTOP.id, complete: true });

    await run(["sync"], { cwd: computer.project, env: env() });
    expect(received[1]).toEqual(received[0]);
  });

  it("syncs a home of about 800 items in 26 places in one request", async () => {
    const other = await another(async ({ base, home }) => {
      const json = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
      for (let n = 0; n < 24; n += 1) {
        const folder = join(base, "many", `project-${n}`);
        await mkdir(join(folder, ".claude", "agents"), { recursive: true });
        for (let m = 0; m < 30; m += 1) await writeFile(join(folder, ".claude", "agents", `agent-${m}.md`), `# ${n}-${m}\n`);
        json.projects[folder] = { mcpServers: {} };
      }
      await writeFile(join(home, ".claude.json"), JSON.stringify(json));
      await mkdir(join(home, ".config", "skillcellar"), { recursive: true });
      await writeFile(join(home, ".config", "skillcellar", "config.json"), JSON.stringify({ site, key: KEY, device: LAPTOP }));
    });
    received.length = 0;
    const { code, stdout } = await run(["sync"], { cwd: other.home, env: { HOME: other.home } });
    expect(code).toBe(0);
    expect(stdout).toContain("in 26 projects");
    expect(received).toHaveLength(1);
    const items = received[0].places.reduce((n, place) => n + place.items.length, 0);
    expect(received[0].places).toHaveLength(27);
    expect(items).toBeGreaterThan(740);
    expect(syncPayloadSchema.safeParse(received[0]).error).toBeUndefined();
  });

  it("stops at a key the site refuses, and says what to do", async () => {
    const { code, stderr } = await run(["login", "--site", site, "--device", "Laptop"], { cwd: computer.home, env: { ...env(), SKILLCELLAR_API_KEY: REVOKED } });
    expect(code).toBe(1);
    expect(stderr).toContain("The site refused this API key");
    expect(stderr).toContain("run skillcellar login again");
  });

  it("refuses a site that is not https, and a device it cannot choose without a terminal", async () => {
    expect((await run(["login", "--site", "http://example.com"], { cwd: computer.home, env: env(), input: `${KEY}\n` })).code).toBe(2);
    expect((await run(["login", "--site", site], { cwd: computer.home, env: env(), input: `${KEY}\n` })).stderr).toContain("--device <name>");
  });

  it("sends the key nowhere when the saved login is broken or names a site that is not https", async () => {
    received.length = 0;
    const config = join(computer.base, "odd-config.json");
    const withConfig = { ...env(), SKILLCELLAR_CONFIG: config };
    await writeFile(config, "{");
    expect((await run(["sync"], { cwd: computer.home, env: withConfig })).stderr).toContain("Run skillcellar login to save it again.");

    await writeFile(config, JSON.stringify({ site: "http://example.com", key: KEY, device: LAPTOP }));
    const plain = await run(["sync"], { cwd: computer.home, env: withConfig });
    expect(plain.code).toBe(1);
    expect(plain.stderr).toContain("The saved site, http://example.com, is not an https address.");
    expect(received).toEqual([]);
  });
});

describe("skillcellar check", () => {
  it("asks the site about the device it logged in as, and lists what is outdated with its command, then what cannot be checked", async () => {
    received.length = 0;
    const { code, stdout } = await run(["check"], { cwd: computer.home, env: env() });
    expect(code).toBe(0);
    expect(received).toEqual([`/api/v1/check?device=${LAPTOP.id}`]);
    const lines = stdout.trimEnd().split("\n");
    expect(lines[0]).toBe("2 of 5 checked items on Laptop are outdated:");
    expect(lines).toContain(`1. skill react-components, globally: ${TREE_HASH.slice(0, 7)} here, 6369f46 in https://github.com/google-labs-code/stitch-skills`);
    expect(lines).toContain("   npx skills update react-components -g");
    expect(lines).toContain("2. skill my-notes, in ada-app: an older version of the skill on the site");
    expect(lines).toContain("   skillcellar pull my-notes --force --scope project   (inside ada-app; replaces the folder with the site's latest version)");
    expect(lines).toContain("2 items are current.");
    expect(lines).toContain("1 could not be checked:");
    expect(lines).toContain("- skill neon, in ada-app: npx skills installed it in a project, which the site cannot compare");
    expect(lines.at(-1)).toBe("As of the last sync, 2026-10-30 19:55 UTC; run skillcellar sync first for the computer as it is now.");
    expect(stdout).not.toContain("app-helper");
  });

  it("prints the site's answer as it is with --json", async () => {
    const { code, stdout } = await run(["check", "--json"], { cwd: computer.home, env: env() });
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual(CHECK);
  });
});

describe("sessionName", () => {
  it("names a folder as Claude Code's projects folder does", () => {
    expect(sessionName("/home/ada/Documents/andrei-design.ro")).toBe("-home-ada-Documents-andrei-design-ro");
  });
});
