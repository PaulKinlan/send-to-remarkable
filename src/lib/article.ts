/**
 * Turn an HTML (or plain-text) email into a clean, reader-friendly article
 * using Mozilla Readability on top of linkedom, then serialise a safe XHTML
 * subset suitable for embedding in an EPUB.
 */
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { escapeXml } from "./epub";

export interface CleanArticle {
  title: string;
  byline: string | null;
  /** Sanitised, well-formed XHTML body markup. */
  xhtml: string;
  textLength: number;
  usedReadability: boolean;
}

const DROP = new Set([
  "script", "style", "iframe", "object", "embed", "form", "input", "button", "select",
  "textarea", "noscript", "svg", "math", "head", "title", "meta", "link", "template",
  "canvas", "video", "audio", "source", "track", "frame", "frameset", "base", "map",
]);

const ALLOW = new Set([
  "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote",
  "pre", "code", "em", "strong", "b", "i", "u", "s", "sub", "sup", "a", "table", "thead",
  "tbody", "tfoot", "tr", "th", "td", "caption", "figure", "figcaption", "dl", "dt", "dd",
  "span", "div", "section", "article", "small", "mark", "abbr", "cite", "q", "del", "ins",
  "time", "kbd", "samp", "var",
]);

const VOID = new Set(["br", "hr"]);

/** Strip characters that are not allowed in XML 1.0 documents. */
function xmlSafe(text: string): string {
  // eslint-disable-next-line no-control-regex
  return escapeXml(text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, ""));
}

function safeHref(href: string | null): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  return /^(https?:|mailto:)/i.test(trimmed) ? trimmed : null;
}

interface DomNode {
  nodeType: number;
  nodeName: string;
  textContent: string | null;
  childNodes: ArrayLike<DomNode>;
  getAttribute?: (name: string) => string | null;
}

function serialize(node: DomNode): string {
  if (node.nodeType === 3) return xmlSafe(node.textContent ?? "");
  if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return "";
  const tag = node.nodeName.toLowerCase();
  if (DROP.has(tag)) return "";
  const children = Array.from(node.childNodes, serialize).join("");
  if (tag === "img") {
    const alt = node.getAttribute?.("alt")?.trim();
    return alt ? `<span class="img-alt">[${xmlSafe(alt)}]</span>` : "";
  }
  if (!ALLOW.has(tag)) return children; // unwrap unknown/presentational tags
  if (VOID.has(tag)) return `<${tag}/>`;
  let attrs = "";
  if (tag === "a") {
    const href = safeHref(node.getAttribute?.("href") ?? null);
    if (href) attrs += ` href="${xmlSafe(href)}"`;
  }
  if (tag === "td" || tag === "th") {
    for (const name of ["colspan", "rowspan"]) {
      const v = node.getAttribute?.(name);
      if (v && /^\d{1,3}$/.test(v)) attrs += ` ${name}="${v}"`;
    }
  }
  return `<${tag}${attrs}>${children}</${tag}>`;
}

export function htmlToXhtml(html: string): string {
  const { document } = parseHTML(`<!DOCTYPE html><html><body>${html}</body></html>`);
  return serialize(document.body as unknown as DomNode);
}

export function textToXhtml(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `<p>${para.split("\n").map(xmlSafe).join("<br/>")}</p>`)
    .join("\n");
}

const MIN_READABLE_CHARS = 200;

export function cleanHtmlArticle(html: string, fallbackTitle: string): CleanArticle {
  const { document } = parseHTML(html.includes("<html") ? html : `<!DOCTYPE html><html><head></head><body>${html}</body></html>`);
  const rawText = (document.body?.textContent ?? "").replace(/\s+/g, " ").trim();
  let parsed: ReturnType<Readability<string>["parse"]> = null;
  try {
    // Readability mutates the DOM, so give it its own copy.
    const { document: copy } = parseHTML(document.toString());
    parsed = new Readability(copy as unknown as ConstructorParameters<typeof Readability>[0], { charThreshold: MIN_READABLE_CHARS }).parse();
  } catch (err) {
    console.warn(JSON.stringify({ msg: "readability_failed", error: String(err) }));
  }

  const readableText = (parsed?.textContent ?? "").replace(/\s+/g, " ").trim();
  if (parsed?.content && rawText.length >= MIN_READABLE_CHARS && readableText.length >= MIN_READABLE_CHARS) {
    return {
      // The email subject is usually a better title than the HTML <title>.
      title: (fallbackTitle || parsed.title || "Untitled").trim(),
      byline: parsed.byline?.trim() || null,
      xhtml: htmlToXhtml(parsed.content),
      textLength: readableText.length,
      usedReadability: true,
    };
  }

  return {
    title: fallbackTitle || document.title || "Untitled",
    byline: null,
    xhtml: serialize(document.body as unknown as DomNode),
    textLength: rawText.length,
    usedReadability: false,
  };
}
