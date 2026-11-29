import { describe, expect, it } from "vitest";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  hashPassword,
  hmacSign,
  hmacVerify,
  PBKDF2_ITERATIONS,
  randomToken,
  sha256Hex,
  timingSafeEqual,
  timingSafeEqualString,
  verifyPassword,
} from "../src/lib/crypto";

describe("password hashing (PBKDF2)", () => {
  it("hashes with the expected format and verifies the right password", async () => {
    const hash = await hashPassword("super-secret-password");
    expect(hash).toMatch(/^pbkdf2_sha256\$100000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(await verifyPassword("super-secret-password", hash)).toBe(true);
  });

  it("rejects the wrong password", async () => {
    const hash = await hashPassword("super-secret-password", 1000);
    expect(await verifyPassword("super-secret-passwore", hash)).toBe(false);
    expect(await verifyPassword("", hash)).toBe(false);
  });

  it("uses a unique salt per hash", async () => {
    const [a, b] = await Promise.all([hashPassword("same", 1000), hashPassword("same", 1000)]);
    expect(a).not.toEqual(b);
  });

  it("rejects malformed or tampered hashes without throwing", async () => {
    const hash = await hashPassword("pw-123456", 1000);
    const parts = hash.split("$");
    expect(await verifyPassword("pw-123456", "not-a-hash")).toBe(false);
    expect(await verifyPassword("pw-123456", `scrypt$1000$${parts[2]}$${parts[3]}`)).toBe(false);
    expect(await verifyPassword("pw-123456", `pbkdf2_sha256$abc$${parts[2]}$${parts[3]}`)).toBe(false);
    expect(await verifyPassword("pw-123456", `pbkdf2_sha256$1000$${parts[2]}$`)).toBe(false);
    expect(await verifyPassword("pw-123456", `pbkdf2_sha256$1000$!!$${parts[3]}`)).toBe(false);
    const flipped = parts[3]!.startsWith("A") ? `B${parts[3]!.slice(1)}` : `A${parts[3]!.slice(1)}`;
    expect(await verifyPassword("pw-123456", `${parts[0]}$${parts[1]}$${parts[2]}$${flipped}`)).toBe(false);
  });

  it("refuses iteration counts above the Workers PBKDF2 limit", async () => {
    const hash = await hashPassword("pw-123456", 1000);
    const tooMany = hash.replace("$1000$", `$${PBKDF2_ITERATIONS + 1}$`);
    expect(await verifyPassword("pw-123456", tooMany)).toBe(false);
  });

  it("does not match a legacy scrypt hash from the old Express app", async () => {
    expect(await verifyPassword("password123", "deadbeef.cafebabe")).toBe(false);
  });
});

describe("timing-safe comparison and encoding helpers", () => {
  it("compares byte arrays and strings", () => {
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
    expect(timingSafeEqualString("abc", "abc")).toBe(true);
    expect(timingSafeEqualString("abc", "abd")).toBe(false);
  });

  it("round-trips base64url", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(37));
    const encoded = bytesToBase64Url(bytes);
    expect(encoded).not.toMatch(/[+/=]/);
    expect(base64UrlToBytes(encoded)).toEqual(bytes);
    expect(() => base64UrlToBytes("a+b")).toThrow();
  });

  it("generates unique random tokens of the requested size", () => {
    const tokens = new Set(Array.from({ length: 50 }, () => randomToken(32)));
    expect(tokens.size).toBe(50);
    expect(base64UrlToBytes([...tokens][0]!).byteLength).toBe(32);
  });

  it("signs and verifies HMACs", async () => {
    const sig = await hmacSign("secret", "payload");
    expect(await hmacVerify("secret", "payload", sig)).toBe(true);
    expect(await hmacVerify("secret", "payload2", sig)).toBe(false);
    expect(await hmacVerify("other", "payload", sig)).toBe(false);
    expect(await hmacVerify("secret", "payload", "***")).toBe(false);
  });

  it("computes SHA-256 hex digests", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
