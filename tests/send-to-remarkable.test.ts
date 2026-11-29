import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";
import {
  insertDeviceSchema,
  insertUserSchema,
  selectUserSchema,
} from "../db/schema.ts";
import {
  buildVerificationLink,
  extractValidAttachmentFilenames,
  generateEmailIdentifier,
  generateVerificationToken,
  passwordCrypto,
  toArrayBuffer,
} from "../server/helpers.ts";
import { cn } from "../client/src/lib/utils.ts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = new URL("..", import.meta.url).pathname;

describe("db/schema.ts validation", () => {
  test("insertUserSchema accepts valid credentials and rejects bad email or short password", () => {
    const ok = insertUserSchema.safeParse({
      email: "user@example.com",
      password: "super-secret-password",
    });
    assert.equal(ok.success, true);

    const badEmail = insertUserSchema.safeParse({
      email: "not-an-email",
      password: "super-secret-password",
    });
    assert.equal(badEmail.success, false);

    const shortPw = insertUserSchema.safeParse({
      email: "user@example.com",
      password: "short",
    });
    assert.equal(shortPw.success, false);
  });

  test("selectUserSchema and insertDeviceSchema validate expected shapes", () => {
    const dev = insertDeviceSchema.safeParse({
      userId: 1,
      deviceToken: "tok_123",
      emailId: "one-two-three-four-five@in.sendvia.me",
      registered: true,
    });
    assert.equal(dev.success, true);

    const badUser = selectUserSchema.safeParse({ id: "not-a-number" });
    assert.equal(badUser.success, false);
  });
});

describe("server/helpers.ts", () => {
  test("passwordCrypto hashes with unique salts and verifies safely", async () => {
    const h1 = await passwordCrypto.hash("correct-horse-battery-staple");
    const h2 = await passwordCrypto.hash("correct-horse-battery-staple");
    assert.notEqual(h1, h2);
    assert.match(h1, /^[0-9a-f]{128}\.[0-9a-f]{32}$/);

    assert.equal(
      await passwordCrypto.compare("correct-horse-battery-staple", h1),
      true,
    );
    assert.equal(await passwordCrypto.compare("wrong-password", h1), false);
    assert.equal(await passwordCrypto.compare("anything", "malformed"), false);
    assert.equal(await passwordCrypto.compare("anything", "abcd.ef12"), false);
  });

  test("generateEmailIdentifier produces 5 hyphen-separated words at @in.sendvia.me", () => {
    const id = generateEmailIdentifier();
    assert.match(id, /^[a-z]+-[a-z]+-[a-z]+-[a-z]+-[a-z]+@in\.sendvia\.me$/);
  });

  test("generateVerificationToken and buildVerificationLink", () => {
    const t1 = generateVerificationToken();
    const t2 = generateVerificationToken();
    assert.match(t1, /^[0-9a-f]{64}$/);
    assert.notEqual(t1, t2);

    assert.equal(
      buildVerificationLink("abc123", "https://sendvia.me"),
      "https://sendvia.me/api/verify-email?token=abc123",
    );
  });

  test("toArrayBuffer copies bytes independently of source Buffer", () => {
    const buf = Buffer.from([10, 20, 30, 40]);
    const ab = toArrayBuffer(buf);
    assert.ok(ab instanceof ArrayBuffer);
    assert.equal(ab.byteLength, 4);
    buf[0] = 99;
    assert.deepEqual([...new Uint8Array(ab)], [10, 20, 30, 40]);
  });

  test("extractValidAttachmentFilenames parses SendGrid attachment-info payloads", () => {
    const json = JSON.stringify({
      attachment1: { filename: "paper.pdf", type: "application/pdf" },
      attachment2: { filename: "book.epub", type: "application/epub+zip" },
      attachment3: { filename: "" },
    });
    assert.deepEqual(extractValidAttachmentFilenames(json), [
      "paper.pdf",
      "book.epub",
    ]);
  });
});

describe("client/src/lib/utils.ts", () => {
  test("cn merges conditional classes and resolves Tailwind conflicts", () => {
    assert.equal(cn("px-2 py-1", false && "hidden", "px-4"), "py-1 px-4");
  });
});

describe("production build output", () => {
  test("npm run build produces valid server bundle and client assets", async () => {
    const distServer = join(REPO_ROOT, "dist", "index.js");
    const distHtml = join(REPO_ROOT, "dist", "public", "index.html");
    const needsBuild = await access(distServer)
      .then(() => access(distHtml).then(() => false, () => true))
      .catch(() => true);

    if (needsBuild) {
      await execFileAsync("npm", ["run", "build"], { cwd: REPO_ROOT });
    }

    const html = await readFile(distHtml, "utf8");
    assert.match(html, /<div id="root"><\/div>/);
    const assets = await readdir(join(REPO_ROOT, "dist", "public", "assets"));
    assert.ok(assets.some((f) => f.endsWith(".js")));
    assert.ok(assets.some((f) => f.endsWith(".css")));

    await execFileAsync(process.execPath, ["--check", distServer]);
  });
});
