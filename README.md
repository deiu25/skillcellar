# skillcellar

Keeps your [SkillCellar](https://skillcellar.com) library's list of what a computer has for Claude Code, globally and in every project: skills, plugins, MCP servers, memory files and agents, by name and hash. It also hands Claude Code the tasks you queue for that computer on the site, backs the computer up to a private GitHub repository you own, and restores another computer's backup. Node 20 or later, no dependencies; `backup` and `restore` need git. Run it with `npx skillcellar <command>`, or install it with `npm install -g skillcellar`.

1. Create an API key at https://skillcellar.com/dashboard/keys, one per computer.
2. `npx skillcellar login`: paste the key, then choose which of your devices this computer is, or name a new one. `--device <name>` chooses without asking. It then offers to install the skillcellar skill for Claude Code, in `~/.claude/skills/skillcellar`.
3. `npx skillcellar sync`: reports the whole computer in one request: what it has globally, then every project Claude Code knows. Each sync replaces what the last one reported from this computer, so a project you deleted, or one Claude Code no longer lists, leaves this computer's list on the site, and the site once no computer has anything in it; marks you once made by hand on the site stay. `--project <name>`, run inside a project's folder, reports only that project (every checkout of it Claude Code knows) and global, under that name, and leaves the others as they are. `--dry-run` prints what would be sent and sends nothing. The site then closes the tasks it finds done, and the sync lists them.

## Tasks

On the site, "Install on…" queues a skill you saved, wrote or bought for one of your devices, globally or in one of its projects, and "Remove from this device" queues a removal. Your own Claude Code carries them out on that computer, under your own Claude account:

- `skillcellar skill` installs or updates the skillcellar skill, which tells Claude Code how: sync, read the plan, install or remove each item with its own tools (`npx skills`, `claude plugin`, `claude mcp`, `skillcellar pull`), asking you before it follows a web page's steps, runs any other command or removes anything, and leaving a command that needs a secret for you to run; then sync again. Ask Claude Code to run your skillcellar tasks.
- `skillcellar plan [--json]` lists the tasks waiting for this computer, oldest first, each with its install command as the site's install prompt gives it, or `skillcellar pull <name>` for a skill on this site, a web page as a link only, and, worked out on this computer and never sent, the folder of each project task and where a removal's item is.
- `skillcellar pull <username>/<name>` installs a skill from the site into `~/.claude/skills/<name>`: one you wrote (`<name>` alone will do), one you bought, or a free Community skill, under the rules of its download. `--scope project` installs into the skills folder of the project you are in, and `--force` replaces a folder of that name.

## Backups

`skillcellar backup --repo <owner>/<repo>` pushes this computer's Claude Code setup to a private GitHub repository you own, with your own git and its credentials, under `devices/<device>/`: `global/` holds your skills' source files, `CLAUDE.md`, `rules/`, `agents/` and `mcp.json`; `projects/<project>/` holds the same for each project, with its `AGENTS.md`, the session memory Claude Code keeps for it under `memory/`, and its MCP servers in `mcp.json` (the project's `.mcp.json`) and `mcp.local.json` (those Claude Code keeps for its folders). A `manifest.json` names the device and its projects. The repository is remembered, so `skillcellar backup` alone works from then on; `--ssh` clones and pushes over SSH, and `--dry-run` lists what would go without cloning, committing or pushing.

- In the MCP config every `env` and header value, an address's credentials and its query's values, the parts of its path that are not short words, and an argument that looks like a key are replaced by a placeholder, named after its key where one exists (`${CONTEXT7_KEY}`), else `${ARG_n}` or `${PATH_n}`. A key of a shape the check does not know, in another field, or given as a bare argument shorter than 16 characters, stays: read the backup once before you rely on it.
- Source files are text of a known kind (Markdown, code, JSON, YAML and the like) under 1 MB. Folders of installed packages, caches and build output (`node_modules`, `vendor`, `.venv`, `venv`, `env`, `__pycache__`, `.git`, `.cache`, `.next`, `.turbo`, `.nuxt`, `.svelte-kit`, `dist`, `build`, `target`, `coverage`, `.tox`, `.mypy_cache`, `.pytest_cache`, `.ruff_cache`, `.gradle` and `ms-playwright`) are left out at any depth, as are links inside a skill folder, and the command lists the folders and files it left out for those reasons, a file over 1 MB and a folder it could not read among them. Files a project's own git tracks are left out without a line: a clone brings them.
- Before anything is pushed, every file is read for what looks like a key, a token, a password or a private key: known shapes (GitHub, OpenAI, AWS, Stripe, Slack, Google, npm, Neon, Resend, Hugging Face, Groq, JSON Web Tokens, private key blocks), a password in an address, a bearer or basic credential, and a name such as `API_KEY`, `password` or `token` assigned a value with digits in it. Anything found stops the backup with each file and line (the first 20), and nothing is pushed. A file you have read and know holds no secret goes through with `--allow <path>` for that file. Then the repository is checked without a token: one that answers anyone is public, and is refused. The clone lives beside the config, in `skillcellar/backups/<owner>/<repo>`, readable by you only; each backup brings the clone to the remote's state, commits and pushes, and a commit a failed push left behind goes with the next run.
- The site learns only the repository's name, the commit and the time, which the device's page shows. It holds no token for the repository and never reads the backup.

`skillcellar restore` carries out the copy tasks waiting for this computer ("Copy to…" on the compare page, or "Copy everything to…" on a device's page). The site names the other computer's backup repository and commit, and a name is not proof: the restore takes a repository this computer does not itself back up to only with `--repo <owner>/<repo>`, or a yes at the terminal, and refuses a public one. It fetches the backup into a bare mirror beside the config (`skillcellar/backups/<owner>/<repo>.git`, never checked out, so a link in the repository is never followed), reads the commit the site recorded, and writes its skills, memory files and agents into place: a memory file or agent only when its hash is the one the other computer reported, where it reported one, nothing that holds what looks like a secret, nothing over the skillcellar skill, nothing over a file that is a link, and nothing into a project's `.claude`, `.claude/skills`, `.claude/agents` or `.claude/rules` when that folder is a link; what is there already stays unless you pass `--force`, which replaces every item the tasks name. It prints the commands left: a plugin's install, `npx skills add` for a skill from a repository, and `claude mcp add-json` for each MCP server with the backup's config, where each `${NAME}` is yours to fill in, and a `review` note marks a `${VAR:-default}` or `$VAR` reference or a `headersHelper` to read before adding. It also names the `package.json`, `requirements.txt`, `pyproject.toml` or Playwright config a restored skill carries, so you can rebuild its environment. `--from <device>` takes one computer's tasks; `--ssh` fetches over SSH; `--dry-run` fetches the backup but writes nothing into place. The printed commands are quoted for a POSIX shell; on Windows, paste them into Git Bash or WSL. Then `skillcellar sync` closes each task this computer now satisfies.

## What it reads

Globally, in `~/.claude`:

- `skills`: each folder with a SKILL.md, skipping `learned`, `synced`, hidden and `*-workspace` folders, and skills nested deeper; and the lock where `npx skills` records each skill's repository, folder and hash: `$XDG_STATE_HOME/skills/.skill-lock.json` when that variable is set, else `~/.agents/.skill-lock.json`.
- `plugins/installed_plugins.json` and `known_marketplaces.json`: the plugins Claude Code lists as installed, and their marketplaces.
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
- a memory file's path from its folder, such as `rules/common/testing.md`, and an agent's name, each with a SHA-256 of the file, never its contents.

The project's name is the one you give with `--project`, else its git remote's `owner/repo`, else its folder's name, and a GitHub remote is also sent as the project's repository; the site keeps the name only as a slug, such as `owner-repo`, and a folder's name as you see it. It sends no path on your computer; a name it cannot send as it is, it lists and leaves out.

## Where it keeps the key

`skillcellar/config.json` in `$XDG_CONFIG_HOME` when that is an absolute path, else in `~/.config` (on Windows, in `%APPDATA%`), written with mode 0600, so that on Linux and macOS only you can read it; the backup repository's name is kept there too, and its clone beside it. `SKILLCELLAR_CONFIG` names another file. `login` takes the key from `SKILLCELLAR_API_KEY` when it is set, else from the terminal, never echoed, or from the first line piped in.

## Licence

MIT, © 2026 Code Art Web Solutions S.R.L. See [LICENSE](LICENSE).
