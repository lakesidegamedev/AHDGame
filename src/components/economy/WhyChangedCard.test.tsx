/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { WhyChangedCard } from "./WhyChangedCard";

describe("WhyChangedCard", () => {
  it("renders title, headline, badge, and drivers in the unified receipt layout", () => {
    render(
      <WhyChangedCard
        receipt={{
          title: "Economy 5-Second Receipt",
          headline: "GDP is running at +2.6%/yr with 2.1% inflation.",
          badge: { label: "Growing", tone: "positive" },
          drivers: [
            {
              label: "Corporate output",
              detail: "Businesses grew at +3.1%/yr.",
              tone: "positive",
              weight: 90,
            },
            {
              label: "Real trade flows",
              detail: "Exports expanded steadily.",
              tone: "neutral",
              weight: 50,
            },
          ],
        }}
      />
    );

    expect(screen.getByTestId("why-changed-receipt")).toBeTruthy();
    expect(screen.getByText("Economy 5-Second Receipt")).toBeTruthy();
    expect(screen.getByText("Growing")).toBeTruthy();
    expect(screen.getByText("Corporate output")).toBeTruthy();
    expect(screen.getByText("Businesses grew at +3.1%/yr.")).toBeTruthy();
  });

  it("renders nothing when there are no drivers", () => {
    const { container } = render(
      <WhyChangedCard
        receipt={{
          title: "Empty",
          headline: "Nothing changed.",
          drivers: [],
        }}
      />
    );
    expect(container.textContent).toBe("");
  });
});
