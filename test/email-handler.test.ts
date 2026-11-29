import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getDeviceByEmailId, listRecentDeliveriesForUser, markEmailVerified } from "../src/db";
import { documentsFromEmail, handleIncomingEmail } from "../src/email-handler";
import { parseEmail } from "../src/lib/mime";
import { RemarkableAuthError } from "../src/remarkable";
import worker from "../src/worker";
import { FAKE_PDF, FakeRemarkable, fakeMessage, rawEmail, seedDevice, seedUser } from "./helpers";

const td = new TextDecoder();

async function setup(opts: { verified?: boolean } = {}) {
  const { user, email } = await seedUser({ verified: opts.verified ?? true });
  const device = await seedDevice(user.id, "tok-" + user.id);
  return { user, email, device, remarkable: new FakeRemarkable() };
}

describe("email() handler", () => {
  it("uploads PDF and EPUB attachments and records deliveries", async () => {
    const { user, email, device, remarkable } = await setup();
    const raw = rawEmail({
      from: email,
      to: device.email_id,
      subject: "Docs",
      text: "see attached",
      attachments: [
        { filename: "paper.pdf", type: "application/pdf", content: FAKE_PDF },
        { filename: "novel.epub", type: "application/octet-stream", content: new Uint8Array([80, 75, 3, 4]) },
        { filename: "photo.jpg", type: "image/jpeg", content: new Uint8Array([1, 2, 3]) },
      ],
    });
    const msg = fakeMessage(email, device.email_id, raw);
    const outcome = await handleIncomingEmail(msg, env, { remarkable });

    expect(msg.rejected).toBeNull();
    expect(outcome).toEqual({ status: "delivered", delivered: ["paper.pdf", "novel.epub"], failed: [] });
    expect(remarkable.uploads.map((u) => [u.deviceToken, u.file.filename, u.file.contentType])).toEqual([
      [device.device_token, "paper.pdf", "application/pdf"],
      [device.device_token, "novel.epub", "application/epub+zip"],
    ]);
    expect(remarkable.uploads[0]!.file.content).toEqual(FAKE_PDF);

    const deliveries = await listRecentDeliveriesForUser(env.DB, user.id);
    expect(deliveries.map((d) => [d.filename, d.status])).toEqual(
      expect.arrayContaining([["paper.pdf", "delivered"], ["novel.epub", "delivered"]]),
    );
  });

  it("converts an HTML email into a cleaned EPUB article", async () => {
    const { email, device, remarkable } = await setup();
    const html = `<html><body><div>Nav</div><article><h1>Big story</h1>${"<p>Readable paragraph with plenty of words to read on paper. </p>".repeat(10)}<script>evil()</script></article></body></html>`;
    const msg = fakeMessage(email, device.email_id, rawEmail({ from: email, to: device.email_id, subject: "Newsletter #5", html }));
    const outcome = await handleIncomingEmail(msg, env, { remarkable });
    expect(outcome.status).toBe("delivered");
    const upload = remarkable.uploads[0]!.file;
    expect(upload.filename).toBe("Newsletter #5.epub");
    expect(upload.contentType).toBe("application/epub+zip");
    const text = td.decode(upload.content);
    expect(text.startsWith("PK")).toBe(true);
    expect(text).toContain("mimetypeapplication/epub+zip");
    expect(text).toContain("Readable paragraph");
    expect(text).not.toContain("evil()");
  });

  it("converts a plain-text email into an EPUB", async () => {
    const { email, device, remarkable } = await setup();
    const raw = `From: ${email}\r\nTo: ${device.email_id}\r\nSubject: Notes\r\n\r\nFirst line\r\n\r\nSecond para\r\n`;
    const outcome = await handleIncomingEmail(fakeMessage(email, device.email_id, raw), env, { remarkable });
    expect(outcome.status).toBe("delivered");
    expect(td.decode(remarkable.uploads[0]!.file.content)).toContain("<p>Second para</p>");
  });

  it("matches recipient and sender case-insensitively", async () => {
    const { email, device, remarkable } = await setup();
    const raw = rawEmail({ from: email, to: device.email_id, text: "hi" });
    const msg = fakeMessage(email.toUpperCase(), device.email_id.toUpperCase(), raw);
    expect((await handleIncomingEmail(msg, env, { remarkable })).status).toBe("delivered");
  });

  it("rejects unknown recipients", async () => {
    const { email, remarkable } = await setup();
    const msg = fakeMessage(email, "nobody-here@in.sendvia.me", rawEmail({ from: email, to: "x", text: "hi" }));
    expect(await handleIncomingEmail(msg, env, { remarkable })).toEqual({ status: "rejected", reason: "Unknown recipient address" });
    expect(msg.rejected).toBe("Unknown recipient address");
  });

  it("rejects senders that are not the device owner", async () => {
    const { device, remarkable } = await setup();
    const msg = fakeMessage("attacker@evil.example", device.email_id, rawEmail({ from: "attacker@evil.example", to: device.email_id, text: "hi" }));
    await handleIncomingEmail(msg, env, { remarkable });
    expect(msg.rejected).toMatch(/not authorized/);
    expect(remarkable.uploads).toHaveLength(0);
  });

  it("ignores a spoofed From: header when the envelope sender differs", async () => {
    const { email, device, remarkable } = await setup();
    const msg = fakeMessage("attacker@evil.example", device.email_id, rawEmail({ from: email, to: device.email_id, text: "hi" }));
    await handleIncomingEmail(msg, env, { remarkable });
    expect(msg.rejected).toMatch(/not authorized/);
  });

  it("rejects owners whose email is not verified", async () => {
    const { user, email, device, remarkable } = await setup({ verified: false });
    const msg = fakeMessage(email, device.email_id, rawEmail({ from: email, to: device.email_id, text: "hi" }));
    await handleIncomingEmail(msg, env, { remarkable });
    expect(msg.rejected).toMatch(/not authorized/);
    await markEmailVerified(env.DB, user.id);
    const msg2 = fakeMessage(email, device.email_id, rawEmail({ from: email, to: device.email_id, text: "hi" }));
    expect((await handleIncomingEmail(msg2, env, { remarkable })).status).toBe("delivered");
  });

  it("rejects emails without usable content", async () => {
    const { email, device, remarkable } = await setup();
    const raw = rawEmail({
      from: email,
      to: device.email_id,
      html: "<p>   </p>",
      attachments: [{ filename: "pic.png", type: "image/png", content: new Uint8Array([1]) }],
    });
    const msg = fakeMessage(email, device.email_id, raw);
    await handleIncomingEmail(msg, env, { remarkable });
    expect(msg.rejected).toMatch(/No PDF, EPUB/);
  });

  it("rejects oversized messages before reading them", async () => {
    const { email, device, remarkable } = await setup();
    const msg = fakeMessage(email, device.email_id, "x");
    Object.defineProperty(msg, "rawSize", { value: 30 * 1024 * 1024 });
    await handleIncomingEmail(msg, env, { remarkable });
    expect(msg.rejected).toBe("Message is too large");
  });

  it("bounces and records a failure when the upload fails", async () => {
    const { user, email, device, remarkable } = await setup();
    remarkable.uploadError = new Error("cloud down");
    const raw = rawEmail({ from: email, to: device.email_id, attachments: [{ filename: "a.pdf", type: "application/pdf", content: FAKE_PDF }] });
    const msg = fakeMessage(email, device.email_id, raw);
    await handleIncomingEmail(msg, env, { remarkable });
    expect(msg.rejected).toMatch(/Delivery to the reMarkable cloud failed/);
    const [delivery] = await listRecentDeliveriesForUser(env.DB, user.id);
    expect(delivery).toMatchObject({ filename: "a.pdf", status: "failed", error: "cloud down" });
  });

  it("marks the device unregistered when the reMarkable token is revoked", async () => {
    const { email, device, remarkable } = await setup();
    remarkable.uploadError = new RemarkableAuthError("Device token is no longer valid");
    const raw = rawEmail({ from: email, to: device.email_id, attachments: [{ filename: "a.pdf", type: "application/pdf", content: FAKE_PDF }] });
    const msg = fakeMessage(email, device.email_id, raw);
    await handleIncomingEmail(msg, env, { remarkable });
    expect(msg.rejected).toMatch(/reconnected/);
    expect((await getDeviceByEmailId(env.DB, device.email_id))!.registered).toBe(0);

    // Further mail is rejected until the device is reconnected.
    remarkable.uploadError = null;
    const msg2 = fakeMessage(email, device.email_id, raw);
    await handleIncomingEmail(msg2, env, { remarkable });
    expect(msg2.rejected).toMatch(/needs to be reconnected/);
  });

  it("reports partial delivery when some uploads fail", async () => {
    const { email, device } = await setup();
    let calls = 0;
    const remarkable = new FakeRemarkable();
    remarkable.upload = async () => {
      calls += 1;
      if (calls === 2) throw new Error("flaky");
    };
    const raw = rawEmail({
      from: email,
      to: device.email_id,
      attachments: [
        { filename: "1.pdf", type: "application/pdf", content: FAKE_PDF },
        { filename: "2.pdf", type: "application/pdf", content: FAKE_PDF },
      ],
    });
    const msg = fakeMessage(email, device.email_id, raw);
    expect(await handleIncomingEmail(msg, env, { remarkable })).toEqual({ status: "partial", delivered: ["1.pdf"], failed: ["2.pdf"] });
    expect(msg.rejected).toBeNull();
  });

  it("worker.email() rejects with a generic error instead of throwing", async () => {
    const msg = fakeMessage("a@example.com", "unknown@in.sendvia.me", "Subject: x\r\n\r\nhi");
    await worker.email(msg as unknown as ForwardableEmailMessage, env, {} as ExecutionContext);
    expect(msg.rejected).toBe("Unknown recipient address");
  });
});

describe("documentsFromEmail", () => {
  it("converts attached .html files and caps the number of documents", () => {
    const raw = rawEmail({
      from: "a@example.com",
      to: "b@in.sendvia.me",
      subject: "Bundle",
      attachments: [
        { filename: "page.html", type: "text/html", content: new TextEncoder().encode("<p>Saved page</p>") },
        ...Array.from({ length: 5 }, (_, i) => ({ filename: `${i}.pdf`, type: "application/pdf", content: FAKE_PDF })),
      ],
    });
    const docs = documentsFromEmail(parseEmail(raw), 3);
    expect(docs.map((d) => d.filename)).toEqual(["page.epub", "0.pdf", "1.pdf"]);
    expect(docs[0]!.contentType).toBe("application/epub+zip");
  });

  it("prefers attachments over the body", () => {
    const raw = rawEmail({
      from: "a@example.com",
      to: "b@in.sendvia.me",
      html: "<p>see attached</p>",
      attachments: [{ filename: "x.pdf", type: "application/pdf", content: FAKE_PDF }],
    });
    expect(documentsFromEmail(parseEmail(raw)).map((d) => d.filename)).toEqual(["x.pdf"]);
  });
});
