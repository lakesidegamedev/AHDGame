import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { resolveSectorHostCurrencyCode } from "@/lib/currency/corporationCapital";
import type { ShadowCarryState } from "@/lib/market/producerMarket/shadowCarryRules";
import { PRODUCER_CATCH_UP_TURNS } from "@/lib/market/producerMarket/capacityRules";
import type { ProducerOpeningMarker } from "@/lib/market/producerMarket/liveMode";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import type { CorporationLookups } from "./types";
import { sectorIdHex } from "./sectorTurnSharedCache";

/**
 * The last settled funded producer turn this turn opens from. Normally the
 * previous turn; when a turn's economy step failed before freezing, an earlier
 * one, and the missed turns produce nothing. A frozen but unsettled turn, or a
 * gap longer than PRODUCER_CATCH_UP_TURNS, stops the turn instead.
 */
export async function readProducerOpeningTurn(
  db: Db,
  worldEpoch: string,
  turn: number
): Promise<number> {
  const last = await producerEconomyTurnsCollection<{ _id: string; turn: number; status: string }>(
    db
  )
    .find({ worldEpoch, turn: { $lt: turn } }, { projection: { turn: 1, status: 1 } })
    .sort({ turn: -1 })
    .limit(1)
    .next();
  // No funded turn yet: resume from the stored opening conversion. A world
  // switched to the funded market retroactively can be several turns past it.
  if (!last) return readStoredOpeningTurn(db, worldEpoch, turn);
  if (last.status !== "settled")
    throw new Error(`Funded producer turn ${last.turn} was frozen but never settled`);
  if (turn - 1 - last.turn > PRODUCER_CATCH_UP_TURNS)
    throw new Error(
      `Funded producer market last settled turn ${last.turn}, more than ${PRODUCER_CATCH_UP_TURNS} turns before turn ${turn}`
    );
  return last.turn;
}

/**
 * The opening generation a world's first funded turn resumes from, when no
 * funded turn has settled yet. The stored marker is authoritative: with no
 * funded records, the previous turn is only right when no opening exists.
 */
async function readStoredOpeningTurn(db: Db, worldEpoch: string, turn: number): Promise<number> {
  const state = await gameStateCollection<{ _id: string; producerOpening?: ProducerOpeningMarker }>(
    db
  ).findOne({ _id: "current" }, { projection: { producerOpening: 1 } });
  const opening = state?.producerOpening;
  if (!opening || opening.worldEpoch !== worldEpoch) return turn - 1;
  if (turn - 1 - opening.turn > PRODUCER_CATCH_UP_TURNS)
    throw new Error(
      `Funded producer market opening turn ${opening.turn} is more than ${PRODUCER_CATCH_UP_TURNS} turns before turn ${turn}`
    );
  return opening.turn;
}

/**
 * Live carry: physical stock and receipts live on the sector documents, cash in
 * the real accounts. Only the public-buyer basis is carried here: the opening
 * turn's settled plant value added per country, or on the first funded turn the
 * legacy realized revenue the sectors recorded.
 */
export function liveCarry(
  lookups: CorporationLookups,
  worldEpoch: string,
  openingTurn: number
): ShadowCarryState {
  const valueAddedByCountry: Record<string, number> = {};
  for (const corp of lookups.corporations)
    for (const sector of lookups.sectorsByCorp.get(sectorIdHex(corp._id)) ?? []) {
      const country = String(sector.countryId ?? corp.countryId ?? "");
      const r = sector.producerSettlement;
      let va: number;
      if (r && r.worldEpoch === worldEpoch && r.turn === openingTurn)
        va = r.revenue - r.inputsConsumed;
      else {
        const budgetCurrencyByCountry = new Map<string, CurrencyCode>();
        for (const b of lookups.federalBudgets ?? []) {
          if (b.countryId && b.currencyCode) {
            budgetCurrencyByCountry.set(String(b.countryId), b.currencyCode as CurrencyCode);
          }
        }
        const hostCurrency = resolveSectorHostCurrencyCode(sector, corp, {
          preset: lookups.preset,
          budgetCurrencyByCountry,
        });
        const rate = hostCurrency ? lookups.exchangeRatesByCurrency.get(hostCurrency) : undefined;
        va = rate && rate > 0 ? (sector.realizedRevenue ?? 0) / rate / TURNS_PER_DAY : 0;
      }
      if (Number.isFinite(va))
        valueAddedByCountry[country] = (valueAddedByCountry[country] ?? 0) + Math.max(0, va);
    }
  return {
    runId: `${worldEpoch}:live`,
    worldEpoch,
    turn: openingTurn,
    predecessorTurn: null,
    schemaVersion: 0,
    codeSha: null,
    accounts: {},
    plants: {},
    payables: [],
    references: {},
    valueAddedByCountry,
  };
}
