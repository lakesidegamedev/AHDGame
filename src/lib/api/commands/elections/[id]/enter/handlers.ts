import { z } from "zod";
import { isBgFoundingCampaign } from "@/lib/countries/bg/rules/foundingCampaign1990";
import {
  BG_FOUNDING_FILING_LOCKS_COLLECTION,
  materializeBgFoundingPlayerFiling,
  bgFoundingFilingMessages,
} from "@/lib/countries/bg/foundingPlayerFiling1990";
import { isHu1991AssemblyCampaign } from "@/lib/countries/hu/rules/assemblyCampaign1991";
import {
  HU_1991_FILING_LOCKS_COLLECTION,
  materializeHu1991PlayerFiling,
  hu1991FilingMessages,
} from "@/lib/countries/hu/playerFiling1991";
import { NextResponse } from "next/server";
import { isSpecialCommonsElection, officeKeyForElectionType } from "@/lib/utils/electionLabels";
import { formatRaceInRegion, formatRaceRegion } from "@/lib/utils/raceLocationLabel";
import {
  isGeneralOnlyElection,
  isUnlimitedPartyCandidatesElection,
} from "@/lib/elections/rules/generalOnly";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { ApiError, handleRouteError, errorResponse } from "@/lib/api/errors";
import { MongoServerError, ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { recordAudit } from "@/lib/audit/recordAudit";
import { checkRateLimit, ELECTION_LIMITS, rateLimitResponse } from "@/lib/api/rateLimit";
import { logRequest } from "@/lib/api/requestLog";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import type { Character } from "@/lib/db/types/character";
import type { ElectionCandidate } from "@/lib/db/types/election";
import {
  canFieldExecutiveCandidate,
  canFieldLegislativeCandidate,
} from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import { resolveElectionRouteParam } from "@/lib/elections/electionParamResolution";
import { usesNationalUsPresidentialVote } from "@/lib/countries/us/elections/presidentialAmendment";
import { findBlockingActiveCandidacy } from "@/lib/elections/activeCandidacy";
import {
  fileUsDualCandidacy,
  UsCandidacyAdmissionError,
} from "@/lib/countries/us/usDualCandidacyFiling";
import { usCandidacyKind } from "@/lib/countries/us/rules/dualCandidacy";
import { findVoluntaryWithdrawals } from "@/lib/elections/voluntaryWithdrawal";
import { DEFAULT_CANDIDATE_SUPPORT } from "@/lib/elections/engine/electionFormulaFactors";
import { removeWithdrawnCandidateFromTally } from "@/lib/elections/engine/tallyCleaner";
import { createInitialCampaign } from "@/lib/campaigns/createInitialCampaign";
import { isCampaignEligibleElection } from "@/lib/campaigns/isCampaignEligible";
import { getGameTime } from "@/lib/time/gameTime";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  holdsCommonsSeatInRace,
  homeStateBlocks,
  senateClassBlock,
} from "@/lib/elections/entryPreview";
import { hasReachedExecutiveTermLimit } from "@/lib/elections/executiveTermLimits";
import {
  isElectionTypeEntryBlocked,
  isNationwideDirectExecutiveElection,
} from "@/lib/elections/nationwideExecutive";
import {
  isActiveElectionCandidateDuplicateKey,
  isActiveJapanShugiinNominationDuplicateKey,
} from "@/lib/elections/duplicateKey";
import { isHuDistrictInRegion } from "@/lib/countries/hu/rules/constituencies2014";
import { validateRussianDumaPlayerFiling } from "@/lib/countries/ru/dumaPlayerFiling";
import {
  validateRussianCouncilPlayerFiling,
  materializeRussianCouncilPlayerFiling,
} from "@/lib/countries/ru/councilPlayerFiling";
import { JP_SHUGIIN_1994_CONSTITUENCIES } from "@/lib/countries/jp/data/jpShugiinConstituencies1994";
import {
  ensureJapanShugiinFilingIndexes,
  japanShugiinDistrictPartyKey,
} from "@/lib/countries/jp/elections/shugiinFilingIndexes";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { slateCandidatesCollection } from "@/lib/db/repositories/slateCandidates";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";

const hu1991EntryBody = z
  .object({
    constituencyId: z.string().min(1).max(80).optional(),
    japanShugiinListOrder: z.number().int().min(1).max(300).optional(),
  })
  .strict();
const councilFilingErrors = {
  "already-filed": "You are already entered in this Council race.",
  "association-full": "Your association already has two player nominees in this subject.",
  "unbound-mandate": "This Council election no longer matches its ratified constitutional mandate.",
  "invalid-ballot": "This Council ballot has an invalid subject or filing schedule.",
  "filing-closed": "The Council candidate filing period has ended.",
  "invalid-residence":
    "You must live in this subject's Russian macroregion to contest this Council ballot.",
  "unregistered-association": "Join an existing unbanned Russian party or file as an independent.",
  "other-chamber-mandate": "You already hold a Duma mandate and cannot contest a Council seat.",
  "council-mandate": "You already hold a Council mandate.",
  "other-candidacy": "Withdraw your other active candidacy before entering this Council race.",
};

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/elections/[id]/enter — Enters the authenticated character into an election as a candidate.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  const start = Date.now();
  const path = new URL(request.url).pathname;
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) {
      logRequest("POST", path, 401, Date.now() - start);
      return auth.response;
    }

    const { user } = auth;
    const character = user.character;
    if (character.federationPendingResidenceId !== undefined) {
      logRequest("POST", path, 403, Date.now() - start);
      return errorResponse(403, "Choose a playable residence before entering an election.");
    }

    const limit = checkRateLimit(
      `election:${user.userId}`,
      ELECTION_LIMITS.maxRequests,
      ELECTION_LIMITS.windowMs
    );
    if (!limit.ok) {
      logRequest("POST", path, 429, Date.now() - start);
      return rateLimitResponse(limit.retryAfter);
    }

    const { id: electionId } = await params;

    const db = await getDb();

    const resolved = await resolveElectionRouteParam(db, electionId);
    if (!resolved.ok) {
      if (resolved.reason === "invalid_id") {
        logRequest("POST", path, 400, Date.now() - start);
        return errorResponse(400, "Invalid election ID");
      }
      logRequest("POST", path, 404, Date.now() - start);
      return errorResponse(404, "Election not found");
    }

    const election = resolved.election;
    const electionObjectId = election._id;
    const generalOnly = isGeneralOnlyElection(election);
    let unlimitedPartyCandidates = generalOnly;
    if (
      election.specialPresidentRound === 2 &&
      usesNationalUsPresidentialVote(election.usPresidentialMethod)
    ) {
      return errorResponse(403, "Only the first round's finalists can enter the runoff.");
    }

    const hu1991 = isHu1991AssemblyCampaign(election) || election.hungarianModernByElection != null;
    const hu2014 =
      countryHasFeature("huApi", election.countryId) &&
      election.electionType === "nationalAssembly" &&
      election.hungarianModernAssembly?.ruleVersion === "mixed-2011-v1";
    const japanMixed =
      countryHasFeature("jpApi", election.countryId) &&
      (election.electionType === "shugiin" || election.electionType === "snap_shugiin") &&
      election.japanShugiinRules?.ruleVersion === "mixed-1994-v1";
    const bgFounding = isBgFoundingCampaign(election);
    if ((japanMixed || hu2014) && !generalOnly) {
      const regionMode = await readRegionMode(db);
      unlimitedPartyCandidates = isUnlimitedPartyCandidatesElection(election, regionMode);
    }
    let huDistrictId: string | undefined;
    let japanDistrictId: string | undefined;
    let japanShugiinListOrder: number | undefined;
    if (hu1991 || bgFounding || hu2014 || japanMixed) {
      if (
        bgFounding &&
        election.bulgarianFoundingRound?.round !== 1 &&
        !election.bulgarianFoundingRound?.newNominationDistrictIds?.length
      )
        return errorResponse(403, bgFoundingFilingMessages["filing-closed"]);
      if (
        hu1991 &&
        !election.hungarianModernByElection &&
        election.hungarianAssemblyRound?.round !== 1
      )
        return errorResponse(403, hu1991FilingMessages["filing-closed"]);
      const text = await request.text();
      let body: unknown = {};
      try {
        if (text.trim()) body = JSON.parse(text);
      } catch {
        return errorResponse(400, "Invalid constituency filing request.");
      }
      const parsed = hu1991EntryBody.safeParse(body);
      if (!parsed.success) return errorResponse(400, "Invalid constituency filing request.");
      huDistrictId = parsed.data.constituencyId;
      if (japanMixed) {
        japanDistrictId = parsed.data.constituencyId;
        japanShugiinListOrder = parsed.data.japanShugiinListOrder;
        if (
          (!japanDistrictId && japanShugiinListOrder == null) ||
          (japanDistrictId &&
            !JP_SHUGIIN_1994_CONSTITUENCIES.some(
              (district) => district.id === japanDistrictId && district.regionId === election.state
            ))
        ) {
          return errorResponse(
            400,
            "Choose a valid 1994 Shugiin constituency or party-list nomination."
          );
        }
        if (japanShugiinListOrder != null) {
          const partySequentialId = Number.parseInt(character.party ?? "", 10);
          const registeredParty =
            Number.isSafeInteger(partySequentialId) && partySequentialId > 0
              ? await politicalPartiesCollection(db).findOne({
                  countryId: "JP",
                  sequentialId: partySequentialId,
                })
              : null;
          if (!registeredParty || registeredParty.regimeStatus === "banned") {
            return errorResponse(
              403,
              "Join a registered, unbanned Japanese party before filing a Shugiin list nomination."
            );
          }
        }
        try {
          await ensureJapanShugiinFilingIndexes(db);
        } catch {
          logRequest("POST", path, 503, Date.now() - start);
          return errorResponse(
            503,
            "Japanese Shugiin filing guards are unavailable; try again later."
          );
        }
        if (japanDistrictId && character.party !== "independent" && !unlimitedPartyCandidates) {
          const occupied = await electionCandidatesCollection(db).findOne({
            electionId: electionObjectId,
            party: character.party,
            constituencyId: japanDistrictId,
            status: "active",
          });
          if (occupied)
            return errorResponse(
              409,
              "Your party already has a nominee in this Shugiin constituency."
            );
        }
        if (japanShugiinListOrder != null && !unlimitedPartyCandidates) {
          const occupied = await electionCandidatesCollection(db).findOne({
            electionId: electionObjectId,
            party: character.party,
            japanShugiinListOrder,
            status: "active",
          });
          if (occupied)
            return errorResponse(
              409,
              "Your party already has a nominee at this Shugiin list rank."
            );
        }
      }
      if (hu2014 && (!huDistrictId || !isHuDistrictInRegion(huDistrictId, election.state))) {
        return errorResponse(400, "Choose a valid Hungarian constituency in this region.");
      }
    }
    // Check if election is open for entry
    if (election.status !== "upcoming" && election.status !== "active") {
      logRequest("POST", path, 400, Date.now() - start);
      return errorResponse(400, "This election is not open for entry");
    }

    // Hard block any future race type whose resolver is not production-ready.
    // The shared set is currently empty, but this keeps an incomplete spawner
    // from exposing a filing path before its resolver ships.
    if (isElectionTypeEntryBlocked(election.electionType)) {
      logRequest("POST", path, 403, Date.now() - start);
      return errorResponse(
        403,
        "Candidate filing is temporarily disabled for this race while its resolution mechanic is being implemented."
      );
    }

    const { effectiveNow: now, currentTurn } = await getGameTime();
    // Turn-first (drift-immune) with Date fallback; a race with no primary
    // boundary at all is treated as "primary not ended" (entry pre-primary).
    // General-only races keep filing open until the election ends.
    const primaryEnded = generalOnly
      ? currentTurn >= (election.endTurn ?? Number.POSITIVE_INFINITY)
      : typeof election.primaryEndTurn === "number"
        ? currentTurn >= election.primaryEndTurn
        : Boolean(election.primaryEndTime && now > new Date(election.primaryEndTime));
    const electionCountry = (election.countryId ?? COUNTRY_CONFIGS.US.id) as CountryId;
    const usKind = usCandidacyKind(electionCountry, election.electionType);
    const entry = usKind === null ? undefined : { election, currentTurn, now };
    // Nationwide directly-elected executive races (US president, IE uachtarán)
    // use the country code as `state` and don't follow the per-region home-state
    // restriction. Parliamentary executives (PMs, chancellors, taoisigh) are
    // chosen by their legislature and never reach this entry path.
    const isNationwideExecutive = isNationwideDirectExecutiveElection(
      election.electionType,
      election.state,
      electionCountry
    );
    const executiveTermSnapshot: Pick<Character, "careerHistory" | "executiveTermsServed"> | null =
      isNationwideExecutive
        ? await charactersCollection(db).findOne(
            { _id: character._id },
            { projection: { careerHistory: 1, executiveTermsServed: 1 } }
          )
        : null;

    // All candidates must declare during the primary phase (or before endTurn for general-only races).
    if (generalOnly) {
      if (primaryEnded) {
        logRequest("POST", path, 400, Date.now() - start);
        return errorResponse(400, "The filing period for this election has ended.");
      }
    } else if (
      primaryEnded &&
      (election.primaryEndTime ||
        (usKind === "us_presidential_primary" && typeof election.primaryEndTurn === "number"))
    ) {
      logRequest("POST", path, 400, Date.now() - start);
      return errorResponse(400, "The primary entry period has ended. You cannot join the race.");
    }

    // Block cross-country election entry
    const characterCountry = character.countryId ?? COUNTRY_CONFIGS.US.id;
    if (electionCountry !== characterCountry) {
      logRequest("POST", path, 403, Date.now() - start);
      return errorResponse(
        403,
        `This election is for ${electionCountry} characters only. Your character belongs to ${characterCountry}.`
      );
    }

    // One-party-state guards. The legislative gate blocks banned parties
    // and independents from any office in OPS; the executive gate further
    // restricts executive offices (premier/president/npcPremier) to the
    // ruling party only. Order matters — the broader legislative gate runs
    // first so we surface a clear "banned" / "independent" 403 before the
    // narrower executive-only message would fire.
    // Runtime governmentType so a post-Stage-4 conversion immediately
    // changes which gates apply to candidate entry.
    const electionRuntime = await getCountryState(db, electionCountry);
    const councilFiling = election.russianCouncilRound
      ? await validateRussianCouncilPlayerFiling({
          db,
          election,
          character,
          turn: currentTurn,
          registrationOrder: now.getTime(),
        })
      : null;
    if (councilFiling && !councilFiling.allowed) {
      logRequest("POST", path, 403, Date.now() - start);
      return errorResponse(403, councilFilingErrors[councilFiling.reason]);
    }
    const dumaFiling = election.russianDumaRound
      ? await validateRussianDumaPlayerFiling({
          db,
          election,
          character,
          turn: currentTurn,
          registrationOrder: now.getTime(),
        })
      : null;
    if (dumaFiling && !dumaFiling.allowed) {
      const errors = {
        "incompatible-office": "Your current office is incompatible with an ordinary Duma mandate.",
        "council-mandate":
          "You already hold a seated or certified Council mandate and cannot contest a Duma ballot.",
        "constituency-mandate":
          "You already hold a certified Duma constituency mandate and cannot contest another constituency.",
        "unbound-mandate":
          "This Duma election no longer matches its ratified constitutional mandate.",
        "invalid-ballot": "This Duma ballot has an invalid district or filing schedule.",
        "filing-closed": "The Duma candidate filing period has ended.",
        "invalid-residence":
          "You must live in an eligible Russian region to contest this Duma ballot.",
        "independent-list":
          "Independent candidates may contest a Duma constituency, but cannot join the national party list.",
        "unregistered-list":
          "Join an existing unbanned Russian party before contesting the national list.",
      };
      logRequest("POST", path, 403, Date.now() - start);
      return errorResponse(403, errors[dumaFiling.reason]);
    }
    const electionRuntimeConfig = { governmentType: electionRuntime.governmentType };
    if (electionRuntime.governmentType === "onePartyState") {
      const characterPartySeqId = Number.parseInt(character.party ?? "0", 10);
      const characterParty =
        Number.isFinite(characterPartySeqId) && characterPartySeqId > 0
          ? await politicalPartiesCollection(db).findOne({
              countryId: electionCountry,
              sequentialId: characterPartySeqId,
            })
          : null;

      if (!canFieldLegislativeCandidate(electionRuntimeConfig, characterParty)) {
        const message =
          characterParty?.regimeStatus === "banned"
            ? "Banned parties may not field candidates in this country."
            : "Independents cannot run in this country. Join a recognised party first.";
        logRequest("POST", path, 403, Date.now() - start);
        return errorResponse(403, message);
      }

      if (
        !canFieldExecutiveCandidate(electionRuntimeConfig, characterParty, election.electionType)
      ) {
        logRequest("POST", path, 403, Date.now() - start);
        return errorResponse(
          403,
          "Only the ruling party may field a candidate for this office in this country."
        );
      }
    }

    if (
      isNationwideExecutive &&
      hasReachedExecutiveTermLimit(
        executiveTermSnapshot ?? {
          careerHistory: character.careerHistory,
          executiveTermsServed: character.executiveTermsServed,
        },
        electionCountry
      )
    ) {
      logRequest("POST", path, 400, Date.now() - start);
      const officeLabel =
        COUNTRY_CONFIGS[electionCountry]?.officeTypes.find((o) => o.key === election.electionType)
          ?.label ?? "executive";
      return errorResponse(
        400,
        `This character has already served the maximum number of ${officeLabel} terms.`
      );
    }

    // Enforce home-state restriction — players can only run in their own state.
    // Nationwide executive races (president, uachtaran) use the country code
    // as state and are exempt from this check.
    if (
      homeStateBlocks({
        isNationwideExecutive,
        nationalList: Boolean(dumaFiling?.allowed && dumaFiling.nationalList),
        electionState: election.state,
        homeState: character.homeState,
      })
    ) {
      logRequest("POST", path, 403, Date.now() - start);
      return errorResponse(
        403,
        `You can only run for office in your home state (${formatRaceRegion(character.homeState, characterCountry as CountryId)}). This election is in ${formatRaceRegion(election.state, electionCountry)}.`
      );
    }

    // A seated Senator may only run for re-election to the exact Senate class
    // they currently hold. They cannot abandon their class mid-term to contest
    // a different Senate seat. Running for a non-Senate office is unaffected.
    const heldOffice = character.currentOffice;
    const heldSenateClass = senateClassBlock(heldOffice, election);
    if (heldSenateClass !== null) {
      logRequest("POST", path, 403, Date.now() - start);
      return errorResponse(
        403,
        `You hold the Class ${heldSenateClass} Senate seat and may only run for re-election to that seat, not Class ${election.senateClass}.`
      );
    }

    // A sitting Commons MP in this state already holds a seat not on the by-election ballot; seating them would double-seat them (additive resolution never sweeps). The race fills only vacated seats.
    if (
      holdsCommonsSeatInRace(heldOffice, {
        isSpecialCommons: isSpecialCommonsElection(election.electionType),
        officeKey: officeKeyForElectionType(election.electionType),
        state: election.state,
      })
    ) {
      logRequest("POST", path, 403, Date.now() - start);
      return errorResponse(
        403,
        "You already hold a Commons seat in this region, which is not on the ballot in a by-election. Resign your seat first to stand as a challenger."
      );
    }

    const candidateId = new ObjectId();
    let filedCandidateId: ObjectId;
    try {
      filedCandidateId = await withSessionDb(db, async (transactionDb) => {
        const session = boundSession(transactionDb);
        if (!session) throw new Error("Election filing requires a transaction");

        // Check if character is already in this race (any party, including different from current)
        const existingCandidate = await electionCandidatesCollection(transactionDb).findOne({
          electionId: electionObjectId,
          characterId: character._id,
          status: "active",
        });

        if (
          (hu1991 || bgFounding) &&
          existingCandidate?.party !== undefined &&
          existingCandidate.party !== character.party
        )
          throw new ApiError(
            403,
            (bgFounding ? bgFoundingFilingMessages : hu1991FilingMessages)["party-changed"]
          );
        if (existingCandidate) {
          // If they have an active candidacy under a different party, withdraw it first
          if (existingCandidate.party !== character.party && !councilFiling) {
            const withdrawn = await electionCandidatesCollection(transactionDb).updateOne(
              { _id: existingCandidate._id, status: "active", party: existingCandidate.party },
              { $set: { status: "withdrawn", withdrawnAt: now } }
            );
            if (withdrawn.matchedCount !== 1) {
              throw new ApiError(409, "Your candidacy changed during filing. Please try again.");
            }
            await removeWithdrawnCandidateFromTally(
              transactionDb,
              existingCandidate.electionId,
              existingCandidate._id.toString()
            );
            // Party switch mid-race: carry the campaign and its funds/levels to the new party.
            await campaignsCollection(transactionDb).updateOne(
              {
                electionId: electionObjectId,
                candidateId: character._id,
                status: { $ne: "archived" },
              },
              { $set: { party: character.party, updatedAt: now } }
            );
          } else if (existingCandidate.party === character.party) {
            logRequest("POST", path, 400, Date.now() - start);
            throw new ApiError(400, "You are already entered in this race");
          }
        }

        // Withdrawing bars re-entry, except HU/BG district filings which reactivate the withdrawn row.
        if (!existingCandidate && !hu1991 && !bgFounding) {
          const withdrew = await findVoluntaryWithdrawals(transactionDb, character._id, [
            electionObjectId,
          ]);
          if (withdrew.size > 0) {
            logRequest("POST", path, 403, Date.now() - start);
            throw new ApiError(403, "You withdrew from this race and cannot re-enter it.");
          }
        }

        // Completed races block double entry until their results have been resolved.
        const blocking = await findBlockingActiveCandidacy(
          transactionDb,
          character._id,
          electionObjectId,
          entry
        );
        if (blocking) {
          const { election: conflictElection } = blocking;
          const desc = formatRaceInRegion(
            conflictElection.electionType,
            conflictElection.state,
            (conflictElection.countryId ?? electionCountry) as CountryId
          );
          logRequest("POST", path, 400, Date.now() - start);
          throw new ApiError(
            400,
            `You are already running in the ${desc}. Withdraw first before entering a new race.`
          );
        }

        // Carry per-cycle gates (lastRallyTurn, primarySurgeUsed/Boost) from a prior candidacy so withdraw/re-enter cannot re-fire a rally or re-trigger the surge. Cleared at primary resolution.
        const priorCandidacy = await electionCandidatesCollection(transactionDb)
          .find({ electionId: electionObjectId, characterId: character._id })
          .sort({ enteredAt: -1 })
          .limit(1)
          .next();

        // Create the candidate entry. Support seeded at the neutral midpoint
        // per design doc §3.1 (lifecycle: written on entry, decayed each
        // turn, cleared on resolution).
        const candidateDoc: Omit<ElectionCandidate, "_id"> = {
          electionId: electionObjectId,
          countryId: electionCountry,
          characterId: character._id,
          characterName: character.name,
          party: character.party,
          status: "active",
          support: DEFAULT_CANDIDATE_SUPPORT,
          enteredAt: now,
          ...(dumaFiling?.allowed ? { russianDumaNomination: dumaFiling.nomination } : {}),
          ...(councilFiling?.allowed ? { russianCouncilNomination: councilFiling.nomination } : {}),
          ...(hu2014 && huDistrictId ? { constituencyId: huDistrictId } : {}),
          ...(japanDistrictId ? { constituencyId: japanDistrictId } : {}),
          ...(japanShugiinListOrder != null ? { japanShugiinListOrder } : {}),
          ...(japanMixed && japanDistrictId && character.party !== "independent"
            ? {
                japanShugiinDistrictPartyKey: japanShugiinDistrictPartyKey(
                  character.party,
                  japanDistrictId
                ),
              }
            : {}),
          ...(priorCandidacy?.lastRallyTurn !== undefined
            ? { lastRallyTurn: priorCandidacy.lastRallyTurn }
            : {}),
          ...(priorCandidacy?.primarySurgeUsed !== undefined
            ? { primarySurgeUsed: priorCandidacy.primarySurgeUsed }
            : {}),
          ...(priorCandidacy?.primarySurgeBoost !== undefined
            ? { primarySurgeBoost: priorCandidacy.primarySurgeBoost }
            : {}),
        };

        const filing = {
          db: transactionDb,
          session,
          candidateId,
          electionId: electionObjectId,
          candidate: candidateDoc,
          requestedDistrictId: huDistrictId,
          turn: currentTurn,
          now,
        };
        let insertedId: ObjectId;
        if (councilFiling) {
          const filed = await materializeRussianCouncilPlayerFiling(filing);
          if (!filed.allowed) throw new ApiError(403, councilFilingErrors[filed.reason]);
          insertedId = filed.insertedId;
        } else if (bgFounding) {
          const filed = await materializeBgFoundingPlayerFiling(filing);
          if (!filed.allowed) throw new ApiError(403, bgFoundingFilingMessages[filed.reason]);
          insertedId = filed.insertedId;
        } else if (hu1991) {
          const filed = await materializeHu1991PlayerFiling(filing);
          if (!filed.allowed) {
            throw new ApiError(
              403,
              election.hungarianModernByElection && filed.reason === "filing-closed"
                ? "Filing has closed for this constituency by-election."
                : hu1991FilingMessages[filed.reason]
            );
          }
          insertedId = filed.insertedId;
        } else if (usKind !== null) {
          ({ insertedId } = await fileUsDualCandidacy(transactionDb, candidateDoc, currentTurn));
        } else {
          if (hu2014 && !unlimitedPartyCandidates) {
            const existingNominee = await electionCandidatesCollection(transactionDb).findOne({
              electionId: electionObjectId,
              countryId: "HU",
              party: character.party,
              constituencyId: huDistrictId,
              status: "active",
            });
            if (existingNominee) {
              throw new ApiError(409, "Your party already has a candidate in this constituency.");
            }
          }
          ({ insertedId } = await electionCandidatesCollection(transactionDb).insertOne({
            ...candidateDoc,
            _id: candidateId,
          }));
        }

        await slateCandidatesCollection(transactionDb).updateOne(
          {
            electionId: electionObjectId,
            candidateType: "character",
            candidateId: character._id,
            filedAt: null,
          },
          { $set: { status: "filed", filedAt: now, respondedAt: now, updatedAt: now } }
        );

        if (isCampaignEligibleElection(election)) {
          await createInitialCampaign({
            db: transactionDb,
            session,
            electionId: electionObjectId,
            candidateId: character._id,
            candidateIsNPP: false,
            party: character.party,
            now,
          });
        }
        return insertedId;
      });
    } catch (error) {
      if (error instanceof UsCandidacyAdmissionError) {
        return errorResponse(409, "The election or turn changed. Please try again.");
      }
      if (error instanceof ApiError) {
        logRequest("POST", path, error.status, Date.now() - start);
        return handleRouteError(error);
      }
      if (error instanceof MongoServerError && error.code === 11000) {
        const key: unknown = error.keyValue?._id;
        if (typeof key === "string") {
          const messages =
            bgFounding &&
            error.message.includes(BG_FOUNDING_FILING_LOCKS_COLLECTION) &&
            key.startsWith("BG:founding1990:")
              ? bgFoundingFilingMessages
              : hu1991 &&
                  error.message.includes(HU_1991_FILING_LOCKS_COLLECTION) &&
                  (key.startsWith("HU:mixed1989:") || key.startsWith("HU:mixed2011:"))
                ? hu1991FilingMessages
                : null;
          if (messages) {
            logRequest("POST", path, 403, Date.now() - start);
            return errorResponse(
              403,
              messages[key.includes(":player:") ? "already-filed" : "party-slot-full"]
            );
          }
        }
      }
      if (isActiveJapanShugiinNominationDuplicateKey(error)) {
        logRequest("POST", path, 409, Date.now() - start);
        return errorResponse(
          409,
          "Your party already has a candidate in that Shugiin ballot position."
        );
      }
      if (isActiveElectionCandidateDuplicateKey(error)) {
        const activeCandidate = await electionCandidatesCollection(db).findOne({
          characterId: character._id,
          status: "active",
        });

        if (activeCandidate?.electionId.equals(electionObjectId)) {
          logRequest("POST", path, 400, Date.now() - start);
          return errorResponse(400, "You are already entered in this race");
        }

        const blockingAfterRace = await findBlockingActiveCandidacy(
          db,
          character._id,
          electionObjectId,
          entry
        );
        if (blockingAfterRace) {
          const { election: conflictElection } = blockingAfterRace;
          const desc = formatRaceInRegion(
            conflictElection.electionType,
            conflictElection.state,
            (conflictElection.countryId ?? electionCountry) as CountryId
          );
          logRequest("POST", path, 400, Date.now() - start);
          return errorResponse(
            400,
            `You are already running in the ${desc}. Withdraw first before entering a new race.`
          );
        }
        return errorResponse(409, "Your candidacy could not be filed. Please try again.");
      }

      throw error;
    }

    try {
      const { checkElectionEntryAchievements } = await import("@/lib/achievements/triggers");
      await checkElectionEntryAchievements(new ObjectId(user.userId), character._id, election);
    } catch (e) {
      console.error("Achievement check failed:", e);
    }

    const raceLabel = formatRaceInRegion(election.electionType, election.state, electionCountry);
    recordAudit({
      source: "api",
      action: "election.enter",
      category: "election",
      subject: {
        type: "election",
        id: electionObjectId,
        name: raceLabel,
      },
      refs: { electionId: electionObjectId },
      meta: {
        candidateId: filedCandidateId.toString(),
        electionType: election.electionType,
        state: election.state,
        party: character.party,
        countryId: electionCountry,
      },
      outcome: "ok",
    });

    logRequest("POST", path, 200, Date.now() - start);
    return NextResponse.json({
      success: true,
      message: `${character.name} has entered the ${raceLabel}`,
      candidateId: filedCandidateId.toString(),
      electionType: election.electionType,
      phase: generalOnly ? "general" : "primary",
    });
  } catch (error) {
    logRequest("POST", path, 500, Date.now() - start);
    return handleRouteError(error);
  }
}

async function readRegionMode(db: Db): Promise<string | null> {
  try {
    const gs = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { regionMode: 1 } }
    );
    return gs?.regionMode ?? null;
  } catch {
    return null;
  }
}
