import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
/**
 * Shared helpers for the bill-lifecycle engine and the (legacy) US processor.
 * Extracted from billLifecycle.ts so both it and the unified engine can use them
 * without a circular import.
 */
import { ObjectId } from "mongodb";
import { clotureVotesRequired } from "./clotureRules";
import { createNotifications } from "@/lib/notifications";
import { didPass } from "@/lib/billLifecycleHelpers";
import type { Bill, BillStatus, ElectedOfficial } from "@/lib/db/types";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getChamberKeyForOfficeType } from "@/lib/legislature/chamberOfficeType";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import type { Document } from "mongodb";
import { logger } from "@/lib/observability/logger";

type LifecycleDb = Awaited<ReturnType<typeof import("@/lib/mongodb").getDb>>;

/**
 * The chamber's own name, from the country's config — "House of Commons", not
 * "Senate". Falls back to the office type so an unknown key still reads sensibly.
 */
function chamberNameForOfficeType(countryId: string, officeType: string): string {
  const config = getCountryConfig(countryId as CountryId);
  if (!config) return officeType;
  const chamberKey = getChamberKeyForOfficeType(countryId as CountryId, officeType);
  const { lowerChamber, upperChamber } = config.legislature;
  if (chamberKey === lowerChamber.key) return lowerChamber.name;
  if (upperChamber && chamberKey === upperChamber.key) return upperChamber.name;
  return officeType;
}

/**
 * A filibustered bill needs 3/5 of votes cast (for + against + abstain) to be
 * "for", not a simple majority. Quorum-based, not seat-based: non-voters don't
 * count against the bill, but abstentions raise the bar.
 */
export async function didPassWithFilibusterCheck(
  db: LifecycleDb,
  bill: Bill,
  votesFor: number,
  votesAgainst: number,
  votesAbstain: number = 0
): Promise<boolean> {
  if (!bill.filibusterInvocations?.length) return didPass(votesFor, votesAgainst);

  const filibusterPolicy = await statePoliciesCollection<Document>(db).findOne({
    stateId: "federal",
    legislationTypeId: "senate_filibuster_rules",
  });
  if (filibusterPolicy && filibusterPolicy.effectDirection === -1) {
    return didPass(votesFor, votesAgainst);
  }

  const votesCast = votesFor + votesAgainst + votesAbstain;
  if (votesCast === 0) return false;
  const clotureThreshold = clotureVotesRequired(votesCast);
  return votesFor >= clotureThreshold;
}

/** Notify the bill country's sitting President (player) that a bill is on their desk. No-op if vacant or NPP. */
export async function notifyPresidentBillAwaitingSignature(
  db: LifecycleDb,
  bill: Pick<Bill, "_id" | "title" | "countryId">
): Promise<void> {
  const presidentOfficial = await electedOfficialsCollection(db).findOne({
    countryId: bill.countryId ?? "US",
    officeType: "president",
    characterId: { $ne: null },
    isNPP: { $ne: true },
  });
  if (!presidentOfficial?.characterId) return;

  const presidentChar = await charactersCollection(db).findOne(
    { _id: presidentOfficial.characterId },
    { projection: { userId: 1 } }
  );
  if (!presidentChar?.userId) return;

  await afterCommit(db, () =>
    createNotifications([
      {
        userId: presidentChar.userId,
        type: "bill_enrolled",
        title: "Bill Awaiting Your Signature",
        message: `"${bill.title}" passed Congress and is on your desk. Sign or veto it before the deadline, or it may become law without your signature.`,
        metadata: {
          billId: bill._id.toString(),
          countryId: bill.countryId ?? "US",
          action: "sign_or_veto",
          recipientCharacterId: presidentOfficial.characterId!.toString(),
        },
      },
    ])
  );
}

/** Notify all seated members of a chamber that a bill vote has opened. */
export async function notifyChambersVoteOpen(
  db: LifecycleDb,
  bill: Bill,
  chamberType: string
): Promise<void> {
  const officials = await electedOfficialsCollection(db)
    // ⚠️ `countryId` was missing. The US, BR and others all share the house/senate
    // office-type keys (the collision `npp/billVoting.ts` works around per bill), so
    // this notified legislators in EVERY country that used the same key. Pre-existing,
    // but PR3 fans this out across every qualifying member of a bloc, which would turn
    // a latent leak into Brazilian legislators being pinged about a NATO bill.
    .find({
      countryId: bill.countryId ?? "US",
      officeType: chamberType,
      characterId: { $ne: null },
      isNPP: { $ne: true },
    })
    .project<ElectedOfficial>({ characterId: 1, countryId: 1, officeType: 1 })
    .toArray();

  const charIds = officials
    .map((o) => o.characterId)
    .filter((id): id is ObjectId => id instanceof ObjectId);

  const chars = await charactersCollection(db)
    .find({ _id: { $in: charIds } }, { projection: { _id: 1, userId: 1 } })
    .toArray();

  // House/Senate was hardcoded, so a Commons vote announced itself as the Senate.
  // Harmless while only the US reached this; PR3 fans it across a whole bloc.
  const chamberName = chamberNameForOfficeType(bill.countryId ?? "US", chamberType);

  await afterCommit(db, () =>
    createNotifications(
      chars.map((c) => ({
        userId: c.userId,
        type: "bill_vote_open",
        title: "Vote Now Open",
        message: `Voting on "${bill.title}" is now open in the ${chamberName}.`,
        metadata: { billId: bill._id.toString(), recipientCharacterId: c._id.toString() },
      }))
    )
  );
}

/** Notify the voting chambers for several newly opened bills with bounded reads. */
export async function buildBillVoteOpenNotifications(
  db: LifecycleDb,
  openings: Array<{ bill: Pick<Bill, "_id" | "countryId" | "title">; chamberType: string }>,
  stateId?: string
) {
  if (openings.length === 0) return [];
  const chamberFilters = [
    ...new Map(
      openings.map(({ bill, chamberType }) => [
        `${bill.countryId ?? "US"}:${chamberType}`,
        { countryId: bill.countryId ?? "US", officeType: chamberType },
      ])
    ).values(),
  ];
  const officials = await electedOfficialsCollection(db)
    .find(
      {
        $or: chamberFilters,
        ...(stateId ? { state: stateId } : {}),
        characterId: { $ne: null },
        isNPP: { $ne: true },
      },
      { projection: { characterId: 1, countryId: 1, officeType: 1 } }
    )
    .toArray();
  const characterIds = [
    ...new Map(
      officials
        .map((official) => official.characterId)
        .filter((id): id is ObjectId => id instanceof ObjectId)
        .map((id) => [id.toString(), id])
    ).values(),
  ];
  const characters = await charactersCollection(db)
    .find({ _id: { $in: characterIds } }, { projection: { _id: 1, userId: 1 } })
    .toArray();
  const characterById = new Map(
    characters.map((character) => [character._id.toString(), character])
  );
  const characterIdsByChamber = new Map<string, Set<string>>();
  for (const official of officials) {
    if (!official.characterId) continue;
    const key = `${official.countryId ?? "US"}:${official.officeType}`;
    const recipientIds = characterIdsByChamber.get(key) ?? new Set<string>();
    recipientIds.add(official.characterId.toString());
    characterIdsByChamber.set(key, recipientIds);
  }

  return openings.flatMap(({ bill, chamberType }) => {
    const recipientIds =
      characterIdsByChamber.get(`${bill.countryId ?? "US"}:${chamberType}`) ?? [];
    const chamberName = stateId
      ? (getCountryConfig(bill.countryId ?? "US")?.subNationalChamber?.name ??
        "regional legislature")
      : chamberNameForOfficeType(bill.countryId ?? "US", chamberType);
    return [...recipientIds].flatMap((characterId) => {
      const character = characterById.get(characterId);
      return character?.userId
        ? [
            {
              userId: character.userId,
              type: "bill_vote_open" as const,
              title: "Vote Now Open",
              message: `Voting on "${bill.title}" is now open in the ${chamberName}.`,
              metadata: {
                billId: bill._id.toString(),
                countryId: bill.countryId ?? "US",
                ...(stateId ? { stateId } : {}),
                chamberOfficeType: chamberType,
                recipientCharacterId: character._id.toString(),
              },
            },
          ]
        : [];
    });
  });
}

export async function notifyBillsVoteOpen(
  db: LifecycleDb,
  openings: Array<{ bill: Bill; chamberType: string }>
): Promise<void> {
  const inputs = await buildBillVoteOpenNotifications(db, openings);
  if (inputs.length) await afterCommit(db, () => createNotifications(inputs, unboundDb(db)));
}

/** Notify the sponsor (and co-sponsors) of a bill outcome. */
export async function notifySponsor(
  db: LifecycleDb,
  bill: Bill,
  type: Bill["status"]
): Promise<void> {
  const notifyIds: ObjectId[] = [];
  if (bill.sponsorId) notifyIds.push(bill.sponsorId);
  for (const cs of bill.coSponsors ?? []) notifyIds.push(cs.characterId);

  if (notifyIds.length === 0) return;

  const chars = await charactersCollection(db)
    .find({ _id: { $in: notifyIds } }, { projection: { _id: 1, userId: 1 } })
    .toArray();

  const notifMap: Record<
    BillStatus,
    {
      nType:
        | "bill_passed_chamber"
        | "bill_failed_chamber"
        | "bill_enrolled"
        | "bill_signed"
        | "bill_vetoed";
      title: string;
      message: string;
    }
  > = {
    passed_origin: {
      nType: "bill_passed_chamber",
      title: "Bill Passed Chamber",
      message: `"${bill.title}" passed the ${bill.originChamber === "house" ? "House" : "Senate"} and moves to the other chamber.`,
    },
    active_both: {
      // Entering a concurrent vote is not a chamber PASSING — both chambers open at
      // once. The sponsor is told the floor is open, not that anything advanced.
      nType: "bill_passed_chamber",
      title: "Bill Before Both Chambers",
      message: `"${bill.title}" is before both chambers at once. Each votes separately, and both must pass.`,
    },
    active_other: {
      nType: "bill_passed_chamber",
      title: "Bill Passed Chamber",
      message: `"${bill.title}" passed the ${bill.originChamber === "house" ? "House" : "Senate"} and moves to the other chamber.`,
    },
    enrolled: {
      nType: "bill_enrolled",
      title: "Bill Enrolled",
      message: `"${bill.title}" passed both chambers and has been sent to the President.`,
    },
    signed: {
      nType: "bill_signed",
      title: "Bill Signed Into Law",
      message: `"${bill.title}" has been signed into law.`,
    },
    ratifying: {
      nType: "bill_passed_chamber",
      title: "State Ratification Open",
      message: `"${bill.title}" passed both chambers of Congress. State legislatures are now voting on ratification.`,
    },
    ratified: {
      nType: "bill_signed",
      title: "Amendment Ratified",
      message: `"${bill.title}" was ratified and applies to future presidential races.`,
    },
    vetoed: {
      nType: "bill_vetoed",
      title: "Bill Vetoed",
      message: `"${bill.title}" was vetoed by the President.`,
    },
    failed: {
      nType: "bill_failed_chamber",
      title: "Bill Failed",
      // The doc handed to the notifier is the pre-transition one, so a concurrent
      // bill still reads `active_both` here. Naming a chamber would be a coin flip:
      // `currentChamber` is the lower house on every one of these bills, whichever
      // chamber actually voted it down.
      message:
        bill.status === "ratifying"
          ? `"${bill.title}" did not receive enough state ratifications.`
          : bill.status === "active_both"
            ? `"${bill.title}" failed. A bill before both chambers has to clear both, and at least one voted it down.`
            : `"${bill.title}" failed to pass the ${bill.currentChamber === "house" ? "House" : "Senate"}.`,
    },
    floor_denied: {
      nType: "bill_failed_chamber",
      title: "Floor Vote Declined",
      message: `The majority leader declined a floor vote on "${bill.title}".`,
    },
    proposed: { nType: "bill_passed_chamber", title: "", message: "" },
    active: { nType: "bill_passed_chamber", title: "", message: "" },
    withdrawn: { nType: "bill_passed_chamber", title: "", message: "" },
    veto_override: {
      nType: "bill_vetoed",
      title: "Bill Vetoed — Override Vote Open",
      message: `"${bill.title}" was vetoed. Congress has 24 hours to attempt a veto override.`,
    },
    override_failed: {
      nType: "bill_failed_chamber",
      title: "Veto Override Failed",
      message: `The veto override for "${bill.title}" failed. The bill is dead.`,
    },
    filibustered: { nType: "bill_passed_chamber", title: "", message: "" },
    // JP-specific statuses
    cabinet_review: { nType: "bill_passed_chamber", title: "", message: "" },
    override_shugiin: {
      nType: "bill_passed_chamber",
      title: "Shugiin Override Vote Open",
      message: `"${bill.title}" was rejected by the Sangiin. The Shugiin has 24 hours to attempt a 2/3 override.`,
    },
  };

  const info = notifMap[type];
  if (!info?.title) return;

  await afterCommit(db, () =>
    createNotifications(
      chars.map((c) => ({
        userId: c.userId,
        type: info.nType,
        title: info.title,
        message: info.message,
        metadata: { billId: bill._id.toString(), recipientCharacterId: c._id.toString() },
      }))
    )
  );
}

export async function awardLawmakerAchievementForSponsor(
  bill: Pick<Bill, "sponsorId">
): Promise<void> {
  if (!bill.sponsorId) return;

  try {
    const { awardAchievement, resolveUserIdFromCharacter } = await import("@/lib/achievements");
    const { checkBillEnactedAchievements } = await import("@/lib/achievements/triggers");
    const sponsorUserId = await resolveUserIdFromCharacter(bill.sponsorId);
    if (sponsorUserId) {
      if (typeof checkBillEnactedAchievements === "function") {
        await checkBillEnactedAchievements(sponsorUserId, bill.sponsorId);
      } else {
        await awardAchievement(sponsorUserId, "lawmaker", bill.sponsorId);
      }
    }
  } catch (e) {
    logger.warn("lifecycleHelpers", "Achievement check failed", { error: e });
  }
}

export type { LifecycleDb };
