/** Other computers: yours that are linked, adding one with pairing words, and removing one. */
import type { IpcResult } from "@conveno/protocol";
import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import type { AppState, Store } from "../contract.js";
import { Buttons, Choices, Frame, Panel, Spinner } from "../kit/index.js";
import { strong, useKit } from "../kit/util.js";
import { TextBox } from "../ui.js";
import { planText } from "./account.js";
import type { HomeDeps } from "./deps.js";
import { useStoreState } from "./hooks.js";
import { SignIn } from "./signin.js";
import { reasonOf } from "./util.js";

type Device = IpcResult<"devices.list">["devices"][number];

/** The computers to list, this one first. */
export function machinesOf(state: Pick<AppState, "devices" | "relay">): Device[] {
  const list = state.devices?.devices;
  if (list && list.length > 0) return [...list].sort((a, b) => Number(b.self) - Number(a.self));
  const r = state.relay;
  if (!r) return [];
  return [
    {
      deviceId: r.device.deviceId,
      name: r.device.name,
      fingerprint: r.device.fingerprint,
      self: true,
      online: true,
      sessions: 0,
    },
    ...r.peers,
  ] as Device[];
}

/** True when the pitch shows instead of the list: not signed in, or not on Pro. */
export function needsPro(state: AppState): boolean {
  const relay = state.relay?.state;
  return (
    state.connection === "ready" &&
    ((state.account ? !state.account.signedIn : false) ||
      relay === "logged_out" ||
      relay === "not_pro")
  );
}

type Phase =
  | { k: "idle" }
  | { k: "signing-in" }
  | { k: "waiting"; since: number }
  | {
      k: "confirm";
      words: string[];
      expiresAt: number;
      code: string;
      error?: string;
      sending?: boolean;
    }
  | { k: "finishing" }
  | { k: "done" }
  | { k: "failed"; error: string };

const MAX_TIMER = 2_147_483_647;
const EXPIRED = "The words ran out. Start again on both computers.";

export interface ComputersProps {
  store: Store;
  deps: HomeDeps;
  onBack(): void;
}

export function ComputersScreen({ store, deps, onBack }: ComputersProps) {
  const k = useKit();
  const state = useStoreState(store);
  const { actions } = store;
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [focus, setFocus] = useState(0);
  const [ask, setAsk] = useState<Device | undefined>();
  const [askButton, setAskButton] = useState("keep");
  const [note, setNote] = useState<{ text: string; ok: boolean } | undefined>();
  const [pitchButton, setPitchButton] = useState("go");
  const cancelled = useRef(false);
  const startCount = useRef(0);

  const machines = machinesOf(state);
  const pitch = needsPro(state);
  const at = Math.min(focus, Math.max(0, machines.length - 1));
  const pairing = phase.k === "waiting" || phase.k === "confirm" || phase.k === "finishing";

  const startPairing = async (): Promise<void> => {
    if (pairing) return;
    if (!state.relay || state.relay.state === "revoked") {
      setNote({ text: "Linking computers isn't on for this one yet. Sign in first.", ok: false });
      return;
    }
    cancelled.current = false;
    startCount.current = state.devices?.devices.length ?? 0;
    const since = Date.now();
    setNote(undefined);
    setPhase({ k: "waiting", since });
    try {
      const r = await actions.pair();
      if (cancelled.current) return;
      setPhase({
        k: "confirm",
        words: r.words,
        expiresAt: Date.parse(r.expiresAt) || since + 300_000,
        code: "",
      });
    } catch (e) {
      if (!cancelled.current)
        setPhase({ k: "failed", error: reasonOf(e, "Pairing did not start.") });
    }
  };

  const stopPairing = async (): Promise<void> => {
    cancelled.current = true;
    setPhase({ k: "idle" });
    await actions.cancelPair().catch(() => undefined);
    setNote({ text: "Nothing got linked.", ok: true });
  };

  const submitCode = async (code: string): Promise<void> => {
    if (phase.k !== "confirm" || phase.sending) return;
    const clean = code.trim();
    if (!clean) return;
    setPhase({ ...phase, sending: true });
    try {
      await actions.confirmPair(clean);
      setPhase({ k: "finishing" });
    } catch (e) {
      setPhase({
        ...phase,
        sending: false,
        code: "",
        error: reasonOf(e, "That is not what the other computer shows."),
      });
    }
  };

  // After our side is confirmed, wait for the other side.
  useEffect(() => {
    if (phase.k !== "finishing") return;
    const id = setInterval(() => {
      void (async () => {
        const s = await actions.pairStatus().catch(() => undefined);
        if (s?.state === "done") setPhase({ k: "done" });
        else if (s?.state === "failed") {
          setPhase({ k: "failed", error: s.error ?? "The other computer stopped." });
        }
      })();
    }, 500);
    return () => clearInterval(id);
  }, [phase.k, actions]);

  useEffect(() => {
    if (phase.k === "finishing" && (state.devices?.devices.length ?? 0) > startCount.current) {
      setPhase({ k: "done" });
    }
  }, [phase.k, state.devices]);

  // The words run out.
  useEffect(() => {
    if (phase.k !== "confirm") return;
    const left = phase.expiresAt - Date.now();
    if (left <= 0) return setPhase({ k: "failed", error: EXPIRED });
    // A timer cannot be longer than about 24 days.
    const id = setTimeout(
      () => setPhase({ k: "failed", error: EXPIRED }),
      Math.min(left, MAX_TIMER),
    );
    return () => clearTimeout(id);
  }, [phase]);

  const remove = async (yes: boolean): Promise<void> => {
    const device = ask;
    setAsk(undefined);
    setAskButton("keep");
    if (!yes || !device) return;
    try {
      await actions.revokeDevice(device.deviceId);
      setNote({ text: `Removed ${device.name}.`, ok: true });
    } catch (e) {
      setNote({ text: reasonOf(e), ok: false });
    }
  };

  useInput(
    (input, key) => {
      if (phase.k === "waiting" || phase.k === "finishing") {
        if (key.escape || input === "n") void stopPairing();
        return;
      }
      if (phase.k === "done" || phase.k === "failed") {
        if (key.return || key.escape) setPhase({ k: "idle" });
        return;
      }
      if (ask) {
        if (key.escape) void remove(false);
        return;
      }
      if (key.escape) return onBack();
      if (pitch) return;
      if (input === "a") void startPairing();
      else if (input === "x") {
        const d = machines[at];
        if (!d) return;
        if (d.self)
          setNote({ text: "That's this computer. Remove it from another one.", ok: false });
        else setAsk(d);
      }
    },
    { isActive: phase.k !== "confirm" && phase.k !== "signing-in" },
  );

  if (phase.k === "signing-in") {
    return (
      <Frame title="Sign in" keys={[{ k: "esc", label: "back" }]}>
        <SignIn
          deps={deps}
          onSignedIn={() => {
            setPhase({ k: "idle" });
            void actions.refreshAccount();
          }}
          onCancel={() => setPhase({ k: "idle" })}
        />
      </Frame>
    );
  }

  if (pitch) {
    const signedIn = state.account?.signedIn === true;
    return (
      <Frame
        title="Other computers"
        keys={[
          { k: "enter", label: "choose" },
          { k: "esc", label: "back" },
        ]}
      >
        <Text {...k.ink}>
          Got another computer or a server? Sign in to Conveno and their AI tools join this team.
        </Text>
        <Text {...k.quiet}>We only see computer names and message sizes. Never what's inside.</Text>
        <Text> </Text>
        <Buttons
          items={[
            { id: "go", label: signedIn ? "See plans" : "Sign in" },
            { id: "back", label: "Back" },
          ]}
          value={pitchButton}
          onChange={setPitchButton}
          onSubmit={(id) => {
            if (id === "back") return onBack();
            if (signedIn) void actions.openAccountPage();
            else setPhase({ k: "signing-in" });
          }}
        />
      </Frame>
    );
  }

  if (pairing || phase.k === "done" || phase.k === "failed") {
    return (
      <Frame
        title="Add a computer"
        keys={
          phase.k === "confirm"
            ? [
                { k: "enter", label: "send words" },
                { k: "esc", label: "stop" },
              ]
            : phase.k === "done" || phase.k === "failed"
              ? [{ k: "enter", label: "back" }]
              : [{ k: "esc", label: "stop" }]
        }
      >
        <Text {...k.ink}>On your other computer, open a terminal and run:</Text>
        <Text {...strong(k)} {...k.ink}>
          {"  conveno devices join"}
        </Text>
        <Text> </Text>
        {phase.k === "waiting" ? <Spinner label="Waiting for it" /> : null}
        {phase.k === "confirm" ? (
          <>
            <Text {...k.ink}>This computer shows these words:</Text>
            <Panel width={40} accent>
              <Text {...strong(k)} {...k.ink}>
                {phase.words.join("   ")}
              </Text>
            </Panel>
            <Text {...k.ink}>It shows different ones. Type them here:</Text>
            <Box>
              <Text {...strong(k)}>{k.ascii ? "> " : "› "}</Text>
              <TextBox
                value={phase.code}
                onChange={(v) => setPhase({ ...phase, code: v })}
                onSubmit={(v) => void submitCode(v)}
                onCancel={() => void stopPairing()}
                focus={!phase.sending}
                placeholder="the words on the other computer"
              />
            </Box>
            {phase.error ? <Text color={k.c.error}>{phase.error}</Text> : null}
            <Text {...k.quiet}>Not the same ones? Press esc and nothing gets linked.</Text>
          </>
        ) : null}
        {phase.k === "finishing" ? (
          <Spinner label="Waiting for the other computer to confirm" />
        ) : null}
        {phase.k === "done" ? (
          <Text color={k.c.ok}>Linked. The two computers can see each other now.</Text>
        ) : null}
        {phase.k === "failed" ? <Text color={k.c.error}>{phase.error}</Text> : null}
      </Frame>
    );
  }

  const a = state.account;
  const line = a?.signedIn ? `Signed in · ${planText(a)}` : "Checking…";
  return (
    <Frame
      title="Other computers"
      keys={
        ask
          ? [
              { k: "enter", label: "choose" },
              { k: "esc", label: "keep it" },
            ]
          : [
              { k: "↑↓", label: "move" },
              { k: "a", label: "add one" },
              { k: "x", label: "remove" },
              { k: "esc", label: "back" },
            ]
      }
    >
      <Text {...k.quiet}>{line}</Text>
      <Text> </Text>
      {machines.length === 0 ? (
        <Text {...k.quiet}>Only this computer so far. Press a to add another.</Text>
      ) : (
        <Choices
          items={machines.map((d) => ({
            id: d.deviceId,
            label: d.self ? `${d.name} (this one)` : d.name,
            hint: `${d.online ? "online" : "offline"}${
              d.self ? "" : ` · ${d.sessions} ${d.sessions === 1 ? "session" : "sessions"}`
            }`,
          }))}
          value={[]}
          onChange={() => undefined}
          onSubmit={() => undefined}
          focusIndex={at}
          onFocusChange={setFocus}
          isActive={!ask}
        />
      )}
      {state.devices?.conflict ? (
        <Text color={k.c.error}>
          Your computers' lists don't match. Run conveno devices for the steps.
        </Text>
      ) : null}
      <Text> </Text>
      {ask ? (
        <>
          <Text {...strong(k)} {...k.ink}>{`Remove ${ask.name}?`}</Text>
          <Text {...k.quiet}>
            It will stop seeing your sessions and can't send messages to them.
          </Text>
          <Buttons
            items={[
              { id: "keep", label: "Keep it" },
              { id: "remove", label: "Remove it" },
            ]}
            value={askButton}
            onChange={setAskButton}
            onSubmit={(id) => void remove(id === "remove")}
          />
        </>
      ) : note ? (
        <Text color={note.ok ? k.c.ok : k.c.error}>{note.text}</Text>
      ) : (
        <Text {...k.quiet}>We only see computer names and message sizes. Never what's inside.</Text>
      )}
    </Frame>
  );
}
