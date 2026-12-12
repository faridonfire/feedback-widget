import { useEffect, useId, useRef, useState } from "react";
import type { CaptchaConfig, ChallengeCaptcha, TurnstileCaptcha } from "./types";

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export const TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let loading: Promise<TurnstileApi> | null = null;

/** Loads Turnstile's script once per page (reused if the page already has it). */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (typeof window === "undefined") return Promise.reject(new Error("no window"));
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = TURNSTILE_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not load")));
    s.onerror = () => {
      loading = null;
      reject(new Error("Turnstile did not load"));
    };
    document.head.appendChild(s);
  });
  return loading;
}

/**
 * The captcha box. Calls `onToken` with a token when the check passes, and with null when it
 * expires or errors. Bump `resetKey` after each submit: a token is good for one use.
 */
export function CaptchaBox(props: { config: CaptchaConfig; onToken: (token: string | null) => void; resetKey: number }) {
  return props.config.provider === "challenge"
    ? <ChallengeBox {...props} config={props.config} />
    : <TurnstileBox {...props} config={props.config} />;
}

/** The token for a challenge answer: `<id>:<answer>` (trimmed), or null while it is empty. */
export const challengeToken = (id: string, answer: string) => (answer.trim() ? `${id}:${answer.trim()}` : null);

function ChallengeBox(props: { config: ChallengeCaptcha; onToken: (token: string | null) => void; resetKey: number }) {
  const { config, onToken, resetKey } = props;
  const inputId = useId();
  const [challenge, setChallenge] = useState<{ id: string; question: string } | null>(null);
  const [answer, setAnswer] = useState("");
  const [failed, setFailed] = useState(false);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const fetchRef = useRef(config.fetchChallenge);
  fetchRef.current = config.fetchChallenge;

  useEffect(() => {
    let cancelled = false;
    setChallenge(null);
    setAnswer("");
    setFailed(false);
    onTokenRef.current(null);
    fetchRef.current().then(
      (c) => !cancelled && setChallenge(c),
      () => !cancelled && setFailed(true),
    );
    return () => {
      cancelled = true;
    };
  }, [resetKey]);

  return (
    <div data-feedback-captcha="" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <label htmlFor={inputId} style={{ fontSize: 13, color: "var(--fw-text)" }}>
        {config.label ?? "Quick check"}: {failed ? "couldn't load the question. Close and reopen the form." : (challenge?.question ?? "…")}
      </label>
      <input
        id={inputId}
        inputMode="numeric"
        autoComplete="off"
        value={answer}
        disabled={!challenge}
        onChange={(e) => {
          setAnswer(e.target.value);
          onTokenRef.current(challenge ? challengeToken(challenge.id, e.target.value) : null);
        }}
        style={{ padding: "8px 10px", fontSize: 13, background: "var(--fw-bg)", color: "var(--fw-text)", border: "1px solid var(--fw-border)", borderRadius: 6, fontFamily: "inherit", width: 120, boxSizing: "border-box" }}
      />
    </div>
  );
}

function TurnstileBox(props: { config: TurnstileCaptcha; onToken: (token: string | null) => void; resetKey: number }) {
  const { config, onToken, resetKey } = props;
  const el = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  useEffect(() => {
    let cancelled = false;
    loadTurnstile()
      .then((ts) => {
        if (cancelled || !el.current) return;
        widgetId.current = ts.render(el.current, {
          sitekey: config.siteKey,
          action: config.action ?? "feedback",
          theme: config.theme ?? "auto",
          size: config.size ?? "flexible",
          callback: (t: string) => onTokenRef.current(t),
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => onTokenRef.current(null),
        });
      })
      .catch(() => onTokenRef.current(null));
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [config.siteKey, config.action, config.theme, config.size]);

  useEffect(() => {
    if (resetKey === 0) return;
    onTokenRef.current(null);
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
  }, [resetKey]);

  return <div ref={el} data-feedback-captcha="" style={{ minHeight: 65 }} />;
}
