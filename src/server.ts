/**
 * Server-side helpers (no React). Import from "@faridonfire/feedback-widget/server".
 */

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface VerifyTurnstileOptions {
  /** `payload.captchaToken` from the request body. */
  token: string | null | undefined;
  /** Your Turnstile secret key (server only). */
  secret: string;
  /** The client's IP, if you have it. */
  remoteip?: string;
  /** Reject a token issued for another action. Default "feedback" (the widget's default). Pass null to skip. */
  expectedAction?: string | null;
  /** Reject a token issued on another hostname (e.g. "pipematic.ai"). */
  expectedHostname?: string | string[];
  fetch?: typeof fetch;
}

export interface VerifyTurnstileResult {
  success: boolean;
  /** Turnstile's error codes, plus "missing-input-response", "action-mismatch", "hostname-mismatch" or "network-error". */
  errorCodes: string[];
  hostname?: string;
  action?: string;
}

/** Verifies a Turnstile token with Cloudflare (each token verifies once). Never throws. */
export async function verifyTurnstile(o: VerifyTurnstileOptions): Promise<VerifyTurnstileResult> {
  if (!o.token || typeof o.token !== "string" || o.token.length > 2048) return { success: false, errorCodes: ["missing-input-response"] };
  const body = new URLSearchParams({ secret: o.secret, response: o.token });
  if (o.remoteip) body.set("remoteip", o.remoteip);
  let j: { success?: boolean; "error-codes"?: string[]; hostname?: string; action?: string };
  try {
    const res = await (o.fetch ?? fetch)(TURNSTILE_VERIFY_URL, { method: "POST", body });
    j = (await res.json()) as typeof j;
  } catch {
    return { success: false, errorCodes: ["network-error"] };
  }
  const out: VerifyTurnstileResult = { success: j.success === true, errorCodes: j["error-codes"] ?? [], hostname: j.hostname, action: j.action };
  if (!out.success) return out;
  const action = o.expectedAction === undefined ? "feedback" : o.expectedAction;
  if (action !== null && j.action !== action) return { ...out, success: false, errorCodes: [...out.errorCodes, "action-mismatch"] };
  if (o.expectedHostname !== undefined) {
    const hosts = Array.isArray(o.expectedHostname) ? o.expectedHostname : [o.expectedHostname];
    if (!j.hostname || !hosts.includes(j.hostname)) return { ...out, success: false, errorCodes: [...out.errorCodes, "hostname-mismatch"] };
  }
  return out;
}
