import { describe, expect, it } from "vitest";
import { FakeServer, FakeServerError, HANG } from "./fake-server.js";
import { RpcClient, RpcClosedError, RpcError, RpcTimeoutError } from "./rpc.js";

async function client(server = new FakeServer()) {
  const t = await server.connect();
  if (!t) throw new Error("down");
  return { server, rpc: await RpcClient.connect(t, 1000) };
}

describe("rpc client", () => {
  it("resolves results and maps JSON-RPC errors", async () => {
    const { server, rpc } = await client();
    server.handlers.set("x/ok", (p) => ({ echo: p.a }));
    server.handlers.set("x/bad", () => {
      throw new FakeServerError(-32000, "nope");
    });
    expect(await rpc.request("x/ok", { a: 1 }, 1000)).toEqual({ echo: 1 });
    const err = (await rpc.request("x/bad", {}, 1000).catch((e: unknown) => e)) as RpcError;
    expect(err).toBeInstanceOf(RpcError);
    expect(err.code).toBe(-32000);
    expect(err.message).toBe("nope");
    rpc.close();
  });

  it("times out and rejects when the connection drops", async () => {
    const { server, rpc } = await client();
    server.handlers.set("x/hang", () => HANG);
    await expect(rpc.request("x/hang", {}, 30)).rejects.toBeInstanceOf(RpcTimeoutError);
    const waiting = rpc.request("x/hang", {}, 5000);
    await new Promise((r) => setTimeout(r, 10));
    server.dropAll();
    await expect(waiting).rejects.toBeInstanceOf(RpcClosedError);
    await expect(rpc.request("x/ok", {}, 100)).rejects.toBeInstanceOf(RpcClosedError);
    expect(rpc.isClosed).toBe(true);
  });

  it("delivers notifications and answers server requests with -32601", async () => {
    const { server, rpc } = await client();
    const got: unknown[] = [];
    rpc.onNotification((m, p) => got.push([m, p]));
    server.push("a/b", { n: 1 });
    server.serverRequest(77, "item/approve");
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toEqual([["a/b", { n: 1 }]]);
    const reply = server.sessions[0]?.replies[0] as { id: number; error: { code: number } };
    expect(reply.id).toBe(77);
    expect(reply.error.code).toBe(-32601);
    rpc.close();
  });
});
