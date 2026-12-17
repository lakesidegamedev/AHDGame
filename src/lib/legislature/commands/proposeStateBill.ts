import type { SupplyPlan } from "@/lib/appropriations/rules";
import { validateSupplyBillFiling } from "./validateSupplyBillFiling";
import { insertOpenStateBill } from "@/lib/legislature/commands/insertOpenBill";
import { withAtomicStatusResult } from "@/lib/api/withAtomicStatusResult";
/**
 * Regional bills use seated human or chair-directed party NPP sponsors.
 * proposeStateBill validates provisions and charges the appropriate payer.
 */
import { resolvePartyNppProposalAccess } from "../queries/partyNppProposalAccess";
import { northernIrelandAssemblyAllows } from "@/lib/countries/uk/northernIreland/service";
import type { Db } from "mongodb";
import {
  getCountryConfig,
  getSubNationalLegislatureKey,
  type CountryId,
} from "@/lib/constants/countries";
import type { AuthUserWithCharacter } from "@/lib/auth";
import { STATE_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import type { StateBill } from "@/lib/db/types/stateBill";
import { isBannedParty } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";

import {
  BILL_PROPOSE_ACTION_COST,
  STATE_PARTY_NPP_BILL_BASE_PS_COST,
  getProvisionCostTotal,
} from "@shared/constants/legislation";
import { spendPoliticalStrength } from "@/lib/parties/commands/spendPoliticalStrength";
import type { LegislatureCommandResult } from "@/lib/legislature/commands/types";
import { getGameState } from "@/lib/gameState";
import { snapshotPolicyProvisionsInPlace } from "@/lib/legislature/provisionEnrichment/snapshot";
import { validateStateBillProvisions } from "@/lib/legislature/commands/validateStateBillProvisions";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { STATE_BILL_VOTING_TURNS } from "@/lib/legislature/billVotingWindow";
import { MS_PER_TURN } from "@/lib/constants/turnTime";

export interface ProposeStateBillInput {
  supplyPlan?: SupplyPlan;
  title: string;
  summary: string;
  category?: string;
  legislationTypeId?: string;
  effectDirection?: number;
  provisions?: unknown[];
  adminOverride?: boolean;
  proposeViaPartyNpp?: boolean;
  expectStatePartyStrength?: boolean;
}

export async function proposeStateBill(
  db: Db,
  countryId: CountryId,
  stateId: string,
  user: AuthUserWithCharacter,
  input: ProposeStateBillInput
): Promise<LegislatureCommandResult> {
  return withAtomicStatusResult(db, (db) =>
    proposeStateBillInTransaction(db, countryId, stateId, user, input)
  );
}

async function proposeStateBillInTransaction(
  db: Db,
  countryId: CountryId,
  stateId: string,
  user: AuthUserWithCharacter,
  input: ProposeStateBillInput
): Promise<LegislatureCommandResult> {
  stateId = stateId.toUpperCase();
  if (!(await northernIrelandAssemblyAllows(db, countryId, stateId))) {
    return {
      status: 403,
      body: {
        error:
          "Northern Ireland's devolved institutions are suspended pending a ratified settlement.",
      },
    };
  }
  const now = new Date();
  const postCountryConfig = getCountryConfig(countryId);
  const {
    title,
    summary,
    category,
    legislationTypeId,
    effectDirection,
    provisions,
    adminOverride,
    proposeViaPartyNpp,
    expectStatePartyStrength,
  } = input;

  const character = user.character;
  if (!character) {
    return { status: 400, body: { error: "No character found" } };
  }

  if (input.category === "appropriations" && adminOverride) {
    return { status: 403, body: { error: "An appropriations bill requires a seated sponsor." } };
  }

  if (proposeViaPartyNpp && adminOverride) {
    return { status: 400, body: { error: "Party NPP proposals cannot use admin override." } };
  }
  const partyAccess = proposeViaPartyNpp
    ? await resolvePartyNppProposalAccess(db, countryId, stateId, character)
    : null;
  if (partyAccess && !partyAccess.authorized) {
    return {
      status: 403,
      body: {
        error:
          "Only your party's national chair or this region's state chair may direct a party legislator.",
      },
    };
  }
  if (partyAccess && !partyAccess.npp) {
    return {
      status: 409,
      body: { error: "No eligible party legislator is available in this region." },
    };
  }
  const partyNpp = partyAccess?.npp;

  // One-party-state guard: banned parties cannot propose bills.
  // Reads runtime governmentType so post-Stage-4 conversion immediately
  // lifts the banned-party restriction.
  const runtimeState = await getCountryState(db, countryId);
  if (runtimeState.governmentType === "onePartyState" && character.party) {
    const sponsorParty = await politicalPartiesCollection(db).findOne({
      sequentialId: parseInt(character.party, 10),
      countryId,
    });
    // RUNTIME shape, not `postCountryConfig` — see the note in `nationalBillActions`.
    if (isBannedParty({ governmentType: runtimeState.governmentType }, sponsorParty)) {
      return {
        status: 403,
        body: { error: "Banned parties cannot propose legislation." },
      };
    }
  }

  if (!adminOverride || !user.isAdmin) {
    const existingActiveBill = await stateBillsCollection(db).findOne({
      $or: [{ sponsorId: character._id }, { proposalPayerId: character._id }],
      stateId,
      status: { $nin: STATE_TERMINAL_STATUSES },
    });
    if (existingActiveBill) {
      return {
        status: 403,
        body: {
          error:
            "You already have a bill in progress in this legislature. Wait for it to resolve before proposing another.",
        },
      };
    }
  }

  if (adminOverride) {
    if (!user.isAdmin) {
      return { status: 403, body: { error: "Admin access required" } };
    }
  } else if (!partyNpp) {
    const subNationalOffice = getSubNationalLegislatureKey(countryId);
    const official = await electedOfficialsCollection(db).findOne({
      officeType: subNationalOffice,
      state: stateId,
      characterId: character._id,
      countryId,
    });
    if (!official) {
      return {
        status: 403,
        body: {
          error: `You must hold ${postCountryConfig.subNationalChamber?.name ?? "State Senate"} seats in this region to propose bills`,
        },
      };
    }
  }

  const votingEndsAt = new Date(now.getTime() + STATE_BILL_VOTING_TURNS * MS_PER_TURN);
  const gameStateForTurn = await getGameState(db);
  const votingEndsOnTurn = (gameStateForTurn?.currentTurn ?? 0) + STATE_BILL_VOTING_TURNS;
  const supply = await validateSupplyBillFiling(
    db,
    { countryId, stateId },
    gameStateForTurn?.currentTurn ?? 0,
    input
  );
  if (!supply.ok) return supply.response;

  const validation = await validateStateBillProvisions(db, {
    countryId,
    stateId,
    gameState: gameStateForTurn,
    category,
    provisions,
  });
  if (!validation.ok) {
    return { status: validation.status, body: { error: validation.error } };
  }
  const { provisions: sanitizedProvisions, influenceProvisionCount } = validation;

  const npiCost = getProvisionCostTotal(influenceProvisionCount);
  const actionCost = BILL_PROPOSE_ACTION_COST;
  const paysPartyStrength = !!partyNpp && partyAccess?.stateChair === true;
  if (partyNpp && (expectStatePartyStrength ?? false) !== paysPartyStrength) {
    return {
      status: 409,
      body: { error: "Your party chair role changed. Refresh before proposing this bill." },
    };
  }
  const currentNational = character.nationalInfluence ?? 0;
  let proposalPartyStrength: StateBill["proposalPartyStrength"];

  // Freeze the proposed and current option labels. Without this the bill detail
  // page re-reads the live law on every render, so once the bill enacts the
  // current-law box shows the bill's own outcome and the bill looks like it
  // re-passed the law already in force.
  //
  // Placed after every validation gate, so a proposal about to be rejected does
  // not pay for the catalog and policy lookups, and BEFORE the action/influence
  // charge, so a failure here cannot leave the sponsor billed for a bill that was
  // never inserted.
  //
  // It must still run AFTER stampTaxSliderProvisions: a slider provision carries
  // a synthetic "rate:" option id that resolves to no seeded option, so the
  // snapshot pass leaves its already-stamped labels alone.
  if (sanitizedProvisions && sanitizedProvisions.length > 0) {
    await snapshotPolicyProvisionsInPlace(db, sanitizedProvisions, {
      scope: "region",
      countryId,
      regionId: stateId,
    });
  }

  if (!(adminOverride && user.isAdmin)) {
    const currentActions = character.actions ?? 0;
    if (!paysPartyStrength && currentActions < actionCost) {
      return {
        status: 400,
        body: {
          error: `Proposing a bill costs ${actionCost} action points (you have ${currentActions}).`,
        },
      };
    }
    if (npiCost > 0 && currentNational < npiCost) {
      return {
        status: 400,
        body: {
          error: `This bill costs ${npiCost} national political influence (you have ${currentNational.toFixed(0)}).`,
        },
      };
    }
    if (paysPartyStrength) {
      const spend = await spendPoliticalStrength(
        {
          countryId,
          partyId: character.party!,
          scope: "state",
          stateId,
          stateChairId: character._id,
          baseCost: STATE_PARTY_NPP_BILL_BASE_PS_COST,
          action: "propose-state-bill-npp",
          now,
          turn: gameStateForTurn?.currentTurn ?? 0,
        },
        db
      );
      if (!spend.ok) {
        return {
          status: 409,
          body: {
            error: `State party Political Strength or chair changed. This action costs ${spend.effectiveCost} PS; the party has ${spend.currentPoliticalStrength}.`,
          },
        };
      }
      if (typeof spend.statePartyOrgId !== "string" || !spend.statePartyOrgId)
        throw new Error("State party strength debit lacks its payer identity");
      proposalPartyStrength = {
        statePartyOrgId: spend.statePartyOrgId,
        countryId,
        stateId,
        partyId: character.party!,
        amount: spend.effectiveCost,
      };
    }
    {
      const spendResult = await charactersCollection(db).updateOne(
        {
          _id: character._id,
          ...(!paysPartyStrength ? { actions: { $gte: actionCost } } : {}),
          ...(npiCost > 0 ? { nationalInfluence: { $gte: npiCost } } : {}),
        },
        {
          $set: {
            updatedAt: now,
          },
          $inc: {
            ...(paysPartyStrength ? { stateBillProposalRevision: 1 } : {}),
            ...(!paysPartyStrength ? { actions: -actionCost } : {}),
            ...(npiCost > 0 ? { nationalInfluence: -npiCost } : {}),
          },
        }
      );
      if (spendResult.modifiedCount === 0) {
        return {
          status: 409,
          body: { error: "Your actions or national influence changed. Please try again." },
        };
      }
    }
  }

  const bill: Omit<StateBill, "_id"> = {
    stateId,
    countryId,
    title: title.trim(),
    summary: summary.trim(),
    ...(category ? { category } : {}),
    sponsorId: partyNpp ? null : character._id,
    sponsorName: partyNpp?.name ?? character.name,
    ...(partyNpp
      ? {
          sponsorNppId: partyNpp._id,
          nppId: partyNpp._id,
          isNPP: true,
          proposalPayerId: character._id,
        }
      : {}),
    sponsorParty: character.party,
    ...(adminOverride && user.isAdmin ? { adminProposed: true } : {}),
    status: "active",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    legislationTypeId,
    effectDirection,
    provisions: sanitizedProvisions,
    ...supply.filing,
    ...(npiCost > 0 ? { proposalNpiCost: npiCost } : {}),
    ...(proposalPartyStrength ? { proposalPartyStrength } : {}),
    ...(!(adminOverride && user.isAdmin)
      ? { proposalActionCost: paysPartyStrength ? 0 : actionCost }
      : {}),
    proposedAt: now,
    votingStartedAt: now,
    votingEndsAt,
    votingEndsOnTurn,
    createdAt: now,
    updatedAt: now,
  };

  let result;
  try {
    result = await insertOpenStateBill(db, bill);
  } catch (error) {
    if (partyNpp && (error as { code?: number }).code === 11000) {
      return {
        status: 409,
        body: {
          error:
            "This party legislator already has a bill in progress. Please refresh and try again.",
        },
      };
    }
    throw error;
  }

  let budget: {
    totalBudget: number;
    enactedBillCosts: number;
    surplus: number;
    isOverBudget: boolean;
    turnsOverBudget: number;
  } | null = null;
  if (postCountryConfig.subNationalChamber?.regionalModel) {
    const budgetDoc = await regionalBudgetsCollection(db).findOne({ _id: stateId });
    if (budgetDoc) {
      budget = {
        totalBudget: budgetDoc.totalBudget,
        enactedBillCosts: budgetDoc.enactedBillCosts,
        surplus: budgetDoc.surplus,
        isOverBudget: budgetDoc.isOverBudget,
        turnsOverBudget: budgetDoc.turnsOverBudget,
      };
    }
  }

  return {
    status: 200,
    body: {
      success: true,
      billId: result.insertedId.toString(),
      budget,
    },
  };
}
