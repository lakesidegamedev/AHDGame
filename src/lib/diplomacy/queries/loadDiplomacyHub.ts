import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import type {
  OrganizationLeadershipElection,
  OrganizationLegislation,
  OrganizationMembership,
  OrganizationMembershipProposal,
} from "@/lib/db/types/internationalOrganization";
import type { NewsPost } from "@/lib/db/types/newsPost";
import type { PeaceOfferDoc } from "@/lib/db/types/peaceOffer";
import type { Tariff } from "@/lib/db/types/tariff";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import type { LivingConflictState } from "@/lib/livingConflict/types";
import type {
  BilateralPactDoc,
  BilateralStandingDoc,
  DiplomaticMediationDoc,
  DiplomaticThreadDoc,
  LendLeaseTransferDoc,
} from "@/lib/db/types/diplomacy";
import { bilateralPactsCollection } from "@/lib/db/repositories/bilateralPacts";
import { bilateralStandingCollection } from "@/lib/db/repositories/bilateralStanding";
import { diplomaticMediationsCollection } from "@/lib/db/repositories/diplomaticMediations";
import { diplomaticThreadsCollection } from "@/lib/db/repositories/diplomaticThreads";
import { lendLeaseTransfersCollection } from "@/lib/db/repositories/lendLeaseTransfers";
import type {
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
import {
  detectSanctionsEvasionChannels,
  type SanctionsEvasionChannel,
} from "@/lib/diplomacy/rules/sanctionsEvasion";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { coldWarTensionCollection } from "@/lib/db/repositories/coldWarTension";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { livingConflictsCollection } from "@/lib/db/repositories/livingConflicts";
import { newsPostsCollection } from "@/lib/db/repositories/newsPosts";
import { organizationLeadershipElectionsCollection } from "@/lib/db/repositories/organizationLeadershipElections";
import { organizationLegislationCollection } from "@/lib/db/repositories/organizationLegislation";
import { organizationMembershipProposalsCollection } from "@/lib/db/repositories/organizationMembershipProposals";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { peaceOffersCollection } from "@/lib/db/repositories/peaceOffers";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { WESTERN_SANCTIONS_BLOC } from "@/lib/trade/rules/investmentSanctions";

export interface DiplomacyHubWar {
  id: string;
  conflictNumber: number | null;
  name: string;
  status: string;
  type: string;
  warGoal: string | null;
  control: number;
  sideA: string[];
  sideB: string[];
  treatyEntries: Array<{
    countryId: string;
    organizationName: string;
    defending: string;
    basis: string | null;
  }>;
  livePeaceOfferCount: number;
}

export interface DiplomacyHubLivingConflict {
  defKey: string;
  status: string;
  phaseLevel: number;
  intensity: number;
}

export interface DiplomacyHubSanctionRow {
  id: string;
  kind: "bilateral_embargo" | "org_embargo" | "crisis_embargo" | "investment_lockout";
  sourceCountry: string;
  targetCountry: string;
  commodity: string;
  direction: string;
  origin: string;
  expiresTurn: number | null;
  blocksInvestment: boolean;
  liftAuthority: string;
}

export interface DiplomacyHubRelationRow {
  key: string;
  countryA: string;
  countryB: string;
  atWar: boolean;
  embargoed: boolean;
  tariffCount: number;
  sharedOrgs: string[];
  status: "war" | "sanctioned" | "tariff" | "allied" | "neutral";
}

export interface DiplomacyHubBallot {
  id: string;
  kind: "legislation" | "membership" | "leadership";
  organizationId: string;
  title: string;
  closesOnTurn: number | null;
  voteCount: number;
}

export interface DiplomacyHubWireItem {
  id: string;
  title: string;
  excerpt: string;
  category: string;
  createdAt: string;
}

export interface DiplomacyHubThread {
  id: string;
  fromCountry: string;
  toCountry: string;
  intent: string;
  subject: string;
  body: string;
  status: string;
  createdTurn: number;
  deadlineTurn: number | null;
  ultimatumConsequence: string | null;
  resolutionNote: string | null;
  replyCount: number;
}

export interface DiplomacyHubPact {
  id: string;
  kind: string;
  countryA: string;
  countryB: string;
  signedTurn: number;
  expiresTurn: number;
  status: string;
}

export interface DiplomacyHubMediation {
  id: string;
  conflictId: string;
  mediatorCountry: string;
  sideACountry: string;
  sideBCountry: string;
  clauseCount: number;
  summary: string;
  status: string;
  expiresTurn: number;
}

export interface DiplomacyHubLendLease {
  id: string;
  fromCountry: string;
  toCountry: string;
  amountAnchor: number;
  purpose: string;
  turn: number;
}

export interface DiplomacyHubSnapshot {
  currentTurn: number;
  currentYear: number;
  preset: string | null;
  worldTension: number | null;
  wars: DiplomacyHubWar[];
  livingConflicts: DiplomacyHubLivingConflict[];
  sanctions: DiplomacyHubSanctionRow[];
  evasionChannels: SanctionsEvasionChannel[];
  relations: DiplomacyHubRelationRow[];
  pendingBallots: DiplomacyHubBallot[];
  wire: DiplomacyHubWireItem[];
  threads: DiplomacyHubThread[];
  pacts: DiplomacyHubPact[];
  standingByPair: Record<string, number>;
  mediations: DiplomacyHubMediation[];
  lendLease: DiplomacyHubLendLease[];
  orgSpeeches: Array<{
    id: string;
    organizationId: string;
    ballotId: string;
    countryId: string;
    stance: string;
    speech: string;
    isHardVeto: boolean;
    turn: number;
  }>;
  orgAmendments: Array<{
    id: string;
    organizationId: string;
    parentBallotId: string;
    proposedByCountry: string;
    changeKind: string;
    summary: string;
    status: string;
    turn: number;
  }>;
  orgActions: Array<{
    id: string;
    organizationId: string;
    kind: string;
    proposedByCountry: string;
    targetCountryId: string | null;
    title: string;
    status: string;
    expiresTurn: number | null;
  }>;
  orgSummits: Array<{
    id: string;
    organizationId: string;
    hostCountry: string;
    theme: string;
    title: string;
    communique: string;
    turn: number;
  }>;
  orgCompliance: Array<{
    id: string;
    organizationId: string;
    countryId: string;
    stage: string;
    strikes: number;
    reasons: string[];
  }>;
  countryIds: CountryId[];
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export interface BuildRelationRowsInput {
  wars: ReadonlyArray<{ sideA: string[]; sideB: string[] }>;
  embargoes: ReadonlyArray<{ sourceCountry: string; targetCountry: string }>;
  tariffs: ReadonlyArray<{ countryId: string; targetOriginCountryId?: string | null }>;
  memberships: ReadonlyArray<{ organizationId: string; countryId: string }>;
}

/** Pure builder summarizing diplomatic posture for active country pairs. */
export function buildRelationRows(input: BuildRelationRowsInput): DiplomacyHubRelationRow[] {
  const map = new Map<string, DiplomacyHubRelationRow>();
  const ensure = (a: string, b: string): DiplomacyHubRelationRow | null => {
    if (!a || !b || a === b) return null;
    const [countryA, countryB] = a < b ? [a, b] : [b, a];
    const key = `${countryA}:${countryB}`;
    let row = map.get(key);
    if (!row) {
      row = {
        key,
        countryA,
        countryB,
        atWar: false,
        embargoed: false,
        tariffCount: 0,
        sharedOrgs: [],
        status: "neutral",
      };
      map.set(key, row);
    }
    return row;
  };

  for (const war of input.wars) {
    for (const a of war.sideA) {
      for (const b of war.sideB) {
        const row = ensure(a, b);
        if (row) row.atWar = true;
      }
    }
  }
  for (const embargo of input.embargoes) {
    const row = ensure(embargo.sourceCountry, embargo.targetCountry);
    if (row) row.embargoed = true;
  }
  for (const tariff of input.tariffs) {
    if (!tariff.targetOriginCountryId) continue;
    const row = ensure(tariff.countryId, tariff.targetOriginCountryId);
    if (row) row.tariffCount += 1;
  }

  const membersByOrg = new Map<string, string[]>();
  for (const m of input.memberships) {
    if (!(m.countryId in COUNTRY_CONFIGS)) continue;
    const bucket = membersByOrg.get(m.organizationId) ?? [];
    bucket.push(m.countryId);
    membersByOrg.set(m.organizationId, bucket);
  }
  for (const [orgId, members] of membersByOrg) {
    const sorted = [...new Set(members)].sort();
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const row = ensure(sorted[i], sorted[j]);
        if (row && row.sharedOrgs.length < 6) row.sharedOrgs.push(orgId);
      }
    }
  }

  const rank: Record<DiplomacyHubRelationRow["status"], number> = {
    war: 0,
    sanctioned: 1,
    tariff: 2,
    allied: 3,
    neutral: 4,
  };

  return [...map.values()]
    .map((row) => ({
      ...row,
      status: (row.atWar
        ? "war"
        : row.embargoed
          ? "sanctioned"
          : row.tariffCount > 0
            ? "tariff"
            : row.sharedOrgs.length > 0
              ? "allied"
              : "neutral") as DiplomacyHubRelationRow["status"],
    }))
    .filter((row) => row.status !== "neutral")
    .sort((a, b) => rank[a.status] - rank[b.status] || a.key.localeCompare(b.key))
    .slice(0, 120);
}

/** Read-only aggregate loader powering `/world/diplomacy` and its API route. */
export async function loadDiplomacyHub(db: Db): Promise<DiplomacyHubSnapshot> {
  const gameState = await gameStateCollection<{
    _id: string;
    currentTurn?: number;
    currentYear?: number;
    preset?: string;
  }>(db).findOne({ _id: "current" }, { projection: { currentTurn: 1, currentYear: 1, preset: 1 } });
  const currentTurn = gameState?.currentTurn ?? 0;
  const currentYear = gameState?.currentYear ?? 2027;
  const preset = gameState?.preset ?? null;

  const [
    tensionDoc,
    conflicts,
    livingConflicts,
    peaceOffers,
    embargoes,
    tariffs,
    memberships,
    pendingLeg,
    pendingMem,
    pendingLead,
    wirePosts,
    threads,
    pacts,
    standings,
    mediations,
    lendLeaseRows,
    orgSpeeches,
    orgAmendments,
    orgActions,
    orgSummits,
    orgCompliance,
  ] = await Promise.all([
    coldWarTensionCollection<{ level?: number; value?: number }>(db).findOne({}),
    conflictsCollection<ConflictDoc>(db)
      .find(
        { status: { $ne: "resolved" } },
        {
          projection: {
            _id: 1,
            conflictId: 1,
            name: 1,
            status: 1,
            type: 1,
            warGoal: 1,
            control: 1,
            sideA: 1,
            sideB: 1,
            treatyEntries: 1,
          },
        }
      )
      .toArray(),
    livingConflictsCollection<LivingConflictState>(db)
      .find(
        { status: { $in: ["active", "ceasefire", "negotiating"] } },
        { projection: { defKey: 1, status: 1, phaseLevel: 1, intensity: 1 } }
      )
      .toArray(),
    peaceOffersCollection<PeaceOfferDoc>(db)
      .find(
        { status: "pending", expiresTurn: { $gt: currentTurn } },
        { projection: { conflictId: 1 } }
      )
      .toArray(),
    tradeEmbargoesCollection<TradeEmbargo>(db)
      .find({
        $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }],
      })
      .toArray(),
    tariffsCollection<Tariff>(db)
      .find(
        { rate: { $gt: 0 }, targetOriginCountryId: { $exists: true } },
        { projection: { countryId: 1, targetOriginCountryId: 1, rate: 1 } }
      )
      .limit(200)
      .toArray(),
    organizationMembershipsCollection<OrganizationMembership>(db)
      .find({}, { projection: { organizationId: 1, countryId: 1 } })
      .toArray(),
    organizationLegislationCollection<OrganizationLegislation>(db)
      .find(
        { status: "pending" },
        { projection: { _id: 1, organizationId: 1, title: 1, type: 1, closesOnTurn: 1, votes: 1 } }
      )
      .limit(40)
      .toArray(),
    organizationMembershipProposalsCollection<OrganizationMembershipProposal>(db)
      .find(
        { status: "pending" },
        {
          projection: {
            _id: 1,
            organizationId: 1,
            proposingCountryId: 1,
            closesOnTurn: 1,
            votes: 1,
          },
        }
      )
      .limit(20)
      .toArray(),
    organizationLeadershipElectionsCollection<OrganizationLeadershipElection>(db)
      .find(
        { status: "pending" },
        {
          projection: {
            _id: 1,
            organizationId: 1,
            candidateName: 1,
            candidateCountryId: 1,
            closesOnTurn: 1,
            votes: 1,
          },
        }
      )
      .limit(20)
      .toArray(),
    newsPostsCollection<Pick<NewsPost, "_id" | "title" | "content" | "category" | "createdAt">>(db)
      .find(
        { isSystem: true, category: { $in: ["executive", "legislation", "sovereign"] } },
        { projection: { title: 1, content: 1, category: 1, createdAt: 1 } }
      )
      .sort({ createdAt: -1 })
      .limit(25)
      .toArray(),
    diplomaticThreadsCollection<DiplomaticThreadDoc>(db)
      .find({})
      .sort({ createdAt: -1 })
      .limit(60)
      .toArray(),
    bilateralPactsCollection<BilateralPactDoc>(db)
      .find({ status: "active" })
      .sort({ signedTurn: -1 })
      .limit(80)
      .toArray(),
    bilateralStandingCollection<BilateralStandingDoc>(db).find({}).limit(200).toArray(),
    diplomaticMediationsCollection<DiplomaticMediationDoc>(db)
      .find({ status: "pending", expiresTurn: { $gt: currentTurn } })
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray(),
    lendLeaseTransfersCollection<LendLeaseTransferDoc>(db)
      .find({})
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray(),
    orgVoteSpeechesCollection<OrgVoteSpeechDoc>(db)
      .find({})
      .sort({ createdAt: -1 })
      .limit(40)
      .toArray(),
    orgAmendmentsCollection<OrgAmendmentDoc>(db)
      .find({})
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray(),
    orgActionRecordsCollection<OrgActionRecordDoc>(db)
      .find({ status: "active" })
      .sort({ createdAt: -1 })
      .limit(40)
      .toArray(),
    orgSummitsCollection<OrgSummitDoc>(db).find({}).sort({ createdAt: -1 }).limit(20).toArray(),
    orgComplianceCollection<OrgComplianceDoc>(db)
      .find({ stage: { $ne: "compliant" } })
      .sort({ strikes: -1 })
      .limit(40)
      .toArray(),
  ]);

  const peaceCounts = new Map<string, number>();
  for (const offer of peaceOffers) {
    peaceCounts.set(offer.conflictId, (peaceCounts.get(offer.conflictId) ?? 0) + 1);
  }

  const wars: DiplomacyHubWar[] = conflicts.map((c) => ({
    id: c._id,
    conflictNumber: typeof c.conflictId === "number" ? c.conflictId : null,
    name: c.name,
    status: c.status,
    type: c.type,
    warGoal: (c as ConflictDoc & { warGoal?: string }).warGoal ?? null,
    control: typeof c.control === "number" ? c.control : 50,
    sideA: (c.sideA?.countries ?? []) as string[],
    sideB: (c.sideB?.countries ?? []) as string[],
    treatyEntries: (c.treatyEntries ?? []).map((entry) => ({
      countryId: entry.countryId,
      organizationName: entry.organizationName ?? entry.organizationId,
      defending: entry.defending,
      basis: entry.basis ?? null,
    })),
    livePeaceOfferCount: peaceCounts.get(c._id) ?? 0,
  }));

  const sanctions: DiplomacyHubSanctionRow[] = embargoes.map((e) => ({
    id: e._id.toString(),
    kind:
      e.origin === "organization"
        ? "org_embargo"
        : e.origin === "crisis"
          ? "crisis_embargo"
          : "bilateral_embargo",
    sourceCountry: e.sourceCountry,
    targetCountry: e.targetCountry,
    commodity: e.commodity,
    direction: e.direction,
    origin: e.origin,
    expiresTurn: typeof e.expiresTurn === "number" ? e.expiresTurn : null,
    blocksInvestment: e.commodity === "all" && e.mode === "block",
    liftAuthority:
      e.origin === "organization"
        ? "Organization repeal resolution"
        : e.origin === "legislation"
          ? `${e.sourceCountry} legislature repeal`
          : e.origin === "crisis"
            ? "Crisis expiry / settlement"
            : `${e.sourceCountry} executive / minister`,
  }));

  const is2027World = preset === "2027-default" || (preset == null && currentYear >= 2027);
  if (is2027World) {
    const activePairKeys = new Set(
      embargoes
        .filter((e) => e.commodity === "all" && e.mode === "block")
        .map((e) => pairKey(e.sourceCountry, e.targetCountry))
    );
    const activeCountryIds = Object.keys(COUNTRY_CONFIGS).filter((code) =>
      WESTERN_SANCTIONS_BLOC.has(code)
    );
    const lockoutTarget = "RU";
    for (const origin of activeCountryIds) {
      if (origin === lockoutTarget) continue;
      if (activePairKeys.has(pairKey(origin, lockoutTarget))) continue;
      sanctions.push({
        id: `lockout-2027:${origin}:${lockoutTarget}`,
        kind: "investment_lockout",
        sourceCountry: origin,
        targetCountry: lockoutTarget,
        commodity: "all",
        direction: "both",
        origin: "2027-sanctions",
        expiresTurn: null,
        blocksInvestment: true,
        liftAuthority: "Explicit bilateral sanctions lift",
      });
    }
  }

  const pendingBallots: DiplomacyHubBallot[] = [
    ...pendingLeg.map((l) => ({
      id: l._id.toString(),
      kind: "legislation" as const,
      organizationId: l.organizationId,
      title: l.title || l.type.replace(/_/g, " "),
      closesOnTurn: typeof l.closesOnTurn === "number" ? l.closesOnTurn : null,
      voteCount: l.votes?.length ?? 0,
    })),
    ...pendingMem.map((m) => ({
      id: m._id.toString(),
      kind: "membership" as const,
      organizationId: m.organizationId,
      title: `Admission request: ${m.proposingCountryId}`,
      closesOnTurn: typeof m.closesOnTurn === "number" ? m.closesOnTurn : null,
      voteCount: m.votes?.length ?? 0,
    })),
    ...pendingLead.map((le) => ({
      id: le._id.toString(),
      kind: "leadership" as const,
      organizationId: le.organizationId,
      title: `Leadership election (${le.candidateCountryId})`,
      closesOnTurn: typeof le.closesOnTurn === "number" ? le.closesOnTurn : null,
      voteCount: le.votes?.length ?? 0,
    })),
  ].sort((a, b) => (a.closesOnTurn ?? 999999) - (b.closesOnTurn ?? 999999));

  const worldTension =
    typeof tensionDoc?.level === "number"
      ? tensionDoc.level
      : typeof tensionDoc?.value === "number"
        ? tensionDoc.value
        : null;

  const countryIds = Object.keys(COUNTRY_CONFIGS).sort() as CountryId[];
  const evasionChannels = detectSanctionsEvasionChannels({
    embargoes: embargoes.map((e) => ({
      sourceCountry: e.sourceCountry,
      targetCountry: e.targetCountry,
      commodity: e.commodity,
      mode: e.mode,
      expiresTurn: e.expiresTurn,
    })),
    candidateCountries: countryIds,
    currentTurn,
  });

  const standingByPair: Record<string, number> = {};
  for (const s of standings) {
    standingByPair[s._id] = s.score;
  }

  return {
    currentTurn,
    currentYear,
    preset,
    worldTension,
    wars,
    livingConflicts: livingConflicts.map((lc) => ({
      defKey: lc.defKey,
      status: lc.status ?? "active",
      phaseLevel: lc.phaseLevel,
      intensity: lc.intensity,
    })),
    sanctions,
    evasionChannels,
    relations: buildRelationRows({
      wars,
      embargoes,
      tariffs,
      memberships,
    }),
    pendingBallots,
    wire: wirePosts.map((post) => ({
      id: post._id.toString(),
      title: post.title ?? "Diplomatic Bulletin",
      excerpt: (post.content ?? "").slice(0, 220),
      category: post.category ?? "executive",
      createdAt: post.createdAt.toISOString(),
    })),
    threads: threads.map((t) => ({
      id: t._id.toString(),
      fromCountry: t.fromCountry,
      toCountry: t.toCountry,
      intent: t.intent,
      subject: t.subject,
      body: t.body,
      status: t.status,
      createdTurn: t.createdTurn,
      deadlineTurn: t.deadlineTurn,
      ultimatumConsequence: t.ultimatumConsequence?.kind ?? null,
      resolutionNote: t.resolutionNote,
      replyCount: t.replies?.length ?? 0,
    })),
    pacts: pacts.map((p) => ({
      id: p._id.toString(),
      kind: p.kind,
      countryA: p.countryA,
      countryB: p.countryB,
      signedTurn: p.signedTurn,
      expiresTurn: p.expiresTurn,
      status: p.status,
    })),
    standingByPair,
    mediations: mediations.map((m) => ({
      id: m._id.toString(),
      conflictId: m.conflictId,
      mediatorCountry: m.mediatorCountry,
      sideACountry: m.sideACountry,
      sideBCountry: m.sideBCountry,
      clauseCount: m.clauses?.length ?? 0,
      summary: m.summary,
      status: m.status,
      expiresTurn: m.expiresTurn,
    })),
    lendLease: lendLeaseRows.map((l) => ({
      id: l._id.toString(),
      fromCountry: l.fromCountry,
      toCountry: l.toCountry,
      amountAnchor: l.amountAnchor,
      purpose: l.purpose,
      turn: l.turn,
    })),
    orgSpeeches: orgSpeeches.map((s) => ({
      id: s._id.toString(),
      organizationId: s.organizationId,
      ballotId: s.ballotId,
      countryId: s.countryId,
      stance: s.stance,
      speech: s.speech,
      isHardVeto: s.isHardVeto,
      turn: s.turn,
    })),
    orgAmendments: orgAmendments.map((a) => ({
      id: a._id.toString(),
      organizationId: a.organizationId,
      parentBallotId: a.parentBallotId,
      proposedByCountry: a.proposedByCountry,
      changeKind: a.changeKind,
      summary: a.summary,
      status: a.status,
      turn: a.turn,
    })),
    orgActions: orgActions.map((a) => ({
      id: a._id.toString(),
      organizationId: a.organizationId,
      kind: a.kind,
      proposedByCountry: a.proposedByCountry,
      targetCountryId: a.targetCountryId ?? null,
      title: a.title,
      status: a.status,
      expiresTurn: a.expiresTurn,
    })),
    orgSummits: orgSummits.map((s) => ({
      id: s._id.toString(),
      organizationId: s.organizationId,
      hostCountry: s.hostCountry,
      theme: s.theme,
      title: s.title,
      communique: s.communique,
      turn: s.turn,
    })),
    orgCompliance: orgCompliance.map((c) => ({
      id: c._id,
      organizationId: c.organizationId,
      countryId: c.countryId,
      stage: c.stage,
      strikes: c.strikes,
      reasons: c.reasons,
    })),
    countryIds,
  };
}
