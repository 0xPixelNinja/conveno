/**
 * Other computers: yours that are linked, adding one (the new computer asks, you say yes here),
 * linking this one, web approval, renaming this one, removing one, and fixing a list that does
 * not match.
 */
import { ConvenoError } from "@conveno/core";
import type { IpcResult, LinkRequest } from "@conveno/protocol";
import { Box, Text } from "ink";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { AppState, Store } from "../contract.js";
import {
  atLeast,
  Buttons,
  DialogConfirm,
  DialogPrompt,
  DialogSelect,
  type KeyHint,
  Spinner,
  TitledBox,
  useDialog,
  useDialogEntry,
  useDialogRoom,
  useKeys,
  useViewport,
  wrapWords,
} from "../kit/index.js";
import { useKit } from "../kit/util.js";
import {
  compareText,
  LINK_TEXT,
  type LinkView,
  linkEnd,
  linkedText,
  linkStartText,
  waitingPeerText,
  webText,
} from "../pair.js";
import { canStartTrial, planText, proEnded, useAccountRefresh } from "./account.js";
import type { HomeDeps } from "./deps.js";
import { useStoreState } from "./hooks.js";
import { confirmRemove, NumberBox, openRequestDialog } from "./link-dialog.js";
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
  | { k: "link"; since: number; view?: LinkView; quiet: boolean }
  | { k: "web"; step: "waiting" | "confirm"; url?: string; ticket?: string };

/** The one wording of what the service can see. Short enough for a 60-column window. */
const PRIVACY_LINE = "We only see names and message sizes, never content.";
const CONFLICT_LINE = "Your computers' lists don't match, so linking is paused. Press f to fix it.";
const WEB_ON_LINE = "Web approval is on.";
/** After this long with no answer, the waiting screen says what to do. */
const QUIET_MS = 20_000;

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

const REMOVED_NOTE =
  "This computer was removed from your linked computers. Press f to start over, then link it again.";
const CONFLICT_NOTE = "Your computers' lists don't match, so linking is paused. Press f to fix it.";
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
        return LINK_TEXT.limit;
      case "device_not_in_list":
        return "This computer isn't in that list, so it can't use it. Choose Start over on this computer instead.";
      case "list_reset":
        return "That list was cleared. Choose Start over on this computer instead.";
    }
  }
  return reasonOf(e, fallback);
}

export interface ComputersProps {
  store: Store;
  deps: HomeDeps;
  onBack(): void;
}

/** Add a computer, on a linked one: nothing starts here, the new computer does the asking. */
function AddHint() {
  const k = useKit();
  const entry = useDialogEntry();
  const room = useDialogRoom();
  return (
    <Box flexDirection="column" width={room.width}>
      {[
        "1. Install Conveno on the new computer.",
        "2. Sign in with the same account.",
        "3. Say yes here when this computer asks.",
      ].map((line) => (
        <Text key={line} wrap="wrap" {...k.ink}>
          {wrapWords(line, room.width)}
        </Text>
      ))}
      <Box marginTop={1}>
        <Buttons
          items={[{ id: "ok", label: "OK" }]}
          value="ok"
          onChange={() => undefined}
          onSubmit={() => entry.close()}
        />
      </Box>
    </Box>
  );
}

const ACTIVE: LinkRequest["state"][] = ["new", "checking", "confirm", "waiting_peer"];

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
  const [actionButton, setActionButton] = useState("");
  const [linkButton, setLinkButton] = useState("");
  const [trialOpened, setTrialOpened] = useState(false);
  // The last link was turned away because the plan links no more: offer the upgrade.
  const [limitHit, setLimitHit] = useState(false);
  const stopped = useRef(false);

  const machines = machinesOf(state);
  const conflict = state.devices?.conflict;
  // Another computer removed this one: its list is stale, and it can only start over.
  const removed = state.relay?.state === "revoked";
  // In a signed list (members carry when they were added). A computer that is not is the new one.
  const inList = machines.some((d) => d.self && d.addedAt !== undefined);
  const approvers = state.devices?.approvers ?? [];
  const webOn = approvers.length > 0;
  const requests = state.requests.filter((r) => ACTIVE.includes(r.state));
  const pitch = needsSignIn(state);
  useAccountRefresh(store, limitHit && trialOpened);
  const rowCount = machines.length + (inList ? requests.length : 0);
  const at = Math.min(focus, Math.max(0, rowCount - 1));
  const linking = phase.k === "link";
  const linkState = phase.k === "link" ? phase.view?.status.state : undefined;
  const linkOver = linkState === "done" || linkState === "failed";

  // The screen goes away mid-link: stop following it.
  useEffect(
    () => () => {
      actions.stopLink();
    },
    [actions],
  );

  const startLinking = async (): Promise<void> => {
    if (linking && !linkOver) return;
    // The most specific reason first: removed, then a list conflict.
    if (removed) return setNote({ text: REMOVED_NOTE, ok: false });
    if (conflict) return setNote({ text: "Fix the lists first. Press f.", ok: false });
    if (!state.relay) {
      setNote({ text: "Linking computers isn't on for this one yet. Sign in first.", ok: false });
      return;
    }
    stopped.current = false;
    setLimitHit(false);
    setNote(undefined);
    setLinkButton("");
    setPhase({ k: "link", since: Date.now(), quiet: false });
    try {
      await actions.startLink((view) => {
        if (stopped.current) return;
        setPhase((p) => (p.k === "link" ? { ...p, view } : p));
        const end = view.status.state === "failed" ? linkEnd(view) : undefined;
        if (end?.limit) {
          setLimitHit(true);
          setNote({ text: end.text, ok: false });
          setPhase({ k: "idle" });
        }
      });
    } catch (e) {
      if (stopped.current) return;
      const known = linkStartText(e);
      setPhase({ k: "idle" });
      setNote({ text: known?.text ?? hereText(e, "Linking didn't start."), ok: false });
      if (known?.limit) setLimitHit(true);
    }
  };

  // No on the number, or cancel at any step. The daemon may refuse (the new list is being
  // stored), so say only what it said.
  const answerLink = async (accept: boolean): Promise<void> => {
    try {
      await actions.answerLink(accept);
    } catch (e) {
      setNote({ text: reasonOf(e, "That did not work. Try again."), ok: false });
    }
  };

  // Nothing answered for a while: say what to do.
  useEffect(() => {
    if (phase.k !== "link" || phase.quiet) return;
    if (phase.view && phase.view.status.state !== "waiting") return;
    const t = setTimeout(
      () => setPhase((p) => (p.k === "link" ? { ...p, quiet: true } : p)),
      QUIET_MS,
    );
    return () => clearTimeout(t);
  }, [phase]);

  /* ---------- web approval ---------- */

  const webStep = phase.k === "web" ? phase.step : undefined;
  useEffect(() => {
    if (webStep !== "waiting") return;
    let live = true;
    const poll = (): void => {
      void actions.webApproval("status").then(
        (r) => {
          if (!live) return;
          if (r.state === "confirm") {
            setPhase({ k: "web", step: "confirm", ...(r.ticket ? { ticket: r.ticket } : {}) });
          } else if (r.state === "on") {
            setPhase({ k: "idle" });
            setNote({ text: WEB_ON_LINE, ok: true });
          }
        },
        () => undefined,
      );
    };
    poll();
    const id = setInterval(poll, 1000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [webStep, actions]);

  const startWeb = (): void => {
    void (async () => {
      try {
        const r = await actions.webApproval("start");
        setPhase({ k: "web", step: "waiting", ...(r.url ? { url: r.url } : {}) });
      } catch (e) {
        setNote({ text: hereText(e, "Couldn't start web approval. Try again."), ok: false });
      }
    })();
  };
  const addPasskey = (): void => {
    void (async () => {
      try {
        await actions.webApproval("add", phase.k === "web" ? phase.ticket : undefined);
        setPhase({ k: "idle" });
        setNote({ text: WEB_ON_LINE, ok: true });
      } catch (e) {
        setPhase({ k: "idle" });
        setNote({ text: hereText(e, "Couldn't add the passkey. Try again."), ok: false });
      }
    })();
  };
  const turnOffWeb = (): void => {
    void (async () => {
      try {
        for (const a of approvers) await actions.webApproval("remove", a.approverId);
        setNote({ text: "Web approval is off.", ok: true });
      } catch (e) {
        setNote({ text: hereText(e, "Couldn't turn it off. Try again."), ok: false });
      }
    })();
  };
  const openWeb = (): void => {
    if (removed || conflict) {
      setNote({ text: removed ? REMOVED_NOTE : "Fix the lists first. Press f.", ok: false });
      return;
    }
    if (webOn) {
      dialog.push(
        <DialogConfirm
          message="Web approval is on."
          yes="Turn it off"
          no="Not now"
          defaultNo
          onYes={turnOffWeb}
        />,
        { title: "Web approval", size: "medium" },
      );
      return;
    }
    dialog.push(
      <DialogConfirm
        message="Link a new computer from conveno.dev with a passkey."
        detail="This is less secure than saying yes on a computer."
        yes="Set it up"
        no="Not now"
        defaultNo
        onYes={startWeb}
      />,
      { title: "Web approval", size: "medium" },
    );
  };

  /* ---------- computers ---------- */

  const addHint = (): void => {
    if (removed || conflict) {
      setNote({ text: removed ? REMOVED_NOTE : "Fix the lists first. Press f.", ok: false });
      return;
    }
    dialog.push(<AddHint />, { title: "Add a computer", size: "medium" });
  };

  const checkRequest = (): void => {
    const r = requests[at - machines.length];
    if (r) openRequestDialog(dialog, store, r.requestId);
  };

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
    else confirmRemove(dialog, d.name, () => void remove(d));
  };

  const renameThis = (): void => {
    const d = machines[at];
    if (!d) return;
    if (!d.self) {
      setNote({
        text: `${d.name} renames itself. Open Conveno on it and press r.`,
        ok: false,
      });
      return;
    }
    dialog.push(
      <DialogPrompt
        detail={
          inList
            ? "Your other computers will show the new name."
            : "Your other computers see this name once you link them."
        }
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
              setActionButton("link");
              setNote({
                text: r.newIdentity
                  ? "Done. This is a new computer now. Sign in again if asked, then choose Link this computer here."
                  : "Done. This computer forgot the list. Choose Link this computer here.",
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
              setActionButton("link");
              setNote({
                text: "Done, but this computer isn't in that list. Choose Link this computer to link it again.",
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
      if (phase.k === "link") {
        if (!key.escape) return;
        if (linkOver) setPhase({ k: "idle" });
        else void answerLink(false);
        return;
      }
      if (phase.k === "web") {
        if (key.escape) setPhase({ k: "idle" });
        return;
      }
      if (key.escape) return onBack();
      if (pitch) return;
      if (inList) {
        if (input === "a") addHint();
        else if (input === "w") openWeb();
        else if (input === "x") removeAt();
        else if (input === "c") checkRequest();
      } else if (input === "l") void startLinking();
      if (input === "r") renameThis();
      else if (input === "f") fixConflict();
      else if (input === "i") showListCode();
    },
    { isActive: phase.k !== "signing-in" },
  );

  const frame = (body: ReactNode, keys: KeyHint[]): ReactNode => (
    <Box flexDirection="column" width={room.width}>
      {body}
      {note && (phase.k === "link" || phase.k === "web") ? (
        <Text wrap="wrap" color={note.ok ? k.c.ok : k.c.error}>
          {wrapWords(note.text, room.width)}
        </Text>
      ) : null}
      <Keys keys={keys} width={room.width} />
    </Box>
  );
  const back: KeyHint = { k: "esc", label: "back", run: onBack };
  const text = (t: string, quiet = false): ReactNode => (
    <Text wrap="wrap" {...(quiet ? k.quiet : k.ink)}>
      {wrapWords(t, room.width)}
    </Text>
  );
  const gap = <Text> </Text>;

  if (phase.k === "signing-in") {
    return (
      <SignIn
        deps={deps}
        onSignedIn={() => {
          setPhase({ k: "idle" });
          void actions.refreshAccount({ signedIn: true });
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

  if (phase.k === "web") {
    const cancel: KeyHint = { k: "esc", label: "cancel", run: () => setPhase({ k: "idle" }) };
    if (phase.step === "confirm") {
      return frame(
        <>
          <Lede>Add this passkey?</Lede>
          {gap}
          {text("It can then link a computer from the web.")}
          <Box marginTop={1}>
            <Buttons
              items={[
                { id: "add", label: "Add it" },
                { id: "cancel", label: "Cancel" },
              ]}
              value={linkButton || "cancel"}
              onChange={setLinkButton}
              onSubmit={(id) => (id === "add" ? addPasskey() : setPhase({ k: "idle" }))}
            />
          </Box>
        </>,
        [{ k: "enter", label: "choose" }, cancel],
      );
    }
    return frame(
      <>
        <Lede>Finish in your browser</Lede>
        {gap}
        {text("Make a passkey on the page that just opened.")}
        {phase.url ? (
          <>
            {gap}
            {text("Open this page:", true)}
            <Text wrap="wrap" {...k.ink}>
              {wrapWords(phase.url, room.width)}
            </Text>
          </>
        ) : null}
        {gap}
        <Spinner label="Waiting for the passkey" />
      </>,
      [cancel],
    );
  }

  if (phase.k === "link") {
    const s = phase.view?.status;
    const peer = s?.peer?.name ?? "Your other computer";
    const stop: KeyHint = { k: "esc", label: "cancel", run: () => void answerLink(false) };
    if (s?.state === "confirm" && s.sas) {
      return frame(
        <>
          <Lede>Check the number</Lede>
          {gap}
          {text(compareText(peer))}
          <Box marginTop={1}>
            <NumberBox sas={s.sas} />
          </Box>
          <Box marginTop={1}>
            <Buttons
              items={[
                { id: "yes", label: "Yes, same number" },
                { id: "no", label: "No" },
              ]}
              value={linkButton || "no"}
              onChange={setLinkButton}
              onSubmit={(id) => void answerLink(id === "yes")}
            />
          </Box>
        </>,
        [
          { k: "enter", label: "choose" },
          { ...stop, label: "no" },
        ],
      );
    }
    if (s?.state === "waiting_peer") {
      return frame(
        <>
          <Lede>Link this computer</Lede>
          {gap}
          <Spinner label={waitingPeerText(peer)} />
        </>,
        [{ ...stop, label: "stop" }],
      );
    }
    if (s?.state === "done") {
      const names = machines.filter((d) => !d.self).map((d) => d.name);
      const done = (): void => setPhase({ k: "idle" });
      return frame(
        <>
          <Lede>Linked</Lede>
          {gap}
          {text(linkedText(names.length > 0 ? names : s.peer ? [s.peer.name] : []))}
          {s.via === "web" ? (
            <>
              {gap}
              {text(LINK_TEXT.webLinked)}
            </>
          ) : null}
          <Box marginTop={1}>
            <Buttons
              items={[{ id: "done", label: "Done" }]}
              value="done"
              onChange={() => undefined}
              onSubmit={done}
            />
          </Box>
        </>,
        [{ k: "enter", label: "done", run: done }],
      );
    }
    if (s?.state === "failed") {
      const end = linkEnd(phase.view as LinkView);
      const again = (): void => void startLinking();
      const items = end.retry
        ? [
            { id: "again", label: "Try again" },
            { id: "back", label: "Back" },
          ]
        : [{ id: "back", label: "Back" }];
      return frame(
        <>
          <Lede>Link this computer</Lede>
          {gap}
          <Text wrap="wrap" color={k.c.error}>
            {wrapWords(end.text, room.width)}
          </Text>
          <Box marginTop={1}>
            <Buttons
              items={items}
              value={items.some((i) => i.id === linkButton) ? linkButton : "back"}
              onChange={setLinkButton}
              onSubmit={(id) => (id === "again" ? again() : setPhase({ k: "idle" }))}
            />
          </Box>
        </>,
        [
          { k: "enter", label: "choose" },
          { k: "esc", label: "back", run: () => setPhase({ k: "idle" }) },
        ],
      );
    }
    // Asking: N1.
    const none = s?.online === 0;
    return frame(
      <>
        <Lede>Link this computer</Lede>
        {gap}
        {none ? (
          <>
            {text(LINK_TEXT.none)}
            {gap}
            {text(s?.web ? webText(s.webCode) : LINK_TEXT.reachNone)}
          </>
        ) : (
          <>
            {text(LINK_TEXT.asking)}
            {s?.web ? (
              <>
                {gap}
                {text(webText(s.webCode), true)}
              </>
            ) : null}
          </>
        )}
        {gap}
        <Spinner label={s?.notice ?? (phase.quiet ? LINK_TEXT.quiet : LINK_TEXT.waiting)} />
        <Box marginTop={1}>
          <Buttons
            items={[{ id: "cancel", label: "Cancel" }]}
            value="cancel"
            onChange={() => undefined}
            onSubmit={() => void answerLink(false)}
          />
        </Box>
      </>,
      [stop],
    );
  }

  const a = state.account;
  const line = a?.signedIn
    ? `Signed in · ${planText(a)}${!a.checked || /pro/i.test(a.plan ?? "") ? "" : ", links 2 computers"}`
    : "Checking…";
  const rows = [
    ...machines.map((d) => ({
      id: d.deviceId,
      label: d.self ? `${d.name} (this one)` : d.name,
      hint: `${
        d.self && machines.length === 1
          ? inList
            ? "only this one so far"
            : "not linked yet"
          : d.online
            ? "online"
            : d.signedOut
              ? "signed out"
              : "offline"
      }${d.self ? "" : ` · ${d.sessions} ${d.sessions === 1 ? "session" : "sessions"}`}${
        d.via === "web" ? " · linked from the web" : ""
      }`,
    })),
    ...(inList
      ? requests.map((r) => ({
          id: `request:${r.requestId}`,
          label: `${r.name} wants to link`,
          hint: "c to check",
        }))
      : []),
  ];
  const inner = boxed ? room.width - 4 : room.width;
  // Lede line, blank, box border (2), conflict line, blank, the bottom part (3-4), key bar (2).
  // The rows under the list: the buttons, the privacy line, the key bar, and any warning (which
  // wraps when the room is narrow).
  const warnRows =
    (conflict ? wrapWords(CONFLICT_LINE, room.width).split("\n").length : 0) +
    (webOn ? wrapWords(WEB_ON_LINE, room.width).split("\n").length : 0) +
    (state.relay?.state === "upgrade_required" ? 1 : 0);
  const spare = room.height - (boxed ? 2 : 1) - 8 - warnRows;
  // With a warning showing and no row to spare, the privacy line gives up its row, so the dialog
  // keeps its bottom edge.
  const tight = spare < 1 && !note;
  const listH = Math.max(1, spare + (tight ? 1 : 0));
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
    : inList
      ? [
          { id: "add", label: "Add a computer" },
          { id: "web", label: webOn ? "Web approval: on" : "Web approval" },
          ...upgradeItem,
        ]
      : [{ id: "link", label: "Link this computer" }, ...upgradeItem];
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
    else if (id === "add") addHint();
    else if (id === "web") openWeb();
    else void startLinking();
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
            <Quiet>Only this computer so far.</Quiet>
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
      {webOn ? (
        <Text wrap="wrap" {...k.quiet}>
          {wrapWords(WEB_ON_LINE, room.width)}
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
    inList
      ? [
          { k: "↑↓", label: "move" },
          { k: "a", label: "add", run: addHint },
          { k: "x", label: "remove", run: removeAt },
          { k: "w", label: "web approval", run: openWeb },
          ...(requests.length > 0 ? [{ k: "c", label: "check", run: checkRequest }] : []),
          { k: "r", label: "rename", run: renameThis },
          ...(removed
            ? [{ k: "f", label: "start over", run: fixConflict }]
            : conflict
              ? [{ k: "f", label: "fix", run: fixConflict }]
              : []),
          back,
        ]
      : [
          { k: "l", label: "link", run: () => void startLinking() },
          { k: "r", label: "rename", run: renameThis },
          ...(removed
            ? [{ k: "f", label: "start over", run: fixConflict }]
            : conflict
              ? [{ k: "f", label: "fix", run: fixConflict }]
              : []),
          back,
        ],
  );
}
