import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeComputer, run } from "./fixture.mjs";

const KEY = `skc_${"b".repeat(64)}`;
const LAPTOP = { id: "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", slug: "laptop", name: "Laptop" };
const base64 = (text) => Buffer.from(text).toString("base64");
const SKILL_MD = '---\nname: playbook-app\ndescription: "Ship an app."\n---\n\n# Playbook: App\n';
const PROMPT = "# Install all Claude Code skills (1)\n\n- **PDF** — `npx skills add https://github.com/anthropics/skills/tree/main/skills/pdf`\n";

const skill = (fields) => ({ where: null, install: "", pull: null, forSale: false, page: null, update: null, ...fields });

/** The site's answer for the playbook `app`, as `POST /api/v1/playbook` gives it. */
const answer = (fields = {}) => ({
  playbook: { ref: "app", name: "App", author: "ada", own: true, page: null },
  skill: { name: "playbook-app", content: SKILL_MD, state: null },
  skills: [
    skill({ id: "neon", name: "Neon", kind: "catalog", status: "installed", where: "project", install: "npx skills add neondatabase/agent-skills" }),
    skill({ id: "invoices", name: "Invoices", kind: "skill", status: "missing", install: "Download its .zip", pull: "ada/invoices" }),
    skill({ id: "pdf-pro", name: "PDF Pro", kind: "skill", status: "missing", forSale: true, page: "https://skillcellar.com/u/bob/pdf-pro" }),
    skill({ id: "pdf", name: "PDF", kind: "github", status: "missing", install: "npx skills add https://github.com/anthropics/skills/tree/main/skills/pdf" }),
  ],
  installPrompt: PROMPT,
  ...fields,
});

const ANSWERS = {
  app: answer(),
  "bob/shared": answer({ playbook: { ref: "bob/shared", name: "Shared", author: "bob", own: false, page: "https://skillcellar.com/u/bob/playbooks/shared" } }),
  "ada/sneaky": answer({ skill: { name: "../../.bashrc", content: "x", state: null } }),
  "ada/outdated": answer({
    playbook: { ref: "ada/outdated", name: "App", author: "ada", own: true, page: null },
    skill: { name: "playbook-app", content: SKILL_MD, state: "other" },
    skills: [skill({ id: "invoices", name: "Invoices", kind: "skill", status: "outdated", where: "global", pull: "ada/invoices", update: "skillcellar pull ada/invoices --force" })],
    installPrompt: null,
  }),
  // Two of the site's skills that unpack into one folder, and one the site names no way to pull.
  "ada/twice": answer({
    skills: [
      skill({ id: "invoices", name: "Invoices", kind: "skill", status: "missing", pull: "ada/invoices" }),
      skill({ id: "invoices-2", name: "Invoices again", kind: "skill", status: "missing", pull: "invoices" }),
      skill({ id: "notes", name: "Notes", kind: "skill", status: "missing", install: "Download its .zip, signed in, from its page" }),
    ],
    installPrompt: null,
  }),
};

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
const posted = [];

/** A stand-in for the site's /api/v1 routes, answering the way they do. */
function fakeSite(request, response) {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const answerWith = (status, json) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (request.headers.authorization !== `Bearer ${KEY}`) return answerWith(401, { error: "The site refused this API key." });
    const url = new URL(request.url, "http://site");
    if (url.pathname === "/api/v1/playbook" && request.method === "POST") {
      const sent = JSON.parse(body);
      posted.push({ text: body, sent });
      return ANSWERS[sent.ref] ? answerWith(200, ANSWERS[sent.ref]) : answerWith(404, { error: "No playbook by that name that you can use." });
    }
    if (url.pathname === "/api/v1/pull") return ["ada/invoices", "invoices"].includes(url.searchParams.get("ref")) ? answerWith(200, PULLED) : answerWith(404, { error: "No skill by that name." });
    answerWith(404, { error: "Not found." });
  });
}

const env = () => ({ HOME: computer.home });

/** Every file and link under `dir`, by its absolute path. */
async function files(dir) {
  const found = [];
  for (const entry of await readdir(dir, { recursive: true })) {
    const path = join(dir, entry);
    if (!(await lstat(path)).isDirectory()) found.push(path);
  }
  return found.sort();
}

beforeAll(async () => {
  server = createServer(fakeSite);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://localhost:${server.address().port}`;
});

beforeEach(async () => {
  computer = await makeComputer();
  const config = join(computer.home, ".config", "skillcellar");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "config.json"), JSON.stringify({ site, key: KEY, device: LAPTOP }), { mode: 0o600 });
  posted.length = 0;
});

afterEach(async () => {
  await rm(computer.base, { recursive: true, force: true });
});

afterAll(() => server.close());

describe("skillcellar playbook apply", () => {
  it("--dry-run lists exactly the files apply then writes, and apply writes nothing outside the project's .claude/", async () => {
    const before = await files(computer.base);
    const dry = await run(["playbook", "apply", "app", "--dry-run"], { cwd: computer.project, env: env() });
    expect(dry.code).toBe(0);
    const listed = dry.stdout
      .split("\n")
      .filter((line) => line.startsWith(`  ${computer.base}`))
      .map((line) => line.trim())
      .sort();
    expect(dry.stdout).toContain(`Would write ${listed.length} files:`);
    expect(await files(computer.base)).toEqual(before);

    const { code, stdout } = await run(["playbook", "apply", "app"], { cwd: computer.project, env: env() });
    expect(code).toBe(0);
    const added = (await files(computer.base)).filter((path) => !before.includes(path));
    expect(added).toEqual(listed);
    expect(added).toEqual([
      join(computer.project, ".claude", "skills", "invoices", "SKILL.md"),
      join(computer.project, ".claude", "skills", "invoices", "scripts", "run.sh"),
      join(computer.project, ".claude", "skills", "playbook-app", "SKILL.md"),
    ]);
    expect(await readFile(join(computer.project, ".claude", "skills", "playbook-app", "SKILL.md"), "utf8")).toBe(SKILL_MD);
    expect(stdout).toContain(`Wrote the playbook skill into ${join(computer.project, ".claude", "skills", "playbook-app")}.`);
    expect(stdout).toContain("Pulled ada/invoices, version 3, into");
    expect(stdout).toContain("Already on this computer: Neon.");
    expect(stdout).toContain("Requires purchase: PDF Pro. Buy it at https://skillcellar.com/u/bob/pdf-pro, then run playbook apply again.");
    // The third-party skill's installer is printed for Claude Code, never run.
    expect(stdout).toContain("1 of its skills comes from elsewhere, and this command never runs their installers.");
    expect(stdout).toContain(PROMPT.trim());
  });

  it("sends what this computer has, globally and in the project, by name and hash, with no path on it", async () => {
    await run(["playbook", "apply", "app", "--dry-run"], { cwd: computer.project, env: env() });
    const [{ text, sent }] = posted;
    expect(sent).toMatchObject({ ref: "app", updates: false });
    expect(sent.global.map((item) => item.name)).toContain("my-notes");
    expect(sent.project.map((item) => item.name)).toContain("neon");
    expect(text).not.toContain(computer.base);
  });

  it("keeps a playbook skill or a folder that is there already, and replaces them only with --force", async () => {
    const folder = join(computer.project, ".claude", "skills", "playbook-app");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "SKILL.md"), "edited by hand\n");
    const kept = await run(["playbook", "apply", "app"], { cwd: computer.project, env: env() });
    expect(kept.code).toBe(0);
    expect(kept.stdout).toContain(`Kept ${folder}, which differs from the playbook on the site; run playbook apply again with --force to replace it.`);
    expect(await readFile(join(folder, "SKILL.md"), "utf8")).toBe("edited by hand\n");

    const again = await run(["playbook", "apply", "app"], { cwd: computer.project, env: env() });
    expect(again.stdout).toContain("invoices, which is there already");
    const forced = await run(["playbook", "apply", "app", "--force"], { cwd: computer.project, env: env() });
    expect(forced.code).toBe(0);
    expect(await readFile(join(folder, "SKILL.md"), "utf8")).toBe(SKILL_MD);
    expect((await run(["playbook", "apply", "app", "--force"], { cwd: computer.project, env: env() })).stdout).toContain(`The playbook skill in ${folder} is up to date.`);

    // A file beside the current SKILL.md makes it another copy, as status reads it, and --force says it replaces the folder.
    await writeFile(join(folder, "NOTES.md"), "mine\n");
    expect((await run(["playbook", "apply", "app"], { cwd: computer.project, env: env() })).stdout).toContain(`Kept ${folder}, which differs`);
    const dry = await run(["playbook", "apply", "app", "--force", "--dry-run"], { cwd: computer.project, env: env() });
    expect(dry.stdout).toContain(`Would replace ${folder} and everything in it.`);
    expect(await readFile(join(folder, "NOTES.md"), "utf8")).toBe("mine\n");
  });

  it("writes each folder once, says which skill it cannot pull, and reports what it wrote when another fails", async () => {
    const { code, stdout, stderr } = await run(["playbook", "apply", "ada/twice"], { cwd: computer.project, env: env() });
    expect(code).toBe(1);
    expect(stdout).toContain("Pulled ada/invoices, version 3, into");
    expect(stderr).toContain("Not written: invoices: its folder, invoices, is another of this playbook's.");
    expect(stdout).toContain("Not pulled: Notes, which the site names no way to pull. Download its .zip, signed in, from its page.");
  });

  it("writes someone else's playbook only after a yes", async () => {
    const before = await files(computer.base);
    const refused = await run(["playbook", "apply", "bob/shared"], { cwd: computer.project, env: env() });
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("then run apply again with --yes");
    expect(await files(computer.base)).toEqual(before);
    const { code, stdout } = await run(["playbook", "apply", "bob/shared", "--yes"], { cwd: computer.project, env: env() });
    expect(code).toBe(0);
    expect(stdout).toContain("Wrote the playbook skill into");
  });

  it("applies globally with --global, and outside a project asks for it", async () => {
    const outside = await run(["playbook", "apply", "app"], { cwd: computer.home, env: env() });
    expect(outside.code).toBe(2);
    expect(outside.stderr).toContain("or add --global");
    const { code } = await run(["playbook", "apply", "app", "--global"], { cwd: computer.home, env: env() });
    expect(code).toBe(0);
    expect(await readFile(join(computer.home, ".claude", "skills", "playbook-app", "SKILL.md"), "utf8")).toBe(SKILL_MD);
    expect(posted.at(-1).sent.project).toBeNull();
  });

  it("says someone else's playbook is not curated, and writes nothing for an answer that is not a playbook", async () => {
    const shared = await run(["playbook", "apply", "bob/shared", "--dry-run"], { cwd: computer.project, env: env() });
    expect(shared.stderr).toContain("Shared is published by bob, not curated");
    const before = await files(computer.base);
    const sneaky = await run(["playbook", "apply", "ada/sneaky"], { cwd: computer.project, env: env() });
    expect(sneaky.code).toBe(1);
    expect(sneaky.stderr).toContain("not a playbook this command can apply");
    expect(await files(computer.base)).toEqual(before);
    expect((await run(["playbook", "apply", "../x"], { cwd: computer.project, env: env() })).code).toBe(2);
    expect((await run(["playbook", "apply", "ada/nope"], { cwd: computer.project, env: env() })).stderr).toContain("No playbook by that name");
  });
});

describe("skillcellar playbook status", () => {
  it("lists what is installed, outdated with its command, and missing with how to install it", async () => {
    const { code, stdout } = await run(["playbook", "status", "app"], { cwd: computer.project, env: env() });
    expect(code).toBe(0);
    expect(posted.at(-1).sent.updates).toBe(true);
    expect(stdout).toContain("App (app) on this computer, in Ada/App and globally: 1 of 4 skills installed.");
    expect(stdout).toContain("The playbook skill is not installed: skillcellar playbook apply app writes it.");
    expect(stdout).toContain("- Neon (catalog), in the project");
    expect(stdout).toContain("- Invoices (this site): skillcellar playbook apply app pulls it");
    expect(stdout).toContain("- PDF Pro (this site): requires purchase at https://skillcellar.com/u/bob/pdf-pro");
    expect(stdout).toContain("- PDF (GitHub): npx skills add https://github.com/anthropics/skills/tree/main/skills/pdf");

    const outdated = await run(["playbook", "status", "ada/outdated", "--global"], { cwd: computer.project, env: env() });
    expect(outdated.stdout).toContain("on this computer, globally: 1 of 1 skill installed, 1 of them outdated.");
    expect(outdated.stdout).toContain("- Invoices (this site), globally: skillcellar pull ada/invoices --force");
    expect(outdated.stdout).toContain("another copy, older or edited: skillcellar playbook apply ada/outdated --force replaces it.");

    const json = await run(["playbook", "status", "app", "--json"], { cwd: computer.project, env: env() });
    expect(JSON.parse(json.stdout).skills).toHaveLength(4);
  });
});
