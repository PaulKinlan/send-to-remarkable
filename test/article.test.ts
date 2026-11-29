import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";
import { cleanHtmlArticle, htmlToXhtml, textToXhtml } from "../src/lib/article";
import { buildEpub, crc32, createZip, escapeXml } from "../src/lib/epub";
import { generateEmailIdentifier, randomWords, WORDS } from "../src/lib/words";

const td = new TextDecoder();

/** Tiny ZIP reader for assertions (store-only archives). */
function readZip(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const entries: { name: string; method: number; crc: number; data: Uint8Array }[] = [];
  let pos = 0;
  while (view.getUint32(pos, true) === 0x04034b50) {
    const method = view.getUint16(pos + 8, true);
    const crc = view.getUint32(pos + 14, true);
    const size = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = td.decode(zip.subarray(pos + 30, pos + 30 + nameLen));
    const start = pos + 30 + nameLen + extraLen;
    entries.push({ name, method, crc, data: zip.subarray(start, start + size) });
    pos = start + size;
  }
  const eocd = zip.byteLength - 22;
  return { entries, eocdSig: view.getUint32(eocd, true), count: view.getUint16(eocd + 10, true) };
}

const NEWSLETTER = `<!DOCTYPE html><html><head><title>Weekly Digest</title><style>.x{}</style></head>
<body>
  <div class="nav"><a href="/home">Home</a> | <a href="/about">About</a></div>
  <article>
    <h2>The future of e-ink</h2>
    <p>E-ink tablets have become remarkably capable devices for focused reading and writing. ${"Long-form reading benefits from paper-like displays that reduce eye strain. ".repeat(6)}</p>
    <p>Second paragraph with a <a href="https://example.com/more">useful link</a> and a <a href="javascript:alert(1)">bad link</a>. ${"More thoughtful content follows here for the reader. ".repeat(5)}</p>
    <script>alert('x')</script>
    <img src="https://tracker.example/pixel.gif" alt="">
    <img src="https://example.com/chart.png" alt="Sales chart">
  </article>
  <footer>Unsubscribe | Manage preferences</footer>
</body></html>`;

describe("article extraction", () => {
  it("extracts the main content with Readability and drops scripts/unsafe links", () => {
    const article = cleanHtmlArticle(NEWSLETTER, "Digest #12");
    expect(article.usedReadability).toBe(true);
    expect(article.title).toBe("Digest #12");
    expect(article.xhtml).toContain("E-ink tablets");
    expect(article.xhtml).toContain('href="https://example.com/more"');
    expect(article.xhtml).not.toContain("javascript:");
    expect(article.xhtml).not.toContain("<script");
    expect(article.xhtml).not.toContain("alert('x')");
    expect(article.xhtml).toContain("[Sales chart]");
    expect(article.xhtml).not.toContain("<img");
  });

  it("falls back to the sanitised body for short emails", () => {
    const article = cleanHtmlArticle("<p>Short <b>note</b><script>x()</script></p>", "Note");
    expect(article.usedReadability).toBe(false);
    expect(article.title).toBe("Note");
    expect(article.xhtml).toBe("<p>Short <b>note</b></p>");
  });

  it("produces well-formed XHTML (void tags, escaping, attribute filtering)", () => {
    const xhtml = htmlToXhtml('<p onclick="x()" style="color:red">a &amp; b<br>c &lt; d&nbsp;e</p><hr><font>f</font><td colspan="2" rowspan="x">g</td>');
    expect(xhtml).toContain("<p>a &amp; b<br/>c &lt; d");
    expect(xhtml).toContain("<hr/>");
    expect(xhtml).not.toContain("onclick");
    expect(xhtml).not.toContain("style=");
    expect(xhtml).not.toContain("<font>");
    expect(xhtml).not.toContain("&nbsp;");
    const { document } = parseHTML(`<root>${xhtml}</root>`);
    expect(document.toString()).toContain("<p>");
  });

  it("converts plain text into paragraphs", () => {
    expect(textToXhtml("Line 1\nLine 2\n\nPara <2> & more\r\n\r\n\r\n")).toBe(
      "<p>Line 1<br/>Line 2</p>\n<p>Para &lt;2&gt; &amp; more</p>",
    );
  });
});

describe("EPUB / ZIP builder", () => {
  it("computes standard CRC-32 values", () => {
    expect(crc32(new TextEncoder().encode("hello"))).toBe(0x3610a686);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("creates a valid store-only zip", () => {
    const zip = readZip(createZip([{ name: "a.txt", data: "hello" }, { name: "dir/b.bin", data: new Uint8Array([1, 2]) }]));
    expect(zip.eocdSig).toBe(0x06054b50);
    expect(zip.count).toBe(2);
    expect(zip.entries.map((e) => e.name)).toEqual(["a.txt", "dir/b.bin"]);
    expect(td.decode(zip.entries[0]!.data)).toBe("hello");
    expect(zip.entries[0]!.crc).toBe(0x3610a686);
  });

  it("builds an EPUB with the mimetype entry first and uncompressed", () => {
    const epub = buildEpub({ title: "Tom & Jerry <3", author: "Me", bodyXhtml: "<p>Hi</p>", identifier: "urn:test:1" });
    const { entries } = readZip(epub);
    expect(entries[0]!.name).toBe("mimetype");
    expect(entries[0]!.method).toBe(0);
    expect(td.decode(entries[0]!.data)).toBe("application/epub+zip");
    expect(entries.map((e) => e.name)).toEqual([
      "mimetype",
      "META-INF/container.xml",
      "OEBPS/content.opf",
      "OEBPS/nav.xhtml",
      "OEBPS/style.css",
      "OEBPS/article.xhtml",
    ]);
    const opf = td.decode(entries[2]!.data);
    expect(opf).toContain("<dc:title>Tom &amp; Jerry &lt;3</dc:title>");
    expect(opf).toContain("<dc:identifier id=\"bookid\">urn:test:1</dc:identifier>");
    const article = td.decode(entries[5]!.data);
    expect(article).toContain("<p>Hi</p>");
    expect(article).toContain('<p class="byline">Me</p>');
    for (const e of entries) expect(crc32(e.data)).toBe(e.crc);
  });

  it("escapes XML special characters", () => {
    expect(escapeXml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;");
  });
});

describe("delivery address generator", () => {
  it("uses 256 unique words", () => {
    expect(WORDS).toHaveLength(256);
    expect(new Set(WORDS).size).toBe(256);
  });

  it("generates five-word addresses on the configured domain", () => {
    const id = generateEmailIdentifier("In.SendVia.me");
    expect(id).toMatch(/^[a-z]+(-[a-z]+){4}@in\.sendvia\.me$/);
    expect(randomWords(3)).toHaveLength(3);
    const ids = new Set(Array.from({ length: 100 }, () => generateEmailIdentifier("in.sendvia.me")));
    expect(ids.size).toBe(100);
  });
});
