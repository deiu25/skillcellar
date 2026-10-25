# skillcellar

Keeps your [SkillCellar](https://skillcellar.com) library's list of what a computer has installed: the Claude Code skills and plugins, globally and in each project. Node 20 or later, no dependencies.

1. Create an API key at https://skillcellar.com/dashboard/keys, one per computer.
2. `skillcellar login`: paste the key, then choose which of your devices this computer is, or name a new one. `--device <name>` chooses without asking.
3. `skillcellar sync`: reports what is installed globally and, inside a project's folder, in that project. Each sync replaces what the last one reported in that place; marks you made by hand on the site stay. `--project <name>` names the project, and `--dry-run` prints what would be sent and sends nothing.

Until it is published on npm, run it from this repository: `node cli/bin/skillcellar.mjs <command>`.

## What it reads

- `~/.claude/skills`: each folder with a SKILL.md, skipping `learned`, `synced`, hidden and `*-workspace` folders, and skills nested deeper; `~/.agents/.skill-lock.json` says where `npx skills` installed each from.
- `~/.claude/plugins/installed_plugins.json` and `known_marketplaces.json`: the plugins Claude Code lists as installed, and their marketplaces.
- In a project: its `.claude/skills`, its `skills-lock.json` and the plugins installed there. The project is your git checkout, or the folder you are in; your home folder never is one.

`CLAUDE_CONFIG_DIR` moves `~/.claude`, as it does for Claude Code.

## What it sends

For each place, each skill's or plugin's name, the GitHub repository or marketplace it comes from as an https address, its folder in that repository, and a hash or version. The project's name is its git remote's `owner/repo`, or its folder's name. It never sends a path on your computer or a file's contents; a name it cannot send as it is, it lists and leaves out.

## Where it keeps the key

`~/.config/skillcellar/config.json` (on Windows, in `%APPDATA%`), readable by you only. `SKILLCELLAR_CONFIG` names another file. `login` takes the key from `SKILLCELLAR_API_KEY` when it is set, else from the terminal, never echoed, or from the first line piped in.
