/**
 * @vitest-environment happy-dom
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginWorldShowcase } from "./LoginWorldShowcase";
import { SLIDE_DWELL_MS, WORLD_SHOWCASE_SLIDES } from "./worldShowcaseSlides";

vi.mock("@/components/CountryFlag", () => ({
  CountryFlag: ({ country }: { country: string }) => <span data-testid={`flag-${country}`} />,
}));

vi.mock("next/image", () => ({
  default: ({ src, alt, className }: { src: string; alt: string; className?: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} className={className} />
  ),
}));

describe("LoginWorldShowcase", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders the desktop hero showcase and cycles nations on controls and timer", () => {
    render(
      <LoginWorldShowcase
        variant="hero"
        brand={<span>A House Divided</span>}
        eraLabel="Realpolitik Mode · 2027"
        eraTagline="Twenty open nations."
        description="Run for office and shape the world."
      />
    );

    expect(
      screen.getByRole("heading", { level: 2, name: WORLD_SHOWCASE_SLIDES[0].title })
    ).toBeTruthy();
    expect(screen.getByText(/01/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next nation" }));
    expect(
      screen.getByRole("heading", { level: 2, name: WORLD_SHOWCASE_SLIDES[1].title })
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(WORLD_SHOWCASE_SLIDES[5].title) }));
    expect(
      screen.getByRole("heading", { level: 2, name: WORLD_SHOWCASE_SLIDES[5].title })
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Pause slideshow" }));
    act(() => {
      vi.advanceTimersByTime(SLIDE_DWELL_MS * 2);
    });
    expect(
      screen.getByRole("heading", { level: 2, name: WORLD_SHOWCASE_SLIDES[5].title })
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Resume slideshow" }));
    act(() => {
      vi.advanceTimersByTime(SLIDE_DWELL_MS + 100);
    });
    expect(
      screen.getByRole("heading", { level: 2, name: WORLD_SHOWCASE_SLIDES[6].title })
    ).toBeTruthy();
  });

  it("renders the compact mobile banner without claiming an h1 or h2 heading", () => {
    render(
      <LoginWorldShowcase
        variant="banner"
        brand={<span>A House Divided</span>}
        eraLabel="Automation Age · 2027"
      />
    );

    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByText(WORLD_SHOWCASE_SLIDES[0].title)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Previous nation" }));
    expect(
      screen.getByText(WORLD_SHOWCASE_SLIDES[WORLD_SHOWCASE_SLIDES.length - 1].title)
    ).toBeTruthy();
  });
});
