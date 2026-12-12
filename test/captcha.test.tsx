import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FeedbackWidget, type FeedbackPayload, type FeedbackTransport } from "../src";
import { verifyTurnstile } from "../src/server";

type RenderOpts = { callback: (t: string) => void; sitekey: string; action: string };

let rendered: RenderOpts[] = [];
const reset = vi.fn();

beforeEach(() => {
  rendered = [];
  reset.mockClear();
  window.turnstile = {
    render: (_el, opts) => {
      rendered.push(opts as unknown as RenderOpts);
      return `w${rendered.length}`;
    },
    reset,
    remove: vi.fn(),
  };
});
afterEach(() => {
  cleanup();
  delete window.turnstile;
});

async function openForm() {
  fireEvent.click(screen.getByRole("button", { name: "Feedback" }));
  fireEvent.click(await screen.findByText("Bug Report"));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Broken" } });
}

describe("captcha (Turnstile)", () => {
  it("keeps Submit disabled until the check passes, sends the token, and needs a fresh check after a failed try", async () => {
    const sent: FeedbackPayload[] = [];
    let fail = true;
    const transport: FeedbackTransport = {
      submit: async (p) => {
        sent.push(p);
        if (fail) throw new Error("captcha_failed");
      },
    };
    render(<FeedbackWidget transport={transport} captcha={{ provider: "turnstile", siteKey: "1x00000000000000000000AA" }} />);
    await openForm();
    await waitFor(() => expect(rendered.length).toBe(1));
    expect(rendered[0]!.sitekey).toBe("1x00000000000000000000AA");
    expect(rendered[0]!.action).toBe("feedback");
    const submit = screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    act(() => rendered[0]!.callback("tok-1"));
    expect(submit.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(sent[0]!.captchaToken).toBe("tok-1");
    expect(reset).toHaveBeenCalledWith("w1");
    expect(submit.disabled).toBe(true);
    fail = false;
    act(() => rendered[0]!.callback("tok-2"));
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(sent[1]!.captchaToken).toBe("tok-2");
    expect(await screen.findByText("Feedback received")).toBeTruthy();
  });

  it("sends no captchaToken when captcha is off", async () => {
    const sent: FeedbackPayload[] = [];
    render(<FeedbackWidget transport={{ submit: async (p) => void sent.push(p) }} />);
    await openForm();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    });
    expect(rendered.length).toBe(0);
    expect(sent[0]!.captchaToken).toBeUndefined();
  });
});

describe("verifyTurnstile", () => {
  const ok = (body: object) => vi.fn(async () => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }));

  it("accepts a valid token for the right action and host, posting the secret and token", async () => {
    const f = ok({ success: true, action: "feedback", hostname: "pipematic.ai" });
    const r = await verifyTurnstile({ token: "t", secret: "s", remoteip: "1.2.3.4", expectedHostname: "pipematic.ai", fetch: f as unknown as typeof fetch });
    expect(r.success).toBe(true);
    const body = (f.mock.calls[0] as unknown as [string, RequestInit])[1].body as URLSearchParams;
    expect(body.get("secret")).toBe("s");
    expect(body.get("response")).toBe("t");
    expect(body.get("remoteip")).toBe("1.2.3.4");
  });

  it("rejects a missing token without calling Cloudflare, and a wrong action or host", async () => {
    const f = ok({ success: true, action: "login", hostname: "evil.example" });
    expect((await verifyTurnstile({ token: "", secret: "s", fetch: f as unknown as typeof fetch })).errorCodes).toEqual(["missing-input-response"]);
    expect(f).not.toHaveBeenCalled();
    expect((await verifyTurnstile({ token: "t", secret: "s", fetch: f as unknown as typeof fetch })).errorCodes).toContain("action-mismatch");
    const g = ok({ success: true, action: "feedback", hostname: "evil.example" });
    expect((await verifyTurnstile({ token: "t", secret: "s", expectedHostname: "pipematic.ai", fetch: g as unknown as typeof fetch })).errorCodes).toContain("hostname-mismatch");
  });

  it("passes on Cloudflare's failure and network errors as success false", async () => {
    const bad = ok({ success: false, "error-codes": ["timeout-or-duplicate"] });
    expect(await verifyTurnstile({ token: "t", secret: "s", fetch: bad as unknown as typeof fetch })).toMatchObject({ success: false, errorCodes: ["timeout-or-duplicate"] });
    const down = vi.fn(async () => {
      throw new Error("down");
    });
    expect((await verifyTurnstile({ token: "t", secret: "s", fetch: down as unknown as typeof fetch })).errorCodes).toEqual(["network-error"]);
  });
});

describe("captcha (challenge from your server)", () => {
  it("shows the question, sends <id>:<answer>, and asks a new question after each try", async () => {
    const sent: FeedbackPayload[] = [];
    let n = 0;
    const fetchChallenge = vi.fn(async () => ({ id: `c${++n}`, question: n === 1 ? "What is 2 + 3?" : "What is 4 + 4?" }));
    const transport: FeedbackTransport = {
      submit: async (p) => {
        sent.push(p);
        throw new Error("captcha_failed");
      },
    };
    render(<FeedbackWidget transport={transport} captcha={{ provider: "challenge", fetchChallenge }} />);
    await openForm();
    const input = await screen.findByLabelText(/What is 2 \+ 3\?/);
    const submit = screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(input, { target: { value: " 5 " } });
    expect(submit.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(sent[0]!.captchaToken).toBe("c1:5");
    expect(await screen.findByLabelText(/What is 4 \+ 4\?/)).toBeTruthy();
    expect(fetchChallenge).toHaveBeenCalledTimes(2);
    expect(submit.disabled).toBe(true);
  });
});
