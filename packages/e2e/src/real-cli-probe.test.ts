import { describe, expect, it } from "vitest";
import { startProbe } from "../real-cli/probe.js";

// A stand-in MCP server: answers initialize and tools/call, one JSON-RPC message per line.
const FAKE_SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") return reply(m.id, { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake", version: "0" } });
  if (m.method === "tools/call") {
    if (m.params.name === "boom") return process.exit(3);
    if (m.params.name === "bad") return reply(m.id, { content: [{ type: "text", text: "nope" }], isError: true });
    return reply(m.id, { content: [{ type: "text", text: "hi " + JSON.stringify(m.params.arguments) }] });
  }
});
`;

const start = (timeoutMs?: number) =>
  startProbe({ file: process.execPath, args: ["-e", FAKE_SERVER], timeoutMs });

describe("startProbe", () => {
  it("does the MCP handshake and calls a tool", async () => {
    const p = await start();
    try {
      const r = await p.call("send", { to: "a", text: "b" });
      expect(r).toEqual({ text: 'hi {"to":"a","text":"b"}', isError: false });
    } finally {
      await p.close();
    }
  });
  it("reports a tool error without throwing", async () => {
    const p = await start();
    try {
      expect(await p.call("bad")).toEqual({ text: "nope", isError: true });
    } finally {
      await p.close();
    }
  });
  it("rejects calls when the server dies, and close still returns", async () => {
    const p = await start();
    await expect(p.call("boom")).rejects.toThrow(/exited/);
    await p.close();
  });
  it("fails to start when the program does not exist", async () => {
    await expect(startProbe({ file: "/no/such/program-conveno", args: [] })).rejects.toThrow();
  });
  it("times out a request the server never answers", async () => {
    const p = await startProbe({
      file: process.execPath,
      args: [
        "-e",
        `process.stdin.on("data", (d) => { const m = JSON.parse(String(d).split("\\n")[0]); if (m.method === "initialize") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: {} }) + "\\n"); });`,
      ],
      timeoutMs: 300,
    });
    try {
      await expect(p.call("x")).rejects.toThrow(/timed out/);
    } finally {
      await p.close();
    }
  });
});
