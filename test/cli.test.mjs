import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncPayloadSchema } from "@/lib/sync/schemas";
import { LOCK_HASH, makeComputer, run, TREE_HASH } from "./fixture.mjs";

const KEY = `skc_${"a".repeat(64)}`;
const REVOKED = `skc_${"b".repeat(64)}`;
const LAPTOP = { id: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", slug: "laptop", name: "Laptop" };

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
    if (request.method === "POST" && request.url === "/api/v1/devices") {
      const { name } = JSON.parse(body);
      return name.toLowerCase() === "laptop" ? answer(409, { error: "You have a device with that name.", device: LAPTOP }) : answer(201, { device: { id: "d2", slug: "desk", name } });
    }
    if (request.method === "POST" && request.url === "/api/v1/sync") {
      const payload = JSON.parse(body);
      received.push(payload);
      return answer(200, { project: payload.project ? "ada-app" : null, added: payload.items.length, kept: 0, removed: 0, skipped: 0 });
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

describe("skillcellar sync --dry-run", () => {
  it("prints the global and the project's payloads, with no path from this computer", async () => {
    const { code, stdout, stderr } = await run(["sync", "--dry-run"], { cwd: join(computer.project, ".claude"), env: env() });
    expect(code).toBe(0);
    expect(stderr).toContain("bad name");
    const [global, project] = JSON.parse(stdout);

    expect(global).toMatchObject({ device: null, scope: "global", project: null });
    expect(global.items.map((item) => `${item.kind}:${item.name}`)).toEqual([
      "skill:my-notes",
      "skill:react-components",
      "plugin:local-tool@my-folder",
      "plugin:superpowers@claude-plugins-official",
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
    });
    // A marketplace of local folders is named, never located.
    expect(global.items[2]).toMatchObject({ source: null, hashKind: "version", version: "58267944f921" });
    expect(global.items[3]).toMatchObject({ source: "https://github.com/anthropics/claude-plugins-official", version: "7.0.0" });

    expect(project).toMatchObject({ scope: "project", project: { name: "Ada/App", repo: "ada/app" } });
    expect(project.items).toEqual([
      { kind: "skill", name: "neon", source: "https://github.com/neondatabase/agent-skills", skillPath: "skills/neon", hash: LOCK_HASH, hashKind: "sha256", version: null },
      { kind: "plugin", name: "app-helper@team", source: "https://gitlab.com/team/plugins.git", skillPath: null, hash: null, hashKind: "version", version: "2.1.0" },
    ]);

    expect(stdout).not.toContain(computer.base);
    expect(stdout).not.toMatch(/"(\/|[A-Za-z]:\\)/);
  });

  it("prints payloads the site's own schema takes as they are", async () => {
    const { stdout } = await run(["sync", "--dry-run"], { cwd: computer.project, env: env() });
    for (const payload of JSON.parse(stdout)) expect(syncPayloadSchema.safeParse({ ...payload, device: LAPTOP.id }).error).toBeUndefined();
  });

  it("reports nothing as a project from the home folder, where ~/.claude/skills is the global one, also through a link to it", async () => {
    const { code, stdout } = await run(["sync", "--dry-run"], { cwd: computer.home, env: env() });
    expect(code).toBe(0);
    expect(JSON.parse(stdout).map((payload) => payload.scope)).toEqual(["global"]);

    const link = join(computer.base, "home-link");
    await symlink(computer.home, link);
    const linked = await run(["sync", "--dry-run"], { cwd: computer.home, env: { HOME: link } });
    expect(JSON.parse(linked.stdout).map((payload) => payload.scope)).toEqual(["global"]);
  });

  it("names the project with --project, and refuses a name with no letter or digit, or one given outside a project", async () => {
    const named = await run(["sync", "--dry-run", "--project", "Work"], { cwd: computer.project, env: env() });
    expect(JSON.parse(named.stdout)[1].project).toEqual({ name: "Work", repo: "ada/app" });

    const blank = await run(["sync", "--dry-run", "--project", "!!!"], { cwd: computer.project, env: env() });
    expect(blank.code).toBe(2);
    expect(blank.stderr).toContain("--project needs a letter a–z or a digit 0–9.");
    expect((await run(["sync", "--dry-run", "--project", "Work"], { cwd: computer.home, env: env() })).code).toBe(2);
  });

  it("reads the skills CLI's lock under XDG_STATE_HOME when that is set, where the skills CLI writes it then", async () => {
    const state = join(computer.base, "state");
    const lock = JSON.parse(await readFile(join(computer.home, ".agents", ".skill-lock.json"), "utf8"));
    const entry = { ...lock.skills["react:components"], skillFolderHash: "d".repeat(40) };
    await mkdir(join(state, "skills"), { recursive: true });
    await writeFile(join(state, "skills", ".skill-lock.json"), JSON.stringify({ ...lock, skills: { "react:components": entry } }));

    const { stdout } = await run(["sync", "--dry-run"], { cwd: computer.home, env: { ...env(), XDG_STATE_HOME: state } });
    expect(JSON.parse(stdout)[0].items.find((item) => item.name === "react-components").hash).toBe("d".repeat(40));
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
    const notes = JSON.parse(stdout)[0].items.find((item) => item.name === "my-notes");
    expect(notes).toMatchObject(unreadable ? { hash: null, hashKind: null } : { hashKind: "sha256" });

    await writeFile(join(other.home, ".claude", "plugins", "installed_plugins.json"), "{");
    const broken = await run(["sync", "--dry-run"], { cwd: other.home, env: { HOME: other.home } });
    expect(broken).toMatchObject({ code: 1, stdout: "" });
    expect(broken.stderr).toContain("installed_plugins.json is not valid JSON.");
  });

  it("stops when the Claude Code folder is not there, rather than report nothing", async () => {
    const { code, stderr } = await run(["sync", "--dry-run"], { cwd: computer.home, env: { ...env(), CLAUDE_CONFIG_DIR: join(computer.base, "nowhere") } });
    expect(code).toBe(1);
    expect(stderr).toContain("There is no Claude Code folder at");
  });

  it("prints a folder's name without the control characters in it", async () => {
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
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(path, ".."))).mode & 0o777).toBe(0o700);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ site, key: KEY, device: LAPTOP });
  });

  it("sends one sync per place, from the device it logged in as, and the same payloads every time", async () => {
    received.length = 0;
    const first = await run(["sync"], { cwd: computer.project, env: env() });
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("Globally on Laptop: 2 skills and 2 plugins (4 new).");
    expect(first.stdout).toContain("In ada-app on Laptop: 1 skill and 1 plugin (2 new).");
    expect(received.map((payload) => [payload.device, payload.scope])).toEqual([
      [LAPTOP.id, "global"],
      [LAPTOP.id, "project"],
    ]);

    await run(["sync"], { cwd: computer.project, env: env() });
    expect(received.slice(2)).toEqual(received.slice(0, 2));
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
