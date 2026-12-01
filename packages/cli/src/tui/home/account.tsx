/** Account: who is signed in, the plan, and signing in or out. */
import { Text, useInput } from "ink";
import { useState } from "react";
import type { AppState, Store } from "../contract.js";
import { Buttons, Frame } from "../kit/index.js";
import { useKit } from "../kit/util.js";
import type { HomeDeps } from "./deps.js";
import { useStoreState } from "./hooks.js";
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
  const account = useStoreState(store).account;
  const [button, setButton] = useState("");
  const [phase, setPhase] = useState<"idle" | "signing-in" | "signing-out">("idle");
  const [note, setNote] = useState<{ text: string; ok: boolean } | undefined>();
  const signedIn = account?.signedIn === true;
  useInput((_input, key) => key.escape && onBack(), { isActive: phase === "idle" });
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
    try {
      if (id === "page") {
        await store.actions.openAccountPage();
        setNote({ text: "Opened your account page in the browser.", ok: true });
      } else if (id === "out") {
        setPhase("signing-out");
        await deps.signOut();
        await store.actions.refreshAccount();
        setNote({ text: "You're signed out.", ok: true });
      }
    } catch (e) {
      setNote({ text: reasonOf(e, "That did not work."), ok: false });
    }
    setPhase("idle");
  };

  if (phase === "signing-in") {
    return (
      <Frame title="Sign in" keys={[{ k: "esc", label: "back" }]}>
        <SignIn
          deps={deps}
          onSignedIn={() => {
            setPhase("idle");
            setNote({ text: "You're signed in.", ok: true });
            void store.actions.refreshAccount();
          }}
          onCancel={() => setPhase("idle")}
        />
      </Frame>
    );
  }

  return (
    <Frame
      title="Account"
      keys={[
        { k: "←→", label: "move" },
        { k: "enter", label: "choose" },
        { k: "esc", label: "back" },
      ]}
    >
      {!account ? (
        <Text {...k.quiet}>Checking…</Text>
      ) : signedIn ? (
        <>
          <Text {...k.ink}>You're signed in.</Text>
          <Text {...k.quiet}>{`Plan: ${planText(account)}`}</Text>
        </>
      ) : (
        <>
          <Text {...k.ink}>You're not signed in.</Text>
          <Text {...k.quiet}>
            Conveno works without an account. Signing in lets your other computers join your team.
          </Text>
        </>
      )}
      <Text> </Text>
      <Buttons
        items={items}
        value={current}
        onChange={setButton}
        onSubmit={(id) => void act(id)}
        isActive={phase === "idle"}
      />
      <Text> </Text>
      {note ? (
        <Text color={note.ok ? k.c.ok : k.c.error}>{note.text}</Text>
      ) : phase === "signing-out" ? (
        <Text {...k.quiet}>Signing out…</Text>
      ) : null}
    </Frame>
  );
}
