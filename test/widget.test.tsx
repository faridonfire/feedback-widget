import { describe, expect, it, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import {
  FeedbackProvider,
  FeedbackWidget,
  createRestTransport,
  useFeedback,
  type FeedbackPayload,
  type FeedbackTransport,
} from "../src";

afterEach(cleanup);

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function fillAndSubmit(kind = "Feature Request", text = "Dark mode please") {
  fireEvent.click(screen.getByRole("button", { name: "Feedback" }));
  fireEvent.click(await screen.findByText(kind));
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  });
}

describe("createRestTransport", () => {
  it("POSTs to apiBase with bearer token and extra headers", async () => {
    const fetchMock = vi.fn(async () => jsonRes({ id: "fb_1" }));
    const t = createRestTransport({
      apiBase: "https://api.example.com/v1/",
      getToken: async () => "tok123",
      headers: () => ({ "X-Tenant": "acme" }),
      fetch: fetchMock as unknown as typeof fetch,
    });
    const res = await t.submit({ type: "bug", message: "x", path: "/", user: null, context: {}, metadata: {} });
    expect(res).toEqual({ id: "fb_1" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example.com/v1/feedback");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ Authorization: "Bearer tok123", "X-Tenant": "acme" });
  });

  it("supports custom endpoints, absolute URLs, and disabling features", () => {
    const t = createRestTransport({
      apiBase: "https://x.test",
      endpoints: { submit: "https://hooks.test/in", uploadUrl: false, mine: false },
    });
    expect(t.uploadAttachment).toBeUndefined();
    expect(t.listMine).toBeUndefined();
  });

  it("returns null from uploadAttachment when storage is off (503)", async () => {
    const fetchMock = vi.fn(async () => jsonRes({ error: "storage off" }, 503));
    const t = createRestTransport({ apiBase: "https://x.test", fetch: fetchMock as unknown as typeof fetch });
    const file = new File(["a"], "a.png", { type: "image/png" });
    expect(await t.uploadAttachment!({ file, kind: "attached" })).toBeNull();
  });

  it("surfaces the server error message", async () => {
    const fetchMock = vi.fn(async () => jsonRes({ error: "Rate limited" }, 429));
    const t = createRestTransport({ apiBase: "https://x.test", fetch: fetchMock as unknown as typeof fetch });
    await expect(t.submit({ type: "bug", message: "x", path: "/", user: null, context: {}, metadata: {} })).rejects.toThrow("Rate limited");
  });

  it("parses wrapped list responses", async () => {
    const fetchMock = vi.fn(async () => jsonRes({ items: [{ id: "1", type: "bug", status: "new", message: "m" }] }));
    const t = createRestTransport({ apiBase: "https://x.test", fetch: fetchMock as unknown as typeof fetch });
    expect(await t.listMine!()).toHaveLength(1);
  });
});

describe("FeedbackWidget", () => {
  it("sends user + context through a custom transport", async () => {
    const submit = vi.fn(async (_p: FeedbackPayload) => ({ id: "42" }));
    const onSubmitted = vi.fn();
    render(
      <FeedbackWidget
        transport={{ submit }}
        app="web"
        path="/settings"
        user={{ id: "u_1", name: "Ada", email: "ada@example.com" }}
        context={{ orgId: "org_9", plan: "pro" }}
        getContext={() => ({ release: "1.2.3" })}
        onSubmitted={onSubmitted}
      />,
    );
    await fillAndSubmit();
    await screen.findByText("Feedback received");
    const payload = submit.mock.calls[0][0];
    expect(payload).toMatchObject({
      type: "feature_request",
      app: "web",
      message: "Dark mode please",
      path: "/settings",
      user: { id: "u_1", name: "Ada", email: "ada@example.com" },
      context: { orgId: "org_9", plan: "pro", release: "1.2.3" },
    });
    expect(onSubmitted).toHaveBeenCalledWith({ id: "42" }, payload);
  });

  it("hides attachments and 'my feedback' when the transport lacks them", async () => {
    render(<FeedbackWidget transport={{ submit: async () => {} }} user={{ id: "u" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Feedback" }));
    expect(screen.queryByText("View my feedback")).toBeNull();
    fireEvent.click(screen.getByText("Bug Report"));
    expect(screen.queryByText("Attach")).toBeNull();
  });

  it("uses the provider's config and runtime setUser/setContext", async () => {
    const submit = vi.fn<FeedbackTransport["submit"]>(async () => {});
    function Login() {
      const fb = useFeedback();
      useEffect(() => {
        fb.setUser({ id: "u_7", email: "x@y.z" });
        fb.setContext({ role: "admin" });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    }
    render(
      <FeedbackProvider transport={{ submit }} context={{ tenant: "acme" }}>
        <Login />
        <FeedbackWidget />
      </FeedbackProvider>,
    );
    await fillAndSubmit("Bug Report", "Broken");
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(submit.mock.calls[0][0]).toMatchObject({
      type: "bug",
      user: { id: "u_7", email: "x@y.z" },
      context: { tenant: "acme", role: "admin" },
    });
  });

  it("can be opened from anywhere via useFeedback().open", async () => {
    function MenuItem() {
      const { open } = useFeedback();
      return <button onClick={open}>Help → Send feedback</button>;
    }
    render(
      <FeedbackProvider transport={{ submit: async () => {} }}>
        <MenuItem />
        <FeedbackWidget trigger={false} />
      </FeedbackProvider>,
    );
    expect(screen.queryByRole("button", { name: "Feedback" })).toBeNull();
    fireEvent.click(screen.getByText("Help → Send feedback"));
    expect(await screen.findByText("Send feedback")).toBeTruthy();
  });

  it("shows the backend error and stays on the form", async () => {
    render(<FeedbackWidget transport={{ submit: async () => { throw new Error("Nope"); } }} />);
    await fillAndSubmit();
    expect((await screen.findByRole("alert")).textContent).toBe("Nope");
  });

  it("works end-to-end over REST with apiBase + getToken", async () => {
    const fetchMock = vi.fn(async () => jsonRes({ id: "r1" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<FeedbackWidget apiBase="https://api.example.com" getToken={() => "abc"} user={{ id: "u" }} />);
    await fillAndSubmit();
    await screen.findByText("Feedback received");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example.com/feedback");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer abc");
    expect(JSON.parse(init.body as string).user).toEqual({ id: "u" });
    vi.unstubAllGlobals();
  });
});

describe("security", () => {
  it("never sends query strings or fragments in metadata", async () => {
    const { getBrowserMetadata } = await import("../src");
    window.history.pushState({}, "", "/reset?token=SECRET#access_token=SECRET2");
    const meta = getBrowserMetadata();
    expect(JSON.stringify(meta)).not.toContain("SECRET");
    expect(meta.url).toBe(`${window.location.origin}/reset`);
    window.history.pushState({}, "", "/");
  });

  it("does not forward the bearer token to the upload URL", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/upload-url")
        ? jsonRes({ uploadUrl: "https://storage.example.com/put/abc", key: "abc" })
        : new Response(null, { status: 200 }),
    );
    const t = createRestTransport({ apiBase: "https://api.test", getToken: () => "tok", fetch: fetchMock as unknown as typeof fetch });
    await t.uploadAttachment!({ file: new File(["a"], "a.png", { type: "image/png" }), kind: "attached" });
    const put = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(put[0]).toBe("https://storage.example.com/put/abc");
    expect(JSON.stringify(put[1].headers)).not.toContain("tok");
  });

  it("rejects a non-http upload URL from the server", async () => {
    const fetchMock = vi.fn(async () => jsonRes({ uploadUrl: "javascript:alert(1)", key: "k" }));
    const t = createRestTransport({ apiBase: "https://api.test", fetch: fetchMock as unknown as typeof fetch });
    await expect(t.uploadAttachment!({ file: new File(["a"], "a.png", { type: "image/png" }), kind: "attached" })).rejects.toThrow("Invalid upload URL");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("defaults to same-origin credentials", async () => {
    const fetchMock = vi.fn(async () => jsonRes({ id: "1" }));
    const t = createRestTransport({ apiBase: "https://api.test", fetch: fetchMock as unknown as typeof fetch });
    await t.submit({ type: "bug", message: "x", path: "/", user: null, context: {}, metadata: {} });
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].credentials).toBe("same-origin");
  });

  it("renders server-supplied text as text, not HTML", async () => {
    const listMine = async () => [{ id: "1", type: "bug", status: "new", message: "<img src=x onerror=alert(1)>", subject: "<b>hi</b>" }];
    render(<FeedbackWidget transport={{ submit: async () => {}, listMine }} user={{ id: "u" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Feedback" }));
    fireEvent.click(screen.getByText("View my feedback"));
    expect(await screen.findByText("<b>hi</b>")).toBeTruthy();
    expect(document.querySelector("img[src='x']")).toBeNull();
  });
});
