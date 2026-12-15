/** @vitest-environment happy-dom */
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import german from "../../../messages/de/corporations.json";
import messages from "../../../messages/en/corporations.json";
import { fundedBuildDemand, type BuildDemandRow } from "@/lib/corporations/rules/fundedBuildDemand";
import { sizeBuildDemand } from "@/lib/corporations/rules/buildDemandCapacity";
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

function constructionOrders(
  regions?: Parameters<typeof fundedBuildDemand>[0]["regions"],
  stateId = "DB"
) {
  const market = { stateId, countryId: "CN", supply: { construction_services: 1 } };
  const rows = fundedBuildDemand({
    ...market,
    regionalUnitScale: 24,
    regions,
    countries: [
      {
        countryId: "CN",
        commodity: "construction_services",
        supply: 56231.25,
        demand: 131659.29,
        funded: 74753.52,
        filled: 56231.25,
        imports: 0,
        exports: 0,
      },
    ],
  });
  return sizeBuildDemand({ ...market, rows, producers: [], outputMultiplier: 1 });
}

it("shows Dongbei's daily shortfall without adding it to national build advice", () => {
  const text = readout(
    constructionOrders([
      { stateId: "HZ", commodity: "construction_services", funded: 168, filled: 159 },
      { stateId: "DB", commodity: "construction_services", funded: 753.7955, filled: 586.424 },
    ])
  );
  expect(text).toContain("national market, including this region");
  expect(text).toContain("18,522 unfilled, enough for about 1,852 plants");
  expect(text).toContain("Unfilled in this region · 4,017 units a day");
});

it("keeps national advice when an older receipt has no regional measurement", () => {
  const text = readout(constructionOrders());
  expect(text).toContain("18,522 unfilled, enough for about 1,852 plants");
  expect(text).not.toContain("Unfilled in this region");
});

it("distinguishes a measured zero from missing regional data", () => {
  expect(readout(constructionOrders([]))).toContain("Unfilled in this region · 0 units a day");
});

it("uses German numbers throughout the national row as the selected region changes", () => {
  const marketReadout = {
    ...messages.corporations.sectorInvestment.marketReadout,
    ...german.corporations.sectorInvestment.marketReadout,
  };
  const regions = [
    { stateId: "DB", commodity: "construction_services", funded: 753.7955, filled: 586.424 },
    { stateId: "HZ", commodity: "construction_services", funded: 100, filled: 100 },
  ];
  const view = (rows: BuildDemandRow[]) => (
    <NextIntlClientProvider
      locale="de"
      messages={{ corporations: { sectorInvestment: { marketReadout } } }}
      timeZone="UTC"
    >
      <BuildMarketReadout rows={rows} unitsPerFacility={10} site="Werk" sites="Werke" />
    </NextIntlClientProvider>
  );
  const { container, rerender, getByRole } = render(view(constructionOrders(regions)));
  const national = "18.522 offen, genug für etwa 1.852 Werke";
  expect(container.textContent).toContain("Pro Tag 74.754 bestellt und 56.231 geliefert");
  expect(getByRole("img").getAttribute("aria-label")).toBe(
    "Pro Tag 56.231 von 74.754 bestellten Einheiten geliefert"
  );
  expect(container.textContent).toContain("nationaler Markt einschließlich dieser Region");
  expect(container.textContent).toContain(national);
  expect(container.textContent).toContain("In dieser Region offen · 4.017 Einheiten pro Tag");
  rerender(view(constructionOrders(regions, "HZ")));
  expect(container.textContent).toContain("In dieser Region offen · 0 Einheiten pro Tag");
  expect(container.textContent).not.toContain("4.017");
  expect(container.textContent).toContain(national);
  rerender(view(constructionOrders()));
  expect(container.textContent).not.toContain("In dieser Region offen");
  expect(container.textContent).toContain(national);
});

it("shows only the national queue when it includes regional capacity", () => {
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
  expect(text).not.toContain("Unfilled in this region");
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
