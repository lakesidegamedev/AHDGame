/**
 * Enactment of the `constitutional_reform` bill provision across multiple forms
 * of government. Updates runtime `CountryState.governmentType`, delegates
 * one-party-state exits through `triggerSystemConversion`, records constitutional
 * reform history, and schedules a transition election under the new charter.
 */
import type { Db } from "mongodb";
import { getCountryConfig, type CountryId, type GovernmentType } from "@/lib/constants/countries";
import { getCountryState, getCountryStateCollection, updateCountryState } from "@/lib/countryState";
import { invalidateCachedCountryState } from "@/lib/countryState/cache";
import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { triggerSystemConversion } from "@/lib/onePartyState/systemConversion";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { createSystemNewsPost } from "@/lib/news";
import { logger } from "@/lib/observability/logger";
import { governmentSystemLabel } from "@/lib/military/peaceTerm";
import type { ConstitutionalReformProvision } from "@/lib/db/types/legislation";
import { settleHeadOfState } from "./headOfState";
import { openMonarchyTransition } from "./rules/monarchyTransition";
import {
  CONSTITUTIONAL_REFORM_LABELS,
  isMonarchySystem,
  isRepublicanSystem,
} from "./constitutionalReformRules";

const TRANSITION_ELECTION_DELAY_TURNS = 12;

function reformGovernmentTypeLabel(target: GovernmentType): string {
  switch (target) {
    case "parliamentaryRepublic":
      return "Parliamentary Republic";
    case "parliamentaryMonarchy":
      return "Parliamentary Monarchy";
    case "presidential":
      return "Presidential Republic";
    default:
      return governmentSystemLabel(target);
  }
}

export async function applyConstitutionalReformProvision(
  db: Db,
  provision: ConstitutionalReformProvision,
  countryId: CountryId,
  currentTurn: number,
  billId?: string
): Promise<void> {
  const countryName = getCountryConfig(countryId)?.name ?? countryId;
  const targetLabel = CONSTITUTIONAL_REFORM_LABELS[provision.targetGovernmentType];
  const state = await getCountryState(db, countryId);

  if (state.governmentType === provision.targetGovernmentType) {
    await createSystemNewsPost(
      `${countryName} reaffirmed its constitutional framework as a ${targetLabel}.`,
      "legislation"
    ).catch((err) => logger.error("constitutionalReform", "News post failed", err, { countryId }));
    return;
  }

  const previousSystem = state.governmentType;
  const electionAtTurn = currentTurn + TRANSITION_ELECTION_DELAY_TURNS;
  const targetIsMonarchy = isMonarchySystem(provision.targetGovernmentType);
  const abolishedMonarchy =
    isMonarchySystem(previousSystem) && isRepublicanSystem(provision.targetGovernmentType);
  const headOfStateMode = targetIsMonarchy ? "monarchical" : "republican";
  const monarchyAbolished = targetIsMonarchy
    ? false
    : abolishedMonarchy
      ? true
      : state.monarchyAbolished === true;

  const restoredMonarchy = targetIsMonarchy && !isMonarchySystem(previousSystem);
  const monarchyTransition =
    abolishedMonarchy || restoredMonarchy
      ? openMonarchyTransition(
          abolishedMonarchy ? "abolished" : "restored",
          state.socialAxisPosition ?? getCountryConfig(countryId)?.socialAxisBaseline ?? 0,
          currentTurn
        )
      : undefined;
  const ceremonialHeadOfState = await settleHeadOfState(db, {
    countryId,
    target: provision.targetGovernmentType,
    currentTurn,
    electionAtTurn,
  });
  const settlement = {
    monarchyAbolished,
    headOfStateMode,
    ceremonialHeadOfState,
    ...(monarchyTransition ? { monarchyTransition } : {}),
  } as const;

  if (previousSystem === "onePartyState") {
    await triggerSystemConversion(db, countryId, currentTurn, {
      targetSystem: provision.targetGovernmentType,
      legacyReservation: 0,
      path: "voluntary",
      electionAtTurn,
    });
    await updateCountryState(db, countryId, settlement);
  } else {
    const labelOverride = reformGovernmentTypeLabel(provision.targetGovernmentType);
    await updateCountryState(db, countryId, {
      governmentType: provision.targetGovernmentType,
      ...settlement,
      hasLeaderConfidenceModel: false,
      pendingPostConversionElection: {
        atTurn: electionAtTurn,
        legacyReservation: 0,
        formerRulingPartyId: null,
        path: "voluntary",
      },
    });
    await getCountryStateCollection(db).updateOne(
      { _id: countryId },
      { $set: { governmentTypeLabelOverride: labelOverride, updatedAt: new Date() } }
    );
    invalidateCachedCountryState(db, countryId);
    await afterCommit(db, () => invalidateCachedCountryState(unboundDb(db), countryId));

    await recordCountryEvent(db, {
      countryId,
      turn: currentTurn,
      eventType: "regime_escalation",
      title: abolishedMonarchy
        ? `${countryName} abolishes its monarchy and adopts a ${targetLabel}`
        : `${countryName} adopts a ${targetLabel} via legislative constitutional reform`,
      details: {
        subtype: "constitutional_reform",
        fromSystem: previousSystem,
        targetSystem: provision.targetGovernmentType,
        monarchyAbolished,
        headOfStateMode,
        electionAtTurn,
        ...(billId ? { billId } : {}),
      },
    }).catch((err) =>
      logger.error("constitutionalReform", "History write failed", err, { countryId })
    );
  }

  const successor = ceremonialHeadOfState
    ? ` ${ceremonialHeadOfState.name} becomes its first president.`
    : targetIsMonarchy
      ? ""
      : " A presidential election follows.";
  const newsCopy = abolishedMonarchy
    ? `${countryName} abolished its monarchy and enacted a ${targetLabel}, scheduling transition elections in ${TRANSITION_ELECTION_DELAY_TURNS} turns.${successor}`
    : `${countryName} enacted a constitutional reform transitioning to a ${targetLabel}, scheduling transition elections in ${TRANSITION_ELECTION_DELAY_TURNS} turns.`;
  await createSystemNewsPost(newsCopy, "legislation").catch((err) =>
    logger.error("constitutionalReform", "News post failed", err, { countryId })
  );
}
