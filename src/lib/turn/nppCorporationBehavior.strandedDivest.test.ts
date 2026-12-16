/**
 * Section 1b — stranded-plant divest and state-resolution growth tilt
 * (supply-dislocation remediation phase 2).
 *
 * Pins: the chronic lowFillTurns divest gate and its protections (core type,
 * last sector, profitability, one per turn, mothball exemption), and that the
 * section 2a growth tilt reads the sector's OWN state price ratio when
 * placement signals are provided.
 */
import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import {
  makeNppCorpDecision,
  type CommodityPriceRatioFn,
  type NppPlantsContext,
} from "./nppCorporationBehavior";
import { ceoArchetypeModifiers } from "../npp/ceoArchetype";
import { CAPACITY_ANCHOR_YEAR } from "@/lib/constants/capacityEconomy";
import { STRANDED_DIVEST_TURNS } from "@/lib/corporations/strandedPlant";
import type { PlacementSignals } from "@/lib/turn/npp/marketSignals";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { MarketCandidate } from "./npp/marketCandidates";

const noState = new Set<string>();
const TURN = 100;
const atBase: CommodityPriceRatioFn = () => 1;

const plantsCtx: NppPlantsContext = {
  enabled: true,
  eraUnitScale: 1,
  year: CAPACITY_ANCHOR_YEAR,
  preset: "2019-default",
  primeRateOf: () => 0,
  costOfLivingOf: () => null,
};

function corp(overrides: Partial<Corporation> = {}): Corporation {
  return {
    _id: new ObjectId(),
    countryId: "US",
    type: "chemical_industries",
    headquartersState: "TX",
    liquidCapital: 50_000_000,
    ceoType: "npp",
    ...overrides,
  } as unknown as Corporation;
}

function sector(over: Partial<CorporateSector> = {}): CorporateSector {
  return {
    _id: new ObjectId(),
    sectorType: "chemical_industries",
    countryId: "US",
    stateId: "TX",
    revenue: 10_000_000,
    profitMargin: 20,
    effectiveProfitMargin: 20,
    targetGrowthRate: 2,
    soldFraction: 0.9,
    ...over,
  } as unknown as CorporateSector;
}

function decide(
  c: Corporation,
  sectors: CorporateSector[],
  priceRatioOf: CommodityPriceRatioFn = atBase,
  signals?: PlacementSignals,
  // Null opts OUT of plants (explicit undefined would just re-trigger the
  // default). Divest coverage below always runs under plants.
  plants: NppPlantsContext | null | undefined = plantsCtx
) {
  return makeNppCorpDecision(
    {
      corp: c,
      sectors,
      turn: TURN,
      now: new Date(),
      modifiers: ceoArchetypeModifiers("cautious"),
    },
    new Map<string, MarketCandidate[]>(),
    noState,
    priceRatioOf,
    plants ?? undefined,
    signals
  );
}

const stranded = (over: Partial<CorporateSector> = {}) =>
  sector({
    sectorType: "manufacturing",
    lowFillTurns: STRANDED_DIVEST_TURNS,
    soldFraction: 0.1,
    ...over,
  });

describe("NPP stranded-plant divest (section 1b)", () => {
  it.each([
    { buildQueue: [{ unitsOrdered: 25, startTurn: 1, onlineTurn: 37 }] },
    { constructionInProgressAnchor: 100 },
    { plantsStartTurn: TURN - 1 },
  ])(
    "protects unfinished or immature sectors from both loss and low-fill exits: %o",
    (protection) => {
      for (const margin of [20, -90]) {
        const bad = stranded({
          ...protection,
          profitMargin: margin,
          effectiveProfitMargin: margin,
        } as Partial<CorporateSector>);
        const d = decide(corp(), [bad, sector()]);
        expect(d.divestedSectorIds ?? []).not.toContainEqual(bad._id);
      }
    }
  );

  describe("on a funded world", () => {
    const EPOCH = "epoch-1";
    const decideFunded = (sectors: CorporateSector[]) =>
      makeNppCorpDecision(
        {
          corp: corp(),
          sectors,
          turn: TURN,
          now: new Date(),
          modifiers: ceoArchetypeModifiers("cautious"),
          fundedWorldEpoch: EPOCH,
        },
        new Map<string, MarketCandidate[]>(),
        noState,
        atBase,
        plantsCtx,
        undefined
      );
    const receipt = (sold: number) =>
      ({
        producerSettlement: { worldEpoch: EPOCH, offeredUnits: 100, soldUnits: sold },
      }) as unknown as Partial<CorporateSector>;

    it("keeps a sold-out plant whose legacy shadow reads stranded", () => {
      const soldOut = stranded(receipt(100));
      const d = decideFunded([soldOut, sector()]);
      expect(d.divestedSectorIds ?? []).not.toContainEqual(soldOut._id);
    });

    it("still exits a plant that left most of its offer unsold", () => {
      const unsold = stranded(receipt(20));
      const d = decideFunded([unsold, sector()]);
      expect(d.divestedSectorIds).toContainEqual(unsold._id);
    });
  });

  it("divests a non-core plant stranded for STRANDED_DIVEST_TURNS", () => {
    const bad = stranded();
    const d = decide(corp(), [bad, sector()]);
    expect(d.divestedSectorIds).toContainEqual(bad._id);
  });

  it("does not divest below the turn threshold", () => {
    const almost = stranded({ lowFillTurns: STRANDED_DIVEST_TURNS - 1 });
    const d = decide(corp(), [almost, sector()]);
    expect(d.divestedSectorIds ?? []).not.toContainEqual(almost._id);
  });

  it("never divests the corp's core type, no matter how stranded", () => {
    const coreButStranded = stranded({ sectorType: "chemical_industries" });
    const d = decide(corp(), [coreButStranded, sector({ sectorType: "manufacturing" })]);
    expect(d.divestedSectorIds ?? []).not.toContainEqual(coreButStranded._id);
  });

  it("caps stranded divests at one per turn, exiting the longest-stranded plant", () => {
    const worst = stranded({
      sectorType: "manufacturing",
      lowFillTurns: STRANDED_DIVEST_TURNS + 8,
    });
    const alsoBad = stranded({ sectorType: "agriculture" });
    const d = decide(corp(), [worst, alsoBad, sector()]);
    const divested = d.divestedSectorIds ?? [];
    expect(divested).toContainEqual(worst._id);
    expect(divested).not.toContainEqual(alsoBad._id);
  });

  it("leaves a mothballed plant alone — deliberately idle is the glut response, not stranding", () => {
    const cold = stranded({ mothballed: true });
    const d = decide(corp(), [cold, sector()]);
    expect(d.divestedSectorIds ?? []).not.toContainEqual(cold._id);
  });

  it("never sheds a plant while its construction loan remains secured", () => {
    const pledged = stranded({
      constructionFinancing: {
        status: "building",
        escrowLocal: 0,
      } as CorporateSector["constructionFinancing"],
    });
    const d = decide(corp(), [pledged, sector()]);
    expect(d.divestedSectorIds ?? []).not.toContainEqual(pledged._id);
  });

  it("never divests the last remaining sector", () => {
    const only = stranded();
    const d = decide(corp(), [only]);
    expect(d.divestedSectorIds ?? []).not.toContainEqual(only._id);
  });
});

describe("state-resolution growth tilt (section 2a via placement signals)", () => {
  const growthSetFor = (d: ReturnType<typeof decide>, id: ObjectId) =>
    d.sectorUpdates.find(
      (u) =>
        u.filter._id === id &&
        "targetGrowthRate" in ((u.update.$set ?? {}) as Record<string, unknown>)
    );

  it("under plants a glut in the sector's OWN state writes no growth target — section 2a is retired", () => {
    // Thin margin (5) holds the ladder at the current target, so without the
    // plants skip the shortage tilt would be the only mover. Growth now flows
    // through section 6 reinvestment sizing, never through targetGrowthRate.
    const inGlutState = sector({
      stateId: "TX",
      targetGrowthRate: 2,
      profitMargin: 5,
      effectiveProfitMargin: 5,
    });
    const signals: PlacementSignals = {
      statePriceRatioOf: (_c, stateId) => (stateId === "TX" ? 0.6 : 1.0),
    };
    const withSignals = decide(corp(), [inGlutState, sector({ stateId: "NY" })], atBase, signals);
    expect(growthSetFor(withSignals, inGlutState._id)).toBeUndefined();
  });

  it("without plants the same glut still cuts growth via the tilt", () => {
    const inGlutState = sector({
      stateId: "TX",
      targetGrowthRate: 2,
      profitMargin: 5,
      effectiveProfitMargin: 5,
    });
    const signals: PlacementSignals = {
      statePriceRatioOf: (_c, stateId) => (stateId === "TX" ? 0.6 : 1.0),
    };
    const withSignals = decide(
      corp(),
      [inGlutState, sector({ stateId: "NY" })],
      atBase,
      signals,
      null
    );
    const set = growthSetFor(withSignals, inGlutState._id);
    expect(set).toBeDefined();
    expect(
      ((set!.update.$set ?? {}) as Record<string, unknown>).targetGrowthRate as number
    ).toBeLessThan(2);
  });

  it("without signals the same sector keeps its country-scope behavior", () => {
    const inGlutState = sector({
      stateId: "TX",
      targetGrowthRate: 2,
      profitMargin: 5,
      effectiveProfitMargin: 5,
    });
    const noSignals = decide(
      corp(),
      [inGlutState, sector({ stateId: "NY" })],
      atBase,
      undefined,
      null
    );
    const set = growthSetFor(noSignals, inGlutState._id);
    const target = set
      ? (((set.update.$set ?? {}) as Record<string, unknown>).targetGrowthRate as number)
      : 2;
    expect(target).toBeGreaterThanOrEqual(2);
  });
});
