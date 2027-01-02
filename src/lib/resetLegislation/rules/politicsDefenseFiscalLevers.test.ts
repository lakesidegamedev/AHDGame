import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { lawLeverTargets, NEUTRAL_LAW_LEVERS } from "./lawLevers";
import { pacRulesForCountry } from "@/lib/pacs/rules/config";
import { consolidateSwayForce, swayForceForOffer } from "@/lib/pacs/rules/sway";
import { calculateInfluenceChance } from "@/lib/influence/calculator";
import { computeRedistrictCaps, resolveRedistrictCaps } from "@/lib/redistricting/caps";
import { computeUnfairMapBacklash } from "@/lib/elections/engine/unfairMapBacklash";
import {
  registrationDecayMultiplier,
  registrationDriftMultiplier,
} from "@/lib/elections/electoralLaws";
import { planStateRegDriftDecay } from "@/lib/turn/partyOrg/regDriftDecay";
import { editorialAudienceFavorabilityNudge } from "@/lib/mediaEditorial/rules";
import { mediaPullForState } from "@/lib/mediaEditorial/opinionPull";
import { manpowerCeiling } from "@/lib/military/manpower";
import { applyReinforcement } from "@/lib/turn/reinforcement";
import { applyDefenseAppropriation } from "@/lib/turn/defenseAppropriationTurn";
import { unitPurchasePrice, unitUpgradePrice } from "@/lib/military/procurement";
import { detectSanctionsEvasionChannels } from "@/lib/diplomacy/rules/sanctionsEvasion";
import { effectiveMaxActiveEmbargoes, imposeEmbargo } from "@/lib/trade/commands/embargoCommands";
import { applyLawSpendingScale } from "@/lib/budget/rules/lawSpendingScale";
import { calculateFederalSpending } from "@/lib/budget/spending";
import { educationIndexTarget } from "@/lib/societyPressures/rules/education";
import { universalTaxProxyBase } from "@/lib/budget/rules/universalTaxes";
import { computeStateRevenueFromBases } from "@/lib/budget/rules/stateRevenue";
import { calculateFederalRevenue, calculateStateRevenue } from "@/lib/budget/revenue";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { processPoliticalGroupsTurn } from "@/lib/pacs/turn";
import { applyMediaEditorialEffects } from "@/lib/mediaEditorial/applyEffects";
import type { Character } from "@/lib/db/types/character";
import type { NPP } from "@/lib/db/types/npp";
import type { FederalBudget, StateBudget } from "@/lib/db/types/budget";
import type { StatePartyOrg, StateRegistrationPool } from "@/lib/db/types";

vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  withSessionDb: (db: Db, work: (db: Db) => Promise<unknown>) => work(db),
}));
vi.mock("@/lib/pacs/pricing", () => ({
  loadPacPriceContext: vi.fn(async () => ({
    rates: { USD: 1 },
    preset: "2027-default",
    priceLevel: 1,
  })),
  pacLocalPerAnchor: vi.fn(() => 1),
}));
vi.mock("@/lib/budget/treasurySpend", () => ({
  spendFromTreasury: vi.fn(async () => ({
    fromSurplus: 0,
    addedToDebt: 0,
    newTreasuryBalance: 0,
    newDebtPrincipal: 0,
  })),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTx: vi.fn().mockResolvedValue(undefined),
  emitTxBulk: vi.fn().mockResolvedValue(undefined),
  loadTxThresholds: vi.fn().mockResolvedValue({}),
}));

const targetsFor = (familyId: string, choice: string) =>
  lawLeverTargets({ enacted: { [familyId]: choice }, opening: { [familyId]: "center" } });

describe("L83-L84 PACs and lobbying mechanical levers", () => {
  it("L83 scales PAC spend caps and scrutiny on both stances and stays neutral-identical", () => {
    const base = pacRulesForCountry("US");
    expect(pacRulesForCountry("US", NEUTRAL_LAW_LEVERS)).toEqual(base);

    const strict = pacRulesForCountry("US", targetsFor("L83", "far_left"));
    const loose = pacRulesForCountry("US", targetsFor("L83", "far_right"));

    expect(strict.perRaceSpendCapAnchor).toBeLessThan(base.perRaceSpendCapAnchor);
    expect(strict.maxSwayOfferAnchor).toBeLessThan(base.maxSwayOfferAnchor);
    expect(strict.corpTargetMaxAnchor).toBeLessThan(base.corpTargetMaxAnchor);
    expect(strict.scrutinyPerAdAction).toBeGreaterThan(base.scrutinyPerAdAction);
    expect(strict.scrutinyPerSwayOffer).toBeGreaterThan(base.scrutinyPerSwayOffer);

    expect(loose.perRaceSpendCapAnchor).toBeGreaterThan(base.perRaceSpendCapAnchor);
    expect(loose.maxSwayOfferAnchor).toBeGreaterThan(base.maxSwayOfferAnchor);
    expect(loose.corpTargetMaxAnchor).toBeGreaterThan(base.corpTargetMaxAnchor);
    expect(loose.scrutinyPerAdAction).toBeLessThan(base.scrutinyPerAdAction);
    expect(loose.scrutinyPerSwayOffer).toBeLessThan(base.scrutinyPerSwayOffer);
  });

  it("L83 processPoliticalGroupsTurn enforces lawLeversByCountry corpTargetMaxAnchor", async () => {
    const runTurn = async (levers?: ReadonlyMap<string, Partial<typeof NEUTRAL_LAW_LEVERS>>) => {
      const mem = createInMemoryDb();
      const now = new Date("2027-01-01T00:00:00Z");
      const groupId = new ObjectId();
      const corpId = new ObjectId();
      mem.seed("gameState", [{ _id: "current", currentTurn: 10, preset: "2027-default" }]);
      mem.seed("politicalGroups", [
        {
          _id: groupId,
          sourceKey: "player:l83-turn",
          name: "L83 PAC",
          countryId: "US",
          kind: "player",
          policyArea: "business",
          treasury: 0,
          actionBudget: 10,
          disbursementPct: 0,
          scrutiny: 0,
          restrictedUntilTurn: null,
          unallocatedReceipts: 0,
          raceSpend: {},
          createdAt: now,
          updatedAt: now,
        },
      ]);
      mem.seed("corporations", [
        {
          _id: corpId,
          name: "MegaCorp",
          liquidCapital: 1_000_000,
          countryId: "US",
          ceoId: new ObjectId(),
          ceoType: "character",
        },
      ]);
      mem.seed("politicalCorporationTargets", [
        {
          _id: new ObjectId(),
          groupId,
          corporationId: corpId,
          mode: "fixed",
          amount: 12_000,
          percent: 0,
        },
      ]);
      await processPoliticalGroupsTurn(mem as unknown as Db, 10, now, levers);
      const group = (await mem.collection("politicalGroups").findOne({ _id: groupId })) as {
        treasury: number;
      };
      return group.treasury;
    };

    const baseTreasury = await runTurn();
    expect(await runTurn(new Map([["US", NEUTRAL_LAW_LEVERS]]))).toBe(baseTreasury);
    const strictTreasury = await runTurn(new Map([["US", targetsFor("L83", "far_left")]]));
    const looseTreasury = await runTurn(new Map([["US", targetsFor("L83", "far_right")]]));
    expect(strictTreasury).toBeLessThan(baseTreasury);
    expect(looseTreasury).toBeGreaterThan(baseTreasury);
  });

  it("L84 scales maxSwayForce, swayForceForOffer, consolidateSwayForce, and donor influence", () => {
    const baseRules = pacRulesForCountry("US");
    const strictLevers = targetsFor("L84", "far_left");
    const looseLevers = targetsFor("L84", "far_right");
    const strictRules = pacRulesForCountry("US", strictLevers);
    const looseRules = pacRulesForCountry("US", looseLevers);

    expect(strictRules.maxSwayForce).toBeLessThan(baseRules.maxSwayForce);
    expect(looseRules.maxSwayForce).toBeGreaterThan(baseRules.maxSwayForce);

    const baseOffer = swayForceForOffer({
      anchorAmount: 10_000,
      anchorsPerForcePoint: baseRules.swayAnchorsPerForcePoint,
      maxForce: baseRules.maxSwayForce,
      relationshipScore: 50,
    });
    const neutralOffer = swayForceForOffer({
      anchorAmount: 10_000,
      anchorsPerForcePoint: baseRules.swayAnchorsPerForcePoint,
      maxForce: baseRules.maxSwayForce,
      relationshipScore: 50,
      lobbySwayCapMult: 1,
    });
    expect(neutralOffer).toBe(baseOffer);

    const strictOffer = swayForceForOffer({
      anchorAmount: 10_000,
      anchorsPerForcePoint: strictRules.swayAnchorsPerForcePoint,
      maxForce: strictRules.maxSwayForce,
      relationshipScore: 50,
      lobbySwayCapMult: strictLevers.lobbySwayCapMult,
    });
    const looseOffer = swayForceForOffer({
      anchorAmount: 10_000,
      anchorsPerForcePoint: looseRules.swayAnchorsPerForcePoint,
      maxForce: looseRules.maxSwayForce,
      relationshipScore: 50,
      lobbySwayCapMult: looseLevers.lobbySwayCapMult,
    });
    expect(strictOffer).toBeLessThan(baseOffer);
    expect(looseOffer).toBeGreaterThan(baseOffer);

    const offers = [
      { direction: "for" as const, force: 14 },
      { direction: "for" as const, force: 14 },
    ];
    expect(consolidateSwayForce(offers, 0, strictRules.maxSwayForce)).toBeLessThan(
      consolidateSwayForce(offers, 0, baseRules.maxSwayForce)
    );
    expect(consolidateSwayForce(offers, 0, looseRules.maxSwayForce)).toBeGreaterThan(
      consolidateSwayForce(offers, 0, baseRules.maxSwayForce)
    );

    const character = {
      party: "1",
      countryId: "US",
      politicalInfluence: 20,
      favorability: 40,
    } as unknown as Character;
    const npp = {
      party: "1",
      countryId: "US",
      personality: { stubbornness: 50 },
    } as unknown as NPP;

    const baseCalc = calculateInfluenceChance({
      character,
      npp,
      influenceType: "endorse_candidate",
      fundsPaid: 100_000,
      relationship: null,
    });
    const neutralCalc = calculateInfluenceChance({
      character,
      npp,
      influenceType: "endorse_candidate",
      fundsPaid: 100_000,
      relationship: null,
      lobbySwayCapMult: 1,
    });
    expect(neutralCalc).toEqual(baseCalc);

    const strictCalc = calculateInfluenceChance({
      character,
      npp,
      influenceType: "endorse_candidate",
      fundsPaid: 100_000,
      relationship: null,
      lobbySwayCapMult: strictLevers.lobbySwayCapMult,
    });
    const looseCalc = calculateInfluenceChance({
      character,
      npp,
      influenceType: "endorse_candidate",
      fundsPaid: 100_000,
      relationship: null,
      lobbySwayCapMult: looseLevers.lobbySwayCapMult,
    });
    expect(strictCalc.fundBonus).toBeLessThan(baseCalc.fundBonus);
    expect(strictCalc.finalChance).toBeLessThan(baseCalc.finalChance);
    expect(looseCalc.fundBonus).toBeGreaterThan(baseCalc.fundBonus);
    expect(looseCalc.finalChance).toBeGreaterThan(baseCalc.finalChance);
  });
});

describe("L85 redistricting and voter registration levers", () => {
  it("scales efficiencyGapCeiling and unfair map backlash symmetrically", async () => {
    const strictLevers = targetsFor("L85", "far_left");
    const looseLevers = targetsFor("L85", "far_right");

    const baseCaps = resolveRedistrictCaps(2, 1, 1, 12);
    expect(resolveRedistrictCaps(2, 1, 1, 12, 1)).toEqual(baseCaps);

    const strictCaps = resolveRedistrictCaps(2, 1, 1, 12, strictLevers.gerrymanderToleranceMult);
    const looseCaps = resolveRedistrictCaps(2, 1, 1, 12, looseLevers.gerrymanderToleranceMult);
    expect(strictCaps.efficiencyGapCeiling).toBeLessThan(baseCaps.efficiencyGapCeiling);
    expect(looseCaps.efficiencyGapCeiling).toBeGreaterThan(baseCaps.efficiencyGapCeiling);

    // Clamp verification at extremes
    expect(resolveRedistrictCaps(2, 1, 0, 12, 0.1).efficiencyGapCeiling).toBe(0.05);
    expect(resolveRedistrictCaps(2, 1, 2, 12, 3.0).efficiencyGapCeiling).toBe(0.5);

    const db = createMockDb();
    const asyncBase = await computeRedistrictCaps(db as unknown as Db, "US", "TX", 12);
    const asyncStrict = await computeRedistrictCaps(
      db as unknown as Db,
      "US",
      "TX",
      12,
      strictLevers.gerrymanderToleranceMult
    );
    expect(asyncStrict.efficiencyGapCeiling).toBeLessThan(asyncBase.efficiencyGapCeiling);

    const baseBacklash = computeUnfairMapBacklash({
      efficiencyGap: 0.24,
      ceiling: 0.2,
      drawnByParty: "1",
      partyIdsInRace: new Set(["1", "2"]),
    });
    const neutralBacklash = computeUnfairMapBacklash({
      efficiencyGap: 0.24,
      ceiling: 0.2,
      drawnByParty: "1",
      partyIdsInRace: new Set(["1", "2"]),
      gerrymanderToleranceMult: 1,
    });
    expect(neutralBacklash.get("2")).toBe(baseBacklash.get("2"));

    const strictBacklash = computeUnfairMapBacklash({
      efficiencyGap: 0.24,
      ceiling: 0.2,
      drawnByParty: "1",
      partyIdsInRace: new Set(["1", "2"]),
      gerrymanderToleranceMult: strictLevers.gerrymanderToleranceMult,
    });
    const looseBacklash = computeUnfairMapBacklash({
      efficiencyGap: 0.24,
      ceiling: 0.2,
      drawnByParty: "1",
      partyIdsInRace: new Set(["1", "2"]),
      gerrymanderToleranceMult: looseLevers.gerrymanderToleranceMult,
    });
    expect(strictBacklash.get("2") ?? 1).toBeGreaterThan(baseBacklash.get("2") ?? 1);
    expect(looseBacklash.size).toBe(0);
  });

  it("shifts passive registration drift and decay via registrationAccessOffset", () => {
    const easyLevers = targetsFor("L85", "far_left");
    const strictLevers = targetsFor("L85", "far_right");

    expect(registrationDriftMultiplier(0, 0)).toBe(registrationDriftMultiplier(0));
    expect(registrationDecayMultiplier(0, 0)).toBe(registrationDecayMultiplier(0));

    expect(registrationDriftMultiplier(0, easyLevers.registrationAccessOffset)).toBeGreaterThan(1);
    expect(registrationDecayMultiplier(0, easyLevers.registrationAccessOffset)).toBeLessThan(1);
    expect(registrationDriftMultiplier(0, strictLevers.registrationAccessOffset)).toBeLessThan(1);
    expect(registrationDecayMultiplier(0, strictLevers.registrationAccessOffset)).toBeGreaterThan(
      1
    );

    const now = new Date("2027-01-01T00:00:00Z");
    const parties: StatePartyOrg[] = [
      {
        _id: "US:CA:1",
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        organization: 45,
        registration: 30,
      } as StatePartyOrg,
      {
        _id: "US:CA:2",
        countryId: "US",
        stateId: "CA",
        partyId: "2",
        organization: 30,
        registration: 25,
      } as StatePartyOrg,
    ];
    const pool = {
      _id: "US:CA",
      countryId: "US",
      stateId: "CA",
      independent: 20,
      unregistered: 25,
    } as StateRegistrationPool;

    const basePlan = planStateRegDriftDecay({
      countryId: "US",
      stateId: "CA",
      parties,
      pool,
      turn: 10,
      now,
    })!;
    const neutralPlan = planStateRegDriftDecay({
      countryId: "US",
      stateId: "CA",
      parties,
      pool,
      turn: 10,
      now,
      registrationAccessOffset: 0,
    })!;
    expect(neutralPlan.partyUpdates).toEqual(basePlan.partyUpdates);

    const easyPlan = planStateRegDriftDecay({
      countryId: "US",
      stateId: "CA",
      parties,
      pool,
      turn: 10,
      now,
      registrationAccessOffset: easyLevers.registrationAccessOffset,
    })!;
    const strictPlan = planStateRegDriftDecay({
      countryId: "US",
      stateId: "CA",
      parties,
      pool,
      turn: 10,
      now,
      registrationAccessOffset: strictLevers.registrationAccessOffset,
    })!;
    const party1Reg = (plan: typeof basePlan) =>
      plan.partyUpdates.find((u) => u.rowId === "US:CA:1")!.newReg;
    expect(party1Reg(easyPlan)).toBeGreaterThan(party1Reg(basePlan));
    expect(party1Reg(strictPlan)).toBeLessThan(party1Reg(basePlan));
  });
});

describe("L86 media slant pull lever", () => {
  it("scales favorability nudge and electorate slant pull on both stances", async () => {
    const strictLevers = targetsFor("L86", "far_left");
    const looseLevers = targetsFor("L86", "far_right");

    const outlets = [{ stance: { economic: 3, social: 2 }, audienceShare: 0.8 }];
    const candidate = { economic: 3, social: 2 };
    const baseFav = editorialAudienceFavorabilityNudge(outlets, candidate);
    expect(editorialAudienceFavorabilityNudge(outlets, candidate, 1)).toBe(baseFav);
    expect(
      editorialAudienceFavorabilityNudge(outlets, candidate, strictLevers.mediaSlantPullMult)
    ).toBeLessThan(baseFav);
    expect(
      editorialAudienceFavorabilityNudge(outlets, candidate, looseLevers.mediaSlantPullMult)
    ).toBeGreaterThan(baseFav);

    const lean = { economic: -1, social: 0 };
    const slant = { economic: 3, social: 2, strength: 0.8 };
    const basePull = mediaPullForState(lean, slant);
    expect(mediaPullForState(lean, slant, 1)).toEqual(basePull);

    const strictPull = mediaPullForState(lean, slant, strictLevers.mediaSlantPullMult);
    const loosePull = mediaPullForState(lean, slant, looseLevers.mediaSlantPullMult);
    expect(strictPull.economic).toBeLessThan(basePull.economic);
    expect(strictPull.social).toBeLessThan(basePull.social);
    expect(loosePull.economic).toBeGreaterThan(basePull.economic);
    expect(loosePull.social).toBeGreaterThan(basePull.social);

    // Also verify applyMediaEditorialEffects threads lawLeversByCountry.
    const runEditorial = async (
      levers?: ReadonlyMap<string, Partial<typeof NEUTRAL_LAW_LEVERS>>
    ) => {
      const mem = createInMemoryDb();
      const electionId = new ObjectId();
      const charId = new ObjectId();
      mem.seed("elections", [{ _id: electionId, countryId: "US", state: "CA", status: "active" }]);
      mem.seed("electionCandidates", [
        {
          _id: new ObjectId(),
          electionId,
          characterId: charId,
          party: "1",
          countryId: "US",
          status: "active",
        },
      ]);
      mem.seed("politicalParties", [
        {
          _id: new ObjectId(),
          countryId: "US",
          sequentialId: 1,
          name: "Party A",
          abbreviation: "PA",
          economicPosition: 3,
          socialPosition: 2,
        },
      ]);
      mem.seed("characters", [{ _id: charId, favorability: 50 }]);
      await applyMediaEditorialEffects({
        db: mem as unknown as Db,
        turn: 15,
        outletsByState: new Map([
          ["CA", [{ corporationId: "c1", stance: { economic: 3, social: 2 }, audienceShare: 0.8 }]],
        ]),
        lawLeversByCountry: levers,
      });
      const char = (await mem.collection("characters").findOne({ _id: charId })) as {
        favorability: number;
      };
      return char.favorability;
    };

    const baseFavAfter = await runEditorial();
    expect(await runEditorial(new Map([["US", NEUTRAL_LAW_LEVERS]]))).toBe(baseFavAfter);
    expect(await runEditorial(new Map([["US", strictLevers]]))).toBeLessThan(baseFavAfter);
    expect(await runEditorial(new Map([["US", looseLevers]]))).toBeGreaterThan(baseFavAfter);
  });
});

describe("L87-L88 defense manpower, upkeep, and procurement levers", () => {
  it("L87 scales manpowerCeiling and applyReinforcement regeneration cleanly", async () => {
    const volunteerLevers = targetsFor("L87", "far_left");
    const conscriptLevers = targetsFor("L87", "far_right");

    const baseCap = manpowerCeiling(100_000_000, 1.0);
    expect(manpowerCeiling(100_000_000, 1.0, 1)).toBe(baseCap);
    expect(manpowerCeiling(100_000_000, 1.0, volunteerLevers.manpowerPoolMult)).toBeLessThan(
      baseCap
    );
    expect(manpowerCeiling(100_000_000, 1.0, conscriptLevers.manpowerPoolMult)).toBeGreaterThan(
      baseCap
    );

    const runReinforce = async (
      levers?: ReadonlyMap<string, Partial<typeof NEUTRAL_LAW_LEVERS>>
    ) => {
      const mem = createInMemoryDb();
      mem.seed("nationalManpower", [{ _id: "US", countryId: "US", pool: 0, mode: "off" }]);
      return applyReinforcement(
        mem as unknown as Db,
        "US",
        undefined,
        10,
        { population: 100_000_000, hasEligibleWork: true },
        levers
      );
    };

    const baseReinf = await runReinforce();
    const neutralReinf = await runReinforce(new Map([["US", NEUTRAL_LAW_LEVERS]]));
    expect(neutralReinf).toEqual(baseReinf);

    const volunteerReinf = await runReinforce(new Map([["US", volunteerLevers]]));
    const conscriptReinf = await runReinforce(new Map([["US", conscriptLevers]]));
    expect(volunteerReinf.regenerated).toBeLessThan(baseReinf.regenerated);
    expect(conscriptReinf.regenerated).toBeGreaterThan(baseReinf.regenerated);
  });

  it("L87 unitUpkeepMult scales standing force upkeep inside applyDefenseAppropriation", async () => {
    const volunteerLevers = targetsFor("L87", "far_left");
    const conscriptLevers = targetsFor("L87", "far_right");

    const runApprop = async (lawLevers?: Partial<typeof NEUTRAL_LAW_LEVERS>) => {
      const mem = createInMemoryDb();
      mem.seed("militaryUnits", [
        {
          _id: new ObjectId(),
          countryId: "US",
          upkeepBase: 100,
          posture: "standard",
          techTier: 1,
          personnel: 12_000,
          readiness: 70,
          basePower: 48,
          vet: 1,
          xp: 0,
          equipment: { firepower: 1, protection: 1, support: 1 },
        },
      ]);
      mem.seed("federalBudget", [
        {
          _id: "federal",
          countryId: "US",
          gdp: 387_000_000_000,
          spending: {
            byCategory: { defense: 52_800_000_000 },
            stateGrants: 0,
            debtInterest: 0,
            total: 52_800_000_000,
          },
          treasuryBalance: 0,
          defenseAppropriation: { balance: 1_000_000_000, accruedThroughTurn: 9, arrearsRatio: 0 },
          ...(lawLevers ? { lawLevers } : {}),
        },
      ]);
      return applyDefenseAppropriation(mem as unknown as Db, "US", 10, "1953-default");
    };

    const base = (await runApprop())!;
    const neutral = (await runApprop(NEUTRAL_LAW_LEVERS))!;
    expect(neutral).toEqual(base);

    const volunteer = (await runApprop(volunteerLevers))!;
    const conscript = (await runApprop(conscriptLevers))!;
    expect(volunteer.paid).toBeGreaterThan(base.paid);
    expect(conscript.paid).toBeLessThan(base.paid);
  });

  it("L88 unitPurchaseCostMult scales unitPurchasePrice and unitUpgradePrice on both stances", () => {
    const strictLevers = targetsFor("L88", "far_left");
    const openLevers = targetsFor("L88", "far_right");
    const gdp = 387_000_000_000;

    const baseBuy = unitPurchasePrice({ cost: 1600 }, "US", gdp)!;
    expect(unitPurchasePrice({ cost: 1600 }, "US", gdp, null, 1)).toBe(baseBuy);
    expect(
      unitPurchasePrice({ cost: 1600 }, "US", gdp, null, strictLevers.unitPurchaseCostMult)!
    ).toBeGreaterThan(baseBuy);
    expect(
      unitPurchasePrice({ cost: 1600 }, "US", gdp, null, openLevers.unitPurchaseCostMult)!
    ).toBeLessThan(baseBuy);

    const baseUpg = unitUpgradePrice({ cost: 1600 }, "US", gdp, 2)!;
    expect(unitUpgradePrice({ cost: 1600 }, "US", gdp, 2, null, 1)).toBe(baseUpg);
    expect(
      unitUpgradePrice({ cost: 1600 }, "US", gdp, 2, null, strictLevers.unitPurchaseCostMult)!
    ).toBeGreaterThan(baseUpg);
    expect(
      unitUpgradePrice({ cost: 1600 }, "US", gdp, 2, null, openLevers.unitPurchaseCostMult)!
    ).toBeLessThan(baseUpg);
  });
});

describe("L89 sanctions evasion and embargo slot levers", () => {
  it("scales sanctions evasion rerouteShare and active embargo slot limits", async () => {
    const dovishLevers = targetsFor("L89", "far_left");
    const hawkishLevers = targetsFor("L89", "far_right");

    const params = {
      embargoes: [{ sourceCountry: "US", targetCountry: "RU", commodity: "all", mode: "block" }],
      candidateCountries: ["US", "RU", "BR"],
      currentTurn: 10,
      tradeVolumeByCountry: { BR: 2 },
    };
    const baseChannels = detectSanctionsEvasionChannels(params);
    expect(detectSanctionsEvasionChannels({ ...params, evasionClampMult: 1 })).toEqual(
      baseChannels
    );

    const dovishChannels = detectSanctionsEvasionChannels({
      ...params,
      evasionClampMult: dovishLevers.sanctionsEvasionClampMult,
    });
    const hawkishChannels = detectSanctionsEvasionChannels({
      ...params,
      evasionClampMult: hawkishLevers.sanctionsEvasionClampMult,
    });
    expect(dovishChannels[0].rerouteShare).toBeGreaterThan(baseChannels[0].rerouteShare);
    expect(hawkishChannels[0].rerouteShare).toBeLessThan(baseChannels[0].rerouteShare);

    expect(effectiveMaxActiveEmbargoes(0)).toBe(2);
    expect(effectiveMaxActiveEmbargoes(dovishLevers.embargoSlotDelta)).toBe(1);
    expect(effectiveMaxActiveEmbargoes(hawkishLevers.embargoSlotDelta)).toBe(4);

    // Verify imposeEmbargo reads { lawLevers: 1 } and enforces legislated slot count.
    const actor = new ObjectId();
    const runImpose = async (activeCount: number, embargoSlotDelta: number) => {
      const db = createMockDb();
      (
        db.collection("tradeEmbargoes").countDocuments as ReturnType<typeof vi.fn>
      ).mockResolvedValueOnce(activeCount);
      (db.collection("federalBudget").findOne as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        lawLevers: { ...NEUTRAL_LAW_LEVERS, embargoSlotDelta },
      });
      return imposeEmbargo(db as unknown as Db, {
        sourceCountry: "US",
        targetCountry: "CN",
        commodity: "steel",
        direction: "export",
        mode: "block",
        durationTurns: 24,
        currentTurn: 100,
        createdBy: actor,
      });
    };

    const dovishBlocked = await runImpose(1, dovishLevers.embargoSlotDelta);
    expect(dovishBlocked.ok).toBe(false);

    const hawkishAllowed = await runImpose(3, hawkishLevers.embargoSlotDelta);
    expect(hawkishAllowed.ok).toBe(true);
  });
});

describe("L90-L92 health, education, and vice excise fiscal levers", () => {
  it("L90 and L91 scale healthcare and education spending and education attainment target", async () => {
    const l90Left = targetsFor("L90", "far_left");
    const l90Right = targetsFor("L90", "far_right");
    const l91Left = targetsFor("L91", "far_left");
    const l91Right = targetsFor("L91", "far_right");

    const cats = { healthcare: 1000, education: 500, defense: 800 };
    expect(applyLawSpendingScale(cats, NEUTRAL_LAW_LEVERS)).toEqual(cats);
    expect(applyLawSpendingScale(cats, l90Left).healthcare).toBeLessThan(1000);
    expect(applyLawSpendingScale(cats, l90Right).healthcare).toBeGreaterThan(1000);
    expect(applyLawSpendingScale(cats, l91Left).education).toBeGreaterThan(500);
    expect(applyLawSpendingScale(cats, l91Right).education).toBeLessThan(500);
    expect(applyLawSpendingScale(cats, l90Left).defense).toBe(800);

    const makeBudget = (lawLevers?: Partial<typeof NEUTRAL_LAW_LEVERS>): FederalBudget =>
      ({
        _id: "CN",
        countryId: "CN",
        fiscalYear: 2027,
        revenue: { total: 1_000, other: 1_000 },
        taxRates: {},
        taxBases: {},
        economicFactors: {
          gdpGrowth: 0,
          wageGrowth: 0,
          inflationRate: 0,
          tradeGrowth: 0,
          lastUpdated: new Date(),
        },
        spending: { byCategory: {}, stateGrants: 0, debtInterest: 0, total: 0 },
        debt: { principal: 0, interestRate: 0, ceiling: 0, ceilingLastRaisedYear: 2027 },
        surplus: 0,
        gdp: 1_000_000,
        debtToGdpRatio: 0,
        creditRating: "BBB",
        baselineSpendingByCategory: { health: 100, education: 50, defense: 80 },
        baselineStateGrants: 0,
        ...(lawLevers ? { lawLevers } : {}),
      }) as unknown as FederalBudget;

    const runSpending = async (lawLevers?: Partial<typeof NEUTRAL_LAW_LEVERS>) => {
      const db = createMockDb();
      return calculateFederalSpending(db as unknown as Db, makeBudget(lawLevers), 0);
    };

    const baseSpend = await runSpending();
    const neutralSpend = await runSpending(NEUTRAL_LAW_LEVERS);
    expect(neutralSpend).toEqual(baseSpend);

    const cheaperHealth = await runSpending(l90Left);
    const pricierHealth = await runSpending(l90Right);
    expect(cheaperHealth.byCategory.health).toBeLessThan(baseSpend.byCategory.health);
    expect(pricierHealth.byCategory.health).toBeGreaterThan(baseSpend.byCategory.health);
    expect(cheaperHealth.total).toBeCloseTo(
      Object.values(cheaperHealth.byCategory).reduce((a, b) => a + b, 0),
      6
    );

    const higherEdu = await runSpending(l91Left);
    const lowerEdu = await runSpending(l91Right);
    expect(higherEdu.byCategory.education).toBeGreaterThan(baseSpend.byCategory.education);
    expect(lowerEdu.byCategory.education).toBeLessThan(baseSpend.byCategory.education);

    const baseEduTarget = educationIndexTarget({ universityEnrollment: 50, spendingResponse: 40 });
    expect(
      educationIndexTarget({
        universityEnrollment: 50,
        spendingResponse: 40,
        educationSpendingScaleMult: 1,
      })
    ).toBe(baseEduTarget);
    expect(
      educationIndexTarget({
        universityEnrollment: 50,
        spendingResponse: 40,
        educationSpendingScaleMult: l91Left.educationSpendingScaleMult,
      })
    ).toBeGreaterThan(baseEduTarget);
    expect(
      educationIndexTarget({
        universityEnrollment: 50,
        spendingResponse: 40,
        educationSpendingScaleMult: l91Right.educationSpendingScaleMult,
      })
    ).toBeLessThan(baseEduTarget);
  });

  it("L92 scales national exciseDuty and state exciseTax bases while staying neutral-identical", async () => {
    const regulatedLevers = targetsFor("L92", "far_left");
    const prohibitionLevers = targetsFor("L92", "far_right");
    const gdp = 10_000_000_000;

    const baseProxy = universalTaxProxyBase("exciseDuty", gdp, "US", 10);
    expect(universalTaxProxyBase("exciseDuty", gdp, "US", 10, 1)).toBe(baseProxy);
    expect(
      universalTaxProxyBase("exciseDuty", gdp, "US", 10, regulatedLevers.viceExciseBaseMult)
    ).toBeGreaterThan(baseProxy);
    expect(
      universalTaxProxyBase("exciseDuty", gdp, "US", 10, prohibitionLevers.viceExciseBaseMult)
    ).toBeLessThan(baseProxy);
    // Unrelated universal tax keys ignore viceExciseBaseMult.
    expect(
      universalTaxProxyBase("carbonTax", gdp, "US", 10, regulatedLevers.viceExciseBaseMult)
    ).toBe(universalTaxProxyBase("carbonTax", gdp, "US", 10));

    const stateBases = {
      taxableIncome: 100_000,
      taxableSales: 100_000,
      domesticCorporateProfits: 20_000,
      foreignCorporateProfits: 5_000,
      propertyValue: 500_000,
      excisableGoods: 80_000,
    };
    const stateRates = {
      incomeTax: 5,
      incomeTaxLow: 5,
      incomeTaxMiddle: 5,
      incomeTaxHigh: 5,
      capitalGainsTaxLow: 5,
      capitalGainsTaxMiddle: 5,
      capitalGainsTaxHigh: 5,
      salesTax: 6,
      domesticCorporateTax: 5,
      foreignCorporateTax: 5,
      propertyTax: 1,
      exciseTax: 10,
    };
    const baseStateRev = computeStateRevenueFromBases({
      bases: stateBases,
      taxRates: stateRates,
      federalGrants: 0,
    });
    expect(
      computeStateRevenueFromBases({
        bases: stateBases,
        taxRates: stateRates,
        federalGrants: 0,
        viceExciseBaseMult: 1,
      })
    ).toEqual(baseStateRev);

    const regulatedStateRev = computeStateRevenueFromBases({
      bases: stateBases,
      taxRates: stateRates,
      federalGrants: 0,
      viceExciseBaseMult: regulatedLevers.viceExciseBaseMult,
    });
    const prohibitionStateRev = computeStateRevenueFromBases({
      bases: stateBases,
      taxRates: stateRates,
      federalGrants: 0,
      viceExciseBaseMult: prohibitionLevers.viceExciseBaseMult,
    });
    expect(regulatedStateRev.exciseTax ?? 0).toBeGreaterThan(baseStateRev.exciseTax ?? 0);
    expect(prohibitionStateRev.exciseTax ?? 0).toBeLessThan(baseStateRev.exciseTax ?? 0);
    expect(regulatedStateRev.total - baseStateRev.total).toBeCloseTo(
      (regulatedStateRev.exciseTax ?? 0) - (baseStateRev.exciseTax ?? 0),
      6
    );

    const runFedRev = async (lawLevers?: Partial<typeof NEUTRAL_LAW_LEVERS>) => {
      const db = createMockDb();
      const budget = {
        _id: "federal",
        countryId: "US",
        gdp,
        taxRates: {
          incomeTax: 20,
          domesticCorporateTax: 21,
          foreignCorporateTax: 21,
          payrollTax: 10,
          tariffs: 5,
          salesTax: 0,
          exciseDuty: 10,
        },
        taxBases: {
          taxableIncome: gdp * 0.35,
          domesticCorporateProfits: gdp * 0.06,
          foreignCorporateProfits: gdp * 0.02,
          wagesAndSalaries: gdp * 0.31,
          importValue: gdp * 0.18,
          taxableSales: gdp * 0.55,
        },
        revenue: { other: 0 },
        ...(lawLevers ? { lawLevers } : {}),
      } as unknown as FederalBudget;
      return calculateFederalRevenue(db as unknown as Db, budget.taxRates, "federal", budget);
    };

    const baseFedRev = await runFedRev();
    const neutralFedRev = await runFedRev(NEUTRAL_LAW_LEVERS);
    expect(neutralFedRev).toEqual(baseFedRev);

    const regulatedFedRev = await runFedRev(regulatedLevers);
    const prohibitionFedRev = await runFedRev(prohibitionLevers);
    expect(regulatedFedRev.exciseDuty).toBeGreaterThan(baseFedRev.exciseDuty ?? 0);
    expect(prohibitionFedRev.exciseDuty).toBeLessThan(baseFedRev.exciseDuty ?? 0);

    const runStateRev = async (lawLevers?: Partial<typeof NEUTRAL_LAW_LEVERS>) => {
      const db = createMockDb();
      (db.collection("stateBudgets").findOne as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        _id: "CA",
        countryId: "US",
        stateGdp: 1_000_000,
        taxBases: stateBases,
        revenue: { other: 0, resourceRoyalties: 0 },
        ...(lawLevers ? { lawLevers } : {}),
      } as unknown as StateBudget);
      return calculateStateRevenue(db as unknown as Db, "CA", "US", stateRates, 0);
    };

    const baseStateDbRev = await runStateRev();
    expect(await runStateRev(NEUTRAL_LAW_LEVERS)).toEqual(baseStateDbRev);
    expect((await runStateRev(regulatedLevers)).exciseTax ?? 0).toBeGreaterThan(
      baseStateDbRev.exciseTax ?? 0
    );
    expect((await runStateRev(prohibitionLevers)).exciseTax ?? 0).toBeLessThan(
      baseStateDbRev.exciseTax ?? 0
    );
  });
});
