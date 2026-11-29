/** HTTP API (Hono) for sendvia.me. Static assets are served by Workers Static Assets. */
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { hashPassword, randomToken, sha256Hex, verifyPassword } from "./lib/crypto";
import {
  checkCsrf,
  clearSessionCookie,
  createCsrfToken,
  createSessionToken,
  CSRF_COOKIE,
  csrfCookie,
  isValidCsrfToken,
  parseCookies,
  SESSION_COOKIE,
  sessionCookie,
  verifySessionToken,
} from "./lib/session";
import { generateEmailIdentifier } from "./lib/words";
import {
  createDevice,
  createUser,
  deleteDeviceForUser,
  getDeviceForUser,
  getUserByEmail,
  getUserById,
  getUserByVerificationTokenHash,
  listDevicesForUser,
  listRecentDeliveriesForUser,
  markEmailVerified,
  normalizeEmail,
  setVerificationToken,
  toPublicDevice,
  toPublicUser,
  updateDeviceToken,
  type UserRow,
} from "./db";
import { createMailer, type Mailer } from "./mailer";
import {
  createRemarkableService,
  normalizeOneTimeCode,
  RemarkableAuthError,
  type RemarkableService,
} from "./remarkable";

export interface AppDeps {
  remarkable?: (env: Env) => RemarkableService;
  mailer?: (env: Env) => Mailer;
}

type AppEnv = { Bindings: Env; Variables: { user: UserRow; csrfToken: string } };
type Ctx = Context<AppEnv>;

export const VERIFICATION_TTL_SECONDS = 24 * 60 * 60;
const MAX_JSON_BYTES = 16 * 1024;
const EMAIL_PATTERN = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]{2,}$/;
// Pre-computed hash used to equalise login timing for unknown accounts.
let dummyHashPromise: Promise<string> | null = null;
const dummyHash = () => (dummyHashPromise ??= hashPassword(randomToken(16)));

export function defaultRemarkable(env: Env): RemarkableService {
  return createRemarkableService({ authHost: env.REMARKABLE_AUTH_HOST, rawHost: env.REMARKABLE_RAW_HOST });
}

function defaultMailer(env: Env): Mailer {
  return createMailer(env.EMAIL, { from: env.MAIL_FROM, fromName: env.MAIL_FROM_NAME });
}

const jsonError = (c: Ctx, status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 502, error: string) =>
  c.json({ error }, status);

async function readJson(c: Ctx): Promise<Record<string, unknown> | null> {
  const type = c.req.header("Content-Type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) return null;
  const length = Number(c.req.header("Content-Length") ?? "0");
  if (length > MAX_JSON_BYTES) return null;
  const text = await c.req.text();
  if (text.length > MAX_JSON_BYTES) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function allowedOrigins(c: Ctx): string[] {
  const origins = [new URL(c.req.url).origin];
  try {
    if (c.env.APP_URL) origins.push(new URL(c.env.APP_URL).origin);
  } catch {
    /* ignore malformed APP_URL */
  }
  return origins;
}

function appUrl(c: Ctx): string {
  try {
    return new URL(c.env.APP_URL).origin;
  } catch {
    return new URL(c.req.url).origin;
  }
}

function rateLimit(bucket: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const limiter = c.env.AUTH_RATE_LIMITER;
    if (limiter) {
      const ip = c.req.header("CF-Connecting-IP") ?? "unknown";
      const { success } = await limiter.limit({ key: `${bucket}:${ip}` });
      if (!success) return jsonError(c, 429, "Too many attempts, please wait a minute and try again");
    }
    await next();
  };
}

const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = parseCookies(c.req.header("Cookie"))[SESSION_COOKIE];
  const session = await verifySessionToken(c.env.SESSION_SECRET, token);
  const user = session ? await getUserById(c.env.DB, session.userId) : null;
  if (!user) return jsonError(c, 401, "Not authenticated");
  c.set("user", user);
  await next();
};

async function issueVerification(c: Ctx, mailer: Mailer, user: UserRow): Promise<boolean> {
  const token = randomToken(32);
  const expiresAt = Math.floor(Date.now() / 1000) + VERIFICATION_TTL_SECONDS;
  await setVerificationToken(c.env.DB, user.id, await sha256Hex(token), expiresAt);
  const link = `${appUrl(c)}/api/verify-email?token=${encodeURIComponent(token)}`;
  try {
    await mailer.sendVerification(user.email, link);
    return true;
  } catch (err) {
    console.error(JSON.stringify({ msg: "verification_email_failed", userId: user.id, error: String(err) }));
    return false;
  }
}

export function createApp(deps: AppDeps = {}) {
  const getRemarkable = deps.remarkable ?? defaultRemarkable;
  const getMailer = deps.mailer ?? defaultMailer;
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    console.error(JSON.stringify({ msg: "unhandled_error", path: c.req.path, error: String(err), stack: err.stack }));
    return c.json({ error: "Internal server error" }, 500);
  });

  // Security headers for every API response.
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    c.header("X-Frame-Options", "DENY");
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  });

  // CSRF: issue a signed token cookie on safe requests, enforce it on unsafe ones.
  app.use("/api/*", async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      const existing = parseCookies(c.req.header("Cookie"))[CSRF_COOKIE];
      if (existing && (await isValidCsrfToken(c.env.SESSION_SECRET, existing))) {
        c.set("csrfToken", existing);
      } else {
        const token = await createCsrfToken(c.env.SESSION_SECRET);
        c.set("csrfToken", token);
        c.header("Set-Cookie", csrfCookie(token), { append: true });
      }
      return next();
    }
    const failure = await checkCsrf(c.env.SESSION_SECRET, c.req.raw, allowedOrigins(c));
    if (failure) return jsonError(c, 403, `CSRF check failed (${failure})`);
    return next();
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/csrf", (c) => c.json({ token: c.get("csrfToken") }));

  app.get("/api/user", requireUser, (c) => c.json(toPublicUser(c.get("user"))));

  app.post("/api/register", rateLimit("register"), async (c) => {
    const body = await readJson(c);
    if (!body) return jsonError(c, 415, "Expected a JSON body");
    const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!EMAIL_PATTERN.test(email) || email.length > 254) return jsonError(c, 400, "Please enter a valid email address");
    if (password.length < 8) return jsonError(c, 400, "Password must be at least 8 characters");
    if (password.length > 256) return jsonError(c, 400, "Password must be at most 256 characters");

    const user = await createUser(c.env.DB, email, await hashPassword(password));
    if (!user) return jsonError(c, 409, "Email already registered");

    const sent = await issueVerification(c, getMailer(c.env), user);
    return c.json(
      sent
        ? { message: "Registration successful. Please check your email to verify your account.", requiresVerification: true }
        : {
            message: "Registration successful but the verification email failed to send. Use “Resend verification email” to try again.",
            requiresVerification: true,
            emailError: true,
          },
      201,
    );
  });

  app.post("/api/resend-verification", rateLimit("resend"), async (c) => {
    const body = await readJson(c);
    const email = body && typeof body.email === "string" ? normalizeEmail(body.email) : "";
    if (!EMAIL_PATTERN.test(email)) return jsonError(c, 400, "Please enter a valid email address");
    const user = await getUserByEmail(c.env.DB, email);
    if (user && user.email_validated !== 1) await issueVerification(c, getMailer(c.env), user);
    // Same response either way to avoid account enumeration.
    return c.json({ message: "If that account exists and is unverified, a new verification email is on its way." });
  });

  app.get("/api/verify-email", async (c) => {
    const token = c.req.query("token");
    if (!token || token.length > 128) return c.redirect("/dashboard?verified=invalid", 302);
    const user = await getUserByVerificationTokenHash(c.env.DB, await sha256Hex(token));
    if (!user) return c.redirect("/dashboard?verified=invalid", 302);
    if (!user.verification_token_expires_at || user.verification_token_expires_at < Math.floor(Date.now() / 1000)) {
      return c.redirect("/dashboard?verified=expired", 302);
    }
    await markEmailVerified(c.env.DB, user.id);
    return c.redirect("/dashboard?verified=true", 302);
  });

  app.post("/api/login", rateLimit("login"), async (c) => {
    const body = await readJson(c);
    if (!body) return jsonError(c, 415, "Expected a JSON body");
    const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
    const password = typeof body.password === "string" ? body.password.slice(0, 256) : "";
    const user = email ? await getUserByEmail(c.env.DB, email) : null;
    const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));
    if (!user || !ok) return jsonError(c, 400, "Invalid email or password");
    if (user.email_validated !== 1) return jsonError(c, 403, "Please verify your email address first");

    c.header("Set-Cookie", sessionCookie(await createSessionToken(c.env.SESSION_SECRET, user.id)), { append: true });
    // Rotate the CSRF token on login.
    c.header("Set-Cookie", csrfCookie(await createCsrfToken(c.env.SESSION_SECRET)), { append: true });
    return c.json(toPublicUser(user));
  });

  app.post("/api/logout", (c) => {
    c.header("Set-Cookie", clearSessionCookie(), { append: true });
    return c.json({ message: "Logged out successfully" });
  });

  app.get("/api/devices", requireUser, async (c) => {
    const devices = await listDevicesForUser(c.env.DB, c.get("user").id);
    return c.json(devices.map(toPublicDevice));
  });

  app.get("/api/deliveries", requireUser, async (c) => {
    return c.json(await listRecentDeliveriesForUser(c.env.DB, c.get("user").id));
  });

  app.post("/api/device/register", requireUser, rateLimit("device"), async (c) => {
    const body = await readJson(c);
    const code = normalizeOneTimeCode(body?.oneTimeCode);
    if (!code) return jsonError(c, 400, "One-time code must be exactly 8 letters");
    const user = c.get("user");

    let deviceToken: string;
    try {
      deviceToken = await getRemarkable(c.env).registerDevice(code);
    } catch (err) {
      if (err instanceof RemarkableAuthError) return jsonError(c, 400, err.message);
      console.error(JSON.stringify({ msg: "remarkable_register_failed", userId: user.id, error: String(err) }));
      return jsonError(c, 502, "Could not reach the reMarkable cloud, please try again");
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const emailId = generateEmailIdentifier(c.env.EMAIL_DOMAIN || "in.sendvia.me");
      const device = await createDevice(c.env.DB, user.id, deviceToken, emailId);
      if (device) {
        return c.json({ message: "Device registered successfully", emailId: device.email_id, device: toPublicDevice(device) }, 201);
      }
    }
    return jsonError(c, 500, "Could not allocate a unique delivery address");
  });

  app.post("/api/device/:id/reconnect", requireUser, rateLimit("device"), async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id <= 0) return jsonError(c, 404, "Device not found");
    const user = c.get("user");
    const device = await getDeviceForUser(c.env.DB, id, user.id);
    if (!device) return jsonError(c, 404, "Device not found");
    const body = await readJson(c);
    const code = normalizeOneTimeCode(body?.oneTimeCode);
    if (!code) return jsonError(c, 400, "One-time code must be exactly 8 letters");

    let deviceToken: string;
    try {
      deviceToken = await getRemarkable(c.env).registerDevice(code);
    } catch (err) {
      if (err instanceof RemarkableAuthError) return jsonError(c, 400, err.message);
      console.error(JSON.stringify({ msg: "remarkable_reconnect_failed", userId: user.id, error: String(err) }));
      return jsonError(c, 502, "Could not reach the reMarkable cloud, please try again");
    }
    await updateDeviceToken(c.env.DB, id, user.id, deviceToken);
    return c.json({ message: "Device reconnected successfully", emailId: device.email_id });
  });

  app.delete("/api/device/:id", requireUser, async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id <= 0) return jsonError(c, 404, "Device not found");
    const deleted = await deleteDeviceForUser(c.env.DB, id, c.get("user").id);
    if (!deleted) return jsonError(c, 404, "Device not found");
    return c.json({ message: "Device deleted successfully" });
  });

  app.all("/api/*", (c) => jsonError(c, 404, "Not found"));

  // Anything else is a static asset / SPA route.
  app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

  return app;
}
