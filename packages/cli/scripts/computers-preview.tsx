/**
 * Draws Other computers and Account once per state and size, as plain frames on stdout, inside a
 * dialog the way the home menu opens them, with fake data. For checking the screens by eye.
 *
 *   pnpm --filter @conveno/cli computers-preview             colour, Unicode
 *   pnpm --filter @conveno/cli computers-preview -- --plain  no colour
 *
 * Sizes: 80x24, 60x20, 120x30.
 */

import { Box, Text } from "ink";
import { type ReactNode, useEffect } from "react";
import type { AppActions, AppState } from "../src/tui/contract.js";
import { AccountScreen } from "../src/tui/home/account.js";
import { ComputersScreen } from "../src/tui/home/computers.js";
import type { HomeDeps } from "../src/tui/home/deps.js";
import { fakeStore } from "../src/tui/home/fixtures.js";
import { DialogProvider, useDialog } from "../src/tui/kit/dialog.js";
import { Kit, renderAt } from "../src/tui/kit/harness.js";

const colour = !process.argv.includes("--plain");
const deps: HomeDeps = {
  signIn: async () => undefined,
  signOut: async () => undefined,
  stopService: async () => undefined,
  removeSetup: async () => undefined,
};
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
const device = (name: string, self: boolean) => ({
  deviceId: name,
  name,
  fingerprint: "ab:cd",
  self,
  online: true,
  sessions: 2,
});
const relay = {
  state: "connected",
  device: { deviceId: "desk", name: "desk", fingerprint: "ab:cd" },
  peers: [],
} as never;
const linked: Partial<AppState> = {
  account: { signedIn: true, plan: "pro" },
  relay,
  devices: { devices: [device("desk", true), device("laptop", false)] } as never,
};
const alone: Partial<AppState> = {
  account: { signedIn: true, plan: "pro", trialDaysLeft: 9 },
  relay,
  devices: { devices: [device("desk", true)] } as never,
};
const free: Partial<AppState> = {
  account: { signedIn: true, plan: "free" },
  relay: { ...(relay as object), state: "not_pro" } as never,
  devices: { devices: [device("desk", true)] } as never,
};
const words = { words: ["1234", "5678"], expiresAt: "2999-01-01T00:00:00Z" };

function Opener({ node, title }: { node: ReactNode; title: string }) {
  const dialog = useDialog();
  // biome-ignore lint/correctness/useExhaustiveDependencies: open once, on mount
  useEffect(() => {
    dialog.push(node, { title, size: "large", dismissable: false, label: "esc back" });
  }, []);
  return (
    <Box>
      <Text> </Text>
    </Box>
  );
}

interface Case {
  title: string;
  screen: "computers" | "account";
  state: Partial<AppState>;
  actions?: Partial<AppActions>;
  keys?: string[];
}

const cases: Case[] = [
  {
    title: "Other computers, signed out",
    screen: "computers",
    state: { account: { signedIn: false } },
  },
  { title: "Other computers, signed in without Pro", screen: "computers", state: free },
  { title: "Other computers, trial, none linked", screen: "computers", state: alone },
  { title: "Other computers, Pro, linked", screen: "computers", state: linked },
  {
    title: "Add: waiting for the other computer",
    screen: "computers",
    state: linked,
    actions: { pair: () => new Promise(() => undefined) },
    keys: ["a"],
  },
  {
    title: "Add: code shown, asking for the other one",
    screen: "computers",
    state: linked,
    actions: { pair: async () => words },
    keys: ["a"],
  },
  {
    title: "Join: waiting for the other computer",
    screen: "computers",
    state: alone,
    actions: { pair: () => new Promise(() => undefined) },
    keys: ["j"],
  },
  {
    title: "Join: code shown, asking for the other one",
    screen: "computers",
    state: alone,
    actions: { pair: async () => words },
    keys: ["j"],
  },
  {
    title: "Join: wrong code",
    screen: "computers",
    state: alone,
    actions: {
      pair: async () => words,
      confirmPair: async () => {
        throw new Error("That is not the code the other computer shows.");
      },
    },
    keys: ["j", "n", "o", "\r"],
  },
  {
    title: "Linked",
    screen: "computers",
    state: alone,
    actions: { pair: async () => words, pairStatus: async () => ({ state: "done" }) },
    keys: ["j", "x", "\r", "WAIT"],
  },
  {
    title: "Timeout",
    screen: "computers",
    state: alone,
    actions: {
      pair: async () => ({ ...words, expiresAt: new Date(Date.now() + 50).toISOString() }),
    },
    keys: ["j", "WAIT"],
  },
  { title: "Account, signed out", screen: "account", state: { account: { signedIn: false } } },
  { title: "Account, signed in without Pro", screen: "account", state: free },
  { title: "Account, trial with days left", screen: "account", state: alone },
  { title: "Account, Pro", screen: "account", state: linked },
];

for (const [columns, rows] of [
  [80, 24],
  [60, 20],
  [120, 30],
] as const) {
  for (const c of cases) {
    const store = fakeStore(c.state, c.actions);
    const node =
      c.screen === "computers" ? (
        <ComputersScreen store={store} deps={deps} onBack={() => undefined} />
      ) : (
        <AccountScreen store={store} deps={deps} onBack={() => undefined} />
      );
    const r = renderAt(
      <Kit colour={colour}>
        <DialogProvider>
          <Opener node={node} title={c.screen === "computers" ? "Other computers" : "Account"} />
        </DialogProvider>
      </Kit>,
      columns,
      rows,
    );
    await flush();
    for (const key of c.keys ?? []) {
      if (key === "WAIT") await new Promise((res) => setTimeout(res, 800));
      else r.stdin.write(key);
      await flush();
    }
    process.stdout.write(`\n=== ${c.title} (${columns}x${rows}) ===\n${r.lastFrame() ?? ""}\n`);
    r.unmount();
  }
}
