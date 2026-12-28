import { logger } from "@/lib/observability/logger";
import { insertOpenBill } from "@/lib/legislature/commands/insertOpenBill";
import { applyFinancialFiscalResponse } from "./financialCrisisFiscalResponse";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { Crisis, CrisisDecisionOption, CrisisInteraction } from "@/lib/db/types/crisis";
import type { Character } from "@/lib/db/types/character";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { Bill, BillChamber } from "@/lib/db/types/legislation";
import type { BargainingCampaign, CollectiveAgreement, Union } from "@/lib/db/types/union";
import type { NationalizeProvision } from "@/lib/db/types/legislation";
import type { DocketCase } from "@/lib/db/types/scotus";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  OPERATING_SECTOR_TYPE_LABELS,
  type CorporationType,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { getGameState } from "@/lib/gameState";
import { yearFiringAtOrAfterTurn } from "@/lib/scotus/turnConversion";
import { nationalizeSector } from "@/lib/nationalization/ownershipTransition";
import { resolveCorpEligibilityBatch } from "@/lib/nationalization/targetEligibility";
import {
  persistBargainingMediationAction,
  openBargainingCampaignFromLiveConditions,
} from "@/lib/unions/commands/bargaining";
import {
  AGREEMENT_DURATION_MIN_TURNS,
  counterBargainingOffer,
  getBargainingMediationAvailability,
  moveCampaignToDispute,
} from "@/lib/unions/bargaining";
import { clampWageLevel, WAGE_LEVEL_MAX } from "@/lib/labour/laborCost";
import { logWireEvent } from "@/lib/wireEvent";
import { spendFromTreasury } from "@/lib/budget/treasurySpend";
import { computeAidOutcome } from "@/lib/crises/aidScaling";
import { applyCrisisEffects } from "@/lib/crises/applyEffects";
import {
  deescalationApprovalCost,
  escalationApprovalCost,
  getVietnamEscalation,
  recordVietnamMove,
  supportPctGdpForLevel,
  vietnamSideForCountry,
} from "@/lib/crises/vietnamEscalation";
import { announceVietnamMove } from "@/lib/crises/vietnamWire";
import { ALL_CRISIS_TEMPLATES } from "@/lib/crises/templates";
import { createCrisisFromTemplate } from "@/lib/crises/createCrisisFromTemplate";
import { isTemplateAllowedInYear } from "@/lib/crises/crisisEraWindow";
import { WARSAW_PACT_SATELLITE_COUNTRY_IDS } from "@/lib/crises/warsawPactSatellites";
import { imposeCrisisBoycott } from "@/lib/crises/tradeBoycott";
import { runUnionBanStrikeResponse } from "@/lib/crises/unionBanStrike";
import { applyWarEmergencyResponse } from "@/lib/crises/warEmergencyResponse";
import { applyFinancialCrisisBankResponse } from "@/lib/crises/financialCrisisBankResponse";
import { livingConflictDef } from "@/lib/livingConflict/registry";
import { loadConflictState, saveConflictState } from "@/lib/livingConflict/driver";
import { applyConflictOutcome } from "@/lib/livingConflict/engine";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import type { PoliticalMetricsDoc } from "@/lib/db/types/politicalMetrics";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { docketCasesCollection } from "@/lib/db/repositories/docketCases";
import { bargainingCampaignsCollection } from "@/lib/db/repositories/bargainingCampaigns";
import { collectiveAgreementsCollection } from "@/lib/db/repositories/collectiveAgreements";

/** Crisis actions name an operating lane; rows store its identity. */
function laneFilter(sectorType: string) {
  return { sectorType: sectorType } as {
    sectorType: CorporationType;
  };
}

/**
 * Context handed to every crisis option-action handler. The crisis is
 * country-scoped for action-bearing crises (the steel strike and its kin), so
 * `countryId` is the single affected nation and `characterId` is the head of
 * government who made the choice.
 */
export interface CrisisActionContext {
  db: Db;
  crisis: Crisis;
  interaction: CrisisInteraction;
  option: CrisisDecisionOption;
  characterId: ObjectId;
  countryId: string;
  /** The turn the decision was submitted on (for lifecycle/deadline math). */
  currentTurn: number;
  /** Frozen funding policy for a preflighted treasury intervention. */
  treasuryCashLedgerEnabled?: boolean;
}

/** Human-readable sector label (steel is produced by the "manufacturing" sector). */
function sectorLabelFor(sectorType: string): string {
  return OPERATING_SECTOR_TYPE_LABELS[sectorType as OperatingSectorType] ?? sectorType;
}

// ── 1. Executive taking ────────────────────────────────────────────────────

/**
 * Emergency EXECUTIVE taking of the struck sector, driven by the head of
 * government. Mirrors the executive-nationalize route
 * (`src/app/api/country/[code]/nationalize/route.ts`): reach is limited to
 * NPC/unowned and *distressed* player corps (`executivelyTakeable`) at the
 * `method: "executive"` path, solvent player corps are deliberately skipped
 * (they need the legislative bill / court fight). Each in-scope sector of the
 * type is absorbed via `nationalizeSector`, which owns compensation + transfer.
 *
 * After a successful taking the case is referred straight to the Supreme Court
 * so the seizure is automatically contestable, with no second player action.
 */
async function executiveNationalize(ctx: CrisisActionContext, sectorType: string): Promise<void> {
  const { db } = ctx;
  const country = ctx.countryId as CountryId;
  const label = sectorLabelFor(sectorType);

  const sectors = await corporateSectorsCollection(db)
    .find({ countryId: ctx.countryId as CountryId, ...laneFilter(sectorType) })
    .toArray();
  if (sectors.length === 0) {
    logger.warn("crisis", `executiveNationalize: no ${sectorType} sectors in ${ctx.countryId}`);
    return;
  }

  // One eligibility snapshot for every distinct owner (shared with the route).
  const corpIdByKey = new Map<string, ObjectId>();
  for (const s of sectors) corpIdByKey.set(String(s.corporationId), s.corporationId);
  const corps = await corporationsCollection(db)
    .find({ _id: { $in: [...corpIdByKey.values()] } })
    .toArray();
  const eligibility = await resolveCorpEligibilityBatch(db, country, corps, ctx.currentTurn);

  // Bound the work: an emergency taking should not fan across an unbounded set.
  const EXEC_TAKING_CAP = 50;
  let taken = 0;
  // Surviving NatCorp sector rows this taking produced, the reversal handles a
  // SCOTUS strike-down uses to return them to their prior owners.
  const takenSectorIds: ObjectId[] = [];
  for (const sector of sectors) {
    if (taken >= EXEC_TAKING_CAP) break;
    const resolved = eligibility.get(String(sector.corporationId));
    // Executive reach: NPC/unowned or distressed player corps only. Solvent
    // player corps are rejected here exactly as the route rejects them.
    if (!resolved || !resolved.executivelyTakeable || !resolved.result.eligible) continue;
    try {
      const result = await nationalizeSector(db, {
        countryId: country,
        sectorId: sector._id,
        // Executive path is discounted/seizure only (fair-value is legislative).
        tier: "discounted",
        consequence: {
          method: "executive",
          triggers: resolved.result.triggers,
          turn: ctx.currentTurn,
          actorCharacterId: ctx.characterId,
          governingPartyId: null,
        },
      });
      takenSectorIds.push(result.resultingSectorId);
      taken++;
    } catch (err) {
      logger.error("crisis", `executive taking of sector ${sector._id.toString()} failed:`, err);
    }
  }

  if (taken === 0) {
    logger.warn(
      "crisis",
      `executiveNationalize: no eligible ${sectorType} targets in ${ctx.countryId}`
    );
    return;
  }

  await logWireEvent(
    "corporation_nationalized",
    `EMERGENCY: ${ctx.countryId} seizes ${taken} distressed ${label} operation${taken === 1 ? "" : "s"} by executive order`
  );

  // An executive taking goes to the Court automatically, only if it moved
  // something (guarded by taken > 0 above).
  await spawnNationalizationChallenge(ctx, {
    axis: "economic",
    revertLabel: `Challenge to the ${label} Emergency Taking`,
    reversalSectorIds: takenSectorIds,
  });
}

// ── 2. SCOTUS challenge ────────────────────────────────────────────────────

/**
 * Spawn a Supreme Court Docket case reviewing the most recent executive taking.
 * Reusable standalone (the `scotusChallenge` option) and auto-fired at the end
 * of an executive taking.
 *
 * `historicalMajorityDirection` is set to -1: a divergence fires when the
 * sitting bench's majority side on `axis` differs from it (see
 * `decideCaseOutcome` in `src/lib/scotus/divergence.ts`), so a pro-market bench
 * (positive economic-lean majority) DIVERGES and strikes the taking down, while
 * a pro-worker/left bench affirms it. The case is inserted `status: "pending"`
 * into `docketCases` (the collection `scotusDocketTurn` reads) and decided when
 * its `decisionYear` turn is reached.
 */
async function spawnNationalizationChallenge(
  ctx: CrisisActionContext,
  opts: {
    axis: "economic" | "social";
    revertLabel: string;
    /**
     * Surviving NatCorp sector rows an executive taking produced. When present,
     * the case carries a `nationalizationReversal` payload and a divergence
     * RETURNS those sectors to private hands, the real reversal, instead of the
     * benign stand-in `effect`. Omitted by the standalone `scotusChallenge`
     * option, which has no specific taken sectors and keeps the generic effect.
     */
    reversalSectorIds?: ObjectId[];
  }
): Promise<void> {
  const { db } = ctx;
  // SCOTUS is US-only. A challenge in any other country has no
  // bench to hear it.
  if (!countryHasFeature("usLib", ctx.countryId)) {
    logger.warn(
      "crisis",
      `scotusChallenge skipped: SCOTUS docket is US-only (country ${ctx.countryId}).`
    );
    return;
  }

  const gameState = await getGameState(db);
  const preset = gameState?.preset ?? DEFAULT_SEED_PRESET;
  const startingYear = gameState?.startingYear ?? getStartingYearForPreset(preset);

  // `yearFiringAtOrAfterTurn` is the inverse of the rule `scotusDocketTurn`
  // applies, kept beside `yearToTurn` so the two cannot drift apart. Annual
  // granularity means the case can still land up to a year out.
  const CHALLENGE_DELAY_TURNS = 4;
  const targetTurn = ctx.currentTurn + CHALLENGE_DELAY_TURNS;
  const decisionYear = yearFiringAtOrAfterTurn(targetTurn, startingYear, {
    preIterationActive: gameState?.preIteration?.active,
    preIterationTurns: gameState?.preIterationTurns,
  });

  const now = new Date();
  // A taking with specific seized sectors carries a real reversal payload: a
  // divergence RETURNS those sectors to private hands (scotusDocketTurn), not a
  // PolicyProvision stand-in. The standalone challenge (no taken sectors) keeps a
  // benign deregulatory `effect` so a divergence still has a safe, enactable
  // consequence.
  const reversalSectorIds = opts.reversalSectorIds ?? [];
  const hasReversal = reversalSectorIds.length > 0;
  const docketCase: DocketCase = {
    _id: new ObjectId(),
    countryId: "US",
    preset,
    caseKey: `crisis-nationalization-challenge-${ctx.crisis._id.toString()}-${ctx.currentTurn}`,
    title: opts.revertLabel || "Challenge to Emergency Nationalization",
    axis: opts.axis,
    historicalMajorityDirection: -1,
    decisionYear,
    ...(hasReversal
      ? {
          nationalizationReversal: {
            sectorIds: reversalSectorIds,
            countryId: "US",
            label: opts.revertLabel || "Emergency Taking",
          },
        }
      : {
          // No specific taken sectors: keep a benign deregulatory ruling so a
          // divergence still has a real, safe, enactable consequence.
          effect: {
            legislationTypeId: "us.economy.workerSecurity.primary",
            policyOptionId: "l0",
            effectDirection: -1 as const,
          },
        }),
    historicalSummary: "The Court upholds the government's emergency taking of the sector.",
    alternateSummary: "The Court strikes down the emergency taking as an unlawful expropriation.",
    status: "pending",
    // Procedurally spawned rather than curated historical content.
    isSurprise: true,
    createdAt: now,
    updatedAt: now,
  };

  await docketCasesCollection(db).insertOne(docketCase);
}

// ── 3. Emergency nationalization bill ──────────────────────────────────────

/**
 * Introduce an emergency industry-wide nationalization bill straight into
 * active voting. Mirrors the crisis-aid fast path
 * (`src/lib/legislature/commands/proposeCrisisAidBill.ts`), direct-to-active
 * status, 24h voting window, no NPI/action cost, sponsor = the head of
 * government, but carries a `NationalizeProvision` (industry-wide: a
 * `targetSectorType` + `sectorScope` + `sectorCarveFraction`) rather than a
 * bare appropriation. On passage, normal bill enactment routes the provision
 * through `applyNationalizeProvision` → `nationalizeSectorWide`.
 */
async function emergencyNationalizeBill(
  ctx: CrisisActionContext,
  sectorType: string,
  sectorCarveFraction?: number
): Promise<void> {
  const { db } = ctx;
  const country = ctx.countryId as CountryId;
  const config = COUNTRY_CONFIGS[country];
  if (!config) {
    logger.warn("crisis", `emergencyNationalizeBill: unknown country ${ctx.countryId}`);
    return;
  }
  const label = sectorLabelFor(sectorType);
  const chamberKey = config.legislature.lowerChamber.key as BillChamber;
  const stateId = getNationalDocId(country) ?? `${country.toLowerCase()}_national`;
  const now = new Date();
  const VOTING_DURATION_HOURS = 24;

  const sponsor = await charactersCollection(db).findOne(
    { _id: ctx.characterId },
    { projection: { name: 1 } }
  );

  const provision: NationalizeProvision = {
    type: "nationalize",
    targetSectorType: sectorType as OperatingSectorType,
    sectorScope: "all",
    sectorCarveFraction: sectorCarveFraction ?? 1,
  };

  const bill: Omit<Bill, "_id"> = {
    countryId: country,
    stateId,
    title: `Emergency Nationalization: ${label}`,
    summary: `Emergency industry-wide nationalization of the ${label} sector in response to the ongoing crisis.`,
    originChamber: chamberKey,
    currentChamber: chamberKey,
    sponsorId: ctx.characterId,
    sponsorName: sponsor?.name ?? "Head of Government",
    status: "active",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    category: "economy",
    provisions: [provision],
    proposedAt: now,
    proposedTurn: ctx.currentTurn,
    votingStartedAt: now,
    votingEndsAt: new Date(now.getTime() + VOTING_DURATION_HOURS * 60 * 60 * 1000),
    votingEndsOnTurn: ctx.currentTurn + VOTING_DURATION_HOURS,
    // Executive emergency measure, no proposal cost, matching the aid fast path.
    proposalNpiCost: 0,
    proposalActionCost: 0,
    createdAt: now,
    updatedAt: now,
  };

  await insertOpenBill(db, bill);
  await logWireEvent(
    "crisis_outcome",
    `EMERGENCY BILL: ${ctx.countryId} moves to nationalize the ${label} industry`
  );
}

// ── 3b. Concession / legislation bill ──────────────────────────────────────

/**
 * Introduce a plain concession or legislative-response bill straight into
 * active voting. Same fast path as {@link emergencyNationalizeBill} (24h
 * window, no NPI/action cost, head of government as sponsor) but carries no
 * provisions, it exists to give a "concede/legislate" crisis option a real,
 * contestable vote in Congress instead of a flat approval nudge with nothing
 * behind it. Used by the 1960s civil rights, urban unrest, and anti-war
 * protest crises for their legislative-response options.
 */
async function concessionBill(
  ctx: CrisisActionContext,
  title: string,
  summary: string,
  category: string
): Promise<void> {
  const { db } = ctx;
  const country = ctx.countryId as CountryId;
  const config = COUNTRY_CONFIGS[country];
  if (!config) {
    logger.warn("crisis", `concessionBill: unknown country ${ctx.countryId}`);
    return;
  }
  const chamberKey = config.legislature.lowerChamber.key as BillChamber;
  const stateId = getNationalDocId(country) ?? `${country.toLowerCase()}_national`;
  const now = new Date();
  const VOTING_DURATION_HOURS = 24;

  const sponsor = await charactersCollection(db).findOne(
    { _id: ctx.characterId },
    { projection: { name: 1 } }
  );

  const bill: Omit<Bill, "_id"> = {
    countryId: country,
    stateId,
    title,
    summary,
    originChamber: chamberKey,
    currentChamber: chamberKey,
    sponsorId: ctx.characterId,
    sponsorName: sponsor?.name ?? "Head of Government",
    status: "active",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    category,
    provisions: [],
    proposedAt: now,
    proposedTurn: ctx.currentTurn,
    votingStartedAt: now,
    votingEndsAt: new Date(now.getTime() + VOTING_DURATION_HOURS * 60 * 60 * 1000),
    votingEndsOnTurn: ctx.currentTurn + VOTING_DURATION_HOURS,
    // Executive emergency measure, no proposal cost, matching the aid fast path.
    proposalNpiCost: 0,
    proposalActionCost: 0,
    createdAt: now,
    updatedAt: now,
  };

  await insertOpenBill(db, bill);
  await logWireEvent("crisis_outcome", `BILL INTRODUCED: ${ctx.countryId} moves on "${title}"`);
}

// ── 4. Government-brokered bargaining ──────────────────────────────────────

/**
 * Opens the dispute a scripted sector-wide strike is about, so the government
 * has something to broker.
 *
 * A nationwide strike is authored by the crisis, not by a player or NPP
 * bargaining campaign, so there is often no `bargainingCampaigns` row in
 * `dispute` for the struck sector, and a broker option would log and return
 * while still paying out its approval effect. This does not fabricate a
 * settlement: it opens a real campaign from live conditions via
 * `openBargainingCampaignFromLiveConditions`, records an offer from each side,
 * and moves it to `dispute`, so downstream mediator odds, settlement terms and
 * escalation run on the ordinary path.
 *
 * Returns null when the world genuinely cannot support one; the caller then
 * keeps the log-and-return behaviour.
 */
async function openCrisisDispute(
  ctx: CrisisActionContext,
  unions: readonly Union[],
  sectorType: string
): Promise<BargainingCampaign | null> {
  const { db } = ctx;

  // Employers already tied up in an open campaign are skipped — reopening
  // against them would collide with the duplicate-campaign guard.
  const busy = await bargainingCampaignsCollection(db)
    .find(
      { unionId: { $in: unions.map((u) => u._id) }, status: { $in: ["negotiating", "dispute"] } },
      { projection: { employerCorporationId: 1 } }
    )
    .toArray();
  const busyEmployers = new Set(busy.map((c) => c.employerCorporationId.toString()));

  if (unions.length === 0) return null;

  // Largest local first: batch across unions to avoid per-union round-trips.
  const sectorFilter =
    unions.length === 1
      ? { countryId: unions[0]!.countryId, sectorType: unions[0]!.sectorType }
      : { $or: unions.map((u) => ({ countryId: u.countryId, sectorType: u.sectorType })) };
  const allLocals = await corporateSectorsCollection(db)
    .find(sectorFilter, {
      projection: { countryId: 1, sectorType: 1, corporationId: 1, workers: 1, wageLevel: 1 },
    })
    .sort({ workers: -1 })
    .toArray();
  const localsByUnionKey = new Map<string, typeof allLocals>();
  if (unions.length > 1) {
    for (const local of allLocals) {
      const key = `${local.countryId}:${local.sectorType}`;
      const list = localsByUnionKey.get(key) ?? [];
      list.push(local);
      localsByUnionKey.set(key, list);
    }
  }

  for (const union of unions) {
    // Largest local first: a national strike should be brokered with the
    // industry's biggest employer, not whichever row sorts first.
    const locals =
      unions.length === 1
        ? allLocals
        : (localsByUnionKey.get(`${union.countryId}:${union.sectorType}`) ?? []);

    for (const local of locals) {
      const employerId = local.corporationId;
      if (!employerId || busyEmployers.has(employerId.toString())) continue;

      // The union asks above the local's current wage; the employer answers
      // below it. Both are real positions, so mediation has a gap to close
      // rather than two identical packages.
      const current = local.wageLevel ?? 1;
      const unionAsk = clampWageLevel(current * 1.12);
      const employerAnswer = clampWageLevel(current * 1.03);
      if (unionAsk <= employerAnswer) continue;

      const opened = await openBargainingCampaignFromLiveConditions(
        db,
        union,
        employerId.toString(),
        {
          wageLevel: unionAsk,
          agreementDurationTurns: AGREEMENT_DURATION_MIN_TURNS,
          noStrikeTurns: 0,
        },
        ctx.currentTurn
      );
      if (!opened.ok || typeof opened.campaignId !== "string") continue;

      // The opener returns an API result, not the document, so re-read it.
      const fresh = await bargainingCampaignsCollection(db).findOne({
        _id: new ObjectId(opened.campaignId),
      });
      if (!fresh) continue;

      const now = new Date();
      const countered = counterBargainingOffer({
        campaign: fresh,
        proposedBy: "employer",
        terms: {
          wageLevel: employerAnswer,
          agreementDurationTurns: AGREEMENT_DURATION_MIN_TURNS,
          noStrikeTurns: 0,
        },
        currentTurn: ctx.currentTurn,
        now,
      });
      if ("ok" in countered) continue;

      const disputed = moveCampaignToDispute(countered, ctx.currentTurn, now);
      if ("ok" in disputed) continue;

      await bargainingCampaignsCollection(db).replaceOne({ _id: disputed._id }, disputed);
      logger.info(
        "crisis",
        `openBargaining: opened a ${sectorType} dispute in ${ctx.countryId} for the government to broker`
      );
      return disputed;
    }
  }
  return null;
}

/**
 * Open government-brokered conciliation for the struck sector. Finds the
 * union(s) for (countryId, sectorType) and requests mediation via
 * `persistBargainingMediationAction` (the same primitive the union/employer
 * surfaces use).
 *
 * When no dispute exists to broker, one is opened first (see
 * `openCrisisDispute`) rather than letting the option no-op while still paying
 * its approval effect.
 */
async function openBargaining(ctx: CrisisActionContext, sectorType: string): Promise<void> {
  const { db } = ctx;
  const label = sectorLabelFor(sectorType);

  const unions = await unionsCollection(db)
    .find({ countryId: ctx.countryId as CountryId, ...laneFilter(sectorType) })
    .toArray();
  if (unions.length === 0) {
    logger.warn("crisis", `openBargaining: no union for ${sectorType} in ${ctx.countryId}`);
    return;
  }

  const existing = await bargainingCampaignsCollection(db).findOne({
    unionId: { $in: unions.map((u) => u._id) },
    status: "dispute",
  });
  const campaign = existing ?? (await openCrisisDispute(ctx, unions, sectorType));
  if (!campaign) {
    logger.warn(
      "crisis",
      `openBargaining: no dispute to mediate for ${sectorType} in ${ctx.countryId}, and none could be opened`
    );
    return;
  }

  // A government intervening in a nationwide strike waives the cooling-off
  // delay, and only that. Every other mediation precondition still applies.
  const availability = getBargainingMediationAvailability(campaign, ctx.currentTurn, {
    governmentIntervention: true,
  });
  if (!availability.available) {
    logger.warn(
      "crisis",
      `openBargaining: mediation unavailable (${availability.reason}) for campaign ${campaign._id.toString()}`
    );
    return;
  }

  const result = await persistBargainingMediationAction(
    db,
    campaign,
    "union",
    "request_mediation",
    ctx.currentTurn
  );
  if (!result.ok) {
    logger.warn("crisis", `openBargaining: mediation request rejected: ${result.error}`);
    return;
  }

  await logWireEvent(
    "crisis_outcome",
    `MEDIATION: ${ctx.countryId} government opens conciliation in the ${label} dispute`
  );
}

// ── 5. Wage-floor settlement ───────────────────────────────────────────────

/**
 * End the strike by conceding a wage floor across the sector. Writes a
 * `CollectiveAgreement` (the enforceable settlement doc the corporation turn
 * reads via `loadCollectiveAgreementEffects`) over every corporate sector of
 * the type: a raised `wageLevel` closes the worker-expectation gap driving the
 * strike, and `noStrikeUntilTurn` protects the sector from union-called strikes
 * for the term. The loader keys on `sectorIds`/`wageLevel`/`noStrikeUntilTurn`,
 * so one agreement spanning all locals is sufficient.
 */
async function settleWageFloor(ctx: CrisisActionContext, sectorType: string): Promise<void> {
  const { db } = ctx;
  const country = ctx.countryId as CountryId;
  const label = sectorLabelFor(sectorType);

  const sectors = await corporateSectorsCollection(db)
    .find(
      { countryId: ctx.countryId as CountryId, ...laneFilter(sectorType) },
      { projection: { _id: 1, corporationId: 1 } }
    )
    .toArray();
  if (sectors.length === 0) {
    logger.warn("crisis", `settleWageFloor: no ${sectorType} sectors in ${ctx.countryId}`);
    return;
  }

  const union = await unionsCollection(db).findOne({
    countryId: ctx.countryId as CountryId,
    ...laneFilter(sectorType),
  });
  const now = new Date();
  const SETTLEMENT_TERM_TURNS = 48;

  const agreement: CollectiveAgreement = {
    _id: new ObjectId(),
    // Sector-wide crisis settlement: no single campaign/employer, but the turn
    // loader reads only sectorIds/wageLevel/noStrikeUntilTurn.
    campaignId: new ObjectId(),
    unionId: union?._id ?? new ObjectId(),
    countryId: country,
    sectorType: laneFilter(sectorType).sectorType,
    employerCorporationId: sectors[0].corporationId ?? new ObjectId(),
    sectorIds: sectors.map((s) => s._id),
    wageLevel: clampWageLevel(WAGE_LEVEL_MAX),
    startsAtTurn: ctx.currentTurn,
    expiresAtTurn: ctx.currentTurn + SETTLEMENT_TERM_TURNS,
    noStrikeUntilTurn: ctx.currentTurn + SETTLEMENT_TERM_TURNS,
    status: "active",
    createdAt: now,
    updatedAt: now,
  };

  await collectiveAgreementsCollection(db).insertOne(agreement);
  await logWireEvent(
    "crisis_outcome",
    `SETTLEMENT: ${ctx.countryId} concedes a ${label} wage floor, ending the strike`
  );
}

// ── 6. Follow-up crisis cascade ────────────────────────────────────────────

/**
 * Roll `chance` and, on success, spawn another crisis from a template in a
 * country drawn from the requested pool. Used for cascades (tolerating a
 * reform movement lets unrest spread to a neighboring satellite) and delayed
 * backlash (genuine reform provokes a hardliner crisis at home). Starts on
 * the current turn, the new crisis's own duration/effects handle its pacing,
 * so there is no separate delay here.
 */
async function spawnFollowUpCrisis(
  ctx: CrisisActionContext,
  action: Extract<CrisisDecisionOption["action"], { kind: "spawnFollowUpCrisis" }>
): Promise<void> {
  const { db } = ctx;
  if (Math.random() >= action.chance) return;

  const template = ALL_CRISIS_TEMPLATES[action.templateKey];
  if (!template) {
    logger.warn("crisis", `spawnFollowUpCrisis: unknown template ${action.templateKey}`);
    return;
  }

  if (template.fromYear != null || template.untilYear != null) {
    const gameState = await getGameState(db);
    if (!isTemplateAllowedInYear(template, gameState?.currentYear)) return;
  }

  let targetCountryId: string;
  if (action.countryPool === "sameCountry") {
    targetCountryId = ctx.countryId;
  } else {
    const pool = WARSAW_PACT_SATELLITE_COUNTRY_IDS.filter(
      (id) => !action.excludeCurrentCountry || id !== ctx.countryId
    );
    if (pool.length === 0) return;
    targetCountryId = pool[Math.floor(Math.random() * pool.length)];
  }

  // One live copy per country. Two satellites both tolerating reform could each
  // cascade the same follow-up into one third country, stacking identical
  // active crises with their full effect load.
  const already = await crisesCollection(db).findOne(
    {
      templateKey: action.templateKey,
      status: "active",
      countryIds: targetCountryId,
    },
    { projection: { _id: 1 } }
  );
  if (already) return;

  await createCrisisFromTemplate(db, {
    template,
    scope: "country",
    countryIds: [targetCountryId],
    regionIds: [],
    // Starts NEXT turn so the turn loop's `turn === startTurn` branch announces
    // it and applies its one-time flat effects; a crisis started mid-turn on
    // the current turn is behind that branch and both are silently skipped.
    currentTurn: ctx.currentTurn + 1,
    autoGenerated: true,
    autoSource: "condition",
  });

  await logWireEvent(
    "crisis_outcome",
    `SPREADING UNREST: reports of a follow-on crisis reach ${targetCountryId}`
  );
}

// ── 7. Vietnam escalation ladder ───────────────────────────────────────────

/**
 * Commit this superpower's money and materiel to its side of the Vietnam war.
 *
 * The money moves through the same primitives as international aid: the pledge
 * is sized as a share of the sender's GDP, priced by `computeAidOutcome`, and
 * paid out of the treasury by `spendFromTreasury` (surplus first, remainder as
 * debt). Nothing is minted: every unit the ladder records as spent left a
 * treasury, which is what the engine-level conservation test pins.
 *
 * On top of the aid system's diplomatic bump for standing by a client, the
 * leader pays an anti-war approval cost that grows both with the rung and with
 * how long the war has already dragged on.
 */
async function vietnamSupport(ctx: CrisisActionContext): Promise<void> {
  const { db } = ctx;
  const side = vietnamSideForCountry(ctx.countryId);
  if (!side) {
    logger.warn("crisis", `vietnamSupport: ${ctx.countryId} is not on the Vietnam ladder`);
    return;
  }

  const state = await getVietnamEscalation(db);
  const budget = await federalBudgetCollection(db).findOne({
    countryId: ctx.countryId as CountryId,
  });
  const gdp =
    budget?.gdpSmoothed && budget.gdpSmoothed > 0 ? budget.gdpSmoothed : (budget?.gdp ?? 0);

  const pctGdp = supportPctGdpForLevel(state.level);
  const { amountLocal, senderEffects } =
    gdp > 0 ? computeAidOutcome(pctGdp, gdp) : { amountLocal: 0, senderEffects: [] };

  if (amountLocal > 0) {
    await spendFromTreasury(db, ctx.countryId as CountryId, amountLocal, {
      resyncDerived: true,
      witness: {
        flow: "crisis_response",
        key: `vietnam-support:${ctx.crisis._id.toString()}:${ctx.countryId}:${ctx.currentTurn}:${ctx.characterId.toString()}`,
        site: "crises/optionActions",
        treasuryCashLedgerEnabled: ctx.treasuryCashLedgerEnabled,
      },
    });
  }

  const gameState = await getGameState(db);
  const { after } = await recordVietnamMove(
    db,
    side,
    "support",
    amountLocal,
    gameState?.currentYear ?? undefined
  );

  await applyCrisisEffects(
    db,
    [...senderEffects, ...escalationApprovalCost(state)],
    [],
    [ctx.countryId]
  );

  // Press coverage: the acting capital's own channel always, plus the full rung
  // announcement (global feed, wire, news webhook, both capitals) when the
  // decision actually moved the ladder.
  await announceVietnamMove(ctx.countryId, state, after, "support");
}

/**
 * Pull this superpower back from the ladder. Drains its own committed support
 * first and only then brings the rung itself down, so restraint by one capital
 * cannot unilaterally cancel the other capital's war. Costs approval with hawks,
 * and costs more the higher the rung you are climbing down from.
 */
async function vietnamDeescalate(ctx: CrisisActionContext): Promise<void> {
  const { db } = ctx;
  const side = vietnamSideForCountry(ctx.countryId);
  if (!side) {
    logger.warn("crisis", `vietnamDeescalate: ${ctx.countryId} is not on the Vietnam ladder`);
    return;
  }

  const state = await getVietnamEscalation(db);
  const { after } = await recordVietnamMove(db, side, "deescalate");

  await applyCrisisEffects(db, deescalationApprovalCost(state), [], [ctx.countryId]);

  await announceVietnamMove(ctx.countryId, state, after, "deescalate");
}

/**
 * What a handler wants the interaction engine to do after it has run.
 *
 * Almost every action is fire-and-forget and the decision tree's own
 * `nextNodeId` decides what happens next. A retryable action cannot work that
 * way: whether the attempt worked is known only inside the handler, and one
 * static target on the option cannot carry both answers. `nextNodeId` here
 * overrides the option's target for that submission. Absent means "the tree
 * decides", which is the behaviour every pre-existing action keeps.
 */
export interface CrisisActionResult {
  /** Node to navigate to instead of the option's own `nextNodeId`. */
  nextNodeId?: string;
}

async function moveLivingConflictTrajectory(ctx: CrisisActionContext): Promise<void> {
  const action = ctx.option.action;
  if (!action || action.kind !== "livingConflictTrajectory") return;
  const def = livingConflictDef(action.conflictKey);
  if (!def) throw new Error(`Unknown living conflict: ${action.conflictKey}`);

  const current = await loadConflictState(ctx.db, def.key);
  await saveConflictState(ctx.db, applyConflictOutcome(def, current, action));

  const regional = action.regionalEffects;
  if (!regional) return;
  if (regional.independenceDesireDelta) {
    const metrics = macroMetricsCollection<MacroMetricsDoc>(ctx.db);
    const doc = await metrics.findOne({ _id: regional.regionId });
    if (doc?.independenceDesire) {
      await metrics.updateOne(
        { _id: regional.regionId },
        {
          $set: {
            "independenceDesire.value": Math.max(
              0,
              Math.min(100, doc.independenceDesire.value + regional.independenceDesireDelta)
            ),
            lastUpdated: new Date(),
          },
        }
      );
    }
  }
  if (regional.devolutionSatisfactionDelta) {
    const metrics = politicalMetricsCollection(ctx.db);
    const doc = await metrics.findOne({ _id: regional.regionId });
    const values = doc?.values;
    const currentSatisfaction = values?.["governance.localAutonomy"];
    if (values && currentSatisfaction !== undefined) {
      await metrics.updateOne(
        { _id: regional.regionId },
        {
          $set: {
            values: {
              ...values,
              "governance.localAutonomy": Math.max(
                0,
                Math.min(100, currentSatisfaction + regional.devolutionSatisfactionDelta)
              ),
            },
            lastUpdated: new Date(),
          },
        }
      );
    }
  }
}

async function introduceLivingConflictRatification(ctx: CrisisActionContext): Promise<void> {
  const action = ctx.option.action;
  if (!action || action.kind !== "livingConflictRatificationBill") return;
  await concessionBill(ctx, action.title, action.summary, action.category);
  const def = livingConflictDef(action.conflictKey);
  if (!def) throw new Error(`Unknown living conflict: ${action.conflictKey}`);
  const current = await loadConflictState(ctx.db, def.key);
  await saveConflictState(ctx.db, applyConflictOutcome(def, current, action));
}

/**
 * Dispatch a crisis decision option's real-subsystem action, if it has one.
 * Called by `submitCrisisDecision` after the option's flat effects apply and
 * before the decision tree navigates. A no-op when the option carries no
 * `action`. Handlers are best-effort: a throw is logged and swallowed so a
 * subsystem hiccup never wedges the crisis interaction mid-resolution.
 */
export async function runCrisisOptionAction(ctx: CrisisActionContext): Promise<CrisisActionResult> {
  const action = ctx.option.action;
  if (!action) return {};
  try {
    switch (action.kind) {
      case "executiveNationalize":
        await executiveNationalize(ctx, action.sectorType);
        break;
      case "tradeBoycott":
        await imposeCrisisBoycott(ctx.db, {
          crisisId: ctx.crisis._id,
          characterId: ctx.characterId,
          sourceCountry: ctx.countryId as CountryId,
          targetCountry: action.targetCountryId as CountryId,
          currentTurn: ctx.currentTurn,
          durationTurns: action.durationTurns,
        });
        break;
      case "scotusChallenge":
        await spawnNationalizationChallenge(ctx, {
          axis: action.axis,
          revertLabel: action.revertLabel,
        });
        break;
      case "emergencyNationalizeBill":
        await emergencyNationalizeBill(ctx, action.sectorType, action.sectorCarveFraction);
        break;
      case "openBargaining":
        await openBargaining(ctx, action.sectorType);
        break;
      case "settleWageFloor":
        await settleWageFloor(ctx, action.sectorType);
        break;
      case "spawnFollowUpCrisis":
        await spawnFollowUpCrisis(ctx, action);
        break;
      case "concessionBill":
        await concessionBill(ctx, action.title, action.summary, action.category);
        break;
      case "vietnamSupport":
        await vietnamSupport(ctx);
        break;
      case "vietnamDeescalate":
        await vietnamDeescalate(ctx);
        break;
      case "unionBanStrikeResponse": {
        const result = await runUnionBanStrikeResponse({
          db: ctx.db,
          crisis: ctx.crisis,
          interaction: ctx.interaction,
          characterId: ctx.characterId,
          countryId: ctx.countryId,
          currentTurn: ctx.currentTurn,
          response: action.response,
        });
        return result.nextNodeId ? { nextNodeId: result.nextNodeId } : {};
      }
      case "warEmergencyResponse":
        await applyWarEmergencyResponse(ctx, action.response);
        break;
      case "financialCrisisResponse":
        if (
          action.response === "stimulus" ||
          action.response === "austerity" ||
          action.response === "restructure" ||
          action.response === "sovereign_support"
        ) {
          await applyFinancialFiscalResponse(ctx, action.response);
        } else {
          await applyFinancialCrisisBankResponse(ctx, action.response);
        }
        break;
      case "livingConflictTrajectory":
        await moveLivingConflictTrajectory(ctx);
        break;
      case "livingConflictRatificationBill":
        await introduceLivingConflictRatification(ctx);
        break;
    }
  } catch (err) {
    logger.error(
      "crisis",
      `option action ${action.kind} failed for crisis ${ctx.crisis._id.toString()}:`,
      err
    );
  }
  return {};
}
