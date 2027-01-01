import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { getCurrentTurn } from "./currentTurn";
import { loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";
import * as Sentry from "@sentry/nextjs";
import type { Db, ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { Character, State, PoliticalParty as PoliticalPartyType } from "@/lib/db/types";
import { projectCharacterGeneration, calculateTaxAmount } from "@/lib/utils/fundGeneration";
import { resolveCampaignPriceLevel } from "@/lib/campaigns/rules/priceLevel";
import {
  campaignGdpPerCapitaIndex,
  requireNationalGdpPerCapita,
} from "@/lib/campaigns/rules/gdpBaseline";
import { campaignAnchorToLocal } from "@/lib/campaigns/campaignCurrency";
import { getHomeCurrency } from "@/lib/currency/characterFunds";
import type { AnyBulkWriteOperation } from "mongodb";
import { loadAnchorRateMap, loadTxThresholds, emitTxBulk } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import {
  emitTreasuryTransactionsBulk,
  type BulkTreasuryTransactionArgs,
} from "@/lib/treasury/emit";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { getStatesCollection } from "@/lib/db/collections/states";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

function activeCountryCurrency(countryId: string, preset: string): CurrencyCode {
  if (countryId in COUNTRY_CURRENCY_MAP) {
    return getSeedCurrencyCode(countryId as CountryId, preset);
  }
  return "USD";
}

export async function preloadFundGenerationInputs(
  rootDb: Db,
  preloadedStateMap?: Map<string, State>
) {
  const presetPromise = getGameStatePresetOrDefault(rootDb);
  return Promise.all([
    loadCampaignCurrencyRates(rootDb),
    presetPromise,
    (async () =>
      gameConfigCollection(rootDb).findOne(
        { _id: "default" },
        { projection: { campaignEraPriceLevelEnabled: 1, campaignLiveGdpBasisEnabled: 1 } }
      ))(),
    (async () =>
      politicalPartiesCollection<PoliticalPartyType>(rootDb)
        .find({}, { projection: { sequentialId: 1, countryId: 1, name: 1, nationalTaxRate: 1 } })
        .toArray())(),
    (async () =>
      statePartyOrgCollection(rootDb)
        .find(
          {},
          {
            projection: { _id: 1, stateId: 1, partyId: 1, countryId: 1, stateTaxRate: 1 },
          }
        )
        .toArray())(),
    loadTxThresholds(rootDb),
    preloadedStateMap ??
      (async () =>
        new Map(
          (
            await (
              await getStatesCollection(rootDb)
            )
              .find({}, { projection: { _id: 1, countryId: 1, population: 1, gdp: 1 } })
              .toArray()
          ).map((state) => [state._id, state])
        ))(),
    loadTurnLengthMinutes(rootDb),
    presetPromise.then((preset) =>
      loadAnchorRateMap(
        rootDb,
        Object.keys(COUNTRY_CURRENCY_MAP).map((countryId) => ({
          currencyCode: activeCountryCurrency(countryId, preset),
        }))
      )
    ),
  ]);
}

/**
 * Process fund generation for all characters each turn.
 * Calculates base + donor base + office bonuses, applies national and state
 * party taxes, and distributes remainder to character funds and treasuries.
 *
 * @param characters - All characters to process
 * @param now - Current game time
 * @param preloadedStateMap - Optional pre-loaded state map to avoid duplicate DB query
 */
export async function processFundGeneration(
  characters: Character[],
  now: Date,
  preloadedStateMap?: Map<string, State>,
  forexEnabled?: boolean,
  turn?: number,
  preloadedInputs?: ReturnType<typeof preloadFundGenerationInputs>
): Promise<{
  totalGenerated: number;
  totalStateTaxes: number;
  totalNationalTaxes: number;
}> {
  return Sentry.startSpan(
    {
      name: "turn.fundGeneration",
      op: "turn.phase",
      attributes: { turn: turn ?? 0, characterCount: characters.length },
    },
    async () => {
      const rootDb = await getDb();
      const generationTurn = turn ?? (await getCurrentTurn(rootDb));
      const freshCharactersPromise = getCharactersCollection(rootDb).then((col) =>
        col
          .find(
            { _id: { $in: characters.map((character) => character._id) } },
            {
              projection: {
                _id: 1,
                name: 1,
                homeState: 1,
                countryId: 1,
                homeCurrency: 1,
                party: 1,
                donorBaseLevel: 1,
                currentOffice: 1,
                politicalInfluence: 1,
              },
            }
          )
          .toArray()
      );
      const [
        [
          campaignRates,
          preset,
          gameConfig,
          parties,
          statePartyOrgs,
          txThresholds,
          stateMap,
          turnLengthMinutes,
          anchorRates,
        ],
        freshCharacters,
      ] = await Promise.all([
        preloadedInputs ?? preloadFundGenerationInputs(rootDb, preloadedStateMap),
        freshCharactersPromise,
      ]);
      if (freshCharacters.length === 0) {
        return { totalGenerated: 0, totalStateTaxes: 0, totalNationalTaxes: 0 };
      }
      return withTurnValueSettlement(
        rootDb,
        "player-fund-generation",
        generationTurn,
        async (db) => {
          const priceLevel = resolveCampaignPriceLevel(
            gameConfig?.campaignEraPriceLevelEnabled,
            preset
          );

          const nationalGdpIndex = campaignGdpPerCapitaIndex(stateMap.values(), {
            live: gameConfig?.campaignLiveGdpBasisEnabled === true,
            preset,
          });

          // Use composite keys to avoid cross-country sequential ID collisions.
          const partyMap = new Map(
            parties.map((p) => [`${p.countryId ?? "US"}:${p.sequentialId}`, p])
          );

          const statePartyMap = new Map(
            statePartyOrgs.map((sp) => [`${sp.stateId}_${sp.partyId}`, sp])
          );

          let totalGenerated = 0;
          let totalStateTaxes = 0;
          let totalNationalTaxes = 0;

          const nationalTreasuryUpdates = new Map<string, { amount: number; _id: ObjectId }>();
          const stateTreasuryUpdates = new Map<string, number>();
          const characterOps: AnyBulkWriteOperation<Character>[] = [];
          // Both branches write the credit (totalFundGeneration / characterReceives) to
          // whichever local-currency field holds the truth. Forex on → the home-
          // currency stored balance; forex off → the legacy `funds` field. Phase 5 of
          // cf-inconsistency-fix dropped the dual-write to the anchor mirror entirely.
          const campaignFundsField = forexEnabled ? "currencyBalances.campaign" : "funds";
          // tx log accumulators
          const txCharEntries: Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged">[] = [];
          const partyDuesTxEntries: Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged">[] =
            [];
          const treasuryTxEntries: BulkTreasuryTransactionArgs[] = [];

          for (const character of freshCharacters) {
            const state = stateMap.get(character.homeState);
            if (!state) continue;

            // Generation constants are anchor (₳); campaign funds are stored LOCAL and
            // are decoupled from live forex. Denominate to local at the frozen base
            // world-seeded currency basis (US ×1.0). All downstream math (taxes, characterReceives,
            // tx amounts, treasury credits) then operates in local.
            const totalFundGenerationAnchor = projectCharacterGeneration({
              population: state.population,
              donorBaseLevel: character.donorBaseLevel,
              currentOffice: character.currentOffice,
              stateGdpMillions: state.gdp,
              countryId: character.countryId,
              politicalInfluence: character.politicalInfluence ?? 0,
              preset,
              priceLevel,
              nationalGdpPerCapita: requireNationalGdpPerCapita(
                nationalGdpIndex,
                character.countryId ?? "US"
              ),
            });
            const totalFundGeneration = campaignAnchorToLocal(
              totalFundGenerationAnchor,
              character.countryId ?? "US",
              campaignRates,
              preset
            );

            if (character.party === "independent") {
              totalGenerated += totalFundGeneration;
              characterOps.push({
                updateOne: {
                  filter: { _id: character._id },
                  update: { $inc: { [campaignFundsField]: totalFundGeneration } },
                },
              });
              if (totalFundGeneration > 0) {
                txCharEntries.push({
                  type: "office_income",
                  turn: generationTurn,
                  createdAt: now,
                  subjectType: "character",
                  subjectId: character._id,
                  subjectName: character.name,
                  amount: totalFundGeneration,
                  currencyCode: getHomeCurrency(character, preset),
                  meta: { source: "income" },
                });
              }
              continue;
            }

            const partyKey = `${character.countryId ?? "US"}:${character.party}`;
            const party = partyMap.get(partyKey);
            const nationalTaxRate = party?.nationalTaxRate ?? 0;

            const statePartyKey = `${character.homeState}_${character.party}`;
            const stateParty = statePartyMap.get(statePartyKey);
            const stateTaxRate = stateParty?.stateTaxRate ?? 0;

            const stateTaxAmount = calculateTaxAmount(totalFundGeneration, stateTaxRate);
            const nationalTaxAmount = calculateTaxAmount(totalFundGeneration, nationalTaxRate);
            const characterReceives = totalFundGeneration - stateTaxAmount - nationalTaxAmount;

            totalGenerated += totalFundGeneration;
            totalStateTaxes += stateTaxAmount;
            totalNationalTaxes += nationalTaxAmount;

            characterOps.push({
              updateOne: {
                filter: { _id: character._id },
                update: { $inc: { [campaignFundsField]: characterReceives } },
              },
            });

            if (characterReceives > 0) {
              txCharEntries.push({
                type: "office_income",
                turn: generationTurn,
                createdAt: now,
                subjectType: "character",
                subjectId: character._id,
                subjectName: character.name,
                amount: characterReceives,
                currencyCode: getHomeCurrency(character, preset),
                meta: { source: "income" },
              });
            }
            if (stateTaxAmount > 0) {
              stateTreasuryUpdates.set(
                statePartyKey,
                (stateTreasuryUpdates.get(statePartyKey) ?? 0) + stateTaxAmount
              );
            }
            if (nationalTaxAmount > 0 && party) {
              const key = String(party._id);
              const existing = nationalTreasuryUpdates.get(key);
              nationalTreasuryUpdates.set(key, {
                amount: (existing?.amount ?? 0) + nationalTaxAmount,
                _id: party._id,
              });
            }
          }

          if (characterOps.length > 0) {
            await (await getCharactersCollection(db)).bulkWrite(characterOps, { ordered: false });
          }

          if (nationalTreasuryUpdates.size > 0) {
            const partyOps = [...nationalTreasuryUpdates.values()].map(({ amount, _id }) => ({
              updateOne: {
                filter: { _id },
                update: { $inc: { treasury: amount }, $set: { updatedAt: now } },
              },
            }));
            await politicalPartiesCollection<PoliticalPartyType>(db).bulkWrite(partyOps, {
              ordered: false,
            });

            // Emit per-party treasury audit rows. Fund-generation aggregates a
            // turn's worth of national-tax dues; one credit row per party.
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
                memo: `National tax (${party.nationalTaxRate ?? 0}%) on member fund generation`,
                turn: generationTurn,
                now,
              });
              const countryId = party.countryId ?? "US";
              partyDuesTxEntries.push({
                type: "party_dues_received",
                turn: generationTurn,
                createdAt: now,
                subjectType: "party",
                subjectId: party._id,
                subjectName: party.name,
                amount,
                currencyCode: activeCountryCurrency(countryId, preset),
                counterpartyType: "system",
                counterpartyName: "Member fund generation tax",
                meta: { scope: "national", source: "player_national_tax" },
              });
            }
          }

          if (stateTreasuryUpdates.size > 0) {
            const statePartyOps = [...stateTreasuryUpdates.entries()].map(
              ([statePartyKey, amount]) => ({
                updateOne: {
                  filter: { _id: statePartyKey },
                  update: { $inc: { treasury: amount }, $set: { updatedAt: now } },
                },
              })
            );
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
                memo: `State tax (${sp.stateTaxRate ?? 0}%) on member fund generation`,
                turn: generationTurn,
                now,
              });
              const countryId = sp.countryId ?? stateMap.get(sp.stateId)?.countryId ?? "US";
              partyDuesTxEntries.push({
                type: "party_dues_received",
                turn: generationTurn,
                createdAt: now,
                subjectType: "party",
                subjectName: `${sp.stateId}:${sp.partyId}`,
                amount,
                currencyCode: activeCountryCurrency(countryId, preset),
                counterpartyType: "system",
                counterpartyName: "Member fund generation tax",
                meta: {
                  scope: "state",
                  statePartyKey,
                  stateId: sp.stateId,
                  partyId: sp.partyId,
                  source: "player_state_tax",
                },
              });
            }
          }

          await emitTreasuryTransactionsBulk(db, treasuryTxEntries);

          const txEntries = [...txCharEntries, ...partyDuesTxEntries];
          for (const entry of txEntries) {
            const rate = anchorRates.get(entry.currencyCode);
            if (rate && Number.isFinite(rate) && rate > 0 && entry.anchorAmount === undefined) {
              entry.anchorAmount = entry.amount / rate;
            }
          }
          if (txEntries.length > 0)
            await emitTxBulk(db, txEntries, txThresholds, {
              turnLengthMinutes,
              ratesByCurrency: anchorRates,
            });

          return { totalGenerated, totalStateTaxes, totalNationalTaxes };
        }
      );
    }
  );
}
