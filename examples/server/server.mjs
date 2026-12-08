// Minimal reference backend for @faridonfire/feedback-widget (no deps).
// Implements the default REST contract with an in-memory store:
//   POST /feedback              -> { id }
//   POST /feedback/upload-url   -> { uploadUrl, key, downloadUrl }
//   PUT  /uploads/:key          (the presigned-style upload target)
//   GET  /uploads/:key
//   GET  /feedback?mine=1       -> FeedbackRecord[] for the caller
//
// DEMO AUTH ONLY: the bearer token is treated as the user id. In a real
// backend, verify the token (JWT signature / session lookup) and take the
// user id from it. Never trust `user` or `context` in the request body for
// identity or authorization; they are client-supplied.
import http from "node:http";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.PORT ?? 8787);
const ORIGIN = `http://localhost:${PORT}`;
// Lock CORS to the app's origin. "*" is only acceptable for a local demo.
const ALLOWED_ORIGIN = process.env.CORS_ORIGIN ?? "http://localhost:5173";

const MAX_JSON_BYTES = 64 * 1024;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const TYPES = new Set(["bug", "feature_request", "general", "complaint"]);
const UPLOAD_TTL_MS = 10 * 60 * 1000;

const feedback = [];
const uploads = new Map(); // key -> { type, data }
const pendingUploads = new Map(); // key -> { contentType, size, expires }

const cors = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
  Vary: "Origin",
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff", ...cors });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { req.removeAllListeners("data"); req.resume(); reject(new HttpError(413, "Payload too large")); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = (await readBody(req, MAX_JSON_BYTES)).toString();
  try { return raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, "Invalid JSON"); }
}

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
const plainObject = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const userIdFrom = (req) => (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").slice(0, 200) || null;

async function handle(req, res) {
  const url = new URL(req.url, ORIGIN);
  if (req.method === "OPTIONS") return send(res, 204);

  if (req.method === "POST" && url.pathname === "/feedback") {
    const body = await readJson(req);
    const message = str(body.message, 4000)?.trim();
    if (!TYPES.has(body.type) || !message) throw new HttpError(400, "valid type and message are required");
    // Whitelist fields. Server-owned fields (id, status, owner, timestamps) are
    // never taken from the client, so nobody can forge them.
    const attachments = (Array.isArray(body.attachments) ? body.attachments : [])
      .slice(0, 10)
      .filter((a) => typeof a?.key === "string" && uploads.has(a.key))
      .map((a) => ({ key: a.key, url: `${ORIGIN}/uploads/${a.key}`, kind: a.kind === "screenshot" ? "screenshot" : "attached", contentType: uploads.get(a.key).type, size: uploads.get(a.key).data.length }));
    const row = {
      id: randomUUID(),
      status: "new",
      createdAt: new Date().toISOString(),
      ownerId: userIdFrom(req), // identity from auth, not from body.user
      type: body.type,
      app: str(body.app, 64),
      subject: str(body.subject, 120),
      message,
      path: str(body.path, 2048),
      reportedUser: plainObject(body.user), // stored for context only, untrusted
      context: plainObject(body.context),
      metadata: plainObject(body.metadata),
      attachments,
    };
    feedback.unshift(row);
    console.log("\n[feedback]", JSON.stringify(row, null, 2));
    return send(res, 201, { id: row.id });
  }

  if (req.method === "POST" && url.pathname === "/feedback/upload-url") {
    const { contentType, size } = await readJson(req);
    if (!IMAGE_TYPES.has(contentType) || !Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD_BYTES) {
      throw new HttpError(400, "Only PNG, JPEG, WebP or GIF up to 5 MB");
    }
    const key = randomUUID();
    pendingUploads.set(key, { contentType, size, expires: Date.now() + UPLOAD_TTL_MS });
    return send(res, 200, { uploadUrl: `${ORIGIN}/uploads/${key}`, downloadUrl: `${ORIGIN}/uploads/${key}`, key });
  }

  const m = url.pathname.match(/^\/uploads\/([0-9a-f-]{36})$/);
  if (m) {
    const key = m[1];
    if (req.method === "PUT") {
      // Only accept keys we issued, once, before expiry, with the declared type.
      const pending = pendingUploads.get(key);
      if (!pending || pending.expires < Date.now()) throw new HttpError(403, "Unknown or expired upload");
      if (req.headers["content-type"] !== pending.contentType) throw new HttpError(400, "Content-Type mismatch");
      const data = await readBody(req, Math.min(pending.size, MAX_UPLOAD_BYTES));
      pendingUploads.delete(key);
      uploads.set(key, { type: pending.contentType, data });
      return send(res, 200);
    }
    if (req.method === "GET") {
      const f = uploads.get(key);
      if (!f) throw new HttpError(404, "not found");
      // Serve with the validated image type, no sniffing, and as an attachment
      // with a sandbox CSP so an uploaded file can never run as a page.
      res.writeHead(200, {
        "Content-Type": f.type,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cross-Origin-Resource-Policy": "cross-origin",
        ...cors,
      });
      return res.end(f.data);
    }
  }

  if (req.method === "GET" && url.pathname === "/feedback" && url.searchParams.get("mine")) {
    const uid = userIdFrom(req);
    if (!uid) throw new HttpError(401, "Not signed in");
    return send(res, 200, feedback.filter((f) => f.ownerId === uid).map(({ ownerId: _o, ...r }) => r));
  }

  throw new HttpError(404, "not found");
}

http
  .createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) send(res, status, { error: status === 500 ? "Internal error" : err.message });
    });
  })
  .listen(PORT, () => console.log(`feedback example backend on ${ORIGIN} (CORS: ${ALLOWED_ORIGIN})`));
