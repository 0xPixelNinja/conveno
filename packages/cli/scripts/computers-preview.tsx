/**
 * Draws Other computers and Account once per state and size, as plain frames on stdout, inside a
 * dialog the way the home menu opens them, with fake data. For checking the screens by eye.
 *
 *   pnpm --filter @conveno/cli computers-preview             colour, Unicode
 *   pnpm --filter @conveno/cli computers-preview -- --plain  no colour
 *
 * Sizes: 80x24, 60x20, 120x30.
 */

import type { LinkStatus } from "@conveno/protocol";
import { Box, Text } from "ink";
import { type ReactNode, useEffect } from "react";
import type { AppActions, AppState } from "../src/tui/contract.js";
import { AccountScreen } from "../src/tui/home/account.js";
import { ComputersScreen } from "../src/tui/home/computers.js";
import type { HomeDeps } from "../src/tui/home/deps.js";
import { fakeStore } from "../src/tui/home/fixtures.js";
import { DialogProvider, useDialog } from "../src/tui/kit/dialog.js";
import { Kit, renderAt } from "../src/tui/kit/harness.js";
import type { LinkView } from "../src/tui/pair.js";

const colour = !process.argv.includes("--plain");
const deps: HomeDeps = {
  signIn: async () => undefined,
  signOut: async () => undefined,
  stopService: async () => undefined,
  startService: async () => undefined,
  restartService: async () => undefined,
  loginStart: async () => true,
  removeSetup: async () => undefined,
};
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
const device = (name: string, self: boolean, over: Record<string, unknown> = {}) => ({
  addedAt: "2026-12-01T10:00:00.000Z",
  deviceId: name,
  name,
  fingerprint: "ab:cd",
  self,
  online: true,
  sessions: 2,
  ...over,
});
const relay = {
  state: "connected",
  device: { deviceId: "desk", name: "desk", fingerprint: "ab:cd" },
  peers: [],
} as never;
const linked: Partial<AppState> = {
  account: { signedIn: true, checked: true, plan: "pro" },
  relay,
  devices: { devices: [device("desk", true), device("laptop", false)] } as never,
};
const alone: Partial<AppState> = {
  account: { signedIn: true, checked: true, plan: "pro", trialDaysLeft: 9 },
  relay,
  devices: { devices: [device("desk", true)] } as never,
};
const free: Partial<AppState> = {
  account: { signedIn: true, checked: true, plan: "free" },
  relay: { ...(relay as object), state: "unpaired" } as never,
  devices: { devices: [device("desk", true, { addedAt: undefined })] } as never,
};
const head = `1a2b3c4d5e6f7a8b${"0".repeat(48)}`;
const conflicted: Partial<AppState> = {
  ...linked,
  devices: {
    devices: [device("desk", true), device("laptop", false)],
    conflict: { kind: "not_prefix", detail: "x", relay: { head, length: 3 } },
  } as never,
};
const view = (status: Omit<LinkStatus, "linkId">, sawNumber = false): LinkView => ({
  status: { linkId: "l1", ...status },
  sawNumber,
});
const peer = { deviceId: "01KB0000000000000000000002" as never, name: "laptop" };
const linkAs = (v: LinkView): Partial<AppActions> => ({
  startLink: async (onView) => {
    onView(v);
  },
});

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
    state: { account: { signedIn: false, checked: true } },
  },
  { title: "Other computers, free plan", screen: "computers", state: free },
  { title: "Other computers, only this one so far", screen: "computers", state: alone },
  { title: "Other computers, Pro, linked", screen: "computers", state: linked },
  { title: "Add a computer, the hint", screen: "computers", state: linked, keys: ["a"] },
  {
    title: "Link: waiting for a yes",
    screen: "computers",
    state: free,
    actions: linkAs(view({ state: "waiting", online: 2 })),
    keys: ["l"],
  },
  {
    title: "Link: no other computer is on",
    screen: "computers",
    state: free,
    actions: linkAs(view({ state: "waiting", online: 0 })),
    keys: ["l"],
  },
  {
    title: "Link: check the number",
    screen: "computers",
    state: free,
    actions: linkAs(view({ state: "confirm", sas: "4821 0937", peer }, true)),
    keys: ["l"],
  },
  {
    title: "Link: linked",
    screen: "computers",
    state: free,
    actions: linkAs(view({ state: "done", peer }, true)),
    keys: ["l"],
  },
  {
    title: "Link: the other computer said no",
    screen: "computers",
    state: free,
    actions: linkAs(view({ state: "failed", reason: "declined", peer })),
    keys: ["l"],
  },
  { title: "Web approval, ask", screen: "computers", state: linked, keys: ["w"] },
  { title: "Remove a computer", screen: "computers", state: linked, keys: ["\x1b[B", "x"] },
  { title: "Rename this computer", screen: "computers", state: linked, keys: ["r"] },
  {
    title: "Rename, name already in use",
    screen: "computers",
    state: linked,
    keys: ["r", "\r"],
  },
  { title: "Lists don't match", screen: "computers", state: conflicted },
  { title: "Fix: what happened", screen: "computers", state: conflicted, keys: ["f"] },
  { title: "Fix: the choices", screen: "computers", state: conflicted, keys: ["f", "\r"] },
  {
    title: "Fix: use the other list",
    screen: "computers",
    state: conflicted,
    keys: ["f", "\r", "\r"],
  },
  {
    title: "Fix: start over, confirm",
    screen: "computers",
    state: conflicted,
    keys: ["f", "\r", "\x1b[B", "\r"],
  },
  {
    title: "Account, signed out",
    screen: "account",
    state: { account: { signedIn: false, checked: true } },
  },
  { title: "Account, free plan", screen: "account", state: free },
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
