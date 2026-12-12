import { RELAY_CIPHERTEXT_MAX_CHARS, RELAY_MAX_DEVICES } from "@conveno/protocol";

/** Relay limits. Changing one is a relay deploy, not a protocol change. */
export const LIMITS = {
  /** Queued envelopes expire after 7 days. Devices accept envelopes up to 7 days and 1 hour old. */
  queueTtlMs: 7 * 24 * 3_600_000,
  /** Retry delay for reports to the account service. */
  accountRetryMs: 60_000,
  /** A device outside the list sees members' presence this long after its last pairing broadcast. */
  commitWindowMs: 10_000,
  /** Per recipient device. */
  queueMaxEnvelopes: 1_000,
  /** Per recipient device, counted in frame characters. */
  queueMaxBytes: 32 * 1024 * 1024,
  /** Per sender and recipient pair, so one device cannot fill another's whole queue. */
  queueMaxEnvelopesPerSender: 100,
  queueMaxBytesPerSender: 8 * 1024 * 1024,
  /**
   * A device that has not connected for this long no longer counts against `maxDevices` and its
   * queue is dropped. Its binding (device id to key) is kept, so nobody can take the id over.
   */
  deviceIdleMs: 30 * 24 * 3_600_000,
  /** A bound device that is not in the signed list takes a place only while seen within this. */
  unlinkedIdleMs: 24 * 3_600_000,
  /** Bound devices, not revoked and seen within `deviceIdleMs`, per account. */
  maxDevices: RELAY_MAX_DEVICES,
  /** Non-ephemeral envelopes an account may send per UTC day, by plan. */
  freeDailyEnvelopes: 2_000,
  proDailyEnvelopes: 20_000,
  /** The day's count is written to storage once per this many envelopes. */
  dailyCountSaveEvery: 10,
  /** Connections that have not finished hello, per account. */
  maxPendingConnections: 16,
  helloTimeoutMs: 10_000,
  /** The largest envelope plus room for its other fields. */
  maxFrameChars: RELAY_CIPHERTEXT_MAX_CHARS + 4_096,
  /** Token bucket per device: burst, then this many frames per second. */
  rateBurst: 120,
  ratePerSecond: 20,
} as const;

/** A token bucket (one token per frame). */
export class TokenBucket {
  private tokens: number;

  constructor(
    private readonly capacity: number,
    private readonly perSecond: number,
    private last: number,
  ) {
    this.tokens = capacity;
  }

  take(now: number): boolean {
    this.tokens = Math.min(
      this.capacity,
      this.tokens + ((now - this.last) / 1000) * this.perSecond,
    );
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
