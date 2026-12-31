// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import type { AskAnswerPayload, AskStreamEvent } from "./askDrawerApi";

const api = vi.hoisted(() => ({
  emit: null as null | ((event: AskStreamEvent) => void),
  finish: null as null | ((payload: AskAnswerPayload) => void),
  suggest: vi.fn(),
  askQuestion: null as null | ReturnType<typeof vi.fn>,
}));

vi.mock("./askDrawerApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./askDrawerApi")>();
  return {
    ...actual,
    askJson: vi.fn(() => Promise.resolve({ usage: null })),
    suggestQuestions: api.suggest,
    askQuestion: (api.askQuestion = vi.fn(
      (_body: unknown, _signal: AbortSignal, onEvent: (event: AskStreamEvent) => void) =>
        new Promise((resolve) => {
          api.emit = onEvent;
          api.finish = (payload) => resolve({ ok: true, status: 200, payload });
        })
    )),
  };
});

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

let advice: unknown = null;
vi.stubGlobal(
  "fetch",
  vi.fn(() => Promise.resolve(new Response(JSON.stringify({ advice }), { status: 200 })))
);

import { askJson } from "./askDrawerApi";
import { AskDrawerPanel } from "./AskDrawerPanel";
import { groupThreads, threadGroup } from "./AskThreadList";

function renderPanel() {
  return render(
    <AskDrawerPanel side="right" onClose={() => undefined} onSwapSide={() => undefined} />
  );
}

async function ask(text: string) {
  fireEvent.change(screen.getByLabelText("Your question"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  });
}

const usageWith = (left: number) => ({
  used: 1,
  limit: 20,
  remaining: 19,
  resetAt: 0,
  full: { limit: 3, left },
});

describe("AskDrawerPanel", () => {
  beforeEach(() => {
    vi.useRealTimers();
    api.emit = null;
    api.finish = null;
    api.suggest.mockReset();
    api.suggest.mockResolvedValue({ questions: [] });
  });

  it("leads with the player's own tip and asks about it", async () => {
    advice = {
      id: "loss",
      title: "Harbor Steel is earning less.",
      why: "Profit fell this week.",
      link: "/corporation/1",
      tone: "warn",
    };
    renderPanel();
    expect(await screen.findByText("Harbor Steel is earning less.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open page" }).getAttribute("href")).toBe(
      "/corporation/1"
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show me why" }));
    });
    const sent = (api.askQuestion?.mock.calls.at(-1)?.[0] as { question: string }).question;
    expect(sent).toContain("Harbor Steel is earning less.");
    advice = null;
  });

  it("offers to explain the page when nothing about the player stands out", async () => {
    renderPanel();
    expect(await screen.findByRole("button", { name: "Explain this page" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open page" })).toBeNull();
  });

  it("stops and starts reading the page from the chip and the plus menu", async () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Stop reading this page" }));
    expect(screen.queryByRole("button", { name: "Stop reading this page" })).toBeNull();
    await ask("Why did my approval drop?");
    expect(api.askQuestion?.mock.calls.at(-1)?.[0]).not.toHaveProperty("pageContext");
    fireEvent.click(screen.getByRole("button", { name: "Answer options" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Read this page" }));
    expect(screen.getByRole("button", { name: "Stop reading this page" })).toBeTruthy();
  });

  it("closes only the menu on Escape, then the drawer", () => {
    const onClose = vi.fn();
    render(<AskDrawerPanel side="right" onClose={onClose} onSwapSide={() => undefined} />);
    const trigger = screen.getByRole("button", { name: "Andy menu" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menuitem", { name: "Open full page" }).getAttribute("href")).toBe(
      "/andy"
    );
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the ack first, the research steps live, then the answer", async () => {
    renderPanel();
    await ask("How do I build union support?");

    act(() =>
      api.emit?.({
        event: "ack",
        data: { text: "I'll look into how to build union support for you." },
      })
    );
    expect(screen.getByText("I'll look into how to build union support for you.")).toBeTruthy();

    act(() =>
      api.emit?.({ event: "status", data: { label: "Searching the wiki", phase: "search" } })
    );
    act(() =>
      api.emit?.({ event: "status", data: { label: "Reading the union code", phase: "read" } })
    );
    // The latest step is the status line; the full list sits behind "Show".
    expect(screen.getByText("Reading the union code")).toBeTruthy();
    expect(screen.queryByText("Searching the wiki")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 2" }));
    expect(screen.getByText("Searching the wiki")).toBeTruthy();
    expect(document.querySelector("article [data-andy-mood]")?.getAttribute("data-andy-mood")).toBe(
      "reading"
    );

    act(() => api.emit?.({ event: "delta", data: "Join a union and " }));
    expect(document.querySelector("[data-andy-alert]")).toBeTruthy();
    expect(document.querySelector("header [data-andy-mood]")?.getAttribute("data-andy-mood")).toBe(
      "alert"
    );

    await act(async () => {
      api.finish?.({ answer: "Join a union and organise.", followups: [] });
    });
    expect(screen.getByText("Join a union and organise.")).toBeTruthy();
    // The ack only lasts until the answer starts.
    expect(screen.queryByText("I'll look into how to build union support for you.")).toBeNull();
    expect(document.querySelector("[data-andy-alert]")).toBeNull();
  });

  it("shows a drafted action as a confirm card", async () => {
    renderPanel();
    await ask("File this as a suggestion");
    await act(async () => {
      api.finish?.({
        answer: "I can file this as a suggestion. Here's the draft. Send it?",
        proposedAction: {
          id: "act_1234567890abcdef",
          kind: "suggestion",
          title: "Union support map",
          description: "Show union support by state.",
        },
      });
    });
    expect(screen.getByRole("region", { name: "Suggestion draft" })).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Union support map");
  });

  it("always reads live data, with no toggle, and shows what the answer cost", async () => {
    renderPanel();
    expect(screen.queryByText("Code + live data")).toBeNull();
    expect(screen.queryByText("Code only")).toBeNull();
    await ask("Why did my approval drop?");
    expect(api.askQuestion?.mock.calls[0][0]).toMatchObject({ useMcp: true });
    await act(async () => {
      api.finish?.({
        answer: "Your party lost a vote.",
        usedMcp: true,
        charge: { cost: 0.6, percentOfDaily: 3, reasons: ["live data", "chart"] },
      });
    });
    expect(screen.queryByText("Used 3% of today's energy (live data, chart)")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Sources/ }));
    expect(screen.getByText("About this answer")).toBeTruthy();
    expect(screen.getByText("Used 3% of today's energy (live data, chart)")).toBeTruthy();
  });

  it("says a stopped answer used no energy", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    await act(async () => {
      api.finish?.({ stopped: true });
    });
    expect(screen.getByText("Stopped. This did not use any energy.")).toBeTruthy();
  });

  it("offers page-aware starter questions once they arrive", async () => {
    vi.useFakeTimers();
    api.suggest.mockResolvedValue({
      questions: [
        "How do I build union support in my state?",
        "What does union membership change?",
        "Who leads the biggest union here?",
      ],
      source: "page",
    });
    renderPanel();
    // The static starters show while the suggestions load.
    expect(screen.getByText("What should I do next here?")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(api.suggest).toHaveBeenCalledTimes(1);
    expect(screen.getByText("How do I build union support in my state?")).toBeTruthy();
    expect(screen.queryByText("What should I do next here?")).toBeNull();
    vi.useRealTimers();
  });

  it("reports an answer with a reason, as on the Ask site", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    await act(async () => {
      api.finish?.({ answer: "Your party lost a vote.", answerId: 42, convId: "c1" });
    });
    fireEvent.click(screen.getByRole("button", { name: "Bad answer" }));
    const send = screen.getByRole("button", { name: "Send report" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Missing sources" }));
    fireEvent.change(screen.getByLabelText("Report detail"), { target: { value: "No link" } });
    await act(async () => {
      fireEvent.click(send);
    });
    expect(vi.mocked(askJson)).toHaveBeenCalledWith("answer/feedback", {
      answerId: 42,
      rating: "down",
      reason: "Missing sources: No link",
    });
    expect(screen.getByText("Reported. Thank you.")).toBeTruthy();
  });

  it("shares a finished thread", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    await act(async () => {
      api.finish?.({ answer: "Your party lost a vote.", answerId: 42, convId: "c1" });
    });
    vi.mocked(askJson).mockResolvedValueOnce({ url: "https://ask.lakesidegames.net/s/abc" });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share this chat" }));
    });
    expect(vi.mocked(askJson)).toHaveBeenCalledWith("conversation/share", { id: "c1" });
    expect(writeText).toHaveBeenCalledWith("https://ask.lakesidegames.net/s/abc");
    expect(screen.getByText("Link copied")).toBeTruthy();
  });
});

describe("AskDrawerPanel chat layout", () => {
  beforeEach(() => {
    vi.useRealTimers();
    api.suggest.mockReset();
    api.suggest.mockResolvedValue({ questions: [] });
    vi.mocked(askJson).mockClear();
  });

  it("shows the question as a bubble with no Answer label", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    await act(async () => {
      api.finish?.({ answer: "Your party lost a vote." });
    });
    expect(screen.getByText("Why did my approval drop?").tagName).toBe("P");
    expect(screen.queryByText("Answer")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Why did my approval drop?" })).toBeNull();
  });

  it("lists two follow-ups to tap", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    await act(async () => {
      api.finish?.({
        answer: "Your party lost a vote.",
        followups: ["First follow-up?", "Second follow-up?", "Third follow-up?"],
      });
    });
    expect(screen.queryByText("Third follow-up?")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "First follow-up?" }));
    });
    expect(api.askQuestion?.mock.calls.at(-1)?.[0]).toMatchObject({ question: "First follow-up?" });
  });

  it("offers Think harder from the More menu while one is left", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    await act(async () => {
      api.finish?.({ answer: "Your party lost a vote.", usage: usageWith(1) });
    });
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "Think harder (1 left today)" }));
    });
    expect(api.askQuestion?.mock.calls.at(-1)?.[0]).toMatchObject({
      question: "Why did my approval drop?",
      harder: true,
    });
    await act(async () => {
      api.finish?.({ answer: "Two votes, in fact.", full: true, usage: usageWith(0) });
    });
    fireEvent.click(screen.getAllByRole("button", { name: "More" }).at(-1)!);
    expect(screen.getByRole("menuitem", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Think harder (0 left today)" })).toBeNull();
  });

  it("keeps sources in one panel behind a pill", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    await act(async () => {
      api.finish?.({
        answer: "Your party lost a vote.",
        citations: [
          { label: "Approval wiki page", url: "https://ask.lakesidegames.net/x", kind: "wiki" },
        ],
        liveSources: [{ label: "Party approval" }],
      });
    });
    expect(screen.queryByText("Approval wiki page")).toBeNull();
    const pill = screen.getByRole("button", { name: /^Sources/ });
    expect(pill.textContent).toContain("2");
    fireEvent.click(pill);
    expect(screen.getByRole("heading", { name: "Sources 2" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Code and documentation" })).toBeTruthy();
    expect(screen.getByText("Approval wiki page")).toBeTruthy();
    expect(screen.getByText("Live game data read")).toBeTruthy();
    expect(screen.getByText("Party approval")).toBeTruthy();
    fireEvent.click(pill);
    expect(screen.queryByText("Approval wiki page")).toBeNull();
  });

  it("keeps what Andy did in the Sources panel", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    act(() =>
      api.emit?.({ event: "status", data: { label: "Reading approval code", phase: "read" } })
    );
    await act(async () => {
      api.finish?.({ answer: "Your party lost a vote." });
    });
    expect(screen.queryByText("Reading approval code")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Sources/ }));
    expect(screen.getByText("Reading approval code")).toBeTruthy();
  });

  it("shows a quiet rate line that opens the report form on thumbs down", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    await act(async () => {
      api.finish?.({
        answer: "Your party lost a vote.",
        answerId: 42,
        convId: "c1",
        ratePrompt: { text: "Did this answer your question?", lowConfidence: true },
      });
    });
    expect(screen.getByText("Did this answer your question?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "No, this did not help" }));
    expect(screen.getByRole("button", { name: "Send report" })).toBeTruthy();
    expect(screen.queryByText("Did this answer your question?")).toBeNull();
  });

  it("lets the rate line be dismissed", async () => {
    renderPanel();
    await ask("Why did my approval drop?");
    await act(async () => {
      api.finish?.({
        answer: "Your party lost a vote.",
        answerId: 42,
        ratePrompt: { text: "Did this help?" },
      });
    });
    const line = screen.getByText("Did this help?");
    expect(line).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Did this help?")).toBeNull();
  });
});

describe("thread groups", () => {
  const now = new Date(2026, 9, 29, 12);
  const day = 86_400_000;

  it("sorts threads into the Ask site's sections", () => {
    expect(threadGroup(now.getTime() - 1000, now)).toBe("Today");
    expect(threadGroup(now.getTime() - day, now)).toBe("Yesterday");
    expect(threadGroup(now.getTime() - 3 * day, now)).toBe("Previous 7 days");
    expect(threadGroup(now.getTime() - 30 * day, now)).toBe("Older");
  });

  it("puts pinned threads first and lists search results as matches", () => {
    const convs = [
      { id: "a", pinned: true, updated: now.getTime() - 30 * day },
      { id: "b", updated: now.getTime() },
    ];
    expect(groupThreads(convs, false, now).map((g) => g.label)).toEqual(["Pinned", "Today"]);
    expect(groupThreads(convs, true, now).map((g) => g.label)).toEqual(["Matches"]);
  });
});
