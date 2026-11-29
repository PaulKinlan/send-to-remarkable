import { env } from "cloudflare:workers";
import { createApp, type AppDeps } from "../src/app";
import { createDevice, createUser } from "../src/db";
import type { IncomingEmail } from "../src/email-handler";
import { hashPassword } from "../src/lib/crypto";
import type { Mailer } from "../src/mailer";
import type { RemarkableService, UploadFile } from "../src/remarkable";

export const ORIGIN = "https://sendvia.me";
let counter = 0;

export function uniqueEmail(prefix = "user"): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}-${crypto.randomUUID().slice(0, 8)}@example.com`;
}

export function randomIp(): string {
  const b = crypto.getRandomValues(new Uint8Array(3));
  return `10.${b[0]}.${b[1]}.${b[2]}`;
}

export class FakeRemarkable implements RemarkableService {
  uploads: { deviceToken: string; file: UploadFile }[] = [];
  registeredCodes: string[] = [];
  uploadError: Error | null = null;
  registerError: Error | null = null;
  nextToken = "device-token-1";

  async registerDevice(code: string): Promise<string> {
    this.registeredCodes.push(code);
    if (this.registerError) throw this.registerError;
    return this.nextToken;
  }

  async upload(deviceToken: string, file: UploadFile): Promise<void> {
    if (this.uploadError) throw this.uploadError;
    this.uploads.push({ deviceToken, file });
  }
}

export class FakeMailer implements Mailer {
  sent: { to: string; link: string }[] = [];
  fail = false;
  async sendVerification(to: string, link: string) {
    if (this.fail) throw new Error("mail down");
    this.sent.push({ to, link });
  }
}

export function makeApp(deps: { remarkable?: FakeRemarkable; mailer?: FakeMailer } = {}) {
  const remarkable = deps.remarkable ?? new FakeRemarkable();
  const mailer = deps.mailer ?? new FakeMailer();
  const appDeps: AppDeps = { remarkable: () => remarkable, mailer: () => mailer };
  return { app: createApp(appDeps), remarkable, mailer };
}

/** Minimal browser-like client: keeps cookies and sends the CSRF header. */
export class TestClient {
  cookies = new Map<string, string>();
  ip = randomIp();
  constructor(private app: ReturnType<typeof createApp>) {}

  private store(res: Response) {
    for (const header of res.headers.getSetCookie()) {
      const [pair] = header.split(";");
      const idx = pair!.indexOf("=");
      const name = pair!.slice(0, idx);
      const value = pair!.slice(idx + 1);
      if (/Max-Age=0/i.test(header) || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async request(path: string, init: RequestInit & { json?: unknown; csrf?: boolean } = {}) {
    const headers = new Headers(init.headers);
    headers.set("CF-Connecting-IP", this.ip);
    const method = (init.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      if (!this.cookies.has("__Host-sendvia_csrf")) await this.request("/api/csrf");
      if (init.csrf !== false) headers.set("X-CSRF-Token", this.cookies.get("__Host-sendvia_csrf") ?? "");
      if (!headers.has("Origin")) headers.set("Origin", ORIGIN);
    }
    if (this.cookies.size) headers.set("Cookie", this.cookieHeader());
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(init.json);
    }
    const res = await this.app.request(`${ORIGIN}${path}`, { ...init, method, headers, body }, env);
    this.store(res);
    return res;
  }
}

export async function seedUser(opts: { email?: string; password?: string; verified?: boolean } = {}) {
  const email = opts.email ?? uniqueEmail();
  const password = opts.password ?? "correct horse battery";
  const user = await createUser(env.DB, email, await hashPassword(password, 1000), opts.verified ?? true);
  if (!user) throw new Error("seed failed");
  return { user, email, password };
}

export async function seedDevice(userId: number, token = "device-token-xyz") {
  const emailId = `test-${crypto.randomUUID().slice(0, 8)}@in.sendvia.me`;
  const device = await createDevice(env.DB, userId, token, emailId);
  if (!device) throw new Error("seed device failed");
  return device;
}

export function fakeMessage(from: string, to: string, raw: string | Uint8Array) {
  const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : raw;
  const msg: IncomingEmail & { rejected: string | null } = {
    from,
    to,
    rawSize: bytes.byteLength,
    raw: new Response(bytes).body!,
    rejected: null,
    setReject(reason: string) {
      this.rejected = reason;
    },
  };
  return msg;
}

export function b64(bytes: Uint8Array | string): string {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let bin = "";
  for (const b of data) bin += String.fromCharCode(b);
  return btoa(bin).replace(/.{1,76}/g, "$&\r\n");
}

export const FAKE_PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

export function rawEmail(opts: {
  from: string;
  to: string;
  subject?: string;
  text?: string;
  html?: string;
  attachments?: { filename: string; type: string; content: Uint8Array }[];
}): string {
  const boundary = "b1_" + crypto.randomUUID().replace(/-/g, "");
  const alt = "b2_" + crypto.randomUUID().replace(/-/g, "");
  const lines = [
    `From: Sender <${opts.from}>`,
    `To: ${opts.to}`,
    `Subject: ${opts.subject ?? "Test"}`,
    "Message-ID: <test@example.com>",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    "",
  ];
  if (opts.text !== undefined) {
    lines.push(`--${alt}`, "Content-Type: text/plain; charset=utf-8", "", opts.text);
  }
  if (opts.html !== undefined) {
    lines.push(`--${alt}`, "Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64", "", b64(opts.html));
  }
  lines.push(`--${alt}--`);
  for (const att of opts.attachments ?? []) {
    lines.push(
      `--${boundary}`,
      `Content-Type: ${att.type}; name="${att.filename}"`,
      `Content-Disposition: attachment; filename="${att.filename}"`,
      "Content-Transfer-Encoding: base64",
      "",
      b64(att.content),
    );
  }
  lines.push(`--${boundary}--`, "");
  return lines.join("\r\n");
}
