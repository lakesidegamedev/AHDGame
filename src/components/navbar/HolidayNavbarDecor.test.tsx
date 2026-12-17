// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { HolidayBrandLogo } from "./HolidayBrandLogo";
import { HolidayLightsStrip } from "./HolidayLightsStrip";

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    width,
    height,
    className,
  }: {
    src: string;
    alt: string;
    width: number;
    height: number;
    className?: string;
  }) => <img src={src} alt={alt} width={width} height={height} className={className} />,
}));

function mockMatchMedia(reducedMotion: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: reducedMotion && query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe("HolidayBrandLogo", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockMatchMedia(false);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("renders a plain static medallion when holiday mode is inactive", () => {
    const { container } = render(<HolidayBrandLogo size={30} holidayActive={false} />);
    expect(container.querySelector("[data-holiday-logo='true']")).toBeNull();
    expect(container.querySelector("img")).not.toBeNull();
  });

  it("flips to the wreath and back on the seasonal timer", () => {
    const { container } = render(<HolidayBrandLogo size={30} holidayActive />);
    const card = container.querySelector("[data-flipped]");
    expect(card?.getAttribute("data-flipped")).toBe("false");

    act(() => {
      vi.advanceTimersByTime(8_000);
    });
    expect(card?.getAttribute("data-flipped")).toBe("true");

    act(() => {
      vi.advanceTimersByTime(3_500);
    });
    expect(card?.getAttribute("data-flipped")).toBe("false");
  });

  it("does not auto-flip when prefers-reduced-motion is enabled", () => {
    mockMatchMedia(true);
    const { container } = render(<HolidayBrandLogo size={30} holidayActive />);
    const card = container.querySelector("[data-flipped]");
    expect(card?.getAttribute("data-flipped")).toBe("false");

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(card?.getAttribute("data-flipped")).toBe("false");
  });
});

describe("HolidayLightsStrip", () => {
  afterEach(cleanup);

  it("renders nothing when holiday mode is inactive", () => {
    const { container } = render(<HolidayLightsStrip holidayActive={false} />);
    expect(container.querySelector("[data-holiday-lights]")).toBeNull();
  });

  it("renders non-interactive decorative light strands when active", () => {
    const { container } = render(<HolidayLightsStrip variant="navbar" holidayActive />);
    const strip = container.querySelector("[data-holiday-lights='navbar']");
    expect(strip).not.toBeNull();
    expect(strip?.getAttribute("aria-hidden")).toBe("true");
    expect(strip?.querySelectorAll("svg").length).toBe(2);
  });
});
