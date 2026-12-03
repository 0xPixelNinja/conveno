/** Account: who is signed in, the plan, and signing in or out. */
import { Box, Text } from "ink";
import { useState } from "react";
import type { AppState, Store } from "../contract.js";
import { Buttons, DialogConfirm, useDialog, useKeys } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import type { HomeDeps } from "./deps.js";
import { useStoreState } from "./hooks.js";
import { Keys, Quiet, useRoom } from "./parts.js";
import { SignIn } from "./signin.js";
import { reasonOf } from "./util.js";

/** `Pro, 12 days of trial left`, `Pro`, `Free`. */
export function planText(a: NonNullable<AppState["account"]>): string {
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

export interface AccountProps {
  store: Store;
  deps: HomeDeps;
  onBack(): void;
}

export function AccountScreen({ store, deps, onBack }: AccountProps) {
  const k = useKit();
  const room = useRoom();
  const dialog = useDialog();
  const account = useStoreState(store).account;
  const [button, setButton] = useState("");
  const [phase, setPhase] = useState<"idle" | "signing-in" | "signing-out">("idle");
  const [note, setNote] = useState<{ text: string; ok: boolean } | undefined>();
  const signedIn = account?.signedIn === true;
  useKeys((_input, key) => key.escape && onBack(), { isActive: phase === "idle" });
  const items = signedIn
    ? [
        { id: "page", label: "Open account page" },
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
          void store.actions.refreshAccount();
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
          <Quiet>{`Plan: ${planText(account)}`}</Quiet>
        </>
      ) : (
        <>
          <Text {...k.ink}>You're not signed in.</Text>
          <Quiet>
            Conveno works without an account. Signing in lets your other computers join your team.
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
            {note.text}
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
          { k: "esc", label: "back", run: onBack },
        ]}
        width={room.width}
      />
    </Box>
  );
}
