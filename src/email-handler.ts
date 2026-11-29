/**
 * Cloudflare Email Routing handler: <words>@in.sendvia.me -> reMarkable cloud.
 *
 * 1. Resolve the recipient address to a registered device.
 * 2. Authorize the SMTP envelope sender: it must be the device owner's
 *    verified account email (`message.from` is set by Email Routing from the
 *    SMTP MAIL FROM and cannot be forged via headers).
 * 3. Parse the MIME message, extract PDF/EPUB attachments, or convert the
 *    HTML/plain-text body (or attached .html files) into a clean EPUB article.
 * 4. Upload each document and record the outcome in D1.
 */
import { cleanHtmlArticle, textToXhtml } from "./lib/article";
import { buildEpub } from "./lib/epub";
import { extractAddress, parseEmail, type ParsedAttachment, type ParsedEmail } from "./lib/mime";
import {
  getDeviceByEmailId,
  getUserById,
  markDeviceUnregistered,
  normalizeEmail,
  recordDelivery,
} from "./db";
import { RemarkableAuthError, type RemarkableService, type UploadFile } from "./remarkable";

/** Email Routing's maximum message size. */
export const MAX_EMAIL_BYTES = 25 * 1024 * 1024;

export interface IncomingEmail {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
}

export interface EmailHandlerDeps {
  remarkable: RemarkableService;
}

export type EmailOutcome =
  | { status: "rejected"; reason: string }
  | { status: "delivered" | "partial"; delivered: string[]; failed: string[] };

function reject(message: IncomingEmail, reason: string, extra: Record<string, unknown> = {}): EmailOutcome {
  console.log(JSON.stringify({ msg: "email_rejected", reason, to: message.to, ...extra }));
  message.setReject(reason);
  return { status: "rejected", reason };
}

const PDF = "application/pdf";
const EPUB = "application/epub+zip";

function classifyAttachment(att: ParsedAttachment): "pdf" | "epub" | "html" | null {
  const name = att.filename.toLowerCase();
  if (att.mimeType === PDF || name.endsWith(".pdf")) return "pdf";
  if (att.mimeType === EPUB || name.endsWith(".epub")) return "epub";
  if (att.disposition === "attachment" && (att.mimeType === "text/html" || /\.html?$/.test(name))) return "html";
  return null;
}

function safeFilename(name: string, ext: "pdf" | "epub"): string {
  const base = name.replace(/\.(pdf|epub|html?)$/i, "").trim() || "Document";
  return `${base}.${ext}`;
}

function articleToEpub(html: string, title: string): UploadFile {
  const article = cleanHtmlArticle(html, title);
  const epubTitle = article.title || title || "Email";
  return {
    filename: safeFilename(epubTitle, "epub"),
    contentType: EPUB,
    content: buildEpub({ title: epubTitle, author: article.byline, bodyXhtml: article.xhtml }),
  };
}

/** Decide which documents an email should produce. Exported for tests. */
export function documentsFromEmail(email: ParsedEmail, maxDocuments = 10): UploadFile[] {
  const subject = email.subject || "Email";
  const docs: UploadFile[] = [];
  for (const att of email.attachments) {
    const kind = classifyAttachment(att);
    if (kind === "pdf") {
      docs.push({ filename: safeFilename(att.filename, "pdf"), contentType: PDF, content: att.content });
    } else if (kind === "epub") {
      docs.push({ filename: safeFilename(att.filename, "epub"), contentType: EPUB, content: att.content });
    } else if (kind === "html") {
      const html = new TextDecoder().decode(att.content);
      docs.push(articleToEpub(html, att.filename.replace(/\.html?$/i, "") || subject));
    }
  }
  if (docs.length === 0) {
    if (email.html && email.html.replace(/<[^>]*>/g, "").trim()) {
      docs.push(articleToEpub(email.html, subject));
    } else if (email.text && email.text.trim()) {
      docs.push({
        filename: safeFilename(subject, "epub"),
        contentType: EPUB,
        content: buildEpub({ title: subject, bodyXhtml: textToXhtml(email.text) }),
      });
    }
  }
  return docs.slice(0, maxDocuments);
}

export async function handleIncomingEmail(
  message: IncomingEmail,
  env: Env,
  deps: EmailHandlerDeps,
): Promise<EmailOutcome> {
  const recipient = extractAddress(message.to);
  const sender = extractAddress(message.from);
  if (!recipient || !sender) return reject(message, "Invalid sender or recipient address");

  const device = await getDeviceByEmailId(env.DB, recipient);
  if (!device) return reject(message, "Unknown recipient address");

  const owner = await getUserById(env.DB, device.user_id);
  if (!owner || owner.email_validated !== 1 || normalizeEmail(owner.email) !== sender) {
    return reject(message, "Sender is not authorized to deliver to this address", { deviceId: device.id });
  }
  if (device.registered !== 1) {
    return reject(message, "This reMarkable device needs to be reconnected at sendvia.me");
  }
  if (message.rawSize > MAX_EMAIL_BYTES) return reject(message, "Message is too large");

  // message.raw is single-use: buffer it once.
  const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
  const parsed = parseEmail(raw);
  const maxDocs = Math.max(1, Number(env.MAX_ATTACHMENTS_PER_EMAIL) || 10);
  const docs = documentsFromEmail(parsed, maxDocs);
  if (docs.length === 0) return reject(message, "No PDF, EPUB or readable content found in the email");

  const delivered: string[] = [];
  const failed: string[] = [];
  let authFailed = false;
  for (const doc of docs) {
    try {
      if (authFailed) throw new RemarkableAuthError("Device token is no longer valid");
      await deps.remarkable.upload(device.device_token, doc);
      delivered.push(doc.filename);
      await recordDelivery(env.DB, {
        deviceId: device.id,
        filename: doc.filename,
        contentType: doc.contentType,
        sizeBytes: doc.content.byteLength,
        status: "delivered",
      });
    } catch (err) {
      failed.push(doc.filename);
      const error = err instanceof Error ? err.message : String(err);
      if (err instanceof RemarkableAuthError && !authFailed) {
        authFailed = true;
        await markDeviceUnregistered(env.DB, device.id);
      }
      console.error(JSON.stringify({ msg: "upload_failed", deviceId: device.id, filename: doc.filename, error }));
      await recordDelivery(env.DB, {
        deviceId: device.id,
        filename: doc.filename,
        contentType: doc.contentType,
        sizeBytes: doc.content.byteLength,
        status: "failed",
        error,
      });
    }
  }

  console.log(JSON.stringify({ msg: "email_processed", deviceId: device.id, delivered: delivered.length, failed: failed.length }));
  if (delivered.length === 0) {
    return reject(
      message,
      authFailed
        ? "Your reMarkable device needs to be reconnected at sendvia.me"
        : "Delivery to the reMarkable cloud failed; please try again later",
    );
  }
  return { status: failed.length ? "partial" : "delivered", delivered, failed };
}
