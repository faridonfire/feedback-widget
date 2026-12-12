import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  CaptchaConfig,
  FeedbackContext,
  FeedbackTransport,
  FeedbackUser,
  HeadersInit_,
  RestEndpoints,
  TokenGetter,
} from "./types";

export interface FeedbackConfig {
  /** Base URL of your API. Used to build a REST transport when `transport` is not given. */
  apiBase?: string;
  endpoints?: RestEndpoints;
  /** Bearer token getter, e.g. Clerk's `getToken`, Auth0's `getAccessTokenSilently`. */
  getToken?: TokenGetter;
  headers?: HeadersInit_;
  credentials?: RequestCredentials;
  /** Fully custom backend. Takes precedence over `apiBase`. */
  transport?: FeedbackTransport;
  /** The signed-in user. Shown in the form and sent with every submission. */
  user?: FeedbackUser | null;
  /** Extra context sent with every submission (org, role, plan, build...). */
  context?: FeedbackContext;
  /** Resolved at submit time and merged over `context` (read live app state, feature flags, a fresh org id...). */
  getContext?: () => FeedbackContext | Promise<FeedbackContext>;
  /** Identifies the sending app/surface. */
  app?: string;
  /** Protect the form with a captcha (Cloudflare Turnstile). The token goes out as `payload.captchaToken`. */
  captcha?: CaptchaConfig;
}

export interface FeedbackCtx {
  isOpen: boolean;
  open: () => void;
  close: () => void;
  setOpen: (v: boolean) => void;
  /** Provider-level config (props merged with anything set at runtime). */
  config: FeedbackConfig;
  /** Set or clear the signed-in user at runtime (e.g. after login / logout). */
  setUser: (user: FeedbackUser | null) => void;
  /** Merge keys into the context. Pass `replace: true` to overwrite it. */
  setContext: (ctx: FeedbackContext, opts?: { replace?: boolean }) => void;
}

const Ctx = createContext<FeedbackCtx | null>(null);

export interface FeedbackProviderProps extends FeedbackConfig {
  children: ReactNode;
}

/**
 * Optional. Wrap your app to configure the widget once and open it from
 * anywhere with `useFeedback().open()`. Props passed here are live: when
 * your auth state changes, pass the new `user` / `context` and the next
 * submission picks them up.
 */
export function FeedbackProvider({ children, ...config }: FeedbackProviderProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [runtimeUser, setRuntimeUser] = useState<FeedbackUser | null | undefined>(undefined);
  const [runtimeCtx, setRuntimeCtx] = useState<FeedbackContext>({});

  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);
  const setUser = useCallback((u: FeedbackUser | null) => setRuntimeUser(u), []);
  const setContext = useCallback(
    (c: FeedbackContext, o?: { replace?: boolean }) =>
      setRuntimeCtx((cur) => (o?.replace ? { ...c } : { ...cur, ...c })),
    [],
  );

  const merged = useMemo<FeedbackConfig>(
    () => ({
      ...config,
      user: runtimeUser !== undefined ? runtimeUser : config.user,
      context: { ...(config.context ?? {}), ...runtimeCtx },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      config.apiBase, config.endpoints, config.getToken, config.headers, config.credentials,
      config.transport, config.user, config.context, config.getContext, config.app, config.captcha, runtimeUser, runtimeCtx,
    ],
  );

  const value = useMemo<FeedbackCtx>(
    () => ({ isOpen, open, close, setOpen: setIsOpen, config: merged, setUser, setContext }),
    [isOpen, open, close, merged, setUser, setContext],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Access the provider. Safe outside a provider (returns no-ops). */
export function useFeedback(): FeedbackCtx {
  const ctx = useContext(Ctx);
  if (ctx) return ctx;
  return {
    isOpen: false,
    open: () => {},
    close: () => {},
    setOpen: () => {},
    config: {},
    setUser: () => {},
    setContext: () => {},
  };
}

/** @internal true when a FeedbackProvider is mounted above. */
export function useHasFeedbackProvider(): boolean {
  return useContext(Ctx) !== null;
}
