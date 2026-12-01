/** Screen 4: Devices. Your machines, and adding one. */
import type { IpcResult } from "@conveno/protocol";
import { Box, Text, useInput } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppState, ScreenProps } from "../contract.js";
import {
  Card,
  Cell,
  HeaderRow,
  Label,
  Pane,
  paneInner,
  Row,
  relTime,
  ScrollList,
  splitWidths,
  TextBox,
  useTheme,
} from "../ui.js";
import { clock, Hit, Spinner, useMarks, useTick } from "./kit.js";

type Device = IpcResult<"devices.list">["devices"][number];

/** Machines to list, this one first. Pure, for tests. */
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

/** `Signed in · Pro trial, 12 days left (u to manage)`. Pure, for tests. */
export function accountLine(a: AppState["account"]): string {
  if (!a?.signedIn) return "Not signed in";
  const plan = a.plan ?? "";
  const days = a.trialDaysLeft;
  const trial = days !== undefined && days >= 0;
  const what = /pro/i.test(plan)
    ? trial
      ? `Pro trial, ${days} ${days === 1 ? "day" : "days"} left`
      : "Pro"
    : plan || "Free";
  return `Signed in · ${what} (u to manage)`;
}

type Phase =
  | { k: "idle" }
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

type Ask = { k: "revoke"; device: Device } | { k: "all" } | undefined;

export default function DevicesScreen(props: ScreenProps) {
  const { state, actions, layout, rows, columns, active, setKeys, setCommands, toast, setTyping } =
    props;
  const { c } = useTheme();
  const m = useMarks();
  const [sel, setSel] = useState(0);
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [ask, setAsk] = useState<Ask>();
  const cancelled = useRef(false);
  const startCount = useRef(0);

  const machines = useMemo(() => machinesOf(state), [state]);
  const relayState = state.relay?.state;
  const pitch =
    state.connection === "ready" &&
    ((state.account ? !state.account.signedIn : false) ||
      relayState === "logged_out" ||
      relayState === "not_pro");
  const pairing = phase.k !== "idle" && phase.k !== "done" && phase.k !== "failed";
  const typing = phase.k === "confirm" && !phase.sending;
  const at = Math.min(sel, Math.max(0, machines.length - 1));
  const tick = useTick(phase.k === "waiting" || phase.k === "finishing" || phase.k === "confirm");

  useEffect(() => {
    setTyping(typing && active);
    return () => setTyping(false);
  }, [typing, active, setTyping]);

  const startPairing = useCallback(async () => {
    if (pairing) return;
    if (pitch || !state.relay || state.relay.state === "revoked") {
      return toast("Sync isn't on for this machine yet. Press u to sign in.", "warn");
    }
    cancelled.current = false;
    startCount.current = state.devices?.devices.length ?? 0;
    const since = Date.now();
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
      if (cancelled.current) return;
      setPhase({ k: "failed", error: e instanceof Error ? e.message : "Pairing did not start." });
    }
  }, [pairing, pitch, state.relay, state.devices, actions, toast]);

  const decline = useCallback(async () => {
    cancelled.current = true;
    setPhase({ k: "idle" });
    await actions.cancelPair().catch(() => undefined);
    toast("Nothing got linked.", "ok");
  }, [actions, toast]);

  const submitCode = useCallback(
    async (code: string) => {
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
          error: e instanceof Error ? e.message : "That is not the code the other machine shows.",
        });
      }
    },
    [phase, actions],
  );

  // After our side is confirmed: wait for the other side, and watch the machine list too.
  useEffect(() => {
    if (phase.k !== "finishing") return;
    const id = setInterval(() => {
      void (async () => {
        const s = await actions.pairStatus().catch(() => undefined);
        if (s?.state === "done") setPhase({ k: "done" });
        else if (s?.state === "failed")
          setPhase({ k: "failed", error: s.error ?? "The other machine stopped." });
      })();
    }, 500);
    return () => clearInterval(id);
  }, [phase.k, actions]);

  useEffect(() => {
    if (phase.k === "finishing" && (state.devices?.devices.length ?? 0) > startCount.current) {
      setPhase({ k: "done" });
    }
  }, [phase.k, state.devices]);

  useEffect(() => {
    if (phase.k === "done") toast("Linked. The two machines now see each other.", "ok");
  }, [phase.k, toast]);

  // The code runs out.
  useEffect(() => {
    if (phase.k !== "confirm") return;
    const left = phase.expiresAt - Date.now();
    if (left <= 0)
      return setPhase({ k: "failed", error: "The code ran out. Start again on both machines." });
    const id = setTimeout(
      () => setPhase({ k: "failed", error: "The code ran out. Start again on both machines." }),
      left,
    );
    return () => clearTimeout(id);
  }, [phase]);

  useEffect(() => {
    if (phase.k === "confirm" && !phase.sending) {
      setKeys([
        { key: m.enter, label: "confirm code" },
        { key: "Esc", label: "different? stop" },
      ]);
    } else if (pairing) {
      setKeys([{ key: "Esc", label: "stop" }]);
    } else if (pitch) {
      setKeys([{ key: "u", label: "sign in" }]);
    } else {
      setKeys([
        { key: "p", label: "add a machine" },
        { key: "r", label: "remove" },
        { key: "R", label: "remove all" },
        { key: "u", label: "account" },
      ]);
    }
  }, [phase, pairing, pitch, setKeys, m.enter]);

  useEffect(() => {
    setCommands([
      { id: "devices.pair", label: "Add a machine", key: "p", run: () => void startPairing() },
      {
        id: "devices.account",
        label: "Sign in or manage my account",
        key: "u",
        run: () => void actions.openAccountPage(),
      },
    ]);
  }, [setCommands, startPairing, actions]);

  const answer = useCallback(
    async (yes: boolean) => {
      const a = ask;
      setAsk(undefined);
      if (!yes || !a) return;
      try {
        if (a.k === "revoke") {
          await actions.revokeDevice(a.device.deviceId);
          toast(`Removed ${a.device.name}`, "ok");
        } else {
          await actions.openAccountPage();
          toast("Sign in in your browser. Then run conveno devices reset here.", "ok");
        }
      } catch (e) {
        toast(e instanceof Error ? e.message : "That did not work.", "error");
      }
    },
    [ask, actions, toast],
  );

  const removeSelected = () => {
    const d = machines[at];
    if (!d) return;
    if (d.self) return toast("That's this machine. Remove it from another machine.", "warn");
    setAsk({ k: "revoke", device: d });
  };
  const closePair = () => setPhase({ k: "idle" });

  useInput(
    (input, key) => {
      if (ask) {
        if (input === "y") return void answer(true);
        if (input === "n" || key.escape) return void answer(false);
        return;
      }
      if (phase.k === "waiting" || phase.k === "finishing") {
        if (input === "n" || key.escape) return void decline();
        return;
      }
      if (phase.k === "confirm") return;
      if (phase.k === "done" || phase.k === "failed") {
        if (key.return || key.escape || input === "p") setPhase({ k: "idle" });
        return;
      }
      if (key.upArrow) return setSel(Math.max(0, at - 1));
      if (key.downArrow) return setSel(Math.min(machines.length - 1, at + 1));
      if (input === "p") return void startPairing();
      if (input === "u") return void actions.openAccountPage();
      if (input === "r") return removeSelected();
      if (input === "R") return setAsk({ k: "all" });
    },
    { isActive: active && !typing },
  );

  // While a code box has focus: Esc stops, ⏎ sends (the TextBox handles both).
  const wide = layout === "wide";
  const split = splitWidths(columns, wide, { panelW: 50, maxMain: 100 });
  const sideW = paneInner(split.panelW);
  const mainW = wide ? split.mainW - 2 : Math.min(columns, 100);
  const quiet = c.quiet ? { color: c.quiet } : { dimColor: true };

  const pairPanel = (width: number) => (
    <Box flexDirection="column" width={width}>
      <Label>Add a machine</Label>
      {phase.k === "idle" ? (
        <Hit
          onClick={() => void (pitch || !state.relay ? actions.openAccountPage() : startPairing())}
          isActive={active}
        >
          <Text {...quiet}>
            {pitch || !state.relay ? "Sign in first (u)." : "Press p to link another machine."}
          </Text>
        </Hit>
      ) : (
        <>
          <Text>1. On the other machine, run</Text>
          <Text bold>{"   conveno devices join"}</Text>
          {phase.k === "waiting" ? (
            <>
              <Text>
                <Spinner tick={tick} />
                {` Waiting for it${m.ellipsis}  ${clock(phase.since + 300_000 - Date.now())}`}
              </Text>
              <Hit onClick={() => void decline()} isActive={active}>
                <Text {...quiet}>Esc stops</Text>
              </Hit>
            </>
          ) : null}
          {phase.k === "confirm" ? (
            <>
              <Text>2. This machine shows</Text>
              <Card accent={c.info} width={Math.min(width, 30)}>
                <Text bold>{`   ${phase.words.join("   ")}`}</Text>
              </Card>
              <Text>
                3. Type that on the other machine. It shows a different code. Type it here:
              </Text>
              <Box>
                <Text bold>{"   > "}</Text>
                <TextBox
                  value={phase.code}
                  onChange={(v) => setPhase({ ...phase, code: v })}
                  onSubmit={(v) => void submitCode(v)}
                  onCancel={() => void decline()}
                  focus={active && !phase.sending}
                  placeholder="the other machine's code"
                />
              </Box>
              {phase.error ? (
                <Text {...(c.error ? { color: c.error } : {})}>{phase.error}</Text>
              ) : null}
              <Box flexWrap="wrap">
                <Text {...quiet}>Wrong or different? </Text>
                <Hit onClick={() => void decline()} isActive={active}>
                  <Text {...quiet}>Press Esc</Text>
                </Hit>
                <Text {...quiet}>
                  {` and nothing gets linked. ${clock(phase.expiresAt - Date.now())} left`}
                </Text>
              </Box>
            </>
          ) : null}
          {phase.k === "finishing" ? (
            <>
              <Text>
                <Spinner tick={tick} />
                {` Waiting for the other machine to confirm${m.ellipsis}`}
              </Text>
              <Hit onClick={() => void decline()} isActive={active}>
                <Text {...quiet}>Esc stops</Text>
              </Hit>
            </>
          ) : null}
          {phase.k === "done" ? (
            <Hit onClick={closePair} isActive={active}>
              <Text {...(c.ok ? { color: c.ok } : {})}>{`${m.ok} Linked. Press ${m.enter}.`}</Text>
            </Hit>
          ) : null}
          {phase.k === "failed" ? (
            <Hit onClick={closePair} isActive={active}>
              <Text
                {...(c.error ? { color: c.error } : {})}
                wrap="wrap"
              >{`${m.error} ${phase.error}  (${m.enter} to close)`}</Text>
            </Hit>
          ) : null}
        </>
      )}
    </Box>
  );

  if (!state.relay && state.connection === "ready" && !state.account) {
    return <Text {...quiet}>{`Checking sync${m.ellipsis}`}</Text>;
  }

  if (pitch) {
    return (
      <Box flexDirection="column" width={Math.min(mainW, 70)}>
        <Label>Your machines</Label>
        <Text>Pro links your machines so sessions can talk across them.</Text>
        <Hit onClick={() => void actions.openAccountPage()} isActive={active}>
          <Text>
            Press <Text bold>u</Text> to sign in.
          </Text>
        </Hit>
        <Text {...quiet}>We only see machine names and message sizes. Never what's inside.</Text>
      </Box>
    );
  }

  if (relayState === "revoked") {
    return (
      <Box flexDirection="column" width={mainW}>
        <Text {...(c.error ? { color: c.error } : {})}>
          This machine was removed from your account.
        </Text>
        <Text>Run conveno devices reset here, then link it again.</Text>
      </Box>
    );
  }

  const longest = machines.reduce(
    (n, d) => Math.max(n, [...(d.self ? `${d.name} (this one)` : d.name)].length),
    0,
  );
  const nameW = Math.max(12, Math.min(40, longest + 1));
  const statusW = 9;
  const addedW = 20;
  const sessionsW = Math.max(0, mainW - 2 - nameW - 2 - statusW - 2 - addedW - 2);
  const showPair = pairing || phase.k === "done" || phase.k === "failed";
  const table = (
    <Box flexDirection="column" width={mainW}>
      <Hit onClick={() => void actions.openAccountPage()} isActive={active}>
        <Text {...quiet}>{accountLine(state.account)}</Text>
      </Hit>
      {state.relay && state.relay.state !== "connected" && state.relay.state !== "unpaired" ? (
        <Text {...quiet}>
          {state.relay.detail ??
            (state.relay.state === "connecting"
              ? "Connecting…"
              : "Sync is offline, it keeps trying.")}
        </Text>
      ) : null}
      <Text> </Text>
      <Label>{`Your machines · ${machines.length}`}</Label>
      {machines.length === 0 ? (
        <Hit onClick={() => void startPairing()} isActive={active}>
          <Text {...quiet}>Only this machine so far. Press p to add another.</Text>
        </Hit>
      ) : (
        <>
          <HeaderRow
            width={mainW}
            cols={[
              { w: 2, text: "", gap: 0 },
              { w: nameW + 2, text: "Machine" },
              { w: statusW + 2, text: "Status" },
              { w: addedW + 2, text: "Added" },
              { w: sessionsW, text: "Sessions", gap: 0 },
            ]}
          />
          <Hit
            onWheel={(d) =>
              setSel(Math.max(0, Math.min(machines.length - 1, at + (d < 0 ? -1 : 1))))
            }
            isActive={active}
            flexDirection="column"
          >
            <ScrollList
              items={machines}
              selected={at}
              height={Math.max(3, rows - 12)}
              keyOf={(d) => d.deviceId}
              renderItem={(d, isSel, i) => (
                <Hit onClick={() => setSel(i)} isActive={active}>
                  <Row width={mainW} selected={isSel}>
                    <Cell w={2} gap={0} color={c.entry}>
                      {isSel ? `${m.cursor} ` : "  "}
                    </Cell>
                    <Cell w={nameW + 2} bold={isSel}>
                      {d.self ? `${d.name} (this one)` : d.name}
                    </Cell>
                    <Cell w={statusW + 2} color={d.online ? c.ok : c.quiet} dim={!d.online}>
                      {d.online ? "online" : "offline"}
                    </Cell>
                    <Cell w={addedW + 2} color={c.quiet}>
                      {d.self ? "" : d.addedAt ? `added ${relTime(d.addedAt)}` : ""}
                    </Cell>
                    <Cell w={sessionsW} gap={0} color={c.quiet}>
                      {d.self ? "" : `${d.sessions} ${d.sessions === 1 ? "session" : "sessions"}`}
                    </Cell>
                  </Row>
                </Hit>
              )}
            />
          </Hit>
        </>
      )}
      {state.devices?.conflict ? (
        <Text {...(c.error ? { color: c.error } : {})} wrap="wrap">
          {`${m.error} Your machines' lists don't match. Run conveno devices for the steps.`}
        </Text>
      ) : null}
      <Text> </Text>
      <Text {...quiet}>We only see machine names and message sizes. Never what's inside.</Text>
      {ask ? (
        <Box>
          <Box flexShrink={1}>
            <Text wrap="wrap">
              <Text bold>
                {ask.k === "revoke" ? `Remove ${ask.device.name}?` : "Remove all machines?"}
              </Text>
              {ask.k === "revoke"
                ? " It can't read or send messages for your sessions."
                : " This opens your browser to sign in. Then run conveno devices reset here."}
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Text> </Text>
            <Hit onClick={() => void answer(true)} isActive={active}>
              <Text>y</Text>
            </Hit>
            <Text>/</Text>
            <Hit onClick={() => void answer(false)} isActive={active}>
              <Text>n</Text>
            </Hit>
          </Box>
        </Box>
      ) : (
        <Box flexWrap="wrap">
          <Hit onClick={() => void startPairing()} isActive={active}>
            <Text {...quiet}>p adds a machine</Text>
          </Hit>
          <Text {...quiet}>. Lost a machine? </Text>
          <Hit onClick={removeSelected} isActive={active}>
            <Text {...quiet}>r removes it</Text>
          </Hit>
          <Text {...quiet}>. </Text>
          <Hit onClick={() => setAsk({ k: "all" })} isActive={active}>
            <Text {...quiet}>R removes all of them</Text>
          </Hit>
          <Text {...quiet}> (you sign in again first).</Text>
        </Box>
      )}
    </Box>
  );

  if (wide) {
    return (
      <Box flexDirection="row" height={rows}>
        <Box width={split.mainW} flexShrink={0}>
          {table}
        </Box>
        <Pane width={split.panelW} height={rows}>
          {pairPanel(sideW)}
        </Pane>
      </Box>
    );
  }
  return showPair ? pairPanel(Math.min(columns - 2, 70)) : table;
}
