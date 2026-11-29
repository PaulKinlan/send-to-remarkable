import { scrypt, randomBytes, timingSafeEqual } from "crypto";
import { promisify } from "util";
import { generate } from "random-words";

const scryptAsync = promisify(scrypt);

export const passwordCrypto = {
  hash: async (password: string): Promise<string> => {
    const salt = randomBytes(16).toString("hex");
    const buf = (await scryptAsync(password, salt, 64)) as Buffer;
    return `${buf.toString("hex")}.${salt}`;
  },
  compare: async (
    suppliedPassword: string,
    storedPassword: string,
  ): Promise<boolean> => {
    const parts = storedPassword.split(".");
    if (parts.length !== 2) return false;
    const [hashedPassword, salt] = parts;
    if (!hashedPassword || !salt) return false;
    const hashedPasswordBuf = Buffer.from(hashedPassword, "hex");
    const suppliedPasswordBuf = (await scryptAsync(
      suppliedPassword,
      salt,
      64,
    )) as Buffer;
    if (hashedPasswordBuf.length !== suppliedPasswordBuf.length) {
      return false;
    }
    return timingSafeEqual(hashedPasswordBuf, suppliedPasswordBuf);
  },
};

export function generateEmailIdentifier(): string {
  const words = generate({ exactly: 5, join: "-" });
  return `${words}@in.sendvia.me`;
}

export function generateVerificationToken(): string {
  return randomBytes(32).toString("hex");
}

export function buildVerificationLink(
  token: string,
  appUrl = process.env.APP_URL || "http://localhost:5000",
): string {
  return `${appUrl}/api/verify-email?token=${token}`;
}

export function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  const arrayBuffer = new ArrayBuffer(buffer.length);
  const view = new Uint8Array(arrayBuffer);
  for (let i = 0; i < buffer.length; ++i) {
    view[i] = buffer[i];
  }
  return arrayBuffer;
}

export function extractValidAttachmentFilenames(
  attachmentInfoJson: string,
): string[] {
  const parsed = JSON.parse(attachmentInfoJson) as Record<
    string,
    { filename?: unknown }
  >;
  return Object.values(parsed)
    .map((info) => info?.filename)
    .filter((name): name is string => typeof name === "string" && name.length > 0);
}
