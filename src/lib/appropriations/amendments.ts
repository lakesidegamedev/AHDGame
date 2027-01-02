import { ObjectId, type Db, type Document } from "mongodb";
import { recordAudit } from "@/lib/audit/recordAudit";
import { applyWhipVotesToBill } from "@/lib/congress/applyWhipVotes";
import { getBillWhipWindowStart } from "@/lib/congress/billWhipPhase";
import { seatedPlayerForCongressRole } from "@/lib/congress/floorLeadership";
import type { CountryId } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { billsCollection } from "@/lib/db/repositories/bills";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
import type { Bill, BillWhip, Character, FiledSupplyPlan, WhipIssuerRole } from "@/lib/db/types";
import { getGameState } from "@/lib/gameState";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import type { LegislatureCommandResult } from "@/lib/legislature/commands/types";
import { createNotifications } from "@/lib/notifications";
import { getPartyNppControlStatus } from "@/lib/parties/antiAbuseGuards";
import { getEligibleCharactersForWhip } from "@/lib/partyWhips/playerWhip";
import { statecraftWhipBonus } from "@/lib/partyWhips/whipSuccess";
import { USE_GROWTH_INCREMENT } from "@/lib/stats/statsConstants";
import { resolveAppropriationsStartTurn } from "./runtimeFlag";
import { resolveUniversalTaxesEnabled } from "@/lib/budget/taxSuiteFlag";
import { isUniversalTaxKey } from "@/lib/budget/rules/universalTaxes";
import { syncAnnualBudgetLimitsForAmendedOmnibusBill } from "@/lib/budget/nationalAnnualBudget";
import { resolveSittingNationalExecutive } from "./delegation";
import { resolveFallbackNationalSupplyPrograms } from "./fallbackSupplyPrograms";
import { loadSupplyPrograms } from "./programs";
import { validateSupplyPlan, type SupplyEscalation, type SupplyLine } from "./rules";
import {
  resolveNationalBudgetProfile,
  usesNationalOmnibus,
  type NationalBudgetProfile,
} from "./rules/countryBudgetProfile";
import type {
  OmnibusProgramStart,
  OmnibusSubsidyChange,
  OmnibusTaxChange,
} from "./rules/fiscalPackage";
import {
  MAX_OMNIBUS_PING_PONG_ROUNDS,
  activeOmnibusAmendmentChamber,
  diffOmnibusSupplyPlans,
  hasAmendedCurrentChamberRound,
  isNationalOmnibusBill,
  normalizeSupplyEscalation,
  type OmnibusAmendmentRecord,
  type OmnibusAmendmentWhipSummary,
  type OmnibusChamber,
} from "./rules/amendments";
import { projectSupplyStatement } from "./rules/statement";
import { loadSupplyStatement } from "./statement";

export interface AmendOmnibusInput {
  lines: SupplyLine[];
  escalation?: SupplyEscalation;
  taxChanges?: OmnibusTaxChange[];
  cancelledPrograms?: string[];
  startedPrograms?: OmnibusProgramStart[];
  subsidyChanges?: OmnibusSubsidyChange[];
  note?: string;
}

export interface FloorAmendmentAuthorityCheck {
  authorized: boolean;
  leaderPartyId: string | null;
  issuerRole: WhipIssuerRole;
  actorTitle: string;
  denialReason: string;
}

function chamberDisplayName(profile: NationalBudgetProfile, chamber: OmnibusChamber): string {
  if (chamber === profile.originChamberKey) return profile.originChamberShortName;
  if (profile.upperChamberKey && chamber === profile.upperChamberKey) {
    return profile.upperChamberShortName ?? profile.upperChamberName ?? chamber;
  }
  return chamber;
}

function usLeaderRoleForChamber(
  chamber: OmnibusChamber
): "majority_leader_house" | "majority_leader_senate" | null {
  if (chamber === "house") return "majority_leader_house";
  if (chamber === "senate") return "majority_leader_senate";
  return null;
}

/**
 * Determine who holds floor amendment & binding FOR-whip authority in the active
 * chamber:
 * - US: seated House or Senate Majority Leader (`congressLeaders`).
 * - All other nations: Chair of the single largest party in the active chamber,
 *   OR the sitting Head of Government (PM / Chancellor / Premier / President) if
 *   they hold a seat in that chamber.
 * Admins may exercise override authority in any nation for testing.
 */
export async function checkOmnibusFloorAmendmentAuthority(
  db: Db,
  params: {
    countryId: CountryId;
    profile: NationalBudgetProfile;
    chamber: OmnibusChamber;
    chamberOfficeType: string;
    characterId: ObjectId | null;
    characterParty?: string | null;
    isAdmin?: boolean;
    preset?: string;
    fence?: boolean;
    now?: Date;
  }
): Promise<FloorAmendmentAuthorityCheck> {
  const {
    countryId,
    profile,
    chamber,
    chamberOfficeType,
    characterId,
    characterParty,
    isAdmin,
    preset,
    fence = false,
    now = new Date(),
  } = params;
  const chamberName = chamberDisplayName(profile, chamber);

  if (profile.amendmentAuthorityMode === "us_floor_leaders") {
    const role = usLeaderRoleForChamber(chamber);
    const denialReason = `Only the seated ${chamberName} Majority Leader can amend the ${profile.cosmetic.shortMeasureNoun} during the ${chamberName} vote.`;
    if (!role || !characterId) {
      return {
        authorized: false,
        leaderPartyId: null,
        issuerRole: "majorityLeader",
        actorTitle: `${chamberName} Majority Leader`,
        denialReason,
      };
    }
    const seatedLeader = await seatedPlayerForCongressRole(db, chamber as "house" | "senate", role);
    const isSeatedMajorityLeader = Boolean(seatedLeader?.equals(characterId));
    if (!isSeatedMajorityLeader && !isAdmin) {
      return {
        authorized: false,
        leaderPartyId: null,
        issuerRole: "majorityLeader",
        actorTitle: `${chamberName} Majority Leader`,
        denialReason,
      };
    }
    let leaderDoc: Document | null = null;
    if (isSeatedMajorityLeader && fence) {
      leaderDoc = await congressLeadersCollection<Document>(db).findOneAndUpdate(
        { role, characterId },
        { $inc: { floorVoteRevision: 1 } },
        { returnDocument: "after", projection: { party: 1, characterId: 1 } }
      );
      const seatedSeat = await electedOfficialsCollection<Document>(db).updateOne(
        {
          characterId,
          officeType: chamberOfficeType,
          isNPP: { $ne: true },
          $and: [
            officialsCountryScope(countryId),
            { $or: [{ seatsHeld: { $gt: 0 } }, { seatsHeld: { $exists: false } }] },
          ],
        },
        { $set: { updatedAt: now } }
      );
      if (!leaderDoc || !seatedSeat.matchedCount) {
        return {
          authorized: false,
          leaderPartyId: null,
          issuerRole: "majorityLeader",
          actorTitle: `${chamberName} Majority Leader`,
          denialReason,
        };
      }
    } else {
      leaderDoc = await congressLeadersCollection<Document>(db).findOne(
        { role },
        { projection: { party: 1, characterId: 1 } }
      );
    }
    const leaderPartyId =
      typeof leaderDoc?.party === "string" && leaderDoc.party
        ? leaderDoc.party
        : (characterParty ?? null);
    return {
      authorized: true,
      leaderPartyId,
      issuerRole: isSeatedMajorityLeader ? "majorityLeader" : "admin",
      actorTitle: `${chamberName} Majority Leader`,
      denialReason,
    };
  }

  const denialReason = `Only the Chair of the largest party in the ${chamberName} (or the seated ${profile.executiveTitle}) can amend the ${profile.cosmetic.shortMeasureNoun} during the ${chamberName} vote.`;
  if (!characterId) {
    return {
      authorized: false,
      leaderPartyId: null,
      issuerRole: "chair",
      actorTitle: `${chamberName} Majority Party Leader`,
      denialReason,
    };
  }

  // Compute live seat counts by party in this chamber to identify the single largest party.
  const [chamberSeats, sittingExecutive] = await Promise.all([
    electedOfficialsCollection(db)
      .find(
        {
          ...officialsCountryScope(countryId),
          officeType: chamberOfficeType,
        },
        { projection: { party: 1, seatsHeld: 1, characterId: 1, isNPP: 1 } }
      )
      .toArray(),
    resolveSittingNationalExecutive(db, countryId, preset),
  ]);

  const seatsByParty = new Map<string, number>();
  let viewerSeatedInChamber = false;
  for (const seat of chamberSeats) {
    const count =
      typeof seat.seatsHeld === "number" && seat.seatsHeld > 0
        ? seat.seatsHeld
        : seat.seatsHeld === 0
          ? 0
          : 1;
    if (count > 0 && seat.party && seat.party !== "independent") {
      seatsByParty.set(seat.party, (seatsByParty.get(seat.party) ?? 0) + count);
    }
    if (count > 0 && !seat.isNPP && seat.characterId && seat.characterId.equals(characterId)) {
      viewerSeatedInChamber = true;
    }
  }

  const rankedParties = [...seatsByParty.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    const numA = Number.parseInt(a[0], 10);
    const numB = Number.parseInt(b[0], 10);
    if (!Number.isNaN(numA) && !Number.isNaN(numB) && numA !== numB) return numA - numB;
    return a[0].localeCompare(b[0]);
  });
  const largestPartyId = rankedParties[0]?.[0] ?? null;
  const largestPartyDoc = largestPartyId
    ? await findPartyBySequentialId(db, largestPartyId, countryId)
    : null;
  const isLargestPartyChair = Boolean(
    largestPartyDoc?.chairId && largestPartyDoc.chairId.equals(characterId)
  );
  const isSeatedExecutive = Boolean(
    sittingExecutive && sittingExecutive.characterId.equals(characterId) && viewerSeatedInChamber
  );

  if (!isLargestPartyChair && !isSeatedExecutive && !isAdmin) {
    return {
      authorized: false,
      leaderPartyId: largestPartyId,
      issuerRole: "chair",
      actorTitle: `${chamberName} Majority Party Leader`,
      denialReason,
    };
  }

  if (isSeatedExecutive && fence) {
    const seatFence = await electedOfficialsCollection<Document>(db).updateOne(
      {
        characterId,
        officeType: chamberOfficeType,
        isNPP: { $ne: true },
        ...officialsCountryScope(countryId),
      },
      { $set: { updatedAt: now } }
    );
    if (!seatFence.matchedCount && !isLargestPartyChair && !isAdmin) {
      return {
        authorized: false,
        leaderPartyId: largestPartyId,
        issuerRole: "chair",
        actorTitle: `${chamberName} Majority Party Leader`,
        denialReason,
      };
    }
  }

  const resolvedPartyId = isLargestPartyChair
    ? largestPartyId
    : isSeatedExecutive
      ? (sittingExecutive?.party ?? characterParty ?? largestPartyId)
      : (characterParty ?? largestPartyId);

  return {
    authorized: true,
    leaderPartyId: resolvedPartyId,
    issuerRole: isLargestPartyChair ? "chair" : isSeatedExecutive ? "majorityLeader" : "admin",
    actorTitle: isLargestPartyChair
      ? `${chamberName} Majority Party Chair`
      : isSeatedExecutive
        ? profile.executiveTitle
        : `${chamberName} Majority Party Leader`,
    denialReason,
  };
}

/**
 * Allows the authorized floor leader in the active chamber (US House/Senate Majority
 * Leader, or the single largest party's Chair / seated Head of Government in other
 * nations) to directly amend spending levels on an active national multi-year budget
 * bill during the 24-hour vote without restarting the clock, and immediately triggers
 * a binding FOR-only whip for their party in that chamber (bypassing exhausted whip caps).
 */
export async function amendNationalOmnibusBill(
  db: Db,
  params: {
    character: Character;
    bill: Bill;
    countryId: CountryId;
    isAdmin?: boolean;
    input: AmendOmnibusInput;
  }
): Promise<LegislatureCommandResult> {
  const { character, bill, countryId, isAdmin, input } = params;
  const startTurn = await resolveAppropriationsStartTurn(db);
  if (startTurn === null) {
    return { status: 409, body: { error: "Appropriations are not enabled in this world." } };
  }
  if (!usesNationalOmnibus({ countryId }) || !isNationalOmnibusBill(bill) || !bill.supplyPlan) {
    return {
      status: 400,
      body: {
        error: "Only active national omnibus budget bills can be amended.",
      },
    };
  }
  const now = new Date();
  const gameState = await getGameState(db);
  const currentTurn = gameState?.currentTurn ?? 0;
  const preset = gameState?.preset;
  const { config } = await loadRuntimeCountryOffices(db, countryId, preset);
  const profile = resolveNationalBudgetProfile(countryId, config);
  const layout = {
    lowerChamberKey: profile.originChamberKey,
    upperChamberKey: profile.upperChamberKey,
  };
  const chamber = activeOmnibusAmendmentChamber(bill, layout);
  if (!chamber) {
    const chamberPair = profile.upperChamberShortName
      ? `${profile.originChamberShortName} or ${profile.upperChamberShortName}`
      : profile.originChamberShortName;
    return {
      status: 409,
      body: {
        error: `Spending amendments are only allowed while the ${profile.cosmetic.shortMeasureNoun} is on an active ${chamberPair} floor vote.`,
      },
    };
  }
  const isLowerChamber = chamber === profile.originChamberKey;
  const votingEndsAt = isLowerChamber ? bill.votingEndsAt : bill.otherChamberVotingEndsAt;
  const votingEndsOnTurn = isLowerChamber
    ? bill.votingEndsOnTurn
    : bill.otherChamberVotingEndsOnTurn;
  if (isVotingDeadlinePassed(votingEndsAt, now, votingEndsOnTurn, currentTurn)) {
    return {
      status: 409,
      body: {
        error: `Voting has closed in this chamber; the ${profile.cosmetic.shortMeasureNoun} can no longer be amended here.`,
      },
    };
  }
  const round = bill.pingPongRound ?? 0;
  if (round >= MAX_OMNIBUS_PING_PONG_ROUNDS) {
    return {
      status: 409,
      body: {
        error: `This ${profile.cosmetic.shortMeasureNoun} has reached the maximum ${MAX_OMNIBUS_PING_PONG_ROUNDS} amendment rounds. Chambers must vote up or down on the current text.`,
      },
    };
  }
  const chamberName = chamberDisplayName(profile, chamber);
  if (hasAmendedCurrentChamberRound(bill, layout)) {
    return {
      status: 409,
      body: {
        error: `This ${profile.cosmetic.shortMeasureNoun} has already been amended in the ${chamberName} during the current floor vote.`,
      },
    };
  }

  const chamberOfficeType = getOfficeTypeForChamber(countryId, chamber, preset, config);
  const authority = await checkOmnibusFloorAmendmentAuthority(db, {
    countryId,
    profile,
    chamber,
    chamberOfficeType,
    characterId: character._id,
    characterParty: character.party,
    isAdmin,
    preset,
    fence: true,
    now,
  });
  if (!authority.authorized) {
    return { status: 403, body: { error: authority.denialReason } };
  }

  const fallbackSupplyPrograms = await resolveFallbackNationalSupplyPrograms(db, { countryId });
  const programs = await loadSupplyPrograms(db, { countryId }, currentTurn, fallbackSupplyPrograms);
  const programMap = new Map(programs.map((program) => [program.programId, program]));
  const baseStatement = await loadSupplyStatement(
    db,
    { countryId },
    currentTurn,
    undefined,
    programs,
    fallbackSupplyPrograms
  );
  const nextPeriod = bill.supplyPlan.periodStart > baseStatement.periodStart;
  const statementLineByProgram = new Map(
    baseStatement.lines.flatMap((line) => (line.programId ? [[line.programId, line] as const] : []))
  );

  // Reject any unknown, protected, or duplicate program in the submitted patch before merging.
  const seenSubmitted = new Set<string>();
  for (const submitted of input.lines) {
    const program = programMap.get(submitted.programId);
    if (!program) {
      return { status: 400, body: { error: `Unknown spending program: ${submitted.programId}.` } };
    }
    if (program.protected) {
      return {
        status: 400,
        body: { error: `${program.title} is funded by standing law and cannot be amended.` },
      };
    }
    if (seenSubmitted.has(submitted.programId)) {
      return { status: 400, body: { error: "Each program can appear only once in an amendment." } };
    }
    seenSubmitted.add(submitted.programId);
  }

  const editablePrograms = programs
    .filter((program) => !program.protected)
    .map((program) => {
      const line = statementLineByProgram.get(program.programId);
      const defaultPercent =
        (nextPeriod ? line?.nextPeriodPercent : line?.currentPeriodPercent) ?? 100;
      return { programId: program.programId, title: program.title, defaultPercent };
    });

  const existingByProgram = new Map(
    bill.supplyPlan.lines.map((line) => [line.programId, line.percent])
  );
  const submittedByProgram = new Map(input.lines.map((line) => [line.programId, line.percent]));
  const mergedLines: FiledSupplyPlan["lines"] = [];
  for (const program of editablePrograms) {
    const percent = submittedByProgram.has(program.programId)
      ? submittedByProgram.get(program.programId)!
      : existingByProgram.has(program.programId)
        ? existingByProgram.get(program.programId)!
        : program.defaultPercent;
    if (percent !== program.defaultPercent) {
      mergedLines.push({
        programId: program.programId,
        percent,
        title: program.title,
      });
    }
  }

  const previousEscalation = normalizeSupplyEscalation(bill.supplyPlan.escalation);
  const newEscalation = normalizeSupplyEscalation(input.escalation ?? bill.supplyPlan.escalation);
  const nextTaxChanges = input.taxChanges ?? bill.supplyPlan.taxChanges;
  const nextCancelled = input.cancelledPrograms ?? bill.supplyPlan.cancelledPrograms;
  const nextStarted = input.startedPrograms ?? bill.supplyPlan.startedPrograms;
  const nextSubsidies = input.subsidyChanges ?? bill.supplyPlan.subsidyChanges;
  const durationYears = bill.supplyPlan.durationYears ?? profile.durationYears;
  const nextPlan: FiledSupplyPlan = {
    kind: "omnibus",
    periodStart: bill.supplyPlan.periodStart,
    durationYears,
    escalation: newEscalation,
    lines: mergedLines,
    ...(nextTaxChanges?.length ? { taxChanges: nextTaxChanges } : {}),
    ...(nextCancelled?.length ? { cancelledPrograms: nextCancelled } : {}),
    ...(nextStarted?.length ? { startedPrograms: nextStarted } : {}),
    ...(nextSubsidies?.length ? { subsidyChanges: nextSubsidies } : {}),
  };

  const fiscalStart = getFiscalCalendarConfig(countryId).startTurnInYear;
  const planError = validateSupplyPlan(
    nextPlan,
    currentTurn,
    startTurn,
    fiscalStart,
    programs,
    durationYears
  );
  if (planError) {
    return { status: 400, body: { error: planError } };
  }

  if (nextTaxChanges?.length) {
    const universalActive = await resolveUniversalTaxesEnabled(db);
    if (!universalActive) {
      const blocked = nextTaxChanges.find(
        (change) =>
          isUniversalTaxKey(change.taxType) &&
          change.taxType !== "exciseDuty" &&
          change.taxType !== "stampDuty"
      );
      if (blocked) {
        return {
          status: 409,
          body: {
            error:
              "Universal tax suite changes cannot be amended while the universal tax suite gate is off.",
          },
        };
      }
    }
  }

  const diff = diffOmnibusSupplyPlans(
    { lines: bill.supplyPlan.lines, escalation: previousEscalation },
    { lines: nextPlan.lines, escalation: newEscalation },
    editablePrograms
  );
  const reconciliationChanged =
    JSON.stringify(bill.supplyPlan.taxChanges ?? []) !== JSON.stringify(nextTaxChanges ?? []) ||
    JSON.stringify(bill.supplyPlan.cancelledPrograms ?? []) !==
      JSON.stringify(nextCancelled ?? []) ||
    JSON.stringify(bill.supplyPlan.startedPrograms ?? []) !== JSON.stringify(nextStarted ?? []) ||
    JSON.stringify(bill.supplyPlan.subsidyChanges ?? []) !== JSON.stringify(nextSubsidies ?? []);
  if (!diff.hasChanges && !reconciliationChanged) {
    return {
      status: 400,
      body: {
        error:
          "Adjust at least one program funding rate, tax lever, subsidy, or auto-increase option to amend this bill.",
      },
    };
  }

  const projectedStatement = projectSupplyStatement(baseStatement, nextPlan);
  const prevRevision = bill.amendmentRevision ?? 0;
  const nextRevision = prevRevision + 1;
  const leaderPartyId = authority.leaderPartyId ?? character.party ?? "";
  const trimmedNote = input.note?.trim();

  const amendmentRecord: OmnibusAmendmentRecord = {
    revision: nextRevision,
    chamber,
    round,
    amendedByCharacterId: character._id.toString(),
    amendedByName: character.name,
    amendedByParty: leaderPartyId,
    amendedAt: now.toISOString(),
    amendedOnTurn: currentTurn,
    ...(trimmedNote ? { note: trimmedNote } : {}),
    changedLines: diff.changedLines,
    previousEscalation,
    newEscalation,
  };

  const revisionGuard =
    prevRevision === 0
      ? { $or: [{ amendmentRevision: 0 }, { amendmentRevision: { $exists: false } }] }
      : { amendmentRevision: prevRevision };
  const updated = await billsCollection(db).findOneAndUpdate(
    {
      _id: bill._id,
      status: bill.status,
      currentChamber: chamber,
      ...revisionGuard,
    },
    {
      $set: {
        supplyPlan: nextPlan,
        supplyStatement: projectedStatement,
        amendmentRevision: nextRevision,
        updatedAt: now,
      },
      $push: { supplyAmendments: amendmentRecord },
    },
    { returnDocument: "after" }
  );
  if (!updated) {
    return {
      status: 409,
      body: {
        error: `This ${profile.cosmetic.shortMeasureNoun} changed state before your amendment could be applied. Refresh and retry.`,
      },
    };
  }
  if (updated.budgetFiscalYear != null) {
    await syncAnnualBudgetLimitsForAmendedOmnibusBill(db, {
      countryId,
      billId: updated._id,
      fiscalYear: updated.budgetFiscalYear,
      supplyPlan: nextPlan,
    });
  }

  // Binding quid-pro-quo: immediately fire a FOR-only whip for the Leader's party
  // in this chamber (NPP hard whip + player soft whip notice), bypassing exhausted limits.
  let whipSummary: OmnibusAmendmentWhipSummary | undefined;
  let partyPlayerIdsToNotify: ObjectId[] = [];
  const party = leaderPartyId ? await findPartyBySequentialId(db, leaderPartyId, countryId) : null;
  if (party) {
    const partyIdStr = String(party.sequentialId);
    const whipWindowStart = getBillWhipWindowStart(updated);
    const existingWhips = await billWhipsCollection(db)
      .find({
        targetType: "bill",
        targetId: bill._id,
        chamber,
        partyId: partyIdStr,
        issuedBy: "nationalParty",
        ...(whipWindowStart ? { createdAt: { $gte: whipWindowStart } } : {}),
      })
      .project({ audience: 1 })
      .toArray();
    const existingNppCount = existingWhips.filter((w) => w.audience !== "character").length;
    const existingPlayerCount = existingWhips.filter((w) => w.audience === "character").length;

    let fellInLine = 0;
    let ignored = 0;
    let nppWhipAttemptNumber: number | null = null;

    const nppControl = await getPartyNppControlStatus({
      db,
      countryId,
      party,
      actor: character,
      isAdmin,
    });
    if (nppControl.ok) {
      nppWhipAttemptNumber = existingNppCount + 1;
      const nppWhipDoc: Omit<BillWhip, "_id"> = {
        targetType: "bill",
        targetId: bill._id,
        chamber,
        direction: "for",
        mode: "hard",
        issuedBy: "nationalParty",
        countryId,
        partyId: partyIdStr,
        issuedByCharacterId: character._id,
        issuedByRole: authority.issuerRole,
        audience: "npp",
        attemptNumber: nppWhipAttemptNumber,
        amendmentRevision: nextRevision,
        createdAt: now,
        updatedAt: now,
      };
      await billWhipsCollection(db).insertOne(nppWhipDoc as BillWhip);

      const nppOfficials = await electedOfficialsCollection(db)
        .find({
          isNPP: true,
          ...officialsCountryScope(countryId),
          party: partyIdStr,
          officeType: chamberOfficeType,
        })
        .toArray();
      const nppIds = nppOfficials.map((o) => o.nppId).filter((id): id is ObjectId => !!id);
      const npps =
        nppIds.length > 0
          ? await nppsCollection(db)
              .find(
                { _id: { $in: nppIds } },
                // full-read(npps): applyWhipVotesToBill evaluates cross-pressure ideology and compliance.
                {}
              )
              .toArray()
          : [];
      const nppMap = new Map(npps.map((n) => [n._id.toString(), n]));
      const states = [
        ...new Set(
          npps.map((n) => n.homeState).filter((state): state is string => typeof state === "string")
        ),
      ];
      const stateDemographicsArr =
        states.length > 0
          ? await stateDemographicsCollection(db)
              .find({ _id: { $in: states } })
              .toArray()
          : [];
      const stateDemographicsByState = new Map(stateDemographicsArr.map((s) => [s._id, s]));
      const whipBonus = statecraftWhipBonus(character.stats?.statecraft);
      const applied = await applyWhipVotesToBill(
        db,
        updated,
        "for",
        nppOfficials,
        nppMap,
        {
          legislationType: null,
          stateDemographicsByState,
          currentTurn,
        },
        "hard",
        whipBonus
      );
      fellInLine = applied.fellInLine;
      ignored = applied.ignored;
      if (character.stats) {
        await charactersCollection(db).updateOne(
          { _id: character._id },
          { $inc: { "statXp.statecraft": USE_GROWTH_INCREMENT } }
        );
      }
    }

    const playerWhipDoc: Omit<BillWhip, "_id"> = {
      targetType: "bill",
      targetId: bill._id,
      chamber,
      direction: "for",
      mode: "soft",
      issuedBy: "nationalParty",
      countryId,
      partyId: partyIdStr,
      issuedByCharacterId: character._id,
      issuedByRole: authority.issuerRole,
      audience: "character",
      attemptNumber: existingPlayerCount + 1,
      amendmentRevision: nextRevision,
      createdAt: now,
      updatedAt: now,
    };
    await billWhipsCollection(db).insertOne(playerWhipDoc as BillWhip);

    partyPlayerIdsToNotify = await getEligibleCharactersForWhip(db, countryId, partyIdStr, chamber);
    whipSummary = {
      partyId: partyIdStr,
      partyName: party.name,
      fellInLine,
      ignored,
      notifiedPlayers: partyPlayerIdsToNotify.length,
      nppWhipAttemptNumber,
    };
    await billsCollection(db).updateOne(
      { _id: bill._id, "supplyAmendments.revision": nextRevision },
      { $set: { "supplyAmendments.$.whipSummary": whipSummary } }
    );
  }

  const changeCount = diff.changedLines.length;
  const changeSummary =
    changeCount > 0 && diff.escalationChanged
      ? `adjusted ${changeCount} ${changeCount === 1 ? "program" : "programs"} and updated annual auto-increase terms`
      : changeCount > 0
        ? `adjusted ${changeCount} ${changeCount === 1 ? "program" : "programs"}`
        : diff.escalationChanged
          ? "updated annual auto-increase terms"
          : "updated fiscal package provisions";

  await afterCommit(db, async () => {
    const outerDb = unboundDb(db);
    recordAudit({
      source: "api",
      action: "bill.omnibus_amend",
      category: "governance",
      actor: {
        kind: "player",
        userId: undefined,
        characterId: character._id,
        name: character.name,
      },
      subject: { type: "bill", id: bill._id.toString(), name: bill.title },
      refs: { billId: bill._id },
      outcome: "ok",
      meta: {
        countryId,
        chamber,
        round,
        revision: nextRevision,
        changedPrograms: changeCount,
        escalationChanged: diff.escalationChanged,
        whipSummary,
      },
    });

    const partyPlayerIdSet = new Set(partyPlayerIdsToNotify.map((id) => id.toString()));
    const [partyChars, chamberOfficials, executive] = await Promise.all([
      partyPlayerIdsToNotify.length > 0
        ? charactersCollection(outerDb)
            .find({ _id: { $in: partyPlayerIdsToNotify } }, { projection: { _id: 1, userId: 1 } })
            .toArray()
        : [],
      electedOfficialsCollection(outerDb)
        .find(
          {
            officeType: chamberOfficeType,
            isNPP: { $ne: true },
            characterId: { $ne: null },
            ...officialsCountryScope(countryId),
          },
          { projection: { characterId: 1 } }
        )
        .toArray(),
      resolveSittingNationalExecutive(outerDb, countryId, preset),
    ]);

    const notifications: Parameters<typeof createNotifications>[0] = [];
    for (const member of partyChars) {
      if (!member.userId) continue;
      notifications.push({
        userId: member.userId,
        type: "party_whip_issued",
        title: `${authority.actorTitle} amended ${profile.cosmetic.shortMeasureNoun} and whipped FOR`,
        message: `${character.name} ${changeSummary} on "${bill.title}" (Revision ${nextRevision}) and whipped the party FOR passage. Voting continues on the existing 24-hour clock.`,
        metadata: {
          recipientCharacterId: member._id.toString(),
          targetType: "bill",
          targetId: bill._id.toString(),
          direction: "for",
          mode: "soft",
        },
      });
    }

    const otherCharIds = [
      ...new Set(
        chamberOfficials
          .map((o) => o.characterId?.toString())
          .filter(
            (id): id is string =>
              Boolean(id) && id !== character._id.toString() && !partyPlayerIdSet.has(id!)
          )
      ),
    ];
    if (
      executive?.characterId &&
      !executive.characterId.equals(character._id) &&
      !partyPlayerIdSet.has(executive.characterId.toString()) &&
      !otherCharIds.includes(executive.characterId.toString())
    ) {
      otherCharIds.push(executive.characterId.toString());
    }
    if (otherCharIds.length > 0) {
      const otherChars = await charactersCollection(outerDb)
        .find(
          { _id: { $in: otherCharIds.map((id) => new ObjectId(id)) } },
          { projection: { _id: 1, userId: 1 } }
        )
        .toArray();
      for (const member of otherChars) {
        if (!member.userId) continue;
        notifications.push({
          userId: member.userId,
          type: "bill_vote_open",
          title: `${profile.cosmetic.workbenchTitle} amended in the ${chamberName}`,
          message: `${authority.actorTitle} ${character.name} ${changeSummary} on "${bill.title}" (Revision ${nextRevision}). Existing votes remain active and can be updated before the current voting clock closes.`,
          metadata: {
            recipientCharacterId: member._id.toString(),
            billId: bill._id.toString(),
            chamber,
            amendmentRevision: nextRevision,
          },
        });
      }
    }
    if (notifications.length > 0) {
      await createNotifications(notifications);
    }
  });

  const whipNote = whipSummary
    ? ` Party whipped FOR (${whipSummary.fellInLine} NPPs fell in line, ${whipSummary.ignored} resisted, ${whipSummary.notifiedPlayers} players notified).`
    : "";
  return {
    status: 200,
    body: {
      success: true,
      revision: nextRevision,
      changedPrograms: changeCount,
      whipSummary,
      message: `Budget amended (Revision ${nextRevision}, ${changeSummary}) without restarting the 24-hour clock.${whipNote}`,
    },
  };
}

export const amendUsOmnibusBill = amendNationalOmnibusBill;
