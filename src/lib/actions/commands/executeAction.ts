/**
 * Shared action-execution core, used by both the HTTP route (human players)
 * and the autonomous NPP brain so they share one implementation of a
 * political action's effects and persistence.
 *
 * The route keeps request concerns (auth, rate-limit, validation, character
 * resolution, response shaping). This core owns state resolution, forex
 * boundary handling, the per-count apply loop, and, only on the player path,
 * action logging and achievement triggers. The NPP path passes
 * `actor.userId = null` to skip the player-only bookkeeping.
 *
 * Currency convention: `effect.fundsChange` and `effect.cashOnHandChange` are
 * ANCHOR units; campaign/personal balances are stored LOCAL. Conversion
 * happens at the `$set` boundary via `campaignRate` (campaign funds never
 * touch live forex).
 */

import { loadNationalGdpPerCapita } from "@/lib/campaigns/nationalGdpBasis";
import { loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";

import { ObjectId, type Db, type Filter } from "mongodb";
import { randomUUID } from "node:crypto";
import {
  ACTIONS,
  canPerformAction,
  getActionPointCost,
  quoteConvertCashAction,
  quoteDebatePrepAction,
  makeFundsFormatter,
  formatLocalFunds,
  buildBatchResultMessage,
  USE_GROWTH_STAT_BY_ACTION,
} from "@/lib/actions";
import { rollDebatePrep } from "@/lib/stats/debatePrep";
import { USE_GROWTH_INCREMENT } from "@/lib/stats/statsConstants";
import type { Character } from "@/lib/db/types/character";
import type { ActionType, ActionLog } from "@/lib/db/types/gameState";
import type { State } from "@/lib/db/types/state";
import { getGameState } from "@/lib/gameState";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import { getPersonalBalance, getHomeCurrency } from "@/lib/currency/characterFunds";
import { campaignLocalRate, getCampaignCurrency } from "@/lib/campaigns/campaignCurrency";
import { checkActionAchievements, checkFundsAchievements } from "@/lib/achievements/triggers";
import { recordAuditBulk } from "@/lib/audit/recordAudit";
import type { ActionAuditInput } from "@/lib/db/types/actionAuditLog";
import { resolveCampaignPriceLevel } from "@/lib/campaigns/rules/priceLevel";
import { fundPoliticalMediaOrder } from "@/lib/politicalMedia/journal";
import { applySlantToAdvertise, loadStateSlant, type StateSlant } from "@/lib/mediaEditorial/slant";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { actionLogsCollection } from "@/lib/db/repositories/actionLogs";
import type { Document } from "mongodb";
import { logger } from "@/lib/observability/logger";

function clampAddExpression(fieldPath: string, delta: number, min: number, max: number) {
  return {
    $min: [
      max,
      {
        $max: [min, { $add: [{ $ifNull: [`$${fieldPath}`, 0] }, delta] }],
      },
    ],
  };
}

function composeClampAddExpression(fieldPath: string, deltas: number[], min: number, max: number) {
  if (deltas.length === 0) return null;
  if (deltas.length === 1) return clampAddExpression(fieldPath, deltas[0]!, min, max);
  const allNonNeg = deltas.every((d) => d >= 0);
  const allNonPos = deltas.every((d) => d <= 0);
  if (allNonNeg || allNonPos) {
    const total = deltas.reduce((sum, d) => sum + d, 0);
    return total !== 0 ? clampAddExpression(fieldPath, total, min, max) : null;
  }
  let expr: unknown = { $ifNull: [`$${fieldPath}`, 0] };
  for (const delta of deltas) {
    expr = { $min: [max, { $max: [min, { $add: [expr, delta] }] }] };
  }
  return expr;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function setExactNumberGuard(
  filter: Record<string, unknown>,
  fieldPath: string,
  value: number | null | undefined
): void {
  filter[fieldPath] = value == null || value === 0 ? { $in: [null, 0] } : value;
}

function addPricingStateGuards(
  filter: Record<string, unknown>,
  actionType: ActionType,
  character: Character
): void {
  switch (actionType) {
    case "fundraise":
      setExactNumberGuard(filter, "donorBaseLevel", character.donorBaseLevel);
      setExactNumberGuard(filter, "politicalInfluence", character.politicalInfluence);
      break;
    case "campaign":
      setExactNumberGuard(filter, "politicalInfluence", character.politicalInfluence);
      break;
    case "advertise":
      setExactNumberGuard(filter, "favorability", character.favorability);
      break;
    case "buildDonorBase":
      setExactNumberGuard(filter, "donorBaseLevel", character.donorBaseLevel);
      break;
    case "debatePrep":
      if (character.stats) {
        setExactNumberGuard(filter, "stats.debate", character.stats.debate);
      }
      break;
  }
}

type BatchAccumulator = {
  totalActionCost: number;
  runningFundsLocal: number;
  minRunningFundsLocal: number;
  runningCashLocal: number;
  minRunningCashLocal: number;
  favorabilityDeltas: number[];
  infamyDeltas: number[];
  politicalInfluenceDeltas: number[];
  donorBaseLevelDelta: number;
  debatePrepDebate: number | null;
  statXpDelta: number;
};

function createBatchAccumulator(): BatchAccumulator {
  return {
    totalActionCost: 0,
    runningFundsLocal: 0,
    minRunningFundsLocal: 0,
    runningCashLocal: 0,
    minRunningCashLocal: 0,
    favorabilityDeltas: [],
    infamyDeltas: [],
    politicalInfluenceDeltas: [],
    donorBaseLevelDelta: 0,
    debatePrepDebate: null,
    statXpDelta: 0,
  };
}

function advanceSimulatedCharacter(
  current: Character,
  actionCost: number,
  effect: {
    favorabilityChange?: number;
    infamyChange?: number;
    donorBaseLevelChange?: number;
    cashOnHandChange?: number;
    politicalInfluenceChange?: number;
  },
  fundsChangeLocal: number,
  debatePrepDebate: number | null,
  forexEnabled: boolean,
  homeCurrency: CurrencyCode
): Character {
  const next: Character = {
    ...current,
    actions: (current.actions ?? 0) - actionCost,
  };
  if (fundsChangeLocal !== 0 || effect.cashOnHandChange) {
    if (forexEnabled) {
      const nextBalances = {
        ...current.currencyBalances,
        personal: { ...current.currencyBalances?.personal },
      };
      if (fundsChangeLocal !== 0) {
        nextBalances.campaign = (current.currencyBalances?.campaign ?? 0) + fundsChangeLocal;
      }
      if (effect.cashOnHandChange) {
        nextBalances.personal[homeCurrency] =
          (current.currencyBalances?.personal?.[homeCurrency] ?? 0) + effect.cashOnHandChange;
      }
      next.currencyBalances = nextBalances as Character["currencyBalances"];
    } else {
      if (fundsChangeLocal !== 0) {
        next.funds = (current.funds ?? 0) + fundsChangeLocal;
      }
      if (effect.cashOnHandChange) {
        next.cashOnHand = (current.cashOnHand ?? 0) + effect.cashOnHandChange;
      }
    }
  }
  if (effect.favorabilityChange) {
    next.favorability = clampNumber(
      (current.favorability ?? 0) + effect.favorabilityChange,
      0,
      100
    );
  }
  if (effect.infamyChange) {
    next.infamy = clampNumber((current.infamy ?? 0) + effect.infamyChange, 0, 100);
  }
  if (effect.donorBaseLevelChange) {
    next.donorBaseLevel = (current.donorBaseLevel ?? 0) + effect.donorBaseLevelChange;
  }
  if (effect.politicalInfluenceChange) {
    next.politicalInfluence = clampNumber(
      (current.politicalInfluence ?? 0) + effect.politicalInfluenceChange,
      0,
      100
    );
  }
  if (debatePrepDebate != null && current.stats) {
    next.stats = { ...current.stats, debate: debatePrepDebate };
  }
  return next;
}

/**
 * Who is driving the action. For the player path, `userId` is set and the core
 * writes an `actionLogs` entry + runs achievement triggers. For autonomous
 * (NPP) callers, pass `userId: null` to skip all player-only bookkeeping.
 */
export interface ActionExecutionActor {
  userId: ObjectId | null;
  username?: string;
}

export interface ExecuteCharacterActionParams {
  /** The resolved actor document used for the first iteration. */
  character: Character;
  /**
   * Filter the route used to resolve the character before this call. Kept in the
   * interface because every caller already builds it; batch iterations now reuse
   * the document the previous atomic update returned instead of re-reading
   * through this filter.
   */
  characterQuery: Filter<Character>;
  actionType: ActionType;
  targetState?: string | null;
  convertAmount?: number | null;
  count?: number;
  actor: ActionExecutionActor;
  /** RNG for the debatePrep roll. Defaults to Math.random; injectable for sims. */
  rng?: () => number;
}

export type ExecuteCharacterActionResult =
  | { ok: true; updatedCharacter: Character; message: string }
  | { ok: false; error: string; status: number; code?: string };

/**
 * Execute a political action (optionally batched) against a character and apply
 * its effects. Mirrors the historical route loop exactly; see file header.
 */
type ActionTiming = {
  dbReadMs: number;
  dbUpdateMs: number;
  actionLogMs: number;
  completedCount: number;
};

export async function executeCharacterAction(
  db: Db,
  params: ExecuteCharacterActionParams
): Promise<ExecuteCharacterActionResult> {
  const startedAt = Date.now();
  const timing: ActionTiming = { dbReadMs: 0, dbUpdateMs: 0, actionLogMs: 0, completedCount: 0 };
  let result: ExecuteCharacterActionResult | undefined;
  try {
    result = await executeCharacterActionImpl(db, params, timing);
    return result;
  } finally {
    logger.info("action-core-timing", "Character action timing", {
      actionType: params.actionType,
      requestedCount: params.count ?? 1,
      completedCount: timing.completedCount,
      durationMs: Date.now() - startedAt,
      dbReadMs: timing.dbReadMs,
      dbUpdateMs: timing.dbUpdateMs,
      actionLogMs: timing.actionLogMs,
      result: result ? (result.ok ? "success" : "rejected") : "error",
    });
  }
}

async function executeCharacterActionImpl(
  db: Db,
  params: ExecuteCharacterActionParams,
  timing: ActionTiming
): Promise<ExecuteCharacterActionResult> {
  const {
    character,
    actionType,
    targetState,
    convertAmount,
    count = 1,
    actor,
    rng = Math.random,
  } = params;

  const action = ACTIONS[actionType];
  if (!action)
    return { ok: false, error: "Invalid action type", status: 400, code: "invalid_action_type" };

  const forexEnabled = await isForexEnabled();
  let dbStartedAt = Date.now();
  const gameState = await getGameState();
  timing.dbReadMs += Date.now() - dbStartedAt;
  dbStartedAt = Date.now();
  const gameConfig = await gameConfigCollection(db).findOne(
    { _id: "default" },
    {
      projection: {
        campaignEraPriceLevelEnabled: 1,
        politicalMediaMarketEnabled: 1,
        mediaEditorialEnabled: 1,
      },
    }
  );
  timing.dbReadMs += Date.now() - dbStartedAt;
  const priceLevel = resolveCampaignPriceLevel(
    gameConfig?.campaignEraPriceLevelEnabled,
    gameState?.preset
  );
  // TODO: Rework corporation-backed political advertising before re-enabling this path.
  // Advertisements intentionally apply immediately for now and do not create media orders.
  const politicalMediaMarketEnabled: boolean = false;

  // Block player actions while the game is paused/stopped. `isActive` is false only
  // on admin stop, auto-drift pause, or a pre-start world (turnSystem.ts) — it is not
  // toggled during normal per-turn processing, so this does not block live play.
  // Without it, money-generating actions (fundraise/campaign/advertise) stayed fully
  // executable during a pause, letting a player mint an unbounded campaign war-chest
  // with no turns, competition, or other money flows running.
  if (gameState && gameState.isActive === false) {
    return { ok: false, error: "The game is currently paused.", status: 409, code: "game_paused" };
  }

  dbStartedAt = Date.now();
  const campaignRates = await loadCampaignCurrencyRates(db);
  timing.dbReadMs += Date.now() - dbStartedAt;
  const homeCurrency = getHomeCurrency(character, gameState?.preset);
  // Campaign funds are DECOUPLED from live forex: costs/effects convert anchor →
  // local at the frozen world-seeded currency basis (US ×1.0), never the live
  // exchangeRates. Every use of this rate below is a campaign-fund conversion;
  // personal cash (cashOnHandChange) is applied in local directly.
  const campaignRate = forexEnabled
    ? campaignLocalRate(character.countryId ?? "US", campaignRates, gameState?.preset)
    : 1;
  // Render action result messages in the player's LOCAL home currency (campaign
  // funds are stored in local; never surface anchor/₳). effect.fundsChange is
  // anchor, so this formatter handles the anchor→local conversion.
  const fundsFormatter = makeFundsFormatter(homeCurrency, campaignRate, forexEnabled);

  const needsHomeState =
    !action.requiresState &&
    (actionType === "campaign" || actionType === "advertise" || actionType === "buildDonorBase");
  // GDP-scaled costs measure the home region against the live national figure.
  const nationalGdpPerCapita = needsHomeState
    ? await loadNationalGdpPerCapita(db, character.countryId ?? "US")
    : undefined;

  const stateId = action.requiresState ? targetState : needsHomeState ? character.homeState : null;

  let state: State | null = null;
  if (stateId) {
    dbStartedAt = Date.now();
    state = await statesCollection(db).findOne({ _id: stateId, countryId: character.countryId });
    timing.dbReadMs += Date.now() - dbStartedAt;
    if (action.requiresState && !state) {
      return { ok: false, error: "Invalid state", status: 400, code: "invalid_state" };
    }
  }

  let lastMessage = "";
  let updatedCharacter: Character | null = null;
  // One audit envelope per executed iteration (batch/convert can run count>1,
  // e.g. ×5/×10 — mirrors the existing `actionLogs` batch-write shape, N rows
  // ~15ms apart). Collected here and flushed with a single `recordAuditBulk`
  // call after the loop rather than per-iteration.
  const auditEntries: ActionAuditInput[] = [];
  // Logs and character writes are batched per request to avoid N+1 DB calls.
  const pendingActionLogs: Omit<ActionLog, "_id">[] = [];
  const batchCommit = count > 1 && !(politicalMediaMarketEnabled && actionType === "advertise");
  const batch = batchCommit ? createBatchAccumulator() : null;
  let stateSlantLoaded = false;
  let stateSlant: StateSlant | null = null;

  let completed = 0;
  let stoppedReason: string | null = null;

  for (let i = 0; i < count; i++) {
    // Reuse the document the previous iteration's atomic update returned: it is
    // already the post-action state, so re-reading it only buys a remote round
    // trip. The update filter below still guards the AP and funds checks
    // atomically against another request landing mid-batch.
    const current = i === 0 ? character : updatedCharacter;

    if (!current) {
      if (completed > 0) {
        stoppedReason = "Character not found";
        break;
      }
      return { ok: false, error: "Character not found", status: 404, code: "character_not_found" };
    }

    const actionCost = getActionPointCost(current, actionType);

    const validation = canPerformAction(current, actionType, state || undefined, {
      forexEnabled,
      homeFxRate: campaignRate,
      preset: gameState?.preset,
      priceLevel,
      nationalGdpPerCapita,
    });
    if (!validation.canPerform) {
      if (completed > 0) {
        stoppedReason = validation.reason ?? "Action not allowed";
        break;
      }
      return {
        ok: false,
        error: validation.reason ?? "Action not allowed",
        status: 400,
        code: validation.code ?? "action_not_allowed",
      };
    }

    if (actionType === "convertCash") {
      // Check against home-currency liquid — same bucket the deduct targets.
      // Old check summed savings into "cash on hand" and let savings-heavy
      // players pass, then sent liquid balance negative on deduct.
      const homeCcy = getHomeCurrency(current, gameState?.preset);
      const cash = getPersonalBalance(current, homeCcy, forexEnabled);
      if (!convertAmount || convertAmount <= 0) {
        return {
          ok: false,
          error: "You must specify an amount to convert.",
          status: 400,
          code: "convert_amount_missing",
        };
      }
      if (convertAmount > cash) {
        const error = `Amount exceeds liquid ${homeCcy} cash on hand. Available: ${cash.toLocaleString()}. Withdraw savings first if needed.`;
        if (completed > 0) {
          stoppedReason = error;
          break;
        }
        return { ok: false, error, status: 400, code: "convert_exceeds_cash" };
      }
    }

    // Debate Prep requires an allocated stat block (Debate lives in stats).
    // Single source of truth: the same rules quote canPerformAction above
    // validates through, so the gate and the validation reject with the same
    // reason.
    if (actionType === "debatePrep") {
      const quote = quoteDebatePrepAction({
        debate: current.stats?.debate,
        hasStats: !!current.stats,
      });
      if (!quote.ok) {
        if (completed > 0) {
          stoppedReason = quote.error;
          break;
        }
        return { ok: false, error: quote.error, status: 400, code: "quote_rejected" };
      }
    }

    let effect;
    let debatePrepDebate: number | null = null;
    if (actionType === "debatePrep" && current.stats) {
      const roll = rollDebatePrep(rng, current.stats.debate);
      if (roll.success) debatePrepDebate = roll.debate;
      effect = {
        message: roll.success
          ? "Breakthrough in the briefing room — your Debate skill improved (+1)."
          : "You studied hard, but no breakthrough this time.",
      };
    } else if (actionType === "convertCash" && convertAmount) {
      // `convertAmount` arrives in the player's LOCAL home currency. The
      // route applies `cashOnHandChange` directly to a LOCAL field (no FX
      // conversion in the pipeline), so the debit side stays LOCAL. The
      // `fundsChange` slot, however, is downstream-multiplied by
      // `campaignRate` (see `fundsChangeLocal` below), so we pre-divide here
      // to keep it expressed in anchor units — `fundsChange × rate` then
      // round-trips back to the intended LOCAL credit.
      // Single source of truth: the shared quote owns the rate and infamy,
      // so the credited conversion can never drift from the debited one. A
      // non-quotable amount rejects with the typed quote reason.
      const quote = quoteConvertCashAction({ amount: convertAmount });
      if (!quote.ok) {
        if (completed > 0) {
          stoppedReason = quote.error;
          break;
        }
        return { ok: false, error: quote.error, status: 400, code: "quote_rejected" };
      }
      const convertedLocal = quote.convertedLocal;
      const fundsChangeAnchor =
        forexEnabled && campaignRate > 0 ? convertedLocal / campaignRate : convertedLocal;
      const infamy = quote.infamy;
      // `convertAmount`/`convertedLocal` are already in LOCAL home currency.
      effect = {
        cashOnHandChange: -convertAmount,
        fundsChange: fundsChangeAnchor,
        infamyChange: infamy,
        message: `Donated ${formatLocalFunds(convertAmount, homeCurrency)} personal funds. ${formatLocalFunds(convertedLocal, homeCurrency)} added to campaign coffers. +${infamy} Infamy.`,
      };
    } else {
      effect = action.effect(current, state || undefined, {
        formatFunds: fundsFormatter,
        // GDP-baseline era for cost math: the world's reset preset, so
        // historical worlds price in their own denomination.
        preset: gameState?.preset,
        priceLevel,
        nationalGdpPerCapita,
      });
    }

    // ROTDM: media ownership prices political advertising. Local newsrooms
    // that lean close to the advertiser's own positions make ads cheaper.
    if (
      actionType === "advertise" &&
      state &&
      gameConfig?.mediaEditorialEnabled === true &&
      (effect.fundsChange ?? 0) < 0
    ) {
      if (!stateSlantLoaded) {
        stateSlant = await loadStateSlant(db, state._id);
        stateSlantLoaded = true;
      }
      const slanted = applySlantToAdvertise(
        effect.fundsChange ?? 0,
        effect.favorabilityChange ?? 0,
        current.policies,
        stateSlant
      );
      if (slanted) {
        effect = {
          ...effect,
          fundsChange: -slanted.cost,
          favorabilityChange: slanted.favorabilityGain,
          message: `Spent ${fundsFormatter(slanted.cost)} on ads, ${slanted.cutPct}% less, and gained ${slanted.favorabilityGain} favorability points, because newsrooms in ${state.name} lean close to your positions.`,
        };
      }
    }

    const actionFundsChange = effect.fundsChange ?? 0;
    const actionFavorabilityChange = effect.favorabilityChange ?? 0;
    let politicalMediaOrderId: string | undefined;
    if (
      actionType === "advertise" &&
      politicalMediaMarketEnabled &&
      state &&
      actionFundsChange < 0 &&
      actionFavorabilityChange > 0
    ) {
      politicalMediaOrderId = randomUUID();
      const payerLocalPerAnchor = forexEnabled ? campaignRate : 1;
      const payerCurrencyCode = forexEnabled
        ? getCampaignCurrency(current.countryId ?? "US", gameState?.preset)
        : homeCurrency;
      const funding = await fundPoliticalMediaOrder(db, {
        orderId: politicalMediaOrderId,
        source: "advertise",
        createdTurn: gameState?.currentTurn ?? 0,
        countryId: current.countryId ?? "US",
        targetStateId: state._id,
        payer: {
          collection: "characters",
          documentId: current._id,
          path: forexEnabled ? "currencyBalances.campaign" : "funds",
          currencyCode: payerCurrencyCode,
          localPerAnchor: payerLocalPerAnchor,
          amountLocal: Math.abs(actionFundsChange) * payerLocalPerAnchor,
          currentActions: current.actions ?? 0,
          actionCost,
        },
        details: {
          effect: {
            kind: "favorability",
            targetCollection: "characters",
            targetDocumentId: current._id.toString(),
            targetDocumentIdIsObjectId: current._id instanceof ObjectId,
            amount: actionFavorabilityChange,
          },
          actionType,
          characterId: current._id.toString(),
        },
      });
      if (funding.status !== "applied") {
        return {
          ok: false,
          error: "Your advertising funds or action points changed before the order was funded.",
          status: 409,
          code: "resources_changed",
        };
      }
      effect = {
        ...effect,
        fundsChange: 0,
        favorabilityChange: undefined,
        message: "Advertising order funded. Favorability changes after media delivery.",
      };
    }
    const effectiveActionCost = politicalMediaOrderId ? 0 : actionCost;

    // effect.fundsChange and effect.cashOnHandChange are in ANCHOR units.
    // Convert to LOCAL at the boundary so the filter + pipeline both
    // operate on the canonical home-currency fields.
    const campaignFundsField = forexEnabled ? "currencyBalances.campaign" : "funds";
    const personalCashField = forexEnabled
      ? `currencyBalances.personal.${homeCurrency}`
      : "cashOnHand";
    const fundsChangeLocal = effect.fundsChange
      ? forexEnabled
        ? effect.fundsChange * campaignRate
        : effect.fundsChange
      : 0;
    if (batch) {
      batch.totalActionCost += effectiveActionCost;
      if (fundsChangeLocal !== 0) {
        batch.runningFundsLocal += fundsChangeLocal;
        batch.minRunningFundsLocal = Math.min(batch.minRunningFundsLocal, batch.runningFundsLocal);
      }
      if (effect.cashOnHandChange) {
        batch.runningCashLocal += effect.cashOnHandChange;
        batch.minRunningCashLocal = Math.min(batch.minRunningCashLocal, batch.runningCashLocal);
      }
      if (effect.favorabilityChange) batch.favorabilityDeltas.push(effect.favorabilityChange);
      if (effect.infamyChange) batch.infamyDeltas.push(effect.infamyChange);
      if (effect.donorBaseLevelChange) batch.donorBaseLevelDelta += effect.donorBaseLevelChange;
      if (effect.politicalInfluenceChange) {
        batch.politicalInfluenceDeltas.push(effect.politicalInfluenceChange);
      }
      if (debatePrepDebate != null) batch.debatePrepDebate = debatePrepDebate;
      if (current.stats && actionType !== "debatePrep") {
        batch.statXpDelta += USE_GROWTH_INCREMENT;
      }
      completed += 1;
      updatedCharacter = advanceSimulatedCharacter(
        current,
        effectiveActionCost,
        effect,
        fundsChangeLocal,
        debatePrepDebate,
        forexEnabled,
        homeCurrency
      );
      lastMessage = effect.message;
    } else {
      const updateFilter: Record<string, unknown> = {
        _id: current._id,
        actions: { $gte: effectiveActionCost },
      };
      if (fundsChangeLocal < 0) {
        updateFilter[campaignFundsField] = { $gte: Math.abs(fundsChangeLocal) };
      }
      if ((effect.cashOnHandChange ?? 0) < 0) {
        updateFilter[personalCashField] = { $gte: Math.abs(effect.cashOnHandChange ?? 0) };
      }

      const pipelineSet: Record<string, unknown> = {
        actions: { $subtract: ["$actions", effectiveActionCost] },
        updatedAt: new Date(),
      };
      if (fundsChangeLocal !== 0) {
        pipelineSet[campaignFundsField] = {
          $add: [{ $ifNull: [`$${campaignFundsField}`, 0] }, fundsChangeLocal],
        };
      }
      if (effect.favorabilityChange) {
        pipelineSet.favorability = clampAddExpression(
          "favorability",
          effect.favorabilityChange,
          0,
          100
        );
      }
      if (effect.infamyChange) {
        pipelineSet.infamy = clampAddExpression("infamy", effect.infamyChange, 0, 100);
      }
      if (effect.donorBaseLevelChange) {
        pipelineSet.donorBaseLevel = {
          $add: [{ $ifNull: ["$donorBaseLevel", 0] }, effect.donorBaseLevelChange],
        };
      }
      if (effect.cashOnHandChange) {
        pipelineSet[personalCashField] = {
          $add: [{ $ifNull: [`$${personalCashField}`, 0] }, effect.cashOnHandChange],
        };
      }
      if (effect.politicalInfluenceChange) {
        pipelineSet.politicalInfluence = clampAddExpression(
          "politicalInfluence",
          effect.politicalInfluenceChange,
          0,
          100
        );
      }
      if (debatePrepDebate != null) {
        pipelineSet["stats.debate"] = debatePrepDebate;
      }
      if (current.stats && actionType !== "debatePrep") {
        const growthStat = USE_GROWTH_STAT_BY_ACTION[actionType];
        if (growthStat) {
          pipelineSet[`statXp.${growthStat}`] = {
            $add: [{ $ifNull: [`$statXp.${growthStat}`, 0] }, USE_GROWTH_INCREMENT],
          };
        }
        pipelineSet["statXp.energy"] = {
          $add: [{ $ifNull: ["$statXp.energy", 0] }, USE_GROWTH_INCREMENT],
        };
      }

      dbStartedAt = Date.now();
      const updated = await charactersCollection(db).findOneAndUpdate(
        updateFilter,
        [{ $set: pipelineSet }],
        { returnDocument: "after" }
      );
      timing.dbUpdateMs += Date.now() - dbStartedAt;
      if (!updated) {
        const error =
          "Your available resources changed before the action completed. Please try again.";
        if (completed > 0) {
          stoppedReason = error;
          break;
        }
        return { ok: false, error, status: 409, code: "resources_changed" };
      }

      completed += 1;
      timing.completedCount = completed;
      updatedCharacter = updated ?? null;
      lastMessage = effect.message;
    }

    // Player-only bookkeeping: action log + achievement triggers. Autonomous
    // (NPP) callers pass userId:null and handle their own logging.
    if (actor.userId) {
      const actionLog: Omit<ActionLog, "_id"> = {
        characterId: current._id,
        userId: actor.userId,
        actionType,
        targetState: targetState || undefined,
        actionCost: actionCost,
        result: {
          success: true,
          fundsChange: actionFundsChange,
          politicalInfluenceChange: effect.politicalInfluenceChange,
          favorabilityChange: politicalMediaOrderId ? 0 : actionFavorabilityChange,
          infamyChange: effect.infamyChange,
          donorBaseLevelChange: effect.donorBaseLevelChange,
          cashOnHandChange: effect.cashOnHandChange,
          message: effect.message,
          politicalMediaOrderId,
        },
        turn: gameState?.currentTurn || 0,
        createdAt: new Date(),
        characterName: current.name,
        username: actor.username,
        countryId: current.countryId,
      };

      // Achievement triggers move to one check after the loop: they read
      // cumulative counts, so checking per iteration repeated the same
      // actionLogs scans and award lookups for every action in a batch.
      const userOid = actor.userId;
      pendingActionLogs.push(actionLog);
      auditEntries.push({
        source: "api",
        action: `character.${actionType}`,
        category: "character",
        actor: { kind: "player", userId: userOid, characterId: current._id, name: actor.username },
        subject: { type: "character", id: current._id, name: current.name },
        anchorAmount: actionFundsChange || undefined,
        refs: {},
        outcome: "ok",
        meta: {
          targetState: targetState || undefined,
          actionCost,
          politicalInfluenceChange: effect.politicalInfluenceChange,
          favorabilityChange: politicalMediaOrderId ? 0 : actionFavorabilityChange,
          infamyChange: effect.infamyChange,
          donorBaseLevelChange: effect.donorBaseLevelChange,
          cashOnHandChange: effect.cashOnHandChange,
          politicalMediaOrderId,
        },
      });
    }
  }

  if (batch && completed > 0) {
    const campaignFundsField = forexEnabled ? "currencyBalances.campaign" : "funds";
    const personalCashField = forexEnabled
      ? `currencyBalances.personal.${homeCurrency}`
      : "cashOnHand";
    const updateFilter: Record<string, unknown> = {
      _id: character._id,
      actions: { $gte: batch.totalActionCost },
    };
    if (batch.minRunningFundsLocal < 0) {
      updateFilter[campaignFundsField] = { $gte: Math.abs(batch.minRunningFundsLocal) };
    }
    if (batch.minRunningCashLocal < 0) {
      updateFilter[personalCashField] = { $gte: Math.abs(batch.minRunningCashLocal) };
    }
    if (completed > 1) {
      addPricingStateGuards(updateFilter, actionType, character);
    }

    const pipelineSet: Record<string, unknown> = {
      actions: { $subtract: ["$actions", batch.totalActionCost] },
      updatedAt: new Date(),
    };
    if (batch.runningFundsLocal !== 0) {
      pipelineSet[campaignFundsField] = {
        $add: [{ $ifNull: [`$${campaignFundsField}`, 0] }, batch.runningFundsLocal],
      };
    }
    const favorabilityExpr = composeClampAddExpression(
      "favorability",
      batch.favorabilityDeltas,
      0,
      100
    );
    if (favorabilityExpr) pipelineSet.favorability = favorabilityExpr;
    const infamyExpr = composeClampAddExpression("infamy", batch.infamyDeltas, 0, 100);
    if (infamyExpr) pipelineSet.infamy = infamyExpr;
    if (batch.donorBaseLevelDelta !== 0) {
      pipelineSet.donorBaseLevel = {
        $add: [{ $ifNull: ["$donorBaseLevel", 0] }, batch.donorBaseLevelDelta],
      };
    }
    if (batch.runningCashLocal !== 0) {
      pipelineSet[personalCashField] = {
        $add: [{ $ifNull: [`$${personalCashField}`, 0] }, batch.runningCashLocal],
      };
    }
    const piExpr = composeClampAddExpression(
      "politicalInfluence",
      batch.politicalInfluenceDeltas,
      0,
      100
    );
    if (piExpr) pipelineSet.politicalInfluence = piExpr;
    if (batch.debatePrepDebate != null) {
      pipelineSet["stats.debate"] = batch.debatePrepDebate;
    }
    if (batch.statXpDelta !== 0) {
      const growthStat = USE_GROWTH_STAT_BY_ACTION[actionType];
      if (growthStat) {
        pipelineSet[`statXp.${growthStat}`] = {
          $add: [{ $ifNull: [`$statXp.${growthStat}`, 0] }, batch.statXpDelta],
        };
      }
      pipelineSet["statXp.energy"] = {
        $add: [{ $ifNull: ["$statXp.energy", 0] }, batch.statXpDelta],
      };
    }

    dbStartedAt = Date.now();
    const updated = await charactersCollection(db).findOneAndUpdate(
      updateFilter,
      [{ $set: pipelineSet }],
      { returnDocument: "after" }
    );
    timing.dbUpdateMs += Date.now() - dbStartedAt;
    if (!updated) {
      return {
        ok: false,
        error: "Your available resources changed before the action completed. Please try again.",
        status: 409,
        code: "resources_changed",
      };
    }
    timing.completedCount = completed;
    updatedCharacter = updated;
  }

  // One actionLogs insert per request. `insertedIds` comes back in statement
  // order, so each audit envelope still points at the log row for its own
  // iteration. Written before the achievement pass, which counts cumulative
  // actionLogs rows.
  if (pendingActionLogs.length > 0) {
    dbStartedAt = Date.now();
    const insertedLogs = await actionLogsCollection<Document>(db).insertMany(pendingActionLogs);
    timing.actionLogMs += Date.now() - dbStartedAt;
    for (let i = 0; i < auditEntries.length; i++) {
      const actionLogId = insertedLogs.insertedIds[i];
      if (actionLogId) auditEntries[i]!.refs = { actionLogId };
    }
  }

  // One achievement pass per request, on the committed final state. An empty
  // batch (every iteration refused) has nothing new to award, and a partial
  // batch still counts the iterations it did commit.
  if (completed > 0 && actor.userId && updatedCharacter) {
    const finalBalanceLocal =
      updatedCharacter.currencyBalances?.campaign ?? updatedCharacter.funds ?? 0;
    const finalBalanceAnchor = forexEnabled ? finalBalanceLocal / campaignRate : finalBalanceLocal;
    dbStartedAt = Date.now();
    await Promise.all([
      checkActionAchievements(
        actor.userId,
        updatedCharacter._id,
        actionType,
        gameState?.currentTurn
      ).catch((e) => logger.error("executeAction", "Action achievement check failed", e)),
      checkFundsAchievements(actor.userId, updatedCharacter._id, finalBalanceAnchor).catch((e) =>
        logger.error("executeAction", "Funds achievement check failed", e)
      ),
    ]);
    timing.actionLogMs += Date.now() - dbStartedAt;
  }

  if (auditEntries.length > 0) recordAuditBulk(auditEntries);

  if (!updatedCharacter) {
    // count < 1 guard — should not happen (route validates count >= 1).
    return { ok: false, error: "No action was executed.", status: 400, code: "nothing_executed" };
  }

  let message = buildBatchResultMessage(
    completed,
    character,
    updatedCharacter,
    lastMessage,
    homeCurrency
  );
  if (stoppedReason) {
    const reason = /[.!?]$/.test(stoppedReason) ? stoppedReason : `${stoppedReason}.`;
    message = `Stopped after ${completed} of ${count}: ${reason} ${message}`;
  }

  return { ok: true, updatedCharacter, message };
}
