/**
 * Relay device binding (PROTOCOL.md section 9). One CLI session is bound to one relay device id;
 * access tokens from it carry that id as `did`, and the relay lets a token connect only as that
 * device. When a device is revoked from the device list, the device that revoked it calls
 * `revokeDevice`: the sessions bound to it are deleted (their refresh tokens stop working) and the
 * id can never be bound again.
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

/**
 * Revoke a device for this user: delete every session bound to it and refuse it from now on.
 * The caller's own session must be bound to another device that is not revoked.
 */
export async function revokeDevice(
  db: D1Database,
  userId: string,
  callerSessionId: string,
  deviceId: string,
  nowSeconds: number,
): Promise<{ ok: true; sessions: number } | { ok: false; status: 400 | 403; error: string }> {
  if (!DEVICE_ID.test(deviceId)) return { ok: false, status: 400, error: "bad device id" };
  const caller = await sessionDevice(db, callerSessionId);
  if (caller === null) return { ok: false, status: 403, error: "session not bound to a device" };
  if (caller === deviceId) return { ok: false, status: 400, error: "cannot revoke yourself" };
  const callerRevoked = await db
    .prepare("SELECT 1 AS x FROM revoked_device WHERE user_id = ? AND device_id = ?")
    .bind(userId, caller)
    .first();
  if (callerRevoked) return { ok: false, status: 403, error: "device revoked" };
  const [, deleted] = await db.batch([
    db
      .prepare(
        "INSERT INTO revoked_device (user_id, device_id, revoked_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
      )
      .bind(userId, deviceId, nowSeconds),
    db
      .prepare(
        `DELETE FROM session WHERE id IN
           (SELECT session_id FROM device_session WHERE user_id = ? AND device_id = ?)`,
      )
      .bind(userId, deviceId),
  ]);
  return { ok: true, sessions: deleted?.meta.changes ?? 0 };
}
