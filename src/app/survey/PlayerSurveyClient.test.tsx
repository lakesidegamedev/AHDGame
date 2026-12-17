// @vitest-environment happy-dom
import type { Survey } from "posthog-js";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  capturePlayerSurveyShown,
  dismissPlayerSurvey,
  submitPlayerSurvey,
  usePlayerSurvey,
} from "@/lib/analytics/playerSurvey";
import { PlayerSurveyClient, PlayerSurveyWizard } from "./PlayerSurveyClient";

vi.mock("@/lib/analytics/playerSurvey", () => ({
  capturePlayerSurveyShown: vi.fn(async () => {}),
  dismissPlayerSurvey: vi.fn(async () => {}),
  submitPlayerSurvey: vi.fn(async () => {}),
  usePlayerSurvey: vi.fn(),
}));

const makeSurvey = (questions: Survey["questions"]): Survey =>
  ({
    id: "survey-1",
    name: "A House Divided - Player Feedback",
    description: "Help us shape the next iteration.",
    type: "api",
    current_iteration: 2,
    current_iteration_start_date: "2026-12-17T00:00:00Z",
    questions,
  }) as Survey;

const survey = makeSurvey([
  {
    id: "q-single",
    type: "single_choice",
    question: "Should the world reset sooner?",
    choices: ["Yes", "No", "Not sure"],
  },
  {
    id: "q-multi",
    type: "multiple_choice",
    question: "Which systems are hardest to understand?",
    choices: ["Trade", "Elections", "Companies"],
    optional: true,
  },
  {
    id: "q-rating",
    type: "rating",
    scale: 10,
    display: "number",
    question: "How likely are you to recommend the game?",
    lowerBoundLabel: "Not likely",
    upperBoundLabel: "Very likely",
  },
  {
    id: "q-open",
    type: "open",
    question: "Anything else?",
    optional: true,
  },
]);

const mockedShown = vi.mocked(capturePlayerSurveyShown);
const mockedDismissed = vi.mocked(dismissPlayerSurvey);
const mockedSubmitted = vi.mocked(submitPlayerSurvey);
const mockedHook = vi.mocked(usePlayerSurvey);

beforeEach(() => {
  window.history.replaceState({}, "", "/survey");
  mockedShown.mockClear();
  mockedDismissed.mockClear();
  mockedSubmitted.mockClear();
  mockedHook.mockReturnValue({ status: "loading", survey: null });
});

afterEach(cleanup);

describe("PlayerSurveyWizard", () => {
  it("fires survey shown once and blocks a required question until answered", () => {
    render(<PlayerSurveyWizard survey={survey} onSubmitted={vi.fn()} />);

    expect(mockedShown).toHaveBeenCalledOnce();
    expect(mockedShown).toHaveBeenCalledWith(survey);
    expect(screen.getByText("Question 1 of 4")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it("walks through single choice, multiple choice, rating, and optional open text", () => {
    const onSubmitted = vi.fn();
    render(<PlayerSurveyWizard survey={survey} onSubmitted={onSubmitted} />);

    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByText("Question 2 of 4")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Trade" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Companies" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByText("Question 3 of 4")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Rate 8" }));
    expect(screen.getByRole("button", { name: "Rate 8" }).getAttribute("aria-pressed")).toBe(
      "true"
    );
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByText("Question 4 of 4")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "More tooltips" } });
    expect(screen.getByRole("button", { name: "Skip" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Submit" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(onSubmitted).toHaveBeenCalledOnce();
    expect(mockedSubmitted).toHaveBeenCalledWith(
      survey,
      {
        "q-single": "Yes",
        "q-multi": ["Trade", "Companies"],
        "q-rating": 8,
        "q-open": "More tooltips",
      },
      expect.any(String)
    );
    expect(mockedDismissed).not.toHaveBeenCalled();
  });

  it("lets an optional last question be skipped blank and submits", () => {
    const onSubmitted = vi.fn();
    render(<PlayerSurveyWizard survey={survey} onSubmitted={onSubmitted} />);
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Rate 5" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    expect(onSubmitted).toHaveBeenCalledOnce();
    expect(mockedSubmitted).toHaveBeenCalledWith(
      survey,
      { "q-single": "No", "q-rating": 5 },
      expect.any(String)
    );
  });

  it("fires survey dismissed with a partial payload on pagehide after an answer", () => {
    render(<PlayerSurveyWizard survey={survey} onSubmitted={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    window.dispatchEvent(new Event("pagehide"));

    expect(mockedDismissed).toHaveBeenCalledOnce();
    expect(mockedDismissed).toHaveBeenCalledWith(survey, { "q-single": "Yes" }, expect.any(String));
  });

  it("fires survey dismissed from the dismiss control", () => {
    render(<PlayerSurveyWizard survey={survey} onSubmitted={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss survey" }));
    expect(mockedDismissed).toHaveBeenCalledOnce();
    expect(mockedSubmitted).not.toHaveBeenCalled();
  });

  it("does not fire a second dismissal after submitting", () => {
    render(<PlayerSurveyWizard survey={survey} onSubmitted={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Rate 9" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    window.dispatchEvent(new Event("pagehide"));

    expect(mockedSubmitted).toHaveBeenCalledOnce();
    expect(mockedDismissed).not.toHaveBeenCalled();
  });
});

describe("PlayerSurveyClient states", () => {
  it("shows the cookie notice when PostHog is unavailable", () => {
    mockedHook.mockReturnValue({ status: "unavailable", survey: null });
    render(<PlayerSurveyClient />);
    expect(
      screen.getByText("Survey unavailable. It needs cookies enabled for this site.")
    ).toBeTruthy();
  });

  it("shows the no survey state when no API survey is active", () => {
    mockedHook.mockReturnValue({ status: "none", survey: null });
    render(<PlayerSurveyClient />);
    expect(screen.getByText("No survey right now")).toBeTruthy();
  });

  it("shows a thank-you state after the survey is submitted", () => {
    mockedHook.mockReturnValue({ status: "ready", survey });
    render(<PlayerSurveyClient />);
    expect(screen.getByText("A House Divided - Player Feedback")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Rate 10" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    expect(screen.getByText("Thank you for your feedback!")).toBeTruthy();
    expect(mockedSubmitted).toHaveBeenCalledOnce();
  });
});
