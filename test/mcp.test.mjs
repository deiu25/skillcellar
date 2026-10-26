import { describe, expect, it } from "vitest";
import { syncPayloadSchema } from "@/lib/sync/schemas";
import { mcpItem } from "../src/mcp.mjs";

const DEVICE = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const target = (server) => mcpItem("server", server)?.target;
/** Whether the site takes the item as the CLI makes it: an odd server must never fail a whole sync. */
const taken = (item) => syncPayloadSchema.safeParse({ device: DEVICE, complete: true, places: [{ scope: "global", project: null, items: [item] }] }).success;

describe("mcpItem", () => {
  it("names what a local server runs: a runner with its package, or the command alone", () => {
    expect(target({ command: "npx", args: ["-y", "@upstash/context7-mcp@latest", "--api-key=sk-secret"] })).toBe("npx @upstash/context7-mcp@latest");
    expect(target({ command: "/usr/local/bin/uvx", args: ["--from", "git+https://example.com/x", "mcp-server-fetch"] })).toBe("uvx mcp-server-fetch");
    expect(target({ command: "pnpm", args: ["dlx", "@scope/server"] })).toBe("pnpm dlx @scope/server");
    expect(target({ command: "C:\\Program Files\\nodejs\\npx.cmd", args: ["server-x"] })).toBe("npx server-x");
    expect(target({ command: "node", args: ["/home/ada/servers/local.js"] })).toBe("node");
  });

  it("sends no argument after a flag it does not know, since that flag's value could be a key", () => {
    expect(target({ command: "npx", args: ["--token", "sk-ant-abcdef", "pkg"] })).toBe("npx");
    expect(target({ command: "uvx", args: ["--env-file", "secretfile", "pkg"] })).toBe("uvx");
    expect(target({ command: "npx", args: ["--otp", "123456", "pkg"] })).toBe("npx");
    expect(target({ command: "npx", args: ["/home/ada/server.js"] })).toBe("npx");
  });

  it("keeps a remote server's origin and the short words of its path, never a key, a query or credentials", () => {
    expect(target({ type: "http", url: "https://user:pw@mcp.vercel.com/v1/mcp?token=x#y" })).toBe("https://mcp.vercel.com/v1/mcp");
    expect(target({ type: "sse", url: "https://actions.zapier.com/mcp/sk-ak-abcdef0123/sse" })).toBe("https://actions.zapier.com/mcp");
    expect(target({ type: "http", url: "https://mcp.example.com/sse/abcdefghijklmn" })).toBe("https://mcp.example.com/sse");
    expect(target({ type: "http", url: "https://api.x.com/mcp/AbCdEfGhIjKl" })).toBe("https://api.x.com/mcp");
    expect(target({ type: "streamable-http", url: "http://localhost:3845/mcp" })).toBe("http://localhost:3845/mcp");
    // A host the site would not take is sent without an address rather than failing the sync.
    expect(target({ type: "http", url: "http://[::1]:3000/mcp" })).toBeNull();
    expect(target({ type: "http", url: "http://my_service:8000/sse" })).toBeNull();
    expect(target({ type: "http", url: `https://${"a".repeat(250)}.example.com/mcp` })).toBeNull();
  });

  it("leaves out what Claude Code skips or the site does not keep", () => {
    expect(mcpItem("socket", { type: "ws", url: "wss://example.com/mcp" })).toBeNull();
    expect(mcpItem("broken", { url: "https://example.com/mcp" })).toBeNull();
    expect(mcpItem("bad name", { command: "node" })).toBeNull();
  });

  it("makes only items the site takes as they are", () => {
    for (const server of [
      { command: "npx", args: ["-y", "@upstash/context7-mcp@latest"] },
      { command: "pnpm", args: ["dlx", "@scope/server"] },
      { command: "weird name!", args: [] },
      { type: "http", url: "http://[::1]:3000/mcp" },
      { type: "http", url: "http://my_service:8000/sse" },
      { type: "sse", url: "https://actions.zapier.com/mcp/key/sse" },
    ]) {
      expect(taken(mcpItem("server", server))).toBe(true);
    }
  });
});
