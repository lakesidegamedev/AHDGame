import { afterCommit } from "@/lib/db/sessionDb";
import { applyTaxRateChange, applyBucketImpactsToVoters } from "@/lib/legislation/enactTaxRate";
import { applyCorporateTaxBillChange } from "@/lib/legislature/corporateTaxEnactment";
import type { V2BillBallots } from "@/lib/resetLegislation/voterReactions";

import { loadEuroMonetaryUnion } from "@/lib/currency/euro/service";
/**
 * Bill Enactment Hook
 *
 * Called when a bill is enacted (signed into law or veto overridden).
 * Updates the active policy for the state/federal level, records initial policy reactions,
 * and applies bucket approval impacts to legislators who voted for the bill.
 *
 * ## Currency convention (v0.2.6)
 *
 * Enacted-law cost fields are denominated in the **owning country's local currency**:
 *
 * - `annualCostUsd` — legacy name; value is country-local (JPY for JP, GBP for UK, USD
 *   for US, etc.). Rename deferred to a follow-up schema migration.
 * - `gdpPerCapitaMultiplier × gdp` — GDP is already in country currency, so the product
 *   is country-local with no conversion needed.
 * - `annualCostPerCapita × population` — per-capita amount treated as country-local.
 *
 * `federalBudget.spending.byCategory[*]` and `federalBudget.revenue` are also in country
 * currency (see `src/lib/db/types/budget.ts`), so every enactment read/write here is
 * same-currency — no FX conversion needed inside this file.
 */

import { recordEuroAdoption } from "@/lib/currency/euro/adoption";
import { reconcileEnactedUKDevolution } from "@/lib/countries/uk/devolution/service";
import type { Db, ObjectId } from "mongodb";

import type { Bill, LegislationType, LegislationPolicyOption } from "@/lib/db/types/legislation";
import type { StateBill } from "@/lib/db/types/stateBill";
import type { StatePolicy } from "@/lib/db/types/statePolicy";
import type { EnactedLaw } from "@/lib/db/types/budget";
import { isPolicyProvision } from "@/lib/db/types/legislation";
import { COST_INCOME_ANCHORS } from "@/lib/politicalLegislation/costAnchors";
import { computeLawCost } from "@/lib/politicalLegislation/costEngine";
import { countryFiscalBase, regionFiscalBase } from "@/lib/politicalLegislation/fiscalBase";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import { recordAudit } from "@/lib/audit/recordAudit";

import { getNationalBudgetId } from "@/lib/bonds/sovereign";

import { applyElectoralLawProvision } from "@/lib/elections/electoralLaws";
import { applyPacContributionLawProvision } from "@/lib/pacs/contributionLaws";
import type {
  CentralBankIndependenceProvision,
  ConstitutionalReformProvision,
  EconomicSystemReformProvision,
  ElectoralLawProvision,
  PacContributionLawProvision,
  StimulusChecksProvision,
  UnionLawProvision,
} from "@/lib/db/types/legislation";
import { clampUnionLawBias } from "@/lib/labour/unionLaws";
import { applyEconomicSystemReformProvision } from "@/lib/economy/economicSystemReform";
import { applyConstitutionalReformProvision } from "@/lib/constitution/constitutionalReform";
import { applyStimulusChecksProvision } from "@/lib/stimulusChecks/enactment";
import { FOMC_COMMITTEE_COUNTRY_IDS } from "@/lib/db/types/centralBank";
import { getBankId } from "@/lib/centralBank/helpers";
import { seedFomcBoards } from "@/lib/centralBank/seedFomcBoard";
import { scrutinyAfterRevocation } from "@/lib/centralBank/independence";
import { createSystemNewsPost } from "@/lib/news";
import { validateFederalBudgetImpact } from "@/lib/budget/validation";
import { triggerDebtCeilingCrisis } from "@/lib/budget/debt";
import { recordEnactedLaw } from "@/lib/budget/enactedLaws";
import { sendCountryGameEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { generateDiscordEventCard } from "@/lib/discord/eventCard";
import { billChamberVoteSplits } from "@/lib/charts/voteSplitChart";
import { calculateShiftImpacts } from "@/lib/policyShiftImpacts";
import {
  invertImpactsForNay,
  partitionEnactedBillVoters,
} from "@/lib/legislature/rules/nayVoteApproval";
import { automationBucketImpacts, mergeBucketImpacts } from "@/lib/automationPolicy/rules";
import { regionalDefaultLevel } from "@/lib/politicalLegislation/regionalDefaults";
import { taxSliderRateLabel } from "@/lib/politicalLegislation/taxSlider";

import { getSelectedPolicyOption } from "@/lib/budget/costs";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CONFIGS, getCountryConfig } from "@/lib/constants/countries";
import {
  inferCountryIdFromStateId,
  resolveBillCountryId,
} from "@/lib/congress/resolveBillCountryId";
import { calculateStateSpending, syncFederalBudgetSpending } from "@/lib/budget/spending";
import { energyActionLimits } from "@/lib/stats/statDrift";
import { STAT_MIN } from "@/lib/stats/statsConstants";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { applyInternationalWithdrawalMeasure } from "@/lib/internationalOrganizations/withdrawalBills";
import { captureBillPassed } from "@/lib/analytics/billStatusAnalytics";
import {
  applySeparationBill,
  isBankingSeparationLegislationType,
  separationPolicyFromOptionId,
} from "@/lib/banking/separationBill";
import { applyResetLawBillEnactment } from "@/lib/resetLegislation/enactBill";
import { processUnionEndorsementBetrayals } from "@/lib/unions/endorsementBetrayal";
import { processCoalitionPactBillBreach } from "@/lib/coalitions/commands/coalitionPact";

import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

import { billsCollection } from "@/lib/db/repositories/bills";
import type { Document } from "mongodb";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";

import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { governorExecutiveOrdersCollection } from "@/lib/db/repositories/governorExecutiveOrders";
import { runtimeConfig } from "@/lib/config/runtime";
import { logger } from "@/lib/observability/logger";

type EnactableBill = Pick<
  Bill | StateBill,
  "_id" | "title" | "legislationTypeId" | "effectDirection" | "provisions" | "supplyPlan"
> & {
  stateId?: string;
  countryId?: CountryId;
  /** Bill category (e.g. "reunification") — used to skip the generic enacted webhook. */
  category?: string;
  sponsorId?: ObjectId | null;
  proposalPayerId?: ObjectId;
  proposedByGovernor?: StateBill["proposedByGovernor"];
  /** NPI spent at proposal time — refunded on passage */
  proposalNpiCost?: number;
  /** Action points spent at proposal time — refunded on passage */
  proposalActionCost?: number;
  // Votes from both chambers for federal bills
  votes?: Record<string, "for" | "against" | "abstain">;
  otherChamberVotes?: Record<string, "for" | "against" | "abstain">;
  /** Final override ballots also determine v2 demographic reactions. */
  vetoOverrideVotes?: Bill["vetoOverrideVotes"];
  overrideVotes?: StateBill["overrideVotes"];
  // Chamber + tally fields read by the Discord card's vote-split chart. The
  // lifecycle engine hands us the full bill document, so these are present on
  // real enactments even though the Pick above doesn't declare them.
  sponsorName?: string;
  originChamber?: Bill["originChamber"];
  currentChamber?: Bill["currentChamber"];
  presidentAction?: Bill["presidentAction"];
  votesFor?: number;
  votesAgainst?: number;
  votesAbstain?: number;
  otherChamberVotesFor?: number;
  otherChamberVotesAgainst?: number;
  otherChamberVotesAbstain?: number;
  voteSnapshot?: Bill["voteSnapshot"];
  otherChamberVoteSnapshot?: Bill["otherChamberVoteSnapshot"];
  overrideDisplaySnapshot?: Bill["overrideDisplaySnapshot"];
  /**
   * Attribution tag threaded onto the resulting `EnactedLaw` row.
   * Omitted for ordinary bills; set to "scotus_ruling" by the SCOTUS docket
   * turn processor when synthesizing a diverged-case enactment, or
   * "scotus_surprise_ruling" by the surprise-case turn processor, or
   * "uk_judicial_review_surprise" by the UK JR surprise turn.
   */
  source?: EnactedLaw["source"];
};

interface ProvisionData {
  legislationTypeId: string;
  policyOptionId?: string;
  effectDirection: number;
  economic?: number;
  social?: number;
  /** Tax-slider laws (ruling #16): the slider-chosen rate. */
  proposedRate?: number;
  policyOptionNameSnapshot?: string;
  currentPolicyOptionNameSnapshot?: string;
}

/** Record a signed national authorization and reconcile its monetary settlement. */
export async function applyEuroAdoptionProvision(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  billId: string
): Promise<void> {
  await recordEuroAdoption(db, countryId, currentTurn, billId);
}

/**
 * Central bank independence, enacted by law. Writes the explicit
 * `governmentControlled` flag (which always beats the historical default in
 * `src/lib/centralBank/governance.ts`). Granting independence also seeds the
 * bank's rate committee if it has none — the 1997 Bank of England Act created
 * the MPC in the same stroke. Revoking leaves any board doc in place but
 * dormant (the FOMC turn skips government-controlled banks), so restoring
 * independence later restores the same institution.
 */
export async function applyCentralBankIndependenceProvision(
  db: Db,
  provision: CentralBankIndependenceProvision,
  countryId: CountryId,
  currentTurn: number
): Promise<void> {
  // A proposal may predate accession. Its later enactment cannot reclaim
  // monetary authority or create a competing national policy committee.
  if ((await loadEuroMonetaryUnion(db))?.members[countryId]) {
    await afterCommit(db, () =>
      createSystemNewsPost(
        `${getCountryConfig(countryId)?.name ?? countryId} enacted a central-bank independence law, but rate-setting remains with the common euro authority.`,
        "legislation"
      )
    ).catch(() => {});
    return;
  }
  const governmentControlled = provision.action === "revoke";
  const banks = centralBanksCollection(db);
  const bankId = getBankId(countryId);

  // Revoking independence costs the institution credibility; otherwise
  // statute-taking is free. Granting refunds nothing, else grant-revoke
  // cycling would launder scrutiny.
  let revocationScrutiny: number | undefined;
  if (governmentControlled) {
    const bank = await banks.findOne({ _id: bankId }, { projection: { chairInfamy: 1 } });
    if (bank) revocationScrutiny = scrutinyAfterRevocation(bank);
  }

  await banks.updateOne(
    { _id: bankId },
    {
      $set: {
        governmentControlled,
        ...(revocationScrutiny !== undefined
          ? { chairInfamy: revocationScrutiny, resolveStreak: 0 }
          : {}),
        updatedAt: new Date(),
      },
    }
  );

  if (provision.action === "grant") {
    // Idempotent: only banks without a board (and not government-controlled,
    // which this bank no longer is) get seeded.
    await seedFomcBoards(db, currentTurn);
  }

  const bankName = getCountryConfig(countryId)?.centralBank.name ?? "central bank";
  const newsContent =
    provision.action === "grant"
      ? `The ${bankName} has been granted operational independence: rate-setting passes from the government to the bank${FOMC_COMMITTEE_COUNTRY_IDS.has(countryId) ? " and its policy committee" : "'s governor"}.`
      : `The ${bankName}'s operational independence has been revoked by law: rate-setting returns to the government, and markets have marked down what the bank's word is worth.`;
  await afterCommit(db, () => createSystemNewsPost(newsContent, "legislation")).catch(() => {});
}

/**
 * Called when a bill is enacted (signed into law or veto overridden).
 * Updates the active StatePolicy for each provision and records initial group reactions.
 */
export async function onBillEnacted(
  db: Db,
  bill: EnactableBill,
  currentTurn: number,
  knownLegislationTypes?: ReadonlyMap<string, LegislationType>
): Promise<void> {
  // Country-scoped national bills use pseudo-state ids (federal, uk_national, ca_national, …).
  const stateId = bill.stateId ?? "federal";
  const isNationalBill = inferCountryIdFromStateId(stateId) != null;
  let resolvedCountryPromise: Promise<CountryId> | undefined;
  const getResolvedCountry = (): Promise<CountryId> => {
    resolvedCountryPromise ??= resolveBillCountryId(db, bill as Bill);
    return resolvedCountryPromise;
  };

  // National budget gate (audit S6). onBillEnacted is the single choke-point
  // every national enactment path flows through (manual presidential sign,
  // pocket-sign, veto override, direct enactment), so run the federal budget
  // validation here and persist its outcome on the bill instead of letting the
  // timer paths silently skip it. The national gate is WARN-ONLY by design —
  // sovereign deficit spending is a deliberate lane — so validation never
  // blocks enactment; a debt-ceiling breach arms the debt-ceiling crisis
  // (idempotent upsert, so the manual-sign path's own trigger is harmless).
  if (isNationalBill && (bill.legislationTypeId || bill.provisions?.length)) {
    try {
      const budgetCountryId = inferCountryIdFromStateId(stateId) as CountryId;
      const validation = await validateFederalBudgetImpact(
        db,
        bill,
        getNationalBudgetId(budgetCountryId)
      );
      await billsCollection(db).updateOne(
        { _id: bill._id },
        {
          $set: {
            budgetValidation: {
              costAmount: validation.costAmount,
              newTotalSpending: validation.newTotalSpending,
              ...(validation.newDebt !== undefined ? { newDebt: validation.newDebt } : {}),
              ...(validation.warning ? { warning: validation.warning } : {}),
              validatedAt: new Date(),
            },
          },
        }
      );
      if (validation.warning === "DEBT_CEILING_EXCEEDED") {
        const budgetGateGameState = await gameStateCollection(db).findOne({ _id: "current" });
        await triggerDebtCeilingCrisis(
          db,
          budgetGateGameState?.currentYear ?? new Date().getFullYear()
        );
      }
    } catch (err) {
      // Validation is advisory on the national lane — never block enactment.
      logger.error("budgetGate", "National budget validation failed", err);
    }
  }

  // Country history: record enactments of national/federal-scope bills.
  // State-level bills are skipped to keep the country history table focused
  // on landmark laws rather than every local policy change.
  if (isNationalBill) {
    (async () => {
      const countryId = await getResolvedCountry();
      await recordCountryEvent(db, {
        countryId,
        turn: currentTurn,
        eventType: "bill_enacted",
        title: `Enacted: ${bill.title}`,
        billId: bill._id,
        billScope: "national",
        details: {
          sponsorId: bill.sponsorId?.toString(),
          legislationTypeId: bill.legislationTypeId,
        },
      });
    })().catch((err) => logger.error("countryHistory", "bill_enacted failed", err));
  }

  // Audit spine — single choke point for "a bill became law", regardless of
  // which caller reached it (direct presidential sign in
  // `presidentialBillAction.ts`, auto pocket-sign or veto-override enactment
  // in `billLifecycle.ts`). Fires for every enactment, including
  // provision-less/flavor bills, mirroring the country-history event above.
  await afterCommit(db, async () => {
    recordAudit({
      // Runs for both API-triggered (direct presidential sign) and turn-phase
      // (pocket-sign, veto-override) enactments — mirrors `emitTx`'s
      // `buildAuditEnvelope` convention (financialTxLog/emit.ts) of "system"
      // when the same hook serves multiple origins.
      source: "system",
      action: "bill.enact",
      category: "governance",
      subject: { type: "bill", id: bill._id, name: bill.title },
      refs: { billId: bill._id },
      meta: { stateId, isNationalBill },
      outcome: "ok",
    });
  });

  const stateCountryPrefix = stateId.includes("_") ? stateId.split("_", 1)[0] : undefined;
  await captureBillPassed({
    db,
    billId: bill._id.toString(),
    scope: isNationalBill ? "national" : "regional",
    nationId:
      bill.countryId ?? (isNationalBill ? inferCountryIdFromStateId(stateId) : stateCountryPrefix),
    turn: currentTurn,
  });

  await applyInternationalWithdrawalMeasure(db, bill as Bill, currentTurn);

  // V2 law provisions carry a server-authored, frozen fiscal and outcome
  // snapshot. Persist their program and department-authority transition before
  // legacy policy processing; the transactional receipt makes retries safe.
  await applyResetLawBillEnactment(db, bill, currentTurn);

  // Electoral law: franchise + registration access. Applied before the policy
  // provisions below because both are national gameState writes the demographic
  // and politics phases read next turn, and neither depends on provision state.
  const electoralLawProvisions = (bill.provisions ?? []).filter((p) => p.type === "electoral_law");
  if (electoralLawProvisions.length > 0) {
    const enactingCountryId = await getResolvedCountry();
    for (const p of electoralLawProvisions) {
      await applyElectoralLawProvision(db, p as ElectoralLawProvision, enactingCountryId, {
        turn: currentTurn,
        billId: bill._id.toString(),
      });
    }
  }

  // Euro adoption: record this country's vote; enable eurozone when all members adopt.
  if (bill.provisions?.some((p) => p.type === "euro_adoption")) {
    const enactingCountryId = await getResolvedCountry();
    await applyEuroAdoptionProvision(
      db,
      enactingCountryId as CountryId,
      currentTurn,
      bill._id.toString()
    );
  }

  // Central bank independence: grant/revoke rate-setting authority.
  const centralBankProvisions = (bill.provisions ?? []).filter(
    (p) => p.type === "central_bank_independence"
  );
  if (centralBankProvisions.length > 0) {
    const enactingCountryId = await getResolvedCountry();
    for (const p of centralBankProvisions) {
      await applyCentralBankIndependenceProvision(
        db,
        p as CentralBankIndependenceProvision,
        enactingCountryId as CountryId,
        currentTurn
      );
    }
  }

  // Economic system reform: legislate a target for the marketization dial.
  const economicReformProvisions = (bill.provisions ?? []).filter(
    (p) => p.type === "economic_system_reform"
  );
  if (economicReformProvisions.length > 0) {
    const enactingCountryId = await getResolvedCountry();
    for (const p of economicReformProvisions) {
      await applyEconomicSystemReformProvision(
        db,
        p as EconomicSystemReformProvision,
        enactingCountryId as CountryId,
        currentTurn,
        bill._id.toString()
      );
    }
  }

  // Constitutional reform: transition government form across constitutional systems.
  const constitutionalReformProvisions = (bill.provisions ?? []).filter(
    (p) => p.type === "constitutional_reform"
  );
  if (constitutionalReformProvisions.length > 0 && isNationalBill) {
    const enactingCountryId = await getResolvedCountry();
    for (const p of constitutionalReformProvisions) {
      await applyConstitutionalReformProvision(
        db,
        p as ConstitutionalReformProvision,
        enactingCountryId as CountryId,
        currentTurn,
        bill._id.toString()
      );
    }
  }

  // Legislative stimulus checks: start a temporary per-turn household disbursement schedule.
  const stimulusChecksProvisions = (bill.provisions ?? []).filter(
    (p) => p.type === "stimulus_checks"
  );
  if (stimulusChecksProvisions.length > 0 && isNationalBill) {
    const enactingCountryId = await getResolvedCountry();
    for (const p of stimulusChecksProvisions) {
      await applyStimulusChecksProvision(
        db,
        p as StimulusChecksProvision,
        enactingCountryId as CountryId,
        currentTurn,
        bill._id,
        bill.title
      );
    }
  }

  // PAC contribution laws: set national contribution caps and funding-source legality.
  const pacContributionLawProvisions = (bill.provisions ?? []).filter(
    (p) => p.type === "pac_contribution_law"
  );
  if (pacContributionLawProvisions.length > 0 && isNationalBill) {
    const enactingCountryId = await getResolvedCountry();
    for (const p of pacContributionLawProvisions) {
      await applyPacContributionLawProvision(
        db,
        p as PacContributionLawProvision,
        enactingCountryId as CountryId
      );
    }
  }

  // State-scope union law (e.g. State Right-to-Work / Collective Bargaining):
  // writes stateBudgets.unionLawBias without touching the federal budget.
  const stateUnionLawProvisions = !isNationalBill
    ? (bill.provisions ?? []).filter(
        (p): p is UnionLawProvision => p.type === "union_law" && p.banAction === undefined
      )
    : [];
  if (stateUnionLawProvisions.length > 0 && bill.stateId) {
    const enactingCountryId = await getResolvedCountry();
    const lastUnionLaw = stateUnionLawProvisions[stateUnionLawProvisions.length - 1]!;
    const stateIdUpper = bill.stateId.toUpperCase();
    const stateBudgetFilter =
      enactingCountryId === COUNTRY_CONFIGS.US.id
        ? {
            _id: stateIdUpper,
            $or: [{ countryId: enactingCountryId }, { countryId: { $exists: false } }],
          }
        : { _id: stateIdUpper, countryId: enactingCountryId };
    await stateBudgetsCollection(db).updateOne(stateBudgetFilter, {
      $set: { unionLawBias: clampUnionLawBias(lastUnionLaw.bias), updatedAt: new Date() },
    });
  }

  // Collect all provisions from the bill
  const provisions: ProvisionData[] = [];

  if (bill.provisions?.length) {
    for (const p of bill.provisions) {
      if (!isPolicyProvision(p)) continue;
      provisions.push({
        legislationTypeId: p.legislationTypeId,
        policyOptionId: p.policyOptionId,
        effectDirection: p.effectDirection,
        economic: p.economic,
        social: p.social,
        // Tax-slider laws: the chosen rate lives ONLY on the provision, with
        // no options ladder to recover it from. Dropping it makes the law inert:
        // the `provision.proposedRate !== undefined` guard in
        // `processProvisionEnactment` never fires and taxRates never move.
        proposedRate: p.proposedRate,
        policyOptionNameSnapshot: p.policyOptionNameSnapshot,
        currentPolicyOptionNameSnapshot: p.currentPolicyOptionNameSnapshot,
      });
    }
  } else if (bill.legislationTypeId && bill.effectDirection != null) {
    provisions.push({
      legislationTypeId: bill.legislationTypeId,
      effectDirection: bill.effectDirection,
    });
  }

  // Bail out only for truly-empty bills. Bills carrying only non-policy provisions
  // (tariffs, subsidies, end_subsidies) still need webhook + sponsor refund — those
  // provisions have already been applied via applyLegislationEffect.
  const supplyBill = bill.category === "appropriations" && bill.supplyPlan !== undefined;
  const billHasAnyContent =
    supplyBill ||
    (bill.provisions?.length ?? 0) > 0 ||
    (bill.legislationTypeId != null && bill.effectDirection != null);
  if (!billHasAnyContent) return;

  // Batch fetch legislation types for the policy provisions (empty list is a no-op).
  const uniqueLegTypeIds = [...new Set(provisions.map((p) => p.legislationTypeId))];
  const knownTypesAreComplete =
    knownLegislationTypes != null && uniqueLegTypeIds.every((id) => knownLegislationTypes.has(id));
  const legTypes = knownTypesAreComplete
    ? uniqueLegTypeIds.map((id) => knownLegislationTypes.get(id) as LegislationType)
    : uniqueLegTypeIds.length
      ? await legislationTypesCollection(db)
          .find({ _id: { $in: uniqueLegTypeIds } })
          .toArray()
      : [];
  const legTypeMap = new Map<string, LegislationType>(
    legTypes.map((lt) => [lt._id, lt] as [string, LegislationType])
  );

  // Fetch fiscal year from game state
  const gameState = await gameStateCollection(db).findOne({ _id: "current" });
  const fiscalYear = gameState?.currentYear ?? new Date().getFullYear();

  // Partition Aye and Nay voters across chambers and override ballots
  const { forVoters, againstVoters } = partitionEnactedBillVoters(bill);

  const resolvedCountry = await getResolvedCountry();
  // UK-only bucket routing hook (unchanged behavior for non-UK)
  const billCountryId = resolvedCountry ?? undefined;

  const nationalScopeCountry = inferCountryIdFromStateId(stateId);
  const policyScope: "national" | "state" = isNationalBill ? "national" : "state";

  // Process each policy provision and record enacted law if it has a budget cost.
  // Tariff/subsidy provisions are intentionally absent here — they've already been
  // routed through applyTariffProvision / applySubsidyProvision upstream.
  for (const provision of provisions) {
    const lt = legTypeMap.get(provision.legislationTypeId);
    await processProvisionEnactment(
      db,
      bill._id,
      stateId,
      policyScope,
      provision,
      legTypeMap,
      currentTurn,
      forVoters,
      againstVoters,
      billCountryId,
      bill
    );

    // Record enacted law with dynamic cost metadata from the selected policy option.
    if (lt) {
      const policyOption = getSelectedPolicyOption(lt, provision);
      const scope = isNationalBill ? "national" : "state";
      // Political-legislation v2 (spec §5.1): revenue-bearing options carry
      // annualRevenueV2 on the record so the from-scratch lawRevenue recompute
      // keeps the line alive across re-enactments (audit pass 1 finding).
      let annualRevenueV2: number | undefined;
      const v2Model = policyOption?.costModelV2;
      if (v2Model?.gdpRevenueFraction && billCountryId && billCountryId in COST_INCOME_ANCHORS) {
        const v2Base =
          isNationalBill || !bill.stateId
            ? await countryFiscalBase(db, billCountryId)
            : await regionFiscalBase(db, bill.stateId);
        annualRevenueV2 = computeLawCost(
          { name: "", description: "", ...v2Model },
          v2Base,
          billCountryId as LawCountryId,
          null
        ).revenue;
      }
      await recordEnactedLaw(
        db,
        bill as Bill,
        lt,
        fiscalYear,
        scope,
        isNationalBill ? undefined : bill.stateId,
        policyOption,
        annualRevenueV2,
        bill.source
      );
    }
  }

  // Sync federal budget spending so newly-enacted spending laws are reflected
  // immediately. Tax bills are handled in applyTaxRateChange (revenue + surplus
  // only); this covers the spending side for all national bills.
  if (isNationalBill && nationalScopeCountry && !supplyBill) {
    await syncFederalBudgetSpending(db, nationalScopeCountry);
  } else if (!isNationalBill && bill.stateId && !supplyBill && resolvedCountry) {
    const hasNonTaxStatePolicy = provisions.some((provision) => {
      const lt = legTypeMap.get(provision.legislationTypeId);
      return lt != null && !lt.taxRateChange && !lt.taxSlider;
    });
    if (hasNonTaxStatePolicy) {
      await syncStateBudgetSpending(db, bill.stateId.toUpperCase(), resolvedCountry);
    }
  }

  // Binding coalition pact red-line breach detection (best-effort, non-throwing)
  if (isNationalBill) {
    await processCoalitionPactBillBreach(db, bill, resolvedCountry ?? undefined, currentTurn);
  }

  // Record policy reactions for all provisions

  // Union endorsement betrayal backlash (non-throwing, isolated helper).
  await processUnionEndorsementBetrayals(db, bill, billCountryId, currentTurn);

  // Refund proposal costs to the sponsor (capped at action cap; NPI has no hard cap)
  const proposalPayerId =
    bill.proposalPayerId ?? bill.proposedByGovernor?.characterId ?? bill.sponsorId;
  if (proposalPayerId && (bill.proposalNpiCost || bill.proposalActionCost)) {
    const sponsor = await charactersCollection(db).findOne(
      { _id: proposalPayerId },
      { projection: { actions: 1, nationalInfluence: 1, stats: 1 } }
    );
    if (sponsor) {
      const refundNpi = bill.proposalNpiCost ?? 0;
      const refundActions = bill.proposalActionCost ?? 0;
      const updatedFields: { updatedAt: Date; actions?: number } = { updatedAt: new Date() };
      if (refundActions > 0) {
        const energyCap = energyActionLimits(sponsor.stats?.energy ?? STAT_MIN).cap;
        updatedFields.actions = Math.min(energyCap, (sponsor.actions ?? 0) + refundActions);
      }
      const updateOp: Record<string, unknown> = {
        $set: updatedFields,
      };
      if (refundNpi > 0) {
        updateOp.$inc = { nationalInfluence: refundNpi };
      }
      await charactersCollection(db).updateOne({ _id: proposalPayerId }, updateOp);
    }
  }

  // Discord notification (fire-and-forget)
  const locationLabel = (() => {
    if (nationalScopeCountry && countryHasFeature("ukLib", resolvedCountry)) return "Westminster";
    if (nationalScopeCountry && countryHasFeature("usLib", resolvedCountry)) return "Federal";
    if (nationalScopeCountry && countryHasFeature("deLib", resolvedCountry)) return "Bundestag";
    if (nationalScopeCountry && countryHasFeature("jpLib", resolvedCountry)) return "Kokkai";
    if (nationalScopeCountry) return getCountryConfig(resolvedCountry).name;
    return bill.stateId || "Federal";
  })();
  const countryLabel = countryHasFeature("usLib", resolvedCountry)
    ? "USA"
    : countryHasFeature("ukLib", resolvedCountry)
      ? "UK"
      : countryHasFeature("deLib", resolvedCountry)
        ? "Germany"
        : countryHasFeature("jpLib", resolvedCountry)
          ? "Japan"
          : getCountryConfig(resolvedCountry).name;

  // Build policy domain label from the first provision's legislation type
  const firstLegType =
    provisions.length > 0 ? legTypeMap.get(provisions[0].legislationTypeId) : undefined;
  const policyLabel = firstLegType?.policyDomain
    ? firstLegType.policyDomain.charAt(0).toUpperCase() + firstLegType.policyDomain.slice(1)
    : undefined;

  // Build URL: national bills deep-link to shared bill page; subnational → state legislature hub
  const baseUrl = runtimeConfig.publicBaseUrlOrDefault();
  const billUrl =
    nationalScopeCountry != null
      ? `${baseUrl}/congress/bills/${bill._id.toString()}`
      : bill.stateId
        ? `${baseUrl}/state/${bill.stateId}/legislature`
        : `${baseUrl}/congress/bills/${bill._id.toString()}`;

  const embedFields: { name: string; value: string; inline?: boolean }[] = [];
  if (policyLabel) {
    embedFields.push({ name: "Policy", value: policyLabel, inline: true });
  }
  embedFields.push({
    name: "View Bill",
    value: `[Open in A House Divided](${billUrl})`,
    inline: true,
  });

  // Reunification consent bills post their own bespoke referendum-process events
  // (see referendumWebhooks); skip the generic "Bill Enacted" notice to avoid a
  // duplicate post for the same event.
  if (bill.category !== "reunification" && bill.category !== "independence") {
    await afterCommit(db, async () => {
      const enactmentScopeLabel = isNationalBill ? "Federal" : "Regional";
      const voteSplit = billChamberVoteSplits(
        bill,
        resolvedCountry ?? "US",
        isNationalBill ? "national" : "regional"
      );
      const cardMetadata = [
        "Bill enacted",
        ...(policyLabel ? [policyLabel] : []),
        ...(bill.sponsorName ? [`Sponsor: ${bill.sponsorName}`] : []),
      ];
      const cardUrl = await generateDiscordEventCard(
        {
          eyebrow: `${countryLabel} · ${locationLabel}`,
          title: bill.title,
          summary: "Signed into law",
          metadata: cardMetadata,
          voteSplit,
          tone: "positive",
        },
        `bill-enacted-${bill._id.toString()}`
      );
      afterCommit(db, () =>
        sendCountryGameEvent(resolvedCountry ?? "US", {
          title: `${enactmentScopeLabel} bill enacted: ${bill.title}`,
          description: cardUrl
            ? `[View the enacted bill](${billUrl})`
            : `**${bill.title}** was signed into law.`,
          color: DISCORD_COLORS.billEnacted,
          fields: cardUrl ? undefined : embedFields,
          image: cardUrl ? { url: cardUrl } : undefined,
          url: billUrl,
          footer: { text: `${countryLabel} · ${locationLabel}` },
          timestamp: new Date().toISOString(),
        })
      ).catch(() => {});
    });
  }
}

/** Recompute stateBudgets.spending immediately after enacting a non-tax state bill. */
async function syncStateBudgetSpending(
  db: Db,
  stateId: string,
  countryId: CountryId
): Promise<void> {
  const readFilter =
    countryId === COUNTRY_CONFIGS.US.id
      ? { _id: stateId, $or: [{ countryId }, { countryId: { $exists: false } }] }
      : { _id: stateId, countryId };
  const budget = await stateBudgetsCollection(db).findOne(readFilter);
  if (!budget) return;
  const spending = await calculateStateSpending(db, budget.stateId ?? stateId, countryId, budget);
  if (spending.total === 0) return;
  const surplus = (budget.revenue?.total ?? 0) - spending.total;
  const writeFilter = { _id: budget._id, countryId: budget.countryId ?? { $exists: false } };
  await stateBudgetsCollection(db).updateOne(writeFilter, {
    $set: { spending, surplus, updatedAt: new Date() },
  });
}

/**
 * Process a single provision and create/update the StatePolicy record.
 * Also applies bucket approval impacts to legislators who voted FOR (100%)
 * or AGAINST (inverted at 50% weight) the enacted bill.
 */
async function processProvisionEnactment(
  db: Db,
  billId: ObjectId,
  stateId: string,
  scope: "national" | "state",
  provision: ProvisionData,
  legTypeMap: Map<string, LegislationType>,
  currentTurn: number,
  forVoters: string[],
  againstVoters: string[],
  countryId?: string,
  ballots: V2BillBallots = {}
): Promise<void> {
  const lt = legTypeMap.get(provision.legislationTypeId);

  // Find the matching policy option and its index
  let policyOption: LegislationPolicyOption | undefined;
  let newPolicyIndex = 3; // Default to center (index 3 in 0-6 range)
  const exactRateValidated =
    provision.proposedRate !== undefined &&
    (Boolean(lt?.taxSlider) ||
      (Boolean(lt?.taxRateChange) &&
        provision.policyOptionNameSnapshot === taxSliderRateLabel(provision.proposedRate) &&
        typeof provision.currentPolicyOptionNameSnapshot === "string"));

  if (exactRateValidated && provision.proposedRate !== undefined && lt?.policyOptions?.length) {
    const ratedOptions = lt.policyOptions
      .map((option, index) => ({ option, index }))
      .filter(
        (entry): entry is { option: LegislationPolicyOption & { rate: number }; index: number } =>
          typeof entry.option.rate === "number" && Number.isFinite(entry.option.rate)
      );
    if (ratedOptions.length > 0) {
      newPolicyIndex = ratedOptions.reduce((nearest, candidate) =>
        Math.abs(candidate.option.rate - provision.proposedRate!) <
        Math.abs(nearest.option.rate - provision.proposedRate!)
          ? candidate
          : nearest
      ).index;
    }
  } else if (lt?.policyOptions?.length) {
    // Prefer policyOptionId lookup (reliable), fall back to effectDirection matching
    let matchIndex = -1;
    if (provision.policyOptionId) {
      matchIndex = lt.policyOptions.findIndex((opt) => opt.id === provision.policyOptionId);
    }
    if (matchIndex === -1) {
      matchIndex = lt.policyOptions.findIndex(
        (opt) => opt.effectDirection === provision.effectDirection
      );
    }

    if (matchIndex !== -1) {
      newPolicyIndex = matchIndex;
      policyOption = lt.policyOptions[matchIndex];
    } else {
      // No exact match found, use center option if available
      const centerIndex = Math.floor(lt.policyOptions.length / 2);
      policyOption = lt.policyOptions[centerIndex];
      newPolicyIndex = centerIndex;
    }
  }

  // Get old policy index before updating
  const oldPolicy = await statePoliciesCollection(db).findOne({
    stateId,
    legislationTypeId: provision.legislationTypeId,
  });
  // Default a missing prior policy to the CENTER OF THIS TYPE'S OPTIONS (not the
  // hardcoded 3, which is out of bounds for any type with <4 options). An
  // out-of-bounds index makes optionScores[oldIndex] undefined, which drops
  // calculateShiftImpacts onto the legacy bare-index path that inverts every
  // bucket-approval sign for right→left-ordered option sets. Clamping keeps
  // it on the curated-score path so signs stay correct.
  const optionCount = lt?.policyOptions?.length ?? 0;
  const centerIndex = optionCount ? Math.floor(optionCount / 2) : 3;
  // A region with no row for a new-generation `both` law sits at level 0 — what
  // getEnactedLevel reports to the engine, and what the propose modal now
  // previews the shift from. Falling through to the centre scored the approval
  // swing as 2 -> 3 instead of 0 -> 3, so the enacted outcome contradicted the
  // preview its own voters were shown. National scope keeps the centre: those
  // rows ARE seeded, so a missing one is a different problem.
  const regionalDefault =
    scope === "state" ? regionalDefaultLevel(provision.legislationTypeId) : undefined;
  const rawOldIndex = oldPolicy?.policyOptionIndex ?? regionalDefault ?? centerIndex;
  const oldPolicyIndex = optionCount
    ? Math.max(0, Math.min(optionCount - 1, rawOldIndex))
    : rawOldIndex;

  // Determine economic and social values
  // Priority: provision overrides > policy option values > defaults
  const economic = provision.economic ?? policyOption?.economic ?? 0;
  const social = provision.social ?? policyOption?.social ?? 0;
  const effectDirection = provision.effectDirection ?? policyOption?.effectDirection ?? 0;

  // Create the StatePolicy record. `scope` is required by the policy API
  // (statePolicies.find({ scope: "national" })) — omitting it hides enacted
  // policies from /api/country/[code]/policy, which is how JP legislation
  // silently stopped appearing on the JP National Policy page.
  const statePolicy: Omit<StatePolicy, "_id"> = {
    scope,
    stateId,
    // Region ids are globally unique today, but the (stateId, legislationTypeId)
    // key says nothing about the country; stamp it so a future seed that reuses
    // an abbreviation, or a country merge, cannot collide two countries' rows.
    countryId: countryId ?? inferCountryIdFromStateId(stateId) ?? undefined,
    legislationTypeId: provision.legislationTypeId,
    // Slider laws have no options ladder — keep the provision's rate-encoded
    // "rate:<value>" id so the enacted rate is readable from statePolicies.
    policyOptionId: policyOption?.id ?? provision.policyOptionId ?? "unknown",
    policyOptionIndex: newPolicyIndex,
    enactedAt: new Date(),
    enactedTurn: currentTurn,
    enactedByBillId: billId,
    enactedBy: { kind: "bill", id: billId },
    economic,
    social,
    effectDirection,
  };

  // If a prior executive order set this same policy, mark it superseded so
  // the order's turn-phase doesn't try to revert the bill's effect.
  const priorPolicy = await statePoliciesCollection(db).findOne({
    stateId,
    legislationTypeId: provision.legislationTypeId,
  });
  if (priorPolicy?.enactedBy?.kind === "order") {
    await governorExecutiveOrdersCollection<Document>(db).updateOne(
      { _id: priorPolicy.enactedBy.id, status: "active" },
      {
        $set: {
          status: "superseded",
          supersededByBillId: billId,
          updatedAt: new Date(),
        },
      }
    );
  }

  // Upsert into statePolicies collection keyed by (stateId, legislationTypeId)
  await statePoliciesCollection(db).updateOne(
    { stateId, legislationTypeId: provision.legislationTypeId },
    { $set: statePolicy },
    { upsert: true }
  );
  if (stateId === "uk_national" && provision.legislationTypeId === "uk_devolution_local_powers") {
    await reconcileEnactedUKDevolution(db, new Date());
  }

  const taxChange = lt?.taxRateChange ?? lt?.taxSlider;
  const selectedRate = exactRateValidated ? provision.proposedRate : policyOption?.rate;
  const corporateTaxType =
    taxChange?.taxType === "domesticCorporateTax"
      ? "domesticCorporateTax"
      : taxChange?.taxType === "foreignCorporateTax"
        ? "foreignCorporateTax"
        : null;
  const corporateRateHandled = corporateTaxType !== null && selectedRate !== undefined;
  if (
    corporateRateHandled &&
    taxChange &&
    lt &&
    !(taxChange.scope === "state" && inferCountryIdFromStateId(stateId) != null)
  ) {
    const corporateCountry = (countryId ??
      lt.countryScope?.toUpperCase() ??
      COUNTRY_CONFIGS.US.id) as CountryId;
    await applyCorporateTaxBillChange(
      db,
      {
        billId: billId.toString(),
        legislationTypeId: lt._id,
        countryId: corporateCountry,
        scope: taxChange.scope,
        stateId,
        taxType: corporateTaxType,
        proposedRate: selectedRate,
        turn: currentTurn,
        ballots,
      },
      (transactionDb) =>
        applyTaxRateChange(transactionDb, lt, selectedRate, stateId, 0, corporateCountry)
    );
  } else if (taxChange && selectedRate !== undefined && lt) {
    await applyTaxRateChange(db, lt, selectedRate, stateId);
  }

  // Banking separation: write bankingLaws.<countryId>.separation (reusable law).
  if (isBankingSeparationLegislationType(provision.legislationTypeId) && countryId) {
    const separation = separationPolicyFromOptionId(policyOption?.id ?? provision.policyOptionId);
    if (separation) {
      await applySeparationBill(
        db,
        countryId as CountryId,
        separation,
        billId.toString(),
        currentTurn
      );
    }
  }

  // Calculate and apply bucket approval impacts based on policy shift
  if (
    !corporateRateHandled &&
    lt?.policyDomain &&
    (forVoters.length > 0 || againstVoters.length > 0)
  ) {
    const impacts = mergeBucketImpacts(
      calculateShiftImpacts(
        lt.policyDomain,
        oldPolicyIndex,
        newPolicyIndex,
        countryId,
        // Curated position scores → correct shift direction even for right→left-ordered
        // option sets (all tax brackets, some CN/DE/JP types). Without these the bare
        // index flips every approval sign (e.g. libertarians "approve" a 50% income tax).
        lt.policyOptions?.map((o) => (o.economic ?? 0) + (o.social ?? 0))
      ),
      // The automation laws also move the buckets they help or tax.
      automationBucketImpacts(lt._id, oldPolicyIndex, newPolicyIndex)
    );

    if (Object.keys(impacts).length > 0) {
      if (forVoters.length > 0) {
        await applyBucketImpactsToVoters(db, forVoters, impacts);
      }
      if (againstVoters.length > 0) {
        const nayImpacts = invertImpactsForNay(impacts);
        if (Object.keys(nayImpacts).length > 0) {
          await applyBucketImpactsToVoters(db, againstVoters, nayImpacts);
        }
      }
    }
  }
}
