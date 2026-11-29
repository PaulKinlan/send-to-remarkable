/**
 * Stateless sessions and CSRF protection.
 *
 * Session cookie:  `__Host-sendvia_session=v1.<userId>.<expiresAt>.<nonce>.<hmac>`
 *   - HMAC-SHA256 over everything before the final dot, keyed by SESSION_SECRET.
 *   - HttpOnly; Secure; SameSite=Lax; Path=/
 *
 * CSRF (signed double-submit + Origin check):
 *   - `__Host-sendvia_csrf=<random>.<hmac>` (readable by JS; Secure; SameSite=Lax)
 *   - State-changing /api requests must send the same value in `X-CSRF-Token`
 *     and, when the browser sends an Origin header, it must be same-origin.
 */
import { hmacSign, hmacVerify, randomToken, timingSafeEqualString } from "./crypto";

export const SESSION_COOKIE = "__Host-sendvia_session";
export const CSRF_COOKIE = "__Host-sendvia_csrf";
export const CSRF_HEADER = "X-CSRF-Token";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

export interface Session {
  userId: number;
  expiresAt: number; // unix seconds
}

function assertSecret(secret: string | undefined): asserts secret is string {
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must be set to at least 32 characters");
  }
}

export async function createSessionToken(
  secret: string | undefined,
  userId: number,
  now = Math.floor(Date.now() / 1000),
  ttl = SESSION_TTL_SECONDS,
): Promise<string> {
  assertSecret(secret);
  const body = `v1.${userId}.${now + ttl}.${randomToken(12)}`;
  return `${body}.${await hmacSign(secret, `session:${body}`)}`;
}

export async function verifySessionToken(
  secret: string | undefined,
  token: string | undefined | null,
  now = Math.floor(Date.now() / 1000),
): Promise<Session | null> {
  assertSecret(secret);
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 5 || parts[0] !== "v1") return null;
  const [, uid, exp, nonce, sig] = parts as [string, string, string, string, string];
  if (!/^\d+$/.test(uid) || !/^\d+$/.test(exp) || !nonce) return null;
  const body = parts.slice(0, 4).join(".");
  if (!(await hmacVerify(secret, `session:${body}`, sig))) return null;
  const expiresAt = Number(exp);
  if (expiresAt <= now) return null;
  return { userId: Number(uid), expiresAt };
}

export interface CookieOptions {
  httpOnly: boolean;
  maxAge: number;
}

export function serializeCookie(name: string, value: string, opts: CookieOptions): string {
  const attrs = [`${name}=${value}`, "Path=/", "Secure", "SameSite=Lax", `Max-Age=${opts.maxAge}`];
  if (opts.httpOnly) attrs.push("HttpOnly");
  return attrs.join("; ");
}

export function sessionCookie(token: string): string {
  return serializeCookie(SESSION_COOKIE, token, { httpOnly: true, maxAge: SESSION_TTL_SECONDS });
}

export function clearSessionCookie(): string {
  return serializeCookie(SESSION_COOKIE, "", { httpOnly: true, maxAge: 0 });
}

export function csrfCookie(token: string): string {
  return serializeCookie(CSRF_COOKIE, token, { httpOnly: false, maxAge: SESSION_TTL_SECONDS });
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name || name in out) continue;
    out[name] = part.slice(idx + 1).trim();
  }
  return out;
}

export async function createCsrfToken(secret: string | undefined): Promise<string> {
  assertSecret(secret);
  const value = randomToken(24);
  return `${value}.${await hmacSign(secret, `csrf:${value}`)}`;
}

export async function isValidCsrfToken(secret: string | undefined, token: string | undefined | null) {
  assertSecret(secret);
  if (!token) return false;
  const idx = token.indexOf(".");
  if (idx <= 0 || idx === token.length - 1) return false;
  return hmacVerify(secret, `csrf:${token.slice(0, idx)}`, token.slice(idx + 1));
}

export type CsrfFailure = "origin" | "missing" | "mismatch" | "invalid";

/**
 * Validates a state-changing request. Returns null when the request is allowed.
 */
export async function checkCsrf(
  secret: string | undefined,
  request: Request,
  allowedOrigins: string[],
): Promise<CsrfFailure | null> {
  const origin = request.headers.get("Origin");
  if (origin !== null && !allowedOrigins.includes(origin)) return "origin";
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (origin === null && fetchSite !== null && fetchSite !== "same-origin" && fetchSite !== "none") {
    return "origin";
  }
  const cookieToken = parseCookies(request.headers.get("Cookie"))[CSRF_COOKIE];
  const headerToken = request.headers.get(CSRF_HEADER);
  if (!cookieToken || !headerToken) return "missing";
  if (!timingSafeEqualString(cookieToken, headerToken)) return "mismatch";
  if (!(await isValidCsrfToken(secret, cookieToken))) return "invalid";
  return null;
}
