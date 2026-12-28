import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CountryAlignment } from "@/lib/db/types/countryAlignment";
import type { OrganizationLegislation } from "@/lib/db/types/internationalOrganization";
import type { Tariff } from "@/lib/db/types/tariff";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { billsCollection } from "@/lib/db/repositories/bills";
import { countryAlignmentsCollection } from "@/lib/db/repositories/countryAlignments";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { organizationLegislationCollection } from "@/lib/db/repositories/organizationLegislation";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import {
  MAX_DIPLOMATIC_NOTES_IN_INBOX,
  MAX_DIPLOMATIC_NOTES_IN_OUTBOX,
  appendDiplomaticNote,
  buildAiCoordinationSummary,
  deriveBilateralPostures,
  summarizePlayerAmbitions,
  upsertStrategicGoal,
  type AiCoordinationSummary,
  type AntagonistDiplomaticNote,
  type AntagonistStrategicGoal,
  type BilateralPostureSummary,
  type DiplomaticNoteKind,
  type PlayerAmbitionSummary,
  type UpsertStrategicGoalInput,
} from "./rules/diplomacy";

const PLAYER_AMBITION_BILL_LIMIT = 15;
const ACTIVE_ORG_STATEMENT_LIMIT = 30;
const PLAYER_TARIFF_LIMIT = 30;
const PLAYER_EMBARGO_LIMIT = 30;

export interface PersistStrategicGoalResult {
  ok: true;
  saved: AntagonistStrategicGoal;
  goals: AntagonistStrategicGoal[];
  replaced: boolean;
}

/** Persists a bounded multi-turn strategic goal on the country's `countryGameStates` row. */
export async function saveAntagonistStrategicGoal(
  db: Db,
  countryId: CountryId,
  input: UpsertStrategicGoalInput,
  currentTurn: number
): Promise<PersistStrategicGoalResult | { ok: false; error: string }> {
  const existingDoc = await countryGameStatesCollection(db).findOne(
    { _id: countryId },
    { projection: { antagonistStrategicGoals: 1 } }
  );
  if (!existingDoc) {
    return { ok: false, error: "Country game state not found." };
  }
  const { goals, saved, replaced } = upsertStrategicGoal(
    existingDoc.antagonistStrategicGoals ?? [],
    input,
    currentTurn,
    new ObjectId().toString()
  );
  await countryGameStatesCollection(db).updateOne(
    { _id: countryId },
    { $set: { antagonistStrategicGoals: goals } }
  );
  return { ok: true, saved, goals, replaced };
}

export interface SendDiplomaticNoteInput {
  toCountryId: CountryId;
  kind: DiplomaticNoteKind;
  subject: string;
  message: string;
  ttlTurns: number;
  relatedOrganizationId?: string;
  relatedConflictId?: string;
}

export type SendDiplomaticNoteResult =
  { ok: true; note: AntagonistDiplomaticNote } | { ok: false; error: string };

/** Writes a bounded AI-to-AI coordination note into recipient inbox and sender outbox. */
export async function sendAntagonistDiplomaticNote(
  db: Db,
  fromCountryId: CountryId,
  input: SendDiplomaticNoteInput,
  currentTurn: number
): Promise<SendDiplomaticNoteResult> {
  if (fromCountryId === input.toCountryId) {
    return { ok: false, error: "Cannot send a diplomatic note to yourself." };
  }
  const [senderDoc, recipientDoc] = await Promise.all([
    countryGameStatesCollection(db).findOne(
      { _id: fromCountryId },
      { projection: { antagonistDiplomaticOutbox: 1 } }
    ),
    countryGameStatesCollection(db).findOne(
      { _id: input.toCountryId },
      { projection: { antagonistDiplomaticInbox: 1 } }
    ),
  ]);
  if (!recipientDoc) {
    return { ok: false, error: "Recipient country game state not found." };
  }

  const note: AntagonistDiplomaticNote = {
    id: new ObjectId().toString(),
    fromCountryId,
    toCountryId: input.toCountryId,
    kind: input.kind,
    subject: input.subject,
    message: input.message,
    createdTurn: currentTurn,
    expiresTurn: currentTurn + input.ttlTurns,
    ...(input.relatedOrganizationId ? { relatedOrganizationId: input.relatedOrganizationId } : {}),
    ...(input.relatedConflictId ? { relatedConflictId: input.relatedConflictId } : {}),
  };

  const nextInbox = appendDiplomaticNote(
    recipientDoc.antagonistDiplomaticInbox,
    note,
    currentTurn,
    MAX_DIPLOMATIC_NOTES_IN_INBOX
  );
  const writes: Array<Promise<unknown>> = [
    countryGameStatesCollection(db).updateOne(
      { _id: input.toCountryId },
      { $set: { antagonistDiplomaticInbox: nextInbox } }
    ),
  ];
  if (senderDoc) {
    const nextOutbox = appendDiplomaticNote(
      senderDoc.antagonistDiplomaticOutbox,
      note,
      currentTurn,
      MAX_DIPLOMATIC_NOTES_IN_OUTBOX
    );
    writes.push(
      countryGameStatesCollection(db).updateOne(
        { _id: fromCountryId },
        { $set: { antagonistDiplomaticOutbox: nextOutbox } }
      )
    );
  }
  await Promise.all(writes);
  return { ok: true, note };
}

export interface AntagonistDiplomacyBriefSlice {
  strategicGoals: AntagonistStrategicGoal[];
  bilateralPostures: BilateralPostureSummary[];
  playerAmbitions: PlayerAmbitionSummary[];
  aiCoordination: AiCoordinationSummary;
}

/**
 * Loads bounded bilateral posture, persistent strategic goals, active player
 * ambitions, and AI-to-AI coordination notes without duplicating game truth.
 */
export async function loadAntagonistDiplomacyBriefSlice(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  context: {
    ownStrategicGoals: readonly AntagonistStrategicGoal[];
    ownInboundNotes: readonly AntagonistDiplomaticNote[];
    ownOutboundNotes: readonly AntagonistDiplomaticNote[];
    embargoes: ReadonlyArray<Pick<TradeEmbargo, "sourceCountry" | "targetCountry">>;
    tariffs: ReadonlyArray<Pick<Tariff, "countryId" | "targetOriginCountryId" | "rate">>;
    activeWars: ReadonlyArray<{ id: string; sideA: readonly string[]; sideB: readonly string[] }>;
    pendingLegislation: ReadonlyArray<
      Pick<OrganizationLegislation, "_id" | "organizationId" | "proposingCountryId" | "type">
    >;
  }
): Promise<AntagonistDiplomacyBriefSlice> {
  const [playerRows, alignments, activeStatements] = await Promise.all([
    countryGameStatesCollection(db)
      .find({ enabledForPlayers: true }, { projection: { _id: 1 } })
      .limit(12)
      .toArray(),
    countryAlignmentsCollection<
      Pick<CountryAlignment, "entityId" | "eraKey" | "shares" | "nonAligned">
    >(db)
      .find({}, { projection: { entityId: 1, eraKey: 1, shares: 1, nonAligned: 1 } })
      .limit(80)
      .toArray(),
    organizationLegislationCollection<
      Pick<
        OrganizationLegislation,
        "proposingCountryId" | "jointStatementSubjectCountryId" | "jointStatementStance"
      >
    >(db)
      .find(
        {
          status: "active",
          type: "joint_statement",
          jointStatementSubjectCountryId: { $exists: true },
          jointStatementStance: { $in: ["endorse", "condemn"] },
        },
        {
          projection: {
            proposingCountryId: 1,
            jointStatementSubjectCountryId: 1,
            jointStatementStance: 1,
          },
        }
      )
      .limit(ACTIVE_ORG_STATEMENT_LIMIT)
      .toArray(),
  ]);

  const playerCountryIds = playerRows.map((row) => row._id).filter((id) => id !== countryId);

  const [playerBills, playerTariffs, playerEmbargoes] =
    playerCountryIds.length > 0
      ? await Promise.all([
          billsCollection<{
            _id: ObjectId;
            countryId?: string;
            title?: string;
            status?: string;
            category?: string;
          }>(db)
            .find(
              { countryId: { $in: playerCountryIds } },
              { projection: { countryId: 1, title: 1, status: 1, category: 1 } }
            )
            .sort({ proposedAt: -1 })
            .limit(PLAYER_AMBITION_BILL_LIMIT)
            .toArray(),
          tariffsCollection<Pick<Tariff, "countryId" | "targetOriginCountryId" | "rate">>(db)
            .find(
              { countryId: { $in: playerCountryIds }, rate: { $gt: 0 } },
              { projection: { countryId: 1, targetOriginCountryId: 1, rate: 1 } }
            )
            .limit(PLAYER_TARIFF_LIMIT)
            .toArray(),
          tradeEmbargoesCollection<Pick<TradeEmbargo, "sourceCountry" | "targetCountry">>(db)
            .find(
              {
                sourceCountry: { $in: playerCountryIds },
                $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }],
              },
              { projection: { sourceCountry: 1, targetCountry: 1 } }
            )
            .limit(PLAYER_EMBARGO_LIMIT)
            .toArray(),
        ])
      : [[], [], []];

  const aiCoordination = buildAiCoordinationSummary({
    inboundNotes: context.ownInboundNotes,
    outboundNotes: context.ownOutboundNotes,
    strategicGoals: context.ownStrategicGoals,
    currentTurn,
  });

  const recentNotePeers = [
    ...aiCoordination.inboundNotes.map((n) => n.fromCountryId),
    ...aiCoordination.outboundNotes.map((n) => n.toCountryId),
  ];

  const orgStatements = activeStatements.flatMap((s) =>
    typeof s.jointStatementSubjectCountryId === "string" &&
    (s.jointStatementStance === "endorse" || s.jointStatementStance === "condemn")
      ? [
          {
            proposingCountryId: s.proposingCountryId,
            subjectCountryId: s.jointStatementSubjectCountryId,
            stance: s.jointStatementStance,
          },
        ]
      : []
  );

  const bilateralPostures = deriveBilateralPostures({
    selfCountryId: countryId,
    alignments: alignments.map((a) => ({
      entityId: a.entityId,
      eraKey: a.eraKey,
      shares: a.shares ?? {},
      nonAligned: a.nonAligned ?? 0,
    })),
    embargoes: [...context.embargoes, ...playerEmbargoes],
    tariffs: [...context.tariffs, ...playerTariffs],
    conflicts: context.activeWars,
    orgStatements,
    strategicGoals: context.ownStrategicGoals,
    recentNotePeers,
    playerCountryIds,
  });

  const playerAmbitions = summarizePlayerAmbitions({
    selfCountryId: countryId,
    playerCountryIds,
    bills: playerBills
      .filter((b): b is typeof b & { countryId: string } => typeof b.countryId === "string")
      .map((b) => ({
        id: b._id.toString(),
        countryId: b.countryId,
        title: b.title ?? "Untitled Bill",
        status: b.status ?? "unknown",
        category: b.category ?? null,
      })),
    conflicts: context.activeWars,
    tariffs: playerTariffs,
    embargoes: playerEmbargoes,
    pendingOrgProposals: context.pendingLegislation.map((p) => ({
      id: p._id.toString(),
      organizationId: p.organizationId,
      proposingCountryId: p.proposingCountryId,
      type: p.type,
    })),
  });

  return {
    strategicGoals: [...context.ownStrategicGoals],
    bilateralPostures,
    playerAmbitions,
    aiCoordination,
  };
}
