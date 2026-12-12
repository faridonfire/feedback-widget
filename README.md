# @faridonfire/feedback-widget

A drop-in React feedback widget: bug reports, feature requests, general feedback and complaints, with image attachments, in-browser region screenshots, and a "My feedback" status list.

- Connects to any backend: point it at a REST API (`apiBase`), or plug in your own `transport` (GraphQL, Supabase, Firebase, a webhook, Linear...).
- Carries your signed-in user's context: pass the user and any custom context (org, role, plan, release, flags) from whatever auth you use. It goes out with every submission.
- No dependencies beyond React. Themeable with props or CSS variables. Works with SSR (`"use client"` included).

## Install

Each version is a GitHub Release with the built tarball attached. Install it by URL: no registry
token, nothing to build at install time, and the lockfile pins the exact bytes (integrity hash).

```bash
npm i https://github.com/faridonfire/feedback-widget/releases/download/v0.2.0/faridonfire-feedback-widget-0.2.0.tgz
```

To upgrade, run the same command with the new version.

### Releasing

```bash
npm version minor --no-git-tag-version   # or patch / major
git commit -am "vX.Y.Z" && git push
npm run release                          # tests, builds, tags vX.Y.Z, uploads the tarball
```

## Quick start

```tsx
import { FeedbackWidget } from "@faridonfire/feedback-widget";

<FeedbackWidget apiBase="https://api.example.com/v1" />
```

That renders a floating "Feedback" button. Submissions are POSTed to `https://api.example.com/v1/feedback`.

## Passing the logged-in user and context

Wrap your app once with `FeedbackProvider` and feed it from your auth provider. Everything here is live: when the user signs in or out, the next submission picks it up.

```tsx
import { FeedbackProvider, FeedbackWidget } from "@faridonfire/feedback-widget";
import { useAuth, useUser, useOrganization } from "@clerk/clerk-react"; // or Auth0, Supabase, NextAuth...

function Root({ children }) {
  const { getToken } = useAuth();
  const { user } = useUser();
  const { organization } = useOrganization();

  return (
    <FeedbackProvider
      apiBase="https://api.example.com/v1"
      getToken={getToken}                       // -> Authorization: Bearer <token>
      app="web_dashboard"
      user={user && {
        id: user.id,
        name: user.fullName,
        email: user.primaryEmailAddress?.emailAddress,
      }}
      context={{ orgId: organization?.id, role: user?.publicMetadata.role, plan: "pro" }}
      getContext={() => ({ release: import.meta.env.VITE_RELEASE, route: location.hash })}
    >
      {children}
      <FeedbackWidget />
    </FeedbackProvider>
  );
}
```

Or set it imperatively from anywhere under the provider:

```tsx
const feedback = useFeedback();
feedback.setUser({ id: "u_1", email: "ada@example.com" });
feedback.setContext({ workspaceId: "ws_9" });               // merges
feedback.setContext({ workspaceId: "ws_10" }, { replace: true });
feedback.setUser(null);                                     // on sign-out
```

| Source | Sent as | When |
| --- | --- | --- |
| `user` prop / `setUser()` | `payload.user` | every submission |
| `context` prop / `setContext()` | `payload.context` | every submission |
| `getContext()` | merged over `payload.context` | resolved at submit time |
| `getToken()` | `Authorization: Bearer …` | every request |
| `headers` | request headers | every request |

Widget props override provider props, and `context` objects are merged.

## Opening it from your own UI

```tsx
function HelpMenu() {
  const { open } = useFeedback();
  return <button onClick={open}>Send feedback</button>;
}

<FeedbackProvider apiBase="…">
  <HelpMenu />
  <FeedbackWidget trigger={false} />
</FeedbackProvider>
```

Without a provider, use `open` / `onOpenChange` to control it yourself. `defaultType="feature_request"` skips the type picker.

## Backends

### REST (default)

| Method | Path (default) | Body | Response |
| --- | --- | --- | --- |
| `POST` | `/feedback` | `FeedbackPayload` | `{ id }` |
| `POST` | `/feedback/upload-url` | `{ contentType, size, kind, filename }` | `{ uploadUrl, key, downloadUrl? }`, or `503` if storage is off |
| `PUT` | `uploadUrl` | the file | `2xx` |
| `GET` | `/feedback?mine=1` | | `FeedbackRecord[]` (or `{ items: [] }`) |

The upload flow fits S3/R2/GCS presigned URLs. Change paths, or set `false` to turn a feature off:

```tsx
<FeedbackWidget
  apiBase="https://api.example.com"
  endpoints={{ submit: "/v2/tickets", uploadUrl: false, mine: "/v2/tickets/me" }}
  headers={{ "X-Api-Key": "pk_live_…" }}
  credentials="include"   // send cookies to a cross-origin API (default "same-origin")
/>
```

`createRestTransport()` also takes `transformPayload` (reshape the body) and `parseList` (map your list response).

The payload:

```ts
{
  type: "bug" | "feature_request" | "general" | "complaint" | string,
  app?: string,
  subject?: string,
  message: string,
  path: string,                          // page path
  user: { id?, name?, email?, ... } | null,
  context: Record<string, unknown>,      // your context
  metadata: { url, userAgent, viewport, language, timezone, referrer? },
  attachments?: { key, url?, contentType, size, kind: "screenshot" | "attached", capturedAt? }[],
}
```

A zero-dependency reference server is in [`examples/server/server.mjs`](examples/server/server.mjs).

### Custom transport

Implement `submit`, and optionally `uploadAttachment` and `listMine`. Leaving one out hides its UI.

```tsx
import type { FeedbackTransport } from "@faridonfire/feedback-widget";

const supabaseTransport: FeedbackTransport = {
  async submit(p) {
    const { data, error } = await supabase.from("feedback").insert({ ...p }).select("id").single();
    if (error) throw error;
    return data;
  },
  async uploadAttachment({ file, kind }) {
    const key = `${crypto.randomUUID()}-${file.name}`;
    const { error } = await supabase.storage.from("feedback").upload(key, file);
    if (error) throw error;
    return { key, kind, contentType: file.type, size: file.size };
  },
  async listMine() {
    const { data } = await supabase.from("feedback").select("*").order("created_at", { ascending: false });
    return data ?? [];
  },
};

<FeedbackWidget transport={supabaseTransport} />
```

Posting to a Slack or Discord webhook is just a `submit` that calls `fetch`.

## Customizing

```tsx
<FeedbackWidget
  position="bottom-left"
  types={[
    { type: "bug", label: "Something broke", placeholder: "Steps to reproduce…" },
    { type: "idea", label: "Idea", icon: <LightbulbIcon /> },
  ]}
  labels={{ trigger: "Help us improve", thanksBody: "We'll get back to you." }}
  statusLabels={{ new: "Received", resolved: "Shipped 🎉" }}
  theme={{ accent: "#0f766e", surface: "#0b0b0c", background: "#151517", text: "#f4f4f5", textMuted: "#a1a1aa", border: "#27272a" }}
  maxFiles={5}
  maxFileBytes={10 * 1024 * 1024}
  enableCapture={false}
  zIndex={1000}
  onSubmitted={(res, payload) => analytics.track("feedback_sent", { type: payload.type })}
/>
```

Theme with CSS instead of props by setting `--feedback-accent`, `--feedback-on-accent`, `--feedback-surface`, `--feedback-bg`, `--feedback-text`, `--feedback-text-muted`, `--feedback-border` and `--feedback-danger` on `:root` (for example, per dark mode).

## Screenshots

"Capture region" uses `getDisplayMedia`, so the browser asks the user to share the tab. The widget hides itself during capture, then lets the user drag a rectangle over the screenshot and attaches only that region. It's disabled where the API isn't available (most mobile browsers).

## Captcha (Cloudflare Turnstile)

Anonymous forms attract spam. Pass `captcha` and the form shows a Turnstile check above Submit, keeps Submit disabled until it passes, and sends the token as `payload.captchaToken`. A token is good for one submission, so the widget asks for a fresh check after every try.

```tsx
<FeedbackWidget
  apiBase="https://example.com/api"
  captcha={{ provider: "turnstile", siteKey: "0x4AAAAAAA..." }}
/>
```

Verify the token on your server before storing anything:

```ts
import { verifyTurnstile } from "@faridonfire/feedback-widget/server";

const v = await verifyTurnstile({
  token: body.captchaToken,
  secret: process.env.TURNSTILE_SECRET,
  remoteip: clientIp,                // optional
  expectedHostname: "example.com",   // optional, recommended
});                                  // expectedAction defaults to "feedback"
if (!v.success) return reply(403, { error: "captcha_failed" });
```

If your page sets a Content-Security-Policy, allow `https://challenges.cloudflare.com` in `script-src` and `frame-src`.

## Security

The widget runs in the user's browser, so everything it sends is client-supplied. Your backend is the security boundary:

- Take identity from the verified token or session, never from `payload.user`. `user` and `context` can be forged; store them as context, not for authorization.
- Validate on the server: message length, `type`, and for attachments the content type and size (the browser's checks are a convenience only). Issue single-use, short-lived upload URLs bound to a content type.
- Serve uploaded files from a separate domain or with `X-Content-Type-Options: nosniff` and a sandbox CSP, so an upload can never run as a page.
- Rate-limit `POST /feedback`, especially if anonymous submissions are allowed, and turn on `captcha` for anonymous forms (verify the token server-side).
- Lock CORS to your app's origin.
- Map only the user fields you need into `user`. Don't pass your auth SDK's whole user object.

What the widget does on its side:

- Sends the bearer token only to your API, never to `uploadUrl` (usually a storage host), and rejects non-http(s) upload URLs.
- Sends the page URL without its query string or fragment, and the referrer as an origin only, because those often carry tokens.
- Renders all server text as text (no HTML).
- Uses `credentials: "same-origin"` unless you opt in to `"include"`.
- Region screenshots need the user's explicit share prompt. Only the region they crop is uploaded.

## Run the example

```bash
pnpm install
pnpm example:server                 # backend on :8787
cd examples/vite-react && pnpm install && pnpm dev
```

## License

MIT
