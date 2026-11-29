/** Typed D1 query helpers. All SQL uses bound parameters. */

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  email_validated: number;
  verification_token_hash: string | null;
  verification_token_expires_at: number | null;
  created_at: number;
}

export interface PublicUser {
  id: number;
  email: string;
  emailValidated: boolean;
  createdAt: string;
}

export interface DeviceRow {
  id: number;
  user_id: number;
  device_token: string;
  email_id: string;
  registered: number;
  created_at: number;
}

export interface PublicDevice {
  id: number;
  emailId: string;
  registered: boolean;
  createdAt: string;
}

export interface DeliveryRow {
  id: number;
  device_id: number;
  filename: string;
  content_type: string;
  size_bytes: number;
  status: "delivered" | "failed";
  error: string | null;
  created_at: number;
}

export interface PublicDelivery {
  id: number;
  deviceId: number;
  emailId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  status: "delivered" | "failed";
  error: string | null;
  createdAt: string;
}

const iso = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString();

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    emailValidated: row.email_validated === 1,
    createdAt: iso(row.created_at),
  };
}

export function toPublicDevice(row: DeviceRow): PublicDevice {
  return {
    id: row.id,
    emailId: row.email_id,
    registered: row.registered === 1,
    createdAt: iso(row.created_at),
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function getUserByEmail(db: D1Database, email: string): Promise<UserRow | null> {
  return db.prepare("SELECT * FROM users WHERE email = ?").bind(normalizeEmail(email)).first<UserRow>();
}

export async function getUserById(db: D1Database, id: number): Promise<UserRow | null> {
  return db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();
}

export async function createUser(
  db: D1Database,
  email: string,
  passwordHash: string,
  emailValidated = false,
): Promise<UserRow | null> {
  return db
    .prepare(
      "INSERT INTO users (email, password_hash, email_validated) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING RETURNING *",
    )
    .bind(normalizeEmail(email), passwordHash, emailValidated ? 1 : 0)
    .first<UserRow>();
}

export async function setVerificationToken(
  db: D1Database,
  userId: number,
  tokenHash: string,
  expiresAt: number,
): Promise<void> {
  await db
    .prepare("UPDATE users SET verification_token_hash = ?, verification_token_expires_at = ? WHERE id = ?")
    .bind(tokenHash, expiresAt, userId)
    .run();
}

export async function getUserByVerificationTokenHash(db: D1Database, tokenHash: string) {
  return db.prepare("SELECT * FROM users WHERE verification_token_hash = ?").bind(tokenHash).first<UserRow>();
}

export async function markEmailVerified(db: D1Database, userId: number): Promise<void> {
  await db
    .prepare(
      "UPDATE users SET email_validated = 1, verification_token_hash = NULL, verification_token_expires_at = NULL WHERE id = ?",
    )
    .bind(userId)
    .run();
}

export async function listDevicesForUser(db: D1Database, userId: number): Promise<DeviceRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM devices WHERE user_id = ? ORDER BY created_at ASC, id ASC")
    .bind(userId)
    .all<DeviceRow>();
  return results;
}

export async function getDeviceForUser(db: D1Database, deviceId: number, userId: number) {
  return db
    .prepare("SELECT * FROM devices WHERE id = ? AND user_id = ?")
    .bind(deviceId, userId)
    .first<DeviceRow>();
}

export async function getDeviceByEmailId(db: D1Database, emailId: string): Promise<DeviceRow | null> {
  return db.prepare("SELECT * FROM devices WHERE email_id = ?").bind(normalizeEmail(emailId)).first<DeviceRow>();
}

export async function createDevice(
  db: D1Database,
  userId: number,
  deviceToken: string,
  emailId: string,
): Promise<DeviceRow | null> {
  return db
    .prepare(
      "INSERT INTO devices (user_id, device_token, email_id, registered) VALUES (?, ?, ?, 1) ON CONFLICT(email_id) DO NOTHING RETURNING *",
    )
    .bind(userId, deviceToken, normalizeEmail(emailId))
    .first<DeviceRow>();
}

export async function updateDeviceToken(
  db: D1Database,
  deviceId: number,
  userId: number,
  deviceToken: string,
): Promise<boolean> {
  const res = await db
    .prepare("UPDATE devices SET device_token = ?, registered = 1 WHERE id = ? AND user_id = ?")
    .bind(deviceToken, deviceId, userId)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

export async function markDeviceUnregistered(db: D1Database, deviceId: number): Promise<void> {
  await db.prepare("UPDATE devices SET registered = 0 WHERE id = ?").bind(deviceId).run();
}

export async function deleteDeviceForUser(db: D1Database, deviceId: number, userId: number) {
  const res = await db
    .prepare("DELETE FROM devices WHERE id = ? AND user_id = ?")
    .bind(deviceId, userId)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

export async function recordDelivery(
  db: D1Database,
  delivery: {
    deviceId: number;
    filename: string;
    contentType: string;
    sizeBytes: number;
    status: "delivered" | "failed";
    error?: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO deliveries (device_id, filename, content_type, size_bytes, status, error) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      delivery.deviceId,
      delivery.filename.slice(0, 255),
      delivery.contentType,
      delivery.sizeBytes,
      delivery.status,
      delivery.error ? delivery.error.slice(0, 500) : null,
    )
    .run();
}

export async function listRecentDeliveriesForUser(
  db: D1Database,
  userId: number,
  limit = 20,
): Promise<PublicDelivery[]> {
  const { results } = await db
    .prepare(
      `SELECT d.*, v.email_id FROM deliveries d
       JOIN devices v ON v.id = d.device_id
       WHERE v.user_id = ?
       ORDER BY d.created_at DESC, d.id DESC
       LIMIT ?`,
    )
    .bind(userId, limit)
    .all<DeliveryRow & { email_id: string }>();
  return results.map((r) => ({
    id: r.id,
    deviceId: r.device_id,
    emailId: r.email_id,
    filename: r.filename,
    contentType: r.content_type,
    sizeBytes: r.size_bytes,
    status: r.status,
    error: r.error,
    createdAt: iso(r.created_at),
  }));
}
