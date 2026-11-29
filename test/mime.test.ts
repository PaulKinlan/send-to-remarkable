import { describe, expect, it } from "vitest";
import {
  decodeEncodedWords,
  decodeQuotedPrintable,
  extractAddress,
  extractAddressList,
  guessMimeType,
  parseEmail,
  parseStructuredHeader,
} from "../src/lib/mime";
import { b64, FAKE_PDF, rawEmail } from "./helpers";

const td = new TextDecoder();

describe("MIME header helpers", () => {
  it("decodes RFC 2047 encoded words (B and Q, adjacent words)", () => {
    expect(decodeEncodedWords("=?UTF-8?B?SGVsbG8gV29ybGQ=?=")).toBe("Hello World");
    expect(decodeEncodedWords("=?utf-8?Q?Caf=C3=A9_au_lait?=")).toBe("Café au lait");
    expect(decodeEncodedWords("=?UTF-8?Q?a?= =?UTF-8?Q?b?=")).toBe("ab");
    expect(decodeEncodedWords("=?ISO-8859-1?Q?R=E9sum=E9?= done")).toBe("Résumé done");
    expect(decodeEncodedWords("plain subject")).toBe("plain subject");
  });

  it("decodes quoted-printable bodies with soft line breaks", () => {
    expect(td.decode(decodeQuotedPrintable("Hello=20World=\r\n!=3D"))).toBe("Hello World!=");
    expect(td.decode(decodeQuotedPrintable("caf=C3=A9"))).toBe("café");
    expect(td.decode(decodeQuotedPrintable("broken=ZZ"))).toBe("broken=ZZ");
  });

  it("parses structured headers with quoted, RFC 2231 and continued params", () => {
    expect(parseStructuredHeader('multipart/mixed; boundary="abc; def"')).toEqual({
      type: "multipart/mixed",
      params: { boundary: "abc; def" },
    });
    expect(parseStructuredHeader("attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf").params.filename).toBe(
      "résumé.pdf",
    );
    expect(
      parseStructuredHeader('attachment; filename*0="very long "; filename*1="name.pdf"').params.filename,
    ).toBe("very long name.pdf");
    expect(
      parseStructuredHeader("attachment; filename*0*=UTF-8''%C3%A9t%C3%A9; filename*1=.epub").params.filename,
    ).toBe("été.epub");
    expect(parseStructuredHeader('inline; filename="=?UTF-8?B?w6l0w6kucGRm?="').params.filename).toBe("été.pdf");
    expect(parseStructuredHeader(undefined)).toEqual({ type: "", params: {} });
  });

  it("extracts addresses", () => {
    expect(extractAddress('"Paul K" <Paul@Example.COM>')).toBe("paul@example.com");
    expect(extractAddress("user@example.com")).toBe("user@example.com");
    expect(extractAddress("mailto:user@example.com")).toBe("user@example.com");
    expect(extractAddress("not an address")).toBeNull();
    expect(extractAddress("")).toBeNull();
    expect(extractAddressList('"Doe, Jane" <jane@example.com>, bob@example.com, junk')).toEqual([
      "jane@example.com",
      "bob@example.com",
    ]);
  });

  it("guesses MIME types from extensions only for generic declarations", () => {
    expect(guessMimeType("book.epub", "application/octet-stream")).toBe("application/epub+zip");
    expect(guessMimeType("doc.PDF", "")).toBe("application/pdf");
    expect(guessMimeType("doc.pdf", "image/png")).toBe("image/png");
  });
});

describe("parseEmail", () => {
  it("parses a simple plain-text message", () => {
    const parsed = parseEmail(
      "From: A <a@example.com>\r\nTo: b@in.sendvia.me\r\nSubject: Hi\r\n\r\nHello there\r\n",
    );
    expect(parsed.from).toBe("a@example.com");
    expect(parsed.to).toEqual(["b@in.sendvia.me"]);
    expect(parsed.subject).toBe("Hi");
    expect(parsed.text?.trim()).toBe("Hello there");
    expect(parsed.html).toBeNull();
    expect(parsed.attachments).toHaveLength(0);
  });

  it("handles LF-only line endings and folded headers", () => {
    const parsed = parseEmail("From: a@example.com\nSubject: A long\n  folded subject\n\nBody");
    expect(parsed.subject).toBe("A long folded subject");
    expect(parsed.text).toBe("Body");
  });

  it("parses multipart/alternative + base64 PDF attachment", () => {
    const raw = rawEmail({
      from: "a@example.com",
      to: "x@in.sendvia.me",
      subject: "=?UTF-8?B?UmVwb3J0IOKAkyBRMw==?=",
      text: "See attached",
      html: "<p>See <b>attached</b></p>",
      attachments: [{ filename: "report.pdf", type: "application/pdf", content: FAKE_PDF }],
    });
    const parsed = parseEmail(raw);
    expect(parsed.subject).toBe("Report – Q3");
    expect(parsed.text?.trim()).toBe("See attached");
    expect(parsed.html).toContain("<b>attached</b>");
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]!.filename).toBe("report.pdf");
    expect(parsed.attachments[0]!.mimeType).toBe("application/pdf");
    expect(parsed.attachments[0]!.disposition).toBe("attachment");
    expect(parsed.attachments[0]!.content).toEqual(FAKE_PDF);
  });

  it("accepts binary (Uint8Array / ArrayBuffer) input and non-UTF-8 charsets", () => {
    const head = "From: a@example.com\r\nContent-Type: text/plain; charset=iso-8859-1\r\n\r\n";
    const bytes = new Uint8Array([...new TextEncoder().encode(head), 0x63, 0x61, 0x66, 0xe9]);
    expect(parseEmail(bytes).text).toBe("café");
    expect(parseEmail(bytes.buffer).text).toBe("café");
  });

  it("decodes quoted-printable HTML parts", () => {
    const raw = [
      "From: a@example.com",
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "<p>Caf=C3=A9 =",
      "society</p>",
    ].join("\r\n");
    expect(parseEmail(raw).html).toBe("<p>Café society</p>");
  });

  it("finds attachments inside nested multiparts and forwarded messages", () => {
    const raw = [
      "From: a@example.com",
      'Content-Type: multipart/mixed; boundary="outer"',
      "",
      "preamble is ignored",
      "--outer",
      "Content-Type: text/plain",
      "",
      "Forwarding this",
      "--outer",
      "Content-Type: message/rfc822",
      "",
      "From: original@example.com",
      'Content-Type: multipart/mixed; boundary="inner"',
      "",
      "--inner",
      'Content-Type: application/octet-stream; name="book.epub"',
      "Content-Transfer-Encoding: base64",
      "",
      b64("PK-epub-bytes"),
      "--inner--",
      "--outer--",
      "epilogue",
    ].join("\r\n");
    const parsed = parseEmail(raw);
    expect(parsed.text?.trim()).toBe("Forwarding this");
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]!.filename).toBe("book.epub");
    expect(parsed.attachments[0]!.mimeType).toBe("application/epub+zip");
    expect(td.decode(parsed.attachments[0]!.content)).toBe("PK-epub-bytes");
  });

  it("treats inline images as attachments with content ids", () => {
    const raw = [
      "From: a@example.com",
      'Content-Type: multipart/related; boundary="rel"',
      "",
      "--rel",
      "Content-Type: text/html",
      "",
      '<img src="cid:logo">',
      "--rel",
      "Content-Type: image/png",
      "Content-ID: <logo>",
      "Content-Disposition: inline",
      "Content-Transfer-Encoding: base64",
      "",
      b64("png"),
      "--rel--",
    ].join("\r\n");
    const parsed = parseEmail(raw);
    expect(parsed.html).toContain("cid:logo");
    expect(parsed.attachments[0]).toMatchObject({ mimeType: "image/png", contentId: "logo", disposition: "inline" });
  });

  it("is resilient to a multipart without a boundary or with garbage base64", () => {
    expect(parseEmail("Content-Type: multipart/mixed\r\n\r\n--x\r\n").attachments).toEqual([]);
    const raw = 'Content-Type: application/pdf; name="a.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n@@@A';
    expect(parseEmail(raw).attachments[0]!.content.byteLength).toBe(0);
  });
});
