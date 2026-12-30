import type { GovernmentApproval } from "@/lib/db/types/governmentApproval";
import { ensureGovernmentApproval } from "@/lib/approval/ensureGovernmentApproval";
import type { AnyBulkWriteOperation } from "mongodb";
import { approvalDeltaUpdate } from "@/lib/approval/rules/adjustment";
import { loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";
import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import {
  COUNTRY_CURRENCY_MAP,
  getSeedCurrencyCode,
  type CurrencyCode,
} from "@/lib/constants/currencies";
import type { Character } from "@/lib/db/types/character";

import type { EventEffect } from "@/lib/db/types/events";

import type { SentimentPulse } from "@/lib/db/types/sentimentPulse";
import { anchorToLocal, campaignAnchorToLocal } from "@/lib/campaigns/campaignCurrency";
import {
  buildPersonalBalanceInc,
  getHomeCurrency,
  loadCharacterFxRate,
} from "@/lib/currency/characterFunds";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { creditTreasury, spendFromTreasury } from "@/lib/budget/treasurySpend";
import { emitTx } from "@/lib/financialTxLog/emit";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import { loadTreasuryCashContext } from "@/lib/nationalization/treasuryLedger";
import { cashDebitLegTarget } from "@/lib/resetFinance/treasuryTarget";
import {
  resumeSettlement,
  settleTransition,
  type SettlementResult,
} from "@/lib/banking/settlementJournal";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import {
  writeSectorDemandModifier,
  writeSectorOutputDemandModifier,
  writePresidentialHealthRelief,
  writeWarEmergencyMitigation,
} from "./countryModifiers";
import { applyCivilLibertiesDelta } from "@/lib/politicalMetrics/civilLiberties";
import type { EventResolveContext } from "./types";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import type { Document } from "mongodb";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { sentimentPulsesCollection } from "@/lib/db/repositories/sentimentPulses";

function isCompletedSettlement(result: SettlementResult): boolean {
  return result.status === "applied" || (result.status === "replayed" && !result.error);
}

function stableEventEffectId(instanceId: ObjectId, effectIndex: number): ObjectId {
  return new ObjectId(
    createHash("sha256")
      .update(`${instanceId.toHexString()}:effect:${effectIndex}`)
      .digest("hex")
      .slice(0, 24)
  );
}

function isValuedQuoteConflict(result: SettlementResult): boolean {
  return (
    result.status === "rejected" &&
    result.error?.includes("already owns a different valued settlement quote") === true
  );
}

function parseFundedEventQuote(
  receipt: { event?: { meta?: Record<string, unknown> } },
  receiptKey: string
): { amountLocal: number; currencyCode: string; turn: number } {
  const meta = receipt.event?.meta ?? {};
  const amountLocal = Number(meta.amountLocal);
  const currencyCode = meta.currencyCode;
  const turn = Number(meta.turn);
  if (
    !Number.isFinite(amountLocal) ||
    typeof currencyCode !== "string" ||
    !Number.isInteger(turn)
  ) {
    throw new Error(`Funded Treasury event receipt ${receiptKey} has no frozen cash quote`);
  }
  return { amountLocal, currencyCode, turn };
}

async function resumeFrozenFundedEvent(
  db: Db,
  receiptKey: string
): Promise<{ amountLocal: number; currencyCode: string; turn: number }> {
  const resumed = await resumeSettlement(db, receiptKey);
  if (!isCompletedSettlement(resumed)) {
    throw new Error(resumed.error ?? `Funded Treasury event receipt ${receiptKey} is incomplete`);
  }
  const receipt = await bankMoneyMovesCollection<{
    _id: string;
    event?: { meta?: Record<string, unknown> };
  }>(db).findOne({ _id: receiptKey }, { projection: { _id: 1, event: 1 } });
  if (!receipt)
    throw new Error(`Funded Treasury event receipt ${receiptKey} disappeared during recovery`);
  return parseFundedEventQuote(receipt, receiptKey);
}

function clampStat(value: number): number {
  return Math.max(0, Math.min(100, value));
}

async function loadCharacter(ctx: EventResolveContext): Promise<Character | null> {
  return charactersCollection(ctx.db).findOne({ _id: ctx.instance.scopeId });
}

/**
 * Country-scope declarative effects (World Events v1 Phase 0). `instance.payload.countryId`
 * carries the real string CountryId — `scopeId` is a hashed lookup key, not usable
 * for federalBudget/governmentApprovals/countryModifiers writes (see countryScopeId.ts).
 */
async function applyCountryEffects(
  ctx: EventResolveContext,
  effects: EventEffect[]
): Promise<void> {
  const countryId = ctx.instance.payload.countryId as CountryId | undefined;
  if (!countryId) {
    throw new Error(
      `applyDeclarativeEffects: country-scope instance ${ctx.instance._id.toHexString()} is missing payload.countryId`
    );
  }

  const approvalOps: AnyBulkWriteOperation<GovernmentApproval>[] = [];
  for (const [effectIndex, effect] of effects.entries()) {
    const effectKey = `${ctx.instance._id.toHexString()}:${effectIndex}`;
    switch (effect.type) {
      case "treasuryDelta": {
        if (effect.deltaAnchor === 0) break;
        if (ctx.treasuryCashLedgerEnabled) {
          const receiptKey = `world-event-treasury:${ctx.instance._id.toHexString()}:${effectIndex}`;
          await applyCountryTreasuryDelta(
            ctx.db,
            countryId,
            ctx.currentTurn,
            effect.deltaAnchor,
            { kind: ctx.instance.kind, instanceId: ctx.instance._id.toHexString() },
            ctx.preset,
            true,
            receiptKey
          );
          break;
        }
        // Anchor ₳ is treated 1:1 with local currency here (matches the rest of
        // the substrate's `personalWealth` handling when forex is off; country
        // treasuries are already local-currency-denominated documents).
        const amountLocal = effect.deltaAnchor;
        if (amountLocal > 0) {
          await creditTreasury(ctx.db, countryId, amountLocal);
        } else {
          await spendFromTreasury(ctx.db, countryId, -amountLocal);
        }
        // Ledger conservation is non-negotiable (plan §7): every treasuryDelta
        // writes financialTxLog with a dedicated tx type so the shadow ledger
        // (when ledgerShadow is on) derives a balanced entry against a system
        // mint/sink bucket — see deriveFromTx.ts.
        await emitTx(ctx.db, {
          type: "world_event_payout",
          turn: ctx.currentTurn,
          createdAt: new Date(),
          subjectType: "government",
          countryId,
          subjectName: countryId,
          amount: amountLocal,
          currencyCode: getSeedCurrencyCode(countryId, ctx.preset ?? ""),
          counterpartyType: "system",
          meta: { kind: ctx.instance.kind, instanceId: ctx.instance._id.toHexString() },
        });
        break;
      }
      case "approvalDelta": {
        if (effect.delta === 0) break;
        approvalOps.push({
          updateOne: {
            filter: {
              _id: countryId,
              ...(ctx.treasuryCashLedgerEnabled ? { appliedEventEffects: { $ne: effectKey } } : {}),
            },
            update: approvalDeltaUpdate(
              effect.delta,
              ctx.treasuryCashLedgerEnabled
                ? {
                    appliedEventEffects: {
                      $setUnion: [{ $ifNull: ["$appliedEventEffects", []] }, [effectKey]],
                    },
                  }
                : {}
            ),
          },
        });
        break;
      }
      case "sectorDemandModifier": {
        await writeSectorDemandModifier(ctx.db, {
          countryId,
          sectorType: effect.sectorType,
          pct: effect.pct,
          durationTurns: effect.durationTurns,
          appliedAtTurn: ctx.currentTurn,
          sourceInstanceId: ctx.instance._id,
          ...(ctx.treasuryCashLedgerEnabled
            ? { durableEffectId: stableEventEffectId(ctx.instance._id, effectIndex) }
            : {}),
        });
        break;
      }
      case "sectorOutputDemandModifier": {
        await writeSectorOutputDemandModifier(ctx.db, {
          countryId,
          sectorType: effect.sectorType,
          pct: effect.pct,
          durationTurns: effect.durationTurns,
          appliedAtTurn: ctx.currentTurn,
          sourceInstanceId: ctx.instance._id,
          ...(ctx.treasuryCashLedgerEnabled
            ? { durableEffectId: stableEventEffectId(ctx.instance._id, effectIndex) }
            : {}),
        });
        break;
      }
      case "democraticHealthDelta": {
        await applyCivilLibertiesDelta(
          ctx.db,
          countryId,
          effect.delta,
          ctx.treasuryCashLedgerEnabled ? effectKey : undefined
        );
        break;
      }
      case "presidentialHealthRelief": {
        if (effect.pct <= 0 || effect.durationTurns <= 0) break;
        const official = await electedOfficialsCollection(ctx.db).findOne(
          { countryId, officeType: "president", characterId: { $ne: null } },
          { sort: { electedAt: -1 }, projection: { party: 1, characterId: 1 } }
        );
        if (!official?.party || !official.characterId) break;
        await writePresidentialHealthRelief(ctx.db, {
          countryId,
          partyId: official.party,
          characterId: official.characterId.toString(),
          pct: effect.pct,
          durationTurns: effect.durationTurns,
          appliedAtTurn: ctx.currentTurn,
          sourceInstanceId: ctx.instance._id,
          ...(ctx.treasuryCashLedgerEnabled
            ? { durableEffectId: stableEventEffectId(ctx.instance._id, effectIndex) }
            : {}),
        });
        break;
      }
      case "warEmergencyMitigation": {
        await writeWarEmergencyMitigation(ctx.db, {
          countryId,
          pct: effect.pct,
          durationTurns: effect.durationTurns,
          appliedAtTurn: ctx.currentTurn,
          sourceInstanceId: ctx.instance._id,
          ...(ctx.treasuryCashLedgerEnabled
            ? { durableEffectId: stableEventEffectId(ctx.instance._id, effectIndex) }
            : {}),
        });
        break;
      }
      case "civilLibertiesDelta": {
        await applyCivilLibertiesDelta(
          ctx.db,
          countryId,
          effect.delta,
          ctx.treasuryCashLedgerEnabled ? effectKey : undefined
        );
        break;
      }
      case "wireOnly":
        // Pure news — no mechanical effect.
        break;
      default:
        // Character-only effect types reaching a country-scope instance is a
        // definition bug, not a runtime condition to silently swallow.
        throw new Error(
          `applyDeclarativeEffects: effect type "${effect.type}" is not valid for country scope`
        );
    }
  }
  if (approvalOps.length) {
    await ensureGovernmentApproval(ctx.db, [countryId]);
    await governmentApprovalsCollection(ctx.db).bulkWrite(approvalOps, { ordered: true });
  }
}

/**
 * World Events v1 Phase 3: standalone treasury-delta application for the
 * Olympics/worlds-fair award pass, which is a system turn-phase computation
 * (no EventInstance being resolved) rather than a handler's `applyEffects`
 * hook. Mirrors `applyCountryEffects`'s `treasuryDelta` branch exactly (same
 * creditTreasury/spendFromTreasury + financialTxLog `world_event_payout` tx
 * kind) so ledger conservation holds identically for award-time refunds and
 * host settlement as it does for bid-time escrow.
 */
export async function applyCountryTreasuryDelta(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  deltaAnchor: number,
  meta: Record<string, unknown>,
  preset?: string,
  treasuryCashLedgerEnabled = false,
  receiptKey?: string
): Promise<void> {
  if (deltaAnchor === 0) return;
  if (treasuryCashLedgerEnabled) {
    if (!receiptKey) throw new Error("Funded Treasury event cash requires a durable receipt key");
    await applyFundedCountryTreasuryDelta(
      db,
      countryId,
      currentTurn,
      deltaAnchor,
      receiptKey,
      preset
    );
    return;
  }
  const amountLocal = deltaAnchor;
  if (amountLocal > 0) {
    await creditTreasury(db, countryId, amountLocal);
  } else {
    await spendFromTreasury(db, countryId, -amountLocal);
  }
  await emitTx(db, {
    type: "world_event_payout",
    turn: currentTurn,
    createdAt: new Date(),
    subjectType: "government",
    countryId,
    subjectName: countryId,
    amount: amountLocal,
    currencyCode: getSeedCurrencyCode(countryId, preset ?? ""),
    counterpartyType: "system",
    meta,
  });
}

async function applyFundedCountryTreasuryDelta(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  deltaAnchor: number,
  receiptKey: string,
  requestedPreset?: string
): Promise<void> {
  const journals = bankMoneyMovesCollection<{
    _id: string;
    event?: { meta?: Record<string, unknown> };
  }>(db);
  const existing = await journals.findOne(
    { _id: receiptKey },
    { projection: { _id: 1, event: 1 } }
  );
  if (existing) {
    const resumed = await resumeSettlement(db, receiptKey);
    if (!isCompletedSettlement(resumed)) {
      throw new Error(resumed.error ?? `Funded Treasury event receipt ${receiptKey} is incomplete`);
    }
    const quote = parseFundedEventQuote(existing, receiptKey);
    if (quote.amountLocal < 0) {
      await emitFundedTreasurySpend(
        db,
        countryId,
        quote.turn,
        quote.amountLocal,
        quote.currencyCode,
        receiptKey
      );
    }
    return;
  }

  const context = await loadTreasuryCashContext(db, currentTurn);
  if (!context?.treasuryCashLedgerEnabled) {
    throw new Error("Funded Treasury event cash requires the enabled Treasury cash ledger");
  }
  const currencyCode =
    context.treasuryCurrencies.get(countryId) ??
    COUNTRY_CURRENCY_MAP[countryId] ??
    getSeedCurrencyCode(countryId, requestedPreset ?? context.preset);
  const localPerAnchor = treasuryAnchorValuation({
    countryId,
    currencyCode,
    preset: requestedPreset ?? context.preset,
    observedRate: context.rates.get(currencyCode),
  }).anchorRate;
  const amountLocal = Math.abs(deltaAnchor) * localPerAnchor;
  const isSpend = deltaAnchor < 0;
  const valuation = { currencyCode, localPerAnchor };
  const debitTarget = isSpend
    ? cashDebitLegTarget(context.resetTreasuryTargets, countryId, { countryId }, amountLocal)
    : undefined;
  const legs: BankingTransition["legs"] = debitTarget
    ? [
        {
          kind: "debit",
          amount: amountLocal,
          valuation,
          collection: debitTarget.collection,
          filter: debitTarget.filter,
          path: debitTarget.path,
          note: "Fund an active national event cost from actual Treasury cash",
        },
        {
          kind: "burn",
          amount: amountLocal,
          valuation,
          note: "Settle the event cost paid outside the modeled Treasury",
        },
      ]
    : [];
  const transition: BankingTransition = {
    key: receiptKey,
    kind: isSpend ? "national_event_treasury_spend" : "national_event_analytical_revenue",
    turn: currentTurn,
    currency: currencyCode as CurrencyCode,
    legs,
    projections: [
      {
        collection: "federalBudget",
        filter: { countryId },
        update: {
          $inc: { treasuryBalance: deltaAnchor * localPerAnchor },
          $set: { updatedAt: new Date() },
        },
        note: isSpend
          ? "Record the funded event cost in signed fiscal-position analytics"
          : "Record analytical event revenue without creating spendable Treasury cash",
      },
    ],
    event: {
      kind: "monetary.executed",
      command: isSpend ? "event.treasuryCashSpend" : "event.treasuryAnalyticalRevenue",
      subjectType: "government",
      subjectId: countryId,
      amount: amountLocal,
      meta: {
        countryId,
        turn: currentTurn,
        anchorAmount: deltaAnchor,
        amountLocal: isSpend ? -amountLocal : amountLocal,
        currencyCode,
        localPerAnchor,
      },
    },
  };
  const settled = await settleTransition(db, transition);
  let settledQuote: { amountLocal: number; currencyCode: string; turn: number };
  if (isCompletedSettlement(settled)) {
    if (settled.status === "replayed") {
      const receipt = await journals.findOne(
        { _id: receiptKey },
        { projection: { _id: 1, event: 1 } }
      );
      if (!receipt)
        throw new Error(`Funded Treasury event receipt ${receiptKey} is missing after replay`);
      settledQuote = parseFundedEventQuote(receipt, receiptKey);
    } else {
      settledQuote = {
        amountLocal: isSpend ? -amountLocal : amountLocal,
        currencyCode,
        turn: currentTurn,
      };
    }
  } else if (isValuedQuoteConflict(settled)) {
    settledQuote = await resumeFrozenFundedEvent(db, receiptKey);
  } else {
    throw new Error(settled.error ?? `Funded Treasury event receipt ${receiptKey} is incomplete`);
  }
  if (settledQuote.amountLocal < 0) {
    await emitFundedTreasurySpend(
      db,
      countryId,
      settledQuote.turn,
      settledQuote.amountLocal,
      settledQuote.currencyCode,
      receiptKey
    );
  }
}

async function emitFundedTreasurySpend(
  db: Db,
  countryId: CountryId,
  turn: number,
  amountLocal: number,
  currencyCode: string,
  receiptKey: string
): Promise<void> {
  const stableId = new ObjectId(
    createHash("sha256").update(`${receiptKey}:financial-tx`).digest("hex").slice(0, 24)
  );
  await emitTx(
    db,
    {
      type: "world_event_payout",
      turn,
      createdAt: new Date(),
      subjectType: "government",
      countryId,
      subjectName: countryId,
      amount: amountLocal,
      currencyCode: currencyCode as CurrencyCode,
      counterpartyType: "system",
      meta: { kind: "funded_national_event_cost", receiptKey },
    },
    undefined,
    { _id: stableId }
  );
}

/** World Events v1 Phase 3 award-pass equivalent of the `approvalDelta` effect branch. */
export async function applyCountryApprovalDelta(
  db: Parameters<typeof creditTreasury>[0],
  countryId: CountryId,
  delta: number
): Promise<void> {
  if (delta === 0) return;
  await governmentApprovalsCollection(db).updateOne({ _id: countryId }, approvalDeltaUpdate(delta));
}

export async function applyDeclarativeEffects(
  ctx: EventResolveContext,
  effects: EventEffect[]
): Promise<void> {
  if (effects.length === 0) {
    return;
  }
  if (ctx.instance.scope === "country") {
    await applyCountryEffects(ctx, effects);
    return;
  }
  if (ctx.instance.scope !== "character") {
    throw new Error(`applyDeclarativeEffects: unsupported scope "${ctx.instance.scope}"`);
  }

  const characterId = ctx.instance.scopeId;
  const character = await loadCharacter(ctx);
  if (!character) {
    throw new Error(`applyDeclarativeEffects: character ${characterId.toHexString()} not found`);
  }

  const forexEnabled = await isForexEnabled();
  const campaignRates = await loadCampaignCurrencyRates(ctx.db);
  const homeCurrency = getHomeCurrency(character, ctx.preset);
  const charUpdates: Record<string, number> = {};
  let campaignFundsDelta = 0;
  let fundedElectionId: ObjectId | null = null;
  let favorability = character.favorability ?? 50;
  let infamy = character.infamy ?? 0;
  let politicalInfluence = character.politicalInfluence ?? 0;

  const candidateSupportIds = [
    ...new Map(
      effects
        .filter((effect) => effect.type === "campaignSupport")
        .map(() => ctx.instance.payload.candidateId)
        .filter((raw): raw is NonNullable<typeof raw> => Boolean(raw))
        .map((raw) => {
          const id = raw instanceof ObjectId ? raw : new ObjectId(String(raw));
          return [id.toHexString(), id];
        })
    ).values(),
  ];
  const candidateSupportById = new Map<string, number>();
  if (candidateSupportIds.length > 0) {
    const candidates = await electionCandidatesCollection(ctx.db)
      .find({ _id: { $in: candidateSupportIds } }, { projection: { _id: 1, support: 1 } })
      .toArray();
    for (const candidate of candidates) {
      candidateSupportById.set(candidate._id.toHexString(), candidate.support ?? 50);
    }
  }
  const candidateSupportUpdates = new Map<string, { id: ObjectId; support: number }>();
  const corpPulses: SentimentPulse[] = [];
  for (const effect of effects) {
    switch (effect.type) {
      case "favorability":
        favorability = clampStat(favorability + effect.delta);
        break;
      case "infamy":
        infamy = clampStat(infamy + effect.delta);
        break;
      case "politicalInfluence":
        politicalInfluence = Math.max(0, politicalInfluence + effect.delta);
        break;
      case "personalWealth": {
        const { rate } = await loadCharacterFxRate(ctx.db, homeCurrency);
        const localAmount = forexEnabled
          ? anchorToLocal(effect.deltaAnchor, rate)
          : effect.deltaAnchor;
        for (const [key, val] of Object.entries(
          buildPersonalBalanceInc(localAmount, homeCurrency, forexEnabled)
        )) {
          charUpdates[key] = (charUpdates[key] ?? 0) + val;
        }
        break;
      }
      case "campaignFunds": {
        const electionIdRaw = ctx.instance.payload.electionId;
        if (!electionIdRaw) {
          break;
        }
        const electionId =
          electionIdRaw instanceof ObjectId ? electionIdRaw : new ObjectId(String(electionIdRaw));
        // Campaign funds are decoupled from live forex — convert at the frozen
        // world-seeded currency basis, never the live exchangeRates.
        const localDelta = campaignAnchorToLocal(
          effect.deltaLocal,
          character.countryId,
          campaignRates,
          ctx.preset
        );
        // Campaign documents hold their spendable money in `funds`; every
        // campaign reader and upkeep path uses it, with or without forex.
        campaignFundsDelta += localDelta;
        fundedElectionId = electionId;
        break;
      }
      case "campaignSupport": {
        const candidateIdRaw = ctx.instance.payload.candidateId;
        if (!candidateIdRaw) {
          break;
        }
        const candidateId =
          candidateIdRaw instanceof ObjectId
            ? candidateIdRaw
            : new ObjectId(String(candidateIdRaw));
        const key = candidateId.toHexString();
        const prior = candidateSupportById.get(key);
        if (prior === undefined) {
          break;
        }
        const next = clampStat(prior + effect.delta);
        candidateSupportById.set(key, next);
        candidateSupportUpdates.set(key, { id: candidateId, support: next });
        break;
      }
      case "corpSentiment": {
        const corpIdRaw = ctx.instance.payload.corporationId;
        if (!corpIdRaw) {
          break;
        }
        const pulse: Omit<SentimentPulse, "_id"> = {
          scope: "corp",
          corpId: String(corpIdRaw),
          initialImpact: effect.delta / 100,
          decayRate: 0.85,
          createdAt: new Date(),
          eventType: `pree.${ctx.instance.kind}`,
        };
        corpPulses.push({
          _id: new ObjectId(),
          ...pulse,
        });
        break;
      }
      case "custom":
        break;
      default:
        break;
    }
  }

  const setFields: Record<string, unknown> = {
    favorability,
    infamy,
    politicalInfluence,
    updatedAt: new Date(),
  };
  const update: Record<string, unknown> = { $set: setFields };
  if (Object.keys(charUpdates).length > 0) {
    update.$inc = charUpdates;
  }
  if (candidateSupportUpdates.size > 0) {
    await electionCandidatesCollection(ctx.db).bulkWrite(
      [...candidateSupportUpdates.values()].map(({ id, support }) => ({
        updateOne: { filter: { _id: id }, update: { $set: { support } } },
      })),
      { ordered: false }
    );
  }
  if (corpPulses.length > 0) {
    await sentimentPulsesCollection(ctx.db).insertMany(corpPulses, { ordered: false });
  }
  if (fundedElectionId && campaignFundsDelta !== 0) {
    await campaignsCollection<Document>(ctx.db).updateOne(
      { candidateId: characterId, electionId: fundedElectionId },
      { $inc: { funds: campaignFundsDelta } }
    );
  }
  await charactersCollection(ctx.db).updateOne({ _id: characterId }, update);
}
