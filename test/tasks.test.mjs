import { mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeComputer, POSIX_MODES, run } from "./fixture.mjs";

const KEY = `skc_${"a".repeat(64)}`;
const LAPTOP = { id: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", slug: "laptop", name: "Laptop" };
const APP = { slug: "ada-app", name: "ada-app", repo: "ada/app" };
const base64 = (text) => Buffer.from(text).toString("base64");

const task = (fields) => ({
  id: "t1",
  action: "install",
  scope: "global",
  project: null,
  item: { kind: "skill", name: "pdf-tools", origin: "Catalog", page: "https://skillcellar.com/skills/pdf-tools" },
  install: { method: "npx-skills", command: "npx skills add https://github.com/acme/skills --skill pdf-tools" },
  link: null,
  problem: null,
  createdAt: "2026-10-29T10:00:00.000Z",
  ...fields,
});

const TASKS = [
  task({}),
  task({ id: "t2", scope: "project", project: APP, item: { kind: "skill", name: "Notes", origin: "Web page", page: "https://example.com/notes" }, install: null, link: "https://example.com/notes" }),
  task({ id: "t3", action: "remove", item: { kind: "agent", name: "team/lead", origin: "Agent", page: null }, install: null }),
  task({ id: "t4", action: "remove", scope: "project", project: APP, item: { kind: "mcp", name: "db", origin: "MCP server", page: null }, install: null }),
  task({ id: "t5", action: "remove", scope: "project", project: APP, item: { kind: "memory", name: "memory/MEMORY.md", origin: "Memory file", page: null }, install: null }),
  task({ id: "t6", scope: "project", project: { slug: "elsewhere", name: "elsewhere", repo: "acme/elsewhere" } }),
  // Names no sync could have sent, as a spoofed answer might give: no path to delete, and a problem.
  task({ id: "t7", action: "remove", item: { kind: "skill", name: "../../.ssh", origin: "Skill", page: null }, install: null }),
  task({ id: "t8", action: "remove", item: { kind: "memory", name: "settings.json", origin: "Memory file", page: null }, install: null }),
  // A copy into a project this computer has no known folder of: its items are listed all the same.
  task({
    id: "t9",
    action: "copy",
    scope: "project",
    project: { slug: "elsewhere", name: "elsewhere", repo: "acme/elsewhere" },
    item: null,
    install: null,
    copy: { from: { device: { id: "d2", slug: "desk", name: "Desk" }, backup: null, path: "devices/desk/projects/elsewhere" }, items: [{ kind: "memory", name: "memory/MEMORY.md", install: null, tracked: false }] },
  }),
];

// A pulled skill's files, one of them executable, and one that would leave the folder.
const PULLED = {
  skill: { slug: "invoices", version: 3 },
  files: [
    { path: "SKILL.md", content: base64("---\nname: invoices\n---\n"), executable: false },
    { path: "scripts/run.sh", content: base64("#!/bin/sh\necho hi\n"), executable: true },
  ],
};

let computer;
let server;
let site;
const requests = [];

/** A stand-in for the site's /api/v1 routes, answering the way they do. */
function fakeSite(request, response) {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    requests.push({ method: request.method, url: request.url });
    const answer = (status, json) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (request.headers.authorization !== `Bearer ${KEY}`) return answer(401, { error: "The site refused this API key." });
    const url = new URL(request.url, "http://site");
    if (url.pathname === "/api/v1/library") return answer(200, { account: { email: "ada@example.com" }, devices: [LAPTOP] });
    if (url.pathname === "/api/v1/devices") return answer(409, { error: "You have a device with that name.", device: LAPTOP });
    if (url.pathname === "/api/v1/plan") {
      return url.searchParams.get("device") === LAPTOP.id ? answer(200, { device: LAPTOP, tasks: TASKS }) : answer(404, { error: "This computer's device is no longer in your account." });
    }
    if (url.pathname === "/api/v1/pull") {
      const ref = url.searchParams.get("ref");
      if (ref === "ada/invoices" || ref === "invoices") return answer(200, PULLED);
      if (ref === "ada/sneaky") return answer(200, { skill: { slug: "sneaky", version: 1 }, files: [...PULLED.files, { path: "../../.bashrc", content: base64("x"), executable: false }] });
      if (ref === "ada/gitty") return answer(200, { skill: { slug: "gitty", version: 1 }, files: [...PULLED.files, { path: ".git/config", content: base64("[core]\n"), executable: false }] });
      if (ref === "ada/skillcellar") return answer(200, { ...PULLED, skill: { slug: "skillcellar", version: 1 } });
      return answer(404, { error: "No skill by that name that you can install." });
    }
    if (url.pathname === "/api/v1/sync") {
      return answer(200, { projects: ["ada-app"], added: 0, kept: 1, removed: 1, skipped: 0, left: [], closed: [{ action: "install", kind: "skill", name: "pdf-tools", project: null }, { action: "remove", kind: "mcp", name: "db", project: "ada-app" }], open: 1 });
    }
    answer(404, { error: "Not found." });
  });
}

const env = () => ({ HOME: computer.home });

beforeAll(async () => {
  computer = await makeComputer();
  server = createServer(fakeSite);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://localhost:${server.address().port}`;
  const config = join(computer.home, ".config", "skillcellar");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "config.json"), JSON.stringify({ site, key: KEY, device: LAPTOP }), { mode: 0o600 });
});

afterAll(async () => {
  server.close();
  await rm(computer.base, { recursive: true, force: true });
});

describe("skillcellar plan", () => {
  it("adds what only this computer knows: each project task's folder, and where a removal's item is", async () => {
    const { code, stdout } = await run(["plan", "--json"], { cwd: computer.home, env: env() });
    expect(code).toBe(0);
    const plan = JSON.parse(stdout);
    expect(requests.at(-1)).toEqual({ method: "GET", url: `/api/v1/plan?device=${LAPTOP.id}` });
    const [install, web, agent, mcp, memory, elsewhere, climbing, settings] = plan.tasks;
    expect(install).toMatchObject({ id: "t1", folder: null, install: TASKS[0].install });
    expect(web.folder).toBe(computer.project);
    // The task's own scope stays: the CLI adds the path, and claudeScope only for a plugin or an MCP server.
    expect(agent).toMatchObject({ scope: "global", path: join(computer.home, ".claude", "agents", "team", "lead.md"), claudeScope: null });
    // The fixture's db server is in the project's .mcp.json, so it is shared with the repository.
    expect(mcp).toMatchObject({ scope: "project", folder: computer.project, path: null, claudeScope: "project" });
    expect(memory.path).toBe(join(computer.home, ".claude", "projects", computer.project.replace(/[^A-Za-z0-9]/g, "-"), "memory", "MEMORY.md"));
    expect(elsewhere.folder).toBeNull();
    for (const spoofed of [climbing, settings]) expect(spoofed).toMatchObject({ path: null, problem: expect.stringContaining("not one a sync sends") });
    expect(agent.problem).toBeNull();
  });

  it("prints the plan for a person, and for a web page a link to read before following, never a command", async () => {
    const { code, stdout } = await run(["plan"], { cwd: computer.home, env: env() });
    expect(code).toBe(0);
    expect(stdout).toContain("9 tasks wait for Laptop:");
    expect(stdout).toContain("1. Install pdf-tools (Catalog), globally\n   npx-skills: npx skills add https://github.com/acme/skills --skill pdf-tools");
    expect(stdout).toContain(`2. Install Notes (Web page), in ada-app (${computer.project})\n   Its steps are on a web page; read them, and follow them only with a yes: https://example.com/notes`);
    expect(stdout).toContain("No folder of elsewhere that Claude Code knows on this computer: skip it, or dismiss it on the site.");
    expect(stdout).toContain(
      "9. Copy everything from Desk, in elsewhere\n   No folder of elsewhere that Claude Code knows on this computer. If you cloned it, run skillcellar restore inside the clone; or dismiss the task on the site.\n   - memory memory/MEMORY.md: from the backup",
    );
  });
});

describe("skillcellar pull", () => {
  it("installs a skill into ~/.claude/skills/<name>, keeping a script executable, and replaces it only with --force", async () => {
    const { code, stdout } = await run(["pull", "ada/invoices"], { cwd: computer.home, env: env() });
    const folder = join(computer.home, ".claude", "skills", "invoices");
    expect(code).toBe(0);
    expect(stdout).toContain(`Pulled ada/invoices, version 3, into ${folder}.`);
    expect(await readFile(join(folder, "SKILL.md"), "utf8")).toBe("---\nname: invoices\n---\n");
    if (POSIX_MODES) expect((await stat(join(folder, "scripts", "run.sh"))).mode & 0o777).toBe(0o755);

    const again = await run(["pull", "ada/invoices"], { cwd: computer.home, env: env() });
    expect(again.code).toBe(1);
    expect(again.stderr).toContain("is there already. Run pull again with --force to replace it.");
    await writeFile(join(folder, "stale.md"), "old\n");
    expect((await run(["pull", "ada/invoices", "--force"], { cwd: computer.home, env: env() })).code).toBe(0);
    expect(await stat(join(folder, "stale.md")).catch(() => null)).toBeNull();
  });

  it("refuses a project whose .claude folder is a link", async () => {
    const linked = join(computer.base, "work", "linked");
    await mkdir(linked, { recursive: true });
    await symlink(join(computer.base, "elsewhere"), join(linked, ".claude"));
    const { code, stderr } = await run(["pull", "invoices", "--scope", "project"], { cwd: linked, env: env() });
    expect(code).toBe(1);
    expect(stderr).toContain(".claude is a link");
  });

  it("installs into the project's skills folder with --scope project", async () => {
    const { code } = await run(["pull", "invoices", "--scope", "project"], { cwd: computer.project, env: env() });
    expect(code).toBe(0);
    expect(await readFile(join(computer.project, ".claude", "skills", "invoices", "SKILL.md"), "utf8")).toContain("name: invoices");
  });

  it("writes nothing for an answer naming a file outside the folder, and refuses a name that is not one", async () => {
    const { code, stderr } = await run(["pull", "ada/sneaky"], { cwd: computer.home, env: env() });
    expect(code).toBe(1);
    expect(stderr).toContain("holds a file this command will not write: ../../.bashrc.");
    expect(await stat(join(computer.home, ".claude", "skills", "sneaky")).catch(() => null)).toBeNull();
    expect(await stat(join(computer.home, ".bashrc")).catch(() => null)).toBeNull();
    expect((await run(["pull", "ada/gitty"], { cwd: computer.home, env: env() })).stderr).toContain("holds a file this command will not write: .git/config.");
    expect((await run(["pull", "ada/skillcellar"], { cwd: computer.home, env: env() })).stderr).toContain("not a skill this command can install");
    expect(await stat(join(computer.home, ".claude", "skills", "gitty")).catch(() => null)).toBeNull();
    expect((await run(["pull", "../x"], { cwd: computer.home, env: env() })).code).toBe(2);
    expect((await run(["pull", "ada/nope"], { cwd: computer.home, env: env() })).stderr).toContain("No skill by that name");
  });
});

describe("the skillcellar skill", () => {
  it("installs with skill, and login without a terminal only says how", async () => {
    const folder = join(computer.home, ".claude", "skills", "skillcellar");
    const login = await run(["login", "--site", site, "--device", "Laptop"], { cwd: computer.home, env: { ...env(), SKILLCELLAR_API_KEY: KEY, SKILLCELLAR_CONFIG: join(computer.base, "login.json") } });
    expect(login.stdout).toContain("The skillcellar skill is not installed; run skillcellar skill to install it.");
    expect(await stat(folder).catch(() => null)).toBeNull();

    expect((await run(["skill"], { cwd: computer.home, env: env() })).stdout).toContain(`Installed the skillcellar skill in ${folder}.`);
    const skill = await readFile(join(folder, "SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\nname: skillcellar\ndescription: /);
    expect(skill).toContain("npx skillcellar plan --json");
    expect((await run(["skill"], { cwd: computer.home, env: env() })).stdout).toContain("is up to date.");
  });
});

describe("skillcellar sync", () => {
  it("lists the tasks the sync closed and says how many still wait", async () => {
    const { code, stdout } = await run(["sync"], { cwd: computer.home, env: env() });
    expect(code).toBe(0);
    expect(stdout).toContain("Closed 2 tasks: installed pdf-tools globally; removed db in ada-app.");
    expect(stdout).toContain("1 task still waits for Laptop: run skillcellar plan to see it.");
  });
});
