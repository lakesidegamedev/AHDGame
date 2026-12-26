import { ObjectId, type Db } from "mongodb";
import { badRequest, forbidden, notFound } from "@/lib/api/errors";
import {
  COUNTRY_CONFIGS,
  getCountryConfig,
  isParliamentarySystem,
  type CountryId,
} from "@/lib/constants/countries";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { afterCommit } from "@/lib/db/sessionDb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import type { Character } from "@/lib/db/types/character";
import type {
  CoalitionPact,
  CoalitionPactBreach,
  CoalitionPactKind,
  CoalitionPactStatus,
  GovernmentConfidencePoint,
  GovernmentFormation,
} from "@/lib/db/types/governmentFormation";
import { CONFIDENCE_START } from "@/lib/countries/uk/confidence/confidenceGauge";
import { createSystemNewsPost } from "@/lib/news";
import {
  PACT_BREACH_CONFIDENCE_DROP,
  PACT_WITHDRAW_CONFIDENCE_DROP,
  applyPactBreach,
  applyPactConfidenceDrop,
  evaluateCabinetQuotaCompliance,
  evaluateRedLineBreach,
  pactSnapLegitimacyModifier,
  type CabinetQuotaCompliance,
} from "@/lib/coalitions/rules/pact";

const MAX_CONFIDENCE_HISTORY_POINTS = 500;
const MAX_RED_LINE_DOMAINS = 10;
const MAX_RED_LINE_DOMAIN_LENGTH = 60;
const MAX_WITHDRAW_REASON_LENGTH = 240;
const MAX_PROMISED_CABINET_SEATS = 30;

export interface CoalitionPactPartyInfo {
  partyId: string;
  name: string;
  abbreviation: string;
  color: string;
}

export interface CoalitionPactView {
  pact: CoalitionPact | null;
  quotaCompliance: CabinetQuotaCompliance;
  currentCabinetSeatsByParty: Record<string, number>;
  partyInfoById: Record<string, CoalitionPactPartyInfo>;
  governingPartyId: string | null;
  seatsByParty: Record<string, number>;
  coalitionPartyIds: string[];
  confidenceGauge: number;
}

export interface SignCoalitionPactInput {
  partnerPartyIds?: unknown;
  kind?: unknown;
  promisedCabinetSeatsByParty?: unknown;
  redLineDomains?: unknown;
}

export interface WithdrawCoalitionPactInput {
  reason?: unknown;
}

export interface EnactedBillForPactCheck {
  _id: ObjectId;
  title: string;
  policyDomain?: string | null;
  legislationTypeId?: string;
  provisions?: ReadonlyArray<unknown>;
  votes?: Record<string, "for" | "against" | "abstain">;
  otherChamberVotes?: Record<string, "for" | "against" | "abstain">;
}

function isHexObjectId(value: string): boolean {
  if (value.length !== 24) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const isDigit = code >= 48 && code <= 57;
    const isLowerHex = code >= 97 && code <= 102;
    const isUpperHex = code >= 65 && code <= 70;
    if (!isDigit && !isLowerHex && !isUpperHex) return false;
  }
  return true;
}

function isValidPactKind(value: unknown): value is CoalitionPactKind {
  return value === "coalition" || value === "confidence_and_supply";
}

function normalizePartyIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw badRequest("partnerPartyIds must be a non-empty array of party IDs");
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw badRequest("Each partner party ID must be a string");
    }
    const trimmed = item.trim();
    if (!trimmed) {
      throw badRequest("Partner party IDs cannot be empty");
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  if (result.length === 0) {
    throw badRequest("At least one partner party is required");
  }
  return result;
}

function normalizeRedLineDomains(raw: unknown): string[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    throw badRequest("redLineDomains must be an array of strings");
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw badRequest("Each red-line domain must be a string");
    }
    const normalized = item.trim().toLowerCase();
    if (!normalized) continue;
    if (normalized.length > MAX_RED_LINE_DOMAIN_LENGTH) {
      throw badRequest(`Red-line domain exceeds ${MAX_RED_LINE_DOMAIN_LENGTH} characters`);
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
    if (result.length >= MAX_RED_LINE_DOMAINS) break;
  }
  return result;
}

function normalizePromisedCabinetSeats(
  raw: unknown,
  partnerPartyIds: string[]
): Record<string, number> {
  if (raw == null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw badRequest("promisedCabinetSeatsByParty must be an object mapping partyId to count");
  }
  const partnerSet = new Set(partnerPartyIds);
  const result: Record<string, number> = {};
  for (const [partyId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!partnerSet.has(partyId)) {
      throw badRequest(`Cabinet seats can only be promised to partner parties (got ${partyId})`);
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw badRequest(
        `Promised cabinet seats for party ${partyId} must be a non-negative integer`
      );
    }
    const floored = Math.floor(value);
    if (floored > MAX_PROMISED_CABINET_SEATS) {
      throw badRequest(
        `Promised cabinet seats for party ${partyId} cannot exceed ${MAX_PROMISED_CABINET_SEATS}`
      );
    }
    result[partyId] = floored;
  }
  return result;
}

export async function countCabinetSeatsByParty(
  db: Db,
  countryId: CountryId
): Promise<Record<string, number>> {
  const members = await getCabinetMembersCollection(db)
    .find({ countryId }, { projection: { party: 1 } })
    .toArray();
  const counts: Record<string, number> = {};
  for (const member of members) {
    if (!member.party) continue;
    const key = String(member.party);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

async function loadPartyInfoMap(
  db: Db,
  countryId: CountryId,
  partyIds: string[]
): Promise<Record<string, CoalitionPactPartyInfo>> {
  const seqIds = [
    ...new Set(
      partyIds.map((id) => Number.parseInt(id, 10)).filter((num) => Number.isFinite(num) && num > 0)
    ),
  ];
  if (seqIds.length === 0) return {};

  const docs = await politicalPartiesCollection(db)
    .find(
      { countryId, sequentialId: { $in: seqIds } },
      { projection: { sequentialId: 1, name: 1, abbreviation: 1, color: 1 } }
    )
    .toArray();

  const map: Record<string, CoalitionPactPartyInfo> = {};
  for (const doc of docs) {
    const key = String(doc.sequentialId);
    map[key] = {
      partyId: key,
      name: doc.name,
      abbreviation: doc.abbreviation,
      color: doc.color,
    };
  }
  return map;
}

function partyIsEligiblePartner(gov: GovernmentFormation, partyId: string): boolean {
  if (gov.governingPartyId && partyId === String(gov.governingPartyId)) {
    return false;
  }
  const seatCount = gov.seatsByParty?.[partyId];
  if (typeof seatCount === "number" && seatCount > 0) {
    return true;
  }
  if (Array.isArray(gov.coalitionPartyIds) && gov.coalitionPartyIds.includes(partyId)) {
    return true;
  }
  return false;
}

async function persistConfidencePoint(
  db: Db,
  countryId: CountryId,
  pact: CoalitionPact,
  nextGauge: number,
  turn: number,
  reason: string,
  now: Date
): Promise<void> {
  const point: GovernmentConfidencePoint = {
    turn,
    value: nextGauge,
    at: now,
    reason,
  };
  const nextPenalty = pactSnapLegitimacyModifier(pact);
  await getGovernmentFormationsCollection(db).updateOne(
    { _id: countryId },
    {
      $set: {
        coalitionPact: pact,
        confidenceGauge: nextGauge,
        confidenceGaugeUpdatedAt: now,
        updatedAt: now,
      },
      ...(nextPenalty < 0 ? { $min: { worstPactPenaltyInTerm: nextPenalty } } : {}),
      $push: {
        confidenceGaugeHistory: {
          $each: [point],
          $slice: -MAX_CONFIDENCE_HISTORY_POINTS,
        },
      },
    }
  );
}

/**
 * Load the country's active/recent coalition pact alongside current cabinet
 * seat counts and quota compliance.
 */
export async function getCoalitionPactView(
  db: Db,
  countryId: CountryId
): Promise<CoalitionPactView> {
  const [gov, currentCabinetSeatsByParty] = await Promise.all([
    getGovernmentFormationsCollection(db).findOne({ _id: countryId }),
    countCabinetSeatsByParty(db, countryId),
  ]);

  if (!gov) {
    throw notFound(`No government formation record for ${countryId}`);
  }

  const pact = gov.coalitionPact ?? null;
  const quotaCompliance = evaluateCabinetQuotaCompliance(pact, currentCabinetSeatsByParty);
  const relevantPartyIds = [
    ...(pact?.partnerPartyIds ?? []),
    ...(gov.governingPartyId ? [String(gov.governingPartyId)] : []),
    ...(gov.coalitionPartyIds ?? []),
    ...Object.keys(gov.seatsByParty ?? {}),
  ];
  const partyInfoById = await loadPartyInfoMap(db, countryId, relevantPartyIds);

  return {
    pact,
    quotaCompliance,
    currentCabinetSeatsByParty,
    partyInfoById,
    governingPartyId: gov.governingPartyId ?? null,
    seatsByParty: gov.seatsByParty ?? {},
    coalitionPartyIds: gov.coalitionPartyIds ?? [],
    confidenceGauge:
      typeof gov.confidenceGauge === "number" ? gov.confidenceGauge : CONFIDENCE_START,
  };
}

/**
 * Sign or update a binding coalition / confidence-and-supply pact.
 * Only the sitting Prime Minister (`gov.pmCharacterId`) may sign.
 */
export async function signCoalitionPact(
  db: Db,
  countryId: CountryId,
  actor: Pick<Character, "_id" | "name" | "party">,
  input: SignCoalitionPactInput,
  now: Date = new Date()
): Promise<{
  pact: CoalitionPact;
  quotaCompliance: CabinetQuotaCompliance;
  currentCabinetSeatsByParty: Record<string, number>;
}> {
  const gov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!gov) {
    throw notFound(`No government formation record for ${countryId}`);
  }
  if (gov.status !== "formed") {
    throw badRequest("A coalition pact can only be signed while a government is formed");
  }
  if (!gov.pmCharacterId || !gov.pmCharacterId.equals(actor._id)) {
    throw forbidden("Only the sitting Prime Minister can sign or update a coalition pact");
  }
  if (!isValidPactKind(input.kind)) {
    throw badRequest("Invalid pact kind. Expected 'coalition' or 'confidence_and_supply'");
  }

  const partnerPartyIds = normalizePartyIdList(input.partnerPartyIds);
  for (const partyId of partnerPartyIds) {
    if (!partyIsEligiblePartner(gov, partyId)) {
      throw badRequest(
        `Party ${partyId} is not an eligible parliamentary partner in seatsByParty or coalitionPartyIds`
      );
    }
  }

  const promisedCabinetSeatsByParty = normalizePromisedCabinetSeats(
    input.promisedCabinetSeatsByParty,
    partnerPartyIds
  );
  const redLineDomains = normalizeRedLineDomains(input.redLineDomains);

  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1 } }
  );
  const currentTurn = gameState?.currentTurn ?? 0;

  const existingPenalty = pactSnapLegitimacyModifier(gov.coalitionPact);
  const nextWorstPenalty =
    existingPenalty < 0
      ? Math.min(gov.worstPactPenaltyInTerm ?? 0, existingPenalty)
      : (gov.worstPactPenaltyInTerm ?? 0);

  // Partner party chairs must accept before a pact becomes binding/active.
  const pact: CoalitionPact = {
    id: new ObjectId().toString(),
    partnerPartyIds,
    acceptedByPartyIds: [],
    kind: input.kind,
    promisedCabinetSeatsByParty,
    redLineDomains,
    signedAtTurn: currentTurn,
    status: "pending_signatures",
    brokenBy: null,
    breaches: [],
  };

  await getGovernmentFormationsCollection(db).updateOne(
    { _id: countryId },
    {
      $set: {
        coalitionPact: pact,
        ...(nextWorstPenalty < 0 ? { worstPactPenaltyInTerm: nextWorstPenalty } : {}),
        updatedAt: now,
      },
    }
  );

  const currentCabinetSeatsByParty = await countCabinetSeatsByParty(db, countryId);
  const quotaCompliance = evaluateCabinetQuotaCompliance(pact, currentCabinetSeatsByParty);
  const partyInfoById = await loadPartyInfoMap(db, countryId, partnerPartyIds);
  const partnerLabels = partnerPartyIds.map((id) => partyInfoById[id]?.name ?? `Party #${id}`);
  const countryName = getCountryConfig(countryId).name;
  const kindLabel =
    pact.kind === "confidence_and_supply" ? "confidence-and-supply agreement" : "coalition pact";

  await afterCommit(db, () =>
    createSystemNewsPost(
      `${actor.name} proposed a ${kindLabel} in ${countryName} with ${partnerLabels.join(", ")} (awaiting partner signatures).`,
      "executive",
      { db }
    ).catch(() => {})
  );

  return { pact, quotaCompliance, currentCabinetSeatsByParty };
}

/**
 * Accept a proposed coalition pact on behalf of a partner party.
 * Only the partner party's chair (or interim chair) may accept.
 * The pact becomes binding (`active`) once all named partners have accepted.
 */
export async function acceptCoalitionPact(
  db: Db,
  countryId: CountryId,
  actor: Pick<Character, "_id" | "name" | "party">,
  now: Date = new Date()
): Promise<{
  pact: CoalitionPact;
  activated: boolean;
  quotaCompliance: CabinetQuotaCompliance;
  currentCabinetSeatsByParty: Record<string, number>;
}> {
  const gov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!gov) {
    throw notFound(`No government formation record for ${countryId}`);
  }
  const existingPact = gov.coalitionPact;
  if (!existingPact || existingPact.status !== "pending_signatures") {
    throw badRequest("There is no coalition pact awaiting partner signatures");
  }

  const partnerSeqIds = existingPact.partnerPartyIds
    .map((id) => Number.parseInt(id, 10))
    .filter((num) => Number.isFinite(num) && num > 0);
  const partnerParties =
    partnerSeqIds.length > 0
      ? await politicalPartiesCollection(db)
          .find(
            { countryId, sequentialId: { $in: partnerSeqIds } },
            { projection: { sequentialId: 1, name: 1, chairId: 1, interimChair: 1 } }
          )
          .toArray()
      : [];
  const matched = partnerParties.find(
    (party) =>
      (party.chairId && party.chairId.equals(actor._id)) ||
      (party.interimChair?.characterId && party.interimChair.characterId.equals(actor._id))
  );
  if (!matched) {
    throw forbidden("Only the chair of a named partner party can accept this coalition pact");
  }

  const matchedId = String(matched.sequentialId);
  const acceptedSet = new Set(existingPact.acceptedByPartyIds ?? []);
  acceptedSet.add(matchedId);
  const acceptedByPartyIds = existingPact.partnerPartyIds.filter((id) => acceptedSet.has(id));
  const activated = existingPact.partnerPartyIds.every((id) => acceptedSet.has(id));
  const nextStatus: CoalitionPactStatus = activated ? "active" : "pending_signatures";

  const updatedPact: CoalitionPact = {
    ...existingPact,
    acceptedByPartyIds,
    status: nextStatus,
  };

  const writeRes = await getGovernmentFormationsCollection(db).updateOne(
    {
      _id: countryId,
      "coalitionPact.id": existingPact.id,
      "coalitionPact.status": "pending_signatures",
    },
    { $set: { coalitionPact: updatedPact, updatedAt: now } }
  );
  if (writeRes.matchedCount !== 1) {
    throw badRequest("This coalition pact changed concurrently. Refresh and retry.");
  }

  const currentCabinetSeatsByParty = await countCabinetSeatsByParty(db, countryId);
  const quotaCompliance = evaluateCabinetQuotaCompliance(updatedPact, currentCabinetSeatsByParty);
  const countryName = getCountryConfig(countryId).name;
  if (activated) {
    await afterCommit(db, () =>
      createSystemNewsPost(
        `${matched.name} signed the binding coalition pact in ${countryName}; the pact is now active.`,
        "executive",
        { db }
      ).catch(() => {})
    );
  }
  return { pact: updatedPact, activated, quotaCompliance, currentCabinetSeatsByParty };
}

/**
 * Withdraw from and break the active coalition pact.
 * Allowed for the sitting PM (`brokenBy: "pm"`) or the chair of any partner party (`brokenBy: "partner"`).
 */
export async function withdrawCoalitionPact(
  db: Db,
  countryId: CountryId,
  actor: Pick<Character, "_id" | "name" | "party">,
  input: WithdrawCoalitionPactInput = {},
  now: Date = new Date()
): Promise<{
  pact: CoalitionPact;
  confidenceGauge: number;
  brokenBy: "pm" | "partner";
}> {
  const gov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!gov) {
    throw notFound(`No government formation record for ${countryId}`);
  }
  const existingPact = gov.coalitionPact;
  if (!existingPact || existingPact.status === "broken") {
    throw badRequest("There is no active coalition pact to withdraw from");
  }

  let brokenBy: "pm" | "partner" | null = null;
  let partyId = "";
  let partyLabel = "";

  if (gov.pmCharacterId && gov.pmCharacterId.equals(actor._id)) {
    brokenBy = "pm";
    partyId = gov.governingPartyId ? String(gov.governingPartyId) : "pm";
    partyLabel = actor.name;
  } else {
    const partnerSeqIds = existingPact.partnerPartyIds
      .map((id) => Number.parseInt(id, 10))
      .filter((num) => Number.isFinite(num) && num > 0);
    if (partnerSeqIds.length > 0) {
      const partnerParties = await politicalPartiesCollection(db)
        .find(
          { countryId, sequentialId: { $in: partnerSeqIds } },
          { projection: { sequentialId: 1, name: 1, chairId: 1, interimChair: 1 } }
        )
        .toArray();
      const matched = partnerParties.find(
        (party) =>
          (party.chairId && party.chairId.equals(actor._id)) ||
          (party.interimChair?.characterId && party.interimChair.characterId.equals(actor._id))
      );
      if (matched) {
        brokenBy = "partner";
        partyId = String(matched.sequentialId);
        partyLabel = matched.name;
      }
    }
  }

  if (!brokenBy) {
    throw forbidden(
      "Only the sitting Prime Minister or a partner party chair can withdraw from the coalition pact"
    );
  }

  if (existingPact.status === "pending_signatures") {
    const cancelRes = await getGovernmentFormationsCollection(db).updateOne(
      {
        _id: countryId,
        "coalitionPact.id": existingPact.id,
        "coalitionPact.status": "pending_signatures",
      },
      { $unset: { coalitionPact: "" }, $set: { updatedAt: now } }
    );
    if (cancelRes.matchedCount !== 1) {
      throw badRequest("This coalition pact changed concurrently. Refresh and retry.");
    }
    const cancelledPact: CoalitionPact = {
      ...existingPact,
      status: "broken",
      brokenBy: null,
      breaches: [],
    };
    const currentGauge =
      typeof gov.confidenceGauge === "number" ? gov.confidenceGauge : CONFIDENCE_START;
    return { pact: cancelledPact, confidenceGauge: currentGauge, brokenBy };
  }

  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1 } }
  );
  const currentTurn = gameState?.currentTurn ?? 0;

  const customReason =
    typeof input.reason === "string"
      ? input.reason.trim().slice(0, MAX_WITHDRAW_REASON_LENGTH)
      : "";
  const summary =
    brokenBy === "pm"
      ? customReason
        ? `${actor.name} ended the coalition pact: ${customReason}`
        : `${actor.name} withdrew the government from the coalition pact.`
      : customReason
        ? `${partyLabel} withdrew from the coalition pact: ${customReason}`
        : `${partyLabel} withdrew from the coalition pact.`;

  const breach: CoalitionPactBreach = {
    id: `withdraw-${brokenBy}-${partyId}-${currentTurn}`,
    kind: brokenBy === "pm" ? "pm_withdrawal" : "partner_withdrawal",
    partyId,
    turn: currentTurn,
    summary,
  };

  const updatedPact = applyPactBreach(existingPact, breach, { brokenBy });
  const currentGauge =
    typeof gov.confidenceGauge === "number" ? gov.confidenceGauge : CONFIDENCE_START;
  const nextGauge = applyPactConfidenceDrop(currentGauge, PACT_WITHDRAW_CONFIDENCE_DROP);
  const nextPenalty = pactSnapLegitimacyModifier(updatedPact);
  const worstPenalty =
    nextPenalty < 0
      ? Math.min(gov.worstPactPenaltyInTerm ?? 0, nextPenalty)
      : (gov.worstPactPenaltyInTerm ?? 0);

  const withdrawRes = await getGovernmentFormationsCollection(db).updateOne(
    {
      _id: countryId,
      "coalitionPact.id": existingPact.id,
      "coalitionPact.status": existingPact.status,
    },
    {
      $set: {
        coalitionPact: updatedPact,
        confidenceGauge: nextGauge,
        confidenceGaugeUpdatedAt: now,
        ...(worstPenalty < 0 ? { worstPactPenaltyInTerm: worstPenalty } : {}),
        updatedAt: now,
      },
      $push: {
        confidenceGaugeHistory: {
          $each: [
            { turn: currentTurn, value: nextGauge, at: now, reason: "coalitionPactWithdrawal" },
          ],
          $slice: -MAX_CONFIDENCE_HISTORY_POINTS,
        },
      },
    }
  );
  if (withdrawRes.matchedCount !== 1) {
    throw badRequest("This coalition pact changed concurrently. Refresh and retry.");
  }

  const countryName = getCountryConfig(countryId).name;
  await afterCommit(db, () =>
    createSystemNewsPost(
      `${summary} (${countryName} government confidence dropped to ${nextGauge}).`,
      "executive",
      { db }
    ).catch(() => {})
  );

  return { pact: updatedPact, confidenceGauge: nextGauge, brokenBy };
}

function resolvePluralityVote(counts: {
  for: number;
  against: number;
  abstain: number;
}): "for" | "against" | "abstain" {
  if (counts.for > counts.against) return "for";
  if (counts.against > counts.for) return "against";
  return "abstain";
}

async function resolveBillPolicyDomain(
  db: Db,
  bill: EnactedBillForPactCheck
): Promise<string | null> {
  if (typeof bill.policyDomain === "string" && bill.policyDomain.trim()) {
    return bill.policyDomain;
  }
  const provisionLegTypeId = bill.provisions
    ?.map((entry) =>
      entry && typeof entry === "object" && "legislationTypeId" in entry
        ? (entry as { legislationTypeId?: unknown }).legislationTypeId
        : undefined
    )
    .find((id): id is string => typeof id === "string" && id.length > 0);
  const legTypeId = bill.legislationTypeId ?? provisionLegTypeId;
  if (!legTypeId) return null;
  const legType = await legislationTypesCollection(db).findOne(
    { _id: legTypeId },
    { projection: { policyDomain: 1 } }
  );
  return typeof legType?.policyDomain === "string" ? legType.policyDomain : null;
}

async function computePartyVotesForBill(
  db: Db,
  votes: Record<string, "for" | "against" | "abstain">
): Promise<Record<string, "for" | "against" | "abstain">> {
  const normalizedVoterKey = (raw: string) => (raw.startsWith("npp_") ? raw.slice(4) : raw);
  const voterIds = [
    ...new Set(Object.keys(votes).map(normalizedVoterKey).filter(isHexObjectId)),
  ].map((id) => new ObjectId(id));
  if (voterIds.length === 0) return {};

  const [characters, npps] = await Promise.all([
    charactersCollection(db)
      .find({ _id: { $in: voterIds } }, { projection: { _id: 1, party: 1 } })
      .toArray(),
    nppsCollection(db)
      .find({ _id: { $in: voterIds } }, { projection: { _id: 1, party: 1 } })
      .toArray(),
  ]);

  const partyByVoterId = new Map<string, string>();
  for (const ch of characters) {
    if (ch.party) partyByVoterId.set(ch._id.toString(), String(ch.party));
  }
  for (const npp of npps) {
    if (npp.party) partyByVoterId.set(npp._id.toString(), String(npp.party));
  }

  const tallies = new Map<string, { for: number; against: number; abstain: number }>();
  for (const [voterId, choice] of Object.entries(votes)) {
    const partyId = partyByVoterId.get(normalizedVoterKey(voterId));
    if (!partyId) continue;
    const entry = tallies.get(partyId) ?? { for: 0, against: 0, abstain: 0 };
    if (choice === "for") entry.for += 1;
    else if (choice === "against") entry.against += 1;
    else entry.abstain += 1;
    tallies.set(partyId, entry);
  }

  const resolved: Record<string, "for" | "against" | "abstain"> = {};
  for (const [partyId, counts] of tallies.entries()) {
    resolved[partyId] = resolvePluralityVote(counts);
  }
  return resolved;
}

/**
 * Isolated post-enactment hook: detects red-line policy breaches on active
 * parliamentary coalition pacts, appends the breach, lowers confidenceGauge,
 * transitions status (active -> strained -> broken), and emits a wire post.
 * Best-effort and non-throwing so bill enactment is never disrupted.
 */
export async function processCoalitionPactBillBreach(
  db: Db,
  bill: EnactedBillForPactCheck,
  countryId: CountryId | undefined,
  currentTurn: number,
  now: Date = new Date()
): Promise<{
  breached: boolean;
  status?: CoalitionPactStatus;
  breach?: CoalitionPactBreach;
}> {
  try {
    if (!countryId) return { breached: false };
    const config = COUNTRY_CONFIGS[countryId];
    if (!config || !isParliamentarySystem(config)) return { breached: false };

    const gov = await getGovernmentFormationsCollection(db).findOne(
      { _id: countryId },
      { projection: { coalitionPact: 1, governingPartyId: 1, confidenceGauge: 1 } }
    );
    const pact = gov?.coalitionPact;
    if (
      !pact ||
      (pact.status !== "active" && pact.status !== "strained") ||
      !gov?.governingPartyId
    ) {
      return { breached: false };
    }

    const policyDomain = await resolveBillPolicyDomain(db, bill);
    if (!policyDomain) return { breached: false };

    const mergedVotes: Record<string, "for" | "against" | "abstain"> = {
      ...(bill.otherChamberVotes ?? {}),
      ...(bill.votes ?? {}),
    };
    const partyVotes = await computePartyVotesForBill(db, mergedVotes);

    const governingPartyId = String(gov.governingPartyId);
    const breach = evaluateRedLineBreach(pact, {
      billId: bill._id.toString(),
      billTitle: bill.title,
      policyDomain,
      governingPartyId,
      governingPartyVote: partyVotes[governingPartyId],
      partnerVotesByParty: partyVotes,
      turn: currentTurn,
    });
    if (!breach) return { breached: false };

    const updatedPact = applyPactBreach(pact, breach, { brokenBy: "pm" });
    const currentGauge =
      typeof gov.confidenceGauge === "number" ? gov.confidenceGauge : CONFIDENCE_START;
    const nextGauge = applyPactConfidenceDrop(currentGauge, PACT_BREACH_CONFIDENCE_DROP);

    await persistConfidencePoint(
      db,
      countryId,
      updatedPact,
      nextGauge,
      currentTurn,
      "coalitionPactBreach",
      now
    );

    const statusLine =
      updatedPact.status === "broken"
        ? "The coalition pact has collapsed."
        : "The coalition pact is now strained.";
    await afterCommit(db, () =>
      createSystemNewsPost(
        `${config.name} coalition red-line breach: ${breach.summary} ${statusLine} (Confidence: ${nextGauge}).`,
        "legislation",
        { db }
      ).catch(() => {})
    );

    return { breached: true, status: updatedPact.status, breach };
  } catch {
    return { breached: false };
  }
}
