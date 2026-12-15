/** @vitest-environment happy-dom */
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import messages from "../../../messages/en/corporations.json";
import type { BuildDemandRow } from "@/lib/corporations/rules/fundedBuildDemand";
import BuildMarketReadout from "./BuildMarketReadout";

function readout(rows: BuildDemandRow[]) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <BuildMarketReadout rows={rows} unitsPerFacility={10} site="plant" sites="plants" />
    </NextIntlClientProvider>
  ).container.textContent;
}

const regional: BuildDemandRow = {
  commodity: "food",
  scope: "regional",
  funded: 100,
  delivered: 80,
  unmet: 20,
  capacityUnits: 0,
  construction: { dailyOutput: 20, completionTurn: 40 },
};

it("shows only the national total when it includes regional capacity", () => {
  const text = readout([
    regional,
    { ...regional, scope: "national", construction: { dailyOutput: 55, completionTurn: 45 } },
  ]);
  expect(text).toContain("Projects nationwide could add 55 units a day.");
  expect(text).toContain("Last scheduled completion on turn 45.");
  expect(text).toContain("Gap may close");
  expect(text).not.toContain("Projects in this region");
});

it("keeps the regional estimate separate from a promised finish or a measured shortage", () => {
  const text = readout([
    {
      ...regional,
      funded: null,
      delivered: null,
      unmet: null,
      capacityUnits: null,
      construction: { dailyOutput: 0.4, completionTurn: null },
    },
  ]);
  expect(text).toContain("Projects in this region could add less than one unit a day.");
  expect(text).toContain("Completion timing is uncertain.");
  expect(text).not.toContain("Gap may close");
});

it("omits the estimate for an empty queue", () => {
  expect(readout([{ ...regional, construction: undefined }])).not.toContain(
    "Projects in this region"
  );
});

it("keeps measured orders visible when capacity cannot be estimated", () => {
  const text = readout([{ ...regional, capacityUnits: null, construction: undefined }]);
  expect(text).toContain("100 ordered, 80 filled");
  expect(text).toContain("20 units unfilled");
  expect(text).toContain("cannot estimate how much to build");
  expect(text).not.toContain("not measured");
  expect(text).not.toContain("No data yet");
});

it("avoids a blanket verdict if any product is missing a measurement", () => {
  for (const capacityUnits of [0, 20]) {
    const text = readout([
      { ...regional, capacityUnits },
      {
        ...regional,
        commodity: "electronics",
        funded: null,
        delivered: null,
        unmet: null,
        capacityUnits: null,
        construction: undefined,
      },
    ]);
    expect(text).toContain("Some products lack enough data");
    expect(text).not.toContain("everything you make");
    expect(text).not.toContain("every paid order");
  }
});

it("shows the orders left after both idle and queued output", () => {
  const text = readout([
    {
      ...regional,
      delivered: 20,
      unmet: 80,
      idleDailyOutput: 15,
      remainingDailyOrders: 45,
      capacityUnits: 45,
    },
  ]);
  expect(text).toContain("Unused capacity could add 15 units a day.");
  expect(text).toContain("Projects in this region could add 20 units a day.");
  expect(text).toContain("That would leave orders for 45 units a day.");
  expect(readout([{ ...regional, idleDailyOutput: 0, remainingDailyOrders: 0 }])).toContain(
    "That could cover all unfilled orders."
  );
});
