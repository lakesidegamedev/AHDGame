import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
/**
 * SCOTUS Nomination Lifecycle.
 *
 * Reuses the cabinet-nomination machinery: `nppCabinetVote` (party-line
 * auto-vote), `computeCabinetNominationTally` (seat-weighted re-tally scoped
 * to current Senate seats), and `didPass` (votesFor > votesAgainst). Same
 * two-part turn shape: NPP senators vote, then expired votes resolve.
 *
 * The one extension: a SCOTUS nominee may be a generated NPP legal scholar
 * as well as a player character. See `nominateJustice.ts`.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { didPass } from "@/lib/billLifecycleHelpers";
import {
  loadNominationTurnPreloads,
  loadNominationTurnTallies,
  type NominationTurnPreload,
} from "@/lib/congress/nominationTurnPreload";
import { nppCabinetVote } from "@/lib/cabinetNominationLifecycle";
import { getGameStateCore } from "@/lib/gameState";
import type { Character } from "@/lib/db/types";
import type { ScotusNomination, SupremeCourtSeat } from "@/lib/db/types/scotus";
import { computeJusticeIdeology } from "@/lib/scotus/ideology";
import { DIVERGENT_TENURE_FLOOR_TURNS } from "@/lib/scotus/tenure";
import { initialJusticeActionFields } from "@/lib/constants/justiceActions";
import { DISCORD_COLORS, sendCountryGameEvent } from "@/lib/discordWebhooks";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { awardAchievement } from "@/lib/achievements";
import { SCOTUS_CONFIRMED_SLUG } from "@/lib/scotus/achievementDefinitions";
import { buildScotusConfirmationCareerEvent } from "@/lib/scotus/careerEvents";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import type { PoliticalParty } from "@/lib/db/types";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
import { scotusNominationsCollection } from "@/lib/db/repositories/scotusNominations";

export interface ScotusNominationLifecycleResult {
  nominationsProcessed: number;
  confirmed: number;
  rejected: number;
}

function castNPPScotusVotes(
  nomination: ScotusNomination,
  preload: NominationTurnPreload
): AnyBulkWriteOperation<ScotusNomination>[] {
  const existingVotes = nomination.votes ?? {};
  let incFor = 0,
    incAgainst = 0,
    incAbstain = 0;
  const voteUpdates: Record<string, "for" | "against" | "abstain"> = {};

  const seenNppIds = new Set<string>();
  for (const official of preload.nppOfficials) {
    if (!official.nppId || official.officeType !== "senate") continue;
    const nppIdStr = official.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);
    const nppKey = `npp_${nppIdStr}`;
    if (existingVotes[nppKey]) continue;

    const npp = preload.nppMap.get(nppIdStr);
    const nppParty = npp?.party ?? official.party;
    const vote = nppCabinetVote(nppParty, nomination.nomineeParty, preload.presidentParty);
    const weight = official.seatsHeld ?? 1;

    voteUpdates[nppKey] = vote;
    if (vote === "for") incFor += weight;
    else if (vote === "against") incAgainst += weight;
    else incAbstain += weight;
  }

  if (Object.keys(voteUpdates).length === 0) return [];

  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  for (const [k, v] of Object.entries(voteUpdates)) {
    setFields[`votes.${k}`] = v;
  }

  return [
    {
      updateOne: {
        filter: { _id: nomination._id },
        update: {
          $set: setFields,
          $inc: { votesFor: incFor, votesAgainst: incAgainst, votesAbstain: incAbstain },
        },
      },
    },
  ];
}

function confirmedJusticeWrite(
  nomination: ScotusNomination,
  now: Date,
  currentTurn: number,
  personal: { economic: number; social: number } | null,
  party: PoliticalParty | undefined
): AnyBulkWriteOperation<SupremeCourtSeat> {
  let economicLean: number | null = null;
  let socialLean: number | null = null;
  if (personal && nomination.nomineeParty) {
    if (party) {
      const ideology = computeJusticeIdeology(personal, {
        economicPosition: party.economicPosition,
        socialPosition: party.socialPosition,
      });
      economicLean = ideology.economicLean;
      socialLean = ideology.socialLean;
    }
  }

  return {
    updateOne: {
      filter: { countryId: nomination.countryId, seatNumber: nomination.seatNumber },
      update: {
        $set: {
          justiceMode: nomination.nomineeMode,
          justiceCharacterId: nomination.nomineeCharacterId,
          justiceNppId: nomination.nomineeNppId,
          justiceName: nomination.nomineeName,
          justiceParty: nomination.nomineeParty ?? null,
          economicLean,
          socialLean,
          seatedAt: now,
          seatedAtTurn: currentTurn,
          // Filling a seat via nomination/confirmation only ever happens once the
          // the Original Roster occupant has departed (see scotusTenureTurn) —
          // this is the Divergence Point by construction. Permanent once set.
          isDivergent: true,
          divergentHazardStartsTurn: currentTurn + DIVERGENT_TENURE_FLOOR_TURNS,
          ...initialJusticeActionFields(now),
          updatedAt: now,
        },
      },
    },
  };
}

export async function processScotusNominationLifecycle(
  now: Date,
  db?: Db
): Promise<ScotusNominationLifecycleResult> {
  const database = db ?? (await getDb());
  return withSessionDb(database, (tx) => processScotusNominationsInTransaction(now, tx));
}

async function processScotusNominationsInTransaction(
  now: Date,
  database: Db
): Promise<ScotusNominationLifecycleResult> {
  const gameState = await getGameStateCore();
  const currentTurn = gameState?.currentTurn ?? 1;

  const activeNominations = await scotusNominationsCollection(database)
    .find({
      status: "active",
      $or: [
        { votingEndsOnTurn: { $gt: currentTurn } },
        { votingEndsOnTurn: { $exists: false }, votingEndsAt: { $gt: now } },
      ],
    })
    .toArray();

  const preloads = await loadNominationTurnPreloads(
    database,
    activeNominations.map((nom) => nom.countryId),
    { includeNppPresident: true }
  );
  const voteOps = activeNominations.flatMap((nom) =>
    castNPPScotusVotes(nom, preloads.get(nom.countryId)!)
  );
  if (voteOps.length > 0) await scotusNominationsCollection(database).bulkWrite(voteOps);

  const expired = await scotusNominationsCollection(database)
    .find({
      status: "active",
      $or: [
        { votingEndsOnTurn: { $lte: currentTurn } },
        { votingEndsOnTurn: { $exists: false }, votingEndsAt: { $lte: now } },
      ],
    })
    .toArray();

  const nomineeCharacterIds = [
    ...new Map(
      expired
        .flatMap((nom) => [
          nom.proposedByPresidentId,
          nom.nomineeMode === "character" ? nom.nomineeCharacterId : null,
        ])
        .filter((id): id is ObjectId => id != null)
        .map((id) => [id.toString(), id])
    ).values(),
  ];
  const nomineeNppIds = [
    ...new Map(
      expired
        .filter((nom) => nom.nomineeMode !== "character" && nom.nomineeNppId)
        .map((nom) => [nom.nomineeNppId!.toString(), nom.nomineeNppId!] as const)
    ).values(),
  ];
  const [characterPortraits, nppPortraits] = await Promise.all([
    nomineeCharacterIds.length
      ? charactersCollection(database)
          .find(
            { _id: { $in: nomineeCharacterIds } },
            {
              projection: { avatarUrl: 1, userId: 1, "policies.economic": 1, "policies.social": 1 },
            }
          )
          .toArray()
      : Promise.resolve([]),
    nomineeNppIds.length
      ? nppsCollection(database)
          .find(
            { _id: { $in: nomineeNppIds } },
            { projection: { avatarUrl: 1, "policies.economic": 1, "policies.social": 1 } }
          )
          .toArray()
      : Promise.resolve([]),
  ]);
  const characterAvatarById = new Map(
    characterPortraits.map((character) => [character._id.toString(), character.avatarUrl])
  );
  const nppAvatarById = new Map(nppPortraits.map((npp) => [npp._id.toString(), npp.avatarUrl]));

  const participants = new Map(
    characterPortraits.map((character) => [character._id.toString(), character])
  );
  const nppById = new Map(nppPortraits.map((npp) => [npp._id.toString(), npp]));
  const partyFilters = expired.flatMap((nom) => {
    const sequentialId = parseInt(nom.nomineeParty ?? "", 10);
    return Number.isFinite(sequentialId) ? [{ countryId: nom.countryId, sequentialId }] : [];
  });
  const parties = partyFilters.length
    ? await politicalPartiesCollection(database)
        .find(
          { $or: partyFilters },
          { projection: { countryId: 1, sequentialId: 1, economicPosition: 1, socialPosition: 1 } }
        )
        .toArray()
    : [];
  const partyById = new Map(
    parties.map((party) => [`${party.countryId}:${party.sequentialId}`, party])
  );
  const seatWrites: AnyBulkWriteOperation<SupremeCourtSeat>[] = [];
  const statusWrites: AnyBulkWriteOperation<ScotusNomination>[] = [];
  const notificationInputs: NotificationInput[] = [];
  const confirmationCareerWrites: AnyBulkWriteOperation<Character>[] = [];
  const confirmationAwards: Array<{ userId: ObjectId; characterId: ObjectId }> = [];
  let confirmed = 0;
  let rejected = 0;

  const tallies = await loadNominationTurnTallies(database, expired);
  for (const nom of expired) {
    const reTally = tallies.get(nom._id.toString())!;
    const passed = didPass(reTally.votesFor, reTally.votesAgainst);

    // Optional card portraits are preloaded in two projected reads above.
    const nomineeAvatarUrl =
      nom.nomineeMode === "character" && nom.nomineeCharacterId
        ? characterAvatarById.get(nom.nomineeCharacterId.toString())
        : nom.nomineeNppId
          ? nppAvatarById.get(nom.nomineeNppId.toString())
          : undefined;

    const countryConfig = getCountryConfig(nom.countryId as CountryId);
    const confirmingChamber = countryConfig?.legislature.upperChamber;
    // Gated on the status claim below so a racing turn runner cannot post the
    // same resolution twice (#1208-style double-execution).
    const announceResolution = () =>
      sendCountryGameEvent(nom.countryId, {
        title: passed ? "Supreme Court Justice Confirmed" : "Supreme Court Nomination Rejected",
        description: passed
          ? `**${nom.nomineeName}** was confirmed to Seat ${nom.seatNumber} of the Supreme Court (${reTally.votesFor}–${reTally.votesAgainst}).`
          : `**${nom.nomineeName}** was rejected by the ${confirmingChamber?.name ?? "Senate"} for Seat ${nom.seatNumber} of the Supreme Court (${reTally.votesFor}–${reTally.votesAgainst}).`,
        color: DISCORD_COLORS.scotusRuling,
        cardVoteSplit: [
          {
            label: confirmingChamber?.name ?? "Senate",
            votesFor: reTally.votesFor,
            votesAgainst: reTally.votesAgainst,
            votesAbstain: reTally.votesAbstain,
            seats: confirmingChamber?.seats,
          },
        ],
        ...(nomineeAvatarUrl ? { thumbnail: { url: nomineeAvatarUrl } } : {}),
      }).catch(() => {});

    if (passed) {
      const personal =
        nom.nomineeMode === "character"
          ? participants.get(nom.nomineeCharacterId?.toString() ?? "")?.policies
          : nppById.get(nom.nomineeNppId?.toString() ?? "")?.policies;
      seatWrites.push(
        confirmedJusticeWrite(
          nom,
          now,
          currentTurn,
          personal ?? null,
          partyById.get(`${nom.countryId}:${parseInt(nom.nomineeParty ?? "", 10)}`)
        )
      );
      statusWrites.push({
        updateOne: {
          filter: { _id: nom._id, status: "active" },
          update: {
            $set: {
              status: "confirmed",
              confirmedAt: now,
              updatedAt: now,
              votesFor: reTally.votesFor,
              votesAgainst: reTally.votesAgainst,
              votesAbstain: reTally.votesAbstain,
            },
          },
        },
      });
      await afterCommit(database, announceResolution);
      confirmed++;

      const presidentChar = participants.get(nom.proposedByPresidentId?.toString() ?? "");
      if (presidentChar?.userId) {
        notificationInputs.push({
          userId: presidentChar.userId,
          type: "system",
          title: "Justice Confirmed",
          message: `${nom.nomineeName} was confirmed to Supreme Court seat #${nom.seatNumber}.`,
          metadata: {
            nominationId: nom._id.toString(),
            type: "scotus_confirmed",
            recipientCharacterId: presidentChar._id.toString(),
          },
        });
      }
      if (nom.nomineeMode === "character" && nom.nomineeCharacterId) {
        const nomineeChar = participants.get(nom.nomineeCharacterId.toString());
        if (nomineeChar) {
          // Judicial seats have no OfficeType, so the profile reads this entry.
          confirmationCareerWrites.push({
            updateOne: {
              filter: { _id: nomineeChar._id },
              update: {
                $push: {
                  careerHistory: buildScotusConfirmationCareerEvent({
                    seatNumber: nom.seatNumber,
                    party: nom.nomineeParty,
                    partyCountryId: nom.countryId,
                    date: now,
                  }),
                },
              },
            },
          });
          if (nomineeChar.userId) {
            confirmationAwards.push({ userId: nomineeChar.userId, characterId: nomineeChar._id });
          }
        }
        if (nomineeChar?.userId && !nomineeChar._id.equals(nom.proposedByPresidentId)) {
          notificationInputs.push({
            userId: nomineeChar.userId,
            type: "system",
            title: "Justice Confirmed",
            message: `You were confirmed to Supreme Court seat #${nom.seatNumber}.`,
            metadata: {
              nominationId: nom._id.toString(),
              type: "scotus_confirmed",
              recipientCharacterId: nomineeChar._id.toString(),
            },
          });
        }
      }
    } else {
      statusWrites.push({
        updateOne: {
          filter: { _id: nom._id, status: "active" },
          update: {
            $set: {
              status: "rejected",
              rejectedAt: now,
              updatedAt: now,
              votesFor: reTally.votesFor,
              votesAgainst: reTally.votesAgainst,
              votesAbstain: reTally.votesAbstain,
            },
          },
        },
      });
      await afterCommit(database, announceResolution);
      rejected++;

      const presidentChar = participants.get(nom.proposedByPresidentId?.toString() ?? "");
      if (presidentChar?.userId) {
        notificationInputs.push({
          userId: presidentChar.userId,
          type: "system",
          title: "Justice Nomination Rejected",
          message: `${nom.nomineeName} was not confirmed for Supreme Court seat #${nom.seatNumber}.`,
          metadata: {
            nominationId: nom._id.toString(),
            type: "scotus_rejected",
            recipientCharacterId: presidentChar._id.toString(),
          },
        });
      }
    }
  }

  if (seatWrites.length > 0) await supremeCourtSeatsCollection(database).bulkWrite(seatWrites);
  if (statusWrites.length > 0) {
    const closed = await scotusNominationsCollection(database).bulkWrite(statusWrites);
    if (closed.matchedCount !== statusWrites.length)
      throw new Error("Court nomination changed during resolution");
  }
  if (confirmationCareerWrites.length > 0) {
    await charactersCollection(database).bulkWrite(confirmationCareerWrites);
  }
  for (const award of confirmationAwards) {
    await afterCommit(database, () =>
      awardAchievement(award.userId, SCOTUS_CONFIRMED_SLUG, award.characterId)
    );
  }
  await afterCommit(database, () => createNotifications(notificationInputs));

  return {
    nominationsProcessed: activeNominations.length + expired.length,
    confirmed,
    rejected,
  };
}
