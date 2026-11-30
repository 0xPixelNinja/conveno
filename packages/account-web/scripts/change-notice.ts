// Queue an email to every user about a price or terms change. Admin only: there is no endpoint.
// It writes rows to the D1 outbox through `wrangler d1 execute`; the cron sends them, at most
// 90 a day, so a long list takes days. Run from packages/account-web:
//
//   node scripts/change-notice.ts --topic price --effective 2027-02-01 --summary-file notice.txt
//   node scripts/change-notice.ts ... --yes        # actually queue it (the default is a dry run)
//   node scripts/change-notice.ts ... --local      # the local D1 database, for a try-out
//
// Publish the new terms or price page first: the email links to it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  type ChangeTopic,
  changeNoticeSql,
  checkChangeNotice,
  DAILY_CAP,
  earliestEffective,
} from "../src/email.ts";

const DATABASE = "conveno-account";

function wrangler(args: string[]): string {
  const r = spawnSync("npx", ["wrangler", ...args], { encoding: "utf8" });
  if (r.status !== 0) {
    // Wrangler's own message holds no user data here; the SQL is not echoed.
    console.error(r.stderr.trim() || "wrangler failed");
    process.exit(1);
  }
  return r.stdout;
}

const { values } = parseArgs({
  options: {
    topic: { type: "string" },
    effective: { type: "string" },
    "summary-file": { type: "string" },
    local: { type: "boolean", default: false },
    yes: { type: "boolean", default: false },
  },
});

if (!values.topic || !values.effective || !values["summary-file"]) {
  console.error(
    "usage: change-notice.ts --topic <price|terms|price-and-terms> --effective YYYY-MM-DD --summary-file <file> [--local] [--yes]",
  );
  process.exit(2);
}

const where = values.local ? "--local" : "--remote";
const input = {
  topic: values.topic.replace(/-/g, " ") as ChangeTopic,
  effective: values.effective,
  summary: readFileSync(values["summary-file"], "utf8"),
};

const countJson = wrangler([
  "d1",
  "execute",
  DATABASE,
  where,
  "--json",
  "--command",
  'SELECT COUNT(*) AS n FROM "user"',
]);
const users = (JSON.parse(countJson) as Array<{ results: Array<{ n: number }> }>)[0]?.results[0]?.n;
if (typeof users !== "number") {
  console.error("could not read the user count");
  process.exit(1);
}

const now = Date.now();
const problem = checkChangeNotice(input, now, users);
if (problem) {
  console.error(`refused: ${problem}`);
  process.exit(2);
}

console.log(`${users} users. Earliest allowed date: ${earliestEffective(now, users)}.`);
console.log(`Sending takes about ${Math.ceil(users / DAILY_CAP)} day(s) under the daily cap.`);
if (!values.yes) {
  console.log("Dry run. Nothing queued. Add --yes to queue it.");
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), "conveno-notice-"));
try {
  const file = join(dir, "notice.sql");
  writeFileSync(file, changeNoticeSql(input, now), { mode: 0o600 });
  wrangler(["d1", "execute", DATABASE, where, "--file", file, "--yes"]);
  console.log("Queued. The next cron runs send it; running this again queues nothing twice.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
