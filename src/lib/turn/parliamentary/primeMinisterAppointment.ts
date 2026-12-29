/**
 * Prime minister appointment. appointPrimeMinister seats a player or NPP,
 * clears the cabinet, and records the change in office.
 */
import { afterCommit } from "@/lib/db/sessionDb";
import type { Db, Document, ObjectId } from "mongodb";
import type { CareerEvent, OfficeType } from "@/lib/db/types";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import type { CountryId } from "@/lib/constants/countries";
import { sendCountryGameEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { clearCabinetOnTransition } from "@/lib/cabinetTransition";
import { getGameState } from "@/lib/gameState";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { installNewLeader, renewLeaderMandate } from "@/lib/turn/rulingPartyConfidence";
import { getCountryState } from "@/lib/countryState";
import { logger } from "../../observability/logger";
import { isSingleplayer } from "@/lib/singleplayer";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { ukCabinetCooldownsCollection } from "@/lib/db/repositories/ukCabinetCooldowns";
import { restoreParliamentarySeats } from "@/lib/parliament/restoreParliamentarySeats";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { vacateCommonsSpeakerForPrimeMinister } from "@/lib/countries/uk/speaker/election";

/**
 * Appoint a character (player or NPP) as Prime Minister for the given country.
 * Clears any existing PM, assigns the new one, sends Discord notification.
 */
export async function appointPrimeMinister(
  db: Db,
  countryId: CountryId,
  characterId: ObjectId | null,
  nppId: ObjectId | null | undefined,
  characterName: string,
  now: Date,
  preset?: string
): Promise<void> {
  // A local Head of State game pins the player into the executive seat. Route
  // every normal government-formation appointment through the same writer, but
  // replace an election winner before any incumbent/cabinet clearing occurs.
  const pinnedPlayer = isSingleplayer()
    ? await (
        await getCharactersCollection(db)
      ).findOne({
        countryId,
        singleplayerHeadOfState: true,
        retiredAt: { $exists: false },
      })
    : null;
  if (pinnedPlayer && (!characterId || !pinnedPlayer._id.equals(characterId))) {
    characterId = pinnedPlayer._id;
    nppId = null;
    characterName = pinnedPlayer.name;
  }
  const activeGameState = preset ? await getGameState().catch(() => null) : await getGameState();
  const activePreset = preset ?? activeGameState?.preset;
  const offices = await loadRuntimeCountryOffices(db, countryId, activePreset);
  const execKey = offices.headOfGovernmentOfficeKey;
  if (!execKey) throw new Error("The active constitution has no head-of-government office");
  await vacateCommonsSpeakerForPrimeMinister(db, countryId, characterId ?? nppId);
  // Capture the outgoing head of government BEFORE any clears so we only
  // announce a genuinely new appointment. Re-appointing the sitting holder
  // (e.g. the same PM winning a fresh formation vote each turn) must not fire a
  // duplicate "New … Appointed" Discord notice — mirrors the confidence-motion
  // skip in the vote resolver. The caller updates pmCharacterId only after this
  // returns, so the stored value is still the outgoing PM here.
  const priorGov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  const priorPmCharacterId = priorGov?.pmCharacterId ?? null;
  const isSameHolder =
    characterId != null
      ? priorPmCharacterId?.equals(characterId) === true
      : nppId != null && priorGov?.pmNppId?.equals(nppId) === true;
  const outgoingPlayerPm =
    priorPmCharacterId && !isSameHolder
      ? await (
          await getCharactersCollection(db)
        )
          .findOne({ _id: priorPmCharacterId }, { projection: { party: 1, careerHistory: 1 } })
          .catch(() => null)
      : null;

  // Clear cabinet
  await clearCabinetOnTransition(db, countryId);
  await ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId });

  // Scope PM clear to this country — other countries may have their own PM
  const clearPM = { $set: { currentOffice: null, updatedAt: now } };
  await Promise.all([
    (await getCharactersCollection(db)).updateMany(
      { "currentOffice.type": execKey, countryId },
      clearPM
    ),
    (await getNppsCollection(db)).updateMany({ "currentOffice.type": execKey, countryId }, clearPM),
  ]);

  await restoreParliamentarySeats(
    db,
    countryId,
    priorGov?.pmCharacterId ? [priorGov.pmCharacterId] : [],
    priorGov?.pmNppId ? [priorGov.pmNppId] : [],
    now
  );

  if (characterId) {
    // ── Leader confidence: install or renew on PM appointment ─────────────
    // Driven by config flag so any future country with an internal-party
    // confidence model opts in without a new country literal here.
    // RUNTIME flag, not the static config. `installOnePartyState` switches
    // `hasLeaderConfidenceModel` on in `countryState` when it converts a
    // country, and the compiled config carries it only for CN/RU/DD — so a
    // converted country (reunified Germany) had the model turned on and then
    // never consulted, leaving its leader with no confidence record at all.
    // `getCountryState` self-heals from the same config when no row exists, so
    // this strictly supersedes the old read rather than narrowing it.
    const leaderConfidenceRuntime = await getCountryState(db, countryId);
    if (leaderConfidenceRuntime.hasLeaderConfidenceModel) {
      const gs = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
        _id: "current",
      });
      const currentTurn = gs?.currentTurn ?? 0;
      const gov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
      const existingPmId = gov?.pmCharacterId;
      if (existingPmId && existingPmId.equals(characterId)) {
        // Same leader renewing
        const char = await (
          await getCharactersCollection(db)
        ).findOne({ _id: characterId }, { projection: { party: 1 } });
        await renewLeaderMandate(
          db,
          countryId,
          characterId,
          execKey,
          char?.party ?? null,
          currentTurn
        );
      } else {
        // New leader
        const char = await (
          await getCharactersCollection(db)
        ).findOne({ _id: characterId }, { projection: { party: 1 } });
        await installNewLeader(
          db,
          countryId,
          characterId,
          execKey,
          char?.party ?? null,
          currentTurn
        );
      }
    }
    // ────────────────────────────────────────────────────────────────────

    const char = await (
      await getCharactersCollection(db)
    ).findOne(
      { _id: characterId },
      { projection: { party: 1, currentOffice: 1, careerHistory: 1 } }
    );
    const prev = char?.currentOffice;
    const pmOffice: OfficeType = {
      type: execKey,
      ...(prev && "state" in prev && typeof prev.state === "string"
        ? {
            state: prev.state,
            ...("constituency" in prev && prev.constituency != null
              ? { constituency: prev.constituency as string }
              : {}),
            ...("constituencyId" in prev && prev.constituencyId != null
              ? { constituencyId: prev.constituencyId as string }
              : {}),
          }
        : {}),
    };
    const pmCareer: CareerEvent = {
      type: "appointed",
      office: pmOffice,
      officeLabel: getOfficeLabel(pmOffice, countryId),
      date: now,
      ...(char?.party ? { party: char.party, partyCountryId: countryId } : {}),
    };
    await (
      await getCharactersCollection(db)
    ).updateOne(
      { _id: characterId },
      {
        $set: { currentOffice: pmOffice, updatedAt: now },
        $push: { careerHistory: pmCareer },
      }
    );
    if (!isSameHolder) {
      await captureOfficeTransition({
        db,
        officeType: execKey,
        transitionType: "gained",
        partyId: char?.party,
        selectionMethod: "appointment",
        tenureTurns: 0,
        careerStage: (char?.careerHistory?.length ?? 0) + 1,
        nationId: countryId,
        turn: activeGameState?.currentTurn ?? 0,
        iteration: activeGameState?.iteration,
      });
    }
  } else if (nppId) {
    await (
      await getNppsCollection(db)
    ).updateOne({ _id: nppId }, { $set: { currentOffice: { type: execKey }, updatedAt: now } });
    const runtime = await getCountryState(db, countryId);
    if (runtime.hasLeaderConfidenceModel) {
      const actor = await (
        await getNppsCollection(db)
      ).findOne({ _id: nppId }, { projection: { party: 1 } });
      const ref = { kind: "npp" as const, id: nppId };
      if (isSameHolder)
        await renewLeaderMandate(
          db,
          countryId,
          ref,
          execKey,
          actor?.party ?? null,
          activeGameState?.currentTurn ?? 0
        );
      else
        await installNewLeader(
          db,
          countryId,
          ref,
          execKey,
          actor?.party ?? null,
          activeGameState?.currentTurn ?? 0
        );
    }
  }

  if (outgoingPlayerPm) {
    await captureOfficeTransition({
      db,
      officeType: execKey,
      transitionType: "lost",
      partyId: outgoingPlayerPm.party,
      selectionMethod: characterId || nppId ? "appointment" : "removal",
      tenureTurns: 0,
      careerStage: outgoingPlayerPm.careerHistory?.length ?? 0,
      nationId: countryId,
      turn: activeGameState?.currentTurn ?? 0,
      iteration: activeGameState?.iteration,
    });
  }

  const config = offices.config;
  const appointedPerson = characterId
    ? await (
        await getCharactersCollection(db)
      ).findOne({ _id: characterId }, { projection: { avatarUrl: 1 } })
    : nppId
      ? await (
          await getNppsCollection(db)
        ).findOne({ _id: nppId }, { projection: { avatarUrl: 1 } })
      : null;

  // Country history: record the head-of-government transition. Fetch PM's
  // party for the event (if a player character) — we don't already have it
  // in scope for the NPP branch above.
  await (async () => {
    const gameState = await getGameState();
    const turn = gameState?.currentTurn ?? 0;
    let party: string | undefined;
    if (characterId) {
      const pmChar = await (
        await getCharactersCollection(db)
      ).findOne({ _id: characterId }, { projection: { party: 1 } });
      party = pmChar?.party;
    }
    await recordCountryEvent(
      db,
      {
        countryId,
        turn,
        eventType: "leader_change",
        title: `${characterName} sworn in as ${config.executiveTitle}`,
        officeType: execKey,
        characterId: characterId ?? undefined,
        characterName,
        party,
        details: {
          isNPP: characterId == null,
          nppId: nppId?.toString(),
        },
      },
      now
    );
  })().catch((err) => logger.error("countryHistory", "PM leader_change failed", err));

  // Only announce when the head of government actually changed — a same-holder
  // re-appointment (repeated formation vote, redeploy overlap) must not spam
  // "New … Appointed".
  if (!isSameHolder) {
    afterCommit(db, () =>
      sendCountryGameEvent(countryId, {
        title: `New ${config.executiveTitle} Appointed`,
        description: `**${characterName}** has been appointed as ${config.executiveTitle} of ${config.name}.`,
        color: DISCORD_COLORS.govFormed,
        footer: { text: "A House Divided" },
        timestamp: now.toISOString(),
        ...(appointedPerson?.avatarUrl ? { thumbnail: { url: appointedPerson.avatarUrl } } : {}),
      })
    ).catch(() => {});
  }
}
