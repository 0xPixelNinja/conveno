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

/** Record that a new session signed in with GitHub (the Better Auth hook in auth-options.ts). */
export async function recordGithubSignIn(db: D1Database, sessionId: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO session_signin (session_id, method) SELECT id, 'github' FROM session WHERE id = ?
       ON CONFLICT (session_id) DO NOTHING`,
    )
    .bind(sessionId)
    .run();
}

/**
 * Record that a new session signed in with the passkey `credentialId`, and say whether it may
 * stay. One statement, so it sees either all or none of a reset or passkey deletion (one D1
 * batch): the row is written only while both the passkey and the session still exist. A session
 * Better Auth created before such a batch was deleted by it; one created after it, with a passkey
 * the batch deleted, finds no passkey. Either way the answer is false and the caller must end the
 * session.
 */
export async function recordPasskeySignIn(
  db: D1Database,
  sessionId: string,
  credentialId: string,
): Promise<boolean> {
  const r = await db
    .prepare(
      `INSERT INTO session_signin (session_id, method, passkey_id)
       SELECT s.id, 'passkey', p.id FROM session s JOIN passkey p ON p."userId" = s."userId"
       WHERE s.id = ? AND p."credentialID" = ?
       ON CONFLICT (session_id) DO NOTHING`,
    )
    .bind(sessionId, credentialId)
    .run();
  return r.meta.changes === 1;
}

/** How a session signed in: "github", "passkey", or null (a CLI login, or not recorded). */
export async function sessionSignIn(
  db: D1Database,
  sessionId: string,
): Promise<{ method: "github" | "passkey"; passkeyId: string | null } | null> {
  const row = await db
    .prepare("SELECT method, passkey_id FROM session_signin WHERE session_id = ?")
    .bind(sessionId)
    .first<{ method: "github" | "passkey"; passkey_id: string | null }>();
  return row ? { method: row.method, passkeyId: row.passkey_id } : null;
}

/** Add one to the account's relay epoch, returning the new one. */
const bumpEpoch = (db: D1Database, userId: string) =>
  db
    .prepare(
      `INSERT INTO relay_reset (user_id, epoch) VALUES (?, 1)
       ON CONFLICT (user_id) DO UPDATE SET epoch = epoch + 1
       RETURNING epoch`,
    )
    .bind(userId);

const epochOf = (results: D1Result[]): number => {
  const epoch = (results.at(-1)?.results[0] as { epoch: number } | undefined)?.epoch;
  if (typeof epoch !== "number") throw new Error("the relay epoch was not recorded");
  return epoch;
};

/**
 * Statements that end every way into the account except the session `keepSessionId`: every other
 * session (a stolen laptop's browser or CLI login, bound to a device or not), every pending or
 * approved `conveno login` code (it would still become a session), and the passkeys named, which
 * would sign someone in again. Passkeys go before the sessions, so none can be used in between.
 */
function endOtherSignIns(
  db: D1Database,
  userId: string,
  keepSessionId: string,
  passkeyIds: readonly string[],
): D1PreparedStatement[] {
  return [
    db
      .prepare('DELETE FROM passkey WHERE "userId" = ? AND id IN (SELECT value FROM json_each(?))')
      .bind(userId, JSON.stringify(passkeyIds)),
    db.prepare('DELETE FROM session WHERE "userId" = ? AND id != ?').bind(userId, keepSessionId),
    db.prepare('DELETE FROM "deviceCode" WHERE "userId" = ?').bind(userId),
  ];
}

/**
 * The owner's "reset devices", account side, before the relay forgets its list, in one batch:
 * end every other sign-in and delete the passkeys the owner ticked (see endOtherSignIns); unbind
 * the session doing the reset from any device (it has to bind a new one before it gets a relay
 * token again); forget the revoked ids, which a thief's revocations may have filled; and, last,
 * count the reset in the relay epoch. Tokens minted from now on carry the new epoch, and the
 * relay refuses older ones, whenever they were issued. Returns the new epoch.
 */
export async function forgetDevices(
  db: D1Database,
  userId: string,
  keepSessionId: string,
  passkeyIds: readonly string[] = [],
): Promise<number> {
  const results = await db.batch([
    ...endOtherSignIns(db, userId, keepSessionId, passkeyIds),
    db.prepare("DELETE FROM device_session WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM revoked_device WHERE user_id = ?").bind(userId),
    bumpEpoch(db, userId),
  ]);
  return epochOf(results);
}

/**
 * Deleting a passkey later: a smaller reset, in one batch. The passkey may have signed someone in
 * already, so every other sign-in ends too, and the relay epoch goes up by one; the caller then
 * tells the relay (AccountAdmin.raiseEpoch), so tokens of the ended sessions stop working there.
 * The device list and the bindings of the session that deletes stay. Returns the new epoch.
 */
export async function deletePasskeyAndSignIns(
  db: D1Database,
  userId: string,
  keepSessionId: string,
  passkeyId: string,
): Promise<number> {
  const results = await db.batch([
    ...endOtherSignIns(db, userId, keepSessionId, [passkeyId]),
    bumpEpoch(db, userId),
  ]);
  return epochOf(results);
}

/**
 * The user of a device code and their relay epoch, read before `conveno login` exchanges the code
 * for a session (keepLoginSession). Null if there is no such code.
 */
export async function deviceCodeEpoch(
  db: D1Database,
  deviceCode: string,
): Promise<{ userId: string; epoch: number } | null> {
  const row = await db
    .prepare(
      `SELECT d."userId" AS user_id, COALESCE(r.epoch, 0) AS epoch
       FROM "deviceCode" d LEFT JOIN relay_reset r ON r.user_id = d."userId"
       WHERE d."deviceCode" = ? AND d."userId" IS NOT NULL`,
    )
    .bind(deviceCode)
    .first<{ user_id: string; epoch: number }>();
  return row ? { userId: row.user_id, epoch: row.epoch } : null;
}

/**
 * Keep the session `conveno login` just got for a device code only if it still exists and the
 * user's relay epoch is still the one read before the exchange (`before`, from deviceCodeEpoch).
 * Better Auth consumes the code before it creates the session, so a reset or passkey deletion
 * (one batch that deletes the codes and sessions and raises the epoch) landing in between would
 * otherwise leave a live session. A batch before the read deleted the code, so there is no
 * session; one after the session was created deleted it. Otherwise the session is deleted here
 * and the answer is false.
 */
export async function keepLoginSession(
  db: D1Database,
  token: string,
  before: { userId: string; epoch: number } | null,
): Promise<boolean> {
  if (before) {
    const ok = await db
      .prepare(
        `SELECT 1 AS x FROM session WHERE token = ? AND "userId" = ?
         AND COALESCE((SELECT epoch FROM relay_reset WHERE user_id = ?), 0) = ?`,
      )
      .bind(token, before.userId, before.userId, before.epoch)
      .first();
    if (ok) return true;
  }
  await db.prepare("DELETE FROM session WHERE token = ?").bind(token).run();
  return false;
}

/** Whether the user row still exists (an account deletion may have run meanwhile). */
export async function userExists(db: D1Database, userId: string): Promise<boolean> {
  return (await db.prepare('SELECT 1 AS x FROM "user" WHERE id = ?').bind(userId).first()) !== null;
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
