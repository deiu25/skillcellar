import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getSkill } from "@/data/skills";
import { techRules } from "@/data/tech";
import { recommendSchema } from "@/lib/sync/schemas";
import { recommendAnswer } from "@/lib/tech/answer";
import { describeRecommendations, readRecommendations } from "../src/recommend.mjs";
import { makeComputer, PLANTED, run } from "./fixture.mjs";

const KEY = `skc_${"c".repeat(64)}`;
const LAPTOP = { id: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", slug: "laptop", name: "Laptop" };

let computer;
let server;
let site;
let rulesStatus;
const requests = [];

/** A stand-in for the site: /tech.json, and /api/v1/recommend checked and answered by the site's own code, less the key's lookup. */
function fakeSite(request, response) {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const answerWith = (status, json) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    requests.push({ path: request.url, text: body });
    if (request.url === "/tech.json") return rulesStatus === 200 ? answerWith(200, techRules()) : answerWith(rulesStatus, { error: "Down." });
    if (request.headers.authorization !== `Bearer ${KEY}`) return answerWith(401, { error: "The site refused this API key." });
    if (request.url === "/api/v1/recommend" && request.method === "POST") {
      const checked = recommendSchema.safeParse(JSON.parse(body));
      if (!checked.success) return answerWith(400, { error: "The request is not what the site takes." });
      return answerWith(200, recommendAnswer(checked.data.tech, [...checked.data.global, ...checked.data.project]));
    }
    answerWith(404, { error: "Not found." });
  });
}

const env = () => ({ HOME: computer.home });
const sent = () => requests.filter((entry) => entry.path === "/api/v1/recommend");

async function signIn(fields = { tech: "on" }) {
  const config = join(computer.home, ".config", "skillcellar");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "config.json"), JSON.stringify({ site, key: KEY, device: LAPTOP, ...fields }), { mode: 0o600 });
}

beforeAll(async () => {
  server = createServer(fakeSite);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://localhost:${server.address().port}`;
});

beforeEach(async () => {
  computer = await makeComputer();
  requests.length = 0;
  rulesStatus = 200;
});

afterEach(async () => {
  await rm(computer.base, { recursive: true, force: true });
});

afterAll(() => server.close());

describe("skillcellar recommend", () => {
  it("lists picks with their reasons in a project the site has never seen, and sends only ids and items", async () => {
    await signIn();
    const { code, stdout, stderr } = await run(["recommend"], { cwd: computer.project, env: env() });
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toContain("Found in Ada/App: Next.js, React");
    expect(stdout).toContain("Because it uses Next.js:");
    expect(stdout).toContain(getSkill("next-devtools-mcp").name);
    expect(stdout).toContain(getSkill("next-devtools-mcp").install.command);
    // Its page on the site this computer signed in to.
    expect(stdout).toContain(`${site}/skills/next-devtools-mcp`);

    const [request] = sent();
    const body = JSON.parse(request.text);
    expect(recommendSchema.safeParse(body).success).toBe(true);
    expect(body.tech).toContain("nextjs");
    expect(body.project.map((item) => item.name)).toContain("neon");
    // Memory files, agents, hashes and what an MCP server runs, which tell no catalog entry apart, stay on the computer.
    expect([...body.global, ...body.project].map((item) => item.kind).sort()).toEqual(expect.not.arrayContaining(["memory", "agent"]));
    for (const item of [...body.global, ...body.project]) expect(Object.keys(item).sort()).toEqual(["kind", "name", "skillPath", "source"]);
    expect(request.text).not.toContain("CLAUDE.md");
    for (const kept of [PLANTED.dependency, PLANTED.content, PLANTED.env, PLANTED.header, computer.project, computer.home]) {
      expect(request.text).not.toContain(kept);
    }
  });

  it("--json adds the project's folder on this computer, which the site never gets", async () => {
    await signIn();
    const { code, stdout } = await run(["recommend", "--json"], { cwd: join(computer.project, ".claude"), env: env() });
    expect(code).toBe(0);
    const answer = JSON.parse(stdout);
    expect(answer.project).toEqual({ name: "Ada/App", folder: computer.project });
    expect(answer.groups[0]).toMatchObject({ reason: "nextjs", because: "Because it uses Next.js" });
    expect(sent()[0].text).not.toContain(computer.project);
  });

  it("works in a project with nothing set up for Claude Code", async () => {
    await signIn();
    const blog = join(computer.base, "work", "blog");
    await mkdir(blog, { recursive: true });
    await writeFile(join(blog, "package.json"), JSON.stringify({ dependencies: { astro: "5.0.0" } }));
    const { code, stdout } = await run(["recommend"], { cwd: blog, env: env() });
    expect(code).toBe(0);
    expect(stdout).toContain("Found in blog: Astro");
    const body = JSON.parse(sent()[0].text);
    expect(body.tech).toContain("astro");
    expect(body.project).toEqual([]);
  });

  it("sends nothing until technologies are on, and says how to turn them on", async () => {
    for (const fields of [{}, { tech: "off" }, { tech: "clearing" }]) {
      await signIn(fields);
      const { code, stderr } = await run(["recommend"], { cwd: computer.project, env: env() });
      expect(code).toBe(1);
      expect(stderr).toContain("Run skillcellar tech on, then recommend again.");
    }
    expect(requests).toEqual([]);
    const saved = JSON.parse(await readFile(join(computer.home, ".config", "skillcellar", "config.json"), "utf8"));
    expect(saved.tech).toBe("clearing");
  });

  it("stops, sending nothing, when the site's list of technologies cannot be read", async () => {
    await signIn();
    rulesStatus = 500;
    const { code, stderr } = await run(["recommend"], { cwd: computer.project, env: env() });
    expect(code).toBe(1);
    expect(stderr).toContain("/tech.json could not be read");
    expect(sent()).toEqual([]);
  });

  it("runs only inside a project", async () => {
    await signIn();
    const { code, stderr } = await run(["recommend"], { cwd: computer.home, env: env() });
    expect(code).toBe(2);
    expect(stderr).toContain("Run recommend inside a project's folder");
    expect(requests).toEqual([]);
  });
});

describe("readRecommendations", () => {
  const SITE = "https://skillcellar.com";

  it("takes the site's answer, with every page on the site it signed in to", () => {
    const answer = recommendAnswer(["nextjs"], [{ kind: "mcp", name: "playwright-mcp", source: null, skillPath: null }]);
    const read = readRecommendations(answer, "http://localhost:3000");
    expect(read.tech).toEqual(answer.tech);
    expect(read.groups[0].picks[0].page).toBe(`http://localhost:3000${answer.groups[0].picks[0].page}`);
    expect(read.similar[0].pick.page).toMatch(/^http:\/\/localhost:3000\/skills\//);
    expect(read.playbooks[0].page).toMatch(/^http:\/\/localhost:3000\/playbooks\//);
    expect(answer.groups[0].picks[0].page).toMatch(/^\/skills\//);
  });

  it("refuses an answer it cannot read, or a page anywhere but a catalog path", () => {
    const answer = recommendAnswer(["nextjs"], []);
    expect(() => readRecommendations({ ...answer, groups: "nope" }, SITE)).toThrow("not a list of recommendations");
    const withPick = (fields) => ({ ...answer, groups: [{ ...answer.groups[0], picks: [{ ...answer.groups[0].picks[0], ...fields }] }] });
    expect(() => readRecommendations(withPick({ install: null }), SITE)).toThrow("not a list of recommendations");
    for (const page of ["https://elsewhere.example/skills/x", "//elsewhere.example/skills/x", "/skills/../dashboard"]) {
      expect(() => readRecommendations(withPick({ page }), SITE)).toThrow("not a list of recommendations");
    }
  });
});

describe("describeRecommendations", () => {
  it("says when the project uses nothing on the list, or nothing fits that the computer lacks", () => {
    expect(describeRecommendations(recommendAnswer([], []), "app")).toEqual(["Found none of the technologies on the site's list in app, so there is nothing to recommend."]);
    const nothing = { ...recommendAnswer(["nextjs"], []), groups: [], more: 0, similar: [], similarMore: 0, playbooks: [] };
    expect(describeRecommendations(nothing, "app")).toContain("Nothing in the catalog fits these technologies that this computer lacks here or globally.");
  });

  it("opens with what it found, in words that read for a trait as for a product", () => {
    expect(describeRecommendations(recommendAnswer(["obsidian"], []), "notes")[0]).toBe("Found in notes: Obsidian vault.");
  });

  it("counts what the caps left out as the project's page does", () => {
    const answer = recommendAnswer(["nextjs"], []);
    const { similar } = recommendAnswer(["nextjs"], [{ kind: "mcp", name: "playwright-mcp", source: null, skillPath: null }]);
    const lines = describeRecommendations({ ...answer, groups: [{ ...answer.groups[0], more: 1 }], more: 2, similar, similarMore: 3 }, "app");
    expect(lines).toContain("  1 more fits this.");
    expect(lines).toContain("2 more fit other technologies it uses.");
    expect(lines).toContain("  3 more fit this.");
  });

  it("lists the similar ones and the playbooks that fit", () => {
    const lines = describeRecommendations(recommendAnswer(["nextjs"], [{ kind: "mcp", name: "playwright-mcp", source: null, skillPath: null }]), "app");
    expect(lines).toContain("Similar to what you have:");
    expect(lines.some((line) => line.includes("does the job of Playwright MCP, which is installed."))).toBe(true);
    expect(lines).toContain("Playbooks that fit:");
    expect(lines.some((line) => line.startsWith("  Next.js app: 0 of its "))).toBe(true);
  });
});
