import { basename } from "node:path";

// What the site accepts, checked here too, so a sync never fails on one odd server: a name an
// install prompt can print as it is, a command's own name, a package as npm or PyPI write one, and
// an address whose path holds only short words, such as /v1/mcp.
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$/;
const COMMAND_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const PACKAGE_RE = /^@?[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?(?:@[A-Za-z0-9._+-]+|==?[A-Za-z0-9._+-]+)?$/;
const ENDPOINT_RE = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/(?:[a-z]{1,8}|v\d{1,3})?)*$/;
const WORD_RE = /^(?:[a-z]{1,8}|v\d{1,3})$/;
const TARGET_MAX = 200;

/**
 * Runners that start a package: the flags of theirs known to take a value before it, and those
 * known to stand alone. Any other flag could be followed by a key, so it ends the search.
 */
const RUNNERS = new Map([
  ["npx", { valued: ["-p", "--package", "-c", "--call"], alone: ["-y", "--yes", "-q", "--quiet", "-s", "--silent", "--no-install", "--prefer-offline", "--prefer-online"] }],
  ["bunx", { valued: ["-p", "--package"], alone: ["-b", "--bun", "--silent", "--no-install"] }],
  ["pnpm dlx", { valued: ["-p", "--package"], alone: ["-s", "--silent", "--shell-mode", "-c"] }],
  ["pnpx", { valued: ["-p", "--package"], alone: ["-s", "--silent"] }],
  ["uvx", { valued: ["--from", "--with", "--with-editable", "--with-requirements", "--python", "-p", "--index", "--index-url"], alone: ["-q", "--quiet", "--offline", "--isolated", "--no-cache", "-n", "--refresh"] }],
]);

/**
 * The runner and the package it starts: the first argument that is not a known flag or a known
 * flag's value, as npm or PyPI write a package; null for anything else, such as a path, an address
 * or a secret, and after any flag it does not know.
 */
function runnerPackage(command, args) {
  const runner = command === "pnpm" && args[0] === "dlx" ? "pnpm dlx" : command;
  const flags = RUNNERS.get(runner);
  if (!flags) return null;
  const rest = runner === "pnpm dlx" ? args.slice(1) : args;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (typeof arg !== "string") return null;
    if (!arg.startsWith("-")) return PACKAGE_RE.test(arg) ? `${runner} ${arg}` : null;
    if (flags.valued.includes(arg)) index += 1;
    else if (!flags.alone.includes(arg) && !arg.includes("=")) return null;
  }
  return null;
}

/**
 * An address's origin and path, up to the first part of the path that is not a short word such as
 * mcp, sse or v1, since some addresses carry a key there; never its credentials, query or fragment.
 * Null for anything but http and https, and for a host the site would not take.
 */
function endpoint(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const kept = [];
  for (const segment of url.pathname.split("/").slice(1)) {
    if (!WORD_RE.test(segment)) break;
    kept.push(segment);
  }
  const target = `${url.origin}/${kept.join("/")}`;
  return target.length <= TARGET_MAX && ENDPOINT_RE.test(target) ? target : null;
}

/**
 * An MCP server as the sync sends it: its name, its transport and what it runs or answers on. For
 * a local server, the command's own name and the package a runner such as npx starts; for a remote
 * one, the address's origin and path. Never its environment, headers, other arguments or a query.
 * Null when the name cannot be sent as it is, and for what Claude Code itself skips or this site
 * does not keep: a server with no command or address, or a WebSocket or SDK one.
 */
export function mcpItem(name, server) {
  if (!NAME_RE.test(name) || typeof server !== "object" || server === null) return null;
  // Claude Code reads a server without a type as stdio, and streamable-http as http.
  const transport = server.type === "streamable-http" ? "http" : (server.type ?? "stdio");
  let target = null;
  if (transport === "stdio") {
    if (typeof server.command !== "string") return null;
    const command = basename(server.command.replaceAll("\\", "/")).replace(/\.(cmd|exe|bat)$/i, "");
    if (COMMAND_RE.test(command)) {
      const run = runnerPackage(command, Array.isArray(server.args) ? server.args : []);
      target = run && run.length <= TARGET_MAX ? run : command;
    }
  } else if (transport === "http" || transport === "sse") {
    if (typeof server.url !== "string") return null;
    target = endpoint(server.url);
  } else {
    return null;
  }
  return { kind: "mcp", name, source: null, skillPath: null, hash: null, hashKind: null, version: null, transport, target, tracked: false };
}

/** The MCP servers of one `mcpServers` object, by name; the names it cannot send go to `skipped`. */
export function mcpItems(servers, skipped) {
  const items = [];
  for (const [name, server] of Object.entries(servers ?? {})) {
    const item = mcpItem(name, server);
    if (item) items.push(item);
    else skipped.push(name);
  }
  return items;
}
