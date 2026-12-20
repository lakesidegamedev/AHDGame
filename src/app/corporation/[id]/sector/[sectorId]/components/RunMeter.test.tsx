// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render as rtlRender } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import messages from "../../../../../../../messages/en/corporations.json";
import RunMeter from "./RunMeter";

const render = (ui: ReactElement) =>
  rtlRender(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      {ui}
    </NextIntlClientProvider>
  );

afterEach(cleanup);

/**
 * The run meter and its legend share one fill per cause. Two causes that both
 * warn the player used to resolve to the warning tone, so the bar showed one
 * colour for two different problems and the legend dots could not be matched
 * to their segments.
 */
describe("run meter idle causes", () => {
  it("caps internal deliveries at production left after sales", () => {
    const { container } = render(
      <RunMeter
        capacityUnits={100}
        producedUnits={80}
        soldUnits={30}
        ownSiteUnits={60}
        idleCauses={[{ cause: "inputs", units: 20 }]}
        sectorType="manufacturing"
      />
    );
    expect(container.textContent).not.toContain("Made, not sold");
    const rows = Array.from(container.querySelectorAll("li"));
    expect(
      rows.find((row) => row.textContent?.includes("Sent to your sites"))?.textContent
    ).toContain("50 50%");
    const bar = container.querySelector('[role="img"]');
    expect(Array.from(bar?.children ?? []).map((el) => (el as HTMLElement).style.width)).toEqual([
      "30%",
      "50%",
      "20%",
    ]);
  });

  it("draws a different colour for each idle cause and reuses it for that cause's legend dot", () => {
    const { container } = render(
      <RunMeter
        capacityUnits={1000}
        producedUnits={400}
        soldUnits={400}
        idleCauses={[
          { cause: "inputs", units: 300 },
          { cause: "demand", units: 200 },
          { cause: "staffing", units: 100 },
        ]}
        sectorType="manufacturing"
      />
    );

    const bar = container.querySelector('[role="img"]');
    expect(bar).toBeTruthy();

    // Segments are rendered in order: sold, unsold (zero, filtered), then the
    // three idle causes.
    const segments = Array.from((bar as HTMLElement).children).map((el) =>
      Array.from(el.classList).find((c) => c.startsWith("bg-"))
    );

    expect(segments.filter(Boolean)).toHaveLength(4);
    expect(new Set(segments).size).toBe(segments.length);

    // Every legend dot paints the same class as its bar segment.
    const dots = Array.from(container.querySelectorAll("li span.rounded-full")).map((el) =>
      Array.from(el.classList).find((c) => c.startsWith("bg-"))
    );
    expect(dots).toEqual(segments);
    expect(new Set(dots).size).toBe(dots.length);
  });

  it("names what holds a sold-out run instead of calling it ramping (ticket 1765)", () => {
    const meter = (heldInput?: string) =>
      render(
        <RunMeter
          capacityUnits={100}
          producedUnits={40}
          soldUnits={40}
          idleCauses={[{ cause: "held", units: 60, ...(heldInput ? { heldInput } : {}) }]}
          sectorType="extraction"
        />
      ).container.textContent;
    expect(meter("Iron Ore")).toContain("Kept low after Iron Ore ran short");
    expect(meter("Iron Ore")).not.toContain("Stepping back up");
    cleanup();
    expect(meter()).toContain("Kept low after a cash cut");
  });
});

describe("RunMeter over capacity", () => {
  it("explains output above capacity from a production push and keeps the bar in its track", () => {
    const { container, getByTestId } = render(
      <RunMeter
        capacityUnits={340}
        producedUnits={391}
        soldUnits={391}
        idleCauses={[]}
        sectorType="technology"
        productionPolicyLevel={25}
      />
    );
    expect(getByTestId("run-over-capacity").textContent).toContain(
      "Made 115% of installed capacity"
    );
    expect(getByTestId("run-over-capacity").textContent).toContain("+25%");
    const widths = Array.from(container.querySelectorAll<HTMLElement>("[style]")).map((el) =>
      parseFloat(el.style.width)
    );
    expect(widths.every((w) => w <= 100.0001)).toBe(true);
  });
});

describe("RunMeter past the production push limit", () => {
  it("says capacity changed when made output exceeds the push limit", () => {
    const { getByTestId } = render(
      <RunMeter
        capacityUnits={340}
        producedUnits={435}
        soldUnits={435}
        idleCauses={[]}
        sectorType="technology"
        productionPolicyLevel={25}
      />
    );
    const text = getByTestId("run-over-capacity").textContent ?? "";
    expect(text).toContain("Made 128% of installed capacity");
    expect(text).toContain("up to 125%");
    expect(text).toContain("Installed capacity is lower now");
  });
});

describe("run meter input shortage", () => {
  it("names the missing input in the legend", () => {
    const { container } = render(
      <RunMeter
        capacityUnits={100}
        producedUnits={60}
        soldUnits={60}
        idleCauses={[{ cause: "inputs", units: 40, heldInput: "Steel" }]}
        sectorType="manufacturing"
      />
    );
    expect(container.textContent).toContain("Stopped: short of Steel");
  });
});

describe("run meter deposit cap", () => {
  it("names the binding resource when a deposit caps the run", () => {
    const { container } = render(
      <RunMeter
        capacityUnits={1000}
        producedUnits={184}
        soldUnits={184}
        idleCauses={[{ cause: "deposits", units: 816, heldInput: "Iron Ore" }]}
        sectorType="extraction"
      />
    );
    expect(container.textContent).toContain("Deposits ran short: Iron Ore");
    expect(container.textContent).not.toContain("Other limits");
  });
});
