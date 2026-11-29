import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getUserByEmail, setVerificationToken } from "../src/db";
import { sha256Hex } from "../src/lib/crypto";
import { RemarkableAuthError } from "../src/remarkable";
import { FakeMailer, FakeRemarkable, makeApp, ORIGIN, seedDevice, seedUser, TestClient, uniqueEmail } from "./helpers";

async function loggedInClient(opts: { remarkable?: FakeRemarkable; mailer?: FakeMailer } = {}) {
  const { app, remarkable, mailer } = makeApp(opts);
  const seeded = await seedUser();
  const client = new TestClient(app);
  const res = await client.request("/api/login", { method: "POST", json: { email: seeded.email, password: seeded.password } });
  expect(res.status).toBe(200);
  return { app, client, remarkable, mailer, ...seeded };
}

describe("worker fetch entrypoint", () => {
  it("serves /api/health through the default export", async () => {
    const res = await exports.default.fetch("https://sendvia.me/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("returns JSON 404 for unknown API routes", async () => {
    const res = await exports.default.fetch("https://sendvia.me/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });
});

describe("CSRF enforcement on the API", () => {
  it("issues a signed CSRF cookie on GET and returns it from /api/csrf", async () => {
    const { app } = makeApp();
    const client = new TestClient(app);
    const res = await client.request("/api/csrf");
    const { token } = (await res.json()) as { token: string };
    expect(token).toBe(client.cookies.get("__Host-sendvia_csrf"));
    const setCookie = res.headers.get("Set-Cookie")!;
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    // Existing valid token is reused, not rotated.
    const again = await client.request("/api/csrf");
    expect(((await again.json()) as { token: string }).token).toBe(token);
    expect(again.headers.get("Set-Cookie")).toBeNull();
  });

  it("rejects state-changing requests without the CSRF header", async () => {
    const { app } = makeApp();
    const client = new TestClient(app);
    const res = await client.request("/api/logout", { method: "POST", csrf: false });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "CSRF check failed (missing)" });
  });

  it("rejects cross-origin requests even with a valid token", async () => {
    const { app } = makeApp();
    const client = new TestClient(app);
    const res = await client.request("/api/login", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
      json: { email: "a@example.com", password: "whatever1" },
    });
    expect(res.status).toBe(403);
  });
});

describe("registration, verification and login", () => {
  it("registers, sends a verification link, verifies and logs in", async () => {
    const { app, mailer } = makeApp();
    const client = new TestClient(app);
    const email = uniqueEmail("flow");

    const reg = await client.request("/api/register", { method: "POST", json: { email: email.toUpperCase(), password: "password123" } });
    expect(reg.status).toBe(201);
    expect(await reg.json()).toMatchObject({ requiresVerification: true });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]!.to).toBe(email);
    const link = new URL(mailer.sent[0]!.link);
    expect(link.origin).toBe(ORIGIN);
    expect(link.pathname).toBe("/api/verify-email");

    // Token is stored hashed, never in plaintext.
    const row = await getUserByEmail(env.DB, email);
    expect(row!.verification_token_hash).toBe(await sha256Hex(link.searchParams.get("token")!));
    expect(row!.password_hash).toMatch(/^pbkdf2_sha256\$/);

    const early = await client.request("/api/login", { method: "POST", json: { email, password: "password123" } });
    expect(early.status).toBe(403);
    expect(await early.json()).toEqual({ error: "Please verify your email address first" });

    const verify = await client.request(`${link.pathname}${link.search}`);
    expect(verify.status).toBe(302);
    expect(verify.headers.get("Location")).toBe("/dashboard?verified=true");

    const login = await client.request("/api/login", { method: "POST", json: { email, password: "password123" } });
    expect(login.status).toBe(200);
    const user = (await login.json()) as Record<string, unknown>;
    expect(user).toMatchObject({ email, emailValidated: true });
    expect(user).not.toHaveProperty("password_hash");
    const cookie = login.headers.getSetCookie().find((c) => c.startsWith("__Host-sendvia_session="))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);

    const me = await client.request("/api/user");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ email });

    const logout = await client.request("/api/logout", { method: "POST" });
    expect(logout.status).toBe(200);
    expect((await client.request("/api/user")).status).toBe(401);
  });

  it("validates registration input and duplicate accounts", async () => {
    const { app } = makeApp();
    const client = new TestClient(app);
    const bad = await client.request("/api/register", { method: "POST", json: { email: "nope", password: "password123" } });
    expect(bad.status).toBe(400);
    const short = await client.request("/api/register", { method: "POST", json: { email: uniqueEmail(), password: "short" } });
    expect(short.status).toBe(400);
    const notJson = await client.request("/api/register", { method: "POST", body: "email=a", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    expect(notJson.status).toBe(415);
    const { email } = await seedUser();
    const dup = await client.request("/api/register", { method: "POST", json: { email, password: "password123" } });
    expect(dup.status).toBe(409);
  });

  it("reports when the verification email could not be sent", async () => {
    const mailer = new FakeMailer();
    mailer.fail = true;
    const { app } = makeApp({ mailer });
    const res = await new TestClient(app).request("/api/register", { method: "POST", json: { email: uniqueEmail(), password: "password123" } });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ emailError: true });
  });

  it("resends verification only for unverified accounts, with a uniform response", async () => {
    const { app, mailer } = makeApp();
    const client = new TestClient(app);
    const unverified = await seedUser({ verified: false });
    const verified = await seedUser();
    const r1 = await client.request("/api/resend-verification", { method: "POST", json: { email: unverified.email } });
    const r2 = await client.request("/api/resend-verification", { method: "POST", json: { email: verified.email } });
    const r3 = await client.request("/api/resend-verification", { method: "POST", json: { email: uniqueEmail() } });
    expect([r1.status, r2.status, r3.status]).toEqual([200, 200, 200]);
    const bodies = await Promise.all([r1.json(), r2.json(), r3.json()]);
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
    expect(mailer.sent.map((m) => m.to)).toEqual([unverified.email]);
  });

  it("handles invalid and expired verification tokens", async () => {
    const { app } = makeApp();
    const client = new TestClient(app);
    expect((await client.request("/api/verify-email")).headers.get("Location")).toBe("/dashboard?verified=invalid");
    expect((await client.request("/api/verify-email?token=bogus")).headers.get("Location")).toBe("/dashboard?verified=invalid");
    const { user } = await seedUser({ verified: false });
    await setVerificationToken(env.DB, user.id, await sha256Hex("expired-token"), Math.floor(Date.now() / 1000) - 10);
    expect((await client.request("/api/verify-email?token=expired-token")).headers.get("Location")).toBe("/dashboard?verified=expired");
  });

  it("rejects bad credentials with a generic message", async () => {
    const { app } = makeApp();
    const client = new TestClient(app);
    const { email } = await seedUser();
    const wrongPw = await client.request("/api/login", { method: "POST", json: { email, password: "wrong-password" } });
    const noUser = await client.request("/api/login", { method: "POST", json: { email: uniqueEmail(), password: "wrong-password" } });
    expect(wrongPw.status).toBe(400);
    expect(noUser.status).toBe(400);
    expect(await wrongPw.json()).toEqual(await noUser.json());
  });

  it("rejects forged or tampered session cookies", async () => {
    const { client } = await loggedInClient();
    const token = client.cookies.get("__Host-sendvia_session")!;
    const parts = token.split(".");
    parts[1] = String(Number(parts[1]) + 1);
    client.cookies.set("__Host-sendvia_session", parts.join("."));
    expect((await client.request("/api/user")).status).toBe(401);
  });

  it("rate limits repeated login attempts per IP", async () => {
    const { app } = makeApp();
    const client = new TestClient(app);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await client.request("/api/login", { method: "POST", json: { email: "x@example.com", password: "bad-password" } });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });
});

describe("devices API", () => {
  it("requires authentication", async () => {
    const { app } = makeApp();
    const client = new TestClient(app);
    expect((await client.request("/api/devices")).status).toBe(401);
    expect((await client.request("/api/deliveries")).status).toBe(401);
    expect((await client.request("/api/device/register", { method: "POST", json: { oneTimeCode: "abcdefgh" } })).status).toBe(401);
    expect((await client.request("/api/device/1", { method: "DELETE" })).status).toBe(401);
  });

  it("registers a device with a unique delivery address and never exposes the token", async () => {
    const remarkable = new FakeRemarkable();
    remarkable.nextToken = "secret-device-token";
    const { client } = await loggedInClient({ remarkable });
    const res = await client.request("/api/device/register", { method: "POST", json: { oneTimeCode: " ABCDEFGH " } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { emailId: string };
    expect(body.emailId).toMatch(/^[a-z]+(-[a-z]+){4}@in\.sendvia\.me$/);
    expect(remarkable.registeredCodes).toEqual(["abcdefgh"]);

    const list = await client.request("/api/devices");
    const text = await list.text();
    expect(text).not.toContain("secret-device-token");
    const devices = JSON.parse(text) as { emailId: string; registered: boolean }[];
    expect(devices).toEqual([expect.objectContaining({ emailId: body.emailId, registered: true })]);
  });

  it("validates one-time codes and surfaces reMarkable errors", async () => {
    const remarkable = new FakeRemarkable();
    const { client } = await loggedInClient({ remarkable });
    expect((await client.request("/api/device/register", { method: "POST", json: { oneTimeCode: "abc" } })).status).toBe(400);
    remarkable.registerError = new RemarkableAuthError("The one-time code was rejected by reMarkable");
    const rejected = await client.request("/api/device/register", { method: "POST", json: { oneTimeCode: "abcdefgh" } });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({ error: "The one-time code was rejected by reMarkable" });
    remarkable.registerError = new Error("network");
    expect((await client.request("/api/device/register", { method: "POST", json: { oneTimeCode: "abcdefgh" } })).status).toBe(502);
  });

  it("reconnects and deletes only the caller's own devices", async () => {
    const remarkable = new FakeRemarkable();
    const { client, user } = await loggedInClient({ remarkable });
    const mine = await seedDevice(user.id, "old-token");
    const other = await seedUser();
    const theirs = await seedDevice(other.user.id);

    remarkable.nextToken = "fresh-token";
    const recon = await client.request(`/api/device/${mine.id}/reconnect`, { method: "POST", json: { oneTimeCode: "qwertyui" } });
    expect(recon.status).toBe(200);
    expect(await recon.json()).toMatchObject({ emailId: mine.email_id });
    const row = await env.DB.prepare("SELECT device_token FROM devices WHERE id = ?").bind(mine.id).first<{ device_token: string }>();
    expect(row!.device_token).toBe("fresh-token");

    expect((await client.request(`/api/device/${theirs.id}/reconnect`, { method: "POST", json: { oneTimeCode: "qwertyui" } })).status).toBe(404);
    expect((await client.request(`/api/device/${theirs.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await client.request(`/api/device/not-a-number`, { method: "DELETE" })).status).toBe(404);
    expect((await client.request(`/api/device/${mine.id}`, { method: "DELETE" })).status).toBe(200);
    expect(await (await client.request("/api/devices")).json()).toEqual([]);
  });

  it("lists recent deliveries for the user's devices", async () => {
    const { client, user } = await loggedInClient();
    const device = await seedDevice(user.id);
    await env.DB.prepare(
      "INSERT INTO deliveries (device_id, filename, content_type, size_bytes, status) VALUES (?, 'x.pdf', 'application/pdf', 5, 'delivered')",
    )
      .bind(device.id)
      .run();
    const res = await client.request("/api/deliveries");
    expect(await res.json()).toEqual([expect.objectContaining({ filename: "x.pdf", status: "delivered", emailId: device.email_id })]);
  });
});
