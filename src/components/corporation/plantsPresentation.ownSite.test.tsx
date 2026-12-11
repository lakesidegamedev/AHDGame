// @vitest-environment happy-dom

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RunningSoldReading } from "./plantsPresentation";

const base = { produced: 360, capacity: 400, fill: 0, band: "low" as const, plantCount: 2 };

describe("RunningSoldReading own-site placement", () => {
  it("shows 100% internal plants as Internal 100% (never red 0% sold) in full and compact modes", () => {
    const full = render(<RunningSoldReading {...base} ownSiteShare={1} />);
    expect(full.container.textContent).toContain("Internal 100%");
    expect(full.container.textContent).not.toContain("Sold 0%");
    expect(full.container.querySelector(".text-error")).toBeNull();
    expect(full.container.querySelector(".text-info")).toBeTruthy();

    const compact = render(<RunningSoldReading {...base} ownSiteShare={1} compact />);
    expect(compact.container.textContent).toContain("90%");
    expect(compact.container.textContent).toContain("100% int");
    expect(compact.container.querySelector(".text-error")).toBeNull();
  });

  it("explains all-products basis and excludes own trucks in the tooltip", () => {
    const { container } = render(<RunningSoldReading {...base} ownSiteShare={0.65} />);
    const titled = Array.from(container.querySelectorAll("[title]")).find((el) =>
      el.getAttribute("title")?.includes("all products together")
    );
    expect(titled).toBeTruthy();
    const tip = titled?.getAttribute("title") ?? "";
    expect(tip).toContain("65% of all output");
    expect(tip).toContain("own trucks");
  });

  it("reconciles mixed sold + own-site shares to Placed without exceeding 100%", () => {
    const { container } = render(
      <RunningSoldReading {...base} fill={0.54} band="low" ownSiteShare={0.48} />
    );
    const text = container.textContent ?? "";
    expect(text).toContain("Placed 100%");
    expect(text).toContain("54% sold · 46% own");
    expect(container.querySelector(".text-success")).toBeTruthy();
    expect(container.querySelector(".text-error")).toBeNull();
  });

  it("keeps genuinely failing mixed plants in error tone", () => {
    const { container } = render(
      <RunningSoldReading {...base} fill={0.1} band="low" ownSiteShare={0.2} compact />
    );
    expect(container.textContent).toContain("30%");
    expect(container.textContent).toContain("10% sold · 20% int");
    expect(container.querySelector(".text-error")).toBeTruthy();
  });

  it("renders standard Sold line when no output went to own sites", () => {
    const { container } = render(<RunningSoldReading {...base} ownSiteShare={null} />);
    expect(container.textContent).toContain("Sold 0%");
    expect(container.textContent).not.toContain("own");
  });
});

describe("RunningSoldReading own-truck haul line", () => {
  it("shows what the own trucks hauled, with a tooltip separating it from 'to your sites'", () => {
    const { container } = render(<RunningSoldReading {...base} ownTruckHaulTeu={1234} />);
    const line = Array.from(container.querySelectorAll("[title]")).find((el) =>
      el.textContent?.includes("Own trucks hauled")
    );
    expect(line?.textContent).toBe("Own trucks hauled 1,234 TEU");
    expect(line?.getAttribute("title")).toContain("separate from 'to your sites'");
  });

  it("omits the line when zero or missing", () => {
    for (const teu of [0, null, undefined]) {
      const { container } = render(<RunningSoldReading {...base} ownTruckHaulTeu={teu} />);
      expect(container.textContent).not.toContain("Own trucks hauled");
    }
  });
});
