import { ObjectId, type Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { FOREIGN_AFFAIRS_POSITION_BY_COUNTRY } from "@/lib/constants/internationalOrganizations";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import type { DiplomaticMediationDoc } from "@/lib/db/types/diplomacy";
import { PEACE_OFFER_DURATION_TURNS, type PeaceOfferDoc } from "@/lib/db/types/peaceOffer";
import type { PeaceTerm } from "@/lib/military/peaceTerm";
import { getHeadOfGovernmentCharacterId } from "@/lib/api/headOfGovernment";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { getConflict } from "@/lib/db/collections/conflicts";
import { getPeaceOffersCollection } from "@/lib/db/collections/peaceOffers";
import { recordProcurementRestriction } from "@/lib/db/collections/procurementRestrictions";
import { diplomaticMediationsCollection } from "@/lib/db/repositories/diplomaticMediations";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { sanitizeDiplomaticText } from "@/lib/antagonist/rules/sanitizer";
import { acceptPeace } from "@/lib/military/acceptPeace";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";
import { progressForSide } from "@/lib/military/occupation";
import { maxIndemnityForGdp, validatePeaceOffer } from "@/lib/military/peaceOffer";
import { loadDeterrence } from "@/lib/military/loadDeterrence";
import { principalOf } from "@/lib/military/principal";
import { logWireEvent } from "@/lib/wireEvent";
import {
  MEDIATION_ACCEPT_THRESHOLD,
  MEDIATION_COOLDOWN_TURNS,
  MEDIATION_DURATION_TURNS,
  mediatedSettlement,
  peaceWillingness,
  type MediatedSettlement,
} from "../rules/mediatedPeace";

export type MediationResult =
  | { ok: true; mediation: DiplomaticMediationDoc; warResolved: boolean }
  | { ok: false; error: string };

function nameOf(countryId: CountryId): string {
  return COUNTRY_CONFIGS[countryId]?.name ?? countryId;
}

/** Whether a player holds an office that may answer for this country. */
async function hasPlayerNegotiator(db: Db, countryId: CountryId): Promise<boolean> {
  if (await getHeadOfGovernmentCharacterId(db, countryId)) return true;
  const president = await electedOfficialsCollection(db).findOne(
    { countryId, officeType: "president", characterId: { $ne: null } },
    { projection: { _id: 1 } }
  );
  if (president) return true;
  const seat = FOREIGN_AFFAIRS_POSITION_BY_COUNTRY[countryId];
  if (!seat) return false;
  const member = await getCabinetMembersCollection(db).findOne({ countryId, positionId: seat });
  return member?.characterId != null;
}

async function gdpOf(db: Db, countryId: CountryId): Promise<number | null> {
  const budget = await federalBudgetCollection(db).findOne(
    { countryId },
    { projection: { gdp: 1 } }
  );
  return budget?.gdp ?? null;
}

/** The settlement, checked against the war as it stands now. */
async function checkedSettlement(
  db: Db,
  conflict: ConflictDoc,
  pack: Pick<DiplomaticMediationDoc, "sideACountry" | "sideBCountry" | "clauses" | "demilitarises">
): Promise<{ ok: true; settlement: MediatedSettlement } | { ok: false; error: string }> {
  const built = mediatedSettlement(pack);
  if (!built.ok) return built;
  if (
    principalOf(conflict, "A") !== pack.sideACountry ||
    principalOf(conflict, "B") !== pack.sideBCountry
  )
    return { ok: false, error: "The governments leading this war have changed." };
  const { term, leaver, other } = built.settlement;
  let maxAmount: number | null = null;
  if (term.kind === "indemnity") {
    maxAmount = maxIndemnityForGdp(await gdpOf(db, term.payer));
    if (maxAmount === null)
      return { ok: false, error: `${nameOf(term.payer)} has no GDP figure to set reparations by.` };
  }
  const check = validatePeaceOffer(conflict, leaver, other, term, leaver, maxAmount);
  return check.ok ? built : check;
}

async function computerGovernmentSigns(
  db: Db,
  conflict: ConflictDoc,
  settlement: MediatedSettlement,
  side: "A" | "B",
  countryId: CountryId,
  currentTurn: number
): Promise<boolean> {
  const { term, limit } = settlement;
  const pays = term.kind === "indemnity" && term.payer === countryId ? term.amount : 0;
  const enemyId = principalOf(conflict, side === "A" ? "B" : "A");
  const [approval, gdp, deterrence] = await Promise.all([
    governmentApprovalsCollection<{ countryId: string; warExhaustion?: number }>(db).findOne(
      { countryId },
      { projection: { warExhaustion: 1 } }
    ),
    pays > 0 ? gdpOf(db, countryId) : null,
    loadDeterrence(db),
  ]);
  const start = conflict.controlStart ?? conflict.control;
  return (
    peaceWillingness({
      exhaustion: approval?.warExhaustion ?? 0,
      ownProgress: progressForSide(side, conflict.control, start),
      enemyProgress: progressForSide(side === "A" ? "B" : "A", conflict.control, start),
      turnsAtWar: Math.max(0, currentTurn - conflict.startTurn),
      paysGdpShare: pays > 0 ? (gdp && gdp > 0 ? pays / gdp : 1) : 0,
      receivesReparations: term.kind === "indemnity" && term.payer !== countryId,
      isLimited: limit?.countryId === countryId,
      enemyIsLimited: limit !== null && limit.countryId !== countryId,
      ownDeterrence: deterrence.get(countryId) ?? 0,
      enemyDeterrence: enemyId ? (deterrence.get(enemyId) ?? 0) : 0,
    }) >= MEDIATION_ACCEPT_THRESHOLD
  );
}

/** Record the answer of each principal no player speaks for. */
async function collectComputerAnswers(
  db: Db,
  mediation: DiplomaticMediationDoc,
  conflict: ConflictDoc,
  settlement: MediatedSettlement,
  currentTurn: number
): Promise<void> {
  for (const side of ["A", "B"] as const) {
    const countryId = side === "A" ? mediation.sideACountry : mediation.sideBCountry;
    if (side === "A" ? mediation.sideAAccepted : mediation.sideBAccepted) continue;
    if (await hasPlayerNegotiator(db, countryId)) continue;
    if (await computerGovernmentSigns(db, conflict, settlement, side, countryId, currentTurn)) {
      if (side === "A") mediation.sideAAccepted = true;
      else mediation.sideBAccepted = true;
      continue;
    }
    mediation.status = "rejected";
    mediation.rejectedBy = countryId;
    mediation.resolvedTurn = currentTurn;
    return;
  }
}

async function saveAnswers(db: Db, mediation: DiplomaticMediationDoc): Promise<void> {
  await diplomaticMediationsCollection<DiplomaticMediationDoc>(db).updateOne(
    { _id: mediation._id, status: "pending" },
    {
      $set: {
        status: mediation.status,
        ...(mediation.rejectedBy ? { rejectedBy: mediation.rejectedBy } : {}),
        ...(mediation.resolvedTurn != null ? { resolvedTurn: mediation.resolvedTurn } : {}),
        updatedAt: new Date(),
      },
      // Signatures only ever turn on, so two governments signing at once both count.
      $max: {
        sideAAccepted: mediation.sideAAccepted,
        sideBAccepted: mediation.sideBAccepted,
      },
    }
  );
}

/**
 * Put a fully signed package into force through the ordinary peace machinery.
 * The offer reuses the mediation's id, so an interrupted settlement resumes the
 * same offer instead of paying twice.
 */
async function enactMediation(
  db: Db,
  mediation: DiplomaticMediationDoc,
  conflict: ConflictDoc,
  settlement: MediatedSettlement,
  currentTurn: number
): Promise<MediationResult> {
  const offers = getPeaceOffersCollection(db);
  const { _id, ...offer }: PeaceOfferDoc = {
    _id: mediation._id,
    conflictId: conflict._id,
    fromCountry: settlement.leaver,
    toCountry: settlement.other,
    leaver: settlement.leaver,
    term: settlement.term,
    justification: mediation.summary,
    status: "pending",
    offeredTurn: currentTurn,
    expiresTurn: currentTurn + PEACE_OFFER_DURATION_TURNS,
    offeredBy: mediation.proposedByActorId,
  };
  await offers.updateOne({ _id }, { $setOnInsert: offer }, { upsert: true });
  const live = await offers.findOne({ _id });
  if (!live) throw new Error(`Mediated settlement ${_id.toHexString()} was not stored`);
  const applied = await acceptPeace(
    db,
    live,
    conflict,
    currentTurn,
    `mediation:${mediation.mediatorCountry}`
  );
  if (!applied.applied)
    return { ok: false, error: "The settlement could not be applied. Try again." };
  if (settlement.limit)
    await recordProcurementRestriction(
      db,
      settlement.limit.countryId,
      currentTurn + settlement.limit.turns,
      conflict._id
    );
  mediation.status = "accepted";
  mediation.resolvedTurn = currentTurn;
  await saveAnswers(db, mediation);
  await logWireEvent(
    "country_brief",
    `${nameOf(mediation.sideACountry)} and ${nameOf(mediation.sideBCountry)} signed a peace brokered by ${nameOf(mediation.mediatorCountry)}.`
  );
  return { ok: true, mediation, warResolved: applied.resolved };
}

/**
 * Open a neutral third-party mediation: a peace package both governments leading
 * an active war must sign. Computer-run governments answer at once; players get
 * until the package lapses.
 */
export async function proposeMediationSummit(
  db: Db,
  params: {
    conflictId: string;
    mediatorCountry: CountryId;
    actorId: string;
    actorName: string;
    clauses: PeaceTerm[];
    demilitarises?: CountryId;
    summary: string;
    currentTurn: number;
    now?: Date;
  }
): Promise<MediationResult> {
  const { currentTurn } = params;
  const conflict = await getConflict(db, params.conflictId);
  if (!conflict || isConflictConcluded(conflict.status)) {
    return { ok: false, error: "That war is already over." };
  }
  const fighting = [...conflict.sideA.countries, ...conflict.sideB.countries];
  if (fighting.includes(params.mediatorCountry)) {
    return { ok: false, error: "A mediator must be a country outside this war." };
  }
  const sideACountry = principalOf(conflict, "A");
  const sideBCountry = principalOf(conflict, "B");
  if (!sideACountry || !sideBCountry) {
    return { ok: false, error: "Both sides need a government that can sign a peace." };
  }
  const summaryCheck = sanitizeDiplomaticText(params.summary, { minLength: 4, maxLength: 600 });
  if (!summaryCheck.ok) {
    return { ok: false, error: `Invalid summary (${summaryCheck.rejectedReason ?? "safety"}).` };
  }

  const mediations = diplomaticMediationsCollection<DiplomaticMediationDoc>(db);
  const recent = await mediations.findOne({
    conflictId: conflict._id,
    mediatorCountry: params.mediatorCountry,
    $or: [
      { status: "pending", expiresTurn: { $gt: currentTurn } },
      { status: "rejected", resolvedTurn: { $gt: currentTurn - MEDIATION_COOLDOWN_TURNS } },
    ],
  });
  if (recent) {
    return {
      ok: false,
      error:
        recent.status === "pending"
          ? "Your country already has a package on the table in this war."
          : `Your last package was refused. You can try again ${MEDIATION_COOLDOWN_TURNS} turns after a refusal.`,
    };
  }

  const now = params.now ?? new Date();
  const mediation: DiplomaticMediationDoc = {
    _id: new ObjectId(),
    conflictId: conflict._id,
    mediatorCountry: params.mediatorCountry,
    proposedByActorId: params.actorId,
    proposedByName: params.actorName,
    sideACountry,
    sideBCountry,
    clauses: params.clauses,
    ...(params.demilitarises ? { demilitarises: params.demilitarises } : {}),
    summary: summaryCheck.sanitized,
    status: "pending",
    sideAAccepted: false,
    sideBAccepted: false,
    createdTurn: currentTurn,
    expiresTurn: currentTurn + MEDIATION_DURATION_TURNS,
    createdAt: now,
    updatedAt: now,
  };
  const checked = await checkedSettlement(db, conflict, mediation);
  if (!checked.ok) return checked;

  await collectComputerAnswers(db, mediation, conflict, checked.settlement, currentTurn);
  await mediations.insertOne(mediation);
  await logWireEvent(
    "country_brief",
    mediation.rejectedBy
      ? `${nameOf(mediation.rejectedBy)} turned down a peace package from ${nameOf(params.mediatorCountry)}.`
      : `${nameOf(params.mediatorCountry)} opened a mediation summit for ${conflict.name}.`
  );
  if (mediation.sideAAccepted && mediation.sideBAccepted)
    return enactMediation(db, mediation, conflict, checked.settlement, currentTurn);
  return { ok: true, mediation, warResolved: false };
}

/** Sign or refuse a package on behalf of one of the two governments leading the war. */
export async function respondToMediation(
  db: Db,
  params: {
    mediationId: string;
    countryId: CountryId;
    action: "accept" | "reject";
    currentTurn: number;
  }
): Promise<MediationResult> {
  const { countryId, currentTurn } = params;
  const mediations = diplomaticMediationsCollection<DiplomaticMediationDoc>(db);
  const mediation = ObjectId.isValid(params.mediationId)
    ? await mediations.findOne({ _id: new ObjectId(params.mediationId) })
    : null;
  if (!mediation) return { ok: false, error: "That peace package does not exist." };
  if (countryId !== mediation.sideACountry && countryId !== mediation.sideBCountry)
    return { ok: false, error: "Only the two countries leading the war can answer this package." };
  const started = await getPeaceOffersCollection(db).findOne({
    _id: mediation._id,
    status: "accepted",
  });
  if (mediation.status !== "pending" || (!started && currentTurn >= mediation.expiresTurn))
    return { ok: false, error: "That peace package is no longer open." };

  if (params.action === "reject") {
    if (started) return { ok: false, error: "Both governments have already signed." };
    mediation.status = "rejected";
    mediation.rejectedBy = countryId;
    mediation.resolvedTurn = currentTurn;
    await saveAnswers(db, mediation);
    await logWireEvent(
      "country_brief",
      `${nameOf(countryId)} turned down a peace package from ${nameOf(mediation.mediatorCountry)}.`
    );
    return { ok: true, mediation, warResolved: false };
  }

  const conflict = await getConflict(db, mediation.conflictId);
  if (!conflict) return { ok: false, error: "That war no longer exists." };
  if (started) {
    // Both signed and the settlement began, so the rosters may already have changed.
    const built = mediatedSettlement(mediation);
    if (!built.ok) return built;
    return enactMediation(db, mediation, conflict, built.settlement, currentTurn);
  }
  const checked = await checkedSettlement(db, conflict, mediation);
  if (!checked.ok) return checked;
  if (countryId === mediation.sideACountry) mediation.sideAAccepted = true;
  else mediation.sideBAccepted = true;
  await collectComputerAnswers(db, mediation, conflict, checked.settlement, currentTurn);
  await saveAnswers(db, mediation);
  const signed = await mediations.findOne({ _id: mediation._id });
  if (signed?.status === "pending" && signed.sideAAccepted && signed.sideBAccepted)
    return enactMediation(db, signed, conflict, checked.settlement, currentTurn);
  return { ok: true, mediation: signed ?? mediation, warResolved: false };
}
