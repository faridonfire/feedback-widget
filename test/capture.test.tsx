import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FeedbackWidget, type FeedbackTransport } from "../src";
import { encodeSteps, fitSide } from "../src/FeedbackWidget";

afterEach(() => {
  cleanup();
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
});

describe("fitSide", () => {
  it("scales the longest side down to the limit, never up", () => {
    expect(fitSide(3200, 1800, 1600)).toEqual({ width: 1600, height: 900 });
    expect(fitSide(900, 2000, 1600)).toEqual({ width: 720, height: 1600 });
    expect(fitSide(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(fitSide(800, 600)).toEqual({ width: 800, height: 600 });
  });
});

describe("encodeSteps", () => {
  it("tries lower quality, then smaller sizes, for lossy types; only smaller sizes for PNG", () => {
    const jpg = encodeSteps("image/jpeg");
    expect(jpg[0]).toEqual({ quality: 0.85, scale: 1 });
    expect(jpg.every((s, i) => i === 0 || (s.quality <= jpg[i - 1]!.quality && s.scale <= jpg[i - 1]!.scale))).toBe(true);
    expect(encodeSteps("image/png").every((s) => s.quality === 1)).toBe(true);
  });
});

describe("the Screenshot button", () => {
  const base: FeedbackTransport = { submit: async () => ({}) };
  async function open(transport: FeedbackTransport, enableCapture?: boolean) {
    render(<FeedbackWidget transport={transport} enableCapture={enableCapture} />);
    fireEvent.click(screen.getByRole("button", { name: "Feedback" }));
    fireEvent.click(await screen.findByText("Bug Report"));
  }
  const withScreenShare = () =>
    Object.defineProperty(navigator, "mediaDevices", { value: { getDisplayMedia: async () => new MediaStream() }, configurable: true });

  it("shows when the backend takes attachments and the browser can share a tab", async () => {
    withScreenShare();
    await open({ ...base, uploadAttachment: async () => null });
    expect(screen.getByRole("button", { name: /Screenshot/ })).toBeTruthy();
  });

  it("hides without uploadAttachment, without screen sharing, or with enableCapture false", async () => {
    withScreenShare();
    await open(base);
    expect(screen.queryByRole("button", { name: /Screenshot/ })).toBeNull();
    cleanup();
    withScreenShare();
    await open({ ...base, uploadAttachment: async () => null }, false);
    expect(screen.queryByRole("button", { name: /Screenshot/ })).toBeNull();
    cleanup();
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    await open({ ...base, uploadAttachment: async () => null });
    expect(screen.queryByRole("button", { name: /Screenshot/ })).toBeNull();
  });
});
