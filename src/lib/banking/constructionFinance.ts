import { createHash, randomUUID } from "node:crypto";
import { ObjectId, type Db, type Document, type Filter } from "mongodb";
import type { BankLoan } from "@/lib/db/types/bank";
import type { Corporation, CorporateSector, SectorBuildOrder } from "@/lib/db/types/corporation";
import { loadBankingSnapshot } from "./snapshot";
import { loadBorrowerSnapshot } from "./lending";
import { quoteConstructionFinance } from "./rules/constructionFinance";
import {
  isValidConstructionBuildClaim,
  type ConstructionBuildClaim,
} from "./rules/constructionBuild";
import { reviveObjectIds, settleTransition } from "./settlementJournal";
import { oid } from "./rules/boundary";
import { settleReservedConstruction } from "./constructionSettlement";
import { prepareConstructionBuildEffects } from "./constructionBuildEffects";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { BankingSnapshot, BorrowerSnapshot } from "./rules/boundary";
import type { BankingPolicySnapshot } from "./rules/policy";
import {
  validatePreloadedConstructionFundingContext,
  type PreloadedConstructionFundingContext,
} from "./constructionFundingContext";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { releaseCompletedConstructionFunding } from "./constructionFundingLease";
import {
  acquireConstructionAdmission,
  releaseConstructionAdmission,
} from "./constructionAdmission";
import { unprotectedConstructionPropertyFilter } from "./rules/constructionProperty";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { isDuplicateKeyError } from "@/lib/api/errors";

export type {
  ConstructionFundingBankCorporation,
  PreloadedConstructionFundingContext,
} from "./constructionFundingContext";

export type ConstructionFinanceResult =
  { ok: true; pending: boolean; loanId: string; claimId: string } | { ok: false; error: string };

interface ConstructionFinanceRequest {
  db: Db;
  enabled: boolean;
  sector: CorporateSector;
  corporation: Corporation;
  bankId: ObjectId;
  requestId: string;
  principal: number;
  termTurns: number;
  constructionCostLocal: number;
  collateralCostLocal: number;
  maximumCostLocal: number;
  maximumRatePercent?: number;
  order: SectorBuildOrder;
  /** A selected pair from the NPP turn's batched lender and borrower reads. */
  preloadedFundingContext?: PreloadedConstructionFundingContext;
  preloadedExistingClaim?: { constructionFinancing?: ConstructionBuildClaim };
  buildContext?: {
    destinationCurrency: CurrencyCode | null;
  };
}

type RequestFailure = Extract<ConstructionFinanceResult, { ok: false }>;
type PreparedConstruction =
  | RequestFailure
  | { ok: true; claim: ConstructionBuildClaim; reservation?: Filter<CorporateSector> };

async function prepareConstructionRequest(
  input: ConstructionFinanceRequest
): Promise<PreparedConstruction> {
  if (!input.enabled) return { ok: false, error: "Construction finance is not enabled" };
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(input.requestId))
    return { ok: false, error: "A valid construction request ID is required" };
  const { db, sector, corporation } = input;
  if (!sector.corporationId.equals(corporation._id) || sector.forSale)
    return { ok: false, error: "The borrower does not own an available construction site" };
  const claimId = `${sector._id.toHexString()}:${input.requestId}`;
  const loanId = new ObjectId(
    createHash("sha256")
      .update(`construction:${corporation._id.toHexString()}:${claimId}`)
      .digest("hex")
      .slice(0, 24)
  );
  const existing =
    input.preloadedExistingClaim ??
    (await corporateSectorsCollection(db).findOne(
      { _id: sector._id },
      { projection: { constructionFinancing: 1 } }
    ));
  let claim: ConstructionBuildClaim | undefined = existing?.constructionFinancing;
  if (claim && claim.claimId !== claimId && !["released", "cancelled"].includes(claim.status))
    return { ok: false, error: "Repay or cancel the sector's existing construction finance first" };
  if (claim?.claimId !== claimId) {
    if (!Number.isFinite(input.maximumCostLocal)) {
      return { ok: false, error: "Get a valid construction quote before financing this build" };
    }
    if (input.maximumCostLocal < input.constructionCostLocal) {
      return {
        ok: false,
        error: `Construction cost (${input.constructionCostLocal.toLocaleString()}) exceeds your quoted maximum (${input.maximumCostLocal.toLocaleString()}). Refresh the quote and retry.`,
      };
    }
    const previousClaimId = claim?.claimId;
    if (
      previousClaimId &&
      (sector.buildQueue ?? []).some((order) => order.constructionClaimId === previousClaimId)
    )
      return {
        ok: false,
        error: "Finish or cancel the previous financed build before financing another",
      };
    if ((sector.buildQueue?.length ?? 0) >= 20)
      return { ok: false, error: "The construction queue is full" };
    let bankSnapshot: BankingSnapshot;
    let bankCorporation: Pick<Corporation, "_id" | "bankCharter">;
    let borrowerSnapshot: BorrowerSnapshot;
    let fundingPolicy: BankingPolicySnapshot;
    if (input.preloadedFundingContext) {
      const context = input.preloadedFundingContext;
      const error = validatePreloadedConstructionFundingContext(context, {
        bankId: input.bankId,
        borrowerId: corporation._id,
        borrowerCurrency: resolveCorpLiquidCurrencyCode(corporation),
      });
      if (error) return { ok: false, error };
      if (context.turn !== input.order.startTurn)
        return { ok: false, error: "Construction order turn does not match the funding snapshot" };
      bankSnapshot = context.bankSnapshot;
      bankCorporation = context.bankCorporation;
      borrowerSnapshot = context.borrowerSnapshot;
      fundingPolicy = context.policy;
    } else {
      const loaded = await loadBankingSnapshot(db, input.bankId);
      if (!loaded?.snapshot.charter || !loaded.corporation.bankCharter)
        return { ok: false, error: "An active lending bank is required" };
      const borrower = await loadBorrowerSnapshot(
        db,
        loaded.corporation.bankCharter,
        loaded.snapshot.currency,
        { type: "corporation", id: corporation._id },
        loaded.snapshot.turn
      );
      if ("error" in borrower) return { ok: false, error: borrower.error };
      bankSnapshot = loaded.snapshot;
      bankCorporation = loaded.corporation;
      borrowerSnapshot = borrower.snapshot;
      fundingPolicy = loaded.snapshot.policy;
    }
    if (
      bankCorporation.bankCharter?.status !== "active" ||
      !fundingPolicy.privateBanking ||
      !fundingPolicy.treasuryCashLedger ||
      !fundingPolicy.constructionFinance
    )
      return { ok: false, error: "Construction funding prerequisites are not enabled" };
    const quote = quoteConstructionFinance({
      enabled: true,
      bank: { ...bankSnapshot, charter: { ...bankSnapshot.charter!, requireApproval: true } },
      borrower: borrowerSnapshot,
      loanId: loanId.toHexString(),
      claimId,
      sectorId: sector._id.toHexString(),
      principal: input.principal,
      termTurns: input.termTurns,
      constructionCostLocal: input.constructionCostLocal,
      collateralCostLocal: input.collateralCostLocal,
      borrowerCashLocal: corporation.liquidCapital,
    });
    if (!quote.allowed) return { ok: false, error: quote.error };
    if (
      input.maximumRatePercent !== undefined &&
      (!Number.isFinite(input.maximumRatePercent) || input.maximumRatePercent < quote.ratePercent)
    )
      return { ok: false, error: "The lender's rate exceeds the reviewed quote" };
    const prepared = input.buildContext
      ? await prepareConstructionBuildEffects({
          db,
          enabled: true,
          sector,
          claimId,
          borrowerId: String(corporation._id),
          loanId: String(loanId),
          turn: bankSnapshot.turn,
          currency: bankSnapshot.currency,
          feeLocal: input.constructionCostLocal - input.collateralCostLocal,
          destinationCurrency: input.buildContext.destinationCurrency,
        })
      : null;
    if (prepared && !prepared.ok) return { ok: false, error: prepared.error };
    claim = {
      claimId,
      loanId: loanId.toHexString(),
      bankId: input.bankId.toHexString(),
      charteredTurn: bankSnapshot.charter!.charteredTurn,
      borrowerId: corporation._id.toHexString(),
      currency: bankSnapshot.currency,
      constructionCostLocal: input.constructionCostLocal,
      collateralCostLocal: input.collateralCostLocal,
      borrowerContributionLocal: quote.borrowerContribution,
      principal: quote.principal,
      proceedsLocal: quote.proceeds,
      termTurns: input.termTurns,
      ratePercent: quote.ratePercent,
      order: input.order,
      ...(prepared?.ok ? { effects: prepared.value } : {}),
      approvalRequired: bankCorporation.bankCharter.requireApproval === true,
      requestTransition: quote.transition,
      status: "awaiting_approval",
      escrowLocal: 0,
      admissionToken: randomUUID(),
    };
    if (!isValidConstructionBuildClaim(claim))
      return { ok: false, error: "Construction quote is incomplete" };
    return {
      ok: true,
      claim,
      reservation: {
        _id: sector._id,
        corporationId: corporation._id,
        stateId: sector.stateId,
        sectorType: sector.sectorType,
        forSale: null,
        ...(sector.strategyId
          ? { strategyId: sector.strategyId }
          : {
              $or: [{ strategyId: { $exists: false } }, { strategyId: { $type: "null" } }],
            }),
        $and: [
          unprotectedConstructionPropertyFilter(),
          {
            $or: [
              { buildQueue: sector.buildQueue ?? [] },
              ...(!sector.buildQueue?.length
                ? [{ buildQueue: { $exists: false } }, { buildQueue: { $type: "null" as const } }]
                : []),
            ],
          },
          {
            $or: [
              { constructionFinancing: { $exists: false } },
              {
                "constructionFinancing.status": { $in: ["released", "cancelled"] },
                "constructionFinancing.escrowLocal": 0,
              },
            ],
          },
        ],
      },
    };
  }
  return { ok: true, claim };
}

/** Called after the command has authenticated the borrower and priced its build. */
export async function requestConstructionFinance(
  input: ConstructionFinanceRequest
): Promise<ConstructionFinanceResult> {
  const prepared = await prepareConstructionRequest(input);
  if (!prepared.ok) return prepared;
  const { db, corporation } = input;
  const { claim, reservation } = prepared;
  const { claimId } = claim;
  if (reservation) {
    if (
      !(await acquireConstructionAdmission(db, {
        token: claim.admissionToken!,
        loanId: claim.loanId,
        turn: claim.requestTransition!.turn,
      }))
    )
      return { ok: false, error: "Construction admission is disabled or closing" };
    const reserved = await corporateSectorsCollection(db).updateOne(reservation, {
      $set: { constructionFinancing: claim },
    });
    if (reserved.matchedCount !== 1) {
      await releaseConstructionAdmission(db, claim.admissionToken);
      return { ok: false, error: "The sector changed while reserving construction finance" };
    }
  }
  if (
    !claim?.requestTransition ||
    claim.bankId !== input.bankId.toHexString() ||
    claim.borrowerId !== corporation._id.toHexString()
  )
    return { ok: false, error: "Construction request does not match its original quote" };
  if (["cancelled", "released"].includes(claim.status))
    return { ok: false, error: "This construction request has ended; use a new request ID" };
  if (claim.status === "building") {
    if (!(await releaseCompletedConstructionFunding(db, claim)))
      return { ok: false, error: "Construction funding is incomplete" };
    return { ok: true, pending: false, loanId: claim.loanId, claimId };
  }
  const requested = await settleTransition(db, claim.requestTransition);
  if (requested.error || !["applied", "replayed"].includes(requested.status))
    return { ok: false, error: requested.error ?? "Construction loan request is pending recovery" };
  if (claim.approvalRequired && claim.status === "awaiting_approval") {
    await releaseConstructionAdmission(db, claim.admissionToken);
    return { ok: true, pending: true, loanId: claim.loanId, claimId };
  }
  return approveConstructionFinance(
    db,
    new ObjectId(claim.bankId),
    new ObjectId(claim.loanId),
    true,
    input.preloadedFundingContext
  );
}

class ConstructionBatchConflict extends Error {}

/** Atomically publish each fresh sector claim, pending loan and request journal. */
export async function publishConstructionFinanceRequests(
  db: Db,
  requests: readonly ConstructionFinanceRequest[]
): Promise<Map<ConstructionFinanceRequest, () => Promise<ConstructionFinanceResult>>> {
  const published = new Map<ConstructionFinanceRequest, () => Promise<ConstructionFinanceResult>>();
  // Fallback callers may already own a transaction. A refused batch must roll back independently.
  if (!db.client || boundSession(db)) return published;
  const seen = new Set<string>();
  const eligible = requests.filter((request) => {
    const sectorId = String(request.sector._id);
    const first = !seen.has(sectorId);
    seen.add(sectorId);
    return (
      first &&
      request.preloadedFundingContext &&
      request.preloadedExistingClaim &&
      request.preloadedExistingClaim.constructionFinancing?.claimId !==
        `${sectorId}:${request.requestId}` &&
      request.constructionCostLocal === request.collateralCostLocal
    );
  });
  const prepared = await Promise.all(eligible.map(prepareConstructionRequest));
  const rows = prepared.flatMap((result, index) => {
    const request = eligible[index]!;
    if (!result.ok) {
      published.set(request, async () => result);
      return [];
    }
    const { claim, reservation } = result;
    const transition = claim.requestTransition;
    const projection = transition?.projections[0];
    if (
      !reservation ||
      !transition ||
      transition.kind !== "named_loan_request" ||
      transition.legs.length !== 0 ||
      transition.projections.length !== 1 ||
      projection?.collection !== "bankLoans" ||
      !projection.insert ||
      projection.filter ||
      projection.update ||
      projection.inserts ||
      projection.pipelineUpdate
    )
      return [];
    const loan = reviveObjectIds(projection.insert);
    if (!(loan._id instanceof ObjectId)) return [];
    const loanDecisionRef: Pick<BankLoan, "_id" | "constructionDecision"> = {
      _id: loan._id,
    };
    // Auto-approved claims must be discoverable by recovery as soon as the batch commits.
    if (!claim.approvalRequired) {
      claim.status = "funding";
      loan.constructionDecision = "approve";
      loanDecisionRef.constructionDecision = "approve";
    }
    return [{ request, claim, reservation, transition, projection, loan, loanDecisionRef }];
  });
  if (!rows.length) return published;

  try {
    await withSessionDb(db, async (db) => {
      const now = new Date();
      const config = gameConfigCollection(db);
      const admitted = await config.updateOne(
        {
          _id: "default",
          privateBankingEnabled: true,
          treasuryCashLedgerEnabled: true,
          bankConstructionFinanceEnabled: true,
          bankConstructionAdmissionClosing: { $ne: true },
        },
        {
          $push: {
            bankConstructionAdmissions: {
              $each: rows.map(({ claim, transition }) => ({
                token: claim.admissionToken!,
                loanId: claim.loanId,
                turn: transition.turn,
              })),
            },
          },
        }
      );
      if (admitted.matchedCount !== 1) throw new ConstructionBatchConflict();

      const reserved = await corporateSectorsCollection(db).bulkWrite(
        rows.map(({ reservation, claim }) => ({
          updateOne: { filter: reservation, update: { $set: { constructionFinancing: claim } } },
        })),
        { ordered: false }
      );
      if (reserved.matchedCount !== rows.length) throw new ConstructionBatchConflict();

      await bankLoansCollection<Document>(db).insertMany(
        rows.map(({ loan }) => loan),
        { ordered: false }
      );
      await bankMoneyMovesCollection<{ _id: string } & Record<string, unknown>>(db).insertMany(
        rows.map(({ transition, projection }) => ({
          _id: transition.key,
          kind: transition.kind,
          transitionKind: transition.kind,
          turn: transition.turn,
          currency: transition.currency,
          event: transition.event,
          status: "applied",
          legs: [],
          projections: [
            {
              receiptProtocol: "protected_v1",
              collection: projection.collection,
              note: projection.note,
              claimedAt: now,
              appliedAt: now,
              applied: true,
              projection,
            },
          ],
          createdAt: now,
          completedAt: now,
          projectionsCompletedAt: now,
        })),
        { ordered: false }
      );
      const pendingTokens = rows.flatMap(({ claim }) =>
        claim.approvalRequired ? [claim.admissionToken!] : []
      );
      if (pendingTokens.length) {
        await config.updateOne(
          { _id: "default" },
          { $pull: { bankConstructionAdmissions: { token: { $in: pendingTokens } } } }
        );
      }
    });
  } catch (error) {
    if (!(error instanceof ConstructionBatchConflict) && !isDuplicateKeyError(error)) throw error;
    // Open claims or decisions owned by a concurrent command use the ordinary replay path.
    return published;
  }

  for (const { request, claim, loanDecisionRef } of rows) {
    published.set(request, async () =>
      claim.approvalRequired
        ? { ok: true, pending: true, loanId: claim.loanId, claimId: claim.claimId }
        : approveReservedConstructionFinance(
            db,
            request.bankId,
            loanDecisionRef,
            request.sector._id,
            claim,
            request.preloadedFundingContext,
            true
          )
    );
  }
  return published;
}

/** Approval and rejection share an exclusive loan decision before any funding. */
export async function approveConstructionFinance(
  db: Db,
  bankId: ObjectId,
  loanId: ObjectId,
  enabled: boolean,
  preloadedFundingContext?: PreloadedConstructionFundingContext
): Promise<ConstructionFinanceResult> {
  if (!enabled) return { ok: false, error: "Construction finance is not enabled" };
  const loans = bankLoansCollection(db);
  const loan = await loans.findOne({ _id: loanId, bankCorporationId: bankId });
  const collateral = loan?.constructionCollateral;
  if (!loan || !collateral || loan.constructionDecision === "reject")
    return { ok: false, error: "This construction loan is unavailable" };
  const sector = await corporateSectorsCollection(db).findOne(
    { _id: collateral.sectorId },
    { projection: { constructionFinancing: 1 } }
  );
  const claim = sector?.constructionFinancing;
  if (
    !sector ||
    !claim ||
    claim.claimId !== collateral.claimId ||
    claim.bankId !== bankId.toHexString()
  )
    return { ok: false, error: "The construction site no longer has this claim" };
  return approveReservedConstructionFinance(
    db,
    bankId,
    loan,
    sector._id,
    claim,
    preloadedFundingContext
  );
}

async function approveReservedConstructionFinance(
  db: Db,
  bankId: ObjectId,
  loan: Pick<BankLoan, "_id" | "constructionDecision">,
  sectorId: ObjectId,
  claim: ConstructionBuildClaim,
  preloadedFundingContext?: PreloadedConstructionFundingContext,
  admissionAlreadyAcquired = false
): Promise<ConstructionFinanceResult> {
  if (claim.status === "building") {
    if (!(await releaseCompletedConstructionFunding(db, claim)))
      return { ok: false, error: "Construction funding is incomplete" };
    return { ok: true, pending: false, loanId: claim.loanId, claimId: claim.claimId };
  }
  const loaded = preloadedFundingContext
    ? {
        snapshot: preloadedFundingContext.bankSnapshot,
        corporation: preloadedFundingContext.bankCorporation,
      }
    : await loadBankingSnapshot(db, bankId);
  if (
    !loaded?.corporation.bankCharter ||
    loaded.snapshot.charter?.charteredTurn !== claim.charteredTurn
  )
    return { ok: false, error: "The lender charter changed before construction approval" };
  let borrowerSnapshot: BorrowerSnapshot;
  if (preloadedFundingContext) {
    const error = validatePreloadedConstructionFundingContext(preloadedFundingContext, {
      bankId,
      borrowerId: new ObjectId(claim.borrowerId),
      borrowerCurrency: claim.currency,
    });
    if (error) return { ok: false, error };
    borrowerSnapshot = preloadedFundingContext.borrowerSnapshot;
  } else {
    const borrower = await loadBorrowerSnapshot(
      db,
      loaded.corporation.bankCharter,
      loaded.snapshot.currency,
      { type: "corporation", id: new ObjectId(claim.borrowerId) },
      loaded.snapshot.turn
    );
    if ("error" in borrower) return { ok: false, error: borrower.error };
    borrowerSnapshot = borrower.snapshot;
  }
  if (!loan.constructionDecision) {
    const claimed = await bankLoansCollection(db).updateOne(
      { _id: loan._id, status: "pending", constructionDecision: { $exists: false } },
      { $set: { constructionDecision: "approve" } }
    );
    if (claimed.matchedCount !== 1)
      return { ok: false, error: "Another construction loan decision already owns this request" };
  }
  if (claim.status === "awaiting_approval") {
    await corporateSectorsCollection(db).updateOne(
      {
        _id: sectorId,
        "constructionFinancing.claimId": claim.claimId,
        "constructionFinancing.status": "awaiting_approval",
      },
      { $set: { "constructionFinancing.status": "funding" } }
    );
  }
  const result = await settleReservedConstruction({
    db,
    enabled: true,
    sectorId,
    bank: loaded.snapshot,
    borrower: borrowerSnapshot,
    cashWitnessContext: preloadedFundingContext?.cashWitnessContext,
    admissionAlreadyAcquired,
  });
  return result.ok
    ? { ok: true, pending: false, loanId: claim.loanId, claimId: claim.claimId }
    : result;
}

/** A rejection can release only an unfunded claim, after owning the loan decision. */
export async function rejectConstructionFinance(
  db: Db,
  bankId: ObjectId,
  loanId: ObjectId,
  enabled: boolean,
  reason?: string
): Promise<ConstructionFinanceResult> {
  if (!enabled) return { ok: false, error: "Construction finance is not enabled" };
  const loans = bankLoansCollection(db);
  const loan = await loans.findOne({ _id: loanId, bankCorporationId: bankId });
  const collateral = loan?.constructionCollateral;
  if (!loan || !collateral || loan.constructionDecision === "approve")
    return { ok: false, error: "Construction approval already owns this request" };
  if (!loan.constructionDecision) {
    const owned = await loans.updateOne(
      {
        _id: loanId,
        bankCorporationId: bankId,
        status: "pending",
        constructionDecision: { $exists: false },
      },
      { $set: { constructionDecision: "reject" } }
    );
    if (owned.matchedCount !== 1)
      return { ok: false, error: "Another construction decision owns this request" };
  }
  const sector = await corporateSectorsCollection(db).findOne(
    { _id: collateral.sectorId },
    { projection: { constructionFinancing: 1 } }
  );
  const claim = sector?.constructionFinancing;
  if (!claim || claim.claimId !== collateral.claimId || claim.bankId !== bankId.toHexString())
    return { ok: false, error: "The construction site no longer has this claim" };
  if (claim.status === "cancelled" && loan.status === "rejected") {
    await releaseConstructionAdmission(db, claim.admissionToken);
    return { ok: true, pending: false, loanId: claim.loanId, claimId: claim.claimId };
  }
  if (
    claim.status !== "awaiting_approval" ||
    claim.escrowLocal !== 0 ||
    claim.loanFunded ||
    claim.borrowerContributionPaid
  )
    return { ok: false, error: "Funded construction cannot be rejected" };
  const settled = await settleTransition(db, {
    key: `construction:${claim.claimId}:reject`,
    kind: "construction_rejected",
    turn: claim.order.startTurn,
    currency: claim.currency,
    legs: [],
    projections: [
      {
        collection: "bankLoans",
        filter: {
          _id: oid(loanId.toHexString()),
          status: "pending",
          constructionDecision: "reject",
        },
        update: {
          $set: {
            status: "rejected",
            decisionTurn: claim.order.startTurn,
            rejectedReason: (reason ?? "").trim().slice(0, 280),
          },
        },
        note: "Reject the unfunded construction loan",
      },
      {
        collection: "corporateSectors",
        filter: {
          _id: oid(collateral.sectorId.toHexString()),
          "constructionFinancing.claimId": claim.claimId,
          "constructionFinancing.status": "awaiting_approval",
          "constructionFinancing.escrowLocal": 0,
        },
        update: { $set: { "constructionFinancing.status": "cancelled" } },
        note: "Release the unfunded construction site",
      },
    ],
    event: { kind: "loan.rejected", command: "construction.reject", subjectId: claim.loanId },
  });
  if (!settled.error && ["applied", "replayed"].includes(settled.status))
    await releaseConstructionAdmission(db, claim.admissionToken);
  return !settled.error && ["applied", "replayed"].includes(settled.status)
    ? { ok: true, pending: false, loanId: claim.loanId, claimId: claim.claimId }
    : { ok: false, error: settled.error ?? "Construction rejection is pending recovery" };
}

/**
 * Withdraw an unfunded construction request because its site is changing
 * hands. A request still awaiting the lender has moved no money and queued no
 * capacity, so it cannot block an ownership change: the claim is cancelled and
 * the cancelled copy returned so the caller treats the site as unclaimed. A
 * claim the lender is already funding, or one that has moved cash, is returned
 * unchanged and keeps refusing. Safe to call twice: a cancelled claim is
 * simply returned.
 */
export async function withdrawUnfundedConstructionRequest(
  db: Db,
  sector: Pick<CorporateSector, "constructionFinancing">,
  reason: string
): Promise<{ ok: true; claim: ConstructionBuildClaim | undefined } | { ok: false; error: string }> {
  const claim = sector.constructionFinancing;
  if (!claim || claim.status !== "awaiting_approval") return { ok: true, claim };
  if (
    claim.escrowLocal !== 0 ||
    claim.loanFunded ||
    claim.borrowerContributionPaid ||
    (claim.cancellation && claim.cancellation.cleanupCompleted !== true)
  )
    return {
      ok: false,
      error:
        "A construction loan request on this site is still waiting on the bank. Wait for the decision or withdraw the request first.",
    };
  if (!ObjectId.isValid(claim.bankId) || !ObjectId.isValid(claim.loanId))
    return {
      ok: false,
      error: "This site's construction loan record is settling. Try again next turn.",
    };
  const result = await rejectConstructionFinance(
    db,
    new ObjectId(claim.bankId),
    new ObjectId(claim.loanId),
    true,
    reason
  );
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, claim: { ...claim, status: "cancelled" } };
}

/** Finish approved claims left by earlier turns without approving a new loan. */
export async function recoverConstructionFunding(
  db: Db,
  turn: number
): Promise<Array<{ key: string; error: string }>> {
  const sectors = corporateSectorsCollection(db);
  const unfinished = await sectors
    .find(
      {
        "constructionFinancing.status": { $in: ["awaiting_approval", "funding", "building"] },
        "constructionFinancing.requestTransition.turn": { $lt: turn },
        "constructionFinancing.fundingCleanupCompleted": { $ne: true },
      },
      { projection: { constructionFinancing: 1 } }
    )
    .limit(200)
    .toArray();
  const failures: Array<{ key: string; error: string }> = [];
  for (const sector of unfinished) {
    const claim = sector.constructionFinancing;
    if (!claim || !ObjectId.isValid(claim.loanId) || !ObjectId.isValid(claim.bankId)) continue;
    const loan = await bankLoansCollection(db).findOne(
      { _id: new ObjectId(claim.loanId) },
      { projection: { constructionDecision: 1 } }
    );
    // A pending lender decision is not authority to disburse.
    if (loan?.constructionDecision !== "approve") continue;
    const result = await approveConstructionFinance(
      db,
      new ObjectId(claim.bankId),
      new ObjectId(claim.loanId),
      true
    );
    if (!result.ok) {
      const current = await sectors.findOne(
        { _id: sector._id },
        {
          projection: { constructionFinancing: 1 },
        }
      );
      if (current?.constructionFinancing?.status !== "cancelled")
        failures.push({ key: `construction:${claim.claimId}:funding`, error: result.error });
    }
  }
  return failures;
}
