# skillcellar

Keeps your [SkillCellar](https://skillcellar.com) library's list of what a computer has for Claude Code, globally and in every project: skills, plugins, MCP servers, memory files and agents, by name and hash. It also hands Claude Code the tasks you queue for that computer on the site. Node 20 or later, no dependencies. Run it with `npx skillcellar <command>`, or install it with `npm install -g skillcellar`.

1. Create an API key at https://skillcellar.com/dashboard/keys, one per computer.
2. `npx skillcellar login`: paste the key, then choose which of your devices this computer is, or name a new one. `--device <name>` chooses without asking. It then offers to install the skillcellar skill for Claude Code, in `~/.claude/skills/skillcellar`.
3. `npx skillcellar sync`: reports the whole computer in one request: what it has globally, then every project Claude Code knows. Each sync replaces what the last one reported from this computer, so a project you deleted, or one Claude Code no longer lists, leaves this computer's list on the site, and the site once no computer has anything in it; marks you once made by hand on the site stay. `--project <name>`, run inside a project's folder, reports only that project (every checkout of it Claude Code knows) and global, under that name, and leaves the others as they are. `--dry-run` prints what would be sent and sends nothing. The site then closes the tasks it finds done, and the sync lists them.

## Tasks

On the site, "Install on…" queues a skill you saved, wrote or bought for one of your devices, globally or in one of its projects, and "Remove from this device" queues a removal. Your own Claude Code carries them out on that computer, under your own Claude account:

- `skillcellar skill` installs or updates the skillcellar skill, which tells Claude Code how: sync, read the plan, install or remove each item with its own tools (`npx skills`, `claude plugin`, `claude mcp`, `skillcellar pull`), asking you before it follows a web page's steps, runs any other command or removes anything, and leaving a command that needs a secret for you to run; then sync again. Ask Claude Code to run your skillcellar tasks.
- `skillcellar plan [--json]` lists the tasks waiting for this computer, oldest first, each with its install command as the site's install prompt gives it, or `skillcellar pull <name>` for a skill on this site, a web page as a link only, and, worked out on this computer and never sent, the folder of each project task and where a removal's item is.
- `skillcellar pull <username>/<name>` installs a skill from the site into `~/.claude/skills/<name>`: one you wrote (`<name>` alone will do), one you bought, or a free Community skill, under the rules of its download. `--scope project` installs into the skills folder of the project you are in, and `--force` replaces a folder of that name.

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

`skillcellar/config.json` in `$XDG_CONFIG_HOME` when that is an absolute path, else in `~/.config` (on Windows, in `%APPDATA%`), written with mode 0600, so that on Linux and macOS only you can read it. `SKILLCELLAR_CONFIG` names another file. `login` takes the key from `SKILLCELLAR_API_KEY` when it is set, else from the terminal, never echoed, or from the first line piped in.

## Licence

MIT, © 2026 Code Art Web Solutions S.R.L. See [LICENSE](LICENSE).
