import { describe, it, expect } from "vitest";
import { buildTradeAffinity, type TradeAffinityContext } from "./tradeAffinity";
import { computeAffinity, getBaseAffinity } from "./affinity";
import { ftaPairKey, isFtaActive, type FtaPairSet } from "@/lib/tariffs/ftaOverrides";
import { TRADE_FTA_AFFINITY_BONUS, TRADE_BLOC_AFFINITY_BONUS } from "./constants";
import type { Tariff } from "@/lib/db/types/tariff";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { PRIMARY_SECTOR_BY_COMMODITY } from "./commoditySector";
import { tariffRateToImportCostMultiplier } from "./rules/importCostMultiplier";
import { treatyAffinityMultiplier, treatyImportCostMultiplier } from "./rules/treatyTrade";
import { importerTariffOnFlow } from "./tariffDrag";

const ctx = (over: Partial<TradeAffinityContext> = {}): TradeAffinityContext => ({
  ftaPairs: new Set() as FtaPairSet,
  blocsByCountry: new Map(),
  tariffs: [],
  embargoes: [],
  ...over,
});

const embargo = (over: Partial<TradeEmbargo>): TradeEmbargo =>
  ({
    sourceCountry: "US",
    targetCountry: "CN",
    commodity: "all",
    direction: "export",
    mode: "block",
    origin: "minister",
    createdTurn: 1,
    ...over,
  }) as TradeEmbargo;

describe("buildTradeAffinity", () => {
  it("returns base geographic affinity with no modifiers", () => {
    const { affinityFor } = buildTradeAffinity(ctx());
    expect(affinityFor("steel", "US", "CN")).toBeCloseTo(getBaseAffinity("US", "CN"));
  });

  it("boosts affinity for an FTA-covered pair", () => {
    const ftaPairs = new Set([ftaPairKey("US", "CN")]) as FtaPairSet;
    const { affinityFor } = buildTradeAffinity(ctx({ ftaPairs }));
    expect(affinityFor("steel", "US", "CN")).toBeCloseTo(
      getBaseAffinity("US", "CN") * TRADE_FTA_AFFINITY_BONUS
    );
  });

  it("boosts affinity for a shared org bloc", () => {
    const blocsByCountry = new Map([
      ["US", new Set(["NATO"])],
      ["CN", new Set(["NATO"])],
    ]);
    const { affinityFor } = buildTradeAffinity(ctx({ blocsByCountry }));
    expect(affinityFor("steel", "US", "CN")).toBeCloseTo(
      getBaseAffinity("US", "CN") * TRADE_BLOC_AFFINITY_BONUS
    );
  });

  it("shares the FTA-neutral tariff evaluation with import cost", () => {
    const tariffs = [{ countryId: "CN", scopeType: "economy_wide", rate: 20 } as Tariff];
    const plain = buildTradeAffinity(ctx({ tariffs }));
    expect(plain.importCostMultiplierFor("steel", "US", "CN")).toBeCloseTo(1.2);
    const ftaPairs = new Set([ftaPairKey("US", "CN")]) as FtaPairSet;
    const fta = buildTradeAffinity(ctx({ tariffs, ftaPairs }));
    expect(fta.importCostMultiplierFor("steel", "US", "CN")).toBe(1);
  });

  it("scans tariff rows once when affinity and cost both inspect one route", () => {
    const rows = [{ countryId: "CN", scopeType: "economy_wide", rate: 20 } as Tariff];
    let scans = 0;
    const tariffs = new Proxy(rows, {
      get(target, property, receiver) {
        if (property === Symbol.iterator) scans++;
        return Reflect.get(target, property, receiver);
      },
    });
    const policy = buildTradeAffinity(ctx({ tariffs }));
    policy.affinityFor("steel", "US", "CN");
    expect(policy.importCostMultiplierFor("steel", "US", "CN")).toBeCloseTo(1.2);
    expect(scans).toBe(1);
  });

  it("drags affinity down with an importer tariff", () => {
    // CN (importer) economy-wide tariff 20% on steel from US.
    const tariffs = [{ countryId: "CN", scopeType: "economy_wide", rate: 20 } as Tariff];
    const base = buildTradeAffinity(ctx()).affinityFor("steel", "US", "CN");
    const dragged = buildTradeAffinity(ctx({ tariffs })).affinityFor("steel", "US", "CN");
    expect(dragged).toBeLessThan(base);
  });

  it("matches uncached affinity and cost across directed routes and commodities", () => {
    const snapshot = ctx({
      ftaPairs: new Set([ftaPairKey("US", "JP")]),
      blocsByCountry: new Map([
        ["US", new Set(["CRITICAL_MINERALS_CLUB", "NATO"])],
        ["JP", new Set(["NATO"])],
        ["CN", new Set(["CRITICAL_MINERALS_CLUB"])],
      ]),
      activeTreaties: new Set(["CRITICAL_MINERALS_CLUB"]),
      tariffs: [
        { countryId: "CN", scopeType: "economy_wide", rate: 10 } as Tariff,
        {
          countryId: "CN",
          scopeType: "sector",
          targetSectorType: "extraction",
          rate: 20,
        } as Tariff,
        {
          countryId: "CN",
          scopeType: "origin_country",
          targetOriginCountryId: "US",
          rate: 30,
        } as Tariff,
        { countryId: "JP", scopeType: "economy_wide", rate: 40 } as Tariff,
        { countryId: "CN", scopeType: "corporation", rate: 80 } as Tariff,
      ],
    });
    const policy = buildTradeAffinity(snapshot);
    for (const [exporter, importer] of [
      ["US", "CN"],
      ["CN", "US"],
      ["US", "JP"],
      ["JP", "CN"],
      ["US", "US"],
    ] as const) {
      const exporterBlocs = snapshot.blocsByCountry.get(exporter);
      const importerBlocs = snapshot.blocsByCountry.get(importer);
      for (const commodity of ["iron", "steel", "oil"] as const) {
        const sector = PRIMARY_SECTOR_BY_COMMODITY[commodity];
        const rate = sector
          ? importerTariffOnFlow(snapshot.tariffs, snapshot.ftaPairs, importer, exporter, sector)
          : 0;
        const treaty = [commodity, exporterBlocs, importerBlocs, snapshot.activeTreaties] as const;
        const treatyCost = treatyImportCostMultiplier(...treaty);
        const cost = tariffRateToImportCostMultiplier(rate) * treatyCost;
        const affinity =
          computeAffinity({
            exporter,
            importer,
            commodity,
            ftaCovered: isFtaActive(snapshot.ftaPairs, exporter, importer),
            sharedBloc: [...(exporterBlocs ?? [])].some((org) => importerBlocs?.has(org)),
            importerTariffRate: cost / treatyCost - 1,
            blocked: false,
          }) * treatyAffinityMultiplier(...treaty);
        expect(policy.importCostMultiplierFor(commodity, exporter, importer)).toBe(cost);
        expect(policy.affinityFor(commodity, exporter, importer)).toBe(affinity);
        expect(policy.affinityFor(commodity, exporter, importer)).toBe(affinity);
        expect(policy.importCostMultiplierFor(commodity, exporter, importer)).toBe(cost);
      }
    }
  });

  it("blocks a flow under a block embargo", () => {
    // US blocks exports to CN.
    const embargoes = [embargo({ sourceCountry: "US", targetCountry: "CN", direction: "export" })];
    const { affinityFor } = buildTradeAffinity(ctx({ embargoes }));
    expect(affinityFor("steel", "US", "CN")).toBe(0);
    // Unrelated direction still flows.
    expect(affinityFor("steel", "CN", "US")).toBeGreaterThan(0);
  });

  it("caps a flow under a cap embargo without blocking it", () => {
    const embargoes = [
      embargo({
        mode: "cap",
        cap: 500,
        commodity: "steel",
        sourceCountry: "US",
        targetCountry: "CN",
      }),
    ];
    const { affinityFor, capUnitsFor } = buildTradeAffinity(ctx({ embargoes }));
    expect(affinityFor("steel", "US", "CN")).toBeGreaterThan(0);
    expect(capUnitsFor("steel", "US", "CN")).toBe(500);
    expect(capUnitsFor("oil", "US", "CN")).toBeUndefined(); // different commodity
  });
});

describe("embargo index (directed lookups)", () => {
  it("an import-direction embargo blocks the reverse flow, not the forward one", () => {
    // US will not import from CN.
    const embargoes = [embargo({ sourceCountry: "US", targetCountry: "CN", direction: "import" })];
    const { affinityFor } = buildTradeAffinity(ctx({ embargoes }));
    expect(affinityFor("steel", "CN", "US")).toBe(0);
    expect(affinityFor("steel", "US", "CN")).toBeGreaterThan(0);
  });

  it('"both" blocks the pair in either direction', () => {
    const embargoes = [embargo({ sourceCountry: "US", targetCountry: "CN", direction: "both" })];
    const { affinityFor } = buildTradeAffinity(ctx({ embargoes }));
    expect(affinityFor("steel", "US", "CN")).toBe(0);
    expect(affinityFor("steel", "CN", "US")).toBe(0);
  });

  it('an "all" embargo blocks every commodity but leaves other pairs alone', () => {
    const embargoes = [embargo({ sourceCountry: "US", targetCountry: "CN", commodity: "all" })];
    const { affinityFor } = buildTradeAffinity(ctx({ embargoes }));
    expect(affinityFor("steel", "US", "CN")).toBe(0);
    expect(affinityFor("oil", "US", "CN")).toBe(0);
    expect(affinityFor("steel", "US", "UK")).toBeGreaterThan(0);
  });

  it("a cap embargo with no numeric cap restricts nothing", () => {
    const embargoes = [
      embargo({ mode: "cap", cap: undefined, sourceCountry: "US", targetCountry: "CN" }),
    ];
    const { capUnitsFor } = buildTradeAffinity(ctx({ embargoes }));
    expect(capUnitsFor("steel", "US", "CN")).toBeUndefined();
  });

  it("takes the smallest cap across directions and commodity entries", () => {
    const embargoes = [
      embargo({
        mode: "cap",
        cap: 500,
        commodity: "all",
        sourceCountry: "US",
        targetCountry: "CN",
        direction: "both",
      }),
      embargo({
        mode: "cap",
        cap: 200,
        commodity: "steel",
        sourceCountry: "US",
        targetCountry: "CN",
      }),
      embargo({
        mode: "cap",
        cap: 300,
        commodity: "steel",
        sourceCountry: "CN",
        targetCountry: "US",
      }),
    ];
    const { capUnitsFor } = buildTradeAffinity(ctx({ embargoes }));
    // steel US→CN: the "all" cap of 500 and the 200 export cap → 200.
    expect(capUnitsFor("steel", "US", "CN")).toBe(200);
    // steel CN→US: the "all" cap of 500 and CN's own 300 export cap → 300.
    expect(capUnitsFor("steel", "CN", "US")).toBe(300);
    // oil US→CN: only the "all" cap applies → 500.
    expect(capUnitsFor("oil", "US", "CN")).toBe(500);
  });
});

describe("iron curtain (curtainedCountries)", () => {
  const curtain = new Set(["RU", "PL", "UKR"]);

  it("zeroes affinity across the curtain, both directions", () => {
    const { affinityFor } = buildTradeAffinity(ctx({ curtainedCountries: curtain }));
    expect(affinityFor("food", "PL", "US")).toBe(0); // Polish grain cannot go west
    expect(affinityFor("food", "US", "PL")).toBe(0); // and western goods cannot go east
  });

  it("leaves trade WITHIN the curtain (Comecon) untouched", () => {
    const { affinityFor } = buildTradeAffinity(ctx({ curtainedCountries: curtain }));
    expect(affinityFor("food", "UKR", "PL")).toBeCloseTo(getBaseAffinity("UKR", "PL"));
  });

  it("leaves trade within the open world untouched", () => {
    const { affinityFor } = buildTradeAffinity(ctx({ curtainedCountries: curtain }));
    expect(affinityFor("food", "US", "UK")).toBeCloseTo(getBaseAffinity("US", "UK"));
  });

  it("absent or empty set is a no-op", () => {
    const { affinityFor } = buildTradeAffinity(ctx({ curtainedCountries: new Set() }));
    expect(affinityFor("food", "PL", "US")).toBeCloseTo(getBaseAffinity("PL", "US"));
  });
});
