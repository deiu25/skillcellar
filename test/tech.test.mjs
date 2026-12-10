import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { techRules } from "@/data/tech";
import { syncPayloadSchema } from "@/lib/sync/schemas";
import { detectTech, loadRules, readRules, techChoice } from "../src/tech.mjs";
import { makeComputer, PLANTED, run } from "./fixture.mjs";

const KEY = `skc_${"a".repeat(64)}`;
const LAPTOP = { id: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", slug: "laptop", name: "Laptop" };
const SITE_RULES = () => JSON.parse(JSON.stringify(techRules()));

const folders = [];
async function folder(files = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "skillcellar-tech-")));
  folders.push(root);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

// What the fake site answers at /tech.json, set per test, and every request it got.
let answer = () => ({ status: 200, body: JSON.stringify(SITE_RULES()) });
const requests = [];
let server;
let site;

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      requests.push({ method: request.method, url: request.url, headers: request.headers, body: body ? JSON.parse(body) : null });
      if (request.url === "/tech.json") {
        const { status, body: text, headers = {} } = answer();
        return response.writeHead(status, { "content-type": "application/json", ...headers }).end(text);
      }
      if (request.headers.authorization !== `Bearer ${KEY}`) return response.writeHead(401).end("{}");
      if (request.url === "/api/v1/library") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ account: { email: "ada@example.com" }, devices: [LAPTOP] }));
      if (request.url === "/api/v1/devices") return response.writeHead(409, { "content-type": "application/json" }).end(JSON.stringify({ error: "You have a device with that name.", device: LAPTOP }));
      if (request.url === "/api/v1/sync") {
        const payload = JSON.parse(body);
        const tech = payload.tech === undefined ? undefined : payload.places.filter((place) => place.tech?.length).length;
        return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ projects: [], added: 0, kept: 0, removed: 0, skipped: 0, left: [], closed: [], open: 0, tech }));
      }
      response.writeHead(404).end("{}");
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://localhost:${server.address().port}`;
});

beforeEach(() => {
  requests.length = 0;
  answer = () => ({ status: 200, body: JSON.stringify(SITE_RULES()) });
});

afterAll(async () => {
  server.close();
  await Promise.all(folders.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("readRules", () => {
  it("takes every rule the site serves, none skipped", () => {
    const served = SITE_RULES();
    const rules = readRules(served);
    expect(rules.tech.map((rule) => rule.id)).toEqual(served.tech.map((rule) => rule.id));
    const count = (rule) => Object.values(rule.deps ?? {}).flat().length + (rule.files ?? []).length;
    for (const [index, rule] of rules.tech.entries()) expect(count(rule), rule.id).toBe(count(served.tech[index]));
    expect(rules.ignore.has("node_modules")).toBe(true);
  });

  it("refuses another version of the list, and skips each rule it cannot read safely", () => {
    expect(readRules({ ...SITE_RULES(), version: 2 })).toBeNull();
    expect(readRules({ version: 1, tech: {} })).toBeNull();
    expect(readRules(null)).toBeNull();
    const rules = readRules({
      version: 1,
      ignore: ["vendor", "a/b", 7],
      tech: [
        { id: "Next.js", files: ["x"] },
        { id: "a".repeat(33), files: ["x"] },
        { id: "nextjs", deps: { npm: ["next", "a*b", "*", "x**", "../x", "x\\y", 7], maven: ["org:x"] }, files: ["a/b/c/d", "../x", "a\\b", "*.*", "a//b", "./x", "next.config.*"], extra: true },
        { id: "nextjs", files: ["other"] },
        { id: "empty", deps: { npm: ["x*y"] } },
      ],
    });
    expect(rules.tech.map((rule) => rule.id)).toEqual(["nextjs"]);
    // A lone * would match every package, so a name needs something before it.
    expect(rules.tech[0].deps.npm.map((pattern) => pattern.prefix + (pattern.star ? "*" : ""))).toEqual(["next"]);
    expect(rules.tech[0].deps.maven).toBeUndefined();
    expect(rules.tech[0].files).toHaveLength(1);
    expect([...rules.ignore]).toEqual(expect.arrayContaining(["vendor", "node_modules"]));
    expect(rules.ignore.has("a/b")).toBe(false);
  });
});

describe("techChoice", () => {
  it("keeps what was chosen, asks once only where it can, and says so", async () => {
    const never = () => {
      throw new Error("asked");
    };
    for (const saved of ["on", "off", "clearing"]) expect(await techChoice(saved, true, never)).toEqual({ tech: saved, asked: false });
    expect(await techChoice(undefined, false, never)).toEqual({ tech: null, asked: false });
    expect(await techChoice(undefined, true, async () => true)).toEqual({ tech: "on", asked: true });
    expect(await techChoice("maybe", true, async () => false)).toEqual({ tech: "off", asked: true });
  });
});

describe("detectTech", () => {
  const rules = () => readRules(SITE_RULES());

  it("matches a project's manifests and files against the rules, in the list's order, from the files git tracks", async () => {
    const files = {
      "package.json": JSON.stringify({ dependencies: { next: "16.0.0", [PLANTED.dependency]: "1.0.0" }, devDependencies: { "@clerk/nextjs": "6" } }),
      "tsconfig.json": "{}",
      "api/go.mod": "module example.com/api\n\nrequire github.com/jackc/pgx/v5 v5.7.1\n",
      "infra/main.tf": "",
      // Folders the list ignores, a dot folder no rule names, and a path deeper than four segments.
      "node_modules/astro/package.json": JSON.stringify({ dependencies: { astro: "5" } }),
      "examples/site/astro.config.mjs": "",
      ".claude/skills/pdf/SKILL.md": "",
      ".claude/skills/pdf/package.json": JSON.stringify({ dependencies: { astro: "5" } }),
      "a/b/c/d/next.config.js": "",
      "a/b/c/d/Cargo.toml": "",
      // On disk, untracked, at the root: found by its own rule.
      ".neon": "{}",
    };
    const root = await folder(files);
    const tracked = new Set(Object.keys(files).filter((path) => path !== ".neon"));
    expect(await detectTech(rules(), root, tracked)).toEqual(["typescript", "go", "nextjs", "postgres", "neon", "clerk", "terraform"]);
  });

  it("tells a repository of skills from one that only uses them", async () => {
    const root = await folder({ "x.txt": "" });
    const found = (paths) => detectTech(rules(), root, new Set(paths));
    expect(await found(["plugin/skills/pdf/SKILL.md"])).toEqual(["claude-skills"]);
    expect(await found(["SKILL.md"])).toEqual(["claude-skills"]);
    expect(await found(["cli/skill/SKILL.md", ".claude/skills/pdf/SKILL.md", "docs/SKILL.md"])).toEqual([]);
    expect(await found([".claude-plugin/plugin.json", ".github/workflows/ci.yml"])).toEqual(["github-actions", "claude-plugin"]);
  });

  it("reads pip's requirements under their other names", async () => {
    const root = await folder({ "requirements/base.txt": "Django>=5\n", "dev-requirements.txt": "pytest\n" });
    expect(await detectTech(rules(), root, new Set(["requirements/base.txt", "dev-requirements.txt"]))).toEqual(["django", "pytest"]);
  });

  it("reads the root's own files when git lists none, such as in a folder with no commit yet", async () => {
    const root = await folder({ "package.json": JSON.stringify({ dependencies: { vue: "3" } }), "src/main.ts": "" });
    expect(await detectTech(rules(), root, new Set())).toEqual(["vue"]);
  });

  it("counts a broken, oversized or linked manifest as absent, and answers null, never throwing, for a project it cannot read", async () => {
    const root = await folder({ "package.json": "{ broken", "tsconfig.json": "{}", "big/package.json": JSON.stringify({ dependencies: { next: "1" }, pad: "x".repeat(1024 * 1024) }), "real.json": JSON.stringify({ dependencies: { astro: "5" } }) });
    await mkdir(join(root, "linked"), { recursive: true });
    await symlink(join(root, "real.json"), join(root, "linked", "package.json"));
    // A folder linked to one outside the project: its manifest is not read either.
    const outside = await folder({ "package.json": JSON.stringify({ dependencies: { svelte: "5" } }) });
    await symlink(outside, join(root, "elsewhere"), "dir");
    expect(await detectTech(rules(), root, new Set(["package.json", "tsconfig.json", "big/package.json", "linked/package.json", "elsewhere/package.json"]))).toEqual(["typescript"]);
    expect(await detectTech(rules(), join(root, "gone"), new Set(["package.json"]))).toBeNull();
  });

  it("sends at most 32 ids for one project", async () => {
    const many = readRules({ version: 1, tech: Array.from({ length: 40 }, (_, n) => ({ id: `tech-${n}`, files: ["x.txt"] })) });
    expect(await detectTech(many, await folder({ "x.txt": "" }), new Set(["x.txt"]))).toHaveLength(32);
  });
});

describe("loadRules", () => {
  it("downloads the list without the key, and reads it", async () => {
    const rules = await loadRules(site, "0.8.0");
    expect(rules.tech.length).toBe(SITE_RULES().tech.length);
    expect(requests).toHaveLength(1);
    expect(requests[0].headers.authorization).toBeUndefined();
    expect(requests[0].headers["user-agent"]).toBe("skillcellar/0.8.0");
  });

  it("answers null for a list it cannot have: missing, moved, too large, not JSON or too slow", async () => {
    for (const reply of [
      { status: 404, body: "{}" },
      { status: 302, body: "", headers: { location: "https://example.com/tech.json" } },
      { status: 200, body: JSON.stringify({ ...SITE_RULES(), pad: "x".repeat(600 * 1024) }) },
      { status: 200, body: "<html>" },
    ]) {
      answer = () => reply;
      expect(await loadRules(site, "0.8.0")).toBeNull();
    }
    expect(await loadRules("http://localhost:9", "0.8.0", { timeout: 2000 })).toBeNull();
  });
});

describe("skillcellar sync with technologies", () => {
  let computer;
  const config = (fields) => writeFile(join(computer.home, ".config", "skillcellar", "config.json"), JSON.stringify({ site, key: KEY, device: LAPTOP, ...fields }));
  const savedConfig = async () => JSON.parse(await readFile(join(computer.home, ".config", "skillcellar", "config.json"), "utf8"));
  const sync = (args = []) => run(["sync", ...args], { cwd: computer.home, env: { HOME: computer.home } });
  const sent = () => requests.find((request) => request.url === "/api/v1/sync")?.body;

  beforeAll(async () => {
    computer = await makeComputer();
    folders.push(computer.base);
    await mkdir(join(computer.home, ".config", "skillcellar"), { recursive: true });
  });

  it("sends only the ids a project's files match, and never a dependency's name, once technologies are on", async () => {
    await config({ tech: "on" });
    const { code, stdout } = await sync();
    expect(code).toBe(0);
    const payload = sent();
    expect(payload.tech).toBe(true);
    const app = payload.places.find((place) => place.project?.repo === "ada/app");
    expect(app.tech).toEqual(["nextjs"]);
    expect(payload.places[0].tech).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain(PLANTED.dependency);
    expect(syncPayloadSchema.safeParse(payload).error).toBeUndefined();
    expect(stdout).toContain("Reported the technologies of 1 project.");

    const dry = await sync(["--dry-run"]);
    expect(JSON.parse(dry.stdout).places.find((place) => place.project?.repo === "ada/app").tech).toEqual(["nextjs"]);
    expect(dry.stdout).not.toContain(PLANTED.dependency);
  });

  it("sends the payload it sent before 0.8.0 when it was never asked, and asks the site for no list", async () => {
    await config({});
    expect((await sync()).code).toBe(0);
    expect(requests.map((request) => request.url)).toEqual(["/api/v1/sync"]);
    expect(sent().tech).toBeUndefined();
    expect(sent().places.every((place) => place.tech === undefined)).toBe(true);
    expect(await savedConfig()).not.toHaveProperty("tech");
  });

  it("takes the technologies back after tech off, then stops asking for the list", async () => {
    await config({ tech: "on" });
    const off = await run(["tech", "off"], { cwd: computer.home, env: { HOME: computer.home } });
    expect(off.code).toBe(0);
    expect((await savedConfig()).tech).toBe("clearing");

    expect((await sync()).code).toBe(0);
    expect(sent().tech).toBe(false);
    expect(sent().places.every((place) => place.tech === undefined)).toBe(true);
    expect((await savedConfig()).tech).toBe("off");

    requests.length = 0;
    await sync();
    expect(requests.map((request) => request.url)).toEqual(["/api/v1/sync"]);
    expect(sent().tech).toBeUndefined();
  });

  it("takes them back from a site that serves a list of another version, which only reporting needs to read", async () => {
    await config({ tech: "clearing" });
    answer = () => ({ status: 200, body: JSON.stringify({ ...SITE_RULES(), version: 2 }) });
    expect((await sync()).code).toBe(0);
    expect(sent().tech).toBe(false);
    expect((await savedConfig()).tech).toBe("off");
  });

  it("goes without technologies, saying so, when they would take the sync past its 5,000 items", async () => {
    await config({});
    const before = JSON.parse((await sync(["--dry-run"])).stdout);
    // The claude.ai account's skills and plugins count toward the 5,000 too.
    const count = before.account.items.length + before.places.reduce((n, place) => n + place.items.length, 0);
    const json = JSON.parse(await readFile(join(computer.home, ".claude.json"), "utf8"));
    const original = JSON.stringify(json);
    json.mcpServers = { ...json.mcpServers, ...Object.fromEntries(Array.from({ length: 5000 - count }, (_, n) => [`server-${n}`, { command: "node" }])) };
    await writeFile(join(computer.home, ".claude.json"), JSON.stringify(json));
    try {
      await config({ tech: "on" });
      const { code, stderr } = await sync();
      expect(code).toBe(0);
      expect(stderr).toContain("with them, this sync passes the 5000 items one sync takes");
      expect(sent().tech).toBe(true);
      expect(sent().places.every((place) => place.tech === undefined)).toBe(true);
      expect(sent().account.items.length + sent().places.reduce((n, place) => n + place.items.length, 0)).toBe(5000);
    } finally {
      await writeFile(join(computer.home, ".claude.json"), original);
    }
  });

  it("syncs as before, with a warning, when the site's list cannot be read, so the site keeps what it had", async () => {
    await config({ tech: "on" });
    answer = () => ({ status: 404, body: "{}" });
    const { code, stderr } = await sync();
    expect(code).toBe(0);
    expect(stderr).toContain("/tech.json could not be read");
    expect(sent().tech).toBeUndefined();
  });

  it("says where technologies stand with tech alone, and refuses any other word", async () => {
    const tech = (...args) => run(["tech", ...args], { cwd: computer.home, env: { HOME: computer.home } });
    await config({});
    expect((await tech()).stdout).toContain("not been asked");
    expect((await tech("on")).code).toBe(0);
    expect((await savedConfig()).tech).toBe("on");
    expect((await tech()).stdout).toContain("sends each project's technologies at every sync");
    expect((await tech("maybe")).code).toBe(2);
    // Turned off before any sync reported them, nothing on the site needs removing.
    await config({ tech: "off" });
    await tech("off");
    expect((await savedConfig()).tech).toBe("off");
  });

  it("keeps the choice when logging in again to the same site", async () => {
    await config({ tech: "on" });
    const login = await run(["login", "--site", site, "--device", "Laptop"], { cwd: computer.home, env: { HOME: computer.home, SKILLCELLAR_API_KEY: KEY } });
    expect(login.code).toBe(0);
    expect((await savedConfig()).tech).toBe("on");
  });
});
