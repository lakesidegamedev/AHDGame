import { migration as politicalGroupIndexes } from "./entries/2026-12-17-political-group-indexes";
import { migration as loanQuoteIndexes } from "./entries/2026-12-17-loan-quote-indexes";
import { migration as houseApportionmentLaw } from "./entries/2026-12-17-house-apportionment-law";
import { migration as taxRateCeiling100 } from "./entries/2026-12-18-tax-rate-ceiling-100";
import { migration as primeMinisterSuccessionLaws } from "./entries/2026-12-17-prime-minister-succession-laws";
import { migration as foundingLimitWiki } from "./entries/2026-12-16-founding-limit-wiki";
import { migration as cabinetRechargeWiki } from "./entries/2026-12-20-cabinet-recharge-wiki";
import { migration as cabinetRechargeSixTurnsWiki } from "./entries/2026-12-20-cabinet-recharge-six-turns-wiki";
import { migration as turnHistoryIndexes } from "./entries/2026-12-16-turn-history-indexes";
import { migration as turnQueueIndexes } from "./entries/2026-12-16-turn-queue-indexes";
import { migration as turnReportIndexes } from "./entries/2026-12-16-turn-report-indexes";
import { migration as recoverTreasuryReceipts } from "./entries/2026-12-14-recover-treasury-receipts";
import { migration as unifyResetTreasuryCash } from "./entries/2026-12-14-unify-reset-treasury-cash";
import { migration as federalAppropriationsSponsors } from "./entries/2026-12-07-federal-appropriations-sponsors";
import { migration as appropriationsPeriodIndexes } from "./entries/2026-12-07-appropriations-period-indexes";
import { migration as cabinetDirectivesIndex } from "./entries/2026-12-01-cabinet-directives-index";
import { migration as fundedPricePaceDecouple } from "./entries/2026-12-01-funded-price-pace-decouple";
import { migration as nppPublicPositionsIndex } from "./entries/2026-12-01-npp-public-positions-index";
import { migration as partyFundsVoteIndex } from "./entries/2026-11-30-party-funds-vote-index";
import { migration as dualCandidacyGuards } from "./entries/2026-12-01-dual-candidacy-guards";
import { migration as cnWikiPurgeAvailability } from "./entries/2026-11-26-cn-wiki-purge-availability";
import { migration as supplyAgreementPlanIndex } from "./entries/2026-11-26-supply-agreement-plan-index";
import { migration as wartimeCrisisDescription } from "./entries/wartime-crisis-description";
import { migration as crisisFadeDescriptions } from "./entries/crisis-fade-descriptions";
import { migration as corporationsWikiMargins } from "./entries/2026-11-20-corporations-wiki-margins";
import { migration as nationalizationSiteIdentity } from "./entries/2026-11-16-nationalization-site-identity";
import { migration as moveFrackingToExtraction } from "./entries/2026-11-17-move-fracking-to-extraction";
import { migration as linearBuildDelivery } from "./entries/2026-11-17-linear-build-delivery";
import { migration as splitRenewablesPowerMethod } from "./entries/2026-11-16-split-renewables-power-method";
import { migration as successorTaxTypes } from "./entries/2026-11-09-successor-tax-types";
import { migration as incomeTaxTiers } from "./entries/2026-10-16-income-tax-tiers";
import { migration as backfillMechanicalLawTypes } from "./entries/2026-10-21-backfill-mechanical-law-types";
import { migration as crisisV2Indexes } from "./entries/2026-11-08-crisis-v2-indexes";
import { migration as crisisV2LeverIndexes } from "./entries/2026-11-09-crisis-v2-lever-indexes";
import { migration as crisisV2ConsequenceIndexes } from "./entries/2026-11-10-crisis-v2-consequence-indexes";
import { migration as crisisV2PopulationOrderIndexes } from "./entries/2026-11-11-crisis-v2-population-order-indexes";
import { migration as bankMoneyMoveUnprojectedIndex } from "./entries/2026-10-23-bank-money-move-unprojected-index";
import { migration as turnGrowthIndexes } from "./entries/2026-10-26-turn-growth-indexes";
import { migration as playerReadIndexes } from "./entries/2026-10-27-player-read-indexes";
import { migration as dropLogTextIndexes } from "./entries/2026-10-23-drop-log-text-indexes";
import { migration as incomeTaxPolicyParity } from "./entries/2026-10-15-income-tax-policy-parity";
import { migration as governmentContractBidding } from "./entries/2026-10-14-government-contract-bidding";
import { migration as contestAccountHistory } from "./entries/2026-10-14-contest-account-history";
import { migration as liveWorldNppAutonomyV6 } from "./entries/2026-10-15-live-world-npp-autonomy-v6";
import { migration as corporateFundPositions } from "./entries/2026-10-09-corporate-fund-positions";
import { migration as bankFailurePoliticsIndex } from "./entries/2026-10-04-bank-failure-politics-index";
import type { Db } from "mongodb";
import { migration as bankPropForexFeeIndex } from "./entries/2026-10-04-bank-prop-forex-fee-index";
import { migration as repairOrphanIndexFundState } from "./entries/2026-09-03-repair-orphan-index-fund-state";
import { migration as equityMarketPools } from "./entries/2026-09-03-equity-market-pools";
import { migration as bondMarketPools } from "./entries/2026-09-03-bond-market-pools";
import { migration as providerIdentityIndexes } from "./entries/2026-09-10-provider-identity-indexes";
import { migration as centralBankPricingPhaseIn } from "./entries/2026-09-11-central-bank-pricing-phase-in";
import { migration as longHorizonTelemetryIndexes } from "./entries/2026-09-30-long-horizon-telemetry-indexes";
import { migration as appleProviderIdentityIndex } from "./entries/2026-09-30-apple-provider-identity-index";
import { migration as ukDualMinistryRoleSlot } from "./entries/2026-09-17-uk-dual-ministry-role-slot";
import { migration as politicalMediaOrderIndexes } from "./entries/2026-10-04-political-media-order-indexes";
import { migration as bankTreasuryTradeIndexes } from "./entries/2026-10-04-bank-treasury-trade-indexes";
import { migration as constructionServiceLeaseIndex } from "./entries/2026-10-04-construction-service-lease-index";
import { migration as mediaProductProjectsV1Index } from "./entries/2026-10-04-media-product-projects-v1-index";
import { migration as manufacturingProductProjectsV2Index } from "./entries/2026-10-04-manufacturing-product-projects-v2-index";
import { migration as underwritingRecoveryIndexes } from "./entries/2026-10-04-underwriting-recovery-indexes";
import { migration as advertisingAgreementIndexes } from "./entries/2026-10-05-advertising-agreement-indexes";
import { migration as productVentureIndexes } from "./entries/2026-10-08-product-venture-indexes";
import { migration as campaignFieldOfficeIndexes } from "./entries/2026-10-09-campaign-field-office-indexes";
import { migration as marketCapTickIndexes } from "./entries/2026-10-09-market-cap-tick-indexes";
import { migration as supplyAgreementStatusIndex } from "./entries/2026-10-10-supply-agreement-status-index";
import { migration as navairBasingIndex } from "./entries/2026-11-10-navair-basing-index";
import { migration as subhourWikiCadence } from "./entries/2026-10-09-subhour-wiki-cadence";
import { migration as faqPartyLeadership } from "./entries/2026-11-21-faq-party-leadership";
import { runMigrations, type RunSummary } from "./runner";
import { migration as jpLawLeanEffects } from "./entries/2026-11-09-jp-law-lean-effects";
import { migration as financialTxLogTurnOrderIndex } from "./entries/2026-11-10-financial-tx-log-turn-order-index";
import { migration as bucketApprovalsRename } from "./entries/2026-11-11-bucket-approvals-rename";
import { migration as regionGroupDriftToBuckets } from "./entries/2026-11-11-region-group-drift-to-buckets";
import { migration as scotusCareerAchievements } from "./entries/2026-10-16-scotus-career-achievements";
import type { Migration } from "./types";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

/**
 * Small, audited allowlist of migrations that must accompany application boot.
 *
 * The full registry contains historical and operational migrations that are
 * intentionally run through `npm run migrate`; importing that registry here
 * would turn every web restart into an unreviewed full migration pass. Keep
 * this list limited to idempotent repairs whose code and data change cannot be
 * safely separated during a deploy.
 */
export const REQUIRED_STARTUP_MIGRATIONS: readonly Migration[] = [
  primeMinisterSuccessionLaws,
  dualCandidacyGuards,
  nationalizationSiteIdentity,
  // The Competition, Subsidiary Limits and Foreign Investment Acts must exist
  // before the merger gate reads them, or every new country fails open.
  backfillMechanicalLawTypes,
  successorTaxTypes,
  // Ownership and achievement definitions must exist before the next reset or settlement.
  contestAccountHistory,
  governmentContractBidding,
  incomeTaxPolicyParity,
  incomeTaxTiers,
  equityMarketPools,
  repairOrphanIndexFundState,
  providerIdentityIndexes,
  centralBankPricingPhaseIn,
  // Without these, every per-turn telemetry upsert scans its collection,
  // a cost that grows each turn until the index exists.
  longHorizonTelemetryIndexes,
  // Sign in with Apple writes `appleId`; its unique index must exist before
  // the first Apple login can race a duplicate account into existence.
  appleProviderIdentityIndex,
  // The UK appoint path allows a departmental minister to take
  // a central title, but the legacy one-seat-per-character unique index
  // rejects that insert until this swap runs, so the DPM appointment failed
  // with a spurious conflict error on worlds that never ran it.
  ukDualMinistryRoleSlot,
  // Existing saves need the political journal indexes before current-turn replay reads.
  politicalMediaOrderIndexes,
  bankTreasuryTradeIndexes,
  bankPropForexFeeIndex,
  bankFailurePoliticsIndex,
  constructionServiceLeaseIndex,
  mediaProductProjectsV1Index,
  // The active-project uniqueness guard must exist before project creation.
  manufacturingProductProjectsV2Index,
  // Original funding leases must remain discoverable even when underwriting is disabled.
  underwritingRecoveryIndexes,
  advertisingAgreementIndexes,
  productVentureIndexes,
  campaignFieldOfficeIndexes,
  partyFundsVoteIndex,
  marketCapTickIndexes,
  supplyAgreementStatusIndex,
  navairBasingIndex,
  corporateFundPositions,
  subhourWikiCadence,
  // NPP engine 6 on the hosted world ships with the build that carries it;
  // singleplayer worlds keep their chosen level.
  liveWorldNppAutonomyV6,
  // Justice confirmations must reach career history and the new achievements.
  scotusCareerAchievements,
  // Banking recovery reads this queue every turn; unindexed it scans the journal.
  bankMoneyMoveUnprojectedIndex,
  supplyAgreementPlanIndex,
  cnWikiPurgeAvailability,
  // Unused text indexes on the turn's two busiest logs cost index writes every turn.
  dropLogTextIndexes,
  // Japanese laws carry lean effects in code; the live law types need them stored or
  // passed bills still move no regional lean. Idempotent, existing jp_* docs only.
  jpLawLeanEffects,
  // Character and NPP group approvals move to the field this build reads;
  // until they do, every approval reads as empty in elections and polls.
  bucketApprovalsRename,
  // Regional voter drift moves to the census overlay this build reads; until it
  // does, every region's leans read as the seeded census.
  regionGroupDriftToBuckets,
  // The renewables power method split into wind and solar; a sector or subsidy
  // still naming it would point at a method this build no longer defines.
  splitRenewablesPowerMethod,
  // Energy sectors on the removed fracking method must leave it before a turn runs without it.
  moveFrackingToExtraction,
  linearBuildDelivery,
  corporationsWikiMargins,
  faqPartyLeadership,
  wartimeCrisisDescription,
  crisisFadeDescriptions,
  fundedPricePaceDecouple,
  unifyResetTreasuryCash,
  recoverTreasuryReceipts,
  foundingLimitWiki,
  houseApportionmentLaw,
  taxRateCeiling100,
  cabinetRechargeWiki,
  cabinetRechargeSixTurnsWiki,
];

/** Index metadata can disappear on reset even when migration markers survive. */
export const REQUIRED_STARTUP_INDEX_MIGRATIONS: readonly Migration[] = [
  cabinetDirectivesIndex,
  dualCandidacyGuards,
  nppPublicPositionsIndex,
  politicalMediaOrderIndexes,
  bankTreasuryTradeIndexes,
  bankPropForexFeeIndex,
  bankFailurePoliticsIndex,
  constructionServiceLeaseIndex,
  mediaProductProjectsV1Index,
  manufacturingProductProjectsV2Index,
  underwritingRecoveryIndexes,
  productVentureIndexes,
  campaignFieldOfficeIndexes,
  partyFundsVoteIndex,
  marketCapTickIndexes,
  supplyAgreementStatusIndex,
  corporateFundPositions,
  bankMoneyMoveUnprojectedIndex,
  supplyAgreementPlanIndex,
  // Turn-phase probes on bonds and money moves stay bounded by live work.
  turnGrowthIndexes,
  turnReportIndexes,
  turnQueueIndexes,
  turnHistoryIndexes,
  politicalGroupIndexes,
  loanQuoteIndexes,
  playerReadIndexes,
  crisisV2Indexes,
  crisisV2LeverIndexes,
  crisisV2ConsequenceIndexes,
  crisisV2PopulationOrderIndexes,
  // The ledger listing sorts by turn, write time and id; without this index Mongo
  // sorts the whole filtered log in memory on every page.
  financialTxLogTurnOrderIndex,
];

export async function ensureAppropriationsIndexes(db: Db): Promise<RunSummary> {
  const migrations: Migration[] = [appropriationsPeriodIndexes, federalAppropriationsSponsors];
  return runMigrations(db, {
    migrations,
    only: migrations.map((migration) => migration.id),
    force: true,
    dryRun: false,
  });
}

export async function runRequiredStartupMigrations(db: Db): Promise<RunSummary> {
  const unsafe = REQUIRED_STARTUP_MIGRATIONS.find((migration) => !migration.idempotent);
  if (unsafe) {
    throw new Error(`Startup migration must be idempotent: ${unsafe.id}`);
  }

  const initial = await runMigrations(db, {
    migrations: [...REQUIRED_STARTUP_MIGRATIONS],
    dryRun: false,
  });

  // Only metadata migrations run past their markers. Historical data repairs
  // remain marker-gated; no old-world data heal is implied by this pass.
  const appropriationsActive = (await resolveAppropriationsStartTurn(db)) !== null;
  const indexMigrations: Migration[] = [
    ...REQUIRED_STARTUP_INDEX_MIGRATIONS,
    ...(appropriationsActive ? [appropriationsPeriodIndexes, federalAppropriationsSponsors] : []),
  ];
  const indexes = await runMigrations(db, {
    migrations: indexMigrations,
    only: indexMigrations.map((migration) => migration.id),
    force: true,
    dryRun: false,
  });
  const summaries = [initial, indexes];
  const state = await gameStateCollection<{ _id: string; preset?: string; currentTurn?: number }>(
    db
  ).findOne({ _id: "current" }, { projection: { preset: 1, currentTurn: 1 } });
  // A reset preserves historical markers but removes opening pool rows.
  if (
    state?.currentTurn === 1 &&
    (state.preset === "1991-default" || state.preset === "2027-default")
  ) {
    summaries.push(
      await runMigrations(db, {
        migrations: [bondMarketPools],
        only: [bondMarketPools.id],
        force: true,
        dryRun: false,
      })
    );
  }
  const ranIds = [...new Set(summaries.flatMap((summary) => summary.ranIds))];
  return {
    ranIds,
    skippedIds: [...new Set(summaries.flatMap((summary) => summary.skippedIds))].filter(
      (id) => !ranIds.includes(id)
    ),
    results: Object.assign({}, ...summaries.map((summary) => summary.results)),
    dryRun: false,
  };
}
