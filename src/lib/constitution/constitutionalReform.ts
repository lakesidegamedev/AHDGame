/**
 * Enactment of the `constitutional_reform` bill provision across multiple forms
 * of government. Updates runtime `CountryState.governmentType`, delegates
 * one-party-state exits through `triggerSystemConversion`, records constitutional
 * reform history, and schedules a transition election under the new charter.
 */
import type { Db } from "mongodb";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getCountryState, updateCountryState } from "@/lib/countryState";
import { triggerSystemConversion } from "@/lib/onePartyState/systemConversion";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { createSystemNewsPost } from "@/lib/news";
import { logger } from "@/lib/observability/logger";
import type { ConstitutionalReformProvision } from "@/lib/db/types/legislation";
import { CONSTITUTIONAL_REFORM_LABELS } from "./constitutionalReformRules";

const TRANSITION_ELECTION_DELAY_TURNS = 12;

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

  if (previousSystem === "onePartyState") {
    await triggerSystemConversion(db, countryId, currentTurn, {
      targetSystem: provision.targetGovernmentType,
      legacyReservation: 0,
      path: "voluntary",
      electionAtTurn,
    });
  } else {
    await updateCountryState(db, countryId, {
      governmentType: provision.targetGovernmentType,
      hasLeaderConfidenceModel: false,
      pendingPostConversionElection: {
        atTurn: electionAtTurn,
        legacyReservation: 0,
        formerRulingPartyId: null,
        path: "voluntary",
      },
    });

    await recordCountryEvent(db, {
      countryId,
      turn: currentTurn,
      eventType: "regime_escalation",
      title: `${countryName} adopts a ${targetLabel} via legislative constitutional reform`,
      details: {
        subtype: "constitutional_reform",
        fromSystem: previousSystem,
        targetSystem: provision.targetGovernmentType,
        electionAtTurn,
        ...(billId ? { billId } : {}),
      },
    }).catch((err) =>
      logger.error("constitutionalReform", "History write failed", err, { countryId })
    );
  }

  await createSystemNewsPost(
    `${countryName} enacted a constitutional reform transitioning to a ${targetLabel}, scheduling transition elections in ${TRANSITION_ELECTION_DELAY_TURNS} turns.`,
    "legislation"
  ).catch((err) => logger.error("constitutionalReform", "News post failed", err, { countryId }));
}
