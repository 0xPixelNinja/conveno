/** Account: who is signed in, the plan, and signing in or out. */
import { Box, Text } from "ink";
import { useEffect, useState } from "react";
import type { AppState, Store } from "../contract.js";
import { Buttons, DialogConfirm, useDialog, useKeys, wrapWords } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import type { HomeDeps } from "./deps.js";
import { useStoreState } from "./hooks.js";
import { Keys, Quiet, useRoom } from "./parts.js";
import { SignIn } from "./signin.js";
import { reasonOf } from "./util.js";

/** `Pro, 12 days of trial left`, `Pro`, `Free`, or `Plan unknown` before the server answered. */
export function planText(a: NonNullable<AppState["account"]>): string {
  if (!a.checked || !a.plan) return "Plan unknown";
  const plan = a.plan ?? "";
  if (/pro/i.test(plan)) {
    const days = a.trialDaysLeft;
    if (days !== undefined && days >= 0) {
      return `Pro, ${days} ${days === 1 ? "day" : "days"} of trial left`;
    }
    return "Pro";
  }
  return plan ? plan[0]?.toUpperCase() + plan.slice(1) : "Free";
}

/**
 * Signed in, not on Pro, and never subscribed: the 14-day trial can start. A returning customer
 * gets no second trial (Checkout charges at once), so an ended plan does not offer one.
 */
export function canStartTrial(a: AppState["account"]): boolean {
  return a?.signedIn === true && a.checked && !!a.plan && !/pro/i.test(a.plan) && !a.status;
}

/** Signed in and the Pro subscription has ended. */
export function proEnded(a: AppState["account"]): boolean {
  return (
    a?.signedIn === true && a.checked && !!a.plan && !/pro/i.test(a.plan) && a.status === "canceled"
  );
}

/** How often the account is read again while the person may be in the browser. */
const WATCH_MS = 4_000;

/**
 * Read the account again when the screen opens, so a trial started in the browser shows up
 * without a restart. While `watching`, keep reading it every few seconds.
 */
export function useAccountRefresh(store: Store, watching: boolean): void {
  useEffect(() => {
    void store.actions.refreshAccount();
  }, [store]);
  useEffect(() => {
    if (!watching) return;
    const id = setInterval(() => void store.actions.refreshAccount(), WATCH_MS);
    return () => clearInterval(id);
  }, [store, watching]);
}

export interface AccountProps {
  store: Store;
  deps: HomeDeps;
  onBack(): void;
}

export function AccountScreen({ store, deps, onBack }: AccountProps) {
  const k = useKit();
  const room = useRoom();
  const dialog = useDialog();
  const state = useStoreState(store);
  const account = state.account;
  const [button, setButton] = useState("");
  const [trialOpened, setTrialOpened] = useState(false);
  const [phase, setPhase] = useState<"idle" | "signing-in" | "signing-out">("idle");
  const [note, setNote] = useState<{ text: string; ok: boolean } | undefined>();
  const signedIn = account?.signedIn === true && state.relay?.state !== "logged_out";
  const trial = canStartTrial(account);
  useAccountRefresh(store, trial && trialOpened);
  useKeys(
    (input, key) => {
      if (key.escape) onBack();
      else if (input === "r") void store.actions.refreshAccount();
    },
    { isActive: phase === "idle" },
  );
  const items = signedIn
    ? [
        ...(trial ? [{ id: "trial", label: "Start 14-day trial" }] : []),
        ...(trial ? [] : [{ id: "page", label: "Open account page" }]),
        { id: "out", label: "Sign out" },
        { id: "back", label: "Back" },
      ]
    : [
        { id: "in", label: "Sign in" },
        { id: "back", label: "Back" },
      ];
  const current = items.some((i) => i.id === button) ? button : (items[0]?.id ?? "back");

  const act = async (id: string): Promise<void> => {
    setNote(undefined);
    if (id === "back") return onBack();
    if (id === "in") return setPhase("signing-in");
    if (id === "out") {
      dialog.push(
        <DialogConfirm
          message="Sign out of Conveno?"
          yes="Sign out"
          no="Stay signed in"
          defaultNo
          onYes={() => void signOut()}
        />,
        { title: "Sign out", size: "small" },
      );
      return;
    }
    if (id === "trial") {
      try {
        await store.actions.startTrial();
        setTrialOpened(true);
        setNote({
          text: "Opened the trial page in your browser. Come back here when you're done.",
          ok: true,
        });
      } catch (e) {
        setNote({ text: reasonOf(e, "That did not work."), ok: false });
      }
      return;
    }
    try {
      await store.actions.openAccountPage();
      setNote({ text: "Opened your account page in the browser.", ok: true });
    } catch (e) {
      setNote({ text: reasonOf(e, "That did not work."), ok: false });
    }
  };

  const signOut = async (): Promise<void> => {
    setPhase("signing-out");
    try {
      await deps.signOut();
      await store.actions.refreshAccount();
      setNote({ text: "You're signed out.", ok: true });
    } catch (e) {
      setNote({ text: reasonOf(e, "That did not work."), ok: false });
    }
    setPhase("idle");
  };

  if (phase === "signing-in") {
    return (
      <SignIn
        deps={deps}
        onSignedIn={() => {
          setPhase("idle");
          setNote({ text: "You're signed in.", ok: true });
          void store.actions.refreshAccount({ signedIn: true });
        }}
        onCancel={() => setPhase("idle")}
      />
    );
  }

  return (
    <Box flexDirection="column" width={room.width}>
      {!account ? (
        <Quiet>Checking…</Quiet>
      ) : signedIn ? (
        <>
          <Text {...k.ink}>You're signed in.</Text>
          <Quiet>{account.checked ? `Plan: ${planText(account)}` : planText(account)}</Quiet>
          {trial ? (
            <Quiet>Free links 2 computers. Try Pro free for 14 days to link more.</Quiet>
          ) : null}
        </>
      ) : (
        <>
          <Text {...k.ink}>You're not signed in.</Text>
          <Quiet>
            {account.expired || account.signedIn
              ? "Your sign-in ended. Sign in again to link your computers."
              : "Conveno works without an account. Sign in to link 2 computers free, or try Pro free for 14 days to link more."}
          </Quiet>
        </>
      )}
      <Box marginTop={1}>
        <Buttons
          items={items}
          value={current}
          onChange={setButton}
          onSubmit={(id) => void act(id)}
          isActive={phase === "idle"}
        />
      </Box>
      {note ? (
        <Box marginTop={1}>
          <Text wrap="wrap" color={note.ok ? k.c.ok : k.c.error}>
            {wrapWords(note.text, room.width)}
          </Text>
        </Box>
      ) : phase === "signing-out" ? (
        <Box marginTop={1}>
          <Quiet>Signing out…</Quiet>
        </Box>
      ) : null}
      <Keys
        keys={[
          { k: "←→", label: "move" },
          { k: "enter", label: "choose", run: () => void act(current) },
          { k: "r", label: "refresh", run: () => void store.actions.refreshAccount() },
          { k: "esc", label: "back", run: onBack },
        ]}
        width={room.width}
      />
    </Box>
  );
}
