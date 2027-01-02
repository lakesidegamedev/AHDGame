import { migration as politicalGroupIndexes } from "./entries/2026-12-17-political-group-indexes";
import { migration as loanQuoteIndexes } from "./entries/2026-12-17-loan-quote-indexes";
import { migration as houseApportionmentLaw } from "./entries/2026-12-17-house-apportionment-law";
import { migration as taxRateCeiling100 } from "./entries/2026-12-18-tax-rate-ceiling-100";
import { migration as achievements8bitRework } from "./entries/2026-12-21-achievements-8bit-rework";
import { migration as perfIndexes124 } from "./entries/2026-12-26-perf-indexes-124";
import { migration as audit124Indexes } from "./entries/2026-12-27-audit-124-indexes";
import { migration as treasuryBondPerfIndexes } from "./entries/2027-01-02-treasury-bond-perf-indexes";
import { migration as bankingRecoveryIndexes } from "./entries/2027-01-02-banking-recovery-indexes";
import { migration as turnHotpathIndexesV2 } from "./entries/2027-01-02-turn-hotpath-indexes-v2";
import { migration as backfillUniversalTaxLegislationTypes } from "./entries/2027-01-02-backfill-universal-tax-legislation-types";
import { migration as primeMinisterSuccessionLaws } from "./entries/2026-12-17-prime-minister-succession-laws";
import { migration as foundingLimitWiki } from "./entries/2026-12-16-founding-limit-wiki";
import { migration as cabinetRechargeWiki } from "./entries/2026-12-20-cabinet-recharge-wiki";
import { migration as cabinetRechargeSixTurnsWiki } from "./entries/2026-12-20-cabinet-recharge-six-turns-wiki";
import { migration as turnHistoryIndexes } from "./entries/2026-12-16-turn-history-indexes";
import { migration as turnQueueIndexes } from "./entries/2026-12-16-turn-queue-indexes";
import { migration as turnReportIndexes } from "./entries/2026-12-16-turn-report-indexes";
import { migration as downsampleRetentionIndexes } from "./entries/2026-12-15-downsample-retention-indexes";
import { migration as recoverTreasuryReceipts } from "./entries/2026-12-14-recover-treasury-receipts";
import { migration as unifyResetTreasuryCash } from "./entries/2026-12-14-unify-reset-treasury-cash";
import { migration as primarySnapshotRetentionIndex } from "./entries/2026-12-10-primary-snapshot-retention-index";
import { migration as removeTurnLogTtl } from "./entries/2026-12-08-remove-turn-log-ttl";
import { migration as federalAppropriationsSponsors } from "./entries/2026-12-07-federal-appropriations-sponsors";
import { migration as appropriationsPeriodIndexes } from "./entries/2026-12-07-appropriations-period-indexes";
import { migration as cabinetDirectivesIndex } from "./entries/2026-12-01-cabinet-directives-index";
import { migration as fundedPricePaceDecouple } from "./entries/2026-12-01-funded-price-pace-decouple";
import { migration as nppPublicPositionsIndex } from "./entries/2026-12-01-npp-public-positions-index";
import { migration as partyFundsVoteIndex } from "./entries/2026-11-30-party-funds-vote-index";
import { migration as cnWikiPurgeAvailability } from "./entries/2026-11-26-cn-wiki-purge-availability";
import { migration as supplyAgreementPlanIndex } from "./entries/2026-11-26-supply-agreement-plan-index";
import { migration as wartimeCrisisDescription } from "./entries/wartime-crisis-description";
import { migration as crisisFadeDescriptions } from "./entries/crisis-fade-descriptions";
import { migration as corporationsWikiMargins } from "./entries/2026-11-20-corporations-wiki-margins";
import { migration as nationalizationSiteIdentity } from "./entries/2026-11-16-nationalization-site-identity";
import { migration as moveFrackingToExtraction } from "./entries/2026-11-17-move-fracking-to-extraction";
import { migration as linearBuildDelivery } from "./entries/2026-11-17-linear-build-delivery";
import { migration as splitRenewablesPowerMethod } from "./entries/2026-11-16-split-renewables-power-method";
import { migration as canadianCensusDivisions } from "./entries/2026-11-14-canadian-census-divisions";
import { migration as financialTxLogTurnOrderIndex } from "./entries/2026-11-10-financial-tx-log-turn-order-index";
import { migration as bucketApprovalsRename } from "./entries/2026-11-11-bucket-approvals-rename";
import { migration as regionGroupDriftToBuckets } from "./entries/2026-11-11-region-group-drift-to-buckets";
import { migration as electoratePriorityLawBook } from "./entries/2026-11-11-electorate-priority-law-book";
import { migration as deLawBookBackfill } from "./entries/2026-11-12-de-law-book-backfill";
import { migration as cyberLaunchKeyIndex } from "./entries/2026-11-12-cyber-launch-key-index";
import { migration as jpLawBookBackfill } from "./entries/2026-11-12-jp-law-book-backfill";
import { migration as successorTaxTypes } from "./entries/2026-11-09-successor-tax-types";
import { migration as cnLawBookBackfill } from "./entries/2026-11-12-cn-law-book-backfill";
import { migration as modernEraBookBackfill } from "./entries/2026-11-13-modern-era-book-backfill";
import { migration as realCompanyNames } from "./entries/2026-11-12-real-company-names";
import { migration as dropUnreadTelemetryCollections } from "./entries/2026-11-15-drop-unread-telemetry-collections";
import { migration as providerLinkHistoryIndexes } from "./entries/2026-11-15-provider-link-history-indexes";
import { migration as wikiRevisionsIndexes } from "./entries/2026-11-16-wiki-revisions-indexes";
import { migration as jpLawLeanEffects } from "./entries/2026-11-09-jp-law-lean-effects";
import { migration as ukJpSubdivisionPopulations } from "./entries/2026-11-01-uk-jp-subdivision-populations";
import { migration as archiveNonPresidentialCampaigns } from "./entries/2026-11-01-archive-non-presidential-campaigns";
import { migration as countyPopulations } from "./entries/2026-10-30-county-populations";
import { migration as nationalPartyNppBills } from "./entries/2026-10-27-national-party-npp-bills";
import { migration as partyNppRegionalBills } from "./entries/2026-10-27-party-npp-regional-bills";
import { migration as incomeTaxTiers } from "./entries/2026-10-16-income-tax-tiers";
import { migration as stockHoldingTaxTiers } from "./entries/2026-10-16-stock-holding-tax-tiers";
import { migration as incomeTaxPolicyParity } from "./entries/2026-10-15-income-tax-policy-parity";
import { migration as governmentContractBidding } from "./entries/2026-10-14-government-contract-bidding";
import { migration as contestAccountHistory } from "./entries/2026-10-14-contest-account-history";
import { migration as liveWorldNppAutonomyV6 } from "./entries/2026-10-15-live-world-npp-autonomy-v6";
import { migration as orgHeadAgendaIndex } from "./entries/2026-10-13-org-head-agenda-index";
import { migration as bankFundSubscriptions } from "./entries/2026-10-12-bank-fund-subscriptions";
import { migration as completeCabinetV2Accounts } from "./entries/2026-10-10-complete-cabinet-v2-accounts";
import { migration as fundMandates } from "./entries/2026-10-12-fund-mandates";
import { migration as corporateFundPositions } from "./entries/2026-10-09-corporate-fund-positions";
import { migration as governmentAccountability } from "./entries/2026-10-04-government-accountability";
import { migration as bankFailurePoliticsIndex } from "./entries/2026-10-04-bank-failure-politics-index";
// Central registry of deployable migrations, chronological. Ids are stable forever
// (used as migrationsRun _id); `idempotent` must reflect actual runtime safety.
// To add: create entries/<id>.ts, import, append. Incident scripts live in
// scripts/migrations/incidents/ and do not belong here.

import { migration as locRecoveryOwnerIndex } from "./entries/2026-09-30-loc-recovery-owner-index";
import { migration as politicalMediaOrderIndexes } from "./entries/2026-10-04-political-media-order-indexes";
import { migration as bankPropForexFeeIndex } from "./entries/2026-10-04-bank-prop-forex-fee-index";
import { migration as constructionServiceLeaseIndex } from "./entries/2026-10-04-construction-service-lease-index";
import { migration as supplyListingIndexes } from "./entries/2026-09-17-supply-listing-indexes";
import { migration as ukDualMinistryRoleSlot } from "./entries/2026-09-17-uk-dual-ministry-role-slot";
import { migration as electionResultSnapshots } from "./entries/2026-09-20-election-result-snapshots";
import { migration as federalBudgetSnapshotHistoryIndex } from "./entries/2026-09-25-federal-budget-snapshot-history-index";
import { migration as marketChartIndexes } from "./entries/2026-09-26-market-chart-indexes";
import { migration as unionProsecutionBarIndex } from "./entries/2026-09-29-union-prosecution-bar-index";
import type { Migration } from "./types";

import { migration as bondCurrencyStamp } from "./entries/2026-04-15-bond-currency-stamp";
import { migration as corpEconomyToLocalCurrency } from "./entries/2026-04-15-corp-economy-to-local-currency";
import { migration as addPerfIndexes } from "./entries/add-perf-indexes";
import { migration as indexFundFoundation } from "./entries/2026-06-01-index-fund-foundation";
import { migration as indexFundSeed } from "./entries/2026-06-01-index-fund-seed";
import { migration as indexFundRealBonds } from "./entries/2026-06-02-index-fund-real-bonds";
import { migration as routePerformanceIndexes } from "./entries/2026-06-06-route-performance-indexes";
import { migration as eventSubstrateIndexes } from "./entries/2026-06-09-event-substrate-indexes";
import { migration as crisisAidIndexes } from "./entries/2026-06-21-crisis-aid-indexes";
import { migration as unionIndexes } from "./entries/2026-07-01-union-indexes";
import { migration as unionLeadershipIndexes } from "./entries/2026-07-04-union-leadership-indexes";
import { migration as ngxIndexFundSeed } from "./entries/2026-07-04-ngx-index-fund-seed";
import { migration as perfN1Indexes } from "./entries/2026-07-08-perf-n1-indexes";
import { migration as orgRegLedgerIndex } from "./entries/2026-07-10-orgregledger-index";
import { migration as backfillUnownedHeadroomUnits } from "./entries/2026-08-01-backfill-unowned-headroom-units";
import { migration as restoreCapitalModeFromShadow } from "./entries/2026-08-01-restore-capital-mode-from-shadow";
import { migration as fixSeedSectorCurrencyDenomination } from "./entries/2026-08-01-fix-seed-sector-currency-denomination";
import { migration as adoptReferenceGameConfigGates } from "./entries/2026-08-08-adopt-reference-gameconfig-gates";
import { migration as labourRelationsIndexes } from "./entries/2026-08-09-labour-relations-indexes";
import { migration as indexListingPetitionIndexes } from "./entries/2026-08-10-index-listing-petition-indexes";
import { migration as indexFundPhaseIndexes } from "./entries/2026-08-10-index-fund-phase-indexes";
import { migration as pensionSchemeIndexes } from "./entries/2026-08-10-pension-scheme-indexes";
import { migration as adoptOnePartyConfidenceModel } from "./entries/2026-08-10-adopt-one-party-confidence-model";
import { migration as smoothLegacyBuildOrders } from "./entries/2026-08-10-smooth-legacy-build-orders";
import { migration as pensionSchemeFundPositions } from "./entries/2026-08-11-pension-scheme-fund-positions";
import { migration as ratificationBallotIndexes } from "./entries/2026-08-11-ratification-ballot-indexes";
import { migration as bankMoneyMoveIndexes } from "./entries/2026-08-18-bank-money-move-indexes";
import { migration as dropDeadPartyAxes } from "./entries/2026-08-11-drop-dead-party-axes";
import { migration as heal1953SeedBalance } from "./entries/2026-08-09-heal-1953-seed-balance";
import { migration as reconcileCommandEconomyUnowned } from "./entries/2026-08-09-reconcile-command-economy-unowned";
import { migration as repointRuSoes } from "./entries/2026-08-13-repoint-ru-soes";
import { migration as campaignOpsTrees } from "./entries/2026-08-18-campaign-ops-trees";
import { migration as backfillPoliticalLegislationTypes } from "./entries/2026-08-19-backfill-political-legislation-types";
import { migration as seedGlobalResponseFoundations } from "./entries/2026-08-23-seed-global-response-foundations";
import { migration as repairKazakhLawLevels } from "./entries/2026-08-23-repair-kazakh-law-levels";
import { migration as crisesLivingEventPartialIndex } from "./entries/2026-08-25-crises-living-event-partial-index";
import { migration as ukRegionalPartyOrgBackfill } from "./entries/2026-08-26-uk-regional-party-org-backfill";
import { migration as easternDepositsCnSoeIron } from "./entries/2026-08-25-eastern-deposits-cn-soe-iron";
import { migration as backfillRedistrictingAuthorityTypes } from "./entries/2026-08-26-backfill-redistricting-authority-types";
import { migration as backfillMechanicalLawTypes } from "./entries/2026-10-21-backfill-mechanical-law-types";
import { migration as crisisV2Indexes } from "./entries/2026-11-08-crisis-v2-indexes";
import { migration as crisisV2LeverIndexes } from "./entries/2026-11-09-crisis-v2-lever-indexes";
import { migration as crisisV2ConsequenceIndexes } from "./entries/2026-11-10-crisis-v2-consequence-indexes";
import { migration as crisisV2PopulationOrderIndexes } from "./entries/2026-11-11-crisis-v2-population-order-indexes";
import { migration as bankMoneyMoveUnprojectedIndex } from "./entries/2026-10-23-bank-money-move-unprojected-index";
import { migration as turnGrowthIndexes } from "./entries/2026-10-26-turn-growth-indexes";
import { migration as playerReadIndexes } from "./entries/2026-10-27-player-read-indexes";
import { migration as dropLogTextIndexes } from "./entries/2026-10-23-drop-log-text-indexes";
import { migration as repairOutOfRangePolicyLevels } from "./entries/2026-08-26-repair-out-of-range-policy-levels";
import { migration as dropOffRosterCommandCommanders } from "./entries/2026-08-26-drop-off-roster-command-commanders";
import { migration as severEmigratedGenerals } from "./entries/2026-08-26-sever-emigrated-generals";
import { migration as rescheduleEconCountryBills } from "./entries/2026-08-27-reschedule-econ-country-bills";
import { migration as equityLiquidityIndexes } from "./entries/2026-08-28-equity-liquidity-indexes";
import { migration as redistrictingAuthorityLegislative } from "./entries/2026-08-26-redistricting-authority-legislative";
import { migration as purgeRetiredRuMetricRegions } from "@/lib/countries/ru/data/2026-08-30-purge-retired-ru-metric-regions";
import { migration as regionalDefaultLawsNewgen } from "./entries/2026-08-31-regional-default-laws-newgen";
import { migration as retireOrphanSovereignFloat } from "./entries/2026-09-03-retire-orphan-sovereign-float";
import { migration as bondMarketPools } from "./entries/2026-09-03-bond-market-pools";
import { migration as bondMarketPoolWorkingBalance } from "./entries/2026-09-03-bond-market-pool-working-balance";
import { migration as bondFundSeed } from "./entries/2026-09-03-bond-fund-seed";
import { migration as repairOrphanIndexFundState } from "./entries/2026-09-03-repair-orphan-index-fund-state";
import { migration as equityMarketPools } from "./entries/2026-09-03-equity-market-pools";
import { migration as statePartyOrgRekey } from "./entries/2026-09-02-state-party-org-rekey";
import { migration as intelligenceIndexes } from "./entries/2026-08-31-intelligence-indexes";
import { migration as clientStatisticsTtlIndex } from "./entries/2026-09-06-client-statistics-ttl-index";
import { migration as clientDiagnosticsTtlIndex } from "./entries/2026-09-06-client-diagnostics-ttl-index";
import { migration as uniqueVotingPartyElections } from "./entries/2026-09-09-unique-voting-party-elections";
import { migration as manifestosIndex } from "./entries/2026-09-06-manifestos-index";
import { migration as equityPoolSeedBackfill } from "./entries/2026-09-07-equity-pool-seed-backfill";
import { migration as centralBankPricingPhaseIn } from "./entries/2026-09-11-central-bank-pricing-phase-in";

import { migration as providerIdentityIndexes } from "./entries/2026-09-10-provider-identity-indexes";
import { migration as sourceFenceIndexes } from "./entries/2026-09-11-source-fence-indexes";
import { migration as repriceCurrentSovereignRisk } from "./entries/2026-09-12-reprice-current-sovereign-risk";
import { migration as playableRegionTextureResiduals } from "./entries/2026-09-17-playable-region-texture-residuals";
import { migration as identityObservationsBackfill } from "./entries/2026-09-16-identity-observations-backfill";
import { migration as repairDuplicateCorporationSequentialIds } from "./entries/2026-09-17-repair-duplicate-corporation-sequential-ids";
import { migration as normalizeShareCorporateActions } from "./entries/2026-09-18-normalize-share-corporate-actions";

import { migration as turnClockIndexes } from "./entries/2026-09-20-turn-clock-indexes";
import { migration as activatePendingNppDefenceContracts } from "./entries/2026-09-24-activate-pending-npp-defence-contracts";
import { migration as backfillNppTechBaselines } from "./entries/2026-09-24-backfill-npp-tech-baselines";
import { migration as longHorizonTelemetryIndexes } from "./entries/2026-09-30-long-horizon-telemetry-indexes";
import { migration as financialTxLogCounterpartyIndex } from "./entries/2026-09-30-financial-tx-log-counterparty-index";
import { migration as appleProviderIdentityIndex } from "./entries/2026-09-30-apple-provider-identity-index";
import { migration as reconcileSeedIndexes } from "./entries/2026-10-01-reconcile-seed-indexes";
import { migration as dualCandidacyGuards } from "./entries/2026-12-01-dual-candidacy-guards";
import { migration as bankLoanCharterEpoch } from "./entries/2026-10-04-bank-loan-charter-epoch";
import { migration as manufacturingProductProjectsV2Index } from "./entries/2026-10-04-manufacturing-product-projects-v2-index";
import { migration as productVentureIndexes } from "./entries/2026-10-08-product-venture-indexes";
import { migration as campaignFieldOfficeIndexes } from "./entries/2026-10-09-campaign-field-office-indexes";
import { migration as marketCapTickIndexes } from "./entries/2026-10-09-market-cap-tick-indexes";
import { migration as supplyAgreementStatusIndex } from "./entries/2026-10-10-supply-agreement-status-index";
import { migration as navairBasingIndex } from "./entries/2026-11-10-navair-basing-index";
import { migration as subhourWikiCadence } from "./entries/2026-10-09-subhour-wiki-cadence";
import { migration as faqPartyLeadership } from "./entries/2026-11-21-faq-party-leadership";
import { migration as backfillSpinOffTechBaselines } from "./entries/2026-10-08-backfill-spinoff-tech-baselines";
import { migration as mediaProductProjectsV1Index } from "./entries/2026-10-04-media-product-projects-v1-index";
import { migration as bankTreasuryTradeIndexes } from "./entries/2026-10-04-bank-treasury-trade-indexes";
import { migration as underwritingRecoveryIndexes } from "./entries/2026-10-04-underwriting-recovery-indexes";
import { migration as advertisingAgreementIndexes } from "./entries/2026-10-05-advertising-agreement-indexes";
import { migration as activateLiveDemographicsV2 } from "./entries/2026-10-07-activate-live-demographics-v2";

export const MIGRATIONS: Migration[] = [
  nationalizationSiteIdentity,
  // v0.2.6 currency cutover (declarative - shipped via standalone scripts)
  bondCurrencyStamp,
  corpEconomyToLocalCurrency,
  // Performance indexes - wraps scripts/migrations/add-perf-indexes.ts
  addPerfIndexes,
  // Index-funds foundation - collection/index contract for passive fund implementation
  indexFundFoundation,
  // Index-funds seed - upsert 20 fund definition documents
  indexFundSeed,
  indexFundRealBonds,
  routePerformanceIndexes,
  eventSubstrateIndexes,
  crisisAidIndexes,
  unionIndexes,
  unionLeadershipIndexes,
  // NGX (Nigeria) exchange enablement - re-upsert fund definitions for the two new NGX broad funds
  ngxIndexFundSeed,
  // bonds (corporationId, matured, defaulted) - nationalization eligibility + bond payoff paths
  perfN1Indexes,
  // orgRegLedger (countryId, stateId, partyId, metric, turn desc) - region-page
  // registration sparkline was a 1M-doc collscan (only the _id index existed)
  orgRegLedgerIndex,
  // Retired headroomUnits backfill; kept so applied markers stay valid.
  backfillUnownedHeadroomUnits,
  // Seed-sector currency denomination heal. Pairs with the writer fix in
  // `spawnNppCorporation` - the two MUST ship together (see the "honest
  // limitations" block in the script: post-fix spawns are correct and are
  // indistinguishable from pre-fix ones by provenance alone, so a world that
  // takes the code fix and defers the heal will re-break its new corps).
  // No-op at the plants tier and in anchor-currency-only worlds.
  fixSeedSectorCurrencyDenomination,
  // gameConfig is never dropped on reset, so a seed default cannot reach a
  // world that already exists. Gives gameConfig the fill-only-what-is-absent
  // reconciliation gameState has had via missingGameStateFlagDefaults, plus a
  // narrow raise for a market tier nobody chose on a world with no economy yet.
  adoptReferenceGameConfigGates,
  // Release 1.1 industrial relations: campaign uniqueness and agreement reads.
  labourRelationsIndexes,
  indexListingPetitionIndexes,
  indexFundPhaseIndexes,
  pensionSchemeIndexes,
  // Release 1.1 DDR parity: the promoted runtime field a seeded world can't
  // pick up from a config change alone.
  adoptOnePartyConfidenceModel,
  // Repairs the active 1953 world as well as future resets: four-country
  // registration pools plus era-relative sovereign debt pricing.
  heal1953SeedBalance,
  // Retired command-economy pool reconcile; kept so applied markers stay valid.
  reconcileCommandEconomyUnowned,
  // The USSR came up on iteration 4 with no SOEs at all and every producing
  // sector on the bare sovereign issuer, so 44 players had no seat to claim.
  // RU-scoped and revenue-preserving, unlike the global reconcile above.
  repointRuSoes,
  // Convert grandfathered (pre-smooth) in-flight plant build orders to
  // progressive per-turn delivery. Re-anchors startTurn to the live currentTurn
  // so full ordered capacity is delivered over the remaining window (flipping
  // `smooth` alone would drop the already-elapsed, already-paid fraction).
  smoothLegacyBuildOrders,
  pensionSchemeFundPositions,
  ratificationBallotIndexes,
  // Drop the foreignPolicy / culture party axes. Written by
  // every seed and the shift UI, read by nothing.
  dropDeadPartyAxes,
  // Indexes for the banking money-movement claim records. The seed module
  // covers a fresh bootstrap; a world that is already running needs this.
  bankMoneyMoveIndexes,
  // Strategic Operations v2 - migrate campaign investment levers from linear
  // levels to the starter + three-branch tree model. Player-friendly, idempotent.
  campaignOpsTrees,
  // Insert-missing legislation types added to the catalog after seeding
  // (US state tax sliders), preserving admin law-type edits.
  backfillPoliticalLegislationTypes,
  seedGlobalResponseFoundations,
  // Reconcile KAZ laws from their durable enacted-law and
  // pre-executive-order records after legacy order expiry left mismatched rows.
  repairKazakhLawLevels,
  // Per-turn E11000 on crises_living_event: unset null keys, rebuild the
  // sparse unique index as partial-on-string.
  crisesLivingEventPartialIndex,
  // The UK regional-party contest gate is gone (SNP/Plaid/DUP/SF/UUP now stand
  // UK-wide); give them the statePartyOrg rows they were never seeded outside
  // their home nation, or the presence gate keeps them off the ballot anyway.
  ukRegionalPartyOrgBackfill,
  // Redistricting laws stopped seeding when the US catalog was superseded,
  // pinning states to the default commission. Insert-missing only.
  backfillRedistrictingAuthorityTypes,
  // The executive-order ladder assumed a seven-option (0-6) policy list; orders
  // on five-level new-generation laws wrote levels past the end. Clamp those
  // rows down to the ladder top the game already coerces them to.
  repairOutOfRangePolicyLevels,
  // Markets repair P2a: eastern deposits were never authored for the playable
  // bloc countries (every state resources:{}), and the CN extraction SOE was
  // coal-locked in its four iron-rich states.
  easternDepositsCnSoeIron,
  //: a commander who emigrated or was dismissed stayed in the saved
  // command, and the commands PUT then refused every edit in that country.
  dropOffRosterCommandCommanders,
  // The other half of the same gap: the rosters above are cleared, but the units
  // and postings those generals held are not, and a unit led by a foreign national
  // can never be sent to a front. Runs AFTER the roster clear, on purpose - that
  // one shrinks the set of holders this has to sever.
  severEmigratedGenerals,
  // The new lifecycle registrations make these bills resolvable;
  // reopen their expired vote windows instead of replaying stale tallies.
  rescheduleEconCountryBills,
  equityLiquidityIndexes,
  // Redistricting was unreachable: the authority law is orphaned from the v2
  // catalog, so every US state defaulted to bipartisan commission (canDraw
  // false). Backfill to legislature-drawn - historically correct for the era
  // and what lets a trifecta redraw.
  redistrictingAuthorityLegislative,
  // UKR, BEL, and BLT were old RU regions. They now exist as separate country
  // region sets, but their obsolete RU metric rows survived the split.
  purgeRetiredRuMetricRegions,
  // New-generation `both` laws are proposable in a region but only ever seeded
  // a NATIONAL statePolicies row, so a region bill rendered no current law -
  // and LawProvisionComparison drops the fiscal comparison and metric chips
  // with it. Backfill the level-0 regional default the engine already assumes.
  regionalDefaultLawsNewgen,
  // Quarterly rollover reissued maturing sovereign series even when the budget
  // owed nothing, so surplus countries carried paper against a principal of
  // zero (FR: 4.2T FRF). Retire the pool-held units before the pool is seeded.
  retireOrphanSovereignFloat,
  // The bond float was a phantom counterparty that minted on sells and burned
  // on buys. One pool per currency now holds that inventory and real cash,
  // seeded at a share of broad money so it can buy from day one.
  bondMarketPools,
  // Phase 3 primary market: the pool re-buys each quarter's sovereign rollover
  // before the maturing series pays it back, so it needs that face in cash.
  bondMarketPoolWorkingBalance,
  // Phase 4: bond index funds, the player-facing leg of the bond market.
  bondFundSeed,
  // Equity public float gets the same finite cash counterparty as bonds.
  equityMarketPools,
  // indexFunds survived resets while corporations and fund positions were
  // wiped. Remove those old-world references and reconcile live claims.
  repairOrphanIndexFundState,
  // A party renumber / region fuse leaves statePartyOrg rows whose compound _id
  // names a different party or region than their fields, so field-triple and
  // _id readers disagree about ownership. Re-derive _id from the authoritative
  // fields and index the triple unique.
  statePartyOrgRekey,
  // Intelligence spine: three UNIQUE guards the agency/network/coverage read
  // paths assume rather than re-check, plus the operation-log lookups. A live
  // world never re-seeds, so seedIndexes alone would never reach it.
  intelligenceIndexes,
  clientStatisticsTtlIndex,
  clientDiagnosticsTtlIndex,
  // `manifestos` had only its _id index, so the elections page's per-race
  // manifesto reads were collection scans.
  manifestosIndex,
  // One voting leadership/committee race per seat. Seed indexes
  // cover a fresh bootstrap; this reaches worlds that are already running.
  uniqueVotingPartyElections,
  providerIdentityIndexes,
  // Anchor the player-facing central-bank pricing phase-in on the live turn.
  centralBankPricingPhaseIn,
  sourceFenceIndexes,
  // Persisted sovereign fields must follow the current debt/GDP
  // ladder after historical seed anchors stop rescaling live risk.
  repriceCurrentSovereignRisk,
  // Seed identityObservations from the scalar identity fields and
  // fingerprintHistory, so values a player has rotated away from stay visible
  // to the admin panel and keep grouping accounts.
  identityObservationsBackfill,
  supplyListingIndexes,
  // Worlds seeded while the FR/IT/ES/SE/TR/GR/AT/FI sovereign
  // issuers reused 900_009-900_016 keep ambiguous corporation URLs and an
  // unprotected collection until something renumbers them in place. Seed +
  // bootstrap cover fresh/reset worlds; this reaches ones already running.
  repairDuplicateCorporationSequentialIds,
  // UK dual ministry. Classify rows into role slots, init shared
  // holder pools from current balances, and swap the one-seat index for the
  // role-slot index. Idempotent, dry-run safe, deletes nothing.
  ukDualMinistryRoleSlot,
  // Corporate actions remain available for cost-basis replay, but contribute
  // no executable volume or notional to share-market aggregates.
  normalizeShareCorporateActions,
  // Live 1953 worlds seeded flat playable boards (baseline +
  // sparse modifiers). Fold the generated regional texture into residuals so
  // regions glide to their textured equilibrium instead of lurching.
  playableRegionTextureResiduals,
  // An ended race used to be recomputed on every visit, against the CURRENT
  // year's electoral map and the CURRENT party list. Apportionment is era-gated
  // and parties rename, so history drifted. Freeze every finished race, each
  // scored against its own year. Additive: a new collection, nothing existing
  // is rewritten, and rollback is dropping it.
  electionResultSnapshots,
  federalBudgetSnapshotHistoryIndex,
  marketChartIndexes,
  unionProsecutionBarIndex,
  turnClockIndexes,
  // True NPP-owned suppliers never had a player who could answer an offer, so
  // awards made before automatic activation shipped remain pending forever.
  // Activate those legacy rows while preserving offers to player-owned corps
  // that happen to be operated by an NPP caretaker.
  activatePendingNppDefenceContracts,
  // NPP founding omitted the passed-decade prerequisite nodes granted to
  // player-founded corporations, leaving every current-era unlock blocked.
  // Heal existing true NPP-owned corporations; the founding path now stamps
  // these nodes for future spawns.
  backfillNppTechBaselines,
  locRecoveryOwnerIndex,
  bankPropForexFeeIndex,
  // Also in the startup allowlist; listed here so `npm run migrate`
  // reports it and `--only ... --force` can rerun it.
  longHorizonTelemetryIndexes,
  // Deletion stamping scanned the whole ledger on the counterparty side.
  financialTxLogCounterpartyIndex,
  // Also in the startup allowlist, like longHorizonTelemetryIndexes.
  appleProviderIdentityIndex,
  // Seed indexes a running world never received; skips text/TTL/duplicate-blocked.
  reconcileSeedIndexes,
  dualCandidacyGuards,
  // Metadata only. Deploy this backfill before relying on charter epoch reads;
  // the runtime also dual-reads untagged legacy rows during rollout.
  bankLoanCharterEpoch,
  governmentAccountability,
  politicalMediaOrderIndexes,
  constructionServiceLeaseIndex,
  // v2 product lines use a separate collection and one active slot per corporation.
  manufacturingProductProjectsV2Index,
  mediaProductProjectsV1Index,
  bankTreasuryTradeIndexes,
  underwritingRecoveryIndexes,
  bankFailurePoliticsIndex,
  advertisingAgreementIndexes,
  productVentureIndexes,
  campaignFieldOfficeIndexes,
  cabinetDirectivesIndex,
  partyFundsVoteIndex,
  nppPublicPositionsIndex,
  // 15-minute market cap chart rows; also in the startup allowlist.
  marketCapTickIndexes,
  supplyAgreementStatusIndex,
  navairBasingIndex,
  corporateFundPositions,
  subhourWikiCadence,
  //: spin-offs were created with no tech. Additive heal.
  backfillSpinOffTechBaselines,
  completeCabinetV2Accounts,
  fundMandates,
  bankFundSubscriptions,
  orgHeadAgendaIndex,
  contestAccountHistory,
  liveWorldNppAutonomyV6,
  governmentContractBidding,
  incomeTaxPolicyParity,
  incomeTaxTiers,
  backfillMechanicalLawTypes,
  successorTaxTypes,
  bankMoneyMoveUnprojectedIndex,
  supplyAgreementPlanIndex,
  cnWikiPurgeAvailability,
  turnGrowthIndexes,
  appropriationsPeriodIndexes,
  federalAppropriationsSponsors,
  playerReadIndexes,
  dropLogTextIndexes,
  partyNppRegionalBills,
  nationalPartyNppBills,
  archiveNonPresidentialCampaigns,
  crisisV2Indexes,
  crisisV2LeverIndexes,
  crisisV2ConsequenceIndexes,
  crisisV2PopulationOrderIndexes,
  financialTxLogTurnOrderIndex,
  // Also in the startup allowlist: approvals must move before the first 1.20 turn.
  bucketApprovalsRename,
  // Also in the startup allowlist: regional drift must move before the first 1.20 turn.
  regionGroupDriftToBuckets,
  providerLinkHistoryIndexes,
  splitRenewablesPowerMethod,
  wikiRevisionsIndexes,
  moveFrackingToExtraction,
  linearBuildDelivery,
  corporationsWikiMargins,
  faqPartyLeadership,
  wartimeCrisisDescription,
  crisisFadeDescriptions,
  fundedPricePaceDecouple,
  primarySnapshotRetentionIndex,
  unifyResetTreasuryCash,
  recoverTreasuryReceipts,
  downsampleRetentionIndexes,
  turnReportIndexes,
  turnQueueIndexes,
  turnHistoryIndexes,
  foundingLimitWiki,
  cabinetRechargeWiki,
  cabinetRechargeSixTurnsWiki,
  houseApportionmentLaw,
  primeMinisterSuccessionLaws,
  politicalGroupIndexes,
  loanQuoteIndexes,
  taxRateCeiling100,
  achievements8bitRework,
  perfIndexes124,
  audit124Indexes,
  treasuryBondPerfIndexes,
  bankingRecoveryIndexes,
  turnHotpathIndexesV2,
  backfillUniversalTaxLegislationTypes,
];

// D13 rollback drill - registered but deliberately OUTSIDE the normal chain.
// `MIGRATIONS` is walked by the no-flag migration runner; a plants→capital rollback is
// an explicit human act, not something a deploy should ever perform. Kept here
// (and typed) so it cannot rot, and so `--only` can target it by id -
// scripts/run-migrations.ts widens its candidate list to include this array
// when, and only when, `--only` is passed. A no-flag `npm run migrate` walks
// `MIGRATIONS` alone and can never reach anything here.
// See scripts/migrations/restoreCapitalModeFromShadow.ts.
export const ROLLBACK_MIGRATIONS: Migration[] = [restoreCapitalModeFromShadow];

// HELD - written, tested, and deliberately OUTSIDE the auto-run chain because a
// product decision is still open. `MIGRATIONS` is what a no-flag
// `npm run migrate` walks, so nothing here can run on a deploy; scripts/
// run-migrations.ts widens its candidate list to include this array only when
// `--only` names an entry, which makes running one an explicit human act.
//
// Moving an entry from here into MIGRATIONS is the act of saying "this is
// approved to run". Do not do it to make a test or a deploy quieter.
//
//   2026-09-07-equity-pool-seed-backfill
//     Records each equity pool's opening balance as `seedLocal`. Harmless in
//     itself and idempotent, but it WRITES to live pool documents, and the
//     standing instruction for this work is that nothing touches live without
//     sign-off. Held for that reason alone, not because it is unsafe.
//     TRADE-OFF: `poolConservationResidual` returns NaN without `seedLocal`, so
//     the per-turn conservation warning is INERT until this is run. Run it as
//     soon as the write is approved, or the monitoring half of the fix is dead.
export const HELD_MIGRATIONS: Migration[] = [
  // Paused-world stock-tax rollout requires an explicit --only selection.
  stockHoldingTaxTiers,
  equityPoolSeedBackfill,
  // Explicit live-world promotion. The dedicated script targets
  // MONGODB_URI_LIVE, defaults to dry-run, and requires the current world id.
  activateLiveDemographicsV2,
  // County stock initialization requires paused population writers and an explicit --only.
  countyPopulations,
  ukJpSubdivisionPopulations,
  canadianCensusDivisions,
  jpLawLeanEffects,
  electoratePriorityLawBook,
  deLawBookBackfill,
  jpLawBookBackfill,
  cnLawBookBackfill,
  modernEraBookBackfill,
  cyberLaunchKeyIndex,
  realCompanyNames,
  dropUnreadTelemetryCollections,
  removeTurnLogTtl,
];

// Deferred (need bootstrap-marker pass on production first):
//   - reverse-split-victim-reparations     (no marker writer)
//   - cleanup-duplicate-tariff-pulses      (no marker writer)
//   - backfill-corporation-isprivate       (no marker writer)
//   - set-legal-structure-defaults         (no marker writer)
//   - phase-11-live-bootstrap              (uses MONGODB_URI_LIVE; sub-section markers)
//
