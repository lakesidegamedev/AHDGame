import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
/**
 * Cabinet Nomination Lifecycle
 *
 * Called each turn. Handles:
 *  A. NPP senator votes on active nominations (party-line preference)
 *  B. Close expired votes and resolve confirmed/rejected
 */
import { getIncompatibleOfficeHolders } from "@/lib/cabinet/officeCompatibility";

import { initialMinisterialActionFields } from "@/lib/cabinet/ministerialActionPool";
import { getDb } from "@/lib/mongodb";
import { ObjectId, type Db, type AnyBulkWriteOperation } from "mongodb";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { getCabinetPositionById } from "@/lib/constants";
import { isDirectAppointmentSeat } from "@/lib/constants/cabinetMechanics";
import { didPass } from "@/lib/billLifecycleHelpers";
import { computeCabinetNominationTally } from "@/lib/congress/governmentVoteBreakdown";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { getGameState } from "@/lib/gameState";
import { getCabinetSettingsCollection } from "@/lib/db/collections/cabinetSettings";
import { CABINET_SETTING_COOLDOWN_UNSET } from "@/lib/cabinet/settingCooldowns";
import { getExecutiveOfficialFilter } from "@/lib/elections/executiveOfficeFilters";
import { expireLapsedActingAppointments } from "@/lib/cabinet/actingExpiry";
import {
  CABINET_NOMINATION_CHOICE_TURNS,
  expireUnansweredCabinetNominationChoices,
} from "@/lib/cabinetNominationChoice";
import type {
  CabinetNomination,
  CabinetNominationRejectionReason,
  CabinetMember,
} from "@/lib/db/types/cabinet";
import type { Character, CareerEvent } from "@/lib/db/types/character";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { OfficeType } from "@/lib/db/types/character";
import type { CountryId } from "@/lib/constants/countries";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import { cabinetOfficeTypeForCountry } from "@/lib/actions/officeActionBonus";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";

/**
 * NPP vote based on party lines: same party as nominee -> for; opposite -> against.
 * Independent/minor party nominee: slight support (55% for).
 *
 * Exported so other Senate-confirmation lifecycles (e.g. SCOTUS justice
 * confirmation) reuse this exact party-line behavior instead of re-implementing it.
 */
export function nppCabinetVote(
  nppParty: string | undefined,
  nomineeParty: string | undefined,
  presidentParty: string | undefined
): "for" | "against" | "abstain" {
  if (!nppParty) return "abstain";

  // Same party as nominee -> support
  if (nomineeParty && nppParty === nomineeParty) return "for";

  // Opposite major party -> oppose
  const majorParties = ["democrat", "republican"];
  if (nomineeParty && majorParties.includes(nomineeParty) && majorParties.includes(nppParty)) {
    return "against";
  }

  // Same party as President -> slight support for their pick
  if (presidentParty && nppParty === presidentParty) {
    return Math.random() < 0.7 ? "for" : "abstain";
  }

  // Default: slight support
  return Math.random() < 0.55 ? "for" : "against";
}

interface CabinetNPPPreload {
  nppOfficials: ElectedOfficial[];
  nppMap: Map<string, NPP>;
  presidentParty: string | undefined;
}

export interface CabinetNominationLifecycleResult {
  nominationsProcessed: number;
}

async function castNPPCabinetVotes(
  db: Awaited<ReturnType<typeof import("@/lib/mongodb").getDb>>,
  nomination: CabinetNomination,
  preload?: CabinetNPPPreload
): Promise<void> {
  const nppOfficials =
    preload?.nppOfficials ??
    (await electedOfficialsCollection(db)
      .find({
        countryId: nomination.countryId ?? "US",
        officeType: { $in: ["senate", "house"] },
        isNPP: true,
        nppId: { $exists: true },
      })
      .toArray());

  if (nppOfficials.length === 0) return;

  const nppMap =
    preload?.nppMap ??
    (() => {
      const nppIds = nppOfficials
        .map((o) => o.nppId)
        .filter((id): id is ObjectId => id instanceof ObjectId);
      return nppsCollection(db)
        .find({ _id: { $in: nppIds } }, { projection: { party: 1 } })
        .toArray()
        .then((npps) => new Map(npps.map((n) => [n._id.toString(), n])));
    })();
  const resolvedNppMap = nppMap instanceof Map ? nppMap : await nppMap;

  const presidentParty =
    preload?.presidentParty ??
    (
      await electedOfficialsCollection(db).findOne({
        countryId: nomination.countryId ?? "US",
        officeType: "president",
        characterId: { $ne: null },
      })
    )?.party;

  const isVpNomination = nomination.positionId === "vicePresident";
  const existingVotes = nomination.votes ?? {};
  const existingHouseVotes = nomination.houseVotes ?? {};
  const now = new Date();
  const voteOps: Array<{ updateOne: { filter: object; update: object } }> = [];

  const seenNppIds = new Set<string>();
  for (const official of nppOfficials) {
    if (!official.nppId) continue;
    const nppIdStr = official.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);
    const nppKey = `npp_${nppIdStr}`;

    const npp = resolvedNppMap.get(nppIdStr);
    const nppParty = npp?.party ?? official.party;
    const vote = nppCabinetVote(nppParty, nomination.nomineeParty, presidentParty);
    const weight = official.seatsHeld ?? 1;

    // Senate votes on all nominations; House votes only on VP nominations
    if (official.officeType === "senate" && !existingVotes[nppKey]) {
      const tallyField =
        vote === "for" ? "votesFor" : vote === "against" ? "votesAgainst" : "votesAbstain";
      voteOps.push({
        updateOne: {
          filter: { _id: nomination._id, [`votes.${nppKey}`]: { $exists: false } },
          update: {
            $set: { [`votes.${nppKey}`]: vote, updatedAt: now },
            $inc: { [tallyField]: weight },
          },
        },
      });
    }

    if (isVpNomination && official.officeType === "house" && !existingHouseVotes[nppKey]) {
      const tallyField =
        vote === "for"
          ? "houseVotesFor"
          : vote === "against"
            ? "houseVotesAgainst"
            : "houseVotesAbstain";
      voteOps.push({
        updateOne: {
          filter: { _id: nomination._id, [`houseVotes.${nppKey}`]: { $exists: false } },
          update: {
            $set: { [`houseVotes.${nppKey}`]: vote, updatedAt: now },
            $inc: { [tallyField]: weight },
          },
        },
      });
    }
  }

  if (voteOps.length > 0) {
    await cabinetNominationsCollection(db).bulkWrite(voteOps);
  }
}

async function seatConfirmedVicePresident(
  db: Awaited<ReturnType<typeof import("@/lib/mongodb").getDb>>,
  nom: CabinetNomination,
  now: Date,
  currentTurn: number,
  nomineeUserId: ObjectId | undefined
): Promise<void> {
  const countryId = nom.countryId ?? "US";

  // VP nominations are character-only (no NPP vice presidents): the VP
  // nominate route accepts nomineeCharacterId alone. Bail defensively rather
  // than seating a null holder.
  const nomineeCharacterId = nom.nomineeCharacterId;
  if (!nomineeCharacterId) return;

  // Clear the nominee's other seats so they don't hold two offices simultaneously.
  await electedOfficialsCollection(db).updateMany(
    { characterId: nomineeCharacterId, officeType: { $nin: ["president", "vicePresident"] } },
    {
      $set: {
        characterId: null,
        characterName: null,
        party: null,
        isNPP: false,
        updatedAt: now,
      } as Record<string, unknown>,
    }
  );

  // Clear any existing VP holder's currentOffice.
  const existingVp = await electedOfficialsCollection(db).findOne(
    getExecutiveOfficialFilter(countryId, "vicePresident")
  );
  if (existingVp?.characterId) {
    await charactersCollection(db).updateOne(
      { _id: existingVp.characterId },
      { $set: { currentOffice: null, updatedAt: now } }
    );
  }

  // Seat the nominee as VP in electedOfficials.
  await electedOfficialsCollection(db).updateOne(
    getExecutiveOfficialFilter(countryId, "vicePresident"),
    {
      $set: {
        countryId,
        characterId: nomineeCharacterId,
        characterName: nom.nomineeCharacterName,
        party: nom.nomineeParty,
        isNPP: false,
        electedAt: now,
        updatedAt: now,
      },
      $unset: { nppId: "" },
    },
    { upsert: true }
  );

  const vpOffice: OfficeType = { type: "vicePresident" };
  const vpCareer: CareerEvent = {
    type: "appointed",
    office: vpOffice,
    officeLabel: getOfficeLabel(vpOffice, countryId),
    party: nom.nomineeParty,
    partyCountryId: countryId,
    date: now,
  };
  await charactersCollection(db).updateOne(
    { _id: nomineeCharacterId },
    {
      $set: { currentOffice: vpOffice, updatedAt: now },
      $push: { careerHistory: vpCareer },
    }
  );
  await afterCommit(db, async () => {
    try {
      if (nomineeUserId) {
        const { checkOfficeHeldAchievements } = await import("@/lib/achievements/triggers");
        await checkOfficeHeldAchievements(nomineeUserId, nomineeCharacterId, "vicePresident");
      }
    } catch (e) {
      console.error("VP achievement check failed:", e);
    }
  });
  if (existingVp?.characterId && !existingVp.characterId.equals(nomineeCharacterId)) {
    await captureOfficeTransition({
      db,
      officeType: "vicePresident",
      transitionType: "lost",
      partyId: existingVp.party,
      selectionMethod: "appointment",
      tenureTurns: 0,
      careerStage: 0,
      nationId: countryId,
      turn: currentTurn,
    });
  }
  if (!existingVp?.characterId?.equals(nomineeCharacterId)) {
    await captureOfficeTransition({
      db,
      officeType: "vicePresident",
      transitionType: "gained",
      partyId: nom.nomineeParty,
      selectionMethod: "appointment",
      tenureTurns: 0,
      careerStage: 0,
      nationId: countryId,
      turn: currentTurn,
    });
  }
}

export async function processCabinetNominationLifecycle(
  now: Date
): Promise<CabinetNominationLifecycleResult> {
  const db = await getDb();
  const gameState = await getGameState();
  const currentTurn = gameState?.currentTurn ?? 1;

  // Offers the nominee did not answer return the seat to the President. Run
  // before the expiry pass so a lapsed offer is final before anything seats.
  await expireUnansweredCabinetNominationChoices(db, now, currentTurn);

  // Pre-fetch US NPP officials and NPPs once. This preload is US-scoped and is
  // ONLY reused for US nominations below; non-US nominations resolve their own
  // country-scoped NPP officials/president inside castNPPCabinetVotes so foreign
  // votes maps are not polluted with US NPP senators.
  const [nppOfficials, president] = await Promise.all([
    electedOfficialsCollection(db)
      .find({
        countryId: "US",
        officeType: { $in: ["senate", "house"] },
        isNPP: true,
        nppId: { $exists: true },
      })
      .toArray(),
    electedOfficialsCollection(db).findOne({
      countryId: "US",
      officeType: "president",
      characterId: { $ne: null },
    }),
  ]);
  const nppIds = nppOfficials
    .map((o) => o.nppId)
    .filter((id): id is ObjectId => id instanceof ObjectId);
  const npps =
    nppIds.length > 0
      ? await nppsCollection(db)
          .find({ _id: { $in: nppIds } }, { projection: { party: 1 } })
          .toArray()
      : [];
  const nppMap = new Map(npps.map((n) => [n._id.toString(), n]));
  const cabinetPreload: CabinetNPPPreload = {
    nppOfficials,
    nppMap,
    presidentParty: president?.party,
  };

  // ── A. NPP catch-up votes on active nominations ─────────────────────────────
  // Turn-number first, date fallback for legacy nominations.
  const activeNominations = await cabinetNominationsCollection(db)
    .find({
      status: "active",
      $or: [
        { votingEndsOnTurn: { $gt: currentTurn } },
        { votingEndsOnTurn: { $exists: false }, votingEndsAt: { $gt: now } },
      ],
    })
    .toArray();

  for (const nom of activeNominations) {
    const preload = countryHasFeature("usLib", nom.countryId ?? "US") ? cabinetPreload : undefined;
    await castNPPCabinetVotes(db, nom, preload);
  }

  // ── B. Close expired votes ───────────────────────────────────────────────
  const pending = await cabinetNominationsCollection(db)
    .find(
      {
        status: "active",
        $or: [
          { votingEndsOnTurn: { $lte: currentTurn + 1 } },
          { votingEndsOnTurn: { $exists: false }, votingEndsAt: { $lte: now } },
        ],
      },
      { projection: { _id: 1 } }
    )
    .toArray();
  const expiredCount =
    pending.length > 0
      ? await withSessionDb(db, (tx) => resolveExpiredCabinetNominations(tx, now, currentTurn))
      : 0;

  // Acting appointments lapse on the same cadence as confirmations resolve, so
  // they share this phase rather than adding one to the registry (whose result
  // indices are computed by arithmetic).
  await expireLapsedActingAppointments(db, currentTurn);

  return {
    nominationsProcessed: activeNominations.length + expiredCount,
  };
}

async function resolveExpiredCabinetNominations(
  db: Db,
  now: Date,
  currentTurn: number
): Promise<number> {
  const expired = await cabinetNominationsCollection(db)
    .find({
      status: "active",
      $or: [
        { votingEndsOnTurn: { $lte: currentTurn + 1 } },
        { votingEndsOnTurn: { $exists: false }, votingEndsAt: { $lte: now } },
      ],
    })
    .toArray();

  const cabinetMemberFilters = expired
    .filter((nom) => nom.positionId !== "vicePresident")
    .map((nom) => ({
      countryId: (nom.countryId ?? "US") as CountryId,
      positionId: nom.positionId,
    }));
  const cabinetNomineeFilters = expired
    .filter((nom) => nom.positionId !== "vicePresident" && nom.nomineeCharacterId)
    .map((nom) => ({
      countryId: (nom.countryId ?? "US") as CountryId,
      characterId: nom.nomineeCharacterId!,
    }));
  const priorCabinetMembers =
    cabinetMemberFilters.length > 0 || cabinetNomineeFilters.length > 0
      ? await cabinetMembersCollection(db)
          .find(
            {
              $or: [
                ...(cabinetMemberFilters.length > 0 ? cabinetMemberFilters : []),
                ...cabinetNomineeFilters,
              ],
            },
            { projection: { countryId: 1, positionId: 1, characterId: 1, nppId: 1, party: 1 } }
          )
          .toArray()
      : [];
  const priorCabinetBySeat = new Map(
    priorCabinetMembers.map((member) => [`${member.countryId}:${member.positionId}`, member])
  );
  const priorCabinetByCharacter = new Map(
    priorCabinetMembers
      .filter((member) => member.characterId)
      .map((member) => [`${member.countryId}:${member.characterId!.toString()}`, member])
  );

  const bankHolders = await getIncompatibleOfficeHolders(
    db,
    "cabinet",
    expired
      .filter((n) => n.positionId !== "vicePresident")
      .flatMap((n) => (n.nomineeCharacterId ? [n.nomineeCharacterId] : []))
  );
  const notificationInputs: NotificationInput[] = [];

  const nominationUpdates: AnyBulkWriteOperation<CabinetNomination>[] = [];
  const memberOps: AnyBulkWriteOperation<CabinetMember>[] = [];
  const characterOps: AnyBulkWriteOperation<Character>[] = [];
  const settingKeys = new Set<string>();
  const participantIds = expired.flatMap((nom) => [
    ...(nom.proposedByPresidentId ? [nom.proposedByPresidentId] : []),
    ...(nom.nomineeCharacterId ? [nom.nomineeCharacterId] : []),
  ]);
  const participants = await charactersCollection(db)
    .find({ _id: { $in: participantIds } }, { projection: { _id: 1, userId: 1 } })
    .toArray();
  const participantsById = new Map(
    participants.map((character) => [character._id.toString(), character])
  );

  for (const nom of expired) {
    // Decide from the seat-weighted recompute scoped to the country's current
    // senate seats — drops de-seated and cross-country NPP votes that drifted
    // the cached counters above the 100-seat chamber.
    const reTally = await computeCabinetNominationTally(
      db,
      nom.countryId ?? "US",
      nom.votes,
      nom.houseVotes
    );
    const isVpNomination = nom.positionId === "vicePresident";

    const directAppointment =
      !isVpNomination && isDirectAppointmentSeat(nom.countryId ?? "US", nom.positionId);

    let passed: boolean;
    if (directAppointment) {
      // No Senate vote for this seat (e.g. US Chief of Staff): the nominee is
      // seated when the zero-length window closes.
      passed = true;
    } else if (isVpNomination) {
      // VP nominations require majority in BOTH House and Senate (25th Amendment)
      const senatePassed = didPass(reTally.votesFor, reTally.votesAgainst);
      const housePassed = didPass(reTally.houseVotesFor ?? 0, reTally.houseVotesAgainst ?? 0);
      passed = senatePassed && housePassed;
    } else {
      // Cabinet nominations: Senate only
      passed = didPass(reTally.votesFor, reTally.votesAgainst);
    }

    const blockedByBankOffice =
      !isVpNomination &&
      !!nom.nomineeCharacterId &&
      bankHolders.has(nom.nomineeCharacterId.toString());
    // Remember the ballot result: a winner blocked only by a bank office is
    // offered the seat instead of being rejected outright.
    const votePassed = passed;
    if (blockedByBankOffice) passed = false;

    const presidentChar = participantsById.get(nom.proposedByPresidentId?.toString() ?? "");
    const nomineeChar = nom.nomineeCharacterId
      ? (participantsById.get(nom.nomineeCharacterId.toString()) ?? null)
      : null;
    const posName = isVpNomination
      ? "Vice President"
      : (getCabinetPositionById(nom.positionId)?.name ?? nom.positionId);
    const isSameAsPresident =
      !!nomineeChar && nomineeChar._id.toString() === nom.proposedByPresidentId.toString();
    const offerSeatTo = votePassed && blockedByBankOffice ? nomineeChar : null;

    if (offerSeatTo?.userId) {
      // The Senate passed it, but the nominee holds a bank office. Offer the
      // choice rather than voiding the appointment behind their back.
      nominationUpdates.push({
        updateOne: {
          filter: { _id: nom._id },
          update: {
            $set: {
              status: "awaiting_choice",
              choiceOfferedAt: now,
              choiceExpiresOnTurn: currentTurn + CABINET_NOMINATION_CHOICE_TURNS,
              updatedAt: now,
              votesFor: reTally.votesFor,
              votesAgainst: reTally.votesAgainst,
              votesAbstain: reTally.votesAbstain,
            },
          },
        },
      });

      notificationInputs.push({
        userId: offerSeatTo.userId,
        type: "system",
        title: "Cabinet Seat Offered",
        message: `The Senate passed your nomination for ${posName}, but you hold a central bank office that cannot be combined with a cabinet seat. Choose whether to take the seat and give up that office, or stay where you are.`,
        metadata: {
          nominationId: nom._id.toString(),
          type: "cabinet_choice_offered",
          recipientCharacterId: offerSeatTo._id.toString(),
        },
      });
      if (presidentChar?.userId && !isSameAsPresident) {
        notificationInputs.push({
          userId: presidentChar.userId,
          type: "system",
          title: "Cabinet Seat Offered",
          message: `${nom.nomineeCharacterName} won the Senate vote for ${posName} but holds a central bank office, so they have been asked to choose between the seat and that office.`,
          metadata: {
            nominationId: nom._id.toString(),
            type: "cabinet_choice_offered",
            recipientCharacterId: presidentChar._id.toString(),
          },
        });
      }
    } else if (passed) {
      // VP nominations seat the character as VP; all other positions create a CabinetMember.
      if (nom.positionId === "vicePresident") {
        await seatConfirmedVicePresident(db, nom, now, currentTurn, nomineeChar?.userId);
      } else {
        // Confirm: create or replace cabinet member
        const oldSeatHolder = priorCabinetBySeat.get(`${nom.countryId ?? "US"}:${nom.positionId}`);
        const nomineeOldSeat = nom.nomineeCharacterId
          ? priorCabinetByCharacter.get(`${nom.countryId ?? "US"}:${nom.nomineeCharacterId}`)
          : undefined;
        const nominationNation = (nom.countryId ?? "US") as CountryId;
        const nominationOffice = cabinetOfficeTypeForCountry(nominationNation);
        memberOps.push({
          deleteOne: { filter: { countryId: nom.countryId, positionId: nom.positionId } },
        });

        // Vacate any seat the nominee already holds in this cabinet. The
        // cabinetMembers_countryId_characterId_roleSlot unique index allows
        // one seat per character outside the UK (non-UK rows carry no
        // roleSlot), so without this a sitting secretary confirmed to a new
        // position makes the insert below throw E11000 every turn and the
        // nomination stays active forever, failing the whole phase. A
        // Senate-confirmed move vacates the old office.
        if (nom.nomineeCharacterId) {
          memberOps.push({
            deleteMany: {
              filter: {
                countryId: nom.countryId,
                characterId: nom.nomineeCharacterId,
              },
            },
          });
        }

        const member: Omit<CabinetMember, "_id"> & {
          ministerialActions: number;
          lastMinisterialActionResetDay: string;
        } = {
          countryId: nom.countryId,
          positionId: nom.positionId,
          characterId: nom.nomineeCharacterId,
          // NPP-confirmed secretaries hold the seat without a character doc,
          // mirroring V2.1 NPP caretaker seats that readers already surface.
          isNPP: nom.nomineeMode === "npp",
          nppId: nom.nomineeNppId ?? undefined,
          characterName: nom.nomineeCharacterName,
          party: nom.nomineeParty,
          appointedByPresidentId: nom.proposedByPresidentId,
          // Also written under the collection's canonical name, which the UK,
          // NPP and acting paths use and `caretakerMinister` queries. Without
          // it a US-confirmed secretary is invisible to those readers.
          appointedByCharacterId: nom.proposedByPresidentId,
          appointedAt: now,
          confirmedAt: now,
          ...initialMinisterialActionFields(now),
          createdAt: now,
          updatedAt: now,
        };
        memberOps.push({ insertOne: { document: member } });

        // Clear the predecessor's setting cooldowns so the new secretary can change
        // settings immediately (cabinetSettings is keyed by position, not holder).
        settingKeys.add(`${nom.countryId ?? "US"}_${nom.positionId}`);

        // Add career history entry for cabinet confirmation.
        // Only US flows through the cabinetNominations lifecycle (Senate
        // confirmation). UK/JP/DE/CN parliamentary cabinets are appointed
        // directly via /api/country/[code]/executive/cabinet/appoint and
        // record their own career history there. The DE branch here was
        // leftover from an earlier design that routed DE through
        // nominations; removing it keeps the parliamentary appointment
        // flow uniform across UK/JP/DE/CN.
        if (countryHasFeature("usLib", nom.countryId) && nom.nomineeCharacterId) {
          const cabinetOffice: OfficeType = { type: "usCabinet", positionId: nom.positionId };
          const careerEvent: CareerEvent = {
            type: "appointed",
            office: cabinetOffice,
            officeLabel: getOfficeLabel(cabinetOffice, nom.countryId),
            party: nom.nomineeParty,
            partyCountryId: nom.countryId,
            date: now,
          };
          characterOps.push({
            updateOne: {
              filter: { _id: nom.nomineeCharacterId },
              update: { $push: { careerHistory: careerEvent } },
            },
          });
        }
        const outgoing = new Map(
          [oldSeatHolder, nomineeOldSeat]
            .filter((member): member is CabinetMember => {
              if (!member) return false;
              if (member.positionId !== nom.positionId) return true;
              if (nom.nomineeCharacterId && member.characterId?.equals(nom.nomineeCharacterId)) {
                return false;
              }
              return !(nom.nomineeMode === "npp" && member.nppId?.equals(nom.nomineeNppId!));
            })
            .map((member) => [member._id.toString(), member])
        );
        await Promise.all(
          [...outgoing.values()].map((member) =>
            captureOfficeTransition({
              db,
              officeType: nominationOffice,
              transitionType: "lost",
              partyId: member.party,
              selectionMethod: "appointment",
              tenureTurns: 0,
              careerStage: 0,
              nationId: nominationNation,
              turn: currentTurn,
            })
          )
        );
        const sameOfficeHolder =
          (nom.nomineeCharacterId && oldSeatHolder?.characterId?.equals(nom.nomineeCharacterId)) ||
          (nom.nomineeMode === "npp" && oldSeatHolder?.nppId?.equals(nom.nomineeNppId!));
        if (!sameOfficeHolder) {
          await captureOfficeTransition({
            db,
            officeType: nominationOffice,
            transitionType: "gained",
            partyId: nom.nomineeParty,
            selectionMethod: "appointment",
            tenureTurns: 0,
            careerStage: 0,
            nationId: nominationNation,
            turn: currentTurn,
          });
        }
      }

      nominationUpdates.push({
        updateOne: {
          filter: { _id: nom._id },
          update: {
            $set: {
              status: "confirmed",
              confirmedAt: now,
              updatedAt: now,
              votesFor: reTally.votesFor,
              votesAgainst: reTally.votesAgainst,
              votesAbstain: reTally.votesAbstain,
              ...(nom.positionId === "vicePresident" && {
                houseVotesFor: reTally.houseVotesFor,
                houseVotesAgainst: reTally.houseVotesAgainst,
                houseVotesAbstain: reTally.houseVotesAbstain,
              }),
            },
          },
        },
      });

      // Notify President and nominee
      const confirmTitle = isVpNomination ? "VP Confirmed" : "Cabinet Confirmed";
      if (presidentChar?.userId) {
        notificationInputs.push({
          userId: presidentChar.userId,
          type: "system",
          title: confirmTitle,
          message: `${nom.nomineeCharacterName} was confirmed as ${posName}.`,
          metadata: {
            nominationId: nom._id.toString(),
            type: isVpNomination ? "vp_confirmed" : "cabinet_confirmed",
            recipientCharacterId: presidentChar._id.toString(),
          },
        });
      }
      if (nomineeChar?.userId && !isSameAsPresident) {
        notificationInputs.push({
          userId: nomineeChar.userId,
          type: "system",
          title: confirmTitle,
          message: `You were confirmed as ${posName}.`,
          metadata: {
            nominationId: nom._id.toString(),
            type: isVpNomination ? "vp_confirmed" : "cabinet_confirmed",
            recipientCharacterId: nomineeChar._id.toString(),
          },
        });
      }
    } else {
      // Rejected at the ballot or because the nominee took an incompatible
      // office while the vote was open. The reason is recorded and sent to the
      // nominee as well as the president.
      const rejectionReason: CabinetNominationRejectionReason = blockedByBankOffice
        ? "incompatible_bank_office"
        : "senate_vote";
      nominationUpdates.push({
        updateOne: {
          filter: { _id: nom._id },
          update: {
            $set: {
              status: "rejected",
              rejectedAt: now,
              updatedAt: now,
              rejectionReason,
              votesFor: reTally.votesFor,
              votesAgainst: reTally.votesAgainst,
              votesAbstain: reTally.votesAbstain,
              ...(nom.positionId === "vicePresident" && {
                houseVotesFor: reTally.houseVotesFor,
                houseVotesAgainst: reTally.houseVotesAgainst,
                houseVotesAbstain: reTally.houseVotesAbstain,
              }),
            },
          },
        },
      });

      const rejectionTitle = isVpNomination
        ? "VP Nomination Rejected"
        : "Cabinet Nomination Rejected";
      if (presidentChar?.userId) {
        notificationInputs.push({
          userId: presidentChar.userId,
          type: "system",
          title: rejectionTitle,
          message: blockedByBankOffice
            ? `${nom.nomineeCharacterName} was not confirmed for ${posName}: the Senate vote passed, but they held a central bank office at the time, which cannot be combined with a cabinet seat.`
            : `${nom.nomineeCharacterName} was not confirmed for ${posName}.`,
          metadata: {
            nominationId: nom._id.toString(),
            type: isVpNomination ? "vp_rejected" : "cabinet_rejected",
            recipientCharacterId: presidentChar._id.toString(),
            rejectionReason,
          },
        });
      }
      if (nomineeChar?.userId && !isSameAsPresident) {
        notificationInputs.push({
          userId: nomineeChar.userId,
          type: "system",
          title: rejectionTitle,
          message: blockedByBankOffice
            ? `You were not confirmed for ${posName}: the Senate vote passed, but chairing a central bank or holding a Federal Reserve board seat cannot be combined with a cabinet office.`
            : `You were not confirmed for ${posName}.`,
          metadata: {
            nominationId: nom._id.toString(),
            type: isVpNomination ? "vp_rejected" : "cabinet_rejected",
            recipientCharacterId: nomineeChar._id.toString(),
            rejectionReason,
          },
        });
      }
    }
  }

  if (memberOps.length > 0) await cabinetMembersCollection(db).bulkWrite(memberOps);
  if (characterOps.length > 0) await charactersCollection(db).bulkWrite(characterOps);
  if (settingKeys.size > 0)
    await getCabinetSettingsCollection(db).updateMany(
      { _id: { $in: [...settingKeys] } },
      { $unset: { ...CABINET_SETTING_COOLDOWN_UNSET } }
    );
  if (nominationUpdates.length > 0) {
    await cabinetNominationsCollection(db).bulkWrite(nominationUpdates);
  }

  await afterCommit(db, () => createNotifications(notificationInputs));

  return expired.length;
}
