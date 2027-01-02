/** Shell for expansionDecision: one turn's standing expansion orders across player companies. */
import type { Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { isExpansionRun } from "@/lib/corporations/autopilot";
import { corpDailyGrossRevenueLocalFromSectors } from "@/lib/corporations/dailyGrossRevenue";
import type { LegacyTechContext } from "@/lib/techTree/rules/legacyTech";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { getSectorTechEffects } from "@/lib/techTree/rules/selectors";
import type { NppCorpDecision, NppPlantsContext } from "@/lib/turn/npp/corpDecisionTypes";
import type { PlacementSignals } from "@/lib/turn/npp/marketSignals";
import type { LocalShareLookup } from "@/lib/turn/npp/reinvestCandidatePool";
import { getNppCashFloorAnchor } from "@/lib/turn/npp/nppCashReserve";
import { decideCompanyExpansion, type ExpansionDecisionContext } from "./expansionDecision";

export interface ExpansionPassInput {
  corporations?: readonly Corporation[];
  globalSectors: readonly CorporateSector[];
  plants: NppPlantsContext | undefined;
  signals: PlacementSignals;
  turn: number;
  now: Date;
  fundedWorldEpoch: string | undefined;
  stateControlled: ReadonlySet<string>;
  localShareOf: LocalShareLookup;
  techLegacy: LegacyTechContext | undefined;
  fxByCurrency: ReadonlyMap<string, number>;
}

export interface CompanyExpansion {
  corp: Corporation;
  currency: CurrencyCode | null | undefined;
  rate: number;
  decision: NppCorpDecision;
}

/**
 * Yields one decision at a time so the caller can claim its units against the
 * market before the next company reads what is still missing.
 */
export async function* companyExpansions(
  db: Db,
  input: ExpansionPassInput
): AsyncGenerator<CompanyExpansion> {
  const { plants, turn, now, fxByCurrency } = input;
  if (!plants?.enabled) return;
  const corps = (
    input.corporations ??
    (await corporationsCollection(db)
      .find({ "expansion.sharePct": { $gt: 0 } })
      .toArray())
  )
    .filter((corp): corp is ExpansionDecisionContext["corp"] => isExpansionRun(corp))
    .sort((a, b) => (a._id.toString() < b._id.toString() ? -1 : 1));
  if (corps.length === 0) return;

  const sectorsByCorp = new Map<string, CorporateSector[]>(
    corps.map((corp) => [corp._id.toString(), []])
  );
  for (const sector of input.globalSectors)
    sectorsByCorp.get(sector.corporationId.toString())?.push(sector);
  const ceos = await charactersCollection(db)
    .find(
      { _id: { $in: corps.flatMap((corp) => (corp.ceoId ? [corp.ceoId] : [])) } },
      { projection: { "stats.businessAcumen": 1 } }
    )
    .toArray();
  const acumenByCeo = new Map(ceos.map((ceo) => [ceo._id.toString(), ceo.stats?.businessAcumen]));

  for (const corp of corps) {
    const sectors = sectorsByCorp.get(corp._id.toString()) ?? [];
    const currency = resolveCorpLiquidCurrencyCode(corp);
    const rate = (currency && fxByCurrency.get(currency)) || 1;
    const toCorpLocal = (anchor: number) => anchorToCorpCapital(anchor, currency, rate);
    const hostPerAnchorOf = (sector: CorporateSector) => {
      const host = resolveSectorHostCurrencyCode(sector, corp);
      return (host && fxByCurrency.get(host)) || rate;
    };
    const revenuePerTurnLocal =
      corpDailyGrossRevenueLocalFromSectors(sectors, corp, {
        plantsEnabled: true,
        eraUnitScale: plants.eraUnitScale,
        fxByCurrency: fxByCurrency as ReadonlyMap<CurrencyCode, number>,
      }) / TURNS_PER_DAY;
    yield {
      corp,
      currency,
      rate,
      decision: decideCompanyExpansion({
        corp,
        sectors,
        plants,
        signals: input.signals,
        turn,
        now,
        fundedWorldEpoch: input.fundedWorldEpoch,
        stateControlled: input.stateControlled,
        revenuePerTurnLocal,
        // A turn of sales stays in the company, and never less than the floor
        // every company run for its owner keeps.
        cashFloorLocal: Math.max(
          toCorpLocal(getNppCashFloorAnchor(plants.preset)),
          revenuePerTurnLocal
        ),
        acumen: (corp.ceoId && acumenByCeo.get(corp.ceoId.toString())) ?? NEUTRAL_STAT,
        techGrowthCostMultiplierOf: (sector) =>
          input.techLegacy
            ? getSectorTechEffects(corp, sector.sectorType, input.techLegacy).growthCostMultiplier
            : 1,
        localShareOf: input.localShareOf,
        toCorpLocal,
        toAnchor: (local) => corpCapitalToAnchor(local, currency, rate),
        sectorToCorpLocal: (amount, sector) =>
          toCorpLocal(
            corpCapitalToAnchor(
              amount,
              resolveSectorHostCurrencyCode(sector, corp),
              hostPerAnchorOf(sector)
            )
          ),
        hostPerAnchorOf,
      }),
    };
  }
}
