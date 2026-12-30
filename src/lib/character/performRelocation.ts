import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { claimCountryPlace, type CountryFullRefusal } from "@/lib/players/countryLimit";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import { flushServerPosthog } from "@/lib/analytics/serverPosthog";
import type { Db, ObjectId } from "mongodb";
import type { Character, CareerEvent } from "@/lib/db/types/character";
import type { State } from "@/lib/db/types/state";
import {
  withdrawAllActiveCandidacies,
  cleanupPartyPositionsOnSwitch,
} from "@/lib/utils/electionCandidacy";
import { updatePartyPresence } from "@/lib/turn/partyOrg/presence";
import { cleanupCaucusParticipationForCharacters } from "@/lib/caucus/cleanupCaucusParticipationForCharacters";
import { closeCeoTenure } from "@/lib/corporations/ceoHistory";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { officeResignsOnRelocation } from "@/lib/character/officeResignsOnRelocation";
import { severFromChainOfCommand } from "@/lib/military/severFromChainOfCommand";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { parliamentaryGovernmentsCollection } from "@/lib/db/repositories/parliamentaryGovernments";

/** The destination country is full. Carries the message the player reads. */
export class CountryFullError extends Error {
  constructor(readonly refusal: CountryFullRefusal) {
    super(refusal.message);
    this.name = "CountryFullError";
  }
}

export interface RelocationOutcome {
  resignedFromOffice: string | null;
  ceoResignedFrom: string | null;
  chairResignedFrom: string | null;
  leftPartyName: string | null;
  clearedStateLeadership: string[];
  withdrawnGeneralElections: number;
  withdrawnStatePartyElections: number;
  withdrawnNationalPartyElections: number;
  withdrawnCommitteeElections: number;
  countryChanged: boolean;
  /**
   * Commands the character led in the country they left, by name. Empty for
   * everyone who commanded nothing, which is almost everyone.
   */
  relinquishedCommands: string[];
}

export interface PerformRelocationOptions {
  /** Player route has confirmed departure for an out-of-frontier destination. */
  leaveParty?: boolean;
  /** Refuse with CountryFullError when a move to another country finds it full. */
  enforceCountryLimit?: boolean;
  /** If set, the CEO auto-resign step is skipped when the active corp matches this id. */
  skipCeoResignForCorpId?: ObjectId;
}

/**
 * Apply the full relocation pipeline to a character. Assumes the caller has
 * validated: target state exists, character is not already there, and any
 * cooldown/permission checks.
 *
 * When options.skipCeoResignForCorpId is supplied, the CEO auto-resign step is
 * skipped if that corp is the one the character leads. Used by the combined
 * character+corp relocation flow.
 */
export async function performRelocation(
  db: Db,
  character: Character,
  targetState: State,
  options: PerformRelocationOptions = {}
): Promise<RelocationOutcome> {
  return withSessionDb(db, (db) =>
    performRelocationInTransaction(db, character, targetState, options)
  );
}

async function performRelocationInTransaction(
  db: Db,
  character: Character,
  targetState: State,
  options: PerformRelocationOptions
): Promise<RelocationOutcome> {
  const characterId = character._id;
  const oldStateId = character.homeState;
  const newStateId = targetState._id;
  const oldCountryId = character.countryId;
  const newCountryId = targetState.countryId;
  const countryChanged = oldCountryId !== newCountryId;
  const leaveParty = countryChanged || options.leaveParty === true;
  const now = new Date();
  // lastRelocatedAt anchors the relocation cooldown, so write it on the game
  // clock — the comparison side in the relocate routes is on game time too.
  const { getGameTime } = await import("@/lib/time/gameTime");
  const gameTime = await getGameTime();
  const lastRelocatedAt = gameTime.effectiveNow;
  const lastRelocatedTurn = gameTime.currentTurn;

  // Claimed before any other write, in the same transaction as the move.
  if (countryChanged && options.enforceCountryLimit) {
    const full = await claimCountryPlace(db, newCountryId, gameTime.effectiveNow);
    if (full) throw new CountryFullError(full);
  }

  // Auto-resign from office when residency breaks: state seats always resign;
  // country-scoped seats only on a country change.
  let resignedFromOffice: string | null = null;
  if (
    character.currentOffice &&
    officeResignsOnRelocation(character.currentOffice, countryChanged)
  ) {
    const officeType = character.currentOffice.type;
    const officeState = "state" in character.currentOffice ? character.currentOffice.state : null;
    await electedOfficialsCollection<Document>(db).updateOne(
      { characterId },
      {
        $set: {
          characterId: null,
          characterName: null,
          party: null,
          electedAt: null,
          updatedAt: now,
        },
      }
    );
    resignedFromOffice = officeState ? `${officeType} (${officeState})` : officeType;
  }

  // 2. Withdraw from every active candidacy (no longer a blocking precondition).
  const withdrawals = await withdrawAllActiveCandidacies(characterId, db);

  // 3. Auto-resign CEO of any corporation, unless the caller has asked us to
  //    keep them in place for the matching corp (combined char+corp move).
  let ceoResignedFrom: string | null = null;
  const ceoCorp = await corporationsCollection(db).findOne({
    ceoId: characterId,
    ceoVacant: { $ne: true },
  });
  const skipForCorpId = options.skipCeoResignForCorpId;
  const keepCeo = !!(
    ceoCorp &&
    ((skipForCorpId && ceoCorp._id.toString() === skipForCorpId.toString()) ||
      // National Corporation CEOs have relaxed country-level residency (HQ-state
      // exempt): a relocation that keeps the player in the NatCorp's country does
      // not unseat them. Moving to a different country still breaks residency.
      (isStateOwned(ceoCorp) && ceoCorp.countryId === newCountryId))
  );
  if (ceoCorp && !keepCeo) {
    await corporationsCollection(db).updateOne(
      { _id: ceoCorp._id },
      {
        $set: { ceoVacant: true, updatedAt: now },
        $unset: { ceoId: "", userId: "" },
      }
    );
    await closeCeoTenure(db, ceoCorp._id, {
      holderId: characterId,
      turn: gameTime.currentTurn,
    });
    ceoResignedFrom = ceoCorp.name;
  }

  // 4. Central bank chair: only when changing country.
  let chairResignedFrom: string | null = null;
  if (countryChanged) {
    const chairBank = await centralBanksCollection(db).findOne({ chairCharacterId: characterId });
    if (chairBank) {
      await centralBanksCollection(db).updateOne(
        { _id: chairBank._id },
        {
          $set: {
            chairCharacterId: null,
            chairCharacterName: null,
            chairAppointedAt: null,
            chairAppointedBy: null,
            chairTermExpiresAtTurn: null,
          },
        }
      );
      chairResignedFrom = chairBank.countryId;
    }
  }

  // 4b. Cross-country: vacate retained roles whose action sites grant country-
  // scoped power (campaign manager, caucus chair, caucus membership, PM).
  // These were the defense-in-depth gap behind "relocated chair acts on
  // foreign entity" — clearing them here closes the loop at the source.
  if (countryChanged) {
    await campaignsCollection<Document>(db).updateMany(
      { managerCharacterId: characterId },
      { $set: { managerId: null, managerCharacterId: null, updatedAt: now } }
    );
    // Caucus participation: closes memberships, withdraws chair candidacies,
    // clears chair/vice-chair seats, AND clears the denormalized
    // character.factionId pointer. Missing factionId cleanup leaves relocated
    // players visibly in their old caucus and blocked from caucuses elsewhere.
    await cleanupCaucusParticipationForCharacters(db, [characterId], {
      removeMembership: true,
      membershipStatus: "left",
      now,
    });
    // GovernmentFormation pmCharacterId — auth helper grants PM-only powers
    // based on this field, so a relocated PM must lose the title.
    await governmentFormationsCollection<Document>(db).updateMany(
      { pmCharacterId: characterId },
      {
        $set: {
          pmCharacterId: null,
          pmName: null,
          updatedAt: now,
        },
      }
    );
    await parliamentaryGovernmentsCollection<Document>(db).updateMany(
      { pmCharacterId: characterId },
      {
        $set: {
          pmCharacterId: null,
          pmName: null,
          updatedAt: now,
        },
      }
    );
    // Cabinet member records. Cabinet-bill voting and cabinet-position routes
    // filter by characterId+countryId, so a stale record in another country
    // would still grant voting rights.
    await cabinetMembersCollection<Document>(db).deleteMany({ characterId });
  }

  // 4c. Cross-country: leave the old country's chain of command. Same reasoning as
  // the cabinet records above — a saved command keeps a CHARACTER id, and
  // `requireCommandingGeneral` reads authority straight off it, so a commanding
  // general who moved abroad kept posting their old country's generals and naming
  // its Theater Commanders. Their units fall back to that country's General Staff
  // rather than following them out.
  //
  // The commission is deliberately left alone: `characterGenerals` carries no
  // country, so a general's army is simply wherever their character lives, and the
  // new country's roster picks them up.
  let relinquishedCommands: string[] = [];
  if (countryChanged) {
    const severed = await severFromChainOfCommand(db, oldCountryId, characterId.toString());
    relinquishedCommands = severed.led;
  }

  // 5. Strip state/region-party leadership in the OLD state
  //    (always — a player can't chair the CA state party if they live in TX).
  const clearedStateLeadership: string[] = [];
  if (character.party && character.party !== "independent") {
    const oldStateOrg = await statePartyOrgCollection(db).findOne({
      partyId: character.party,
      stateId: oldStateId,
      $or: [{ chairId: characterId }, { viceChairId: characterId }, { treasurerId: characterId }],
    });
    if (oldStateOrg) {
      const updates: Record<string, unknown> = { updatedAt: now };
      const positions: string[] = [];
      const charIdStr = characterId.toString();
      if (oldStateOrg.chairId?.toString() === charIdStr) {
        updates.chairId = null;
        positions.push("chair");
      }
      if (oldStateOrg.viceChairId?.toString() === charIdStr) {
        updates.viceChairId = null;
        positions.push("viceChair");
      }
      if (oldStateOrg.treasurerId?.toString() === charIdStr) {
        updates.treasurerId = null;
        positions.push("treasurer");
      }
      if (positions.length > 0) {
        await statePartyOrgCollection(db).updateOne({ _id: oldStateOrg._id }, { $set: updates });
        clearedStateLeadership.push(`${oldStateId}: ${positions.join(", ")}`);
      }
    }
  }

  // 6. Party departure cleanup: capture the party name + decrement
  //    memberCount, then delegate leadership clearing, state-org stripping,
  //    committee removal, and coalition chair sync to the shared helper.
  //    cleanupPartyPositionsOnSwitch reads the party fresh, so running it
  //    first (before we mutate chairId) is required for coalition sync to
  //    detect that chair was cleared.
  let leftPartyName: string | null = null;
  if (leaveParty && character.party && character.party !== "independent") {
    const oldPartyId = character.party;
    const oldParty = await politicalPartiesCollection(db).findOne({
      sequentialId: parseInt(oldPartyId, 10),
      countryId: oldCountryId,
    });

    if (oldParty) {
      leftPartyName = oldParty.name;
    }

    // Handles: national leadership (chair/viceChair/treasurer), coalition
    // chair sync, state-party leadership in other states, committee
    // membership, and party-election candidacy withdrawal (already-withdrawn
    // rows are no-ops).
    await cleanupPartyPositionsOnSwitch(characterId, oldPartyId, "independent", oldCountryId, db);

    if (oldParty) {
      await politicalPartiesCollection(db).updateOne(
        { _id: oldParty._id },
        { $inc: { memberCount: -1 }, $set: { updatedAt: now } }
      );
    }
    if (!countryChanged) {
      await cleanupCaucusParticipationForCharacters(db, [characterId], {
        removeMembership: true,
        membershipStatus: "left",
        now,
      });
      // A national office may survive a domestic move, but its party label must not.
      await electedOfficialsCollection<Document>(db).updateMany(
        { characterId },
        { $set: { party: "independent", updatedAt: now } }
      );
    }
  }

  // 7. Build the character update. Reset policy:
  //    - ALWAYS reset to 0: politicalInfluence, donorBaseLevel, groupFavorability
  //    - Only reset on country change: nationalInfluence
  //    - Party departure (including confirmed domestic moves): partyInfluence, party
  //    - currentOffice cleared if they held one
  //    - homeState always updated; countryId always set to target
  const update: Partial<Character> = {
    homeState: newStateId,
    countryId: newCountryId,
    lastRelocatedAt,
    lastRelocatedTurn,
    updatedAt: now,
    ...(resignedFromOffice ? { currentOffice: null } : {}),
    ...(leaveParty
      ? {
          party: "independent",
          partyInfluence: 0,
        }
      : {}),
    ...(countryChanged ? { nationalInfluence: 0 } : {}),
    politicalInfluence: 0,
    donorBaseLevel: 0,
    groupFavorability: {},
  };
  // Keep the existing cooldown anchor before removing membership tenure. New
  // characters may only have partyJoinedAt, without a lastPartySwitchAt yet.
  if (
    leaveParty &&
    character.partyJoinedAt instanceof Date &&
    (!(character.lastPartySwitchAt instanceof Date) ||
      character.partyJoinedAt > character.lastPartySwitchAt)
  ) {
    update.lastPartySwitchAt = character.partyJoinedAt;
  }

  // 8. Append a careerHistory entry and persist the character update.
  const relocationEvent: CareerEvent = {
    type: "relocated",
    officeLabel: `${oldStateId} → ${newStateId}`,
    fromState: oldStateId,
    toState: newStateId,
    ...(countryChanged ? { fromCountry: oldCountryId, toCountry: newCountryId } : {}),
    date: now,
  };

  // A party-departing move drops the character to independent, which ends party
  // membership just as leave/purge/ban-strip do — so it clears the same two
  // membership anchors. Leaving `foundedPartyId` behind would let a later
  // re-add into the founded party revive the leadership tenure exemption
  // (see lib/parties/leadershipTenure.ts). Moves retaining the party leave
  // these fields untouched. Existing lastPartySwitchAt is never rearmed.
  await charactersCollection(db).updateOne(
    { _id: characterId },
    {
      $set: update,
      $push: { careerHistory: relocationEvent },
      ...(leaveParty
        ? { $unset: { partyJoinedAt: "", partyJoinedTurn: "", foundedPartyId: "" } }
        : {}),
    }
  );

  const departedOfficeTypes = [
    ...(resignedFromOffice && character.currentOffice ? [character.currentOffice.type] : []),
    ...(ceoResignedFrom ? ["ceo"] : []),
    ...(chairResignedFrom ? ["centralBankChair"] : []),
  ];
  for (const officeType of departedOfficeTypes) {
    await afterCommit(db, () =>
      captureOfficeTransition({
        db: unboundDb(db),
        officeType,
        transitionType: "left",
        selectionMethod: "resignation",
        partyId: character.party,
        nationId: oldCountryId,
        turn: gameTime.currentTurn,
        careerStage: (character.careerHistory?.length ?? 0) + 1,
      })
    );
  }
  if (departedOfficeTypes.length) await afterCommit(db, flushServerPosthog);

  // 9. Update party presence in the old and new states. Runs AFTER the
  //     character update so the headcount reflects the new homeState.
  //     Recompute destination presence only when membership is preserved.
  if (character.party && character.party !== "independent") {
    await updatePartyPresence(db, oldStateId, character.party);
    if (!leaveParty) {
      await updatePartyPresence(db, newStateId, character.party);
    }
  }

  return {
    resignedFromOffice,
    ceoResignedFrom,
    chairResignedFrom,
    leftPartyName,
    clearedStateLeadership,
    withdrawnGeneralElections: withdrawals.withdrawnGeneralElections,
    withdrawnStatePartyElections: withdrawals.withdrawnStatePartyElections,
    withdrawnNationalPartyElections: withdrawals.withdrawnNationalPartyElections,
    withdrawnCommitteeElections: withdrawals.withdrawnCommitteeElections,
    countryChanged,
    relinquishedCommands,
  };
}
