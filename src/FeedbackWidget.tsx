/**
 * FeedbackWidget: a themeable feedback modal for React apps.
 *
 *   - Bug report / feature request / general feedback / complaint (configurable).
 *   - Attach up to N images by click or drag-drop.
 *   - "Capture region": grabs the tab with getDisplayMedia, then lets the
 *     user drag a rectangle on the screenshot to attach just that region.
 *   - "My feedback": the signed-in user's own submissions with status.
 *   - Sends the signed-in user + any custom context with each submission.
 *   - Talks to any backend: a REST `apiBase`, or a custom `transport`.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from "react";
import { useFeedback, useHasFeedbackProvider, type FeedbackConfig } from "./context";
import { CaptchaBox } from "./captcha";
import { createRestTransport, getBrowserMetadata } from "./transport";
import {
  AlertIcon, ArrowLeftIcon, BugIcon, CameraIcon, ImageIcon, InboxIcon,
  LoaderIcon, MessageIcon, PaperclipIcon, SparklesIcon, XIcon,
} from "./icons";
import type {
  AttachmentKind,
  FeedbackAttachment,
  FeedbackPayload,
  FeedbackRecord,
  FeedbackTransport,
  FeedbackType,
  TypeOption,
} from "./types";

export const DEFAULT_TYPES: TypeOption[] = [
  { type: "bug", label: "Bug Report", placeholder: "What happened? What did you expect to happen?", icon: <BugIcon size={18} color="var(--fw-accent)" /> },
  { type: "feature_request", label: "Feature Request", placeholder: "What would you like to be able to do?", icon: <SparklesIcon size={18} color="var(--fw-accent)" /> },
  { type: "general", label: "General Feedback", placeholder: "What's on your mind?", icon: <MessageIcon size={18} color="var(--fw-accent)" /> },
  { type: "complaint", label: "Complaint", placeholder: "Describe the issue. We take complaints seriously.", icon: <AlertIcon size={18} color="var(--fw-accent)" /> },
];

export const DEFAULT_STATUS_LABELS: Record<string, string> = {
  new: "Pending",
  reviewed: "In review",
  in_progress: "In progress",
  resolved: "Resolved",
  closed: "Closed",
  wont_fix: "Will not do",
};

export interface FeedbackTheme {
  accent?: string;
  onAccent?: string;
  surface?: string;
  background?: string;
  text?: string;
  textMuted?: string;
  border?: string;
  danger?: string;
  radius?: number;
  fontFamily?: string;
}

export interface FeedbackLabels {
  trigger?: string;
  title?: string;
  thanksTitle?: string;
  thanksHeading?: string;
  thanksBody?: string;
  mineTitle?: string;
  viewMine?: string;
  subjectPlaceholder?: string;
  submit?: string;
  captchaRequired?: string;
  sending?: string;
  back?: string;
  done?: string;
  attach?: string;
  capture?: string;
  capturing?: string;
  page?: string;
  from?: string;
  signInToView?: string;
  noFeedback?: string;
}

const DEFAULT_LABELS: Required<FeedbackLabels> = {
  trigger: "Feedback",
  title: "Send feedback",
  thanksTitle: "Thanks!",
  thanksHeading: "Feedback received",
  thanksBody: "We read every submission. Thank you.",
  mineTitle: "Your feedback",
  viewMine: "View my feedback",
  subjectPlaceholder: "Subject (optional)",
  submit: "Submit",
  captchaRequired: "Please answer the check above.",
  sending: "Sending...",
  back: "Back",
  done: "Done",
  attach: "Attach",
  capture: "Screenshot",
  capturing: "Capturing…",
  page: "Page",
  from: "From",
  signInToView: "Sign in to view your feedback.",
  noFeedback: "You haven't submitted any feedback yet.",
};

export interface FeedbackWidgetProps extends FeedbackConfig {
  /** Controlled open state. If omitted, uses the FeedbackProvider (if any) or internal state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Show the floating trigger button (default true). Set false and call `useFeedback().open()` from your own button/menu. */
  trigger?: boolean;
  /** Corner for the trigger + panel. */
  position?: "bottom-right" | "bottom-left";
  /** Feedback kinds offered. Defaults to bug / feature request / general / complaint. */
  types?: TypeOption[];
  /** Skip the type picker and open straight to this type's form. */
  defaultType?: FeedbackType;
  /** Page path recorded with the submission. Defaults to `window.location.pathname` (pass your router's path for SPAs with hash routing). */
  path?: string;
  labels?: FeedbackLabels;
  statusLabels?: Record<string, string>;
  theme?: FeedbackTheme;
  /** Hide the "Page / From" box in the form. */
  hideIdentity?: boolean;
  maxFiles?: number;
  maxFileBytes?: number;
  /** Allow tab capture (needs getDisplayMedia). Default true. */
  enableCapture?: boolean;
  /**
   * How screenshots are saved: "image/png" (default, exact), "image/jpeg" or "image/webp" (much
   * smaller; quality 0.85). Attached files are sent as they are.
   */
  captureType?: "image/png" | "image/jpeg" | "image/webp";
  /** Scale screenshots down so neither side is longer than this (px). Default: no limit. */
  captureMaxSide?: number;
  /** Image types a person may attach. Default PNG, JPEG, WebP and GIF. */
  acceptTypes?: string[];
  /** Base z-index. The trigger uses it; backdrop +50, panel +60, crop +100. Default 100. */
  zIndex?: number;
  /** Format list dates. Default: `toLocaleDateString()`. */
  formatDate?: (iso: string) => string;
  onSubmitted?: (result: { id?: string } | void, payload: FeedbackPayload) => void;
  onError?: (err: unknown) => void;
  /** Rendered under the form, e.g. a privacy note. */
  footer?: ReactNode;
}

type Step = "closed" | "type" | "form" | "done" | "mine";

const ACCEPT_TYPES: string[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

type StagedFile = { id: string; file: File; previewUrl: string; kind: AttachmentKind; capturedAt?: string };
type CropState = { dataUrl: string; canvasWidth: number; rect: { x: number; y: number; w: number; h: number } | null };

const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const raf2 = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

export function FeedbackWidget(props: FeedbackWidgetProps) {
  const provider = useFeedback();
  const hasProvider = useHasFeedbackProvider();

  // Widget props override provider config.
  const cfg: FeedbackConfig = { ...provider.config, ...stripUndefined(props) };
  if (props.context || provider.config.context) {
    cfg.context = { ...(provider.config.context ?? {}), ...(props.context ?? {}) };
  }

  const {
    trigger = true, position = "bottom-right", types = DEFAULT_TYPES, defaultType,
    hideIdentity = false, maxFiles = 3, maxFileBytes = 5 * 1024 * 1024, enableCapture = true,
    captureType = "image/png", captureMaxSide, acceptTypes = ACCEPT_TYPES,
    zIndex = 100, formatDate = (iso: string) => new Date(iso).toLocaleDateString(),
    onSubmitted, onError, footer, theme,
  } = props;
  const L = { ...DEFAULT_LABELS, ...props.labels };
  const statusLabels = { ...DEFAULT_STATUS_LABELS, ...props.statusLabels };

  // Keep the latest config in a ref so the transport always reads the
  // current token getter / headers without being rebuilt each render.
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;

  const transport: FeedbackTransport | null = useMemo(() => {
    if (cfg.transport) return cfg.transport;
    if (!cfg.apiBase) return null;
    return createRestTransport({
      apiBase: cfg.apiBase,
      endpoints: cfg.endpoints,
      credentials: cfg.credentials,
      getToken: () => cfgRef.current.getToken?.() ?? null,
      headers: async () => {
        const h = cfgRef.current.headers;
        return (typeof h === "function" ? await h() : h) ?? {};
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.transport, cfg.apiBase, JSON.stringify(cfg.endpoints ?? {}), cfg.credentials]);

  // ── open state: prop > provider > internal ──────────────────────────
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = props.open !== undefined;
  const isOpen = isControlled ? !!props.open : hasProvider ? provider.isOpen : internalOpen;
  const setOpen = (v: boolean) => {
    props.onOpenChange?.(v);
    if (isControlled) return;
    if (hasProvider) provider.setOpen(v);
    else setInternalOpen(v);
  };

  const [step, setStep] = useState<Step>("closed");
  const [type, setType] = useState<FeedbackType | null>(null);
  const [message, setMessage] = useState("");
  const [subject, setSubject] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [fileError, setFileError] = useState("");
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [cropMode, setCropMode] = useState<CropState | null>(null);
  const [hideForCapture, setHideForCapture] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const cropImgRef = useRef<HTMLImageElement | null>(null);
  const cropOriginRef = useRef<{ x: number; y: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stagedRef = useRef(staged);
  stagedRef.current = staged;

  const firstStep = (): Step => (defaultType && types.some((t) => t.type === defaultType) ? "form" : "type");

  useEffect(() => {
    if (isOpen && step === "closed") {
      if (defaultType) setType(defaultType);
      setStep(firstStep());
    } else if (!isOpen && step !== "closed") {
      resetState();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => () => stagedRef.current.forEach((s) => URL.revokeObjectURL(s.previewUrl)), []);

  // Escape closes the panel (or cancels the crop).
  useEffect(() => {
    if (step === "closed" && !cropMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (cropMode) setCropMode(null);
      else setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, cropMode]);

  const selected = types.find((t) => t.type === type);
  const canAttach = !!transport?.uploadAttachment;
  const currentPath = props.path ?? (typeof window !== "undefined" ? window.location.pathname : "");
  const user = cfg.user ?? null;

  function resetState() {
    setStep("closed");
    setType(null);
    setSubject("");
    setMessage("");
    setError("");
    setFileError("");
    stagedRef.current.forEach((s) => URL.revokeObjectURL(s.previewUrl));
    setStaged([]);
    setStorageUnavailable(false);
    setCropMode(null);
    cropOriginRef.current = null;
  }

  const close = () => setOpen(false);

  function addStagedFiles(files: File[]) {
    setFileError("");
    const next = [...staged];
    for (const f of files) {
      if (next.length >= maxFiles) { setFileError(`Max ${maxFiles} files`); break; }
      if (!acceptTypes.includes(f.type)) { setFileError(`Only ${acceptTypes.map((t) => t.replace("image/", "").toUpperCase()).join(", ")} images`); continue; }
      if (f.size > maxFileBytes) { setFileError(`Each file must be ≤ ${fmtBytes(maxFileBytes)}`); continue; }
      next.push({ id: uid(), file: f, previewUrl: URL.createObjectURL(f), kind: "attached" });
    }
    setStaged(next);
  }

  function removeStaged(id: string) {
    setStaged((cur) => {
      const t = cur.find((s) => s.id === id);
      if (t) URL.revokeObjectURL(t.previewUrl);
      return cur.filter((s) => s.id !== id);
    });
    setFileError("");
  }

  const captureSupported =
    enableCapture &&
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices &&
    typeof navigator.mediaDevices.getDisplayMedia === "function";

  async function captureScreen() {
    if (!captureSupported) return;
    if (staged.length >= maxFiles) { setFileError(`Max ${maxFiles} files`); return; }
    setCapturing(true);
    setFileError("");
    setHideForCapture(true); // keep the widget out of the screenshot
    await raf2();
    try {
      const stream = (await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "browser" },
        audio: false,
        // Chrome-only hints; ignored elsewhere.
        ...({ preferCurrentTab: true, selfBrowserSurface: "include", surfaceSwitching: "exclude" } as object),
      } as DisplayMediaStreamOptions)) as MediaStream;
      await raf2();
      const video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      await raf2();
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const c2d = canvas.getContext("2d");
      if (!c2d) { stream.getTracks().forEach((t) => t.stop()); setFileError("Could not capture: canvas unavailable"); return; }
      c2d.drawImage(video, 0, 0);
      stream.getTracks().forEach((t) => t.stop());
      setCropMode({ dataUrl: canvas.toDataURL("image/png"), canvasWidth: canvas.width, rect: null });
    } catch (err) {
      const e = err as { name?: string; message?: string };
      if (e?.name !== "NotAllowedError" && e?.name !== "AbortError") setFileError(e?.message ?? "Capture failed");
    } finally {
      setHideForCapture(false);
      setCapturing(false);
    }
  }

  // ── crop interaction (rect in displayed-image coords, scaled on confirm) ──
  function cropPoint(e: React.PointerEvent) {
    const el = cropImgRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: clamp(e.clientX - r.left, 0, r.width), y: clamp(e.clientY - r.top, 0, r.height) };
  }
  function cropDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!cropMode) return;
    const p = cropPoint(e);
    if (!p) return;
    cropOriginRef.current = p;
    setCropMode({ ...cropMode, rect: { x: p.x, y: p.y, w: 0, h: 0 } });
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function cropMove(e: React.PointerEvent<HTMLDivElement>) {
    const o = cropOriginRef.current;
    if (!cropMode || !o) return;
    const p = cropPoint(e);
    if (!p) return;
    setCropMode({ ...cropMode, rect: { x: Math.min(o.x, p.x), y: Math.min(o.y, p.y), w: Math.abs(p.x - o.x), h: Math.abs(p.y - o.y) } });
  }
  function cropUp(e: React.PointerEvent<HTMLDivElement>) {
    cropOriginRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (cropMode?.rect && cropMode.rect.w < 6 && cropMode.rect.h < 6) setCropMode({ ...cropMode, rect: null });
  }
  const cropValid = !!cropMode?.rect && cropMode.rect.w >= 8 && cropMode.rect.h >= 8;
  /** Attaches the selected region (`whole` false) or the whole screenshot (`whole` true). */
  async function confirmCrop(whole = false) {
    if (!cropMode || (!whole && (!cropMode.rect || !cropValid))) return;
    const imgEl = cropImgRef.current;
    if (!imgEl) return;
    if (staged.length >= maxFiles) { setFileError(`Max ${maxFiles} files`); setCropMode(null); return; }
    const img = new Image();
    img.src = cropMode.dataUrl;
    await new Promise<void>((r, j) => { img.onload = () => r(); img.onerror = () => j(new Error("crop load failed")); });
    const scale = cropMode.canvasWidth / imgEl.getBoundingClientRect().width;
    const src = whole || !cropMode.rect
      ? { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight }
      : { x: cropMode.rect.x * scale, y: cropMode.rect.y * scale, w: cropMode.rect.w * scale, h: cropMode.rect.h * scale };
    // Too big for maxFileBytes? Try again at lower quality, then smaller, before giving up.
    let blob: Blob | null = null;
    for (const step of encodeSteps(captureType)) {
      const { width, height } = fitSide(src.w * step.scale, src.h * step.scale, captureMaxSide);
      const out = document.createElement("canvas");
      out.width = width;
      out.height = height;
      const octx = out.getContext("2d");
      if (!octx) break;
      if (captureType === "image/jpeg") { octx.fillStyle = "#ffffff"; octx.fillRect(0, 0, width, height); }
      octx.drawImage(img, src.x, src.y, src.w, src.h, 0, 0, width, height);
      blob = await new Promise<Blob | null>((r) => out.toBlob(r, captureType, step.quality));
      if (!blob || blob.size <= maxFileBytes) break;
    }
    if (!blob) { setFileError("Crop failed"); setCropMode(null); return; }
    if (blob.size > maxFileBytes) { setFileError(`Screenshot exceeds ${fmtBytes(maxFileBytes)}: select a smaller region`); return; }
    const type = blob.type || captureType;
    const ext = type === "image/jpeg" ? "jpg" : type === "image/webp" ? "webp" : "png";
    const file = new File([blob], `${whole ? "screenshot" : "region"}-${Date.now()}.${ext}`, { type });
    setStaged((cur) => [...cur, { id: uid(), file, previewUrl: URL.createObjectURL(file), kind: "screenshot", capturedAt: new Date().toISOString() }]);
    setCropMode(null);
  }

  const submit = async () => {
    if (!type || !message.trim()) return;
    if (cfg.captcha && !captchaToken) { setError(L.captchaRequired); return; }
    if (!transport) { setError("Feedback backend not configured (pass apiBase or transport)."); return; }
    setSubmitting(true); setError(""); setStorageUnavailable(false);
    try {
      let attachments: FeedbackAttachment[] = [];
      if (staged.length && transport.uploadAttachment) {
        try {
          const results = await Promise.all(
            staged.map((s) => transport.uploadAttachment!({ file: s.file, kind: s.kind, capturedAt: s.capturedAt })),
          );
          if (results.some((r) => r === null)) setStorageUnavailable(true);
          attachments = results.filter((r): r is FeedbackAttachment => !!r);
        } catch (uErr) {
          console.error("[feedback-widget] attachment upload failed:", uErr);
          setError("Some attachments failed to upload. Submitting feedback without them.");
        }
      }
      const live = cfgRef.current;
      const extra = live.getContext ? await live.getContext() : {};
      const payload: FeedbackPayload = {
        type,
        message: message.trim(),
        path: currentPath,
        user: live.user ?? null,
        context: { ...(live.context ?? {}), ...extra },
        metadata: getBrowserMetadata(),
      };
      if (live.app) payload.app = live.app;
      if (subject.trim()) payload.subject = subject.trim();
      if (attachments.length) payload.attachments = attachments;
      if (cfg.captcha && captchaToken) payload.captchaToken = captchaToken;
      const result = await transport.submit(payload);
      onSubmitted?.(result, payload);
      setStep("done");
    } catch (err) {
      onError?.(err);
      setError(err instanceof Error ? err.message : "Failed to submit");
    } finally {
      setSubmitting(false);
      // A captcha token is good for one submission: get a fresh one for the next try.
      if (cfg.captcha) setCaptchaReset((n) => n + 1);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault(); setDragOver(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length && canAttach) addStagedFiles(files);
  };

  // ── styles ──────────────────────────────────────────────────────────
  const side = position === "bottom-left" ? { left: 16 } : { right: 16 };
  const vars = themeVars(theme);
  const radius = theme?.radius ?? 12;
  const root: CSSProperties = { ...vars, fontFamily: theme?.fontFamily ?? "inherit" } as CSSProperties;
  const backdrop: CSSProperties = { display: hideForCapture ? "none" : undefined, position: "fixed", inset: 0, zIndex: zIndex + 50, background: "rgba(0,0,0,0.55)" };
  const modal: CSSProperties = {
    position: "fixed", zIndex: zIndex + 60, bottom: 16, ...side, width: 400, maxWidth: "calc(100vw - 32px)",
    background: "var(--fw-surface)", color: "var(--fw-text)", border: "1px solid var(--fw-border)",
    borderRadius: radius, overflow: "hidden", boxShadow: "0 20px 60px rgba(0,0,0,0.35)",
    display: hideForCapture ? "none" : "flex", flexDirection: "column", maxHeight: "calc(100vh - 32px)",
    fontSize: 13, lineHeight: 1.4,
  };
  const headerStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 16px", borderBottom: "1px solid var(--fw-border)" };
  const xBtn: CSSProperties = { background: "transparent", border: "none", color: "var(--fw-text-muted)", cursor: "pointer", padding: 4, lineHeight: 0 };
  const scrollPane: CSSProperties = { overflowY: "auto", flex: "1 1 auto" };
  const cardBtn: CSSProperties = { background: "var(--fw-bg)", border: "1px solid var(--fw-border)", borderRadius: 8, padding: 12, cursor: "pointer", textAlign: "left", color: "var(--fw-text)", font: "inherit" };
  const inputStyle: CSSProperties = { width: "100%", padding: "8px 10px", fontSize: 13, background: "var(--fw-bg)", color: "var(--fw-text)", border: "1px solid var(--fw-border)", borderRadius: 6, boxSizing: "border-box", fontFamily: "inherit" };
  const primaryBtn: CSSProperties = { background: "var(--fw-accent)", color: "var(--fw-on-accent)", border: "none", borderRadius: 6, padding: "8px 14px", fontSize: 13, fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6, font: "inherit" };
  const ghostBtn: CSSProperties = { background: "var(--fw-bg)", color: "var(--fw-text-muted)", border: "1px solid var(--fw-border)", borderRadius: 6, padding: "8px 14px", fontSize: 13, cursor: "pointer", fontFamily: "inherit" };
  const linkBtn: CSSProperties = { background: "transparent", color: "var(--fw-accent)", border: "none", cursor: "pointer", fontSize: 12, padding: 4, display: "inline-flex", alignItems: "center", gap: 4, alignSelf: "flex-start", fontFamily: "inherit" };
  const pathBox: CSSProperties = { background: "var(--fw-bg)", border: "1px solid var(--fw-border)", borderRadius: 6, padding: "8px 10px", fontSize: 11, color: "var(--fw-text-muted)", display: "flex", flexDirection: "column", gap: 2 };
  const dropZone: CSSProperties = { border: `1px dashed ${dragOver ? "var(--fw-accent)" : "var(--fw-border)"}`, borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 8 };
  const thumb: CSSProperties = { position: "relative", width: 56, height: 56, borderRadius: 6, overflow: "hidden", border: "1px solid var(--fw-border)", background: "var(--fw-bg)" };
  const disabledIf = (d: boolean): CSSProperties => (d ? { opacity: 0.5, cursor: "not-allowed" } : {});
  const captureDisabled = !captureSupported || capturing || staged.length >= maxFiles;
  const submitDisabled = submitting || !message.trim() || (!!cfg.captcha && !captchaToken);
  const userName = user ? (user.name ?? user.email ?? user.id ?? null) : null;

  return (
    <div className="fw-root" style={root} data-feedback-widget="">
      <style>{`@keyframes fw-spin{to{transform:rotate(360deg)}}`}</style>

      {trigger && step === "closed" && !hideForCapture && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={L.trigger}
          style={{
            position: "fixed", bottom: 24, ...(position === "bottom-left" ? { left: 24 } : { right: 24 }), zIndex,
            background: "var(--fw-accent)", color: "var(--fw-on-accent)", border: "none", borderRadius: 999,
            padding: "10px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
            boxShadow: "0 4px 14px rgba(0,0,0,0.18)", display: "inline-flex", alignItems: "center", gap: 6,
          }}
        >
          <MessageIcon size={14} /> {L.trigger}
        </button>
      )}

      {cropMode && (
        <div style={{ position: "fixed", inset: 0, zIndex: zIndex + 100, background: "rgba(0,0,0,0.78)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, padding: 16 }}>
          <div style={{ background: "rgba(20,20,20,0.95)", color: "white", padding: "8px 14px", borderRadius: 8, fontSize: 12, display: "flex", alignItems: "center", gap: 10 }}>
            <span>{cropMode.rect && cropMode.rect.w > 4 ? `${Math.round(cropMode.rect.w)} × ${Math.round(cropMode.rect.h)}` : "Drag to attach just a region, or attach the whole screenshot"}</span>
            <button type="button" onClick={() => { setCropMode(null); void captureScreen(); }} style={cropBtn}>Re-capture</button>
            <button type="button" onClick={() => setCropMode(null)} style={cropBtn}>Cancel</button>
            <button type="button" onClick={() => void confirmCrop(true)} style={cropBtn}>Attach whole screenshot</button>
            <button
              type="button"
              onClick={() => void confirmCrop()}
              disabled={!cropValid}
              style={{ ...cropBtn, border: "none", fontWeight: 600, background: cropValid ? "var(--fw-accent)" : "rgba(255,255,255,0.18)", ...disabledIf(!cropValid) }}
            >
              Attach region
            </button>
          </div>
          <div style={{ position: "relative", overflow: "hidden", lineHeight: 0, borderRadius: 6 }}>
            <img ref={cropImgRef} src={cropMode.dataUrl} alt="Captured screenshot" draggable={false} style={{ display: "block", maxWidth: "92vw", maxHeight: "74vh", userSelect: "none" }} />
            <div style={{ position: "absolute", inset: 0, cursor: "crosshair", touchAction: "none" }} onPointerDown={cropDown} onPointerMove={cropMove} onPointerUp={cropUp} />
            {cropMode.rect && cropMode.rect.w > 0 && cropMode.rect.h > 0 && (
              <div style={{ position: "absolute", left: cropMode.rect.x, top: cropMode.rect.y, width: cropMode.rect.w, height: cropMode.rect.h, border: "2px solid var(--fw-accent)", boxShadow: "0 0 0 1px rgba(255,255,255,0.7), 0 0 0 9999px rgba(0,0,0,0.55)", pointerEvents: "none" }} />
            )}
          </div>
        </div>
      )}

      {step !== "closed" && (
        <>
          <div style={backdrop} onClick={close} />
          <div style={modal} role="dialog" aria-modal="true" aria-label={L.title}>
            <div style={headerStyle}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>
                {step === "done" ? L.thanksTitle : step === "form" ? selected?.label : step === "mine" ? L.mineTitle : L.title}
              </span>
              <button type="button" onClick={close} style={xBtn} aria-label="Close"><XIcon size={16} /></button>
            </div>

            {step === "type" && (
              <div style={{ ...scrollPane, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                {transport?.listMine && user && (
                  <button type="button" onClick={() => setStep("mine")} style={linkBtn}><InboxIcon size={13} /> {L.viewMine}</button>
                )}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  {types.map((t) => (
                    <button
                      key={t.type}
                      type="button"
                      onClick={() => { setType(t.type); setStep("form"); }}
                      style={cardBtn}
                      onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--fw-accent)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--fw-border)"; }}
                    >
                      {t.icon ?? <MessageIcon size={18} color="var(--fw-accent)" />}
                      <div style={{ fontSize: 13, fontWeight: 600, marginTop: 6 }}>{t.label}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {step === "form" && selected && (
              <div style={{ ...scrollPane, padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
                {!hideIdentity && (
                  <div style={pathBox} title="Recorded with this feedback">
                    <div style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}><strong style={{ fontWeight: 500 }}>{L.page}:</strong> {currentPath}</div>
                    {userName && (
                      <div><strong style={{ fontWeight: 500 }}>{L.from}:</strong> {userName}{user?.email && user.email !== userName ? ` · ${user.email}` : ""}</div>
                    )}
                  </div>
                )}
                <input type="text" placeholder={L.subjectPlaceholder} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={120} style={inputStyle} aria-label="Subject" />
                <textarea rows={5} placeholder={selected.placeholder} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={4000} style={{ ...inputStyle, resize: "vertical" }} aria-label="Message" autoFocus />

                {canAttach && (
                  <div style={dropZone} onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)} onDrop={onDrop}>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      <button type="button" style={{ ...ghostBtn, padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: 4 }} onClick={() => fileInputRef.current?.click()}>
                        <PaperclipIcon size={12} /> {L.attach}
                      </button>
                      {captureSupported && (
                        <button
                          type="button"
                          disabled={captureDisabled}
                          onClick={() => void captureScreen()}
                          title={captureSupported ? "Capture this tab" : "Tab capture not supported in this browser"}
                          style={{ ...ghostBtn, padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: 4, ...disabledIf(captureDisabled) }}
                        >
                          <CameraIcon size={12} /> {capturing ? L.capturing : L.capture}
                        </button>
                      )}
                      <span style={{ fontSize: 11, color: "var(--fw-text-muted)", marginLeft: "auto" }}>{staged.length}/{maxFiles} · ≤{fmtBytes(maxFileBytes)} each</span>
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={acceptTypes.join(",")}
                      multiple
                      style={{ display: "none" }}
                      data-testid="fw-file-input"
                      onChange={(e) => { const fs = Array.from(e.target.files ?? []); if (fs.length) addStagedFiles(fs); e.target.value = ""; }}
                    />
                    {staged.length > 0 && (
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {staged.map((s) => (
                          <div key={s.id} style={thumb}>
                            <img src={s.previewUrl} alt={s.file.name} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                            <button type="button" onClick={() => removeStaged(s.id)} aria-label="Remove attachment" style={{ position: "absolute", top: 2, right: 2, width: 18, height: 18, borderRadius: 999, border: "none", background: "rgba(0,0,0,0.6)", color: "#fff", fontSize: 11, cursor: "pointer", lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
                            {s.kind === "screenshot" && <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, background: "rgba(0,0,0,0.55)", color: "#fff", fontSize: 9, textAlign: "center" }}>shot</div>}
                          </div>
                        ))}
                      </div>
                    )}
                    {fileError && <p style={{ color: "var(--fw-danger)", fontSize: 11, margin: 0 }}>{fileError}</p>}
                    {storageUnavailable && <p style={{ color: "var(--fw-text-muted)", fontSize: 11, margin: 0 }}>Attachments unavailable (storage not configured). Feedback was sent without them.</p>}
                  </div>
                )}

                {cfg.captcha && <CaptchaBox config={cfg.captcha} onToken={setCaptchaToken} resetKey={captchaReset} />}
                {error && <p role="alert" style={{ color: "var(--fw-danger)", fontSize: 12, margin: 0 }}>{error}</p>}
                <div style={{ display: "flex", gap: 8 }}>
                  {!(defaultType && types.length === 1) && (
                    <button type="button" onClick={() => setStep("type")} style={{ ...ghostBtn, flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 4 }}>
                      <ArrowLeftIcon size={13} /> {L.back}
                    </button>
                  )}
                  <button type="button" onClick={() => void submit()} disabled={submitDisabled} style={{ ...primaryBtn, flex: 1, justifyContent: "center", ...disabledIf(submitDisabled) }}>
                    {submitting && <LoaderIcon size={13} style={{ animation: "fw-spin 1s linear infinite" }} />}
                    {submitting ? L.sending : L.submit}
                  </button>
                </div>
                {footer}
              </div>
            )}

            {step === "done" && (
              <div style={{ ...scrollPane, padding: 24, textAlign: "center" }}>
                <p style={{ fontSize: 14, fontWeight: 600, margin: "0 0 4px" }}>{L.thanksHeading}</p>
                <p style={{ fontSize: 12, color: "var(--fw-text-muted)", margin: "0 0 16px" }}>{L.thanksBody}</p>
                <button type="button" onClick={close} style={ghostBtn}>{L.done}</button>
              </div>
            )}

            {step === "mine" && transport?.listMine && (
              <MyFeedbackPanel
                listMine={transport.listMine.bind(transport)}
                signedIn={!!user}
                onBack={() => setStep("type")}
                ghostBtn={ghostBtn}
                scrollPane={scrollPane}
                labels={L}
                types={types}
                statusLabels={statusLabels}
                formatDate={formatDate}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

function MyFeedbackPanel({
  listMine, signedIn, onBack, ghostBtn, scrollPane, labels, types, statusLabels, formatDate,
}: {
  listMine: () => Promise<FeedbackRecord[]>;
  signedIn: boolean;
  onBack: () => void;
  ghostBtn: CSSProperties;
  scrollPane: CSSProperties;
  labels: Required<FeedbackLabels>;
  types: TypeOption[];
  statusLabels: Record<string, string>;
  formatDate: (iso: string) => string;
}) {
  const [rows, setRows] = useState<FeedbackRecord[] | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!signedIn) { setLoading(false); setErr(labels.signInToView); return; }
    let cancelled = false;
    listMine()
      .then((r) => { if (!cancelled) setRows(r); })
      .catch((e) => { if (!cancelled) setErr(e instanceof Error ? e.message : "Failed to load"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn]);

  const chip = (kind: "type" | "status"): CSSProperties => ({
    display: "inline-block", padding: "2px 6px", borderRadius: 999, fontSize: 10, fontWeight: 600, marginRight: 6,
    background: kind === "type" ? "var(--fw-bg)" : "var(--fw-accent)",
    color: kind === "type" ? "var(--fw-text-muted)" : "var(--fw-on-accent)",
    border: kind === "type" ? "1px solid var(--fw-border)" : "none",
  });
  const typeLabel = (t: string) => types.find((x) => x.type === t)?.label ?? DEFAULT_TYPES.find((x) => x.type === t)?.label ?? t;

  return (
    <div style={{ ...scrollPane, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <button type="button" onClick={onBack} style={{ ...ghostBtn, alignSelf: "flex-start", padding: "4px 8px", display: "inline-flex", alignItems: "center", gap: 4 }}>
        <ArrowLeftIcon size={12} /> {labels.back}
      </button>
      {loading && <p style={{ fontSize: 12, color: "var(--fw-text-muted)", margin: 0 }}>Loading…</p>}
      {err && !loading && <p style={{ fontSize: 12, color: "var(--fw-danger)", margin: 0 }}>{err}</p>}
      {rows && rows.length === 0 && !loading && <p style={{ fontSize: 12, color: "var(--fw-text-muted)", margin: 0 }}>{labels.noFeedback}</p>}
      {rows?.map((r) => {
        const created = r.createdAt ?? r.created_at;
        return (
          <div key={r.id} style={{ border: "1px solid var(--fw-border)", borderRadius: 8, padding: 10, background: "var(--fw-bg)", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap" }}>
              <span style={chip("type")}>{typeLabel(r.type)}</span>
              <span style={chip("status")}>{statusLabels[r.status] ?? r.status}</span>
              {created && <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--fw-text-muted)" }}>{formatDate(created)}</span>}
            </div>
            {r.subject && <div style={{ fontSize: 13, fontWeight: 600 }}>{r.subject}</div>}
            <div style={{ fontSize: 12, color: "var(--fw-text-muted)", overflow: "hidden", display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: 2 }}>{r.message}</div>
            {!!r.attachments?.length && (
              <div style={{ display: "flex", gap: 4 }}>
                {r.attachments.slice(0, 4).map((a, i) =>
                  a.url ? (
                    <img key={a.key + i} src={a.url} alt={a.kind} style={{ width: 40, height: 40, borderRadius: 4, objectFit: "cover", border: "1px solid var(--fw-border)" }} />
                  ) : (
                    <div key={a.key + i} title={a.key} style={{ width: 40, height: 40, borderRadius: 4, border: "1px solid var(--fw-border)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--fw-text-muted)" }}>
                      <ImageIcon size={16} />
                    </div>
                  ),
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── helpers ─────────────────────────────────────────────────────────────

const cropBtn: CSSProperties = { background: "transparent", color: "white", border: "1px solid rgba(255,255,255,0.3)", borderRadius: 5, padding: "4px 10px", fontSize: 11, cursor: "pointer" };

function clamp(v: number, lo: number, hi: number) { return Math.max(lo, Math.min(v, hi)); }
/**
 * The tries for fitting a screenshot under maxFileBytes: lossy types step quality down, then size;
 * PNG (lossless) only steps size down.
 */
export function encodeSteps(type: string): { quality: number; scale: number }[] {
  const lossy = type !== "image/png";
  return lossy
    ? [{ quality: 0.85, scale: 1 }, { quality: 0.7, scale: 1 }, { quality: 0.6, scale: 0.8 }, { quality: 0.55, scale: 0.6 }, { quality: 0.5, scale: 0.45 }]
    : [{ quality: 1, scale: 1 }, { quality: 1, scale: 0.75 }, { quality: 1, scale: 0.5 }, { quality: 1, scale: 0.35 }];
}

/** The output size for a w×h image whose longest side may be at most `max` (no upscaling). */
export function fitSide(w: number, h: number, max?: number) {
  const k = max && max > 0 ? Math.min(1, max / Math.max(w, h)) : 1;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

function fmtBytes(n: number) {
  return n >= 1024 * 1024 ? `${Math.round(n / (1024 * 1024))} MB` : `${Math.round(n / 1024)} KB`;
}

/**
 * Theme → CSS variables. Each one falls back to a host-page variable of
 * the same name, then to a default, so you can theme via the `theme` prop
 * or by setting `--fw-*` on :root.
 */
function themeVars(t?: FeedbackTheme): Record<string, string> {
  const v = (name: string, value: string | undefined, fallback: string) => value ?? `var(${name}, ${fallback})`;
  return {
    "--fw-accent": v("--feedback-accent", t?.accent, "#4f46e5"),
    "--fw-on-accent": v("--feedback-on-accent", t?.onAccent, "#ffffff"),
    "--fw-surface": v("--feedback-surface", t?.surface, "#ffffff"),
    "--fw-bg": v("--feedback-bg", t?.background, "#f8fafc"),
    "--fw-text": v("--feedback-text", t?.text, "#0f172a"),
    "--fw-text-muted": v("--feedback-text-muted", t?.textMuted, "#64748b"),
    "--fw-border": v("--feedback-border", t?.border, "#e2e8f0"),
    "--fw-danger": v("--feedback-danger", t?.danger, "#dc2626"),
  };
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] !== undefined) out[k] = o[k];
  return out;
}
