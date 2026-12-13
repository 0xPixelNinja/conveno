/**
 * Linking a computer from the app, on both sides. The new computer calls `startLink` and polls
 * its status; a computer that is already linked answers each request with `answerRequest`. Both
 * sides show the same 8-digit number and the person says yes on each. The words for how a link
 * ends live here, so the onboarding, Other computers and the request dialog say them alike.
 *
 * No Ink or React in here: the store and the onboarding import it.
 */
import { type ConvenoClient, ConvenoError } from "@conveno/core";
import type { LinkRequest, LinkStatus } from "@conveno/protocol";

type LinkClient = Pick<ConvenoClient, "devices.link" | "devices.linkStatus" | "devices.linkAnswer">;
type RequestClient = Pick<ConvenoClient, "devices.requestAnswer">;

export const LINK_POLL_MS = 400;
/** After this many polls in a row that fail, the link is given up as lost contact. */
const POLL_FAILS = 5;

/** `1234 5678` to `["1234", "5678"]`. */
export const wordsOf = (sas: string): string[] => sas.split(/\s+/).filter(Boolean);

/** A new computer's link as the screen needs it. */
export interface LinkView {
  status: LinkStatus;
  /** The number showed at some point, so a late timeout is the second kind. */
  sawNumber: boolean;
  /** What this computer's person did, when they ended it. */
  mine?: "cancel" | "nomatch";
}

export interface LinkRun {
  /** Yes or No on the number. No (and cancel) stops the link at any step. */
  answer(accept: boolean): Promise<void>;
  /** Stop polling. Does not tell the daemon. */
  stop(): void;
  /** Resolves with the last view, once the link is done or failed. */
  done: Promise<LinkView>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Start asking the linked computers and follow the link until it is done or failed. `onView` gets
 * every change. Throws (a `ConvenoError` with a reason) when the daemon will not start it.
 */
export async function startLink(
  client: LinkClient,
  opts: { pollMs?: number; onView: (v: LinkView) => void },
): Promise<LinkRun> {
  const poll = opts.pollMs ?? LINK_POLL_MS;
  let view: LinkView = { status: await client["devices.link"]({}), sawNumber: false };
  let stopped = false;
  let finish: (v: LinkView) => void = () => undefined;
  const done = new Promise<LinkView>((r) => {
    finish = r;
  });
  const over = (s: LinkStatus): boolean => s.state === "done" || s.state === "failed";
  const show = (status: LinkStatus, mine?: LinkView["mine"]): void => {
    if (stopped) return;
    view = {
      status,
      sawNumber: view.sawNumber || status.sas !== undefined,
      ...((mine ?? view.mine)
        ? { mine: (mine ?? view.mine) as NonNullable<LinkView["mine"]> }
        : {}),
    };
    opts.onView(view);
    if (over(status)) {
      stopped = true;
      finish(view);
    }
  };
  show(view.status);
  const { linkId } = view.status;
  void (async () => {
    let fails = 0;
    while (!stopped) {
      await sleep(poll);
      if (stopped) return;
      try {
        show(await client["devices.linkStatus"]({ linkId }));
        fails = 0;
      } catch {
        if (++fails >= POLL_FAILS) {
          show({
            linkId,
            state: "failed",
            error: "Lost contact with Conveno's background service. Nothing got linked.",
          });
        }
      }
    }
  })();
  return {
    async answer(accept) {
      const mine = accept ? undefined : view.status.state === "confirm" ? "nomatch" : "cancel";
      const s = await client["devices.linkAnswer"]({ linkId, accept });
      show(s, mine);
    },
    stop() {
      stopped = true;
    },
    done,
  };
}

/** Answer a new computer's request on this computer. Returns the request as it is now. */
export function answerRequest(
  client: RequestClient,
  requestId: string,
  answer: "check" | "notme" | "yes" | "no",
): Promise<LinkRequest> {
  return client["devices.requestAnswer"]({ requestId, answer });
}

/* ---------- words ---------- */

export const LINK_TEXT = {
  stopped: "Linking stopped. Nothing got linked.",
  numberTimeout: "Time ran out. Nothing got linked.",
  waitTimeout: "Time ran out. Press enter to try again.",
  checked: "Something didn't check out, so linking stopped. Try again on a network you trust.",
  mismatchMine:
    "The numbers didn't match, so nothing got linked. Try again on a network you trust.",
  limit: "Your plan links 2 computers. Pro links up to 64.",
  removed: "This computer was removed. Choose Start over, then try again.",
  generic: "Linking didn't finish. Nothing got linked.",
  asking: "Open Conveno on one of your other computers. It will ask if this one can join.",
  none: "None of your other computers is on right now. Turn one on and open Conveno there.",
  web: "You can also approve it on conveno.dev.",
  quiet: "Nothing yet. Open Conveno on a computer you already use.",
  keepsAsking: "Someone keeps asking to link. If it isn't you, sign out everywhere on conveno.dev.",
  waiting: "Waiting for a yes",
  webLinked: "Linked from the web. Your other computers wait an hour before they share with it.",
  reachNone: "Can't reach any of them? Use Reset all computers on conveno.dev.",
} as const;

/** The web line of the asking screen, with the code the approve page shows. */
export const webText = (code?: string): string =>
  code ? `${LINK_TEXT.web} Check it shows ${code}.` : LINK_TEXT.web;

const SYSTEM = { macos: "macOS", linux: "Linux", windows: "Windows" } as const;

/** `Dev-PC (Windows)`, or just the name when the system is unknown. */
export const nameWithSystem = (name: string, platform?: keyof typeof SYSTEM): string =>
  platform ? `${name} (${SYSTEM[platform]})` : name;

/** How a new computer's link ended, in words, and whether Try again makes sense. */
export function linkEnd(v: LinkView): { text: string; limit?: boolean; retry: boolean } {
  const s = v.status;
  const who = s.peer?.name ?? "Your other computer";
  switch (s.reason) {
    case "device_limit":
      return { text: LINK_TEXT.limit, limit: true, retry: false };
    case "removed":
      return { text: LINK_TEXT.removed, retry: false };
    case "timeout":
      return v.sawNumber
        ? { text: LINK_TEXT.numberTimeout, retry: true }
        : { text: LINK_TEXT.waitTimeout, retry: true };
    case "failed":
      return { text: LINK_TEXT.checked, retry: true };
    case "declined":
      return { text: `${who} said no. Nothing got linked.`, retry: true };
    case "mismatch":
    case "cancelled":
      if (v.mine === "nomatch") return { text: LINK_TEXT.mismatchMine, retry: true };
      if (v.mine === "cancel") return { text: LINK_TEXT.stopped, retry: true };
      return {
        text:
          s.reason === "mismatch"
            ? `${who} said the numbers don't match. Nothing got linked.`
            : LINK_TEXT.stopped,
        retry: true,
      };
    default:
      if (v.mine === "nomatch") return { text: LINK_TEXT.mismatchMine, retry: true };
      if (v.mine === "cancel") return { text: LINK_TEXT.stopped, retry: true };
      return { text: s.error ?? LINK_TEXT.generic, retry: true };
  }
}

/** Why `devices.link` refused to start, in the words of the screen it is on. */
export function linkStartText(e: unknown): { text: string; limit?: boolean } | undefined {
  if (!(e instanceof ConvenoError)) return undefined;
  switch (e.reason) {
    case "device_limit":
      return { text: LINK_TEXT.limit, limit: true };
    case "device_removed":
      return { text: LINK_TEXT.removed };
    case "list_conflict":
      return {
        text: "Your computers' lists don't match, so linking is paused. Press f to fix it.",
      };
    case "already_paired":
      return { text: "This computer is already linked." };
    case "signed_out":
      return { text: "Sign in again on this computer first." };
  }
  return undefined;
}

/** How a request ended on a linked computer, in words. `mine`: this computer's person said no. */
export function requestEnd(r: LinkRequest, mine: boolean): string {
  if (r.state === "taken") return `${r.name} is being checked on another computer.`;
  if (r.state === "done") return `${r.name} is linked.`;
  if (r.reason === "device_limit") return LINK_TEXT.limit;
  if (mine) return `Nothing got linked. Not asking about ${r.name} again for an hour.`;
  switch (r.reason) {
    case "cancelled":
      return `${r.name} stopped linking.`;
    case "mismatch":
      return `${r.name} said the numbers don't match. Nothing got linked.`;
    case "timeout":
      return LINK_TEXT.numberTimeout;
    case "failed":
      return LINK_TEXT.checked;
    default:
      return r.error ?? LINK_TEXT.generic;
  }
}

/** `Office laptop and Home PC`, `A, B and C`. */
export const listNames = (names: string[]): string =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export const compareText = (peer: string): string => `Does ${peer} show this number?`;
export const waitingPeerText = (peer: string): string => `Waiting for ${peer} to say yes`;

/** What the new computer says once it is linked. */
export function linkedText(names: string[]): string {
  const who = listNames(names);
  return who ? `This computer is linked to ${who}.` : "This computer is linked.";
}
