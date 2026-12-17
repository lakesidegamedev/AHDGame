import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ensureSurveyPromptNotification,
  markSurveyPromptNotificationSeen,
  surveyPromptKey,
} from "./surveyPrompt";
import { resolveSourceLink } from "@/lib/inbox/sourceLink";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("survey prompt helpers", () => {
  it("keys a notification by survey id and iteration", () => {
    expect(surveyPromptKey("survey-1", null)).toBe("survey-1");
    expect(surveyPromptKey("survey-1", 0)).toBe("survey-1");
    expect(surveyPromptKey("survey-1", 2)).toBe("survey-1_2");
  });

  it("links the inbox notification to the survey page", () => {
    expect(resolveSourceLink("player_survey", { surveyId: "survey-1" })).toEqual({
      label: "Open player survey",
      hint: "Share your feedback on the current iteration.",
      href: "/survey",
    });
  });

  it("posts ensure and seen actions to the notification endpoint", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);

    await ensureSurveyPromptNotification("survey-1", 2);
    markSurveyPromptNotificationSeen("survey-1", 2);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/notifications/survey-prompt",
      expect.objectContaining({ method: "POST", keepalive: true })
    );
    const bodies = fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)));
    expect(bodies).toEqual([
      { action: "ensure", surveyId: "survey-1", surveyIteration: 2 },
      { action: "seen", surveyId: "survey-1", surveyIteration: 2 },
    ]);
  });
});
