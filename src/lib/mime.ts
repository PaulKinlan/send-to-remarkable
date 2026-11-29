/**
 * Small, dependency-free RFC 5322 / MIME (RFC 2045-2047, 2231) parser for the
 * Email Routing `email()` handler. Handles nested multiparts, base64 and
 * quoted-printable transfer encodings, RFC 2047 encoded words and RFC 2231
 * (continued / charset-encoded) parameters.
 */

export interface MimeHeaders {
  /** Lower-cased header name -> all values in order (unfolded, raw). */
  get(name: string): string | undefined;
  getAll(name: string): string[];
}

export interface ParsedAttachment {
  filename: string;
  mimeType: string;
  disposition: "attachment" | "inline" | null;
  contentId?: string;
  content: Uint8Array;
}

export interface ParsedEmail {
  headers: MimeHeaders;
  subject: string;
  from: string | null;
  to: string[];
  messageId: string | null;
  text: string | null;
  html: string | null;
  attachments: ParsedAttachment[];
}

interface ContentType {
  type: string;
  params: Record<string, string>;
}

const MAX_DEPTH = 20;

/** Convert bytes to a "binary string" (1 char per byte, 0-255). */
export function bytesToBinary(bytes: Uint8Array): string {
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return out;
}

export function binaryToBytes(binary: string): Uint8Array {
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i) & 0xff;
  return out;
}

function decodeCharset(bytes: Uint8Array, charset: string | undefined): string {
  const label = (charset || "utf-8").trim().toLowerCase();
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function decodeBase64(input: string): Uint8Array {
  const clean = input.replace(/[^A-Za-z0-9+/]/g, "");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  // Strip impossible trailing 1-char groups that would make atob throw.
  const safe = clean.length % 4 === 1 ? clean.slice(0, -1) : padded;
  try {
    return binaryToBytes(atob(safe));
  } catch {
    return new Uint8Array(0);
  }
}

export function decodeQuotedPrintable(input: string, isHeader = false): Uint8Array {
  const src = isHeader ? input.replace(/_/g, " ") : input.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === "=" && /^[0-9A-Fa-f]{2}$/.test(src.slice(i + 1, i + 3))) {
      out.push(parseInt(src.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      out.push(src.charCodeAt(i) & 0xff);
    }
  }
  return new Uint8Array(out);
}

/** Decode RFC 2047 encoded-words, e.g. `=?UTF-8?B?SGVsbG8=?=`. */
export function decodeEncodedWords(value: string): string {
  // Whitespace between adjacent encoded words is ignored (RFC 2047 §6.2).
  const joined = value.replace(/(\?=)\s+(=\?)/g, "$1$2");
  return joined.replace(
    /=\?([^?\s]+)\?([BbQq])\?([^?]*)\?=/g,
    (_m, charset: string, enc: string, text: string) => {
      const cs = charset.split("*")[0]; // strip RFC 2231 language
      const bytes = enc.toUpperCase() === "B" ? decodeBase64(text) : decodeQuotedPrintable(text, true);
      return decodeCharset(bytes, cs);
    },
  );
}

/** Headers are parsed from the binary string; non-ASCII bytes are re-decoded as UTF-8. */
function headerText(binary: string): string {
  // eslint-disable-next-line no-control-regex
  return /[^\x00-\x7f]/.test(binary) ? decodeCharset(binaryToBytes(binary), "utf-8") : binary;
}

function parseHeaderBlock(block: string): MimeHeaders {
  const map = new Map<string, string[]>();
  const unfolded = block.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const name = line.slice(0, idx).trim().toLowerCase();
    const value = headerText(line.slice(idx + 1).trim());
    const list = map.get(name);
    if (list) list.push(value);
    else map.set(name, [value]);
  }
  return {
    get: (name) => map.get(name.toLowerCase())?.[0],
    getAll: (name) => map.get(name.toLowerCase()) ?? [],
  };
}

/** Split on `;` outside quotes. Quotes are preserved; see `unquote`. */
function splitParams(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === "\\" && inQuotes && i + 1 < value.length) {
      current += ch + value[++i];
      continue;
    }
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === ";" && !inQuotes) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return value;
}

function decodePercent(value: string, charset: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "%" && /^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))) {
      bytes.push(parseInt(value.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(value.charCodeAt(i) & 0xff);
    }
  }
  return decodeCharset(new Uint8Array(bytes), charset);
}

/** Parse `type/subtype; a=b; c*=utf-8''x%20y; d*0="..."; d*1="..."`. */
export function parseStructuredHeader(value: string | undefined): ContentType {
  if (!value) return { type: "", params: {} };
  const [first, ...rest] = splitParams(value);
  const params: Record<string, string> = {};
  const continuations: Record<string, { idx: number; val: string; encoded: boolean }[]> = {};
  for (const p of rest) {
    const eq = p.indexOf("=");
    if (eq <= 0) continue;
    const rawKey = p.slice(0, eq).trim().toLowerCase();
    const val = unquote(p.slice(eq + 1).trim());
    const cont = rawKey.match(/^([^*]+)\*(\d+)(\*)?$/);
    if (cont) {
      (continuations[cont[1]!] ??= []).push({ idx: Number(cont[2]), val, encoded: !!cont[3] });
      continue;
    }
    if (rawKey.endsWith("*")) {
      const m = val.match(/^([^']*)'[^']*'(.*)$/);
      params[rawKey.slice(0, -1)] = m ? decodePercent(m[2]!, m[1] || "utf-8") : val;
      continue;
    }
    params[rawKey] = decodeEncodedWords(val);
  }
  for (const [key, pieces] of Object.entries(continuations)) {
    pieces.sort((a, b) => a.idx - b.idx);
    let charset = "utf-8";
    let joined = "";
    pieces.forEach((piece, i) => {
      let v = piece.val;
      if (piece.encoded) {
        if (i === 0) {
          const m = v.match(/^([^']*)'[^']*'(.*)$/);
          if (m) {
            charset = m[1] || "utf-8";
            v = m[2]!;
          }
        }
        joined += decodePercent(v, charset);
      } else {
        joined += v;
      }
    });
    params[key] = joined;
  }
  return { type: (first ?? "").toLowerCase(), params };
}

/** Extract the bare, lower-cased address from `"Name" <user@example.com>`. */
export function extractAddress(value: string | null | undefined): string | null {
  if (!value) return null;
  const angle = value.match(/<\s*([^<>\s]+@[^<>\s]+)\s*>/);
  const candidate = angle ? angle[1]! : value.trim().replace(/^mailto:/i, "");
  const m = candidate.match(/^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/);
  return m ? candidate.toLowerCase() : null;
}

export function extractAddressList(value: string | undefined): string[] {
  if (!value) return [];
  const out: string[] = [];
  // Split on commas that are not inside quotes or angle brackets.
  let current = "";
  let depth = 0;
  let quoted = false;
  for (const ch of value) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "<") depth++;
    else if (!quoted && ch === ">") depth = Math.max(0, depth - 1);
    if (ch === "," && !quoted && depth === 0) {
      const a = extractAddress(current);
      if (a) out.push(a);
      current = "";
    } else {
      current += ch;
    }
  }
  const a = extractAddress(current);
  if (a) out.push(a);
  return out;
}

function splitHeadBody(binary: string): { head: string; body: string } {
  const match = /\r?\n\r?\n/.exec(binary);
  if (!match) return { head: binary, body: "" };
  return { head: binary.slice(0, match.index), body: binary.slice(match.index + match[0].length) };
}

function decodeBody(body: string, encoding: string | undefined): Uint8Array {
  switch ((encoding || "7bit").trim().toLowerCase()) {
    case "base64":
      return decodeBase64(body);
    case "quoted-printable":
      return decodeQuotedPrintable(body);
    default:
      return binaryToBytes(body);
  }
}

function splitMultipart(body: string, boundary: string): string[] {
  const delimiter = `--${boundary}`;
  const parts: string[] = [];
  const lines = body.split(/\r?\n/);
  let current: string[] | null = null;
  for (const line of lines) {
    const trimmed = line.replace(/[ \t]+$/, "");
    if (trimmed === `${delimiter}--`) {
      if (current) parts.push(current.join("\r\n"));
      current = null;
      break;
    }
    if (trimmed === delimiter) {
      if (current) parts.push(current.join("\r\n"));
      current = [];
      continue;
    }
    if (current) current.push(line);
  }
  if (current && current.length) parts.push(current.join("\r\n"));
  return parts;
}

const EXTENSION_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  epub: "application/epub+zip",
  html: "text/html",
  htm: "text/html",
  txt: "text/plain",
};

export function guessMimeType(filename: string, declared: string): string {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if ((!declared || declared === "application/octet-stream") && EXTENSION_TYPES[ext]) {
    return EXTENSION_TYPES[ext]!;
  }
  return declared || "application/octet-stream";
}

function walk(binary: string, out: ParsedEmail, depth: number, isRoot: boolean): void {
  if (depth > MAX_DEPTH) return;
  const { head, body } = splitHeadBody(binary);
  const headers = parseHeaderBlock(head);
  if (isRoot) out.headers = headers;
  const ct = parseStructuredHeader(headers.get("content-type") || "text/plain; charset=us-ascii");
  const type = ct.type || "text/plain";

  if (type.startsWith("multipart/")) {
    const boundary = ct.params.boundary;
    if (!boundary) return;
    for (const part of splitMultipart(body, boundary)) walk(part, out, depth + 1, false);
    return;
  }

  if (type === "message/rfc822" && !isRoot) {
    // Treat forwarded messages as nested content so their attachments are found.
    walk(body, out, depth + 1, false);
    return;
  }

  const disp = parseStructuredHeader(headers.get("content-disposition"));
  const dispType = disp.type === "attachment" || disp.type === "inline" ? disp.type : null;
  const filename = disp.params.filename || ct.params.name || "";
  const content = decodeBody(body, headers.get("content-transfer-encoding"));
  const isText = type === "text/plain" || type === "text/html";

  if (isText && dispType !== "attachment" && !filename) {
    const text = decodeCharset(content, ct.params.charset);
    if (type === "text/html") out.html = out.html === null ? text : `${out.html}\n${text}`;
    else out.text = out.text === null ? text : `${out.text}\n${text}`;
    return;
  }

  const cid = headers.get("content-id")?.replace(/^<|>$/g, "");
  out.attachments.push({
    filename: filename || `attachment-${out.attachments.length + 1}`,
    mimeType: guessMimeType(filename, type),
    disposition: dispType,
    ...(cid ? { contentId: cid } : {}),
    content,
  });
}

export function parseEmail(raw: Uint8Array | ArrayBuffer | string): ParsedEmail {
  const binary =
    typeof raw === "string"
      ? bytesToBinary(new TextEncoder().encode(raw))
      : bytesToBinary(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
  const out: ParsedEmail = {
    headers: parseHeaderBlock(""),
    subject: "",
    from: null,
    to: [],
    messageId: null,
    text: null,
    html: null,
    attachments: [],
  };
  walk(binary, out, 0, true);
  out.subject = decodeEncodedWords(out.headers.get("subject") ?? "").trim();
  out.from = extractAddress(decodeEncodedWords(out.headers.get("from") ?? ""));
  out.to = extractAddressList(decodeEncodedWords(out.headers.getAll("to").join(", ")));
  out.messageId = out.headers.get("message-id") ?? null;
  return out;
}
