import { afterEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { createPlayerSuggestionGitHubIssue, syncSuggestionToGitHub } from "./github";

vi.mock("@/lib/config/services", () => ({
  servicesConfig: {
    gitToken: () => "test-token",
    githubRepo: () => "test/repository",
  },
}));
vi.mock("@sentry/nextjs", () => ({
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

const suggestion = {
  issueNumber: 7,
  title: "Let @someone vote twice",
  description: "Ask @another_player how it should work",
  category: "feature_request",
  gameSystem: "meta_other",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("player suggestion issues", () => {
  it("files the idea with a link to its thread and pings nobody", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json({ html_url: "https://github.com/test/repository/issues/9", number: 9 })
      );
    vi.stubGlobal("fetch", fetchMock);

    // Callers hold these fields too. They must not reach a public issue even if passed.
    const withPrivateFields = {
      ...suggestion,
      reporterUsername: "secret_reporter",
      screenshotUrl: "https://example.test/private.png",
      context: { recentActions: [{ label: "Viewed secret page" }] },
    };
    await expect(createPlayerSuggestionGitHubIssue(withPrivateFields)).resolves.toEqual({
      url: "https://github.com/test/repository/issues/9",
      number: 9,
    });

    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    const text = `${sent.title}\n${sent.body}`;
    expect(text).toContain("/feedback/7");
    expect(text).toContain("how it should work");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("private.png");
    expect(text).not.toContain("@someone");
    expect(text).not.toContain("@another_player");
  });

  it("retains HTTP status and response in one structured failure event", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Unavailable", { status: 503 })));

    await expect(createPlayerSuggestionGitHubIssue(suggestion)).resolves.toBeNull();

    expect(Sentry.captureMessage).toHaveBeenCalledExactlyOnceWith(
      "[createPlayerSuggestionGitHubIssue] GitHub API error:",
      expect.objectContaining({
        tags: { component: "createPlayerSuggestionGitHubIssue" },
        extra: { status: 503, response: "Unavailable" },
      })
    );
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it("captures a thrown request error once with its component", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("Request failed");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(error));

    await expect(createPlayerSuggestionGitHubIssue(suggestion)).resolves.toBeNull();

    expect(Sentry.captureException).toHaveBeenCalledExactlyOnceWith(
      error,
      expect.objectContaining({ tags: { component: "createPlayerSuggestionGitHubIssue" } })
    );
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
  });
});

describe("suggestion status sync", () => {
  it("leaves the issue alone when the link points at another repository", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await syncSuggestionToGitHub({
      githubIssueUrl: "https://github.com/test/old-repository/issues/12",
      previousStatus: "planned",
      newStatus: "completed",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("closes the linked issue and comments with the status only", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({}));
    vi.stubGlobal("fetch", fetchMock);

    await syncSuggestionToGitHub({
      githubIssueUrl: "https://github.com/test/repository/issues/12",
      previousStatus: "planned",
      newStatus: "completed",
    });

    const calls = fetchMock.mock.calls.map(([url, init]) => ({ url, ...init }));
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.url).toBe("https://api.github.com/repos/test/repository/issues/12");
    expect(JSON.parse(patch!.body)).toEqual({ state: "closed", state_reason: "completed" });
    const comment = calls.find((c) => c.url.endsWith("/comments"));
    expect(JSON.parse(comment!.body)).toEqual({ body: "**Status:** Planned → Completed" });
  });
});
