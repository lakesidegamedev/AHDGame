import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { ObjectId } from "mongodb";
import type { Db } from "@/lib/mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Impeachment, ImpeachmentStage } from "@/lib/db/types/impeachment";
import {
  COUNTRY_CONFIGS,
  getSubNationalLegislatureKey,
  type CountryId,
} from "@/lib/constants/countries";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";
import { getExecutiveOfficialFilter } from "@/lib/elections/executiveOfficeFilters";
import { snapshotImpeachmentChamber } from "./impeachmentTally";
import { loadImpeachmentFilingWindow } from "./filingWindow";
import { resolvePartyImpeachmentSponsor } from "./partySponsor";
import { governorOfficialFilter, officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { getGameStateCore } from "@/lib/gameState";
import { badRequest, forbidden } from "@/lib/api/errors";
import {
  IMPEACHMENT_COOLDOWN_TURNS,
  IMPEACHMENT_POST_ELECTION_PROTECTION_TURNS,
  IMPEACHMENT_HOUSE_VOTING_TURNS,
  IMPEACHMENT_SENATE_VOTING_TURNS,
} from "@/lib/constants/impeachment";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { impeachmentsCollection } from "@/lib/db/repositories/impeachments";
import { getCountryState } from "@/lib/countryState";

export interface FileImpeachmentOpts {
  /** "president" = national two-chamber; "governor" = single state-legislature vote. */
  office: "president" | "governor" | "vicePresident" | "cabinet";
  targetCabinetMemberId?: ObjectId;
  targetNppId?: ObjectId;
  proposeViaPartyNpp?: boolean;
  /** Required for "governor": the state whose legislature tries the case. */
  state?: string;
  /** Required for "president"; optional cross-check for "governor" (resolved from state). */
  targetCharacterId?: ObjectId;
}

/**
 * File articles of impeachment. Presidential systems only.
 * - President: filer must be a sitting lower-chamber member; two-chamber flow
 *   (House impeach -> Senate convict). Starts at stage "house".
 * - Governor: filer must be a sitting member of that state's legislature; the
 *   state legislature is single-chamber, so the case is a single conviction vote
 *   (2/3). Starts directly at stage "senate" (the conviction stage). The target
 *   is resolved from the sitting governor of the state.
 * Guards against a duplicate active case and a per-target cooldown either way.
 */
export async function fileArticlesOfImpeachment(
  db: Db,
  countryId: CountryId,
  filer: Pick<Character, "_id" | "name" | "party" | "countryId">,
  isAdmin: boolean,
  opts: FileImpeachmentOpts
): Promise<{ impeachmentId: string }> {
  return withSessionDb(db, (tx) => fileArticlesInTransaction(tx, countryId, filer, isAdmin, opts));
}

async function fileArticlesInTransaction(
  db: Db,
  countryId: CountryId,
  filer: Pick<Character, "_id" | "name" | "party" | "countryId">,
  isAdmin: boolean,
  opts: FileImpeachmentOpts
): Promise<{ impeachmentId: string }> {
  const config = COUNTRY_CONFIGS[countryId];
  if (!config) throw badRequest("Unknown country");
  const runtimeState = await getCountryState(db, countryId);
  if (runtimeState.governmentType !== "presidential") {
    throw badRequest(
      "Impeachment applies to presidential systems. Parliamentary governments use a vote of no confidence."
    );
  }

  if (
    !countryHasFeature("impeachmentVicePresidentAndCabinet", countryId) &&
    (opts.office === "vicePresident" || opts.office === "cabinet")
  ) {
    throw badRequest("This office can only be impeached in the United States.");
  }
  const currentTurn = (await getGameStateCore(db))?.currentTurn ?? 0;
  const officials = electedOfficialsCollection(db);

  const partyAccess = opts.proposeViaPartyNpp
    ? await resolvePartyImpeachmentSponsor(
        db,
        countryId,
        filer,
        opts.office === "governor" ? "governor" : "president",
        opts.state
      )
    : null;
  if (partyAccess && !partyAccess.authorized) {
    throw forbidden(
      "Only an authorized party chair may direct a party legislator to file articles."
    );
  }
  if (partyAccess && !partyAccess.npp) {
    throw badRequest("No eligible party legislator is available in the filing chamber.");
  }
  const sponsor = partyAccess?.npp;

  let targetCharacterId: ObjectId | undefined;
  let targetNppId: ObjectId | undefined;
  let targetCabinetNominationId: ObjectId | undefined;
  let targetCabinetSeatedAt: Date | undefined;
  let initialStage: ImpeachmentStage;
  let state: string | undefined;

  if (opts.office === "governor") {
    state = opts.state;
    if (!state) throw badRequest("A state is required to impeach a governor.");

    // Filer must be a sitting member of that state's legislature (admins bypass).
    if (sponsor || !isAdmin) {
      const stateChamber = getSubNationalLegislatureKey(countryId);
      const filerOfficial = await officials.findOne({
        ...officialsCountryScope(countryId),
        ...(sponsor
          ? { nppId: sponsor._id, isNPP: true, seatsHeld: { $ne: 0 } }
          : { characterId: filer._id }),
        officeType: stateChamber,
        state,
      });
      if (!filerOfficial) {
        throw forbidden(
          `You must be a sitting member of the ${state} state legislature to file articles of impeachment.`
        );
      }
    }

    const governor = await officials.findOne(governorOfficialFilter(countryId, state));
    if (!governor || !governor.characterId) {
      throw badRequest(`There is no sitting governor of ${state} to impeach.`);
    }
    const fence = await officials.updateOne(
      { _id: governor._id, characterId: governor.characterId },
      { $inc: { impeachmentFilingRevision: 1 } }
    );
    if (!fence.matchedCount) throw badRequest("The governor changed.");
    targetCharacterId = governor.characterId;
    if (
      opts.targetCharacterId &&
      opts.targetCharacterId.toString() !== targetCharacterId.toString()
    ) {
      throw badRequest("That character is not the sitting governor of this state.");
    }
    initialStage = "senate"; // single-chamber conviction vote
  } else {
    if (!opts.targetCharacterId && !opts.targetNppId) throw badRequest("A target is required.");
    if (opts.targetNppId && (opts.office !== "cabinet" || opts.targetCharacterId))
      throw badRequest("Invalid target identity.");

    if (opts.office === "cabinet") {
      if (!opts.targetCabinetMemberId) throw badRequest("A cabinet appointment is required.");
      const member = await cabinetMembersCollection(db).findOne({
        _id: opts.targetCabinetMemberId,
        countryId: "US",
        ...(opts.targetNppId
          ? { nppId: opts.targetNppId, isNPP: true, characterId: null }
          : { characterId: opts.targetCharacterId, isNPP: { $ne: true } }),
        acting: { $ne: true },
      });
      if (!member)
        throw badRequest(
          "That confirmed cabinet appointment is no longer occupied by this character."
        );
      targetCabinetSeatedAt = member.confirmedAt ?? member.createdAt;
      if (opts.targetNppId) {
        const nomination =
          member.confirmedAt instanceof Date
            ? await cabinetNominationsCollection(db).findOne({
                countryId: "US",
                positionId: member.positionId,
                status: "confirmed",
                nomineeMode: "npp",
                nomineeNppId: opts.targetNppId,
                confirmedAt: member.confirmedAt,
              })
            : null;
        if (!nomination)
          throw badRequest("This NPP appointment has no matching Senate confirmation.");
        targetCabinetNominationId = nomination._id;
      }
      const fence = await cabinetMembersCollection(db).updateOne(
        {
          _id: member._id,
          ...(opts.targetNppId
            ? { nppId: opts.targetNppId, isNPP: true, characterId: null }
            : { characterId: opts.targetCharacterId, isNPP: { $ne: true } }),
          acting: { $ne: true },
        },
        { $inc: { impeachmentFilingRevision: 1 } }
      );
      if (!fence.matchedCount) throw badRequest("That cabinet appointment changed.");
    } else {
      const office = opts.office === "vicePresident" ? "vicePresident" : "president";
      const holder = await officials.findOne(getExecutiveOfficialFilter(countryId, office));
      if (!holder?.characterId || !holder.characterId.equals(opts.targetCharacterId))
        throw badRequest(
          `That character is not the sitting ${office === "president" ? "president" : "vice president"}.`
        );
      const fence = await officials.updateOne(
        { _id: holder._id, characterId: holder.characterId },
        { $inc: { impeachmentFilingRevision: 1 } }
      );
      if (!fence.matchedCount) throw badRequest("The office holder changed.");
    }

    if (sponsor || !isAdmin) {
      const lowerOffice = getLowerChamberOfficeType(countryId);
      const filerOfficial = await officials.findOne({
        ...officialsCountryScope(countryId),
        ...(sponsor
          ? { nppId: sponsor._id, isNPP: true, seatsHeld: { $ne: 0 } }
          : { characterId: filer._id }),
        officeType: lowerOffice,
      });
      if (!filerOfficial) {
        throw forbidden(
          `You must be a sitting ${config.legislature.lowerChamber.shortName} member to file articles of impeachment.`
        );
      }
    }
    targetCharacterId = opts.targetCharacterId;
    targetNppId = opts.targetNppId;
    initialStage = "house";
  }

  const targetChar = targetCharacterId
    ? await charactersCollection(db).findOne(
        { _id: targetCharacterId },
        { projection: { _id: 1, name: 1, careerHistory: 1 } }
      )
    : null;
  const targetNpp = targetNppId
    ? await nppsCollection(db).findOne({ _id: targetNppId }, { projection: { _id: 1, name: 1 } })
    : null;
  if (!targetChar && !targetNpp) throw badRequest("Target not found.");
  if (targetCharacterId) {
    await charactersCollection(db).updateOne(
      { _id: targetCharacterId },
      { $inc: { impeachmentFilingRevision: 1 } }
    );
    const filingWindow = await loadImpeachmentFilingWindow(
      db,
      targetChar!,
      countryId,
      opts.office === "governor" ? "governor" : opts.office === "president" ? "president" : "none",
      state,
      currentTurn
    );
    if (filingWindow.remainingTurns > 0)
      throw forbidden(
        `Articles cannot be filed within ${IMPEACHMENT_POST_ELECTION_PROTECTION_TURNS} turns of this official's most recent election. Filing opens on turn ${filingWindow.eligibleOnTurn}, in ${filingWindow.remainingTurns} turns.`
      );
  } else if (targetNppId) {
    await nppsCollection(db).updateOne(
      { _id: targetNppId },
      { $inc: { impeachmentFilingRevision: 1 } }
    );
  }
  const targetFilter = targetCharacterId ? { targetCharacterId } : { targetNppId };

  // One active impeachment per target.
  const active = await impeachmentsCollection(db).findOne({
    countryId,
    ...targetFilter,
    stage: { $in: ["house", "senate"] },
  });
  if (active) {
    throw badRequest("An impeachment against this official is already in progress.");
  }

  // Per-target cooldown against re-filing.
  const lastAttempt = await impeachmentsCollection(db)
    .find({ countryId, ...targetFilter })
    .sort({ turnFiled: -1 })
    .limit(1)
    .toArray();
  if (lastAttempt.length > 0) {
    const elapsed = currentTurn - lastAttempt[0].turnFiled;
    if (elapsed < IMPEACHMENT_COOLDOWN_TURNS) {
      const remaining = IMPEACHMENT_COOLDOWN_TURNS - elapsed;
      throw badRequest(
        `Cannot file another impeachment against this official for ${remaining} more turn${
          remaining === 1 ? "" : "s"
        }.`
      );
    }
  }

  const now = new Date();
  const isGovernor = opts.office === "governor";
  // Freeze the chamber that opens this stage's voting, so an election that
  // re-seats the chamber before the window closes cannot re-weight the ballots.
  const openingChamberOffice = isGovernor
    ? getSubNationalLegislatureKey(countryId)
    : getLowerChamberOfficeType(countryId);
  const openingChamber = await snapshotImpeachmentChamber(
    db,
    countryId,
    openingChamberOffice,
    isGovernor ? state : undefined
  );
  const doc: Impeachment = {
    _id: new ObjectId(),
    countryId,
    ...targetFilter,
    targetName: targetChar?.name ?? targetNpp?.name ?? "Unknown",
    ...(opts.office === "cabinet"
      ? {
          targetCabinetHolder: targetNppId
            ? { kind: "npp" as const, id: targetNppId }
            : { kind: "character" as const, id: targetCharacterId! },
        }
      : {}),
    targetOffice: opts.office,
    ...(opts.office === "cabinet"
      ? {
          targetCabinetMemberId: opts.targetCabinetMemberId,
          ...(targetCabinetNominationId ? { targetCabinetNominationId } : {}),
          ...(targetCabinetSeatedAt ? { targetCabinetSeatedAt } : {}),
        }
      : {}),
    ...(state ? { state } : {}),
    ...(sponsor
      ? {
          filedByNppId: sponsor._id,
          requestedByCharacterId: filer._id,
          requestedByName: filer.name,
        }
      : { filedByCharacterId: filer._id }),
    filedByName: sponsor?.name ?? filer.name,
    stage: initialStage,
    houseVotesFor: 0,
    houseVotesAgainst: 0,
    houseVotesAbstain: 0,
    houseVotes: {},
    // Governor cases have no House stage; the placeholder deadline is unused.
    houseVotingEndsOnTurn: isGovernor ? currentTurn : currentTurn + IMPEACHMENT_HOUSE_VOTING_TURNS,
    senateVotesFor: 0,
    senateVotesAgainst: 0,
    senateVotesAbstain: 0,
    senateVotes: {},
    senateVotingEndsOnTurn: isGovernor ? currentTurn + IMPEACHMENT_SENATE_VOTING_TURNS : null,
    ...(isGovernor ? { senateChamber: openingChamber } : { houseChamber: openingChamber }),
    turnFiled: currentTurn,
    resolvedOnTurn: null,
    createdAt: now,
    updatedAt: now,
  };
  await impeachmentsCollection(db).insertOne(doc);

  await afterCommit(db, async () => {
    try {
      const { awardAchievement, resolveUserIdFromCharacter } = await import("@/lib/achievements");
      const filerUserId = await resolveUserIdFromCharacter(filer._id);
      if (filerUserId) {
        await awardAchievement(filerUserId, "impeachment_filer", filer._id);
      }
    } catch {
      // Best-effort achievement hook.
    }
  });

  return { impeachmentId: doc._id.toString() };
}
