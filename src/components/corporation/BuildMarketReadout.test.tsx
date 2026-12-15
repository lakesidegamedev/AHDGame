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
