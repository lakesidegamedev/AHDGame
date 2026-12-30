import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { getReferendumCollection } from "@/lib/db/collections/referendum";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { CONVERSION_WINDOW_TURNS } from "@/lib/constants/referendum";
import {
  DEFAULT_EXIT_TERMS,
  EXIT_NEGOTIATION_WINDOW_TURNS,
  validateExitTerms,
  type ExitSide,
  type ExitNegotiationState,
  type ExitTerms,
} from "@/lib/referendum/rules/exitNegotiation";
import {
  SOVEREIGNTY_CRISIS_SETTLED_COOLDOWN,
  resolveCrisisPair,
  type NationalCrisisChoice,
  type RegionalCrisisChoice,
  type SovereigntyCrisisState,
} from "@/lib/referendum/rules/sovereigntyCrisis";
import {
  createIndependenceConsentBill,
  createReunificationConsentBills,
} from "@/lib/referendum/reunificationBills";
import { applyCrisisConsequences } from "@/lib/referendum/crisisConsequences";
import { recordWireEvent } from "@/lib/referendum/wire";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import { sovereigntyMemberRegionIds } from "@/lib/referendum/rules/sovereigntyRegions";

export type { ExitSide };

export interface NegotiateExitInput {
  referendumId: string;
  side: ExitSide;
  action: "propose" | "counter" | "accept" | "withdraw";
  expectedRevision?: number;
  terms?: ExitTerms;
  /** Supplied by the turn processor, whose turn is ahead of the stored one. */
  currentTurn?: number;
}

export async function negotiateExit(
  db: Db,
  input: NegotiateExitInput
): Promise<{ status: number; body: Record<string, unknown> }> {
  return withSessionDb(db, (tx) => negotiateExitInTx(tx, input));
}

async function negotiateExitInTx(
  db: Db,
  input: NegotiateExitInput
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!ObjectId.isValid(input.referendumId)) {
    return { status: 400, body: { error: "Invalid referendum ID." } };
  }
  const refs = getReferendumCollection(db);
  const ref = await refs.findOne({ _id: new ObjectId(input.referendumId) });
  if (!ref) return { status: 404, body: { error: "Referendum not found." } };
  if (ref.status !== "negotiating") {
    return { status: 409, body: { error: "Referendum is not in exit negotiations." } };
  }
  const currentTurn = input.currentTurn ?? (await getCurrentTurn(db));
  const current = ref.exitNegotiation ?? {
    status: "open" as const,
    revision: 0,
    deadlineTurn: currentTurn + EXIT_NEGOTIATION_WINDOW_TURNS,
    proposedBy: input.side,
    acceptedBy: {},
    terms: DEFAULT_EXIT_TERMS,
  };
  if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
    return { status: 409, body: { error: "Negotiation terms changed. Refresh and retry." } };
  }

  const now = new Date();
  if (input.action === "withdraw") {
    const next: ExitNegotiationState = { ...current, status: "withdrawn" };
    await refs.updateOne(
      { _id: ref._id, status: "negotiating" },
      { $set: { exitNegotiation: next, status: "cancelled", updatedAt: now } }
    );
    return { status: 200, body: { exitNegotiation: next, status: "cancelled" } };
  }

  if (input.action === "propose" || input.action === "counter") {
    if (!input.terms) return { status: 400, body: { error: "Exit terms are required." } };
    const checked = validateExitTerms(input.terms);
    if (!checked.ok) return { status: 400, body: { error: checked.error } };
    const nextRevision = current.revision + 1;
    const next: ExitNegotiationState = {
      status: "open",
      revision: nextRevision,
      deadlineTurn: Math.max(current.deadlineTurn, currentTurn + EXIT_NEGOTIATION_WINDOW_TURNS),
      proposedBy: input.side,
      acceptedBy:
        input.side === "regional"
          ? { regionalRevision: nextRevision }
          : { nationalRevision: nextRevision },
      terms: checked.terms,
    };
    await refs.updateOne(
      { _id: ref._id, status: "negotiating" },
      { $set: { exitNegotiation: next, updatedAt: now } }
    );
    await recordWireEvent(db, {
      referendumId: ref._id!,
      countryId: ref.countryId,
      regionId: ref.regionId,
      turn: currentTurn,
      kind: "consent",
      summary: `${input.side === "regional" ? "Regional" : "National"} government submitted exit terms revision ${nextRevision}.`,
    }).catch(() => {});
    return { status: 200, body: { exitNegotiation: next } };
  }

  // Accept current revision; if both sides match, lock terms onto consent bill(s).
  const acceptedBy = {
    ...current.acceptedBy,
    ...(input.side === "regional"
      ? { regionalRevision: current.revision }
      : { nationalRevision: current.revision }),
  };
  const agreed =
    current.revision > 0 &&
    acceptedBy.regionalRevision === current.revision &&
    acceptedBy.nationalRevision === current.revision;
  const next: ExitNegotiationState = {
    ...current,
    acceptedBy,
    status: agreed ? "agreed" : "open",
  };

  if (!agreed) {
    await refs.updateOne(
      { _id: ref._id, status: "negotiating" },
      { $set: { exitNegotiation: next, updatedAt: now } }
    );
    return { status: 200, body: { exitNegotiation: next, agreed: false } };
  }

  const refWithTerms = { ...ref, exitNegotiation: next };
  const bills =
    ref.kind === "reunification"
      ? await createReunificationConsentBills(db, refWithTerms, currentTurn)
      : {
          ...(await createIndependenceConsentBill(db, refWithTerms, currentTurn)),
          dailBillId: null,
        };
  const deadline = currentTurn + CONVERSION_WINDOW_TURNS;
  await refs.updateOne(
    { _id: ref._id, status: "negotiating", "exitNegotiation.revision": current.revision },
    {
      $set: {
        status: "actuating",
        exitNegotiation: next,
        conversionDeadlineTurn: deadline,
        westminsterBillId: bills.westminsterBillId,
        dailBillId: bills.dailBillId,
        // A second round of consent votes is announced on its own.
        westminsterBillAnnounced: false,
        dailBillAnnounced: false,
        updatedAt: now,
      },
    }
  );
  await recordWireEvent(db, {
    referendumId: ref._id!,
    countryId: ref.countryId,
    regionId: ref.regionId,
    turn: currentTurn,
    kind: "consent",
    summary: `Agreed exit terms revision ${next.revision} sent to parliament for consent voting.`,
  }).catch(() => {});
  return { status: 200, body: { exitNegotiation: next, agreed: true, status: "actuating" } };
}

export interface RespondCrisisInput {
  referendumId: string;
  side: ExitSide;
  choice: NationalCrisisChoice | RegionalCrisisChoice;
  /** Null when the government is run by the game. */
  actorCharacterId: string | null;
  currentTurn?: number;
}

export async function respondSovereigntyCrisis(
  db: Db,
  input: RespondCrisisInput
): Promise<{ status: number; body: Record<string, unknown> }> {
  return withSessionDb(db, (tx) => respondSovereigntyCrisisInTx(tx, input));
}

async function respondSovereigntyCrisisInTx(
  db: Db,
  input: RespondCrisisInput
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!ObjectId.isValid(input.referendumId)) {
    return { status: 400, body: { error: "Invalid referendum ID." } };
  }
  const refs = getReferendumCollection(db);
  const ref = await refs.findOne({ _id: new ObjectId(input.referendumId) });
  if (!ref) return { status: 404, body: { error: "Referendum not found." } };
  if (ref.status !== "crisis" || !ref.sovereigntyCrisis) {
    return { status: 409, body: { error: "Referendum is not in an active sovereignty crisis." } };
  }
  const currentTurn = input.currentTurn ?? (await getCurrentTurn(db));
  const existing = ref.sovereigntyCrisis;
  const nationalChoice =
    input.side === "national" ? (input.choice as NationalCrisisChoice) : existing.nationalChoice;
  const regionalChoice =
    input.side === "regional" ? (input.choice as RegionalCrisisChoice) : existing.regionalChoice;
  const resolution = resolveCrisisPair({
    nationalChoice,
    regionalChoice,
    currentEscalation: existing.escalationLevel,
  });

  // A standoff that escalates starts a fresh round, so one stale answer cannot
  // be matched against every later one.
  const nextRound = resolution.outcome === "escalated";
  const { nationalChoice: _national, regionalChoice: _regional, ...carried } = existing;
  const nextCrisis: SovereigntyCrisisState = {
    ...carried,
    ...(!nextRound && nationalChoice ? { nationalChoice } : {}),
    ...(!nextRound && regionalChoice ? { regionalChoice } : {}),
    escalationLevel: resolution.nextEscalation,
    resolvedOutcome: resolution.outcome,
    responses: [
      ...existing.responses,
      {
        side: input.side,
        choice: input.choice,
        turn: currentTurn,
        actorCharacterId: input.actorCharacterId,
      },
    ].slice(-20),
  };

  const now = new Date();
  if (resolution.outcome !== "pending") {
    await applyCrisisConsequences(db, ref, resolution, currentTurn);
    await recordWireEvent(db, {
      referendumId: ref._id!,
      countryId: ref.countryId,
      regionId: ref.regionId,
      turn: currentTurn,
      kind: "consent",
      summary: resolution.summary,
    }).catch(() => {});
  }
  if (resolution.outcome === "reopen_negotiation") {
    const nextNeg: ExitNegotiationState = {
      status: "open",
      revision: (ref.exitNegotiation?.revision ?? 0) + 1,
      deadlineTurn: currentTurn + EXIT_NEGOTIATION_WINDOW_TURNS,
      proposedBy: input.side,
      acceptedBy: {},
      terms: ref.exitNegotiation?.terms ?? DEFAULT_EXIT_TERMS,
    };
    await refs.updateOne(
      { _id: ref._id, status: "crisis" },
      {
        $set: {
          status: "negotiating",
          exitNegotiation: nextNeg,
          sovereigntyCrisis: nextCrisis,
          updatedAt: now,
        },
      }
    );
    return {
      status: 200,
      body: { outcome: resolution.outcome, status: "negotiating", resolution },
    };
  }

  if (resolution.outcome === "autonomy_settlement") {
    const members = sovereigntyMemberRegionIds(ref.regionId);
    await macroMetricsCollection<MacroMetricsDoc>(db).updateMany(
      { _id: { $in: members } },
      { $min: { "independenceDesire.value": 35 }, $set: { lastUpdated: now } }
    );
    await refs.updateOne(
      { _id: ref._id, status: "crisis" },
      {
        $set: {
          status: "settled",
          sovereigntyCrisis: nextCrisis,
          cooldownReadyAtTurn: currentTurn + SOVEREIGNTY_CRISIS_SETTLED_COOLDOWN,
          updatedAt: now,
        },
      }
    );
    return { status: 200, body: { outcome: resolution.outcome, status: "settled", resolution } };
  }

  if (resolution.outcome === "confirming_ballot") {
    await refs.updateOne(
      { _id: ref._id, status: "crisis" },
      {
        $set: {
          status: "campaigning",
          campaignOpenTurn: currentTurn,
          campaignCloseTurn: currentTurn + 24,
          sovereigntyCrisis: nextCrisis,
          // The count only runs on a ballot with no result, and the new vote
          // needs its own talks and consent bills.
          result: null,
          westminsterBillId: null,
          dailBillId: null,
          conversionDeadlineTurn: null,
          westminsterBillAnnounced: false,
          dailBillAnnounced: false,
          updatedAt: now,
        },
        $unset: { exitNegotiation: "" },
      }
    );
    return {
      status: 200,
      body: { outcome: resolution.outcome, status: "campaigning", resolution },
    };
  }

  await refs.updateOne(
    { _id: ref._id, status: "crisis" },
    { $set: { sovereigntyCrisis: nextCrisis, updatedAt: now } }
  );
  return { status: 200, body: { outcome: resolution.outcome, status: "crisis", resolution } };
}
