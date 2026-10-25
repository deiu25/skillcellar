import { readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    if (request.headers.authorization !== `Bearer ${KEY}`) return answer(401, { error: "This API key does not work: it was revoked, or it was never a key of this site." });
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

afterAll(async () => {
  server.close();
  await rm(computer.base, { recursive: true, force: true });
});

const env = () => ({ HOME: computer.home });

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

  it("reports nothing as a project from the home folder, where ~/.claude/skills is the global one", async () => {
    const { code, stdout } = await run(["sync", "--dry-run"], { cwd: computer.home, env: env() });
    expect(code).toBe(0);
    expect(JSON.parse(stdout).map((payload) => payload.scope)).toEqual(["global"]);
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
    expect(stderr).toContain("This API key does not work");
    expect(stderr).toContain("run skillcellar login again");
  });

  it("refuses a site that is not https, and a device it cannot choose without a terminal", async () => {
    expect((await run(["login", "--site", "http://example.com"], { cwd: computer.home, env: env(), input: `${KEY}\n` })).code).toBe(2);
    expect((await run(["login", "--site", site], { cwd: computer.home, env: env(), input: `${KEY}\n` })).stderr).toContain("--device <name>");
  });
});
