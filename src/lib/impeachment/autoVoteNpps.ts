import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import type { Db } from "@/lib/mongodb";
import { ObjectId, type AnyBulkWriteOperation } from "mongodb";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { Impeachment, ImpeachmentVoteValue } from "@/lib/db/types/impeachment";
import { getExecutiveOfficialFilter } from "@/lib/elections/executiveOfficeFilters";
import { governorOfficialFilter } from "@/lib/db/electedOfficialScope";
import {
  impeachmentChamberOfficialFilter,
  impeachmentStageChamberKey,
  impeachmentStageChamberOfficeType,
} from "./impeachmentTally";
import { resolvePartyTier } from "@/lib/parties/partyTier";
import { seededRng } from "@/lib/elections/rules/successionFill";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";
import type { BillWhip } from "@/lib/db/types/billWhip";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { impeachmentsCollection } from "@/lib/db/repositories/impeachments";

/**
 * Per-axis stance distance (on the shared -5..+5 economic/social axes) within
 * which an NPP counts as ideologically close to the impeachment target. A bloc
 * this close to the target does not auto-vote for removal, whatever its party
 * label says.
 */
const NPP_IMPEACHMENT_STANCE_DISTANCE = 2;

export interface NppImpeachmentVoteInput {
  nppParty: string | undefined;
  /** NPP's stored stance (policies.economic/social, drifted toward its target). */
  nppStance: { economic: number; social: number } | undefined;
  targetParty: string | undefined;
  /** Target's stored character stance; missing on legacy or stance-less docs. */
  targetStance: { economic: number; social: number } | undefined;
  /** Party ids (sequentialId strings) whose tier resolves to Major for this country. */
  majorPartyIds: ReadonlySet<string>;
  /** Injected so outcomes are deterministic under test. */
  rng: () => number;
}

/**
 * Per-axis closeness of two stances. True when BOTH axes sit within
 * {@link NPP_IMPEACHMENT_STANCE_DISTANCE}; null when either side is missing a
 * usable stance, which callers must treat as "no ideology signal".
 */
function nppStanceCloseness(
  a: { economic: number; social: number } | undefined,
  b: { economic: number; social: number } | undefined
): boolean | null {
  if (!a || !b) return null;
  const econ = Math.abs(a.economic - b.economic);
  const social = Math.abs(a.social - b.social);
  if (!Number.isFinite(econ) || !Number.isFinite(social)) return null;
  return econ <= NPP_IMPEACHMENT_STANCE_DISTANCE && social <= NPP_IMPEACHMENT_STANCE_DISTANCE;
}

/**
 * One NPP bloc's impeachment vote. Mirrors the cabinet-confirmation NPP shape:
 * same-party blocs defend the target, opposition Major-party blocs oppose,
 * everything else is graded by ideological distance and uncertainty. Never a
 * blanket yes: a bloc ideologically close to the target abstains rather than
 * remove it, and a bloc with no usable signal (no party, or no stance on
 * either side of a non-major pairing) abstains too. Under the all-seats
 * impeachment bars an abstention weighs against passage, so abstain is the
 * conservative default.
 */
export function nppImpeachmentVote(input: NppImpeachmentVoteInput): ImpeachmentVoteValue {
  const { nppParty, nppStance, targetParty, targetStance, majorPartyIds, rng } = input;

  // Partyless blocs have no stake to model.
  if (!nppParty) return "abstain";

  // Same party as the target: defend.
  if (targetParty && nppParty === targetParty) return "nay";

  const close = nppStanceCloseness(nppStance, targetStance);
  const bothMajor = !!targetParty && majorPartyIds.has(nppParty) && majorPartyIds.has(targetParty);

  // Opposition Major party: opposes removal unless ideologically close to the
  // target, in which case the vote is genuinely uncertain.
  if (bothMajor) {
    return close === true ? (rng() < 0.5 ? "aye" : "abstain") : "aye";
  }

  // Minor or unaligned party: only back removal on clear ideological distance.
  if (close === false) return rng() < 0.5 ? "aye" : "abstain";
  return "abstain";
}

/** Distinct non-independent party ids (sequentialId strings) in a set of officials. */
function collectPartyIds(
  officials: Array<Pick<ElectedOfficial, "party">>,
  targetParty: string | undefined
): number[] {
  const ids = new Set<number>();
  for (const party of [...officials.map((o) => o.party), targetParty]) {
    if (!party || party === "independent") continue;
    const n = Number(party);
    if (Number.isInteger(n) && n > 0) ids.add(n);
  }
  return [...ids];
}

function targetOfficialFilter(impeachment: Impeachment): Record<string, unknown> {
  if (impeachment.targetOffice !== "governor" || !impeachment.state) {
    return getExecutiveOfficialFilter(
      impeachment.countryId,
      impeachment.targetOffice === "vicePresident" ? "vicePresident" : "president"
    );
  }
  return governorOfficialFilter(impeachment.countryId, impeachment.state);
}

async function targetSignal(db: Db, imp: Impeachment) {
  const holder =
    imp.targetOffice === "cabinet" && imp.targetCabinetMemberId
      ? await cabinetMembersCollection(db).findOne(
          { _id: imp.targetCabinetMemberId },
          { projection: { party: 1 } }
        )
      : await electedOfficialsCollection(db).findOne(targetOfficialFilter(imp), {
          projection: { party: 1 },
        });
  const person = imp.targetNppId
    ? await nppsCollection(db).findOne({ _id: imp.targetNppId }, { projection: { policies: 1 } })
    : imp.targetCharacterId
      ? await charactersCollection(db).findOne(
          { _id: imp.targetCharacterId },
          { projection: { policies: 1 } }
        )
      : null;
  return { party: holder?.party, policies: person?.policies };
}

export interface ImpeachmentFallbackContext {
  targetParty: string | undefined;
  targetStance: { economic: number; social: number } | undefined;
  majorPartyIds: ReadonlySet<string>;
}

/**
 * Load the ideology signal an impeachment ballot is graded against: the
 * target's party and stance, plus the country's Major-tier party ids.
 *
 * Shared with the soft-whip fallback in `applyWhipVotesToImpeachment`, so a
 * bloc that resists a whip lands on exactly the same vote it would have cast
 * on its own.
 */
export async function loadImpeachmentFallbackContext(
  db: Db,
  impeachment: Impeachment
): Promise<ImpeachmentFallbackContext> {
  const [target, parties] = await Promise.all([
    targetSignal(db, impeachment),
    politicalPartiesCollection(db)
      .find({ countryId: impeachment.countryId })
      .project<Pick<PoliticalParty, "sequentialId" | "tier" | "isDefault">>({
        sequentialId: 1,
        tier: 1,
        isDefault: 1,
      })
      .toArray(),
  ]);

  const majorPartyIds = new Set<string>();
  for (const party of parties) {
    if (resolvePartyTier(party) === "major" && party.sequentialId != null) {
      majorPartyIds.add(String(party.sequentialId));
    }
  }

  return {
    targetParty: target?.party,
    targetStance: target.policies as { economic: number; social: number } | undefined,
    majorPartyIds,
  };
}

/**
 * Give every NPP bloc a graded impeachment vote and keep it current.
 *
 * The target's party votes nay; opposition Major-party blocs vote aye unless
 * they sit ideologically close to the target (stance distance, then it is a
 * coin flip between aye and abstain); minor-party and unaligned blocs vote aye
 * only on clear ideological distance and abstain otherwise. A ballot the
 * target's current party or stance no longer implies is re-graded in place,
 * unless the bloc is voting the direction of a standing party whip: a bloc on
 * its party's whip line stays on it. Coin flips are seeded per bloc, stage and
 * target party when no rng is injected, so re-grading is stable. The returned
 * map includes votes successfully written by this pass and can be tallied
 * immediately without another database read.
 *
 * `rng` is injectable so resolution outcomes are deterministic under test.
 */
export async function autoVoteNppsForImpeachmentStage(
  db: Db,
  impeachment: Impeachment,
  rng?: () => number
): Promise<Record<string, ImpeachmentVoteValue>> {
  if (impeachment.stage !== "house" && impeachment.stage !== "senate") return {};

  const officeType = impeachmentStageChamberOfficeType(impeachment);
  if (!officeType) return {};

  const voteField = impeachment.stage === "house" ? "houseVotes" : "senateVotes";
  const votesForField = impeachment.stage === "house" ? "houseVotesFor" : "senateVotesFor";
  const votesAgainstField =
    impeachment.stage === "house" ? "houseVotesAgainst" : "senateVotesAgainst";
  const votesAbstainField =
    impeachment.stage === "house" ? "houseVotesAbstain" : "senateVotesAbstain";
  const votes = { ...(impeachment[voteField] ?? {}) };

  const target = await targetSignal(db, impeachment);
  const targetParty = target.party;

  const officials = await electedOfficialsCollection(db)
    .find({
      ...impeachmentChamberOfficialFilter(
        impeachment.countryId,
        officeType,
        impeachment.targetOffice === "governor" ? impeachment.state : undefined
      ),
      isNPP: true,
    })
    .project<Pick<ElectedOfficial, "nppId" | "party" | "seatsHeld">>({
      nppId: 1,
      party: 1,
      seatsHeld: 1,
    })
    .toArray();

  // Stances: each bloc's NPP doc, plus the target character's own stance.
  const nppIdList = officials
    .map((o) => o.nppId)
    .filter((id): id is ObjectId => id instanceof ObjectId);
  const nppDocs = await (nppIdList.length > 0
    ? nppsCollection(db)
        .find({ _id: { $in: nppIdList } })
        .project<Pick<NPP, "_id" | "policies">>({ _id: 1, policies: 1 })
        .toArray()
    : Promise.resolve([] as Array<Pick<NPP, "_id" | "policies">>));
  const stanceByNppId = new Map(
    nppDocs.map((n) => [
      n._id.toString(),
      n.policies as { economic: number; social: number } | undefined,
    ])
  );
  const targetStance = target.policies as { economic: number; social: number } | undefined;

  // Major-party ids for this country, from the live party tier (party docs are
  // country-scoped; legacy rows fall back via resolvePartyTier).
  const partyNumIds = collectPartyIds(officials, targetParty);
  const majorPartyIds = new Set<string>();
  if (partyNumIds.length > 0) {
    const parties = await politicalPartiesCollection(db)
      .find({ countryId: impeachment.countryId, sequentialId: { $in: partyNumIds } })
      .project<Pick<PoliticalParty, "sequentialId" | "tier" | "isDefault">>({
        sequentialId: 1,
        tier: 1,
        isDefault: 1,
      })
      .toArray();
    for (const party of parties) {
      if (resolvePartyTier(party) === "major" && party.sequentialId != null) {
        majorPartyIds.add(String(party.sequentialId));
      }
    }
  }

  const whips = await billWhipsCollection(db)
    .find({
      targetType: "impeachmentVote",
      targetId: impeachment._id,
      chamber: impeachmentStageChamberKey(impeachment) ?? "",
      audience: { $ne: "character" },
    })
    .project<Pick<BillWhip, "direction" | "partyId">>({ partyId: 1, direction: 1 })
    .toArray();
  const whipLineByParty = new Map<string, Set<ImpeachmentVoteValue>>();
  for (const whip of whips) {
    const value: ImpeachmentVoteValue = whip.direction === "for" ? "aye" : "nay";
    const line = whipLineByParty.get(whip.partyId) ?? new Set<ImpeachmentVoteValue>();
    line.add(value);
    whipLineByParty.set(whip.partyId, line);
  }

  const tallyOf = (value: ImpeachmentVoteValue) =>
    value === "aye" ? votesForField : value === "nay" ? votesAgainstField : votesAbstainField;

  const ops: AnyBulkWriteOperation<Impeachment>[] = [];
  const written: Array<{ nppKey: string; choice: ImpeachmentVoteValue }> = [];
  const now = new Date();
  const seenNppIds = new Set<string>();
  // NPP blocs are weighted by the chamber frozen on the case when the stage
  // opened, matching the tally that decides the stage.
  const chamberSnapshot =
    impeachment.stage === "house" ? impeachment.houseChamber : impeachment.senateChamber;
  for (const official of officials) {
    if (!official.nppId) continue;
    const nppId = official.nppId.toString();
    if (seenNppIds.has(nppId)) continue;
    seenNppIds.add(nppId);

    const nppKey = `npp_${nppId}`;
    const previousVote = votes[nppKey];
    if (previousVote && whipLineByParty.get(official.party ?? "")?.has(previousVote)) continue;

    const choice = nppImpeachmentVote({
      nppParty: official.party,
      nppStance: stanceByNppId.get(nppId),
      targetParty,
      targetStance,
      majorPartyIds,
      rng:
        rng ??
        seededRng(
          `${impeachment._id.toString()}:${impeachment.stage}:${nppId}:${targetParty ?? ""}`
        ),
    });
    if (previousVote === choice) continue;

    const weight = chamberSnapshot?.weights[nppKey] ?? official.seatsHeld ?? 1;
    ops.push({
      updateOne: previousVote
        ? {
            filter: {
              _id: impeachment._id,
              stage: impeachment.stage,
              [`${voteField}.${nppKey}`]: previousVote,
            },
            update: {
              $set: { [`${voteField}.${nppKey}`]: choice, updatedAt: now },
              $inc: { [tallyOf(choice)]: weight, [tallyOf(previousVote)]: -weight },
            },
          }
        : {
            filter: {
              _id: impeachment._id,
              stage: impeachment.stage,
              [`${voteField}.${nppKey}`]: { $exists: false },
            },
            update: {
              $set: { [`${voteField}.${nppKey}`]: choice, updatedAt: now },
              $inc: { [tallyOf(choice)]: weight },
            },
          },
    });
    written.push({ nppKey, choice });
  }

  if (ops.length > 0) {
    await impeachmentsCollection(db).bulkWrite(ops);
    for (const { nppKey, choice } of written) votes[nppKey] = choice;
  }

  return votes;
}
