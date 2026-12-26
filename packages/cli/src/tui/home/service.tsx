/**
 * "Stop or start Conveno" (and "Restart Conveno"): whether Conveno's background part runs, its version, how long it has run
 * and whether it starts at login, with Restart, Stop and Start. A stop here is kept: the app does
 * not start the service again until the person does.
 */
import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import type { AppState, Store } from "../contract.js";
import { cutCells, Spinner, useKeys, wrapWords } from "../kit/index.js";
import { tint, useKit } from "../kit/util.js";
import type { HomeDeps } from "./deps.js";
import { useStoreState } from "./hooks.js";
import { Keys, Lede, Quiet, useRoom } from "./parts.js";
import { reasonOf, uptimeText } from "./util.js";

export interface ServiceProps {
  store: Store;
  deps: Pick<HomeDeps, "stopService" | "startService" | "restartService" | "loginStart">;
  onBack(): void;
  /** Restart as soon as the screen opens, unless Conveno is stopped. */
  restart?: boolean;
  /** A restart, stop or start is under way, or has ended. */
  onBusy?(busy: boolean): void;
}

type Act = "restart" | "stop" | "start";
type Phase =
  | { at: "view"; note?: string }
  | { at: "confirm" }
  | { at: "working"; act: Act }
  | { at: "failed"; act: Act; reason: string };

const WORKING: Record<Act, string> = {
  restart: "Restarting Conveno…",
  stop: "Stopping Conveno…",
  start: "Starting Conveno…",
};
const DONE: Record<Act, string> = {
  restart: "Conveno restarted.",
  stop: "Conveno stopped.",
  start: "Conveno started.",
};
const FAILED: Record<Act, string> = {
  restart: "Couldn't restart Conveno.",
  stop: "Couldn't stop Conveno.",
  start: "Couldn't start Conveno.",
};

type Running = "yes" | "no" | "unsure";
const runningOf = (c: AppState["connection"]): Running =>
  c === "ready" ? "yes" : c === "stopped" ? "no" : "unsure";

/** How long the service has run, or `unknown` when the daemon does not say when it started. */
function uptimeOf(startedAt: string | undefined, now: number): string {
  const at = startedAt ? Date.parse(startedAt) : Number.NaN;
  return Number.isNaN(at) ? "unknown" : uptimeText(now - at);
}

export function ServiceScreen({ store, deps, onBack, restart, onBusy }: ServiceProps) {
  const k = useKit();
  const room = useRoom();
  const state = useStoreState(store);
  const [auto] = useState(() => !!restart && runningOf(store.getState().connection) !== "no");
  const [phase, setPhase] = useState<Phase>(
    auto ? { at: "working", act: "restart" } : { at: "view" },
  );
  const [login, setLogin] = useState<boolean | undefined>();
  const [, tick] = useState(0);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  // The uptime moves on while the screen is open.
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const readLogin = (): void => {
    deps.loginStart().then(
      (v) => {
        if (live.current) setLogin(v);
      },
      () => undefined,
    );
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads once, when the screen opens
  useEffect(readLogin, []);

  const running = runningOf(state.connection);
  const { actions } = store;

  const run = (act: Act): void => {
    setPhase({ at: "working", act });
    void (async () => {
      try {
        if (act === "start") {
          await deps.startService();
        } else {
          // Let go of the service first, so the app does not start it again while it is down.
          await actions.pauseService();
          try {
            await (act === "stop" ? deps.stopService() : deps.restartService());
          } catch (e) {
            // It may still be running: connect to it again, and tell what went wrong.
            await actions.resumeService().catch(() => undefined);
            throw e;
          }
        }
        if (act !== "stop") await actions.resumeService();
        if (!live.current) return;
        readLogin();
        setPhase({ at: "view", note: DONE[act] });
      } catch (e) {
        if (!live.current) return;
        readLogin();
        setPhase({ at: "failed", act, reason: reasonOf(e, "Something went wrong.") });
      }
    })();
  };

  const started = useRef(false);
  useEffect(() => {
    if (!auto || started.current) return;
    started.current = true;
    run("restart");
  });

  const busy = phase.at === "working";
  useEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);

  useKeys((input, key) => {
    if (phase.at === "working") return;
    if (phase.at === "confirm") {
      if (input === "y") run("stop");
      else if (key.escape || input === "n") setPhase({ at: "view" });
      return;
    }
    if (phase.at === "failed") {
      if (key.return) run(phase.act);
      else if (key.escape) setPhase({ at: "view" });
      return;
    }
    if (key.escape) onBack();
    else if (input === "r" && running !== "no") run("restart");
    else if (input === "s" && running !== "no") setPhase({ at: "confirm" });
    else if ((key.return || input === "s") && running === "no") run("start");
  });

  const w = room.width;

  if (phase.at === "working") {
    return (
      <Box flexDirection="column" width={w}>
        <Spinner label={WORKING[phase.act]} />
      </Box>
    );
  }

  if (phase.at === "confirm") {
    return (
      <Box flexDirection="column" width={w}>
        <Lede>Stop Conveno?</Lede>
        <Quiet>
          Your AI tools can't reach each other until Conveno starts again. Your tools themselves
          keep running. It stays stopped until you start it or log in again.
        </Quiet>
        <Keys
          keys={[
            { k: "y", label: "stop it", run: () => run("stop") },
            { k: "esc", label: "keep it running", run: () => setPhase({ at: "view" }) },
          ]}
          width={w}
        />
      </Box>
    );
  }

  if (phase.at === "failed") {
    return (
      <Box flexDirection="column" width={w}>
        <Lede>{FAILED[phase.act]}</Lede>
        <Text wrap="wrap" {...tint(k.c.error)}>
          {wrapWords(phase.reason, w)}
        </Text>
        <Keys
          keys={[
            { k: "enter", label: "try again", run: () => run(phase.act) },
            { k: "esc", label: "back", run: () => setPhase({ at: "view" }) },
          ]}
          width={w}
        />
      </Box>
    );
  }

  const now = store.now?.() ?? Date.now();
  const rows: [string, string][] = [
    ...(running === "yes"
      ? ([
          ["Version", state.service?.version ?? "unknown"],
          ["Running for", uptimeOf(state.service?.startedAt, now)],
        ] as [string, string][])
      : []),
    ["Starts at login", login === undefined ? "checking…" : login ? "yes" : "no"],
  ];
  const labelW = Math.max(...rows.map(([l]) => l.length)) + 2;
  const lede =
    running === "yes"
      ? "Conveno is running."
      : running === "no"
        ? "Conveno is stopped."
        : "Conveno is not answering.";
  const keys =
    running === "no"
      ? [{ k: "enter", label: "start", run: () => run("start") }]
      : [
          { k: "r", label: "restart", run: () => run("restart") },
          { k: "s", label: "stop", run: () => setPhase({ at: "confirm" }) },
        ];
  return (
    <Box flexDirection="column" width={w}>
      <Lede>{lede}</Lede>
      {running === "no" ? (
        <Quiet>Your AI tools can't reach each other until it starts.</Quiet>
      ) : null}
      {phase.note ? <Quiet>{phase.note}</Quiet> : null}
      <Box flexDirection="column" marginTop={1}>
        {rows.map(([label, value]) => (
          <Text key={label} wrap="truncate" {...k.ink}>
            {cutCells(`${label.padEnd(labelW)}${value}`, w, k.ascii)}
          </Text>
        ))}
      </Box>
      <Keys keys={[...keys, { k: "esc", label: "back", run: onBack }]} width={w} />
    </Box>
  );
}
