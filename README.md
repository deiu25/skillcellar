# skillcellar

Your computers each grow their own Claude Code setup. [SkillCellar](https://skillcellar.com) puts two of them side by side and shows which one is missing what, and you copy only what you choose. This CLI is the part that runs on your computers.

1. Create an API key for each computer at https://skillcellar.com/dashboard/keys. On each one, run `npx skillcellar login`, paste its key, then run `npx skillcellar sync`.
2. On the site, open two computers side by side. Each item is the same on both, different, on one only, or can't be compared.
3. Run `npx skillcellar backup --repo <you>/claude-backup` on the computer you copy from, where the repository is a private GitHub repository you created. Pick what to copy on the site, then run `npx skillcellar restore` on the other computer.

`sync` sends each item's name with a hash or version, the repository a skill or plugin comes from, and the command or address of each MCP server. It never sends a file's contents. To read the list before you have an account, run `npx skillcellar sync --dry-run`: it prints what a sync would send and sends nothing. Its last line only counts what a sync would report, by kind, with no project names or server addresses, so you can show that line to anyone.

## Connect a computer

Keeps your [SkillCellar](https://skillcellar.com) library's list of what a computer has for Claude Code, globally and in every project: skills, plugins, MCP servers, memory files and agents, by name and hash. It also hands Claude Code the tasks you queue for that computer on the site, lists what the catalog has that fits a project, applies playbooks, backs the computer up to a private GitHub repository you own, restores another computer's backup, and tells you which of its skills and plugins are outdated. Node 20 or later, no dependencies; `backup` and `restore` need git. Run it with `npx skillcellar <command>`, or install it with `npm install -g skillcellar`. In Windows PowerShell, where running scripts is disabled, `npx` stops with "npx.ps1 cannot be loaded": run `npx.cmd skillcellar <command>` instead.

1. Create an API key at https://skillcellar.com/dashboard/keys, one per computer.
2. `npx skillcellar login`: paste the key, then choose which of your devices this computer is, or name a new one. `--device <name>` chooses without asking. It then offers to install the skillcellar skill for Claude Code, in `~/.claude/skills/skillcellar`, and asks, once, whether to report each project's technologies (see [Technologies](#technologies)).
3. `npx skillcellar sync`: reports the whole computer in one request: what it has globally, then every project Claude Code knows, and every clone a restore wrote into. Each sync replaces what the last one reported from this computer, so a project you deleted, or one Claude Code no longer lists, leaves this computer's list on the site, and the site once no computer has anything in it; marks you once made by hand on the site stay. `--project <name>`, run inside a project's folder, reports only that project (every checkout of it Claude Code knows) and global, under that name, and leaves the others as they are. `--dry-run` prints what would be sent and sends nothing. The site then closes the tasks it finds done, and the sync lists them. A sync at a terminal asks about technologies if `login` did not.

## What follows you to another computer

Sign in to Claude Code with your claude.ai account on a second computer and part of your setup comes along. The rest stays where you set it up.

Your account brings:

1. The skills and plugins turned on in your claude.ai account (Claude Code 2.1.275 and later).
2. The remote MCP servers you add there as connectors.

Each computer keeps to itself, apart from what you commit to a project's git:

3. The skills you install on it.
4. `CLAUDE.md`, rules and memory.
5. Settings and hooks.
6. MCP servers you add locally.
7. Whatever you set up inside a project.

So a skill you install on one computer is missing on the other until you install it there too. SkillCellar puts two of your computers side by side and shows which one is missing what.

## Tasks

On the site, "Install on…" queues a skill you saved, wrote or bought for one of your devices, globally or in one of its projects, and "Remove from this device" queues a removal. Your own Claude Code carries them out on that computer, under your own Claude account:

- `skillcellar skill` installs or updates the skillcellar skill, which tells Claude Code how: sync, read the plan, install or remove each item with its own tools (`npx skills`, `claude plugin`, `claude mcp`, `skillcellar pull`), asking you before it follows a web page's steps, runs any other command or removes anything, and leaving a command that needs a secret for you to run; then sync again. Ask Claude Code to run your skillcellar tasks.
- `skillcellar plan [--json]` lists the tasks waiting for this computer, oldest first, each with its install command as the site's install prompt gives it, or `skillcellar pull <name>` for a skill on this site, a web page as a link only, and, worked out on this computer and never sent, the folder of each project task and where a removal's item is.
- `skillcellar pull <username>/<name>` installs a skill from the site into `~/.claude/skills/<name>`: one you wrote (`<name>` alone will do), one you bought, or a free Community skill, under the rules of its download. `--scope project` installs into the skills folder of the project you are in, and `--force` replaces a folder of that name.

## Playbooks

A playbook on the site is a list of stages, each with the skills to use and the commands to run, exported as a Claude Code skill that walks them in order.

- `skillcellar playbook apply <username>/<name>`, run in a project's folder, applies a playbook: one of yours (`<name>` alone will do), or one published in Community. It writes the playbook skill into `.claude/skills/playbook-<name>/SKILL.md`, pulls the skills it uses from the site that this computer does not have yet into `.claude/skills/`, as `pull` does, and prints an install prompt for the skills from elsewhere (the catalog, GitHub, a web page) to paste into Claude Code: it never runs their installers itself. A skill for sale that you have not bought is listed with its page. `--global` writes into `~/.claude/skills` instead. It writes nothing outside that skills folder, and keeps a folder that is there already, such as a playbook skill you edited, unless you pass `--force`. `--dry-run` lists the files it would write and writes none. Someone else's playbook writes what its author chose, scripts included, so it lists the files first and writes them only after a yes at the terminal, or with `--yes`. A curated playbook applies once you copy it to your playbooks on the site.
- `skillcellar playbook status <username>/<name>` lists which of the playbook's skills this computer has, in the project you are in and globally (`--global`: globally only): installed, outdated with the command that updates it, as `check` finds it, or missing with how to install it, and whether the playbook skill is the site's current one. `--json` prints the site's answer as it is.

Both read this computer as `sync` does and send that list as `sync` sends it (names, hashes, and where each skill or plugin comes from), with the playbook's name; the site checks it against the playbook and does not store it. For `status`, the site also asks GitHub about the public repositories of the playbook's skills it finds on this computer, to tell what is outdated, and keeps GitHub's answers for an hour. The playbook's page on the site shows the same count for each place your computers last synced.

## Updates

`skillcellar check` asks the site which of this computer's skills and plugins their sources have moved past, as the last sync reported them, and prints each with the command that updates it: a skill `npx skills` installed globally, when the git tree of its folder on the repository's default branch is no longer the one its lock recorded (`npx skills update <name> -g`; a skill whose folder is not named as its SKILL.md names it updates with `npx skills update -g`); a plugin, when its marketplace entry declares a version other than the installed one (`claude plugin update <plugin>@<marketplace>`); a skill you wrote or bought, in a folder of its name, when that folder is an older version of it (`skillcellar pull <name> --force`, or `<username>/<name>` for one you bought, with `--scope project` in a project; it replaces the folder with the site's latest version, which is why a folder that is no version of the skill, edited here or another skill of that name, is listed as not checked instead). It then lists what the site cannot check, each with why: a skill `npx skills` installed in a project, whose lock hashes the files, which GitHub does not list; a plugin reported without a version, whose marketplace entry declares none, whose marketplace no longer lists it, or whose marketplace is not on GitHub; a repository that is private, gone or too large to list, or whose folder is no longer at the recorded path; and what the site did not read this time, past its 40 sources or 8 seconds a check or its GitHub budget, which the next check tries again. The site reads each repository and marketplace once an hour, public ones only, with its own GitHub token. `--json` prints the site's answer as it is. Sync first: the check reads what the last sync reported, as its last line says, not the computer as it is now.

## Technologies

At the first `login`, `sync` or `recommend` at a terminal, the CLI asks once whether to report each project's technologies, such as `nextjs` or `postgres`, so the site can show what fits each project. Until you say yes, it reads and sends nothing about them. `skillcellar tech on` and `skillcellar tech off` change the answer; `skillcellar tech` says which it is.

With technologies on, each sync, and each `recommend`, downloads the site's public list at `/tech.json`, without your key, and checks against it, on this computer, each project where the sync reports something, or the project `recommend` runs in:

- the files git tracks in the project (the files at its root, when git tracks none), up to three folders below its root, outside folders such as `node_modules`, `vendor`, `dist` or `examples`. A file in a folder starting with a dot counts only where the list names that folder, such as `.github/workflows`, and a manifest there is never read;
- at the project's root, the few files the list names there, such as `.neon`, even when git does not track them;
- the package names in its `package.json`, `composer.json`, `requirements*.txt`, `*-requirements.txt`, `requirements/*.txt`, `pyproject.toml`, `Pipfile`, `go.mod`, `Cargo.toml`, `Gemfile` and `pubspec.yaml` files, up to 40 of them, each at most 1 MiB. It never opens a lockfile, a `.env` file or a file through a link.

Only the ids of the list that match are sent, at most 32 a project. A project whose folder it cannot read, or whose manifests it cannot get through within two seconds, sends none, and the site keeps what it had there. Turned off, each sync takes them back from the site until one of the whole computer has gone through. When the site's list cannot be read, or the technologies would take a sync past its 5,000 items, the sync goes on without them, says so, and the site keeps what it had. `recommend` stops instead, and says why.

## Recommendations

`skillcellar recommend`, run in a project's folder, lists the catalog's skills, plugins and MCP servers that fit that project, by the rules of the project's page on the site: grouped by the technology each fits, such as "Because it uses Next.js", each with its install command and its page, leaving out what this computer has there or globally; then the entries that do the job of one it has, and the playbooks that fit. It needs technologies on, and reads the project as a sync does (see [Technologies](#technologies)), even one with nothing set up for Claude Code. It sends that project's technology ids and the names of this computer's skills, plugins and MCP servers, globally and in that project, with where each skill or plugin came from, as `sync` reports them: never a memory file, an agent, a hash or what an MCP server runs. The site works the picks out by fixed rules, with no AI, and stores none of it. `--json` prints the site's answer with the project's name and its folder on this computer, which is never sent.

Ask Claude Code which skills would suit your project: the skillcellar skill runs `recommend`, reads the project, says why each pick fits, and installs the ones you choose.

## Backups

To move to a new computer, or back onto one you reinstall, follow the step-by-step guide at https://skillcellar.com/guides/new-computer.

`skillcellar backup --repo <owner>/<repo>` pushes this computer's Claude Code setup to a private GitHub repository you own, with your own git and its credentials, under `devices/<device>/`: `global/` holds your skills' source files, `CLAUDE.md`, `rules/`, `agents/` and `mcp.json`; `projects/<project>/` holds the same for each project, with its `AGENTS.md`, the session memory Claude Code keeps for it under `memory/`, and its MCP servers in `mcp.json` (the project's `.mcp.json`) and `mcp.local.json` (those Claude Code keeps for its folders). A project checked out more than once on the computer is one project, as on the site: every checkout goes in its one folder, and where two hold a file or a skill of the same name, the one the sync sends first goes and the other is listed as left out. MCP servers of the same name are kept once the same way, but separately in `mcp.json` and in `mcp.local.json`, and the one left out is not listed. A `manifest.json` names the device and its projects. The repository is remembered, so `skillcellar backup` alone works from then on; `--ssh` clones and pushes over SSH, and `--dry-run` lists what would go without cloning, committing or pushing.

- In the MCP config every `env` and header value, an address's credentials and its query's values, the parts of its path that are not short words, and an argument that looks like a key are replaced by a placeholder, named after its key where one exists (`${CONTEXT7_KEY}`), else `${ARG_n}` or `${PATH_n}`. A key of a shape the check does not know, in another field, or given as a bare argument shorter than 16 characters, stays: read the backup once before you rely on it.
- Source files are text of a known kind (Markdown, code, JSON, YAML and the like) under 1 MB. Folders of installed packages, caches and build output (`node_modules`, `vendor`, `.venv`, `venv`, `env`, `__pycache__`, `.git`, `.cache`, `.next`, `.turbo`, `.nuxt`, `.svelte-kit`, `dist`, `build`, `target`, `coverage`, `.tox`, `.mypy_cache`, `.pytest_cache`, `.ruff_cache`, `.gradle` and `ms-playwright`) are left out at any depth, as are links inside a skill folder, and the command lists the folders and files it left out for those reasons, a file over 1 MB and a folder it could not read among them. Files a project's own git tracks are left out without a line: a clone brings them.
- Before anything is pushed, every file is read for what looks like a key, a token, a password or a private key: known shapes (GitHub, OpenAI, AWS, Stripe, Slack, Google, npm, Neon, Resend, Hugging Face, Groq, JSON Web Tokens, private key blocks), a password in an address, a bearer or basic credential, and a name such as `API_KEY`, `password` or `token` assigned a value with digits in it; neither of the last two counts when the value is elided (`abc123...`) or holds an example word (`dummy`, `fake`, `sample`, `example`, `placeholder`, `redacted` or `changeme`) in any case with no letter next to it; an assignment whose value starts with `example`, `placeholder`, `redacted` or `changeme` is passed whatever follows. An assignment does not count either when its value is unquoted and is a dotted name directly followed by `(`, such as `base64.b64encode(`. Anything found stops the backup with each file and line (the first 20), and nothing is pushed. A file you have read and know holds no secret goes through with `--allow <path>` for that file, and each run lists the files it lets through this way. A backup that pushes remembers each with the hash of its contents, so later runs pass it without `--allow` until it changes, and names it in `manifest.json`, so a restore copies it as it was allowed. Then the repository is checked without a token: one that answers anyone is public, and is refused. The clone lives beside the config, in `skillcellar/backups/<owner>/<repo>`, readable by you only; each backup brings the clone to the remote's state, commits and pushes, and a commit a failed push left behind goes with the next run.
- The site learns only the repository's name, the commit and the time, which the device's page shows. It holds no token for the repository and never reads the backup.

`skillcellar restore` carries out the copy tasks waiting for this computer ("Copy to…" on the compare page, or "Copy everything to…" on a device's page). The site names the other computer's backup repository and commit, and a name is not proof: the restore takes a repository this computer does not itself back up to only with `--repo <owner>/<repo>`, or a yes at the terminal, and refuses a public one. It fetches the backup into a bare mirror beside the config (`skillcellar/backups/<owner>/<repo>.git`, never checked out, so a link in the repository is never followed), reads the commit the site recorded, and writes its skills, memory files and agents into place: a memory file or agent only when its hash is the one the other computer reported, where it reported one, unless you pass `--take-backup`, which copies the backup's copy and says so; nothing that holds what looks like a secret unless the backup's `manifest.json` names the file as allowed with those very contents, nothing over the skillcellar skill, nothing over a file that is a link, and nothing into a project's `.claude`, `.claude/skills`, `.claude/agents` or `.claude/rules` when that folder is a link. What is there already stays unless you pass `--force`, which replaces every item the tasks name: one the same as the backup's copy is only counted, one that differs is named, and a skill folder without its SKILL.md, which an antivirus can leave behind, is named as no skill rather than kept. A copy of everything in a place also lists what the backup holds there that the other computer's last sync did not report, such as a memory file written after that sync; `--take-backup` copies those too. It prints the commands left: a plugin's install, `npx skills add` for a skill from a repository, under the name the skill's SKILL.md gives in the backup and with `-g -y` for a global task, and `claude mcp add-json` for each MCP server with the backup's config, where each `${NAME}` is yours to fill in, and a `review` note marks a `${VAR:-default}` or `$VAR` reference or a `headersHelper` to read before adding. `--from-backup <skill>` copies a skill's files from the backup instead of printing its command, for a skill that has left its repository; a plugin whose marketplace renamed itself since installs under the name `/plugin marketplace list` shows. It also names the `package.json`, `requirements.txt`, `pyproject.toml` or Playwright config a restored skill carries, so you can rebuild its environment. `--from <device>` takes one computer's tasks; `--ssh` fetches over SSH, and a fetch over HTTPS that git has no credentials for says to add it; `--dry-run` fetches the backup but writes nothing into place. The printed commands are quoted for a POSIX shell; on Windows, paste them into Git Bash or WSL. Each project folder it restores is remembered in the config, so `sync`, `plan` and `backup` read it from then on, as if Claude Code had been opened there. Then `skillcellar sync` closes each task this computer now satisfies.

## What it reads

Globally, in `~/.claude`:

- `skills`: each folder with a SKILL.md of its own, whatever its name, skipping `learned`, `synced` and hidden folders, and skills nested deeper, such as in skill-creator's `*-workspace` folders; and the lock where `npx skills` records each skill's repository, folder and hash: `$XDG_STATE_HOME/skills/.skill-lock.json` when that variable is set, else `~/.agents/.skill-lock.json`.
- `plugins/installed_plugins.json` and `known_marketplaces.json`: the plugins Claude Code lists as installed, and their marketplaces.
- `skills/synced/<folder>` and `plugins/synced/<folder>`: the skills and plugins Claude Code downloads from the claude.ai account it is signed in with, from that account's folder only, named after `oauthAccount` in `~/.claude.json`. A computer with no claude.ai account there, or one that `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or `CLAUDE_CODE_USE_FOUNDRY` points at another provider, has none.
- `CLAUDE.md`, `rules/**/*.md` and `agents/**/*.md`.
- `~/.claude.json`: your MCP servers (`mcpServers`), and the projects Claude Code knows (`projects`), with their own MCP servers.

The projects are the folders `~/.claude.json` lists and the folders the sessions in `~/.claude/projects/*` ran in, each counted once per git checkout. Folders that are gone, your home folder and Claude Code's own folder are skipped; the folder you run `sync` in is added. A project whose `origin` remote names a repository is one project on every computer; a folder without one is this computer's alone. In a sync of the whole computer, a project whose `.mcp.json`, `skills-lock.json` or one of its folders cannot be read or parsed is left out, with a warning, and that sync replaces only the places it sends: the site keeps what it had in that project, and in any project Claude Code no longer lists, until a sync reads every project. With `--project`, the sync stops instead. In each project:

- its `.claude/skills`, its `skills-lock.json` and the plugins installed there;
- its `.mcp.json`;
- its `CLAUDE.md`, `AGENTS.md` and `.claude/rules/**/*.md`, and the memory Claude Code keeps for it in `~/.claude/projects/<folder>/memory/*.md`;
- its `.claude/agents/**/*.md`.

`CLAUDE_CONFIG_DIR`, when set, is read in place of `~/.claude`, and its `.claude.json` in place of `~/.claude.json`. A sync stops, sending nothing, when that folder is missing, or when a global skills folder, lock, plugin list or `.claude.json` is there but cannot be read or parsed, rather than report less than there is. One sync takes up to 5,000 items and 299 projects.

## What it sends

For each place, global or a project:

- a skill's or plugin's name, the GitHub repository or marketplace it comes from as an https address, its folder in that repository, and a hash or version;
- an MCP server's name, its transport (stdio, HTTP or SSE), and for stdio the command's own name, such as `npx`, with the package a runner such as `npx`, `uvx`, `bunx` or `pnpm dlx` starts; for HTTP and SSE, the address's origin and its path up to the first part that is not a short word such as `mcp`, `sse` or `v1`, since some addresses carry a key there. A flag the CLI does not know ends its search for the package, since its value could be a key; a flag written as `--flag=value` is skipped, and its value is never sent. Never its `env` or header values, its other arguments, a query, or a user name and password. WebSocket and SDK servers are left out;
- a memory file's path from its folder, such as `rules/common/testing.md`, and an agent's name, each with a SHA-256 of the file, never its contents;
- with technologies on, a project's technologies, as ids of the site's list, never a package's name.

The project's name is the one you give with `--project`, else its git remote's `owner/repo`, else its folder's name, and a GitHub remote is also sent as the project's repository; the site keeps the name only as a slug, such as `owner-repo`, and a folder's name as you see it. It sends no path on your computer; a name it cannot send as it is, it lists and leaves out.

Apart from the places, it sends whether the computer is signed in to Claude Code with a claude.ai account, and the name and kind of each skill and plugin Claude Code downloaded from that account, never the account's ids or email. Up to 200 of them, counted in the 5,000 items. The site lists them apart: signing in brings them, so nothing copies, backs up or restores them.

## Where it keeps the key

`skillcellar/config.json` in `$XDG_CONFIG_HOME` when that is an absolute path, else in `~/.config` (on Windows, in `%APPDATA%`), written with mode 0600, so that on Linux and macOS only you can read it; the backup repository's name is kept there too, and its clone beside it. `SKILLCELLAR_CONFIG` names another file. `login` takes the key from `SKILLCELLAR_API_KEY` when it is set, else from the terminal, never echoed, or from the first line piped in.

## Licence

MIT, © 2026 Code Art Web Solutions S.R.L. See [LICENSE](LICENSE).
