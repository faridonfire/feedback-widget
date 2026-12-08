import type {
  FeedbackAttachment,
  FeedbackRecord,
  FeedbackTransport,
  RestTransportOptions,
  UploadRequest,
} from "./types";

const trim = (s: string) => s.replace(/\/+$/, "");

/** Thrown when a request fails; carries the HTTP status. */
export class FeedbackHttpError extends Error {
  constructor(message: string, public status: number) {
    super(message);
    this.name = "FeedbackHttpError";
  }
}

function defaultParseList(json: unknown): FeedbackRecord[] {
  if (Array.isArray(json)) return json as FeedbackRecord[];
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    for (const k of ["items", "data", "feedback", "results"]) {
      if (Array.isArray(o[k])) return o[k] as FeedbackRecord[];
    }
  }
  return [];
}

async function errorFrom(res: Response): Promise<FeedbackHttpError> {
  let msg = `HTTP ${res.status}`;
  try {
    const j = (await res.json()) as { error?: unknown; message?: unknown };
    if (typeof j.error === "string") msg = j.error;
    else if (typeof j.message === "string") msg = j.message;
  } catch {
    /* non-JSON body */
  }
  return new FeedbackHttpError(msg, res.status);
}

/**
 * A transport for any REST backend.
 *
 * Contract (paths are configurable via `endpoints`):
 *   POST {apiBase}/feedback              body: FeedbackPayload -> { id }
 *   POST {apiBase}/feedback/upload-url   body: { contentType, size, kind, filename }
 *                                        -> { uploadUrl, key, downloadUrl? }  (503 = storage off)
 *   GET  {apiBase}/feedback?mine=1       -> FeedbackRecord[]
 */
export function createRestTransport(opts: RestTransportOptions): FeedbackTransport {
  const base = trim(opts.apiBase);
  const ep = {
    submit: opts.endpoints?.submit ?? "/feedback",
    uploadUrl: opts.endpoints?.uploadUrl ?? "/feedback/upload-url",
    mine: opts.endpoints?.mine ?? "/feedback?mine=1",
  };
  const url = (p: string) => (/^https?:\/\//.test(p) ? p : `${base}${p.startsWith("/") ? p : `/${p}`}`);
  const doFetch: typeof fetch = (...a) => (opts.fetch ?? fetch)(...a);
  const credentials = opts.credentials ?? "same-origin";

  async function headers(json: boolean): Promise<Record<string, string>> {
    const h: Record<string, string> = {};
    if (json) h["Content-Type"] = "application/json";
    const extra = typeof opts.headers === "function" ? await opts.headers() : opts.headers;
    Object.assign(h, extra);
    const token = opts.getToken ? await opts.getToken() : null;
    if (token) h["Authorization"] = `Bearer ${token}`;
    return h;
  }

  const transport: FeedbackTransport = {
    async submit(payload) {
      const body = opts.transformPayload ? opts.transformPayload(payload) : payload;
      const res = await doFetch(url(ep.submit), {
        method: "POST",
        headers: await headers(true),
        credentials,
        body: JSON.stringify(body),
      });
      if (!res.ok) throw await errorFrom(res);
      return (await res.json().catch(() => ({}))) as { id?: string };
    },
  };

  if (ep.uploadUrl !== false) {
    const uploadPath = ep.uploadUrl;
    transport.uploadAttachment = async ({ file, kind, capturedAt }: UploadRequest) => {
      const res = await doFetch(url(uploadPath), {
        method: "POST",
        headers: await headers(true),
        credentials,
        body: JSON.stringify({ contentType: file.type, size: file.size, kind, filename: file.name }),
      });
      if (res.status === 503 || res.status === 501) return null;
      if (!res.ok) throw await errorFrom(res);
      const p = (await res.json()) as { uploadUrl: string; key: string; downloadUrl?: string | null; headers?: Record<string, string> };
      if (!/^https?:\/\//i.test(p.uploadUrl ?? "")) throw new FeedbackHttpError("Invalid upload URL from server", 502);
      // Note: the bearer token is deliberately NOT sent to uploadUrl (it is usually a third-party storage host).
      const put = await doFetch(p.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type, ...(p.headers ?? {}) },
        body: file,
      });
      if (!put.ok) throw new FeedbackHttpError(`Upload failed (HTTP ${put.status})`, put.status);
      const att: FeedbackAttachment = { key: p.key, contentType: file.type, size: file.size, kind };
      if (p.downloadUrl) att.url = p.downloadUrl;
      if (capturedAt) att.capturedAt = capturedAt;
      return att;
    };
  }

  if (ep.mine !== false) {
    const minePath = ep.mine;
    transport.listMine = async () => {
      const res = await doFetch(url(minePath), { headers: await headers(false), credentials });
      if (!res.ok) throw await errorFrom(res);
      return (opts.parseList ?? defaultParseList)(await res.json());
    };
  }

  return transport;
}

/**
 * Browser info sent with every submission. Safe to call during SSR (returns {}).
 * The page URL is reduced to origin + path and the referrer to its origin:
 * query strings and fragments often carry secrets (OAuth codes, magic-link
 * and password-reset tokens, `#access_token=`), so they are never sent.
 */
export function getBrowserMetadata(): Record<string, unknown> {
  if (typeof window === "undefined") return {};
  const meta: Record<string, unknown> = {
    url: window.location.origin + window.location.pathname,
    userAgent: navigator.userAgent,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    language: navigator.language,
  };
  if (document.referrer) {
    try {
      meta.referrer = new URL(document.referrer).origin;
    } catch {
      /* ignore malformed referrer */
    }
  }
  try {
    meta.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    /* ignore */
  }
  return meta;
}
