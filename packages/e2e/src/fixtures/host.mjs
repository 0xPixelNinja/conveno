// Fake host CLI. Spawns the MCP server with the stdio it was given, so the MCP server's
// nearest host pid (the first of its hostPids) is this process. Stays alive until killed or its child exits.
//
// Optional hook runner: when FAKE_TRIGGER and FAKE_SH_CMD are set, the host waits for the
// trigger file to appear, then runs FAKE_SH_CMD through `sh -c` (like a real CLI runs a hook),
// writes its stdout to FAKE_SH_OUT and its stderr to FAKE_SH_OUT + ".err", and creates
// FAKE_SH_OUT + ".done", holding the exit code, when the shell exits. The trigger can fire again
// once the file is recreated.
import { spawn } from "node:child_process";
import { existsSync, openSync, rmSync, writeFileSync } from "node:fs";
import { endWithTestRun } from "./lifetime.mjs";

endWithTestRun();
const child = spawn(process.execPath, [process.argv[2]], { stdio: "inherit" });
if (process.env.FAKE_PIDFILE) writeFileSync(process.env.FAKE_PIDFILE, String(child.pid));
child.on("exit", (code) => process.exit(code ?? 0));
child.on("error", () => process.exit(1));

const { FAKE_TRIGGER, FAKE_SH_CMD, FAKE_SH_OUT } = process.env;
if (FAKE_TRIGGER && FAKE_SH_CMD && FAKE_SH_OUT) {
  setInterval(() => {
    if (!existsSync(FAKE_TRIGGER)) return;
    rmSync(FAKE_TRIGGER, { force: true });
    const out = openSync(FAKE_SH_OUT, "w");
    const err = openSync(`${FAKE_SH_OUT}.err`, "w");
    const sh = spawn("sh", ["-c", FAKE_SH_CMD], { stdio: ["ignore", out, err] });
    sh.on("exit", (code) => writeFileSync(`${FAKE_SH_OUT}.done`, String(code ?? "")));
  }, 25);
}

setInterval(() => {}, 60_000);
