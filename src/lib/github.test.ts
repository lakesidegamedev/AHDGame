import { afterEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import { createGitHubIssue } from "./github";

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

const feedback = {
  issueNumber: 1,
  type: "bug" as const,
  title: "Test feedback",
  description: "Test description",
  category: "other",
  context: {
    pathname: "/",
    url: "https://example.test/",
    capturedAt: "2026-12-08T00:00:00Z",
    recentActions: [],
    viewport: { width: 800, height: 600 },
  },
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("GitHub failure logging", () => {
  it("retains HTTP status and response in one structured failure event", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Unavailable", { status: 503 })));

    await expect(createGitHubIssue(feedback)).resolves.toBeNull();

    expect(console.error).toHaveBeenCalledWith("[createGitHubIssue] GitHub API error:", "", {
      status: 503,
      response: "Unavailable",
    });
    expect(Sentry.captureMessage).toHaveBeenCalledExactlyOnceWith(
      "[createGitHubIssue] GitHub API error:",
      expect.objectContaining({
        tags: { component: "createGitHubIssue" },
        extra: { status: 503, response: "Unavailable" },
      })
    );
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it("captures a thrown request error once with its component", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("Request failed");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(error));

    await expect(createGitHubIssue(feedback)).resolves.toBeNull();

    expect(Sentry.captureException).toHaveBeenCalledExactlyOnceWith(
      error,
      expect.objectContaining({ tags: { component: "createGitHubIssue" } })
    );
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
  });
});
