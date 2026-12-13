/**
 * The dialogs that come to a linked computer by themselves, over whatever screen is open: a new
 * computer asks to link (O1), the number to compare (O2), and a computer that was linked from
 * the web (O9). `LinkPrompt` is mounted once in Home and opens them; Other computers can open a
 * request that was put off. Nothing here answers by itself: every answer is a key press, and
 * the request dialog ignores keys for a moment so an Enter meant for the screen below cannot
 * open the check.
 */
import type { LinkRequest } from "@conveno/protocol";
import { Box, Text } from "ink";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Store } from "../contract.js";
import {
  Buttons,
  cellWidth,
  DialogConfirm,
  KeyBar,
  type KeyHint,
  Panel,
  Spinner,
  useDialog,
  useDialogEntry,
  useDialogRoom,
  useKeys,
  wrapWords,
} from "../kit/index.js";
import { strong, useKit } from "../kit/util.js";
import { LINK_TEXT, nameWithSystem, requestEnd } from "../pair.js";
import { useStoreState } from "./hooks.js";
import { reasonOf } from "./util.js";

/** Keys are ignored this long after the request dialog opens. */
export const GUARD_MS = 800;
/** A finished link closes its dialog after this long. */
export const DONE_CLOSE_MS = 3000;

type DialogApi = ReturnType<typeof useDialog>;

/** The requests and web adds that have a dialog open now, per store, so none opens twice. */
class Open {
  readonly ids = new Set<string>();
  private readonly watchers = new Set<() => void>();
  mark(id: string, on: boolean): void {
    if (on) this.ids.add(id);
    else this.ids.delete(id);
    for (const w of [...this.watchers]) w();
  }
  readonly watch = (w: () => void): (() => void) => {
    this.watchers.add(w);
    return () => this.watchers.delete(w);
  };
  readonly count = (): number => this.ids.size;
}
const opens = new WeakMap<Store, Open>();
const openOf = (store: Store): Open => {
  let o = opens.get(store);
  if (!o) {
    o = new Open();
    opens.set(store, o);
  }
  return o;
};

const RANK: Record<LinkRequest["state"], number> = {
  new: 0,
  checking: 1,
  confirm: 2,
  waiting_peer: 3,
  done: 4,
  failed: 4,
  taken: 4,
};

/** The one further along: the store may not have caught up with an answer yet. */
const further = (
  a: LinkRequest | undefined,
  b: LinkRequest | undefined,
): LinkRequest | undefined => (a && b ? (RANK[b.state] > RANK[a.state] ? b : a) : (a ?? b));

const isFinal = (r: LinkRequest): boolean =>
  r.state === "done" || r.state === "failed" || r.state === "taken";

/** The number to compare, in a box. */
export function NumberBox({ sas }: { sas: string }) {
  const k = useKit();
  return (
    <Panel width={cellWidth(sas) + 4} accent>
      <Text {...strong(k)} {...k.ink}>
        {sas}
      </Text>
    </Panel>
  );
}

/** Are you sure, for removing a computer. Shared by Other computers and the web notice. */
export function confirmRemove(
  dialog: DialogApi,
  name: string,
  onYes: () => void,
  back = false,
): void {
  dialog.push(
    <DialogConfirm
      message={`Remove ${name}?`}
      detail="It will stop seeing your sessions."
      yes="Remove it"
      no="Keep it"
      defaultNo
      onYes={onYes}
    />,
    { title: "Remove a computer", size: "small", ...(back ? { back: true } : {}) },
  );
}

/** Open the dialog for a request. `onClose` runs when it closes, whatever the way. */
export function openRequestDialog(
  dialog: DialogApi,
  store: Store,
  requestId: string,
  onClose?: () => void,
): void {
  dialog.push(<LinkDialog store={store} requestId={requestId} />, {
    title: "New computer",
    size: "medium",
    label: "",
    ...(onClose ? { onClose } : {}),
  });
}

export function LinkDialog({ store, requestId }: { store: Store; requestId: string }) {
  const k = useKit();
  const entry = useDialogEntry();
  const room = useDialogRoom();
  const state = useStoreState(store);
  const live = state.requests.find((r) => r.requestId === requestId);
  const seen = useRef<LinkRequest | undefined>(live);
  const [answered, setAnswered] = useState<LinkRequest | undefined>();
  seen.current = further(live ?? seen.current, answered);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [button, setButton] = useState<string | undefined>();
  const mine = useRef(false);
  const entryRef = useRef(entry);
  entryRef.current = entry;
  const r = further(live, answered) ?? seen.current;
  const phase = r?.state;

  useEffect(() => {
    const o = openOf(store);
    o.mark(requestId, true);
    return () => o.mark(requestId, false);
  }, [store, requestId]);

  useEffect(() => {
    const t = setTimeout(() => setReady(true), GUARD_MS);
    return () => clearTimeout(t);
  }, []);

  // The request went without an end (the new computer stopped or timed out before anyone
  // answered): nothing left to show.
  const gone = r === undefined || (live === undefined && !isFinal(r));
  useEffect(() => {
    if (gone) entry.close();
  }, [gone, entry]);

  // An ended request makes way for a new one, which opens next.
  const newer =
    r !== undefined &&
    isFinal(r) &&
    state.requests.some((x) => x.requestId !== requestId && x.state === "new");
  useEffect(() => {
    if (newer) entry.close();
  }, [newer, entry]);

  useEffect(() => {
    if (phase !== "done") return;
    const t = setTimeout(() => entryRef.current.close(), DONE_CLOSE_MS);
    return () => clearTimeout(t);
  }, [phase]);

  // Esc closes a new request ("later"). Once it is being checked, esc means no.
  const active = phase !== undefined && phase !== "new" && !isFinal(r as LinkRequest);
  useEffect(() => {
    entry.hold(!ready || busy || active);
  }, [entry, ready, busy, active]);

  const answer = async (a: "check" | "notme" | "yes" | "no"): Promise<void> => {
    if (!r || busy || !ready) return;
    if (a === "notme" || a === "no") mine.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const res = await store.actions.answerRequest(r.requestId, a);
      setAnswered(res);
    } catch (e) {
      mine.current = false;
      setError(reasonOf(e, "That did not work. Try again."));
    } finally {
      setBusy(false);
    }
  };

  useKeys(
    (_input, key) => {
      if (!key.escape || !r) return;
      if (r.state === "checking") void answer("notme");
      else if (r.state === "confirm" || r.state === "waiting_peer") void answer("no");
    },
    { isActive: ready && active },
  );

  if (!r) return null;
  const w = room.width;
  const para = (text: string, tone: "ink" | "quiet" | "error" = "ink") => (
    <Text
      wrap="wrap"
      {...(tone === "error" ? { color: k.c.error } : tone === "quiet" ? k.quiet : k.ink)}
    >
      {wrapWords(text, w)}
    </Text>
  );
  const keys = (list: KeyHint[]) => (
    <Box marginTop={1}>
      <KeyBar keys={list} width={w} />
    </Box>
  );
  const who = nameWithSystem(r.name, r.platform);

  if (isFinal(r)) {
    const bad = r.state === "failed";
    return (
      <Box flexDirection="column" width={w}>
        {para(requestEnd(r, mine.current), bad ? "error" : "ink")}
        {r.warning ? para(LINK_TEXT.keepsAsking, "ink") : null}
        <Box marginTop={1}>
          <Buttons
            items={[{ id: "ok", label: "OK" }]}
            value="ok"
            onChange={() => undefined}
            onSubmit={() => entry.close()}
          />
        </Box>
        {keys([
          { k: "enter", label: "ok" },
          { k: "esc", label: "close", run: () => entry.close() },
        ])}
      </Box>
    );
  }

  if (r.state === "new" && r.reason === "device_limit") {
    return (
      <Box flexDirection="column" width={w}>
        {para(LINK_TEXT.limit, "error")}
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

  if (r.state === "new") {
    const now = button ?? "notme";
    return (
      <Box flexDirection="column" width={w}>
        {para(`${who} wants to link to this computer.`)}
        {para("Only say yes if it is in front of you.")}
        <Box marginTop={1}>
          <Buttons
            items={[
              { id: "check", label: "Yes, check it" },
              { id: "notme", label: "Not me" },
            ]}
            value={now}
            onChange={setButton}
            onSubmit={(id) => void answer(id === "check" ? "check" : "notme")}
            isActive={ready && !busy}
          />
        </Box>
        {error ? para(error, "error") : null}
        {keys([
          { k: "enter", label: "choose" },
          { k: "esc", label: "later", priority: 1 },
        ])}
      </Box>
    );
  }

  if (r.state === "confirm" && r.sas) {
    const now = button ?? "no";
    return (
      <Box flexDirection="column" width={w}>
        {para(`Does ${r.name} show this number?`)}
        <Box marginTop={1}>
          <NumberBox sas={r.sas} />
        </Box>
        <Box marginTop={1}>
          <Buttons
            items={[
              { id: "yes", label: "Yes, link it" },
              { id: "no", label: "No" },
            ]}
            value={now}
            onChange={setButton}
            onSubmit={(id) => void answer(id === "yes" ? "yes" : "no")}
            isActive={ready && !busy}
          />
        </Box>
        {error ? para(error, "error") : null}
        {keys([
          { k: "enter", label: "choose" },
          { k: "esc", label: "no", priority: 1 },
        ])}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={w}>
      <Spinner
        label={
          r.state === "waiting_peer" ? `Waiting for ${r.name} to say yes` : `Checking ${r.name}`
        }
      />
      {error ? para(error, "error") : null}
      {keys([{ k: "esc", label: "stop" }])}
    </Box>
  );
}

/* ---------- linked from the web ---------- */

/** `5 minutes ago`, for a computer added within the hour. */
export function agoText(addedAt: string | undefined, now: number): string {
  const at = addedAt ? Date.parse(addedAt) : Number.NaN;
  if (Number.isNaN(at)) return "a little while ago";
  const mins = Math.max(0, Math.floor((now - at) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} ${mins === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(mins / 60);
  return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
}

export function WebAddDialog({ store, deviceId }: { store: Store; deviceId: string }) {
  const entry = useDialogEntry();
  const dialog = useDialog();
  const room = useDialogRoom();
  const k = useKit();
  const state = useStoreState(store);
  const d = state.devices?.devices.find((x) => x.deviceId === deviceId);
  const seen = useRef(d);
  if (d) seen.current = d;
  const [button, setButton] = useState("keep");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const w = room.width;

  useEffect(() => {
    const o = openOf(store);
    o.mark(deviceId, true);
    return () => o.mark(deviceId, false);
  }, [store, deviceId]);

  // Kept or removed on another computer: nothing left to decide.
  const gone = d === undefined || d.held !== true;
  useEffect(() => {
    if (gone && !busy) entry.close();
  }, [gone, busy, entry]);

  const dev = d ?? seen.current;
  if (!dev) return null;
  const now = store.now?.() ?? Date.now();
  const run = (id: string): void => {
    if (busy) return;
    if (id === "later") {
      entry.close();
      return;
    }
    if (id === "remove") {
      confirmRemove(
        dialog,
        dev.name,
        () => {
          void store.actions.revokeDevice(dev.deviceId).catch(() => undefined);
          entry.close();
        },
        true,
      );
      return;
    }
    setBusy(true);
    store.actions
      .keepDevice(dev.deviceId)
      .then(() => entry.close())
      .catch((e: unknown) => {
        setError(reasonOf(e, "Couldn't keep it. Try again."));
        setBusy(false);
      });
  };
  return (
    <Box flexDirection="column" width={w}>
      <Text wrap="wrap" {...k.ink}>
        {wrapWords(`${dev.name} was linked from the web ${agoText(dev.addedAt, now)}.`, w)}
      </Text>
      <Text wrap="wrap" {...k.ink}>
        {wrapWords("Your computers wait an hour before sharing with it.", w)}
      </Text>
      <Box marginTop={1}>
        <Buttons
          items={[
            { id: "keep", label: "Keep it" },
            { id: "remove", label: "Remove it" },
            { id: "later", label: "Later" },
          ]}
          value={button}
          onChange={setButton}
          onSubmit={run}
          isActive={!busy}
        />
      </Box>
      {error ? (
        <Text wrap="wrap" color={k.c.error}>
          {wrapWords(error, w)}
        </Text>
      ) : null}
      <Box marginTop={1}>
        <KeyBar
          keys={[
            { k: "enter", label: "choose" },
            { k: "esc", label: "later", priority: 1 },
          ]}
          width={w}
        />
      </Box>
    </Box>
  );
}

/* ---------- opening them ---------- */

/**
 * Opens a dialog for each new request, and for each computer linked from the web that is on hold,
 * over whatever is on screen. Put away with esc, a request or notice stays put away until it
 * changes; Other computers can bring a request back. Renders nothing.
 */
export function LinkPrompt({ store }: { store: Store }) {
  const dialog = useDialog();
  const state = useStoreState(store);
  const later = useRef(new Set<string>());
  const pushed = useRef(new Set<string>());
  const open = openOf(store);
  const count = useSyncExternalStore(open.watch, open.count, open.count);
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;

  const wantRequest = state.requests.find(
    (r) =>
      !open.ids.has(r.requestId) &&
      !pushed.current.has(r.requestId) &&
      ((r.state === "new" && !later.current.has(r.requestId)) ||
        r.state === "checking" ||
        r.state === "confirm" ||
        r.state === "waiting_peer"),
  );
  const wantWeb = state.devices?.devices.find(
    (d) =>
      !d.self &&
      d.held === true &&
      !open.ids.has(d.deviceId) &&
      !pushed.current.has(d.deviceId) &&
      !later.current.has(d.deviceId),
  );
  const nextId = wantRequest?.requestId ?? wantWeb?.deviceId;
  useEffect(() => {
    if (!nextId) return;
    // Another one is up: it opens when that one closes.
    if (count > 0 || pushed.current.size > 0) return;
    pushed.current.add(nextId);
    if (wantRequest) {
      openRequestDialog(dialogRef.current, store, nextId, () => {
        pushed.current.delete(nextId);
        const now = store.getState().requests.find((x) => x.requestId === nextId);
        if (now?.state === "new") later.current.add(nextId);
      });
    } else {
      dialogRef.current.push(<WebAddDialog store={store} deviceId={nextId} />, {
        title: "Linked from the web",
        size: "medium",
        label: "",
        onClose: () => {
          pushed.current.delete(nextId);
          later.current.add(nextId);
        },
      });
    }
  }, [nextId, count, store, wantRequest]);

  return null;
}
