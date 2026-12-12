import { describe, expect, it } from "vitest";
import {
  loopbackPorts,
  type PortIo,
  parseLsof,
  parseNetstat,
  parseProcNetTcp,
} from "./agy-port.js";

const io = (over: Partial<PortIo>): PortIo => ({
  readText: async () => "",
  readDir: async () => [],
  readLink: async () => "",
  run: async () => "",
  ...over,
});

describe("loopbackPorts", () => {
  it("reads the loopback ports a Linux process listens on from /proc", async () => {
    const tcp = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:1771 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1",
      "   1: 00000000:1772 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1",
      "   2: 0100007F:1773 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 333 1",
      "   3: 0100007F:1774 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 444 1",
    ].join("\n");
    const ports = await loopbackPorts(
      50,
      "linux",
      io({
        readDir: async () => ["3", "4", "5"],
        readLink: async (p) =>
          ({ "/proc/50/fd/3": "socket:[111]", "/proc/50/fd/4": "socket:[222]" })[p] ?? "pipe:[1]",
        readText: async (p) => (p.endsWith("/tcp") ? tcp : ""),
      }),
    );
    // 0x1771 only: 222 is not on loopback, 444 belongs to another process.
    expect(ports).toEqual([6001]);
    expect(parseProcNetTcp(tcp).get("444")).toBe(6004);
  });

  it("asks netstat on Windows and keeps the rows of that process on loopback", async () => {
    const out = [
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    127.0.0.1:6001         0.0.0.0:0              LISTENING       50",
      "  TCP    0.0.0.0:6002           0.0.0.0:0              LISTENING       50",
      "  TCP    127.0.0.1:6003         0.0.0.0:0              LISTENING       51",
      "  TCP    [::1]:6004             [::]:0                 LISTENING       50",
      "  TCP    127.0.0.1:6005         127.0.0.1:7000         ESTABLISHED     50",
    ].join("\r\n");
    expect(parseNetstat(out, 50)).toEqual([6001, 6004]);
    expect(await loopbackPorts(50, "win32", io({ run: async () => out }))).toEqual([6001, 6004]);
  });

  it("asks lsof on macOS", async () => {
    const out = "p50\nf9\nn127.0.0.1:6001\nf10\nn*:6002\nf11\nn[::1]:6003\n";
    expect(parseLsof(out)).toEqual([6001, 6003]);
    let args: string[] = [];
    await loopbackPorts(
      50,
      "darwin",
      io({
        run: async (_f, a) => {
          args = a;
          return out;
        },
      }),
    );
    expect(args).toContain("50");
  });

  it("finds nothing when the lookup fails", async () => {
    const fail = io({
      run: async () => Promise.reject(new Error("no netstat")),
      readDir: async () => Promise.reject(new Error("gone")),
    });
    expect(await loopbackPorts(50, "win32", fail)).toEqual([]);
    expect(await loopbackPorts(50, "linux", fail)).toEqual([]);
    expect(await loopbackPorts(0, "linux", fail)).toEqual([]);
  });
});
