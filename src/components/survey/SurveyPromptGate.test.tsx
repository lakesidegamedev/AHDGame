// @vitest-environment happy-dom
import type { Survey } from "posthog-js";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  user: {
    id: "user-1",
    singleplayer: false,
    character: { needsStatAllocation: false, needsWealthTierRepick: false },
  } as {
    id: string;
    singleplayer?: boolean;
    character?: { needsStatAllocation?: boolean; needsWealthTierRepick?: boolean };
  } | null,
  navData: { pendingSeasonRecapId: null as string | null },
}));

const surveyState = vi.hoisted(() => ({
  snapshot: { status: "none", survey: null } as
    | { status: "loading" | "unavailable" | "none"; survey: null }
    | { status: "ready"; survey: Survey },
}));

let pathname = "/profile";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/contexts/AuthDataContext", () => ({
  useOptionalAuthMe: () => authState,
}));
vi.mock("@/lib/analytics/playerSurvey", () => ({
  usePlayerSurvey: () => surveyState.snapshot,
}));
vi.mock("@/lib/notifications/surveyPrompt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/notifications/surveyPrompt")>();
  return { ...actual, ensureSurveyPromptNotification: vi.fn(async () => {}) };
});

import { ensureSurveyPromptNotification, surveyPromptKey } from "@/lib/notifications/surveyPrompt";
import { SurveyPromptGate } from "./SurveyPromptGate";

const survey = {
  id: "survey-1",
  name: "A House Divided: Player Feedback",
  type: "api",
  current_iteration: 2,
  questions: [],
} as unknown as Survey;

const mockedEnsure = vi.mocked(ensureSurveyPromptNotification);

beforeEach(() => {
  pathname = "/profile";
  window.sessionStorage.clear();
  authState.user = {
    id: "user-1",
    singleplayer: false,
    character: { needsStatAllocation: false, needsWealthTierRepick: false },
  };
  authState.navData = { pendingSeasonRecapId: null };
  surveyState.snapshot = { status: "ready", survey };
  mockedEnsure.mockClear();
});

afterEach(cleanup);

describe("SurveyPromptGate", () => {
  it("shows once per browser session and creates the durable inbox notification", async () => {
    const view = render(<SurveyPromptGate />);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Player survey")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Take survey" }).getAttribute("href")).toBe("/survey");
    await waitFor(() => expect(mockedEnsure).toHaveBeenCalledWith("survey-1", 2));
    expect(
      window.sessionStorage.getItem(`ahd:survey-prompt-shown:${surveyPromptKey("survey-1", 2)}`)
    ).toBe("1");

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    view.unmount();
    render(<SurveyPromptGate />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows again on the next login session when the survey is still unanswered", async () => {
    render(<SurveyPromptGate />);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    cleanup();
    window.sessionStorage.clear();
    render(<SurveyPromptGate />);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("does not cover the survey page itself but still ensures the inbox link", async () => {
    pathname = "/survey";
    render(<SurveyPromptGate />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(mockedEnsure).toHaveBeenCalledWith("survey-1", 2));
  });

  it("defers to the blocking stat allocation gate", async () => {
    authState.user = {
      id: "user-1",
      singleplayer: false,
      character: { needsStatAllocation: true, needsWealthTierRepick: false },
    };
    render(<SurveyPromptGate />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders nothing when no survey matches", () => {
    surveyState.snapshot = { status: "none", survey: null };
    render(<SurveyPromptGate />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockedEnsure).not.toHaveBeenCalled();
  });
});
