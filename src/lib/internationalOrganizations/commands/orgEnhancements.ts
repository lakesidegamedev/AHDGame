import { ObjectId, type Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { UN_SECURITY_COUNCIL_P5 } from "@/lib/constants/internationalOrganizations";
import type {
  OrgActionKind,
  OrgActionRecordDoc,
  OrgAmendmentDoc,
  OrgComplianceDoc,
  OrgSummitDoc,
  OrgVoteSpeechDoc,
} from "@/lib/db/types/orgEnhancements";
import { orgActionRecordsCollection } from "@/lib/db/repositories/orgActions";
import { orgAmendmentsCollection } from "@/lib/db/repositories/orgAmendments";
import { orgComplianceCollection } from "@/lib/db/repositories/orgCompliance";
import { orgSummitsCollection } from "@/lib/db/repositories/orgSummits";
import { orgVoteSpeechesCollection } from "@/lib/db/repositories/orgVoteSpeeches";
import { sanitizeDiplomaticText } from "@/lib/antagonist/rules/sanitizer";
import { createSystemNewsPost } from "@/lib/news";
import { logWireEvent } from "@/lib/wireEvent";
import { isHardVetoVote } from "../resolutionRules";
import { evaluateOrgCompliance } from "../rules/compliance";

function cName(id: CountryId): string {
  return COUNTRY_CONFIGS[id]?.name ?? id;
}

/**
 * Record a sanitized Explanation of Vote speech. If a permanent member casts a
 * hard veto (player OR full-sim AI/Evil Keir), flag `isHardVeto`, post a Wire
 * headline, and emit an Emergency Assembly shaming bulletin.
 */
export async function recordOrgVoteSpeech(
  db: Db,
  params: {
    organizationId: string;
    ballotId: string;
    countryId: CountryId;
    actorId: string;
    actorName: string;
    stance: "yes" | "no" | "abstain" | "veto";
    speech: string;
    currentTurn: number;
    now?: Date;
  }
): Promise<{ ok: true; record: OrgVoteSpeechDoc } | { ok: false; error: string }> {
  const checked = sanitizeDiplomaticText(params.speech, { minLength: 2, maxLength: 600 });
  if (!checked.ok) {
    return { ok: false, error: `Invalid speech text (${checked.rejectedReason ?? "safety"}).` };
  }

  const permanentMembers =
    params.organizationId === "UN" ? (UN_SECURITY_COUNCIL_P5 as readonly string[]) : [];
  const isHardVeto = isHardVetoVote({
    organizationId: params.organizationId,
    countryId: params.countryId,
    stance: params.stance,
    permanentMembers,
  });

  const now = params.now ?? new Date();
  const record: OrgVoteSpeechDoc = {
    _id: new ObjectId(),
    organizationId: params.organizationId,
    ballotId: params.ballotId,
    countryId: params.countryId,
    speakerActorId: params.actorId,
    speakerName: params.actorName,
    stance: isHardVeto ? "veto" : params.stance,
    speech: checked.sanitized,
    isHardVeto,
    turn: params.currentTurn,
    createdAt: now,
  };

  await orgVoteSpeechesCollection<OrgVoteSpeechDoc>(db).insertOne(record);

  if (isHardVeto) {
    const headline = `${params.organizationId} VETO: ${cName(params.countryId)} blocked ballot ${params.ballotId}`;
    await logWireEvent("country_brief", `${headline} — "${checked.sanitized.slice(0, 140)}"`);
    await createSystemNewsPost(
      `${cName(params.countryId)} exercised a binding hard veto in ${params.organizationId}.\n\nStatement: "${checked.sanitized}"\n\nEmergency Assembly condemnation votes are now unlocked.`,
      "executive",
      { title: headline, db }
    );
  } else {
    await logWireEvent(
      "country_brief",
      `${params.organizationId} floor speech (${cName(params.countryId)}, ${record.stance}): ${checked.sanitized.slice(0, 140)}`
    );
  }

  return { ok: true, record };
}

/** Submit a concise amendment or counter-draft against a pending org ballot. */
export async function proposeOrgAmendment(
  db: Db,
  params: {
    organizationId: string;
    parentBallotId: string;
    countryId: CountryId;
    actorId: string;
    actorName: string;
    changeKind: OrgAmendmentDoc["changeKind"];
    summary: string;
    currentTurn: number;
    now?: Date;
  }
): Promise<{ ok: true; amendment: OrgAmendmentDoc } | { ok: false; error: string }> {
  const checked = sanitizeDiplomaticText(params.summary, { minLength: 4, maxLength: 400 });
  if (!checked.ok) {
    return { ok: false, error: `Invalid amendment text (${checked.rejectedReason ?? "safety"}).` };
  }
  const now = params.now ?? new Date();
  const amendment: OrgAmendmentDoc = {
    _id: new ObjectId(),
    organizationId: params.organizationId,
    parentBallotId: params.parentBallotId,
    proposedByCountry: params.countryId,
    actorId: params.actorId,
    actorName: params.actorName,
    changeKind: params.changeKind,
    summary: checked.sanitized,
    status: "pending",
    turn: params.currentTurn,
    createdAt: now,
  };
  await orgAmendmentsCollection<OrgAmendmentDoc>(db).insertOne(amendment);
  await logWireEvent(
    "country_brief",
    `${params.organizationId}: ${cName(params.countryId)} tabled a ${params.changeKind.replace(/_/g, " ")} amendment.`
  );
  return { ok: true, amendment };
}

/** Enact an org-level enforcement/security action (`peacekeeping_mission`, `arms_embargo`, etc.). */
export async function enactOrgEnforcementAction(
  db: Db,
  params: {
    organizationId: string;
    kind: OrgActionKind;
    proposedByCountry: CountryId;
    targetCountryId?: CountryId;
    conflictId?: string;
    title: string;
    rationale: string;
    durationTurns?: number;
    actorId: string;
    actorName: string;
    currentTurn: number;
    now?: Date;
  }
): Promise<{ ok: true; action: OrgActionRecordDoc } | { ok: false; error: string }> {
  const titleCheck = sanitizeDiplomaticText(params.title, { minLength: 3, maxLength: 140 });
  if (!titleCheck.ok) {
    return { ok: false, error: `Invalid title (${titleCheck.rejectedReason ?? "safety"}).` };
  }
  const rationaleCheck = sanitizeDiplomaticText(params.rationale, { minLength: 3, maxLength: 600 });
  if (!rationaleCheck.ok) {
    return {
      ok: false,
      error: `Invalid rationale (${rationaleCheck.rejectedReason ?? "safety"}).`,
    };
  }

  const durationTurns = Math.max(6, Math.min(240, Math.round(params.durationTurns ?? 48)));
  const now = params.now ?? new Date();
  const action: OrgActionRecordDoc = {
    _id: new ObjectId(),
    organizationId: params.organizationId,
    kind: params.kind,
    proposedByCountry: params.proposedByCountry,
    ...(params.targetCountryId ? { targetCountryId: params.targetCountryId } : {}),
    ...(params.conflictId ? { conflictId: params.conflictId } : {}),
    title: titleCheck.sanitized,
    rationale: rationaleCheck.sanitized,
    durationTurns,
    expiresTurn: params.kind === "expel_member" ? null : params.currentTurn + durationTurns,
    status: "active",
    actorId: params.actorId,
    actorName: params.actorName,
    turn: params.currentTurn,
    createdAt: now,
  };

  await orgActionRecordsCollection<OrgActionRecordDoc>(db).insertOne(action);

  if (
    params.targetCountryId &&
    (params.kind === "suspend_member" || params.kind === "expel_member")
  ) {
    const id = `${params.organizationId}:${params.targetCountryId}`;
    const evalRes = evaluateOrgCompliance({
      previousStrikes: params.kind === "expel_member" ? 4 : 3,
      duesInArrears: true,
    });
    await orgComplianceCollection<OrgComplianceDoc>(db).updateOne(
      { _id: id },
      {
        $set: {
          organizationId: params.organizationId,
          countryId: params.targetCountryId,
          stage: params.kind === "expel_member" ? "expulsion_eligible" : "voting_suspended",
          strikes: evalRes.strikes,
          reasons: [`${params.kind.replace(/_/g, " ")} enacted: ${titleCheck.sanitized}`],
          waiverUntilTurn: null,
          updatedTurn: params.currentTurn,
          updatedAt: now,
        },
      },
      { upsert: true }
    );
  }

  const headline = `${params.organizationId} enacted ${params.kind.replace(/_/g, " ")}: ${titleCheck.sanitized}`;
  await logWireEvent("country_brief", headline);
  await createSystemNewsPost(rationaleCheck.sanitized, "executive", { title: headline, db });
  return { ok: true, action };
}

/** Host a scheduled or emergency summit and publish its final sanitized communiqué. */
export async function hostOrgSummit(
  db: Db,
  params: {
    organizationId: string;
    hostCountry: CountryId;
    theme: OrgSummitDoc["theme"];
    title: string;
    communique: string;
    attendees: CountryId[];
    actorId: string;
    actorName: string;
    currentTurn: number;
    now?: Date;
  }
): Promise<{ ok: true; summit: OrgSummitDoc } | { ok: false; error: string }> {
  const titleCheck = sanitizeDiplomaticText(params.title, { minLength: 3, maxLength: 140 });
  if (!titleCheck.ok) {
    return { ok: false, error: `Invalid summit title (${titleCheck.rejectedReason ?? "safety"}).` };
  }
  const communiqueCheck = sanitizeDiplomaticText(params.communique, {
    minLength: 4,
    maxLength: 1200,
  });
  if (!communiqueCheck.ok) {
    return {
      ok: false,
      error: `Invalid communique (${communiqueCheck.rejectedReason ?? "safety"}).`,
    };
  }
  const now = params.now ?? new Date();
  const summit: OrgSummitDoc = {
    _id: new ObjectId(),
    organizationId: params.organizationId,
    hostCountry: params.hostCountry,
    theme: params.theme,
    title: titleCheck.sanitized,
    communique: communiqueCheck.sanitized,
    attendees: [...new Set([params.hostCountry, ...params.attendees])],
    actorId: params.actorId,
    actorName: params.actorName,
    turn: params.currentTurn,
    createdAt: now,
  };
  await orgSummitsCollection<OrgSummitDoc>(db).insertOne(summit);
  const headline = `${params.organizationId} Summit (${cName(params.hostCountry)}): ${titleCheck.sanitized}`;
  await logWireEvent("country_brief", headline);
  await createSystemNewsPost(communiqueCheck.sanitized, "executive", { title: headline, db });
  return { ok: true, summit };
}
