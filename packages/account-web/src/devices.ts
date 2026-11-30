/**
 * Relay device binding (PROTOCOL.md section 9). One CLI session is bound to one relay device id;
 * access tokens from it carry that id as `did`, and the relay lets a token connect only as that
 * device. When the relay stores a device list that revokes a device, it tells this service over a
 * service binding (`revokeDevices`): the sessions bound to that device are deleted (their refresh
 * tokens stop working) and the id can never be bound again. There is no user-callable revoke.
 */

/** A relay device id is a ULID. */
export const DEVICE_ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export type BindResult =
  | { ok: true; deviceId: string }
  | { ok: false; status: 400 | 403 | 409; error: string };

/** The device id this session is bound to, if any. */
export async function sessionDevice(db: D1Database, sessionId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT device_id FROM device_session WHERE session_id = ?")
    .bind(sessionId)
    .first<{ device_id: string }>();
  return row?.device_id ?? null;
}

/**
 * Bind a session to a device id. Binding the same id again is fine; another id is refused, as is
 * an id revoked for this user.
 */
export async function bindDevice(
  db: D1Database,
  userId: string,
  sessionId: string,
  deviceId: string,
  nowSeconds: number,
): Promise<BindResult> {
  if (!DEVICE_ID.test(deviceId)) return { ok: false, status: 400, error: "bad device id" };
  const revoked = await db
    .prepare("SELECT 1 AS x FROM revoked_device WHERE user_id = ? AND device_id = ?")
    .bind(userId, deviceId)
    .first();
  if (revoked) return { ok: false, status: 403, error: "device revoked" };
  const current = await sessionDevice(db, sessionId);
  if (current === deviceId) return { ok: true, deviceId };
  if (current !== null) return { ok: false, status: 409, error: "session bound to another device" };
  await db
    .prepare(
      "INSERT INTO device_session (session_id, user_id, device_id, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(sessionId, userId, deviceId, nowSeconds)
    .run();
  return { ok: true, deviceId };
}

/** One revocation the relay reports: the device and when the relay stored the list (its ms). */
export interface RevocationReport {
  deviceId: string;
  listedAt: number;
}

/**
 * The relay reports device ids its stored device list revoked (RelayHooks in index.ts): delete
 * every session bound to them and refuse them from now on. Reports that are not well formed are
 * skipped, and so is any report for a list stored before the owner's last reset: it may still be
 * on its way when the reset runs, and must not refuse the owner's devices after it. No user can
 * call this: a revocation exists only as a signed entry in the device list.
 */
export async function revokeDevices(
  db: D1Database,
  userId: string,
  reports: readonly RevocationReport[],
  nowSeconds: number,
): Promise<void> {
  const reset = await db
    .prepare("SELECT reset_at FROM relay_reset WHERE user_id = ?")
    .bind(userId)
    .first<{ reset_at: number }>();
  const after = reset?.reset_at ?? Number.NEGATIVE_INFINITY;
  const seen = new Set<string>();
  const valid = reports.filter((r) => {
    if (!DEVICE_ID.test(r.deviceId) || !Number.isSafeInteger(r.listedAt)) return false;
    if (r.listedAt <= after || seen.has(r.deviceId)) return false;
    seen.add(r.deviceId);
    return true;
  });
  if (valid.length === 0) return;
  const statements = valid.flatMap((r) => [
    db
      .prepare(
        `INSERT INTO revoked_device (user_id, device_id, revoked_at, listed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .bind(userId, r.deviceId, nowSeconds, r.listedAt),
    db
      .prepare(
        `DELETE FROM session WHERE id IN
           (SELECT session_id FROM device_session WHERE user_id = ? AND device_id = ?)`,
      )
      .bind(userId, r.deviceId),
  ]);
  await db.batch(statements);
}

/** The user's relay epoch: how many times the devices were reset. Carried in tokens as `rep`. */
export async function relayEpoch(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare("SELECT epoch FROM relay_reset WHERE user_id = ?")
    .bind(userId)
    .first<{ epoch: number }>();
  return row?.epoch ?? 0;
}

/**
 * The owner's "reset devices", account side, before the relay forgets its list, in one batch:
 * - end every other session of the user (a stolen laptop's browser or CLI login, bound to a
 *   device or not), and every pending or approved `conveno login` code, which would otherwise
 *   still turn into a session;
 * - unbind the session doing the reset from any device (it has to bind a new one before it gets
 *   a relay token again);
 * - forget the revoked ids, which a thief's revocations may have filled;
 * - count the reset in the relay epoch. Tokens minted from now on carry the new epoch, and the
 *   relay refuses older ones, whenever they were issued.
 * Returns the new epoch.
 */
export async function forgetDevices(
  db: D1Database,
  userId: string,
  keepSessionId: string,
): Promise<number> {
  const results = await db.batch([
    db.prepare('DELETE FROM session WHERE "userId" = ? AND id != ?').bind(userId, keepSessionId),
    db.prepare('DELETE FROM "deviceCode" WHERE "userId" = ?').bind(userId),
    db.prepare("DELETE FROM device_session WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM revoked_device WHERE user_id = ?").bind(userId),
    db
      .prepare(
        `INSERT INTO relay_reset (user_id, epoch) VALUES (?, 1)
         ON CONFLICT (user_id) DO UPDATE SET epoch = epoch + 1
         RETURNING epoch`,
      )
      .bind(userId),
  ]);
  const epoch = (results[4]?.results[0] as { epoch: number } | undefined)?.epoch;
  if (typeof epoch !== "number") throw new Error("the relay epoch was not recorded");
  return epoch;
}

/**
 * After the relay reset at `resetAt` (its clock): record it, so later reports for older lists are
 * ignored, and drop any such report that landed while the reset ran.
 */
export async function recordRelayReset(
  db: D1Database,
  userId: string,
  resetAt: number,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO relay_reset (user_id, reset_at) VALUES (?, ?)
         ON CONFLICT (user_id) DO UPDATE SET reset_at = max(reset_at, excluded.reset_at)`,
      )
      .bind(userId, resetAt),
    db
      .prepare("DELETE FROM revoked_device WHERE user_id = ? AND listed_at <= ?")
      .bind(userId, resetAt),
  ]);
}
