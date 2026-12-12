/** "Update Conveno": check if there is a newer one, install it, say how it went. */
import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import { isNewer } from "../../update.js";
import type { AppActions, AppState } from "../contract.js";
import { cutCells, Spinner, useKeys, WholeText, wrapWords } from "../kit/index.js";
import { tint, useKit } from "../kit/util.js";
import { Keys, Lede, Quiet, useRoom } from "./parts.js";
import { reasonOf } from "./util.js";

export interface UpdateScreenProps {
  actions: Pick<AppActions, "checkUpdate" | "installUpdate">;
  /** What home knows: a newer version, or nothing. */
  update: AppState["update"];
  onBack(): void;
}

type Phase =
  | { at: "checking" }
  | { at: "current"; version: string }
  | { at: "offline" }
  | { at: "working"; latest: string }
  | { at: "done"; latest: string; note?: string }
  | { at: "failed"; latest: string; reason: string; command: string }
  | { at: "manual"; latest: string; command: string };

export function UpdateScreen({ actions, update, onBack }: UpdateScreenProps) {
  const k = useKit();
  const room = useRoom();
  const live = useRef(true);
  const started = useRef(false);
  const [line, setLine] = useState("");
  const [phase, setPhase] = useState<Phase>(
    update?.installed
      ? { at: "done", latest: update.latest }
      : update
        ? { at: "working", latest: update.latest }
        : { at: "checking" },
  );
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  const install = (latest: string): void => {
    setLine("");
    setPhase({ at: "working", latest });
    actions
      .installUpdate(latest, (l) => {
        if (live.current) setLine(l);
      })
      .then(
        (out) => {
          if (!live.current) return;
          if (out.kind === "done") {
            setPhase({ at: "done", latest, ...(out.note ? { note: out.note } : {}) });
          } else if (out.kind === "manual")
            setPhase({ at: "manual", latest, command: out.command });
          else setPhase({ at: "failed", latest, reason: out.reason, command: out.command });
        },
        (e: unknown) => {
          if (live.current) {
            setPhase({
              at: "failed",
              latest,
              reason: reasonOf(e, "That did not work."),
              command: "",
            });
          }
        },
      );
  };

  // Opened with an update known: start at once. Opened without: ask npm first.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the screen opens
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (update?.installed) return;
    if (update) return install(update.latest);
    void actions.checkUpdate().then((r) => {
      if (!live.current) return;
      if (!r.latest) setPhase({ at: "offline" });
      else if (!isNewer(r.latest, r.current)) {
        setPhase({ at: "current", version: r.current });
      } else install(r.latest);
    });
  }, []);

  const busy = phase.at === "working";
  useKeys((_input, key) => {
    if (busy) return;
    if (key.escape || key.return) {
      if (key.return && phase.at === "failed") install(phase.latest);
      else onBack();
    }
  });

  const w = room.width;
  const esc = { k: "esc", label: "close", run: onBack };

  if (phase.at === "checking") {
    return (
      <Box flexDirection="column" width={w}>
        <Spinner label="Checking for a newer Conveno…" />
        <Keys keys={[esc]} width={w} />
      </Box>
    );
  }
  if (phase.at === "working") {
    return (
      <Box flexDirection="column" width={w}>
        <Spinner label={`Updating Conveno to ${phase.latest}…`} />
        <Quiet>This can take a minute.</Quiet>
        {line ? (
          <Text wrap="truncate" {...k.quiet}>
            {cutCells(line, w, k.ascii)}
          </Text>
        ) : null}
      </Box>
    );
  }
  if (phase.at === "done") {
    return (
      <Box flexDirection="column" width={w}>
        <Lede>{`Conveno ${phase.latest} is installed.`}</Lede>
        {phase.note ? (
          <Text wrap="wrap" {...tint(k.c.error)}>
            {phase.note}
          </Text>
        ) : null}
        <Quiet>Close Conveno and open it again to use it. Your AI tools keep running.</Quiet>
        <Keys keys={[{ k: "enter", label: "ok", run: onBack }]} width={w} />
      </Box>
    );
  }
  if (phase.at === "current") {
    return (
      <Box flexDirection="column" width={w}>
        <Lede>Conveno is up to date.</Lede>
        <Quiet>{`You have ${phase.version}, the newest one.`}</Quiet>
        <Keys keys={[{ k: "enter", label: "ok", run: onBack }]} width={w} />
      </Box>
    );
  }
  if (phase.at === "offline") {
    return (
      <Box flexDirection="column" width={w}>
        <Lede>Couldn't check for updates.</Lede>
        <Quiet>Check your internet connection and try again.</Quiet>
        <Keys keys={[{ k: "enter", label: "ok", run: onBack }]} width={w} />
      </Box>
    );
  }
  if (phase.at === "manual") {
    return (
      <Box flexDirection="column" width={w}>
        <Lede>{`Conveno ${phase.latest} is out.`}</Lede>
        <Quiet>
          Conveno can't tell how it was installed. Run this in a terminal, then open Conveno again:
        </Quiet>
        <Box marginTop={1}>
          <WholeText text={phase.command} width={w} {...tint(k.c.entry)} />
        </Box>
        <Keys keys={[{ k: "enter", label: "ok", run: onBack }]} width={w} />
      </Box>
    );
  }
  return (
    <Box flexDirection="column" width={w}>
      <Lede>{`Couldn't update Conveno to ${phase.latest}.`}</Lede>
      <Text wrap="wrap" {...tint(k.c.error)}>
        {wrapWords(phase.reason, w)}
      </Text>
      {phase.command ? (
        <>
          <Quiet>You can also run this in a terminal:</Quiet>
          <WholeText text={phase.command} width={w} {...tint(k.c.entry)} />
        </>
      ) : null}
      <Keys
        keys={[{ k: "enter", label: "try again", run: () => install(phase.latest) }, esc]}
        width={w}
      />
    </Box>
  );
}
