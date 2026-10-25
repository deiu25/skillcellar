# skillcellar

Keeps your [SkillCellar](https://skillcellar.com) library's list of what a computer has installed: the Claude Code skills and plugins, globally and in each project. Node 20 or later, no dependencies.

1. Create an API key at https://skillcellar.com/dashboard/keys, one per computer.
2. `skillcellar login`: paste the key, then choose which of your devices this computer is, or name a new one. `--device <name>` chooses without asking.
3. `skillcellar sync`: reports what is installed globally and, inside a project's folder, in that project. Each sync replaces what the last one reported in that place; marks you made by hand on the site stay. `--project <name>` names the project, and `--dry-run` prints what would be sent and sends nothing.

Until it is published on npm, run it from this repository: `node cli/bin/skillcellar.mjs <command>`.

## What it reads

- `~/.claude/skills`: each folder with a SKILL.md, skipping `learned`, `synced`, hidden and `*-workspace` folders, and skills nested deeper; and the lock where `npx skills` records each skill's repository, folder and hash: `$XDG_STATE_HOME/skills/.skill-lock.json` when that variable is set, else `~/.agents/.skill-lock.json`.
- `~/.claude/plugins/installed_plugins.json` and `known_marketplaces.json`: the plugins Claude Code lists as installed, and their marketplaces.
- In a project: its `.claude/skills`, its `skills-lock.json` and the plugins installed there. The project is your git checkout, or the folder you are in; your home folder never is one.

`CLAUDE_CONFIG_DIR`, when set, is read in place of `~/.claude`. A sync stops, sending nothing, when that folder is missing, or when a skills folder, a lock or a plugin list is there but cannot be read or parsed, rather than report less than is installed.

## What it sends

For each place, each skill's or plugin's name, the GitHub repository or marketplace it comes from as an https address, its folder in that repository, and a hash or version. The project's name is the one you give with `--project`, else its git remote's `owner/repo`, else its folder's name, and a GitHub remote is also sent as the project's repository; the site keeps the name only as a slug, such as `owner-repo`. It sends no path on your computer and no file's contents; a name it cannot send as it is, it lists and leaves out.

## Where it keeps the key

`skillcellar/config.json` in `$XDG_CONFIG_HOME` when that is an absolute path, else in `~/.config` (on Windows, in `%APPDATA%`), written with mode 0600, so that on Linux and macOS only you can read it. `SKILLCELLAR_CONFIG` names another file. `login` takes the key from `SKILLCELLAR_API_KEY` when it is set, else from the terminal, never echoed, or from the first line piped in.
