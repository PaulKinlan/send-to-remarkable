import { describe, expect, it } from "vitest";
import {
  checkCsrf,
  clearSessionCookie,
  createCsrfToken,
  createSessionToken,
  CSRF_COOKIE,
  csrfCookie,
  isValidCsrfToken,
  parseCookies,
  sessionCookie,
  verifySessionToken,
} from "../src/lib/session";

const SECRET = "unit-test-secret-unit-test-secret-1234";

describe("signed session tokens", () => {
  it("round-trips a session", async () => {
    const token = await createSessionToken(SECRET, 42, 1_000, 60);
    expect(await verifySessionToken(SECRET, token, 1_010)).toEqual({ userId: 42, expiresAt: 1_060 });
  });

  it("rejects expired sessions", async () => {
    const token = await createSessionToken(SECRET, 42, 1_000, 60);
    expect(await verifySessionToken(SECRET, token, 1_060)).toBeNull();
  });

  it("rejects tampered user ids, expiry and signatures", async () => {
    const token = await createSessionToken(SECRET, 42, 1_000, 60);
    const parts = token.split(".");
    expect(await verifySessionToken(SECRET, [parts[0], "43", ...parts.slice(2)].join("."), 1_010)).toBeNull();
    expect(await verifySessionToken(SECRET, [parts[0], parts[1], "999999", ...parts.slice(3)].join("."), 1_010)).toBeNull();
    expect(await verifySessionToken(SECRET, `${token.slice(0, -2)}xx`, 1_010)).toBeNull();
    expect(await verifySessionToken("another-secret-another-secret-12345", token, 1_010)).toBeNull();
  });

  it("rejects garbage tokens", async () => {
    for (const bad of [null, undefined, "", "a.b.c", "v2.1.2.3.4", "v1.x.2.n.sig", "v1.1.2..sig"]) {
      expect(await verifySessionToken(SECRET, bad)).toBeNull();
    }
  });

  it("requires a strong SESSION_SECRET", async () => {
    await expect(createSessionToken(undefined, 1)).rejects.toThrow(/SESSION_SECRET/);
    await expect(createSessionToken("short", 1)).rejects.toThrow(/SESSION_SECRET/);
  });

  it("serialises cookies with secure attributes", () => {
    const cookie = sessionCookie("abc");
    expect(cookie).toContain("__Host-sendvia_session=abc");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(clearSessionCookie()).toContain("Max-Age=0");
    expect(csrfCookie("t")).not.toContain("HttpOnly");
  });

  it("parses cookie headers", () => {
    expect(parseCookies("a=1; b=two; a=3; bad; c=")).toEqual({ a: "1", b: "two", c: "" });
    expect(parseCookies(null)).toEqual({});
  });
});

describe("CSRF protection", () => {
  const origins = ["https://sendvia.me"];

  async function req(headers: Record<string, string>) {
    return new Request("https://sendvia.me/api/logout", { method: "POST", headers });
  }

  it("validates signed CSRF tokens", async () => {
    const token = await createCsrfToken(SECRET);
    expect(await isValidCsrfToken(SECRET, token)).toBe(true);
    expect(await isValidCsrfToken(SECRET, `${token}x`)).toBe(false);
    expect(await isValidCsrfToken(SECRET, "forged.value")).toBe(false);
    expect(await isValidCsrfToken(SECRET, "nodot")).toBe(false);
  });

  it("accepts a matching same-origin double-submit", async () => {
    const token = await createCsrfToken(SECRET);
    const r = await req({ Origin: "https://sendvia.me", Cookie: `${CSRF_COOKIE}=${token}`, "X-CSRF-Token": token });
    expect(await checkCsrf(SECRET, r, origins)).toBeNull();
  });

  it("rejects cross-origin requests", async () => {
    const token = await createCsrfToken(SECRET);
    const r = await req({ Origin: "https://evil.example", Cookie: `${CSRF_COOKIE}=${token}`, "X-CSRF-Token": token });
    expect(await checkCsrf(SECRET, r, origins)).toBe("origin");
    const r2 = await req({ "Sec-Fetch-Site": "cross-site", Cookie: `${CSRF_COOKIE}=${token}`, "X-CSRF-Token": token });
    expect(await checkCsrf(SECRET, r2, origins)).toBe("origin");
  });

  it("rejects missing, mismatched and forged tokens", async () => {
    const token = await createCsrfToken(SECRET);
    const other = await createCsrfToken(SECRET);
    expect(await checkCsrf(SECRET, await req({ Cookie: `${CSRF_COOKIE}=${token}` }), origins)).toBe("missing");
    expect(await checkCsrf(SECRET, await req({ "X-CSRF-Token": token }), origins)).toBe("missing");
    expect(
      await checkCsrf(SECRET, await req({ Cookie: `${CSRF_COOKIE}=${token}`, "X-CSRF-Token": other }), origins),
    ).toBe("mismatch");
    expect(
      await checkCsrf(SECRET, await req({ Cookie: `${CSRF_COOKIE}=forged.sig`, "X-CSRF-Token": "forged.sig" }), origins),
    ).toBe("invalid");
  });
});
