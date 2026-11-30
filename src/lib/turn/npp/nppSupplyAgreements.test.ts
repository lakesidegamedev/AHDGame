import {
  automatedTradePolicy,
  policyBeforeEdit,
} from "@/lib/corporations/supplyExchange/turnTradePolicy";
import { accountPairMayTrade } from "@/lib/market/producerMarket/accountPairRules";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { SupplyAgreement } from "@/lib/db/types/supplyAgreement";
import { describe, it, expect, vi } from "vitest";
import {
  NPP_SUPPLY_AGREEMENT_PROJECTION,
  NPP_SUPPLY_SECTOR_PROJECTION,
  toExistingNppAgreement,
  toParty,
  decideNppSupplyAgreements,
  indexLiveAgreements,
  nppContractPremium,
  AI_LISTING_CAPACITY_FRACTION,
  decideAiSupplyListings,
  buildTradeBlocked,
  aiListingId,
  aiProposalAgreement,
  processNppSupplyAgreements,
  AI_LISTINGS_PER_SIDE,
  NPP_CONTRACT_TERM_TURNS,
  NPP_CONTRACT_BACKFILL_GRACE_TURNS,
  NPP_CONTRACT_BACKFILL_SPREAD_TURNS,
  aiContractBackfillExpiry,
  openEndedAiContracts,
  NPP_CONTRACT_GLUT_PREMIUM,
  NPP_CONTRACT_SHORTAGE_PREMIUM,
  type NppAgreementParty,
  type ExistingNppAgreement,
} from "./nppSupplyAgreements";
import type { CommodityType } from "@/lib/constants/commodities";
import { sellerFill } from "@/lib/logistics/nppSupplyDecisions";
import { computeSupplierCommodityCapacityUnits } from "@/lib/corporations/supplyAgreementCapacity";
import { computeSupplierMaxContractableUnits } from "@/lib/corporations/supplyAgreementCapacity";
import { CONTRACT_OVERCOMMIT_TOLERANCE } from "@/lib/db/types/supplyAgreement";

const TURN = 10;
const always = () => true;
const never = () => false;

function mill(over: Partial<NppAgreementParty> = {}): NppAgreementParty {
  return {
    corpId: "buyer1",
    countryId: "US",
    isNatcorp: false,
    sectors: [
      {
        sectorType: "manufacturing",
        capitalStock: 10_000,
        strategyId: "standard",
        throughputFactor: 0.8,
        productionPolicyLevel: 0,
      },
    ],
    ...over,
  };
}

function miner(over: Partial<NppAgreementParty> = {}): NppAgreementParty {
  return {
    corpId: "seller1",
    countryId: "US",
    isNatcorp: false,
    sectors: [
      {
        sectorType: "extraction",
        capitalStock: 10_000,
        strategyId: "iron_mining",
        soldFraction: 0.3,
        productionPolicyLevel: 0,
      },
    ],
    ...over,
  };
}

function prices(map: Partial<Record<CommodityType, number>>) {
  return (commodity: CommodityType) => map[commodity] ?? null;
}

describe("nppContractPremium", () => {
  it("discounts a glutted seller and premia a shortage", () => {
    expect(nppContractPremium(0.2, 1)).toBe(NPP_CONTRACT_GLUT_PREMIUM);
    expect(nppContractPremium(0.95, 1.3)).toBe(NPP_CONTRACT_SHORTAGE_PREMIUM);
    expect(nppContractPremium(0.9, 1)).toBe(0);
  });
});

describe("AI contract fill reads the funded sale", () => {
  const corp = { _id: new ObjectId(), countryId: "US", ceoType: "npp" } as unknown as Corporation;
  const seller = (soldFraction: number, sold?: number) =>
    ({
      sectorType: "agriculture",
      soldFraction,
      ...(sold == null
        ? {}
        : {
            producerSettlement: { worldEpoch: "e", turn: 10, offeredUnits: 100, soldUnits: sold },
          }),
    }) as unknown as CorporateSector;
  const FUNDED = { fundedWorldEpoch: "e", firstFundedTurn: 2, turn: 10 };
  const premiumFor = (sector: CorporateSector, world?: typeof FUNDED | { turn: number }) =>
    nppContractPremium(sellerFill(toParty(corp, [sector], world), "food", 10), 1);

  it("prices a glut from the funded sale in both directions", () => {
    expect(premiumFor(seller(0.9, 20), FUNDED)).toBe(NPP_CONTRACT_GLUT_PREMIUM);
    expect(premiumFor(seller(0.2, 90), FUNDED)).toBe(0);
  });

  it("has no glut evidence without a current funded sale", () => {
    expect(sellerFill(toParty(corp, [seller(0.2)], FUNDED), "food", 10)).toBeNull();
    expect(premiumFor(seller(0.2), FUNDED)).toBe(0);
  });

  it("is unchanged on a legacy world", () => {
    expect(premiumFor(seller(0.2, 90), { turn: 10 })).toBe(NPP_CONTRACT_GLUT_PREMIUM);
    expect(premiumFor(seller(0.2, 90))).toBe(NPP_CONTRACT_GLUT_PREMIUM);
    expect(premiumFor(seller(0.9, 20), { turn: 10 })).toBe(0);
  });
});

describe("decideNppSupplyAgreements", () => {
  it("activates a pending inbound proposal the NPP buyer uses", () => {
    const pending: ExistingNppAgreement = {
      id: "ag1",
      supplierCorpId: "player-miner",
      buyerCorpId: "buyer1",
      commodity: "iron",
      volumeCap: 100,
      pricePremium: 0.05,
      status: "pending",
    };
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [mill()],
      agreements: [pending],
      priceRatioOf: prices({ iron: 1.2 }),
      staggerEligible: always,
    });
    expect(d).toContainEqual({ action: "activate", agreementId: "ag1" });
  });

  it("skips blocked pending and new NPP agreements", () => {
    const pending: ExistingNppAgreement = {
      id: "blocked",
      supplierCorpId: "seller1",
      buyerCorpId: "buyer1",
      commodity: "iron",
      volumeCap: 100,
      pricePremium: 0,
      status: "pending",
    };
    const decisions = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [mill(), miner()],
      agreements: [pending],
      priceRatioOf: prices({ iron: 1.4 }),
      staggerEligible: always,
      accountPairMayTrade: () => false,
    });
    expect(decisions.some((d) => d.action === "activate" || d.action === "propose")).toBe(false);
  });

  it("refuses a gouging inbound premium", () => {
    const pending: ExistingNppAgreement = {
      id: "ag1",
      supplierCorpId: "player-miner",
      buyerCorpId: "buyer1",
      commodity: "iron",
      volumeCap: 100,
      pricePremium: 0.3,
      status: "pending",
    };
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [mill()],
      agreements: [pending],
      priceRatioOf: prices({ iron: 1.2 }),
      staggerEligible: always,
    });
    expect(d.filter((x) => x.action === "activate")).toHaveLength(0);
  });

  it("serves cancel notice when the supplier has mothballed every plant of that commodity", () => {
    const active: ExistingNppAgreement = {
      id: "ag2",
      supplierCorpId: "seller1",
      buyerCorpId: "buyer1",
      commodity: "iron",
      volumeCap: 100,
      pricePremium: 0,
      status: "active",
    };
    const cold = miner({
      sectors: [
        {
          sectorType: "extraction",
          capitalStock: 10_000,
          strategyId: "iron_mining",
          mothballed: true,
          productionPolicyLevel: 0,
        },
      ],
    });
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [cold],
      agreements: [active],
      priceRatioOf: prices({}),
      staggerEligible: always,
    });
    expect(d).toContainEqual({ action: "cancelNotice", agreementId: "ag2" });
  });

  it("proposes a same-country NPP-NPP iron contract into a starved mill", () => {
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [mill(), miner()],
      agreements: [],
      priceRatioOf: prices({ iron: 1.4 }),
      staggerEligible: always,
    });
    const propose = d.find((x) => x.action === "propose");
    expect(propose).toMatchObject({
      action: "propose",
      supplierCorpId: "seller1",
      buyerCorpId: "buyer1",
      commodity: "iron",
    });
    if (propose?.action === "propose") {
      expect(propose.volumeCap).toBeGreaterThan(0);
      expect(propose.pricePremium).toBe(NPP_CONTRACT_GLUT_PREMIUM);
    }
  });

  it("does not propose to a player-run buyer", () => {
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [mill({ corpId: "player-mill", isPlayer: true }), miner()],
      agreements: [],
      priceRatioOf: prices({ iron: 1.4 }),
      staggerEligible: always,
    });
    expect(d.filter((x) => x.action === "propose")).toHaveLength(0);
  });

  it("does not cross countries (1953 iron-curtain)", () => {
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [mill(), miner({ countryId: "RU" })],
      agreements: [],
      priceRatioOf: prices({ iron: 1.4 }),
      staggerEligible: always,
    });
    expect(d.filter((x) => x.action === "propose")).toHaveLength(0);
  });

  it("does not propose when the stagger slot misses", () => {
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [mill(), miner()],
      agreements: [],
      priceRatioOf: prices({ iron: 1.4 }),
      staggerEligible: never,
    });
    expect(d).toHaveLength(0);
  });

  it("skips SOE suppliers", () => {
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [mill(), miner({ isNatcorp: true })],
      agreements: [],
      priceRatioOf: prices({ iron: 1.4 }),
      staggerEligible: always,
    });
    expect(d.filter((x) => x.action === "propose")).toHaveLength(0);
  });

  it("does not propose below plants (no physical volumeCap basis)", () => {
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: false,
      parties: [mill(), miner()],
      agreements: [],
      priceRatioOf: prices({ iron: 1.4 }),
      staggerEligible: always,
    });
    expect(d.filter((x) => x.action === "propose")).toHaveLength(0);
  });

  it("proposes freight per host state to a buyer starved in that same state", () => {
    const haulier: NppAgreementParty = {
      corpId: "haulier",
      countryId: "US",
      isNatcorp: false,
      sectors: [
        {
          sectorType: "logistics",
          capitalStock: 10_000,
          strategyId: "standard",
          soldFraction: 0.2,
          productionPolicyLevel: 0,
          stateId: "TX",
        },
      ],
    };
    const texasMine = mill({
      corpId: "tx-mine",
      sectors: [
        {
          sectorType: "extraction",
          capitalStock: 10_000,
          strategyId: "standard",
          throughputFactor: 0.5,
          productionPolicyLevel: 0,
          stateId: "TX",
        },
      ],
    });
    const newYorkMine = mill({
      corpId: "ny-mine",
      sectors: [
        {
          sectorType: "extraction",
          capitalStock: 10_000,
          strategyId: "standard",
          throughputFactor: 0.5,
          productionPolicyLevel: 0,
          stateId: "NY",
        },
      ],
    });

    const acrossStates = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [newYorkMine, haulier],
      agreements: [],
      priceRatioOf: prices({ freight: 1.4 }),
      staggerEligible: always,
    });
    expect(acrossStates.filter((x) => x.action === "propose")).toHaveLength(0);

    const sameState = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [texasMine, haulier],
      agreements: [],
      priceRatioOf: prices({ freight: 1.4 }),
      staggerEligible: always,
    });
    expect(sameState).toContainEqual(
      expect.objectContaining({
        action: "propose",
        supplierCorpId: "haulier",
        buyerCorpId: "tx-mine",
        commodity: "freight",
        stateId: "TX",
      })
    );
  });

  it("activates a state-scoped freight proposal the buyer uses in that state", () => {
    const texasMine = mill({
      corpId: "tx-mine",
      sectors: [
        {
          sectorType: "extraction",
          capitalStock: 10_000,
          strategyId: "standard",
          throughputFactor: 0.5,
          productionPolicyLevel: 0,
          stateId: "TX",
        },
      ],
    });
    const pending: ExistingNppAgreement = {
      id: "freight-tx",
      supplierCorpId: "player-haulier",
      buyerCorpId: "tx-mine",
      commodity: "freight",
      stateId: "TX",
      volumeCap: 100,
      pricePremium: 0,
      status: "pending",
    };
    const wrongState: ExistingNppAgreement = { ...pending, id: "freight-ny", stateId: "NY" };

    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [texasMine],
      agreements: [pending, wrongState],
      priceRatioOf: prices({ freight: 1.4 }),
      staggerEligible: always,
    });
    expect(d).toContainEqual({ action: "activate", agreementId: "freight-tx" });
    expect(d).not.toContainEqual({ action: "activate", agreementId: "freight-ny" });
  });

  it("does not activate or propose corporation-wide freight agreements", () => {
    const freightSupplier: NppAgreementParty = {
      corpId: "haulier",
      countryId: "US",
      isNatcorp: false,
      sectors: [
        {
          sectorType: "logistics",
          capitalStock: 10_000,
          strategyId: "standard",
          soldFraction: 0.2,
          productionPolicyLevel: 0,
        },
      ],
    };
    const pending: ExistingNppAgreement = {
      id: "freight-pending",
      supplierCorpId: "player-haulier",
      buyerCorpId: "buyer1",
      commodity: "freight",
      volumeCap: 100,
      pricePremium: 0,
      status: "pending",
    };

    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [mill(), freightSupplier],
      agreements: [pending],
      priceRatioOf: prices({ freight: 1.4 }),
      staggerEligible: always,
    });

    expect(d).not.toContainEqual({ action: "activate", agreementId: "freight-pending" });
    expect(d).not.toContainEqual(
      expect.objectContaining({ action: "propose", commodity: "freight" })
    );
  });
});

describe("decideNppSupplyAgreements — media capacity parity", () => {
  // A proposed volumeCap the supplier can never fill is a standing damages
  // bill, so the matcher has to size media on the derated figure the
  // production sink credits.
  function broadcaster(over: Partial<NppAgreementParty> = {}): NppAgreementParty {
    return {
      corpId: "seller-media",
      countryId: "US",
      isNatcorp: false,
      sectors: [
        {
          sectorType: "media",
          capitalStock: 10_000,
          strategyId: "standard",
          productionPolicyLevel: 0,
          countryId: "US",
        },
      ],
      ...over,
    };
  }

  it("sizes an advertising contract on the derated media figure", () => {
    const adBuyer: NppAgreementParty = {
      corpId: "buyer-ads",
      countryId: "US",
      isNatcorp: false,
      sectors: [
        {
          sectorType: "retail",
          capitalStock: 10_000,
          strategyId: "standard",
          throughputFactor: 0.8,
          productionPolicyLevel: 0,
          countryId: "US",
        },
      ],
    };

    const proposals = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [adBuyer, broadcaster()],
      agreements: [],
      priceRatioOf: prices({ advertising: 1.4 }),
      staggerEligible: always,
    }).flatMap((x) => (x.action === "propose" && x.commodity === "advertising" ? [x] : []));

    const capacity = computeSupplierCommodityCapacityUnits({
      sectors: broadcaster().sectors,
      commodity: "advertising",
      isNatcorp: false,
      turn: TURN,
    });
    for (const p of proposals) {
      expect(p.volumeCap).toBeLessThanOrEqual(capacity * CONTRACT_OVERCOMMIT_TOLERANCE + 1e-6);
    }
  });
});

describe("NPP supply pass projections", () => {
  // Keep only the projected keys, as the server does for an inclusion projection.
  const project = <T extends Record<string, unknown>>(doc: T, projection: Record<string, 1>) =>
    Object.fromEntries(
      Object.entries(doc).flatMap(([key, value]) => {
        if (key === "_id" || key in projection) return [[key, value]];
        const nested = Object.keys(projection)
          .filter((p) => p.startsWith(`${key}.`))
          .map((p) => p.slice(key.length + 1));
        if (nested.length === 0 || value == null || typeof value !== "object") return [];
        const sub = value as Record<string, unknown>;
        return [[key, Object.fromEntries(nested.filter((k) => k in sub).map((k) => [k, sub[k]]))]];
      })
    ) as unknown as T;

  it("loads every sector field the matcher reads", () => {
    const sector = {
      _id: new ObjectId(),
      corporationId: new ObjectId(),
      sectorType: "steel_mill",
      capitalStock: 1200,
      producedUnits: { steel: 40 },
      soldFraction: 0.8,
      throughputFactor: 0.9,
      mothballed: false,
      strategyId: "volume",
      transitionFromStrategyId: "premium",
      retoolRescaleApplied: true,
      transitionStartTurn: 9,
      productionPolicyLevel: 2,
      embargoSuspended: false,
      embargoExportExposure: 0.1,
      countryId: "US",
      stateId: "US_PA",
      plants: [{ id: "p1" }],
      buildQueue: [{ id: "b1" }],
      plantsPnl: { p1: 1 },
      soldByCommodity: { steel: 30 },
    } as unknown as CorporateSector;
    const corp = { _id: new ObjectId(), countryId: "US", ceoType: "npp" } as unknown as Corporation;

    expect(
      toParty(corp, [
        project(
          sector as unknown as Record<string, unknown>,
          NPP_SUPPLY_SECTOR_PROJECTION
        ) as unknown as CorporateSector,
      ])
    ).toEqual(toParty(corp, [sector]));
    const world = { fundedWorldEpoch: "e", firstFundedTurn: 2, turn: 10 };
    const funded = {
      ...sector,
      producerSettlement: {
        worldEpoch: "e",
        turn: 10,
        offeredUnits: 50,
        soldUnits: 10,
        revenue: 9,
      },
    } as unknown as CorporateSector;
    const projected = project(
      funded as unknown as Record<string, unknown>,
      NPP_SUPPLY_SECTOR_PROJECTION
    ) as unknown as CorporateSector;
    expect(toParty(corp, [projected], world)).toEqual(toParty(corp, [funded], world));
    expect(toParty(corp, [projected], world).sectors[0].soldFraction).toBe(0.2);
  });

  it("loads every agreement field the matcher reads", () => {
    const agreement = {
      _id: new ObjectId(),
      supplierCorpId: new ObjectId(),
      buyerCorpId: new ObjectId(),
      commodity: "steel",
      stateId: "US_PA",
      volumeCap: 50,
      pricePremium: 0.05,
      status: "active",
      lastDeliveredUnits: 40,
      lastShortfallUnits: 10,
      createdAt: new Date(),
    } as unknown as SupplyAgreement;

    expect(
      toExistingNppAgreement(
        project(
          agreement as unknown as Record<string, unknown>,
          NPP_SUPPLY_AGREEMENT_PROJECTION
        ) as unknown as SupplyAgreement
      )
    ).toEqual(toExistingNppAgreement(agreement));
  });
});

describe("indexLiveAgreements", () => {
  // The scanning definitions the proposal step used before the index.
  const live = (status: string) =>
    status === "pending" || status === "active" || status === "cancelling";
  const scanCommitted = (
    agreements: ExistingNppAgreement[],
    supplier: string,
    commodity: CommodityType,
    stateId?: string
  ) => {
    let sum = 0;
    for (const a of agreements) {
      if (a.supplierCorpId !== supplier || a.commodity !== commodity) continue;
      if ((a.stateId ?? undefined) !== stateId) continue;
      if (!live(a.status)) continue;
      sum += a.volumeCap;
    }
    return sum;
  };
  const scanPair = (
    agreements: ExistingNppAgreement[],
    supplier: string,
    buyer: string,
    commodity: CommodityType,
    stateId?: string
  ) =>
    agreements.some(
      (a) =>
        a.supplierCorpId === supplier &&
        a.buyerCorpId === buyer &&
        a.commodity === commodity &&
        (a.stateId ?? undefined) === stateId &&
        live(a.status)
    );

  it("answers every committed-volume and pair question exactly as a full scan", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
    const corps = ["c1", "c2", "c3", "c4"];
    const commodities = ["steel", "freight", "coal"] as CommodityType[];
    const states = [undefined, "US_PA", "US_OH", ""];
    const statuses = ["pending", "active", "cancelling", "cancelled"];
    const agreements: ExistingNppAgreement[] = Array.from({ length: 400 }, (_, i) => {
      const stateId = pick(states);
      return {
        id: `a${i}`,
        supplierCorpId: pick(corps),
        buyerCorpId: pick(corps),
        commodity: pick(commodities),
        ...(stateId !== undefined ? { stateId } : {}),
        volumeCap: Math.round(rand() * 1000) / 7,
        pricePremium: 0,
        status: pick(statuses) as ExistingNppAgreement["status"],
      };
    });
    const index = indexLiveAgreements(agreements);
    for (const supplier of corps)
      for (const commodity of commodities)
        for (const stateId of states) {
          expect(index.committedVolume(supplier, commodity, stateId)).toBe(
            scanCommitted(agreements, supplier, commodity, stateId)
          );
          for (const buyer of corps) {
            expect(index.pairExists(supplier, buyer, commodity, stateId)).toBe(
              scanPair(agreements, supplier, buyer, commodity, stateId)
            );
          }
        }
  });
});

describe("AI supplier accepts a player buy proposal", () => {
  const proposal = (over: Partial<ExistingNppAgreement> = {}): ExistingNppAgreement => ({
    id: "pb1",
    supplierCorpId: "seller1",
    buyerCorpId: "player1",
    commodity: "iron",
    volumeCap: 10,
    pricePremium: 0,
    status: "pending",
    proposedByCorpId: "player1",
    ...over,
  });
  const run = (
    agreements: ExistingNppAgreement[],
    over: Partial<Parameters<typeof decideNppSupplyAgreements>[0]> = {}
  ) =>
    decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [miner()],
      agreements,
      priceRatioOf: prices({}),
      staggerEligible: always,
      externalBuyers: new Map([["player1", { countryId: "US" }]]),
      ...over,
    });

  it("uses the pre-edit policy this turn and the new policy next turn", () => {
    const before = { blockedTradeCorporationIds: [] };
    const snapshot = policyBeforeEdit(before, {
      currentTurn: TURN - 1,
      isProcessing: true,
      processingKind: "turn",
      processingTargetTurn: TURN,
      worldEpochId: "world",
    });
    const changed = { blockedTradeCorporationIds: ["player1"], inFlightTradePolicy: snapshot };
    const mayTradeAt = (turn: number) => {
      const pairs = new Map([["seller1", new Set(automatedTradePolicy(changed, turn, "world"))]]);
      return (supplier: string, buyer: string) => accountPairMayTrade(pairs, buyer, supplier);
    };
    expect(run([proposal()], { turn: TURN, accountPairMayTrade: mayTradeAt(TURN) })).toContainEqual(
      { action: "activate", agreementId: "pb1" }
    );
    expect(
      run([proposal()], { turn: TURN + 1, accountPairMayTrade: mayTradeAt(TURN + 1) })
    ).not.toContainEqual({ action: "activate", agreementId: "pb1" });
  });

  it("does not answer a proposal from a blocked counterparty", () => {
    expect(run([proposal()], { accountPairMayTrade: () => false })).toEqual([]);
  });

  it("accepts with spare capacity at par", () => {
    expect(run([proposal()])).toContainEqual({ action: "activate", agreementId: "pb1" });
  });

  it("accepts a discount at the 10% floor", () => {
    expect(run([proposal({ pricePremium: -0.1 })])).toContainEqual({
      action: "activate",
      agreementId: "pb1",
    });
  });

  it("counters at the glut discount when the price is deeper", () => {
    expect(run([proposal({ pricePremium: -0.35 })])).toEqual([
      { action: "counter", agreementId: "pb1", pricePremium: -0.1, volumeCap: 10 },
    ]);
  });

  it("counters a set-price proposal with a set price inside the set-price band", () => {
    const d = run([
      proposal({
        priceMode: "fixed",
        signingMarketPrice: 100,
        fixedUnitPrice: 65,
        pricePremium: -0.35,
      }),
    ]);
    expect(d).toEqual([
      {
        action: "counter",
        agreementId: "pb1",
        pricePremium: -0.1,
        volumeCap: 10,
        fixedUnitPrice: 90,
      },
    ]);
  });

  it("counters a market plus or minus proposal with a percentage and no set price", () => {
    const d = run([proposal({ priceMode: "indexed", pricePremium: -0.35 })]);
    expect(d).toEqual([
      { action: "counter", agreementId: "pb1", pricePremium: -0.1, volumeCap: 10 },
    ]);
  });

  it("counters with the spare volume when the volume is too large", () => {
    const cap = computeSupplierCommodityCapacityUnits({
      sectors: miner().sectors,
      commodity: "iron",
      isNatcorp: false,
      turn: TURN,
    });
    const d = run([proposal({ volumeCap: 1e12 })]);
    expect(d).toEqual([
      {
        action: "counter",
        agreementId: "pb1",
        pricePremium: 0,
        volumeCap: Math.floor(cap * CONTRACT_OVERCOMMIT_TOLERANCE),
      },
    ]);
  });

  it("refuses when settled contracts already use the capacity", () => {
    const cap = computeSupplierCommodityCapacityUnits({
      sectors: miner().sectors,
      commodity: "iron",
      isNatcorp: false,
      turn: TURN,
    });
    const full: ExistingNppAgreement = {
      id: "full",
      supplierCorpId: "seller1",
      buyerCorpId: "other",
      commodity: "iron",
      volumeCap: cap * CONTRACT_OVERCOMMIT_TOLERANCE,
      pricePremium: 0,
      status: "active",
    };
    expect(run([full, proposal({ volumeCap: 1 })])).toEqual([
      { action: "decline", agreementId: "pb1", reason: "noCapacity" },
    ]);
  });

  it("does not over-accept two proposals past spare capacity", () => {
    const cap = computeSupplierCommodityCapacityUnits({
      sectors: miner().sectors,
      commodity: "iron",
      isNatcorp: false,
      turn: TURN,
    });
    const half = (cap * CONTRACT_OVERCOMMIT_TOLERANCE * 0.6) | 0;
    const d = run([proposal({ id: "a", volumeCap: half }), proposal({ id: "b", volumeCap: half })]);
    expect(d.filter((x) => x.action === "activate")).toHaveLength(1);
    expect(d.filter((x) => x.action === "counter")).toHaveLength(1);
  });

  it("declines state-owned suppliers with a reason", () => {
    expect(run([proposal()], { parties: [miner({ isNatcorp: true })] })).toEqual([
      { action: "decline", agreementId: "pb1", reason: "stateOwned" },
    ]);
  });

  it("declines an invalid volume", () => {
    expect(run([proposal({ volumeCap: 0 })])).toEqual([
      { action: "decline", agreementId: "pb1", reason: "invalidVolume" },
    ]);
  });

  it("ignores proposals the supplier authored itself", () => {
    expect(run([proposal({ proposedByCorpId: "seller1" })])).toEqual([]);
  });

  it("refuses across an embargo lane but accepts same-country", () => {
    const blocked = buildTradeBlocked({
      embargoes: [
        {
          sourceCountry: "US",
          targetCountry: "RU",
          commodity: "all",
          direction: "export",
          mode: "block",
        },
      ],
      turn: TURN,
    });
    const foreign = new Map([["player1", { countryId: "RU" }]]);
    expect(run([proposal()], { externalBuyers: foreign, tradeBlocked: blocked })).toEqual([
      { action: "decline", agreementId: "pb1", reason: "embargo" },
    ]);
    expect(run([proposal()], { tradeBlocked: blocked })).toContainEqual({
      action: "activate",
      agreementId: "pb1",
    });
  });
});

describe("buildTradeBlocked", () => {
  it("honours import embargoes from the buyer side and expiry", () => {
    const f = buildTradeBlocked({
      embargoes: [
        {
          sourceCountry: "UK",
          targetCountry: "US",
          commodity: "iron",
          direction: "import",
          mode: "block",
        },
        {
          sourceCountry: "FR",
          targetCountry: "US",
          commodity: "iron",
          direction: "both",
          mode: "block",
          expiresTurn: TURN - 1,
        },
      ],
      turn: TURN,
    });
    expect(f("iron", "US", "UK")).toBe(true);
    expect(f("steel", "US", "UK")).toBe(false);
    expect(f("iron", "US", "FR")).toBe(false);
    expect(f("iron", "US", "US")).toBe(false);
  });
});

describe("decideAiSupplyListings", () => {
  const base = {
    turn: TURN,
    plantsEnabled: true,
    agreements: [] as ExistingNppAgreement[],
    priceRatioOf: prices({ iron: 1.05 }),
  };

  it("posts a capped sell listing from spare capacity, priced from the ratio", () => {
    const out = decideAiSupplyListings({ ...base, parties: [miner()] });
    const sell = out.find((x) => x.side === "sell" && x.commodity === "iron");
    expect(sell).toBeDefined();
    const cap = computeSupplierCommodityCapacityUnits({
      sectors: miner().sectors,
      commodity: "iron",
      isNatcorp: false,
      turn: TURN,
    });
    expect(sell!.volumeCap).toBeGreaterThan(0);
    expect(sell!.volumeCap).toBeLessThanOrEqual(cap * CONTRACT_OVERCOMMIT_TOLERANCE);
    expect(sell!.pricePremium).toBeCloseTo(0.05, 5);
    expect(aiListingId(sell!)).toBe("seller1:ai:sell:iron");
    expect(sell!.sizingBasis).toBe("spareCapacity");
  });

  it("nets contracted volume out of the sell listing", () => {
    const cap = computeSupplierCommodityCapacityUnits({
      sectors: miner().sectors,
      commodity: "iron",
      isNatcorp: false,
      turn: TURN,
    });
    const full: ExistingNppAgreement = {
      id: "x",
      supplierCorpId: "seller1",
      buyerCorpId: "b",
      commodity: "iron",
      volumeCap: cap * CONTRACT_OVERCOMMIT_TOLERANCE,
      pricePremium: 0,
      status: "active",
    };
    const out = decideAiSupplyListings({ ...base, parties: [miner()], agreements: [full] });
    expect(out.find((x) => x.side === "sell" && x.commodity === "iron")).toBeUndefined();
  });

  it("posts a buy listing for starved input demand and clamps premium to the band", () => {
    const out = decideAiSupplyListings({
      ...base,
      parties: [mill()],
      priceRatioOf: prices({ iron: 3 }),
    });
    const buy = out.find((x) => x.side === "buy" && x.commodity === "iron");
    expect(buy).toBeDefined();
    expect(buy!.pricePremium).toBeLessThanOrEqual(0.2);
    expect(buy!.volumeCap).toBeGreaterThan(0);
  });

  it("skips players, planned economies and plants-off worlds, and caps per side", () => {
    expect(decideAiSupplyListings({ ...base, parties: [miner({ isPlayer: true })] })).toEqual([]);
    expect(decideAiSupplyListings({ ...base, plantsEnabled: false, parties: [miner()] })).toEqual(
      []
    );
    const planned = decideAiSupplyListings({
      ...base,
      parties: [miner({ countryId: "RU" })],
      currentYear: 1953,
      commandEconomyEnabled: true,
    });
    expect(planned).toEqual([]);
    const out = decideAiSupplyListings({ ...base, parties: [miner(), mill()] });
    for (const id of ["seller1", "buyer1"]) {
      for (const side of ["sell", "buy"]) {
        expect(out.filter((x) => x.corpId === id && x.side === side).length).toBeLessThanOrEqual(
          AI_LISTINGS_PER_SIDE
        );
      }
    }
  });
});

const notified: Record<string, unknown>[] = [];
vi.mock("@/lib/notifications", () => ({
  createNotifications: async (inputs: Record<string, unknown>[]) => {
    notified.push(...inputs);
  },
}));

describe("processNppSupplyAgreements shell", () => {
  function fakeDb(over: {
    agreements: (sellerId: ObjectId) => unknown[];
    listings?: unknown[];
    afterAgreementWrite?: (model: ReturnType<typeof createInMemoryDb>) => Promise<void>;
    buyer?: { _id: ObjectId; countryId: string; userId?: ObjectId };
  }) {
    const sellerId = new ObjectId();
    const model = createInMemoryDb();
    model.seed("supplyAgreements", over.agreements(sellerId) as never[]);
    const agreementModel = model.collection("supplyAgreements");
    const calls = {
      agreementBulk: [] as unknown[],
      listingBulk: [] as unknown[],
      listingDelete: [] as unknown[],
    };
    const cursor = (rows: unknown[]) => ({ toArray: async () => rows });
    const coll = (name: string) => {
      switch (name) {
        case "gameConfig":
          return { findOne: async () => ({ supplyAgreementsEnabled: true }) };
        case "gameState":
          return { findOne: async () => ({ currentYear: 1953 }) };
        case "corporations":
          return {
            find: (q: { ceoType?: string }) =>
              cursor(
                q.ceoType === "npp"
                  ? [{ _id: sellerId, countryId: "US", ceoType: "npp" }]
                  : over.buyer
                    ? [over.buyer]
                    : []
              ),
          };
        case "corporateSectors":
          return {
            find: () =>
              cursor([
                {
                  corporationId: sellerId,
                  sectorType: "extraction",
                  capitalStock: 10_000,
                  strategyId: "iron_mining",
                  productionPolicyLevel: 0,
                },
              ]),
          };
        case "commodityPrices":
        case "tradeEmbargoes":
          return { find: () => cursor([]) };
        case "supplyAgreements":
          return {
            find: agreementModel.find.bind(agreementModel),
            bulkWrite: async (ops: Parameters<typeof agreementModel.bulkWrite>[0]) => {
              calls.agreementBulk.push(...ops);
              const result = await agreementModel.bulkWrite(ops);
              await over.afterAgreementWrite?.(model);
              return result;
            },
            insertMany: vi.fn(),
          };
        case "supplyListings":
          return {
            find: () => cursor(over.listings ?? []),
            bulkWrite: async (ops: unknown[]) => {
              calls.listingBulk.push(...ops);
              return {};
            },
            deleteMany: async (f: unknown) => {
              calls.listingDelete.push(f);
              return {};
            },
          };
        default:
          throw new Error(`unexpected collection ${name}`);
      }
    };
    return { db: { collection: coll } as never, calls, sellerId };
  }

  it("stamps startsAtTurn and expiresAtTurn when auto-accepting a buy proposal", async () => {
    const buyer = { _id: new ObjectId(), countryId: "US" };
    const f = fakeDb({
      buyer,
      agreements: (sellerId) => [
        {
          _id: new ObjectId(),
          supplierCorpId: sellerId,
          buyerCorpId: buyer._id,
          proposedByCorpId: buyer._id,
          commodity: "iron",
          volumeCap: 1,
          pricePremium: 0,
          durationTurns: 48,
          status: "pending",
        },
      ],
    });
    await processNppSupplyAgreements(f.db, 100, new Date(), true);
    const op = f.calls.agreementBulk[0] as {
      updateOne: { update: { $set: Record<string, unknown> } };
    };
    expect(op.updateOne.update.$set).toMatchObject({
      status: "active",
      startsAtTurn: 100,
      expiresAtTurn: 148,
    });
    expect(f.calls.listingBulk.length).toBeGreaterThan(0);
  });

  it("counters a deep-discount proposal and tells the player", async () => {
    const buyer = { _id: new ObjectId(), countryId: "US", userId: new ObjectId() };
    const f = fakeDb({
      buyer,
      agreements: (sellerId) => [
        {
          _id: new ObjectId(),
          supplierCorpId: sellerId,
          buyerCorpId: buyer._id,
          proposedByCorpId: buyer._id,
          commodity: "iron",
          volumeCap: 1,
          pricePremium: -0.35,
          exclusive: false,
          currentOffer: { revision: 1, proposedByCorpId: buyer._id },
          status: "pending",
        },
      ],
    });
    notified.length = 0;
    await processNppSupplyAgreements(f.db, 100, new Date(), true);
    const op = f.calls.agreementBulk[0] as {
      updateOne: {
        filter: { status: string };
        update: { $set: Record<string, unknown>; $push: { offers: { revision: number } } };
      };
    };
    expect(op.updateOne.filter.status).toBe("pending");
    expect(op.updateOne.update.$set).toMatchObject({
      pricePremium: -0.1,
      volumeCap: 1,
      proposedByCorpId: f.sellerId,
    });
    expect(op.updateOne.update.$push.offers.revision).toBe(2);
    expect(notified).toHaveLength(1);
    expect(notified[0]).toMatchObject({
      userId: buyer.userId,
      title: "Supply agreement countered",
    });
  });

  it("does not announce a counter superseded by cancellation before acknowledgement", async () => {
    const buyer = { _id: new ObjectId(), countryId: "US", userId: new ObjectId() };
    const id = new ObjectId();
    const f = fakeDb({
      buyer,
      agreements: (supplierCorpId) => [
        {
          _id: id,
          supplierCorpId,
          buyerCorpId: buyer._id,
          proposedByCorpId: buyer._id,
          commodity: "iron",
          volumeCap: 1,
          pricePremium: -0.35,
          exclusive: false,
          currentOffer: { revision: 1, proposedByCorpId: buyer._id },
          status: "pending",
        },
      ],
      afterAgreementWrite: async (model) => {
        await model
          .collection("supplyAgreements")
          .updateOne({ _id: id }, { $set: { status: "cancelled" } });
      },
    });
    notified.length = 0;
    await processNppSupplyAgreements(f.db, 100, new Date(), true);
    expect(notified).toHaveLength(0);
  });

  it("keeps market plus or minus pricing when it counters", async () => {
    const buyer = { _id: new ObjectId(), countryId: "US", userId: new ObjectId() };
    const f = fakeDb({
      buyer,
      agreements: (sellerId) => [
        {
          _id: new ObjectId(),
          supplierCorpId: sellerId,
          buyerCorpId: buyer._id,
          proposedByCorpId: buyer._id,
          commodity: "iron",
          volumeCap: 1,
          pricePremium: -0.35,
          priceMode: "indexed",
          exclusive: false,
          currentOffer: { revision: 1, proposedByCorpId: buyer._id },
          status: "pending",
        },
      ],
    });
    await processNppSupplyAgreements(f.db, 100, new Date(), true);
    const op = f.calls.agreementBulk[0] as {
      updateOne: {
        update: {
          $set: Record<string, unknown>;
          $push: { offers: { priceMode?: string; pricePremium: number } };
          $unset?: unknown;
        };
      };
    };
    expect(op.updateOne.update.$unset).toBeUndefined();
    expect(op.updateOne.update.$push.offers).toMatchObject({
      priceMode: "indexed",
      pricePremium: -0.1,
    });
  });

  it("keeps a set price when it counters", async () => {
    const buyer = { _id: new ObjectId(), countryId: "US", userId: new ObjectId() };
    const f = fakeDb({
      buyer,
      agreements: (sellerId) => [
        {
          _id: new ObjectId(),
          supplierCorpId: sellerId,
          buyerCorpId: buyer._id,
          proposedByCorpId: buyer._id,
          commodity: "iron",
          volumeCap: 1,
          pricePremium: -0.25,
          priceMode: "fixed",
          fixedUnitPrice: 75,
          signingMarketPrice: 100,
          exclusive: false,
          currentOffer: { revision: 1, proposedByCorpId: buyer._id },
          status: "pending",
        },
      ],
    });
    await processNppSupplyAgreements(f.db, 100, new Date(), true);
    const op = f.calls.agreementBulk[0] as {
      updateOne: {
        update: {
          $set: Record<string, unknown>;
          $push: { offers: Record<string, unknown> };
          $unset?: unknown;
        };
      };
    };
    expect(op.updateOne.update.$unset).toBeUndefined();
    expect(op.updateOne.update.$set).toMatchObject({ pricePremium: -0.1, fixedUnitPrice: 90 });
    expect(op.updateOne.update.$push.offers).toMatchObject({
      priceMode: "fixed",
      fixedUnitPrice: 90,
      signingMarketPrice: 100,
    });
  });

  it("signs AI-to-AI agreements as market plus or minus", () => {
    const row = aiProposalAgreement(
      {
        action: "propose",
        supplierCorpId: new ObjectId().toString(),
        buyerCorpId: new ObjectId().toString(),
        commodity: "iron",
        volumeCap: 5,
        pricePremium: -0.1,
      },
      100,
      new Date()
    );
    expect(row).toMatchObject({ priceMode: "indexed", pricePremium: -0.1, status: "active" });
    expect(row.fixedUnitPrice).toBeUndefined();
  });

  it("declines a proposal the supplier cannot serve and tells the player", async () => {
    const buyer = { _id: new ObjectId(), countryId: "US", userId: new ObjectId() };
    const f = fakeDb({
      buyer,
      agreements: (sellerId) => [
        {
          _id: new ObjectId(),
          supplierCorpId: sellerId,
          buyerCorpId: buyer._id,
          proposedByCorpId: buyer._id,
          commodity: "iron",
          volumeCap: 0,
          pricePremium: 0,
          status: "pending",
        },
      ],
    });
    notified.length = 0;
    await processNppSupplyAgreements(f.db, 100, new Date(), true);
    const op = f.calls.agreementBulk[0] as {
      updateOne: { update: { $set: Record<string, unknown> } };
    };
    expect(op.updateOne.update.$set).toMatchObject({ status: "cancelled" });
    expect(notified[0]).toMatchObject({ title: "Supply agreement declined" });
  });

  it("leaves an open-ended contract with a player buyer without an expiry", async () => {
    const buyer = { _id: new ObjectId(), countryId: "US" };
    const f = fakeDb({
      buyer,
      agreements: (sellerId) => [
        {
          _id: new ObjectId(),
          supplierCorpId: sellerId,
          buyerCorpId: buyer._id,
          proposedByCorpId: sellerId,
          commodity: "iron",
          volumeCap: 1,
          pricePremium: 0,
          status: "active",
        },
      ],
    });
    await processNppSupplyAgreements(f.db, 100, new Date(), true);
    const stamped = (
      f.calls.agreementBulk as { updateOne: { update: { $set: Record<string, unknown> } } }[]
    ).filter((op) => op.updateOne.update.$set.expiresAtTurn != null);
    expect(stamped).toEqual([]);
  });

  it("advertises AI listings with the AI contract term", async () => {
    const f = fakeDb({ agreements: () => [] });
    await processNppSupplyAgreements(f.db, 100, new Date(), true);
    const op = f.calls.listingBulk[0] as {
      replaceOne: { replacement: { durationTurns?: number; expiresAtTurn: number } };
    };
    expect(op.replaceOne.replacement.durationTurns).toBe(NPP_CONTRACT_TERM_TURNS);
  });

  it("upserts listings by stable id and deletes stale AI listings", async () => {
    const f = fakeDb({
      agreements: () => [],
      listings: [{ _id: "gone:ai:sell:coal", volumeCap: 1, pricePremium: 0, expiresAtTurn: 999 }],
    });
    await processNppSupplyAgreements(f.db, 100, new Date(), true);
    const op = f.calls.listingBulk[0] as {
      replaceOne: {
        filter: { _id: string };
        replacement: { aiListed: boolean; publishedByUserId?: string };
        upsert: boolean;
      };
    };
    expect(op.replaceOne.filter._id).toBe(`${f.sellerId}:ai:sell:iron`);
    expect(op.replaceOne.upsert).toBe(true);
    expect(op.replaceOne.replacement.aiListed).toBe(true);
    expect(op.replaceOne.replacement.publishedByUserId).toBeUndefined();
    expect(f.calls.listingBulk).toContainEqual({
      deleteOne: { filter: { _id: "gone:ai:sell:coal", aiListed: true } },
    });
  });
});

describe("open-ended AI contract backfill", () => {
  const a = new ObjectId();
  const b = new ObjectId();
  const player = new ObjectId();
  const npps = new Set([a.toString(), b.toString()]);
  const row = (over: Partial<SupplyAgreement>) =>
    ({
      _id: new ObjectId(),
      status: "active",
      supplierCorpId: a,
      buyerCorpId: b,
      ...over,
    }) as SupplyAgreement;

  it("selects only live AI-to-AI contracts that have no expiry", () => {
    const keep = row({});
    const picked = openEndedAiContracts(
      [
        keep,
        row({ expiresAtTurn: 150 }),
        row({ status: "pending" }),
        row({ status: "cancelling" }),
        row({ buyerCorpId: player }),
        row({ supplierCorpId: player }),
      ],
      npps
    );
    expect(picked.map(String)).toEqual([String(keep._id)]);
  });

  it("spreads expiries over the window after the grace period, deterministically", () => {
    const turn = 100;
    const expiries = Array.from({ length: 2000 }, () =>
      aiContractBackfillExpiry(new ObjectId().toString(), turn)
    );
    const lo = turn + NPP_CONTRACT_BACKFILL_GRACE_TURNS;
    const hi = lo + NPP_CONTRACT_BACKFILL_SPREAD_TURNS - 1;
    expect(Math.min(...expiries)).toBeGreaterThanOrEqual(lo);
    expect(Math.max(...expiries)).toBeLessThanOrEqual(hi);
    // No single turn retires more than a small slice of the backlog.
    const perTurn = new Map<number, number>();
    for (const e of expiries) perTurn.set(e, (perTurn.get(e) ?? 0) + 1);
    expect(Math.max(...perTurn.values())).toBeLessThan(
      (2000 / NPP_CONTRACT_BACKFILL_SPREAD_TURNS) * 2
    );
    const id = new ObjectId().toString();
    expect(aiContractBackfillExpiry(id, turn)).toBe(aiContractBackfillExpiry(id, turn));
  });
});

describe("computer-run suppliers are bounded by achievable output", () => {
  const withAchievable = (units: number) =>
    miner({
      sectors: [{ ...miner().sectors[0]!, contractAchievableUnits: units }],
    });
  const achievable = (units: number) =>
    computeSupplierMaxContractableUnits({
      sectors: withAchievable(units).sectors,
      commodity: "iron",
      isNatcorp: false,
      turn: TURN,
    });

  it("the shared bound is below the nameplate ceiling when output is low", () => {
    const nameplate = computeSupplierMaxContractableUnits({
      sectors: miner().sectors,
      commodity: "iron",
      isNatcorp: false,
      turn: TURN,
    });
    expect(achievable(100)).toBeLessThan(nameplate);
    expect(achievable(100)).toBeGreaterThan(0);
  });

  it("counters a player buy proposal down to the achievable volume", () => {
    const bound = achievable(100);
    const d = decideNppSupplyAgreements({
      turn: TURN,
      plantsEnabled: true,
      parties: [withAchievable(100)],
      agreements: [
        {
          id: "pb1",
          supplierCorpId: "seller1",
          buyerCorpId: "player1",
          commodity: "iron",
          volumeCap: 1e12,
          pricePremium: 0,
          status: "pending",
          proposedByCorpId: "player1",
        },
      ],
      priceRatioOf: prices({}),
      staggerEligible: always,
      externalBuyers: new Map([["player1", { countryId: "US" }]]),
    });
    expect(d).toEqual([
      { action: "counter", agreementId: "pb1", pricePremium: 0, volumeCap: Math.floor(bound) },
    ]);
  });

  it("sizes the standing sell listing from the achievable bound", () => {
    const out = decideAiSupplyListings({
      turn: TURN,
      plantsEnabled: true,
      agreements: [],
      priceRatioOf: prices({ iron: 1.05 }),
      parties: [withAchievable(100)],
    });
    const sell = out.find((x) => x.side === "sell" && x.commodity === "iron");
    expect(sell!.volumeCap).toBeCloseTo(achievable(100) * AI_LISTING_CAPACITY_FRACTION, 6);
  });
});
