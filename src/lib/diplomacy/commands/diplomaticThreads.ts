import { ObjectId, type Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { CommodityType } from "@/lib/constants/commodities";
import type {
  BilateralPactDoc,
  BilateralStandingDoc,
  DiplomaticThreadDoc,
  DiplomaticThreadIntent,
  UltimatumConsequence,
} from "@/lib/db/types/diplomacy";
import { bilateralPactsCollection } from "@/lib/db/repositories/bilateralPacts";
import { bilateralStandingCollection } from "@/lib/db/repositories/bilateralStanding";
import { diplomaticThreadsCollection } from "@/lib/db/repositories/diplomaticThreads";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { createSystemNewsPost } from "@/lib/news";
import { imposeEmbargo, liftEmbargo } from "@/lib/trade/commands/embargoCommands";
import { sanitizeDiplomaticText } from "@/lib/antagonist/rules/sanitizer";
import { logWireEvent } from "@/lib/wireEvent";
import {
  BILATERAL_PACT_DEFAULT_TURNS,
  HIGH_PROFILE_THREAD_INTENTS,
  canonicalPairKey,
  clampStandingScore,
  standingDeltaForIntent,
  standingDeltaForResponse,
  validateThreadPayload,
} from "../rules/diplomaticThreads";

function countryName(id: CountryId): string {
  return COUNTRY_CONFIGS[id]?.name ?? id;
}

export async function adjustBilateralStanding(
  db: Db,
  a: CountryId,
  b: CountryId,
  delta: number,
  turn: number,
  counters?: Partial<
    Pick<
      BilateralStandingDoc,
      "ultimataFired" | "pactsSigned" | "pactsBroken" | "protestsCount" | "lendLeaseTransfers"
    >
  >
): Promise<void> {
  if (a === b) return;
  const { id, countryA, countryB } = canonicalPairKey(a, b);
  const col = bilateralStandingCollection<BilateralStandingDoc>(db);
  const existing = await col.findOne({ _id: id });
  const nextScore = clampStandingScore((existing?.score ?? 0) + delta);
  const now = new Date();
  await col.updateOne(
    { _id: id },
    {
      $set: {
        countryA,
        countryB,
        score: nextScore,
        lastUpdatedTurn: turn,
        updatedAt: now,
      },
      $inc: {
        ultimataFired: counters?.ultimataFired ?? 0,
        pactsSigned: counters?.pactsSigned ?? 0,
        pactsBroken: counters?.pactsBroken ?? 0,
        protestsCount: counters?.protestsCount ?? 0,
        lendLeaseTransfers: counters?.lendLeaseTransfers ?? 0,
      },
    },
    { upsert: true }
  );
}

export async function sendDiplomaticThread(
  db: Db,
  params: {
    fromCountry: CountryId;
    toCountry: CountryId;
    actorId: string;
    actorName: string;
    intent: DiplomaticThreadIntent;
    subject: string;
    body: string;
    currentTurn: number;
    deadlineTurns?: number;
    ultimatumConsequence?: UltimatumConsequence | null;
    conflictId?: string;
    organizationId?: string;
    now?: Date;
  }
): Promise<{ ok: true; thread: DiplomaticThreadDoc } | { ok: false; error: string }> {
  const checked = validateThreadPayload({
    fromCountry: params.fromCountry,
    toCountry: params.toCountry,
    intent: params.intent,
    subject: params.subject,
    body: params.body,
    currentTurn: params.currentTurn,
    deadlineTurns: params.deadlineTurns,
    ultimatumConsequence: params.ultimatumConsequence,
  });
  if (!checked.ok) return checked;

  const now = params.now ?? new Date();
  const thread: DiplomaticThreadDoc = {
    _id: new ObjectId(),
    fromCountry: params.fromCountry,
    toCountry: params.toCountry,
    createdByActorId: params.actorId,
    createdByName: params.actorName,
    intent: params.intent,
    subject: checked.value.subject,
    body: checked.value.body,
    status: "open",
    createdTurn: params.currentTurn,
    deadlineTurn: checked.value.deadlineTurn,
    ultimatumConsequence: checked.value.ultimatumConsequence,
    resolutionNote: null,
    resolvedTurn: null,
    ...(params.conflictId ? { conflictId: params.conflictId } : {}),
    ...(params.organizationId ? { organizationId: params.organizationId } : {}),
    replies: [],
    createdAt: now,
    updatedAt: now,
  };

  await diplomaticThreadsCollection<DiplomaticThreadDoc>(db).insertOne(thread);
  await adjustBilateralStanding(
    db,
    params.fromCountry,
    params.toCountry,
    standingDeltaForIntent(params.intent),
    params.currentTurn,
    params.intent === "protest" ? { protestsCount: 1 } : undefined
  );

  if (HIGH_PROFILE_THREAD_INTENTS.has(params.intent)) {
    const label = params.intent.replace(/_/g, " ");
    const headline = `${countryName(params.fromCountry)} sends ${label} to ${countryName(params.toCountry)}: ${thread.subject}`;
    await logWireEvent("country_brief", headline);
    if (params.intent === "ultimatum") {
      await createSystemNewsPost(
        `${thread.body}\n\nDeadline: Turn ${thread.deadlineTurn} (auto-fires: ${thread.ultimatumConsequence?.kind.replace(/_/g, " ")}).`,
        "executive",
        { title: headline, db }
      );
    }
  }

  return { ok: true, thread };
}

export async function respondDiplomaticThread(
  db: Db,
  params: {
    threadId: string;
    responderCountry: CountryId;
    actorId: string;
    actorName: string;
    action: "reply" | "accept" | "reject" | "withdraw";
    body: string;
    currentTurn: number;
    now?: Date;
  }
): Promise<
  { ok: true; status: DiplomaticThreadDoc["status"]; note: string } | { ok: false; error: string }
> {
  if (!ObjectId.isValid(params.threadId)) {
    return { ok: false, error: "Invalid diplomatic thread id." };
  }
  const bodyCheck = sanitizeDiplomaticText(params.body, { minLength: 1, maxLength: 1200 });
  if (!bodyCheck.ok) {
    return { ok: false, error: `Invalid reply text (${bodyCheck.rejectedReason ?? "safety"}).` };
  }

  const col = diplomaticThreadsCollection<DiplomaticThreadDoc>(db);
  const thread = await col.findOne({ _id: new ObjectId(params.threadId) });
  if (!thread) return { ok: false, error: "Diplomatic thread not found." };
  if (thread.status !== "open") {
    return { ok: false, error: `Thread is already ${thread.status}.` };
  }

  const isSender = thread.fromCountry === params.responderCountry;
  const isRecipient = thread.toCountry === params.responderCountry;
  if (!isSender && !isRecipient) {
    return { ok: false, error: "Your country is not a party to this diplomatic thread." };
  }
  if (params.action === "withdraw" && !isSender) {
    return { ok: false, error: "Only the sending country can withdraw an open thread." };
  }
  if ((params.action === "accept" || params.action === "reject") && !isRecipient) {
    return { ok: false, error: "Only the receiving country can accept or reject this thread." };
  }

  const now = params.now ?? new Date();
  const nextStatus: DiplomaticThreadDoc["status"] =
    params.action === "accept"
      ? "accepted"
      : params.action === "reject"
        ? "rejected"
        : params.action === "withdraw"
          ? "withdrawn"
          : "open";

  const reply = {
    id: new ObjectId().toString(),
    authorCountry: params.responderCountry,
    authorActorId: params.actorId,
    authorName: params.actorName,
    action: params.action,
    body: bodyCheck.sanitized,
    turn: params.currentTurn,
    createdAt: now,
  };

  let note = "Reply recorded.";
  if (nextStatus === "accepted") {
    if (thread.intent === "non_aggression_pact" || thread.intent === "bilateral_defense_pact") {
      const { countryA, countryB } = canonicalPairKey(thread.fromCountry, thread.toCountry);
      const pact: BilateralPactDoc = {
        _id: new ObjectId(),
        kind: thread.intent,
        countryA,
        countryB,
        sourceThreadId: thread._id,
        signedTurn: params.currentTurn,
        expiresTurn: params.currentTurn + BILATERAL_PACT_DEFAULT_TURNS,
        status: "active",
        createdAt: now,
        updatedAt: now,
      };
      await bilateralPactsCollection<BilateralPactDoc>(db).insertOne(pact);
      await adjustBilateralStanding(
        db,
        thread.fromCountry,
        thread.toCountry,
        standingDeltaForResponse(thread.intent, "accept"),
        params.currentTurn,
        { pactsSigned: 1 }
      );
      note = `Signed ${thread.intent.replace(/_/g, " ")} through turn ${pact.expiresTurn}.`;
      await logWireEvent(
        "country_brief",
        `${countryName(countryA)} and ${countryName(countryB)} signed a ${thread.intent.replace(/_/g, " ")}.`
      );
    } else if (thread.intent === "sanctions_relief_offer") {
      const embargo = await tradeEmbargoesCollection(db).findOne({
        sourceCountry: thread.fromCountry,
        targetCountry: thread.toCountry,
        $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: params.currentTurn } }],
      });
      if (embargo) {
        await liftEmbargo(db, embargo._id, thread.fromCountry);
        note = "Accepted sanctions relief and lifted active embargo.";
      } else {
        note = "Accepted sanctions relief offer (no active ministerial embargo to lift).";
      }
      await adjustBilateralStanding(
        db,
        thread.fromCountry,
        thread.toCountry,
        standingDeltaForResponse(thread.intent, "accept"),
        params.currentTurn
      );
    } else {
      await adjustBilateralStanding(
        db,
        thread.fromCountry,
        thread.toCountry,
        standingDeltaForResponse(thread.intent, "accept"),
        params.currentTurn
      );
      note = `Accepted ${thread.intent.replace(/_/g, " ")}.`;
    }
  } else if (nextStatus === "rejected") {
    await adjustBilateralStanding(
      db,
      thread.fromCountry,
      thread.toCountry,
      standingDeltaForResponse(thread.intent, "reject"),
      params.currentTurn
    );
    note = `Rejected ${thread.intent.replace(/_/g, " ")}.`;
  }

  const updateRes = await col.updateOne(
    { _id: thread._id, status: "open" },
    {
      $set: {
        status: nextStatus,
        ...(nextStatus !== "open"
          ? { resolvedTurn: params.currentTurn, resolutionNote: note }
          : {}),
        updatedAt: now,
      },
      $push: { replies: reply },
    }
  );
  if (updateRes.modifiedCount === 0) {
    return { ok: false, error: "Thread was already resolved concurrently." };
  }

  return { ok: true, status: nextStatus, note };
}

export async function breakBilateralPact(
  db: Db,
  pactId: string,
  breakerCountry: CountryId,
  currentTurn: number
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!ObjectId.isValid(pactId)) return { ok: false, error: "Invalid pact id." };
  const col = bilateralPactsCollection<BilateralPactDoc>(db);
  const pact = await col.findOne({ _id: new ObjectId(pactId), status: "active" });
  if (!pact) return { ok: false, error: "Active bilateral pact not found." };
  if (pact.countryA !== breakerCountry && pact.countryB !== breakerCountry) {
    return { ok: false, error: "Your country is not a signatory to this pact." };
  }
  const other = pact.countryA === breakerCountry ? pact.countryB : pact.countryA;
  const now = new Date();
  await col.updateOne(
    { _id: pact._id, status: "active" },
    {
      $set: {
        status: "broken",
        brokenBy: breakerCountry,
        brokenTurn: currentTurn,
        updatedAt: now,
      },
    }
  );
  await adjustBilateralStanding(
    db,
    breakerCountry,
    other,
    standingDeltaForResponse(pact.kind, "break_pact"),
    currentTurn,
    { pactsBroken: 1 }
  );
  await logWireEvent(
    "country_brief",
    `${countryName(breakerCountry)} broke its ${pact.kind.replace(/_/g, " ")} with ${countryName(other)}.`
  );
  return { ok: true };
}

/**
 * Turn-engine sweep: atomically auto-fire consequences on expired, unanswered
 * ultimatums and expire lapsed bilateral pacts / non-ultimatum proposals.
 */
export async function processExpiredUltimatums(
  db: Db,
  currentTurn: number
): Promise<{ ultimatumsFired: number; proposalsClosed: number; pactsExpired: number }> {
  const threadsCol = diplomaticThreadsCollection<DiplomaticThreadDoc>(db);
  const now = new Date();

  const expiredUltimatums = await threadsCol
    .find({
      status: "open",
      intent: "ultimatum",
      deadlineTurn: { $ne: null, $lte: currentTurn },
    })
    .limit(50)
    .toArray();

  // Claim all matched ultimatums atomically in a single bulk write so retries
  // never double-fire and the turn loop avoids per-row Mongo writes.
  let claimedUltimatums = expiredUltimatums;
  if (expiredUltimatums.length > 0) {
    const candidateIds = expiredUltimatums.map((u) => u._id);
    const claimRes = await threadsCol.updateMany(
      { _id: { $in: candidateIds }, status: "open" },
      {
        $set: {
          status: "expired_fired",
          resolvedTurn: currentTurn,
          updatedAt: now,
        },
      }
    );
    if (claimRes.modifiedCount === 0) {
      claimedUltimatums = [];
    }
  }

  let ultimatumsFired = 0;
  const noteOps: Array<{
    updateOne: { filter: { _id: ObjectId }; update: { $set: { resolutionNote: string } } };
  }> = [];

  for (const ultimatum of claimedUltimatums) {
    const consequence = ultimatum.ultimatumConsequence;
    let note = "Ultimatum expired without response.";
    if (consequence?.kind === "embargo_all" || consequence?.kind === "embargo_commodity") {
      const commodity =
        consequence.kind === "embargo_all"
          ? "all"
          : ((consequence.commodity ?? "all") as CommodityType | "all");
      const actorObjectId = ObjectId.isValid(ultimatum.createdByActorId)
        ? new ObjectId(ultimatum.createdByActorId)
        : new ObjectId();
      const res = await imposeEmbargo(db, {
        sourceCountry: ultimatum.fromCountry,
        targetCountry: ultimatum.toCountry,
        commodity,
        direction: "both",
        mode: "block",
        durationTurns: consequence.durationTurns ?? 24,
        currentTurn,
        createdBy: actorObjectId,
      });
      note = res.ok
        ? `Ultimatum expired: auto-fired ${commodity} embargo (${res.embargoId.toString()}).`
        : `Ultimatum expired: embargo trigger skipped (${res.error}).`;
    } else if (consequence?.kind === "raise_tariff") {
      note = `Ultimatum expired: tariff escalation triggered against ${ultimatum.toCountry}.`;
    } else if (consequence?.kind === "war_escalation_warning") {
      note = `Ultimatum expired: ${ultimatum.fromCountry} issued formal war escalation warning against ${ultimatum.toCountry}.`;
    } else {
      note = `Ultimatum expired: ${ultimatum.fromCountry} formally condemned ${ultimatum.toCountry}.`;
    }

    noteOps.push({
      updateOne: { filter: { _id: ultimatum._id }, update: { $set: { resolutionNote: note } } },
    });
    await adjustBilateralStanding(
      db,
      ultimatum.fromCountry,
      ultimatum.toCountry,
      standingDeltaForResponse("ultimatum", "ultimatum_fired"),
      currentTurn,
      { ultimataFired: 1 }
    );
    const headline = `${countryName(ultimatum.fromCountry)} ultimatum to ${countryName(ultimatum.toCountry)} expired and auto-fired`;
    await logWireEvent("country_brief", `${headline}: ${note}`);
    await createSystemNewsPost(note, "executive", { title: headline, db });
    ultimatumsFired += 1;
  }

  if (noteOps.length > 0) {
    await threadsCol.bulkWrite(noteOps, { ordered: false });
  }

  const closedRes = await threadsCol.updateMany(
    {
      status: "open",
      intent: { $ne: "ultimatum" },
      deadlineTurn: { $ne: null, $lte: currentTurn },
    },
    {
      $set: {
        status: "expired_closed",
        resolvedTurn: currentTurn,
        resolutionNote: "Proposal window expired without response.",
        updatedAt: now,
      },
    }
  );

  const pactsExpiredRes = await bilateralPactsCollection<BilateralPactDoc>(db).updateMany(
    { status: "active", expiresTurn: { $lte: currentTurn } },
    { $set: { status: "expired", updatedAt: now } }
  );

  return {
    ultimatumsFired,
    proposalsClosed: closedRes.modifiedCount,
    pactsExpired: pactsExpiredRes.modifiedCount,
  };
}
