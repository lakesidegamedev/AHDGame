import { withTurnValueSettlement } from "./withTurnValueSettlement";
/**
 * NPP Fund Generation Turn Phase
 *
 * Processes fund generation for all active Non-Player Politicians each turn.
 * Uses 50% of player rate with diminishing returns, applies party taxes,
 * and grants 2 action points per turn (capped at 100).
 */
import { loadCampaignPriceLevel } from "@/lib/campaigns/campaignCurrency";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";

import type { Db, ObjectId } from "mongodb";
import type { State } from "@/lib/db/types";
import { projectNppGeneration, calculateTaxAmount } from "@/lib/utils/fundGeneration";
import {
  campaignAnchorToLocal,
  campaignLocalRate,
  loadCampaignCurrencyRates,
} from "@/lib/campaigns/campaignCurrency";
import { DEFAULT_NPP_STATE_TAX_RATE } from "@/lib/constants/partyOrg";
import {
  emitTreasuryTransactionsBulk,
  type BulkTreasuryTransactionArgs,
} from "@/lib/treasury/emit";
import { emitTxBulk, loadTxThresholds } from "@/lib/financialTxLog/emit";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { singleplayerNppTuning } from "@/lib/singleplayerDifficulty/rules";
import { loadSingleplayerDifficulty } from "@/lib/singleplayerDifficulty/loadBehaviorPolicy";
import { getStatesCollection } from "@/lib/db/collections/states";
import { getPoliticalPartiesCollection } from "@/lib/db/collections/politicalParties";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

// NPPs receive 2 action points per turn (capped at 100) to keep autonomous stockpiles bounded.

export interface NppFundGenerationResult {
  nppsProcessed: number;
  totalGenerated: number;
  totalStateTax: number;
  totalNationalTax: number;
}

/**
 * @param db - Database connection
 * @param currentTurn - Current turn number
 * @param preloadedStateMap - Optional pre-loaded state map to avoid duplicate DB query
 */
async function processNppFundGenerationInTransaction(
  db: Db,
  currentTurn: number,
  preloadedStateMap?: Map<string, State>
): Promise<NppFundGenerationResult> {
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { nppEconomyEnabled: 1 } }
  );
  // NPP economy is on by default; only an explicit `false` disables it.
  if (config?.nppEconomyEnabled === false) {
    return { nppsProcessed: 0, totalGenerated: 0, totalStateTax: 0, totalNationalTax: 0 };
  }
  // Local-world difficulty tuning. Read from the PERSISTED singleplayerConfig,
  // not the SINGLEPLAYER env flag: hosted worlds never persist that field, so
  // multiplayer resolves to undefined -> normal -> the live constants. The world,
  // not the process, owns the difficulty.
  //
  // This is the resource half of difficulty, disclosed as a resource bonus. The
  // behaviour half lives in singleplayerDifficulty/rules/behavior.ts.
  const [
    difficulty,
    campaignRates,
    priceLevel,
    preset,
    stateMap,
    parties,
    statePartyOrgs,
    characters,
    npps,
  ] = await Promise.all([
    loadSingleplayerDifficulty(db),
    loadCampaignCurrencyRates(db),
    loadCampaignPriceLevel(db),
    getGameStatePresetOrDefault(db),
    preloadedStateMap ??
      getStatesCollection(db).then(
        async (collection) =>
          new Map(
            (
              await collection
                .find({}, { projection: { _id: 1, countryId: 1, population: 1 } })
                .toArray()
            ).map((state) => [state._id, state])
          )
      ),
    getPoliticalPartiesCollection(db).then((collection) =>
      collection
        .find(
          {},
          {
            projection: {
              _id: 1,
              countryId: 1,
              sequentialId: 1,
              nationalTaxRate: 1,
              name: 1,
            },
          }
        )
        .toArray()
    ),
    statePartyOrgCollection(db)
      .find({}, { projection: { _id: 1, countryId: 1, stateId: 1, partyId: 1, stateTaxRate: 1 } })
      .toArray(),
    getCharactersCollection(db).then((collection) =>
      collection
        .find({ party: { $ne: "independent" } })
        .project<{ homeState: string; party: string }>({ _id: 0, homeState: 1, party: 1 })
        .toArray()
    ),
    // Technocrat NPPs (e.g. autonomous central-bank chairs) are excluded via
    // isTechnocrat: { $ne: true } — they don't generate political campaign funds.
    getNppsCollection(db).then((collection) =>
      collection
        .find(
          { retiredAt: null, isTechnocrat: { $ne: true } },
          {
            projection: {
              homeState: 1,
              countryId: 1,
              funds: 1,
              donorBaseLevel: 1,
              party: 1,
              actionPoints: 1,
            },
          }
        )
        .toArray()
    ),
  ]);
  const tuning = singleplayerNppTuning(difficulty);
  const partyBySequentialId = new Map(
    parties.map((p) => [`${p.countryId ?? "US"}:${p.sequentialId}`, p])
  );
  const statePartyMap = new Map(statePartyOrgs.map((sp) => [`${sp.stateId}_${sp.partyId}`, sp]));
  const statePartiesWithPlayers = new Set(characters.map((c) => `${c.homeState}_${c.party}`));

  let nppsProcessed = 0;
  let totalGenerated = 0;
  let totalStateTax = 0;
  let totalNationalTax = 0;

  const nationalTreasuryUpdates = new Map<string, { amount: number; _id: ObjectId }>();
  const stateTreasuryUpdates = new Map<string, number>();
  const statePartiesToSetDefaultTax = new Set<string>();

  const nppOps: {
    updateOne: {
      filter: { _id: ObjectId };
      update: {
        $inc: { funds: number };
        $set: { actionPoints: number; lastActionProcessedTurn: number };
      };
    };
  }[] = [];
  const finite = (v: number | undefined | null) => (Number.isFinite(v) ? (v as number) : 0);

  for (const npp of npps) {
    const state = stateMap.get(npp.homeState);
    if (!state) continue;

    // npp.funds is stored in LOCAL home currency. Feed the diminishing-returns
    // curve the anchor-equivalent balance (localFunds / (rate * priceLevel)).
    const rate = campaignLocalRate(npp.countryId ?? "US", campaignRates, preset);
    const currentFundsLocal = finite(npp.funds);
    const currentFundsAnchor = currentFundsLocal / (rate * priceLevel);
    const donorBaseLevel = finite(npp.donorBaseLevel);
    const grossAnchor = projectNppGeneration({
      population: state.population,
      donorBaseLevel,
      currentFundsLocal: currentFundsAnchor,
      nppEconomyEnabled: true,
    });
    const grossFundsLocal =
      campaignAnchorToLocal(
        grossAnchor * priceLevel,
        npp.countryId ?? "US",
        campaignRates,
        preset
      ) * tuning.fundMultiplier;

    const currentActions = finite(npp.actionPoints);
    const newActions = Math.min(tuning.actionPointCap, currentActions + tuning.actionPointsPerTurn);

    let stateTaxAmountLocal = 0;
    let nationalTaxAmountLocal = 0;

    if (npp.party !== "independent") {
      const partyKey = `${npp.countryId ?? "US"}:${npp.party}`;
      const party = partyBySequentialId.get(partyKey);
      const nationalTaxRate = party?.nationalTaxRate ?? 0;

      const statePartyKey = `${npp.homeState}_${npp.party}`;
      const stateParty = statePartyMap.get(statePartyKey);
      const hasPlayersInStateParty = statePartiesWithPlayers.has(statePartyKey);
      const currentTaxRate = stateParty?.stateTaxRate ?? 0;

      let stateTaxRate = currentTaxRate;
      if (!hasPlayersInStateParty && currentTaxRate === 0) {
        stateTaxRate = DEFAULT_NPP_STATE_TAX_RATE;
        if (stateParty) {
          statePartiesToSetDefaultTax.add(statePartyKey);
        }
      }

      stateTaxAmountLocal = calculateTaxAmount(grossFundsLocal, stateTaxRate);
      nationalTaxAmountLocal = calculateTaxAmount(grossFundsLocal, nationalTaxRate);

      if (stateTaxAmountLocal > 0) {
        stateTreasuryUpdates.set(
          statePartyKey,
          (stateTreasuryUpdates.get(statePartyKey) ?? 0) + stateTaxAmountLocal
        );
      }

      if (nationalTaxAmountLocal > 0 && party) {
        const key = String(party._id);
        const existing = nationalTreasuryUpdates.get(key);
        nationalTreasuryUpdates.set(key, {
          amount: (existing?.amount ?? 0) + nationalTaxAmountLocal,
          _id: party._id,
        });
      }
    }

    const netFundsLocal = grossFundsLocal - stateTaxAmountLocal - nationalTaxAmountLocal;

    totalGenerated += grossFundsLocal;
    totalStateTax += stateTaxAmountLocal;
    totalNationalTax += nationalTaxAmountLocal;

    nppOps.push({
      updateOne: {
        filter: { _id: npp._id },
        update: {
          $inc: { funds: netFundsLocal },
          $set: { actionPoints: newActions, lastActionProcessedTurn: currentTurn },
        },
      },
    });
  }

  if (nppOps.length > 0) {
    await (await getNppsCollection(db)).bulkWrite(nppOps, { ordered: false });
    nppsProcessed = nppOps.length;
  }

  const partyDuesTxEntries: Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged">[] = [];
  const treasuryTxEntries: BulkTreasuryTransactionArgs[] = [];
  const now = new Date();

  if (nationalTreasuryUpdates.size > 0) {
    const partyOps = [...nationalTreasuryUpdates.values()].map(({ amount, _id }) => ({
      updateOne: {
        filter: { _id },
        update: { $inc: { treasury: amount } },
      },
    }));
    await (await getPoliticalPartiesCollection(db)).bulkWrite(partyOps, { ordered: false });

    const partyById = new Map(parties.map((p) => [String(p._id), p]));
    for (const { amount, _id } of nationalTreasuryUpdates.values()) {
      const party = partyById.get(String(_id));
      if (!party) continue;

      treasuryTxEntries.push({
        countryId: (party.countryId ?? "US") as BulkTreasuryTransactionArgs["countryId"],
        partyId: String(party.sequentialId),
        holderType: "party",
        holderId: String(party.sequentialId),
        category: "fund_generation",
        direction: "credit",
        amount,
        memo: `National tax (${party.nationalTaxRate ?? 0}%) on NPP fund generation`,
        turn: currentTurn,
        now,
      });

      const currency = (COUNTRY_CURRENCY_MAP[
        (party.countryId ?? "US") as keyof typeof COUNTRY_CURRENCY_MAP
      ] ?? "USD") as CurrencyCode;
      partyDuesTxEntries.push({
        type: "party_dues_received",
        turn: currentTurn,
        createdAt: now,
        subjectType: "party",
        subjectId: _id,
        subjectName: party.name,
        amount,
        currencyCode: currency,
        counterpartyType: "system",
        counterpartyName: "NPP fund generation tax",
        meta: { scope: "national", source: "npp_national_tax" },
      });
    }
  }

  const statePartyKeysToUpdate = new Set([
    ...stateTreasuryUpdates.keys(),
    ...statePartiesToSetDefaultTax,
  ]);
  if (statePartyKeysToUpdate.size > 0) {
    const statePartyOps = [...statePartyKeysToUpdate].map((statePartyKey) => {
      const amount = stateTreasuryUpdates.get(statePartyKey) ?? 0;
      const setDefaultTax = statePartiesToSetDefaultTax.has(statePartyKey);
      const update: {
        $inc?: { treasury: number };
        $set?: { stateTaxRate: number };
      } = {};
      if (amount > 0) update.$inc = { treasury: amount };
      if (setDefaultTax) update.$set = { stateTaxRate: DEFAULT_NPP_STATE_TAX_RATE };
      return {
        updateOne: {
          filter: { _id: statePartyKey },
          update,
        },
      };
    });
    await statePartyOrgCollection(db).bulkWrite(statePartyOps, { ordered: false });

    for (const [statePartyKey, amount] of stateTreasuryUpdates.entries()) {
      const sp = statePartyMap.get(statePartyKey);
      if (!sp) continue;

      treasuryTxEntries.push({
        countryId: (sp.countryId ?? "US") as BulkTreasuryTransactionArgs["countryId"],
        partyId: sp.partyId,
        holderType: "state_party",
        holderId: statePartyKey,
        category: "fund_generation",
        direction: "credit",
        amount,
        memo: `State tax (${sp.stateTaxRate ?? 0}%) on NPP fund generation`,
        turn: currentTurn,
        now,
      });

      const countryId = sp.countryId ?? stateMap.get(sp.stateId)?.countryId ?? "US";
      const currency = (COUNTRY_CURRENCY_MAP[countryId as keyof typeof COUNTRY_CURRENCY_MAP] ??
        "USD") as CurrencyCode;
      partyDuesTxEntries.push({
        type: "party_dues_received",
        turn: currentTurn,
        createdAt: now,
        subjectType: "party",
        subjectName: `${sp.stateId}:${sp.partyId}`,
        amount,
        currencyCode: currency,
        counterpartyType: "system",
        counterpartyName: "NPP fund generation tax",
        meta: {
          scope: "state",
          statePartyKey,
          stateId: sp.stateId,
          partyId: sp.partyId,
          source: "npp_state_tax",
        },
      });
    }
  }

  if (treasuryTxEntries.length > 0) {
    await emitTreasuryTransactionsBulk(db, treasuryTxEntries);
  }

  if (partyDuesTxEntries.length > 0) {
    const thresholds = await loadTxThresholds(db);
    await emitTxBulk(db, partyDuesTxEntries, thresholds);
  }

  return { nppsProcessed, totalGenerated, totalStateTax, totalNationalTax };
}

/** Pair every income batch, tax delivery and original result with one phase proof. */
export async function processNppFundGeneration(
  db: Db,
  currentTurn: number,
  preloadedStateMap?: Map<string, State>
): Promise<NppFundGenerationResult> {
  return withTurnValueSettlement(db, "npp-fund-generation", currentTurn, (db) =>
    processNppFundGenerationInTransaction(db, currentTurn, preloadedStateMap)
  );
}
