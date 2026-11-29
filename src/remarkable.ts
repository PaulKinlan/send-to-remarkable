/**
 * reMarkable cloud integration. Wraps `rmapi-js`, which is implemented purely
 * on top of `fetch` + Web Crypto and therefore runs unmodified in Workers.
 *
 * The service is injectable so that the email handler and API routes can be
 * tested without network access.
 */
import { register as rmRegister, remarkable as rmRemarkable, ResponseError } from "rmapi-js";

export type SupportedContentType = "application/pdf" | "application/epub+zip";

export interface UploadFile {
  filename: string;
  contentType: SupportedContentType;
  content: Uint8Array;
}

export interface RemarkableService {
  /** Exchange a one-time code from my.remarkable.com for a device token. */
  registerDevice(oneTimeCode: string): Promise<string>;
  /** Upload a PDF or EPUB to the device's cloud account. */
  upload(deviceToken: string, file: UploadFile): Promise<void>;
}

export interface RemarkableConfig {
  authHost?: string;
  rawHost?: string;
}

export class RemarkableAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RemarkableAuthError";
  }
}

export const ONE_TIME_CODE_PATTERN = /^[a-z]{8}$/;

export function normalizeOneTimeCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  const normalized = code.trim().toLowerCase();
  return ONE_TIME_CODE_PATTERN.test(normalized) ? normalized : null;
}

/** Strip characters that are awkward in reMarkable document names. */
export function visibleName(filename: string): string {
  const base = filename.replace(/\.(pdf|epub)$/i, "");
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f/\\]+/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "Document").slice(0, 200);
}

function isAuthFailure(err: unknown): boolean {
  return err instanceof ResponseError && (err.status === 401 || err.status === 403);
}

export function createRemarkableService(config: RemarkableConfig = {}): RemarkableService {
  const authHost = config.authHost || undefined;
  const rawHost = config.rawHost || undefined;
  return {
    async registerDevice(oneTimeCode) {
      try {
        return await rmRegister(oneTimeCode, { authHost, deviceDesc: "browser-chrome" });
      } catch (err) {
        if (err instanceof ResponseError && err.status >= 400 && err.status < 500) {
          throw new RemarkableAuthError("The one-time code was rejected by reMarkable");
        }
        throw err;
      }
    },
    async upload(deviceToken, file) {
      let api;
      try {
        api = await rmRemarkable(deviceToken, { authHost, rawHost });
      } catch (err) {
        if (isAuthFailure(err)) throw new RemarkableAuthError("Device token is no longer valid");
        throw err;
      }
      const name = visibleName(file.filename);
      if (file.contentType === "application/pdf") {
        await api.putPdf(name, file.content);
      } else {
        await api.putEpub(name, file.content);
      }
    },
  };
}
