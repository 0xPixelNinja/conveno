/**
 * Other computers: yours that are linked, adding one or joining one with a pairing code,
 * renaming this one, removing one, and fixing a list that does not match. Two clear actions: "Add a computer" (this one invites) and "Join with a code"
 * (this one is the new computer and joins).
 */
import { ConvenoError } from "@conveno/core";
import type { IpcResult } from "@conveno/protocol";
import { Box, Text } from "ink";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { AppState, Store } from "../contract.js";
import {
  atLeast,
  Buttons,
  cellWidth,
  DialogConfirm,
  DialogPrompt,
  DialogSelect,
  type KeyHint,
  Panel,
  Spinner,
  TitledBox,
  useDialog,
  useKeys,
  useViewport,
  wrapRows,
  wrapWords,
} from "../kit/index.js";
import { strong, useKit } from "../kit/util.js";
import { canStartTrial, planText, proEnded, useAccountRefresh } from "./account.js";
import type { HomeDeps } from "./deps.js";
import { useStoreState } from "./hooks.js";
import { Keys, Lede, PickList, Quiet, useRoom } from "./parts.js";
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

/** True when the sign-in prompt shows instead of the list: not signed in. */
export function needsSignIn(state: AppState): boolean {
  const relay = state.relay?.state;
  return (
    state.connection === "ready" &&
    ((state.account ? !state.account.signedIn : false) || relay === "logged_out")
  );
}

type Phase =
  | { k: "idle" }
  | { k: "signing-in" }
  | { k: "waiting"; since: number; notice?: string }
  | { k: "confirm"; words: string[]; expiresAt: number }
  | { k: "finishing" }
  | { k: "done" }
  | { k: "failed"; error: string };

const MAX_TIMER = 2_147_483_647;
/** The one wording of what the service can see. Short enough for a 60-column window. */
const PRIVACY_LINE = "We only see names and message sizes, never content.";
const CONFLICT_LINE = "Your computers' lists don't match, so linking is paused. Press f to fix it.";
const EXPIRED = "Time ran out. Start again on both computers.";
const STOPPED = "Linking stopped. Start again on both computers.";
const BOTH = "Do this on both computers at the same time. It takes about a minute.";

/** A computer's name: 1 to 64 characters, no control characters. Returns the reason when wrong. */
export function nameProblem(text: string, current: string): string | undefined {
  const name = text.trim();
  if (name === "") return "Type a name for this computer.";
  if ([...name].length > 64) return "Keep it to 64 characters or fewer.";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  if (/[\u0000-\u001f\u007f]/.test(name)) return "Use letters, numbers and spaces only.";
  if (name === current) return "That is already its name.";
  return undefined;
}

/** The list code shown on a computer: the first 16 characters of the list's head, in fours. */
export function listCode(head: string): string {
  return (head.slice(0, 16).match(/.{1,4}/g) ?? []).join(" ");
}

/**
 * What the person typed as a list code against the relay's list: at least 16 characters of its
 * head. Returns the full head to send, or the reason it does not fit.
 */
export function matchListCode(
  typed: string,
  relayHead: string | undefined,
): { head: string } | { error: string } {
  const t = typed.replace(/\s+/g, "").toLowerCase();
  if (!/^[0-9a-f]*$/.test(t))
    return { error: "A list code has only the numbers 0 to 9 and letters a to f." };
  if (relayHead) {
    if (t.length < 16) return { error: "Type all 16 characters of the code, spaces are fine." };
    if (!relayHead.startsWith(t))
      return { error: "That is not the other list. Check the code on the computer you trust." };
    return { head: relayHead };
  }
  if (t.length !== 64) return { error: "Type the full code, all 64 characters." };
  return { head: t };
}

type Role = "invite" | "join";
const TITLE: Record<Role, string> = { invite: "Add a computer", join: "Join with a code" };

const REMOVED_NOTE =
  "This computer was removed from your linked computers. Press f to start over, then link it again.";
const CONFLICT_NOTE = "Your computers' lists don't match, so linking is paused. Press f to fix it.";
const LIMIT_NOTE = "Free links 2 computers. Pro links up to 64.";
const LINKED_NOTE = "This computer is already linked. Choose Add a computer to add another one.";
const NAME_LOCKED_NOTE =
  "Its name can't change while it's linked. To rename it, remove it on another computer, start over here, rename it, then link again.";

/**
 * Why something failed, in words for this screen: the person is already on Other computers, so
 * the fix is a key here, not "open Other computers".
 */
function hereText(e: unknown, fallback?: string): string {
  if (e instanceof ConvenoError) {
    switch (e.reason) {
      case "device_removed":
        return REMOVED_NOTE;
      case "list_conflict":
        return CONFLICT_NOTE;
      case "already_paired":
        return LINKED_NOTE;
      case "name_locked":
        return NAME_LOCKED_NOTE;
      case "signed_out":
        return "Sign in again on this computer first.";
      case "device_limit":
        return LIMIT_NOTE;
      case "device_not_in_list":
        return "This computer isn't in that list, so it can't use it. Choose Start over on this computer instead.";
      case "list_reset":
        return "That list was cleared. Choose Start over on this computer instead.";
    }
  }
  return reasonOf(e, fallback);
}

/** Step one of linking: the code this computer shows, to type on the other one. */
function CodeToType({ words }: { words: string[] }) {
  const k = useKit();
  const room = useRoom();
  const code = words.join(" ");
  return (
    <>
      <Text {...k.ink}>{wrapWords("1. On the other computer, type this code:", room.width)}</Text>
      <Panel width={cellWidth(code) + 4} accent>
        <Text {...strong(k)} {...k.ink}>
          {code}
        </Text>
      </Panel>
    </>
  );
}

/** Over the box for the other computer's code. In a short window only the two steps show. */
function PromptHead({ words }: { words: string[] }) {
  const k = useKit();
  const room = useRoom();
  const rows = (t: string): number => wrapRows(t, room.width).length;
  const step2 = "2. Type the code the other computer shows:";
  // The steps, the code's box (3), the text box, a two-row error, the buttons and a blank row.
  const least = rows("1. On the other computer, type this code:") + 3 + rows(step2) + 5;
  const roomy = least + rows(BOTH) + 2 <= room.height;
  return (
    <Box flexDirection="column">
      {roomy ? (
        <>
          <Quiet>{BOTH}</Quiet>
          <Text> </Text>
        </>
      ) : null}
      <CodeToType words={words} />
      {roomy ? <Text> </Text> : null}
      <Text {...k.ink}>{wrapWords(step2, room.width)}</Text>
    </Box>
  );
}

export interface ComputersProps {
  store: Store;
  deps: HomeDeps;
  onBack(): void;
}

export function ComputersScreen({ store, deps, onBack }: ComputersProps) {
  const k = useKit();
  const room = useRoom();
  const boxed = atLeast(useViewport().breakpoint, "medium");
  const state = useStoreState(store);
  const dialog = useDialog();
  const { actions } = store;
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [focus, setFocus] = useState(0);
  const [note, setNote] = useState<{ text: string; ok: boolean; quiet?: boolean } | undefined>();
  const [pitchButton, setPitchButton] = useState("go");
  const [role, setRole] = useState<Role>("invite");
  const [actionButton, setActionButton] = useState("");
  const [trialOpened, setTrialOpened] = useState(false);
  // The last Add a computer was turned away because the plan links no more: offer the upgrade.
  const [limitHit, setLimitHit] = useState(false);
  const cancelled = useRef(false);
  const startCount = useRef(0);
  // The prompt for the other computer's words is open over this screen.
  const asking = useRef(false);

  const machines = machinesOf(state);
  const conflict = state.devices?.conflict;
  // Another computer removed this one: its list is stale, and it can only start over.
  const removed = state.relay?.state === "revoked";
  // In a signed list (members carry when they were added), and linked with another computer.
  const inList = machines.some((d) => d.self && d.addedAt !== undefined);
  const linked = inList && machines.length > 1;
  const pitch = needsSignIn(state);
  useAccountRefresh(store, limitHit && trialOpened);
  const at = Math.min(focus, Math.max(0, machines.length - 1));
  const pairing = phase.k === "waiting" || phase.k === "confirm" || phase.k === "finishing";

  const startPairing = async (as: Role): Promise<void> => {
    if (pairing) return;
    setRole(as);
    // The most specific reason first: removed, then a list conflict, then already linked.
    if (removed) return setNote({ text: REMOVED_NOTE, ok: false });
    // The conflict line is already on screen: the note only says what comes first.
    if (conflict) return setNote({ text: "Fix the lists first. Press f.", ok: false });
    if (as === "join" && linked) return setNote({ text: LINKED_NOTE, ok: false });
    if (!state.relay) {
      setNote({ text: "Linking computers isn't on for this one yet. Sign in first.", ok: false });
      return;
    }
    cancelled.current = false;
    setLimitHit(false);
    startCount.current = state.devices?.devices.length ?? 0;
    const since = Date.now();
    setNote(undefined);
    setPhase({ k: "waiting", since });
    try {
      const r = await actions.pair(as, (notice) => {
        if (cancelled.current) return;
        setPhase((p) => (p.k === "waiting" && p.notice !== notice ? { ...p, notice } : p));
      });
      if (cancelled.current) return;
      setPhase({
        k: "confirm",
        words: r.words,
        expiresAt: Date.parse(r.expiresAt) || since + 300_000,
      });
      askWords(r.words, as);
    } catch (e) {
      if (cancelled.current) return;
      const text = hereText(e, "Linking didn't start.");
      // A refusal before anything started belongs on the list, next to the key that fixes it.
      if (e instanceof ConvenoError && e.reason) {
        setPhase({ k: "idle" });
        setNote({ text, ok: false });
        if (e.reason === "device_limit") setLimitHit(true);
      } else setPhase({ k: "failed", error: text });
    }
  };

  // Stop at any step, and say only what is true: the daemon may refuse (the new list is being
  // stored), or the linking may have finished already.
  const stopPairing = async (): Promise<void> => {
    cancelled.current = true;
    try {
      const r = await actions.cancelPair();
      if (r === "linked") return setPhase({ k: "done" });
      setPhase({ k: "idle" });
      setNote({ text: STOPPED, ok: false, quiet: true });
    } catch (e) {
      cancelled.current = false;
      setNote({ text: reasonOf(e, "Couldn't stop linking. Try again."), ok: false });
    }
  };

  // The words go in a prompt over this screen. A wrong guess stays in it; esc stops pairing.
  const askWords = (words: string[], as: Role): void => {
    asking.current = true;
    dialog.push(
      <DialogPrompt
        head={<PromptHead words={words} />}
        placeholder="the code on the other computer"
        action="Link"
        clearOnError
        onSubmit={async (code) => {
          try {
            await actions.confirmPair(code);
          } catch (e) {
            return reasonOf(e, "That is not what the other computer shows.");
          }
          asking.current = false;
          setPhase({ k: "finishing" });
        }}
        onCancel={() => {
          if (!asking.current) return;
          asking.current = false;
          void stopPairing();
        }}
      />,
      { title: TITLE[as], size: "medium" },
    );
  };

  // While the codes are up and after our side is confirmed, follow the other side: it may stop,
  // or finish.
  useEffect(() => {
    if (phase.k !== "finishing" && phase.k !== "confirm") return;
    const id = setInterval(() => {
      void (async () => {
        const s = await actions.pairStatus().catch(() => undefined);
        if (cancelled.current || !s) return;
        if (s.state === "done") {
          if (asking.current) {
            asking.current = false;
            dialog.pop();
          }
          setPhase({ k: "done" });
        } else if (s.state === "failed") {
          // Close the prompt for the code, if open, without stopping again.
          if (asking.current) {
            asking.current = false;
            dialog.pop();
          }
          if (s.reason === "device_limit") {
            // Back to the list, where the note and the upgrade button are.
            setLimitHit(true);
            setNote({ text: s.error ?? LIMIT_NOTE, ok: false });
            setPhase({ k: "idle" });
            return;
          }
          setPhase({ k: "failed", error: s.error ?? "The other computer stopped linking." });
        }
      })();
    }, 500);
    return () => clearInterval(id);
  }, [phase.k, actions, dialog]);

  useEffect(() => {
    if (phase.k === "finishing" && (state.devices?.devices.length ?? 0) > startCount.current) {
      setPhase({ k: "done" });
    }
  }, [phase.k, state.devices]);

  // The words run out.
  useEffect(() => {
    if (phase.k !== "confirm") return;
    // Close the prompt for the words, if open, without stopping again.
    const expire = (): void => {
      if (asking.current) {
        asking.current = false;
        dialog.pop();
      }
      setPhase({ k: "failed", error: EXPIRED });
    };
    const left = phase.expiresAt - Date.now();
    if (left <= 0) return expire();
    // A timer cannot be longer than about 24 days.
    const id = setTimeout(expire, Math.min(left, MAX_TIMER));
    return () => clearTimeout(id);
  }, [phase, dialog]);

  const remove = async (device: Device): Promise<void> => {
    try {
      await actions.revokeDevice(device.deviceId);
      setNote({ text: `Removed ${device.name}.`, ok: true });
    } catch (e) {
      setNote({ text: reasonOf(e), ok: false });
    }
  };

  const removeAt = (): void => {
    const d = machines[at];
    if (!d) return;
    if (d.self) setNote({ text: "That's this computer. Remove it from another one.", ok: false });
    else
      dialog.push(
        <DialogConfirm
          message={`Remove ${d.name}?`}
          detail="It will stop seeing your sessions and can't send messages to them."
          yes="Remove it"
          no="Keep it"
          defaultNo
          onYes={() => void remove(d)}
        />,
        { title: "Remove a computer", size: "small" },
      );
  };

  const renameThis = (): void => {
    const d = machines[at];
    if (!d) return;
    // The name is part of the signed list, which has no rename: once linked it is fixed, on
    // every computer in the list.
    if (!d.self) {
      setNote({
        text: `${d.name} is linked, so its name can't change. To rename it, remove it here, start over on it, rename it there, then link it again.`,
        ok: false,
      });
      return;
    }
    if (inList) {
      setNote({ text: NAME_LOCKED_NOTE, ok: false });
      return;
    }
    dialog.push(
      <DialogPrompt
        detail="Your other computers see this name once you link them. It can't change after that."
        placeholder="a name for this computer"
        initial={d.name}
        action="Rename"
        onSubmit={async (text) => {
          const bad = nameProblem(text, d.name);
          if (bad) return bad;
          try {
            const saved = await actions.renameDevice(text.trim());
            setNote({ text: `This computer is now called ${saved}.`, ok: true });
          } catch (e) {
            return hereText(e, "Couldn't rename it. Try again.");
          }
          return undefined;
        }}
      />,
      { title: "Rename this computer", size: "medium" },
    );
  };

  const showListCode = (): void => {
    const head = state.devices?.list?.head;
    if (!head) {
      setNote({ text: "This computer has no list yet. Link a computer first.", ok: false });
      return;
    }
    dialog.push(
      <DialogConfirm
        message={`This computer's list code: ${listCode(head)}`}
        detail="If another computer says its lists don't match, type this code there to use this list."
        yes="Close"
        no="Back"
        onYes={() => undefined}
      />,
      { title: "List code", size: "medium" },
    );
  };

  const forget = (): void => {
    dialog.push(
      <DialogConfirm
        message={removed ? "Start over on this computer?" : "Forget this computer's list?"}
        detail={
          removed
            ? "It becomes a new computer that you can link again. You may need to sign in again first. Your other computers aren't changed."
            : "This computer leaves your linked computers and has to be linked again. Your other computers aren't changed."
        }
        yes={removed ? "Start over" : "Forget it"}
        no="Keep it"
        defaultNo
        onYes={() => {
          void (async () => {
            try {
              const r = await actions.resetDeviceList();
              setActionButton("join");
              setNote({
                text: r.newIdentity
                  ? "Done. This is a new computer now. Sign in again if asked, then choose Join with a code here, and Add a computer on one you trust."
                  : "Done. This computer forgot the list. Choose Join with a code here, and Add a computer on one you trust.",
                ok: true,
              });
            } catch (e) {
              setNote({ text: hereText(e, "Couldn't start over. Try again."), ok: false });
            }
          })();
        }}
      />,
      { title: "Start over on this computer", size: "small" },
    );
  };

  const chooseOtherList = (): void => {
    const relayHead = conflict?.relay?.head;
    // The relay holds no list (the computers were reset): there is nothing to use.
    if (conflict && !conflict.relay) {
      setNote({
        text: "That list was cleared. Choose Start over on this computer instead.",
        ok: false,
      });
      return;
    }
    dialog.push(
      <DialogPrompt
        detail={
          "On a computer you trust that shows no warning, open Other computers and press i. Type the list code it shows. Only do this if you recognize every computer in that list."
        }
        placeholder="the list code from that computer"
        action="Use that list"
        onSubmit={async (text) => {
          const m = matchListCode(text, relayHead);
          if ("error" in m) return m.error;
          try {
            const r = await actions.acceptDeviceList(m.head);
            if (r.member) {
              setNote({
                text: "Done. Your lists match again. Remove any computer you don't know.",
                ok: true,
              });
            } else {
              setActionButton("join");
              setNote({
                text: "Done, but this computer isn't in that list. Choose Join with a code to link it again.",
                ok: true,
              });
            }
          } catch (e) {
            return hereText(e, "Couldn't use that list. Try again.");
          }
          return undefined;
        }}
      />,
      { title: "Use the other list", size: "medium" },
    );
  };

  const fixConflict = (): void => {
    if (removed) {
      forget();
      return;
    }
    if (!conflict) return;
    const why =
      conflict.kind === "split_view"
        ? `${conflict.peer?.name ?? "Another computer"} has a different list than this one, so Conveno can't tell which is right.`
        : "The list on the internet has changes this computer can't follow, for example after your computers were reset.";
    dialog.push(
      <DialogConfirm
        message="Your computers' lists don't match."
        detail={`${why} Linking stays paused until you fix it.\nUse the other list keeps your links. Start over forgets the list on this computer, and you link it again.`}
        yes="See the choices"
        no="Not now"
        onYes={() =>
          dialog.push(
            <DialogSelect
              filter={false}
              items={[
                {
                  id: "use",
                  label: "Use the other list",
                  hint: "Keeps your links",
                },
                {
                  id: "reset",
                  label: "Start over on this computer",
                  hint: "Link this one again",
                },
                { id: "no", label: "Not now" },
              ]}
              onSelect={(id) => {
                if (id === "use") chooseOtherList();
                else if (id === "reset") forget();
              }}
            />,
            { title: "Fix the lists", size: "medium" },
          )
        }
      />,
      { title: "Fix the lists", size: "medium" },
    );
  };

  useKeys(
    (input, key) => {
      if (phase.k === "waiting" || phase.k === "finishing") {
        if (key.escape || input === "n") void stopPairing();
        return;
      }
      if (phase.k === "done" || phase.k === "failed") {
        if (key.return || key.escape) setPhase({ k: "idle" });
        return;
      }
      if (key.escape) return onBack();
      if (pitch) return;
      if (input === "a") void startPairing("invite");
      else if (input === "j") void startPairing("join");
      else if (input === "r") renameThis();
      else if (input === "f") fixConflict();
      else if (input === "i") showListCode();
      else if (input === "x") removeAt();
    },
    { isActive: phase.k !== "signing-in" },
  );

  const frame = (body: ReactNode, keys: KeyHint[]): ReactNode => (
    <Box flexDirection="column" width={room.width}>
      {body}
      <Keys keys={keys} width={room.width} />
    </Box>
  );
  const back: KeyHint = { k: "esc", label: "back", run: onBack };

  if (phase.k === "signing-in") {
    return (
      <SignIn
        deps={deps}
        onSignedIn={() => {
          setPhase({ k: "idle" });
          void actions.refreshAccount();
        }}
        onCancel={() => setPhase({ k: "idle" })}
      />
    );
  }

  if (pitch) {
    const choose = (id: string): void => {
      if (id === "back") onBack();
      else setPhase({ k: "signing-in" });
    };
    return frame(
      <>
        <Text wrap="wrap" {...k.ink}>
          {wrapWords("Link your other computers. Free links 2, Pro links up to 64.", room.width)}
        </Text>
        <Quiet>Sign in with the same account on each computer.</Quiet>
        <Quiet>{PRIVACY_LINE}</Quiet>
        <Box marginTop={1}>
          <Buttons
            items={[
              { id: "go", label: "Sign in" },
              { id: "back", label: "Back" },
            ]}
            value={pitchButton}
            onChange={setPitchButton}
            onSubmit={choose}
          />
        </Box>
      </>,
      [{ k: "enter", label: "choose", run: () => choose(pitchButton) }, back],
    );
  }

  if (pairing || phase.k === "done" || phase.k === "failed") {
    const stop: KeyHint = { k: "esc", label: "stop", run: () => void stopPairing() };
    const idle: KeyHint = { k: "enter", label: "back", run: () => setPhase({ k: "idle" }) };
    return frame(
      <>
        <Lede>{TITLE[role]}</Lede>
        <Text wrap="wrap" {...k.ink}>
          {wrapWords(
            role === "invite"
              ? "On the other computer, open Conveno, choose Other computers, then Join with a code.\nDon't choose Add a computer there."
              : "On the computer you are joining, open Conveno, choose Other computers, then Add a computer.",
            room.width,
          )}
        </Text>
        {pairing ? <Quiet>{BOTH}</Quiet> : null}
        <Text> </Text>
        {phase.k === "waiting" ? (
          <Spinner label={phase.notice ?? "Waiting for the other computer"} />
        ) : null}
        {phase.k === "confirm" ? <CodeToType words={phase.words} /> : null}
        {phase.k === "finishing" ? (
          <Spinner label="Waiting for the other computer to confirm" />
        ) : null}
        {phase.k === "done" ? (
          <Text wrap="wrap" color={k.c.ok}>
            {wrapWords("Linked. The two computers can see each other now.", room.width)}
          </Text>
        ) : null}
        {phase.k === "failed" ? (
          <Text wrap="wrap" color={k.c.error}>
            {wrapWords(phase.error, room.width)}
          </Text>
        ) : null}
        {note && pairing ? (
          <Text wrap="wrap" {...(note.quiet ? k.quiet : { color: note.ok ? k.c.ok : k.c.error })}>
            {wrapWords(note.text, room.width)}
          </Text>
        ) : null}
      </>,
      phase.k === "confirm" ? [stop] : phase.k === "done" || phase.k === "failed" ? [idle] : [stop],
    );
  }

  const a = state.account;
  const line = a?.signedIn
    ? `Signed in · ${planText(a)}${/pro/i.test(a.plan ?? "") ? "" : ", links 2 computers"}`
    : "Checking…";
  const rows = machines.map((d) => ({
    id: d.deviceId,
    label: d.self ? `${d.name} (this one)` : d.name,
    hint: `${d.self && machines.length === 1 ? "not linked yet" : d.online ? "online" : "offline"}${
      d.self ? "" : ` · ${d.sessions} ${d.sessions === 1 ? "session" : "sessions"}`
    }`,
  }));
  const inner = boxed ? room.width - 4 : room.width;
  // Lede line, blank, box border (2), conflict line, blank, the bottom part (3-4), key bar (2).
  // The rows under the list: the buttons, the privacy line, the key bar, and any warning (which
  // wraps when the room is narrow).
  const warnRows =
    (conflict ? wrapWords(CONFLICT_LINE, room.width).split("\n").length : 0) +
    (state.relay?.state === "upgrade_required" ? 1 : 0);
  const spare = room.height - (boxed ? 2 : 1) - 8 - warnRows;
  // With a warning showing and no row to spare, the privacy line gives up its row, so the dialog
  // keeps its bottom edge.
  const tight = spare < 1 && !note;
  const listH = Math.max(1, spare + (tight ? 1 : 0));
  // A computer that is not linked to any yet is most likely the new one: Join comes first.
  const actions2 = [
    { id: "add", label: "Add a computer" },
    { id: "join", label: "Join with a code" },
  ];
  const pro = /pro/i.test(state.account?.plan ?? "");
  const trial = canStartTrial(state.account);
  const upgradeLabel = trial
    ? "Start 14-day trial"
    : proEnded(state.account)
      ? "Subscribe"
      : "See plans";
  const upgradeItem = limitHit && !pro ? [{ id: "upgrade", label: upgradeLabel }] : [];
  const actionItems = removed
    ? [{ id: "reset", label: "Start over on this computer" }]
    : machines.length <= 1
      ? [...[...actions2].reverse(), ...upgradeItem]
      : [...actions2, ...upgradeItem];
  const actionNow = actionItems.some((i) => i.id === actionButton)
    ? actionButton
    : (actionItems[0]?.id ?? "add");
  const upgrade = (): void => {
    void (async () => {
      try {
        if (trial) {
          await actions.startTrial();
          setNote({ text: "Opened the trial page in your browser.", ok: true });
        } else {
          await actions.openAccountPage();
          setNote({ text: "Opened your account page in the browser.", ok: true });
        }
        setTrialOpened(true);
      } catch (e) {
        setNote({ text: reasonOf(e, "That did not work."), ok: false });
      }
    })();
  };
  const runAction = (id: string): void => {
    if (id === "upgrade") upgrade();
    else if (id === "reset") forget();
    else void startPairing(id === "join" ? "join" : "invite");
  };
  return frame(
    <>
      <Quiet>{line}</Quiet>
      <Box marginTop={1}>
        <TitledBox
          width={room.width}
          boxed={boxed}
          title="Your computers"
          {...(machines.length > 0 && !removed ? { label: String(machines.length) } : {})}
          focused
        >
          {removed ? (
            <Text wrap="wrap" color={k.c.error}>
              {wrapWords(
                "This computer was removed from your linked computers. Start over to link it again as a new computer.",
                inner,
              )}
            </Text>
          ) : machines.length === 0 ? (
            <Quiet>Only this computer so far. Add one, or join one that is already set up.</Quiet>
          ) : (
            <PickList
              rows={rows}
              selected={at}
              width={inner}
              height={Math.min(listH, rows.length)}
              onSelect={setFocus}
            />
          )}
        </TitledBox>
      </Box>
      <Box marginTop={1}>
        <Buttons
          items={actionItems}
          value={actionNow}
          onChange={setActionButton}
          onSubmit={runAction}
        />
      </Box>
      {state.relay?.state === "upgrade_required" ? (
        <Text wrap="wrap" color={k.c.error}>
          {wrapWords("Update Conveno to keep using your other computers.", room.width)}
        </Text>
      ) : null}
      {conflict ? (
        <Text wrap="wrap" color={k.c.error}>
          {wrapWords(CONFLICT_LINE, room.width)}
        </Text>
      ) : null}
      <Box flexDirection="column">
        {note ? (
          <Text wrap="wrap" {...(note.quiet ? k.quiet : { color: note.ok ? k.c.ok : k.c.error })}>
            {wrapWords(note.text, room.width)}
          </Text>
        ) : tight ? null : (
          <Quiet>{PRIVACY_LINE}</Quiet>
        )}
      </Box>
    </>,
    [
      { k: "↑↓", label: "move" },
      { k: "a", label: "add", run: () => void startPairing("invite") },
      { k: "j", label: "join", run: () => void startPairing("join") },
      { k: "r", label: "rename", run: renameThis },
      { k: "x", label: "remove", run: removeAt },
      ...(removed
        ? [{ k: "f", label: "start over", run: fixConflict }]
        : conflict
          ? [{ k: "f", label: "fix", run: fixConflict }]
          : []),
      back,
    ],
  );
}
