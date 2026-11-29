/**
 * Fetch wrapper for the Worker API. Sends credentials and the CSRF
 * double-submit token (`X-CSRF-Token`) on every state-changing request.
 */
const CSRF_COOKIE = "__Host-sendvia_csrf";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function readCookie(name: string): string | null {
  for (const part of document.cookie.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

async function csrfToken(): Promise<string> {
  const existing = readCookie(CSRF_COOKIE);
  if (existing) return existing;
  const res = await fetch("/api/csrf", { credentials: "same-origin" });
  const body = (await res.json()) as { token?: string };
  return readCookie(CSRF_COOKIE) ?? body.token ?? "";
}

export async function api<T = unknown>(path: string, init: { method?: string; json?: unknown } = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.json !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET" && method !== "HEAD") headers["X-CSRF-Token"] = await csrfToken();

  const res = await fetch(path, {
    method,
    headers,
    credentials: "same-origin",
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const apiMessage = (data as { error?: unknown } | null)?.error;
    const message =
      (typeof apiMessage === "string" && apiMessage) || res.statusText || `Request failed (${res.status})`;
    throw new ApiError(message, res.status);
  }
  return data as T;
}

export interface User {
  id: number;
  email: string;
  emailValidated: boolean;
  createdAt: string;
}

export interface Device {
  id: number;
  emailId: string;
  registered: boolean;
  createdAt: string;
}

export interface Delivery {
  id: number;
  deviceId: number;
  emailId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  status: "delivered" | "failed";
  error: string | null;
  createdAt: string;
}
