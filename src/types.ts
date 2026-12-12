/**
 * Public types for @faridonfire/feedback-widget.
 */

/** Built-in feedback kinds. Any string is accepted so you can add your own. */
export type FeedbackType = "bug" | "feature_request" | "general" | "complaint" | (string & {});

/** Status values the "My feedback" panel knows how to label. Any string is accepted. */
export type FeedbackStatus =
  | "new"
  | "reviewed"
  | "in_progress"
  | "resolved"
  | "closed"
  | "wont_fix"
  | (string & {});

export type AttachmentKind = "screenshot" | "attached";

export interface FeedbackAttachment {
  /** Public or presigned URL, if the backend returned one. */
  url?: string;
  /** Storage key / id as understood by your backend. */
  key: string;
  contentType: string;
  size: number;
  kind: AttachmentKind;
  capturedAt?: string;
}

/**
 * The signed-in user, as your app knows them. Every field is optional:
 * pass whatever your auth provider (Clerk, Auth0, Supabase, NextAuth,
 * Firebase, your own session) gives you. Extra keys are sent along too,
 * so map only the fields you need; don't pass your auth SDK's whole user object.
 *
 * SECURITY: this is client-supplied and can be forged. Your backend must
 * take identity from the verified token/session, not from this field.
 */
export interface FeedbackUser {
  id?: string;
  name?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
  [key: string]: unknown;
}

/** Arbitrary key/values attached to every submission (org id, role, plan, release, feature flags...). Client-supplied: never use it for authorization. */
export type FeedbackContext = Record<string, unknown>;

/** The body POSTed to your backend. */
export interface FeedbackPayload {
  type: FeedbackType;
  /** Identifies which app/surface sent it (e.g. "web_dashboard"). */
  app?: string;
  subject?: string;
  message: string;
  /** Page path at submit time. */
  path: string;
  /** The signed-in user (as passed to the widget), or null when anonymous. */
  user: FeedbackUser | null;
  /** Your custom context merged from provider + widget props. */
  context: FeedbackContext;
  /** Browser info: url, userAgent, viewport, referrer, language, timezone. */
  metadata: Record<string, unknown>;
  attachments?: FeedbackAttachment[];
  /** The captcha response token (when `captcha` is set). Single use: verify it on your server before storing anything. */
  captchaToken?: string;
}

/** A row in the "My feedback" list. */
export interface FeedbackRecord {
  id: string;
  type: FeedbackType;
  status: FeedbackStatus;
  subject?: string | null;
  message: string;
  attachments?: FeedbackAttachment[];
  /** ISO timestamp. `created_at` is accepted too. */
  createdAt?: string;
  created_at?: string;
}

export interface UploadRequest {
  file: File;
  kind: AttachmentKind;
  capturedAt?: string;
}

/**
 * Everything the widget needs from a backend. Implement this to talk to
 * anything: GraphQL, Supabase, Firebase, a Slack webhook, Linear, etc.
 * Use `createRestTransport()` for a plain REST API.
 */
export interface FeedbackTransport {
  /** Persist one submission. Return whatever your backend returns (an id is nice). */
  submit(payload: FeedbackPayload): Promise<{ id?: string } | void>;
  /**
   * Store one attachment and return its reference. Return `null` when
   * storage is not configured: the widget then submits without attachments
   * and tells the user. Omit entirely to hide attachments and capture.
   */
  uploadAttachment?(req: UploadRequest): Promise<FeedbackAttachment | null>;
  /** List the current user's own submissions. Omit to hide "View my feedback". */
  listMine?(): Promise<FeedbackRecord[]>;
}

/** Returns a bearer token (or null when signed out). Sync or async. */
export type TokenGetter = () => string | null | undefined | Promise<string | null | undefined>;

/** Static headers, or a function that builds them per request (sync or async). */
export type HeadersInit_ =
  | Record<string, string>
  | (() => Record<string, string> | Promise<Record<string, string>>);

export interface RestEndpoints {
  /** POST: create feedback. Default `/feedback`. */
  submit?: string;
  /** POST: returns `{ uploadUrl, key, downloadUrl? }` for a direct PUT. Default `/feedback/upload-url`. Set `false` to disable uploads. */
  uploadUrl?: string | false;
  /** GET: the caller's own submissions. Default `/feedback?mine=1`. Set `false` to disable. */
  mine?: string | false;
}

export interface RestTransportOptions {
  /** Base URL of your API, e.g. `https://api.example.com/v1`. */
  apiBase: string;
  endpoints?: RestEndpoints;
  /** Bearer token for `Authorization: Bearer <token>`. */
  getToken?: TokenGetter;
  /** Extra headers (API keys, tenant ids, CSRF tokens...). */
  headers?: HeadersInit_;
  /** fetch `credentials`. Default `"same-origin"`. Set `"include"` for cookie sessions on a cross-origin API. */
  credentials?: RequestCredentials;
  /** Reshape the payload before it is sent. */
  transformPayload?: (p: FeedbackPayload) => unknown;
  /** Map your list response to `FeedbackRecord[]`. Default: accepts an array or `{ items | data | feedback: [] }`. */
  parseList?: (json: unknown) => FeedbackRecord[];
  /** Custom fetch (for tests, SSR, or instrumented clients). */
  fetch?: typeof fetch;
}

export interface TypeOption {
  type: FeedbackType;
  label: string;
  placeholder?: string;
  /** Any React node; built-in icons are used for the default types. */
  icon?: React.ReactNode;
}

/**
 * Captcha on the form. Built in: Cloudflare Turnstile (`provider: "turnstile"`); the widget loads
 * Turnstile's script, renders the check above Submit, keeps Submit disabled until it passes, and
 * sends the token as `payload.captchaToken`. Verify it server-side (see `verifyTurnstile` in
 * `@faridonfire/feedback-widget/server`).
 */
/** Cloudflare Turnstile: a hosted check. Verify the token on your server (verifyTurnstile). */
export interface TurnstileCaptcha {
  provider: "turnstile";
  /** Your Turnstile site key (public). */
  siteKey: string;
  theme?: "light" | "dark" | "auto";
  /** Turnstile `action`, checked on the server to bind the token to this form. Default "feedback". */
  action?: string;
  size?: "normal" | "flexible" | "compact";
}

/** A question from your own server (e.g. "What is 4 + 7?"), with no third party. */
export interface ChallengeCaptcha {
  provider: "challenge";
  /**
   * Gets a new question. Your server keeps the answer for `id` and accepts it once. The widget
   * calls this when the form opens and again after every submit.
   */
  fetchChallenge: () => Promise<{ id: string; question: string }>;
  /** Label above the question. Default "Quick check". */
  label?: string;
}

/** The token goes out as `payload.captchaToken`: Turnstile's token, or `<id>:<answer>` for a challenge. */
export type CaptchaConfig = TurnstileCaptcha | ChallengeCaptcha;
