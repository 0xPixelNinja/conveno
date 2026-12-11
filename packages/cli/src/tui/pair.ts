/**
 * Pairing another machine from the app. Same IPC flow as `conveno devices pair`: this machine
 * invites, the other one runs `conveno devices join`. Each machine shows its own code and its
 * owner types the other machine's code, so the relay cannot slip in a key of its own.
 *
 * No Ink or React in here: the store imports it.
 */
import { type ConvenoClient, ConvenoError } from "@conveno/core";
import { type PairStatus, RpcErrorCode } from "@conveno/protocol";
import { PAIR_POLL_MS, PAIR_TIMEOUT_MS } from "../devices.js";

type Client = Pick<ConvenoClient, "devices.pair" | "devices.pairStatus" | "devices.pairConfirm">;

/** The pairing each client started, so `confirmPair` and `pairStatus` need no id. */
const current = new WeakMap<object, string>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `1234 5678` to `["1234", "5678"]`. */
export const wordsOf = (sas: string): string[] => sas.split(/\s+/).filter(Boolean);

export interface PairStart {
  /** What this machine shows, in groups. The owner types them on the other machine. */
  words: string[];
  expiresAt: string;
  /** Who is on the other side. */
  peerName?: string;
}

/**
 * Start pairing (inviting by default, or joining with `role: "join"`) and wait until the other machine has answered and both codes are known. Takes
 * as long as the other machine does, up to five minutes. Throws when the pairing fails.
 */
export async function startPair(
  client: Client,
  opts: {
    now?: () => number;
    pollMs?: number;
    role?: "invite" | "join";
    /** Each status while nobody has answered: its `notice` says what to tell the owner. */
    onStatus?: (s: PairStatus) => void;
  } = {},
): Promise<PairStart> {
  const now = opts.now ?? Date.now;
  const poll = opts.pollMs ?? PAIR_POLL_MS;
  const started = now();
  const expiresAt = new Date(started + PAIR_TIMEOUT_MS).toISOString();
  let s: PairStatus = await client["devices.pair"]({ role: opts.role ?? "invite" });
  current.set(client, s.pairingId);
  while (now() < started + PAIR_TIMEOUT_MS) {
    if (s.state === "failed") {
      if (s.reason === "device_limit") {
        throw new ConvenoError(RpcErrorCode.Conflict, s.error ?? "", "device_limit");
      }
      throw new Error(s.error ?? "The pairing failed.");
    }
    if (s.state === "done") throw new Error("That pairing already finished.");
    if (s.state === "waiting") opts.onStatus?.(s);
    if (s.state === "confirm" && s.sas) {
      return {
        words: wordsOf(s.sas),
        expiresAt,
        ...(s.peer ? { peerName: s.peer.name } : {}),
      };
    }
    await sleep(poll);
    s = await client["devices.pairStatus"]({ pairingId: s.pairingId });
  }
  throw new Error("Nobody joined in time. Start again on both computers.");
}

/** Where the pairing stands now. */
export async function pairStatus(client: Client): Promise<PairStatus | undefined> {
  const pairingId = current.get(client);
  if (!pairingId) return undefined;
  return client["devices.pairStatus"]({ pairingId });
}

/**
 * Stop pairing, at any step. Returns `linked` when it had already finished, else `stopped`
 * (nothing got linked). Throws with the daemon's words when it cannot stop now (the new list is
 * being stored).
 */
export async function cancelPair(client: Client): Promise<"stopped" | "linked"> {
  if (!current.has(client)) return "stopped";
  const s = await confirmPair(client, false);
  return s.state === "done" ? "linked" : "stopped";
}

/**
 * `match` false: stop, nothing gets linked. `match` true: `code` is what the other machine
 * shows, as the owner typed it. Throws with the daemon's words when the code is wrong.
 */
export async function confirmPair(
  client: Client,
  match: boolean,
  code?: string,
): Promise<PairStatus> {
  const pairingId = current.get(client);
  if (!pairingId) throw new Error("No pairing is running.");
  const s = await client["devices.pairConfirm"]({
    pairingId,
    accept: match,
    ...(match && code ? { code } : {}),
  });
  if (!match) {
    current.delete(client);
    return s;
  }
  if (s.state === "confirm") {
    throw new Error(s.error ?? "That is not the code the other computer shows.");
  }
  if (s.state === "failed") throw new Error(s.error ?? "The pairing failed.");
  if (s.state === "done") current.delete(client);
  return s;
}
