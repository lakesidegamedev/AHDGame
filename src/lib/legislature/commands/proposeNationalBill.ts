import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import type { SupplyPlan } from "@/lib/appropriations/rules";
import { resolveNationalOmnibusAuthority } from "@/lib/appropriations/delegation";
import {
  nationalOmnibusBillTitle,
  resolveNationalBudgetProfile,
  usesNationalOmnibus,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import { validateSupplyBillFiling } from "./validateSupplyBillFiling";
import { registerAnnualBudgetForOmnibusBill } from "@/lib/budget/nationalAnnualBudget";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { notifyChambersVoteOpen } from "@/lib/turn/billLifecycle/lifecycleHelpers";
import { insertOpenBill } from "@/lib/legislature/commands/insertOpenBill";
import { afterCommit } from "@/lib/db/sessionDb";
import { withAtomicStatusResult } from "@/lib/api/withAtomicStatusResult";
/**
 * Seated deputies propose bills in their active national legislature.
 * proposeNationalBill resolves current offices, preserves proposal costs and rejects a dissolved chamber.
 */
import { resolveNationalPartyNppAccess } from "../queries/nationalPartyNppAccess";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { ObjectId, type Db } from "mongodb";
import type { AuthUser } from "@/lib/auth";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { OPERATING_SECTOR_TYPES, type OperatingSectorType } from "@/lib/constants/corporations";
import {
  checkDuplicateProvisions,
  checkDuplicateResetLawFamilies,
  checkDuplicateTariffProvisions,
  checkCurrentPolicyLevel,
  NATIONAL_TERMINAL_STATUSES,
} from "@/lib/congress/billProposalLimits";
import { snapshotBillPolicyProvisions, validateBillProvisions } from "@/lib/congress/billProposal";
import {
  getBillProposalAutoFailWarning,
  getBillProposalAutoFailWarningError,
  type BillProposalOriginChamber,
} from "@/lib/legislature/billAutoFailWarning";
import { buildActiveNationalBillFilter } from "@/lib/legislature/nationalBillScope";
import type { Bill, BillChamber, BillStatus } from "@/lib/db/types/legislation";
import { isBannedParty } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import {
  BILL_PROPOSE_ACTION_COST,
  countProvisionsChargedNationalInfluence,
  getProvisionCostTotal,
  NATIONALIZATION_BILL_CATEGORIES,
  type BillCategory,
} from "@shared/constants/legislation";
import { validateNationalizationProvisions } from "@/lib/nationalization/billProvisionValidation";
import type { LegislatureCommandResult } from "@/lib/legislature/commands/types";
import { getGameState } from "@/lib/gameState";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import {
  getChamberKeyForOfficeType,
  getOfficeTypeForChamber,
} from "@/lib/legislature/chamberOfficeType";
import { hasBillLifecycle } from "@/lib/legislature/hasBillLifecycle";
import { mayRuleByDecree } from "@/lib/singleplayerHeadOfState";
import { enactSingleplayerDecree } from "./enactSingleplayerDecree";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { isResetV2Country, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { caretakerBlocksBill, CARETAKER_BILL_MESSAGE } from "@/lib/elections/rules/caretaker";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { billsCollection } from "@/lib/db/repositories/bills";
import {
  US_PRESIDENTIAL_AMENDMENT_TEXT,
  US_PRESIDENTIAL_METHOD_LABELS,
  type UsPresidentialAmendmentMethod,
} from "@/lib/countries/us/elections/presidentialAmendment";

const VOTING_DURATION_HOURS = 24;
const VOTING_DURATION_MS = VOTING_DURATION_HOURS * 60 * 60 * 1000;

export interface ProposeNationalBillInput {
  usPresidentialAmendmentMethod?: UsPresidentialAmendmentMethod;
  supplyPlan?: SupplyPlan;
  title: string;
  summary: string;
  chamber: string;
  category: string;
  fullText?: string;
  provisions: unknown[];
  confirmElectionRisk?: boolean;
  proposeViaPartyNpp?: boolean;
}

export async function proposeNationalBill(
  db: Db,
  countryId: CountryId,
  authUser: AuthUser,
  input: ProposeNationalBillInput
): Promise<LegislatureCommandResult> {
  return withAtomicStatusResult(db, (db) =>
    proposeNationalBillInTransaction(db, countryId, authUser, input)
  );
}

async function proposeNationalBillInTransaction(
  db: Db,
  countryId: CountryId,
  authUser: AuthUser,
  input: ProposeNationalBillInput
): Promise<LegislatureCommandResult> {
  // A country with no bill lifecycle never advances, enacts, or closes
  // a bill, so refuse it up front to avoid a zombie bill.
  if (!hasBillLifecycle(countryId)) {
    return {
      status: 400,
      body: {
        error:
          "This legislature does not process national bills yet, so a bill filed here would never come to a vote.",
      },
    };
  }

  const gameState = await getGameState(db);
  const preset = gameState?.preset;
  const { config } = await loadRuntimeCountryOffices(db, countryId, preset);
  const usCountryId = COUNTRY_CONFIGS.US.id;
  const isUsCongress = countryId === usCountryId;
  if (
    config.legislature.lowerChamber.elected === false ||
    config.legislature.lowerChamber.seats < 1
  ) {
    return {
      status: 409,
      body: { error: "This legislature is dissolved and cannot receive bills." },
    };
  }
  const caretakerGov = await getGovernmentFormationsCollection(db).findOne(
    { _id: countryId },
    { projection: { status: 1, caretaker: 1 } }
  );
  if (caretakerBlocksBill(caretakerGov, input.category)) {
    return { status: 409, body: { error: CARETAKER_BILL_MESSAGE } };
  }
  const lowerKey = config.legislature.lowerChamber.key;
  const upperKey = config.legislature.upperChamber?.key;
  // Bicameral bill-active legislatures (JP/NG) allow upper-chamber origin;
  // UK/DE are bicameral: false and stay lower-only. Era-aware: TR 1953 is unicameral.
  const memberOriginKeys: string[] =
    config.legislature.bicameral && upperKey ? [lowerKey, upperKey] : [lowerKey];
  const allowedOriginKeys = isUsCongress ? [...memberOriginKeys, "joint"] : memberOriginKeys;

  // Resolve chamber keys to office types for DB queries (e.g. CN "npc" → "npcDelegate")
  const allowedOriginOfficeTypes = memberOriginKeys.map((k) =>
    getOfficeTypeForChamber(countryId, k, preset, config)
  );

  const character = await getCharacterByUserId(db, authUser.userId);
  if (!character) {
    return { status: 400, body: { error: "No character found" } };
  }

  const {
    title,
    summary,
    chamber: requestedChamber,
    category,
    fullText,
    provisions: clientProvisions,
    confirmElectionRisk,
    usPresidentialAmendmentMethod,
  } = input;

  if (usPresidentialAmendmentMethod) {
    if (
      !isUsCongress ||
      category !== "custom" ||
      clientProvisions.length > 0 ||
      input.proposeViaPartyNpp
    ) {
      return {
        status: 400,
        body: { error: "File a presidential amendment separately in the US House or Senate." },
      };
    }
    if (gameState?.usPresidentialAmendment?.method === usPresidentialAmendmentMethod) {
      return {
        status: 409,
        body: { error: "That presidential election method is already in force." },
      };
    }
  }

  const isSupply = category === "appropriations";
  if (isSupply) {
    const startTurn = await resolveAppropriationsStartTurn(db);
    if (startTurn === null || (gameState?.currentTurn ?? 0) < startTurn) {
      return { status: 409, body: { error: "The appropriations process has not opened." } };
    }
  }
  const budgetProfile = isSupply ? resolveNationalBudgetProfile(countryId, config) : null;
  const isNationalOmnibusSupply = isSupply && usesNationalOmnibus({ countryId });
  if (isNationalOmnibusSupply && input.proposeViaPartyNpp && budgetProfile) {
    return {
      status: 403,
      body: {
        error: `Only the ${budgetProfile.executiveTitle} or the ${budgetProfile.executiveTitle}'s designated drafter can introduce the ${budgetProfile.cosmetic.measureLabel}.`,
      },
    };
  }
  const partyAccess =
    input.proposeViaPartyNpp && !isNationalOmnibusSupply
      ? await resolveNationalPartyNppAccess(
          db,
          countryId,
          character,
          memberOriginKeys.map((chamber) => ({
            chamber,
            officeType: getOfficeTypeForChamber(countryId, chamber, preset, config),
          })),
          undefined,
          undefined
        )
      : null;
  if (partyAccess && !partyAccess.authorized)
    return {
      status: 403,
      body: { error: "Only your national party chair may direct a national party legislator." },
    };
  if (partyAccess?.blocked)
    return {
      status: 409,
      body: {
        error: "Your party already has an NPP bill in progress in this national legislature.",
      },
    };
  if (partyAccess && !partyAccess.sponsor)
    return { status: 409, body: { error: "No eligible national party legislator is available." } };
  const partySponsor = partyAccess?.sponsor;
  const chamber = partySponsor?.chamber ?? requestedChamber;

  if (!allowedOriginKeys.includes(chamber)) {
    return {
      status: 400,
      body: { error: `Invalid chamber for the ${config.name} legislature.` },
    };
  }

  // Custom (flavor/roleplay) bills carry no provisions and have no mechanical
  // effect. Force the provision list empty so a client cannot smuggle real
  // effects in under category:"custom".
  const resetLegislationV2 =
    resetSystemVersionsForCountry(gameState, RESET_V2_READY, countryId).legislation === "v2";
  const rawProvisions = category === "custom" && !resetLegislationV2 ? [] : clientProvisions;
  if (
    isUsCongress &&
    rawProvisions.some(
      (provision) =>
        (provision as { type?: unknown }).type === "central_bank_independence" ||
        (provision as { type?: unknown }).type === "economic_system_reform"
    )
  ) {
    return {
      status: 400,
      body: {
        error:
          "Central-bank independence and economic-system reform are proposed through the country legislature, not this chamber.",
      },
    };
  }

  const isAdmin =
    (!isSupply || isNationalOmnibusSupply) &&
    authUser.isAdmin === true &&
    !input.proposeViaPartyNpp;
  let omnibusAuthority: Awaited<ReturnType<typeof resolveNationalOmnibusAuthority>> | null = null;
  if (isNationalOmnibusSupply && budgetProfile) {
    if (chamber !== budgetProfile.originChamberKey) {
      return {
        status: 400,
        body: {
          error: `${budgetProfile.cosmetic.workbenchTitle} bills must start in the ${budgetProfile.originChamberName}.`,
        },
      };
    }
    const federalBudget = await federalBudgetCollection(db).findOne(
      { _id: getNationalBudgetId(countryId) },
      { projection: { legislativeSupply: 1 } }
    );
    omnibusAuthority = await resolveNationalOmnibusAuthority(
      db,
      countryId,
      character,
      federalBudget?.legislativeSupply,
      preset
    );
    if (!omnibusAuthority.canDraft && !isAdmin) {
      return {
        status: 403,
        body: {
          error: `Only the ${budgetProfile.executiveTitle} or the ${budgetProfile.executiveTitle}'s designated drafter can write and introduce the ${budgetProfile.cosmetic.measureLabel}.`,
        },
      };
    }
  }
  const officialFilter: Record<string, unknown> = {
    characterId: character._id,
    officeType: { $in: allowedOriginOfficeTypes },
    ...(isUsCongress
      ? { $or: [{ countryId: usCountryId }, { countryId: { $exists: false } }] }
      : { countryId }),
  };
  const official =
    partySponsor || isNationalOmnibusSupply
      ? null
      : await electedOfficialsCollection(db).findOne(officialFilter);
  const usingAdminOverride =
    isAdmin && !official && !(isNationalOmnibusSupply && omnibusAuthority?.canDraft);
  const hasConstitutionalReform = rawProvisions.some((provision) => {
    const type = (provision as { type?: unknown }).type;
    return type === "constitutional_reform" || type === "upper_chamber_reform";
  });
  const usingSovereignOverride =
    !usPresidentialAmendmentMethod &&
    !hasConstitutionalReform &&
    !isSupply &&
    !input.proposeViaPartyNpp &&
    mayRuleByDecree(character, countryId);
  if (usPresidentialAmendmentMethod && !official) {
    return {
      status: 403,
      body: { error: "A sitting member of Congress must introduce this amendment." },
    };
  }
  if (isUsCongress && chamber === "joint" && !usingSovereignOverride) {
    return {
      status: 400,
      body: { error: "Ordinary bills must originate in the House or Senate." },
    };
  }

  // Chamber is stored as the *chamber key* (e.g. "npc"), which every read
  // path filters on. A seated official's `officeType` is not always the chamber
  // key (e.g. "npcDelegate" maps to "npc"), so round-trip it through
  // getChamberKeyForOfficeType.
  let sponsorChamberKey: string = lowerKey;
  if (usingAdminOverride || usingSovereignOverride || isNationalOmnibusSupply)
    sponsorChamberKey = chamber;
  if (partySponsor) sponsorChamberKey = partySponsor.chamber;
  if (!partySponsor && !isAdmin && !usingSovereignOverride && !isNationalOmnibusSupply) {
    if (!official) {
      const chamberLabels =
        allowedOriginKeys.length > 1 && upperKey
          ? `${config.legislature.lowerChamber.name} or ${config.legislature.upperChamber?.name ?? upperKey}`
          : config.legislature.lowerChamber.name;
      return {
        status: 403,
        body: {
          error: `You must be a seated member of the ${chamberLabels} to propose legislation.`,
        },
      };
    }
    const memberChamberKey = getChamberKeyForOfficeType(
      countryId,
      official.officeType,
      preset,
      config
    );
    if (isUsCongress && chamber === "joint") {
      sponsorChamberKey = "joint";
    } else if (chamber !== memberChamberKey) {
      return {
        status: 403,
        body: { error: `Only members of the ${memberChamberKey} chamber can propose this bill.` },
      };
    } else {
      sponsorChamberKey = memberChamberKey;
    }
  }

  const supply = await validateSupplyBillFiling(
    db,
    { countryId },
    gameState?.currentTurn ?? 0,
    input
  );
  if (!supply.ok) return supply.response;

  // One-party-state guard: banned parties cannot propose bills. Admin
  // override does not bypass this (banning is itself an admin action;
  // letting admins also propose-as-banned would defeat the purpose).
  // Reads runtime governmentType so post-Stage-4 conversion immediately
  // lifts the banned-party restriction.
  const runtimeState = await getCountryState(db, countryId);
  if (runtimeState.governmentType === "onePartyState" && character.party) {
    const sponsorParty = await politicalPartiesCollection(db).findOne({
      sequentialId: parseInt(character.party, 10),
      countryId,
    });
    // RUNTIME shape, not `config` — see the note in `nationalBillActions`: the
    // static config never learns about a conversion, so it would silently
    // disable this guard for a runtime-converted one-party state.
    if (isBannedParty({ governmentType: runtimeState.governmentType }, sponsorParty)) {
      return {
        status: 403,
        body: { error: "Banned parties cannot propose legislation." },
      };
    }
  }

  if (isNationalOmnibusSupply) {
    const existingOmnibus = await billsCollection(db).findOne(
      {
        ...buildActiveNationalBillFilter(countryId, NATIONAL_TERMINAL_STATUSES),
        category: "appropriations",
      },
      { projection: { _id: 1 } }
    );
    if (existingOmnibus) {
      return {
        status: 409,
        body: {
          error: `An active ${budgetProfile?.cosmetic.scopeAdjective ?? "national"} appropriations bill is already before ${budgetProfile?.legislatureName ?? "the legislature"}. Wait for it to pass, fail, or be withdrawn before introducing another.`,
        },
      };
    }
  } else if (!isAdmin && !partySponsor) {
    // Player suggestion #77 — bicameral relief: once a sponsor's bill has
    // cleared its FIRST chamber (passed_origin, or active_other = now being
    // voted on in the second chamber), the first chamber is free, so let them
    // propose another. Unicameral legislatures — and bicameral bills still in
    // their first chamber — keep the strict one-at-a-time rule.
    const proposalBlockingStatuses = config.legislature.bicameral
      ? ([...NATIONAL_TERMINAL_STATUSES, "passed_origin", "active_other"] as BillStatus[])
      : (NATIONAL_TERMINAL_STATUSES as BillStatus[]);
    const existingActiveBill = await billsCollection(db).findOne({
      sponsorId: character._id,
      ...buildActiveNationalBillFilter(countryId, proposalBlockingStatuses),
      ...(usesNationalOmnibus({ countryId }) ? { category: { $ne: "appropriations" } } : {}),
    });
    if (existingActiveBill) {
      return {
        status: 403,
        body: {
          error: config.legislature.bicameral
            ? "You already have a bill in progress in its first chamber. Wait for it to advance to the second chamber, pass, fail, or be signed before proposing another."
            : "You already have a bill in progress. Wait for it to pass, fail, or be signed before proposing another.",
        },
      };
    }
  }

  // ── State-ownership (nationalization) bills: shared-validated provision family. ──
  if (NATIONALIZATION_BILL_CATEGORIES.has(category as BillCategory)) {
    const natValidation = await validateNationalizationProvisions(db, rawProvisions, countryId);
    if (!natValidation.ok) {
      return { status: natValidation.status, body: { error: natValidation.error } };
    }

    const now = new Date();
    const proposalWarning = await getBillProposalAutoFailWarning(
      db,
      countryId,
      sponsorChamberKey as BillProposalOriginChamber,
      now
    );
    if (proposalWarning && !confirmElectionRisk && !usingSovereignOverride) {
      return {
        status: 409,
        body: {
          error: getBillProposalAutoFailWarningError(proposalWarning),
          autoFailWarning: proposalWarning,
          requiresElectionRiskConfirmation: true,
        },
      };
    }

    const npiCost = getProvisionCostTotal(
      countProvisionsChargedNationalInfluence({
        policyProvisionCount: natValidation.provisions.length,
        subsidyProvisionCount: 0,
      })
    );
    const actionCost = BILL_PROPOSE_ACTION_COST;
    const currentNational = character.nationalInfluence ?? 0;
    if (!isAdmin) {
      const currentActions = character.actions ?? 0;
      if (npiCost > 0 && currentNational < npiCost) {
        return {
          status: 400,
          body: {
            error: `This bill costs ${npiCost} national political influence (you have ${currentNational.toFixed(0)}).`,
          },
        };
      }
      if (currentActions < actionCost) {
        return {
          status: 400,
          body: {
            error: `Proposing a bill costs ${actionCost} action points (you have ${currentActions}).`,
          },
        };
      }
      const spendResult = await charactersCollection(db).updateOne(
        {
          _id: character._id,
          actions: { $gte: actionCost },
          ...(npiCost > 0 ? { nationalInfluence: { $gte: npiCost } } : {}),
        },
        {
          $set: {
            updatedAt: now,
          },
          $inc: {
            actions: -actionCost,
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

    const votingEndsAt = new Date(now.getTime() + VOTING_DURATION_MS);
    const gameStateForTurn = await getGameState(db);
    const currentTurnForBill = gameStateForTurn?.currentTurn ?? 0;
    const votingEndsOnTurn = currentTurnForBill + VOTING_DURATION_HOURS;
    const chamberKey = sponsorChamberKey as BillChamber;
    const natStateId = getNationalDocId(countryId) ?? `${countryId.toLowerCase()}_national`;
    const natBill: Omit<Bill, "_id"> = {
      countryId,
      stateId: natStateId,
      title: title.trim(),
      summary: summary.trim(),
      ...(fullText?.trim() ? { fullText: fullText.trim() } : {}),
      originChamber: chamberKey,
      currentChamber: isUsCongress && chamberKey === "joint" ? "house" : chamberKey,
      sponsorId: partySponsor?.npp._id ?? character._id,
      sponsorName: partySponsor?.npp.name ?? character.name,
      ...(partySponsor ? { nppSponsored: true, proposalPayerId: character._id } : {}),
      sponsorParty: character.party ?? undefined,
      ...(usingAdminOverride ? { adminProposed: true } : {}),
      status: isUsCongress && !usingSovereignOverride ? "proposed" : "active",
      ...(isUsCongress && !usingSovereignOverride ? { floorLeadershipGate: true } : {}),
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      category,
      provisions: natValidation.provisions,
      ...(npiCost > 0 ? { proposalNpiCost: npiCost } : {}),
      ...(!isAdmin ? { proposalActionCost: actionCost } : {}),
      proposedAt: now,
      ...(!(isUsCongress && !usingSovereignOverride)
        ? { votingStartedAt: now, votingEndsAt, votingEndsOnTurn }
        : {}),
      createdAt: now,
      updatedAt: now,
    };
    try {
      const result = await insertOpenBill(db, natBill, {
        immediatelyEnacted: usingSovereignOverride,
      });
      if (!partySponsor && !usingAdminOverride)
        await afterCommit(db, () => awardBillSponsored(authUser.userId, character._id));
      if (usingSovereignOverride) {
        await enactSingleplayerDecree(db, { ...natBill, _id: result.insertedId } as Bill);
      }
      return {
        status: 201,
        body: {
          success: true,
          billId: result.insertedId.toString(),
          ...(isUsCongress && !usingSovereignOverride
            ? { message: "Bill proposed; awaiting a floor vote." }
            : {}),
          ...(usingSovereignOverride
            ? { enacted: true, message: "Law enacted by head-of-state authority." }
            : {}),
        },
      };
    } catch (error) {
      if (!isAdmin) {
        await charactersCollection(db).updateOne(
          { _id: character._id },
          {
            $inc: {
              actions: actionCost,
              ...(npiCost > 0 ? { nationalInfluence: npiCost } : {}),
            },
            $set: { updatedAt: new Date() },
          }
        );
      }
      if (partySponsor && (error as { code?: number }).code === 11000)
        return {
          status: 409,
          body: { error: "Your party already has an NPP bill in progress. Please refresh." },
        };
      throw error;
    }
  }

  const enabledCountryIds = new Set(await getEnabledCountryIds());
  const administrationEnabled = isResetV2Country(countryId);
  const validation = await validateBillProvisions(db, rawProvisions, category, countryId, {
    enabled: administrationEnabled,
  });
  if (!validation.ok) {
    return { status: validation.status, body: { error: validation.error } };
  }

  const {
    policyProvisions: validatedPolicyProvisions,
    tariffProvisions: validatedTariffProvisions,
    subsidyProvisions: validatedSubsidyProvisions,
    embargoProvisions: validatedEmbargoProvisions,
    corporateOperatingLimit,
    unionLawProvisions: validatedUnionLawProvisions,
    electoralLawProvisions: validatedElectoralLawProvisions,
    centralBankProvisions: validatedCentralBankProvisions,
    economicSystemReformProvisions: validatedEconomicSystemReformProvisions,
    constitutionalReformProvisions: validatedConstitutionalReformProvisions,
    upperChamberReformProvisions: validatedUpperChamberReformProvisions,
    stimulusChecksProvisions: validatedStimulusChecksProvisions,
    pacContributionLawProvisions: validatedPacContributionLawProvisions,
    euroAdoptionProvisions: validatedEuroAdoptionProvisions,
    europeanTreatyProvisions: validatedEuropeanTreatyProvisions,
    resetLawProvisions: validatedResetLawProvisions,
  } = validation;

  for (const provision of validatedTariffProvisions) {
    if (provision.scopeType === "corporation") {
      return {
        status: 400,
        body: { error: "Corporation-scoped tariffs are not available via bill proposal." },
      };
    }

    if (
      provision.scopeType === "sector" &&
      provision.targetSectorType &&
      !OPERATING_SECTOR_TYPES.includes(provision.targetSectorType as OperatingSectorType)
    ) {
      return {
        status: 400,
        body: { error: `Invalid sector: ${provision.targetSectorType}.` },
      };
    }

    if (provision.scopeType === "origin_country" && provision.targetOriginCountryId) {
      if (provision.targetOriginCountryId === countryId) {
        return {
          status: 400,
          body: { error: "Cannot tariff imports from your own country." },
        };
      }
      if (!enabledCountryIds.has(provision.targetOriginCountryId)) {
        return {
          status: 400,
          body: { error: "Origin country must be an enabled country." },
        };
      }
    }
  }

  // Validate embargo targets: never self, must be an enabled country.
  for (const provision of validatedEmbargoProvisions) {
    if (provision.targetCountry === countryId) {
      return { status: 400, body: { error: "A country cannot embargo itself." } };
    }
    if (!enabledCountryIds.has(provision.targetCountry)) {
      return {
        status: 400,
        body: { error: "Embargo target must be an enabled country." },
      };
    }
  }

  if (category === "trade") {
    if (
      validatedTariffProvisions.length === 0 &&
      validatedEmbargoProvisions.length === 0 &&
      !corporateOperatingLimit
    ) {
      return {
        status: 400,
        body: {
          error: "Trade bills must contain a tariff, embargo, or corporate operating limit.",
        },
      };
    }
    if (validatedTariffProvisions.length > 0 && validatedEmbargoProvisions.length > 0) {
      return {
        status: 400,
        body: {
          error: "A trade bill is either tariffs or embargoes — propose them as separate bills.",
        },
      };
    }
    if (validatedPolicyProvisions.length > 0) {
      return {
        status: 400,
        body: { error: "Trade bills cannot mix policy provisions with trade restrictions." },
      };
    }
  }

  if (
    category === "industry" &&
    validatedSubsidyProvisions.length === 0 &&
    validatedUnionLawProvisions.length === 0
  ) {
    return {
      status: 400,
      body: { error: "Industry bills must contain at least one subsidy or union-law provision." },
    };
  }

  const activeBillFilter = buildActiveNationalBillFilter(
    countryId,
    NATIONAL_TERMINAL_STATUSES as BillStatus[]
  );

  const duplicateCheck = await checkDuplicateProvisions(
    db,
    "bills",
    activeBillFilter,
    validatedPolicyProvisions
  );
  if (duplicateCheck) {
    return { status: 409, body: { error: duplicateCheck.error } };
  }

  const resetLawDuplicateCheck = await checkDuplicateResetLawFamilies(
    db,
    "bills",
    activeBillFilter,
    validatedResetLawProvisions
  );
  if (resetLawDuplicateCheck) {
    return { status: 409, body: { error: resetLawDuplicateCheck.error } };
  }

  const tariffDuplicateCheck = await checkDuplicateTariffProvisions(
    db,
    "bills",
    activeBillFilter,
    validatedTariffProvisions
  );
  if (tariffDuplicateCheck) {
    return { status: 409, body: { error: tariffDuplicateCheck.error } };
  }

  const policyStoreId = getNationalDocId(countryId) ?? `${countryId.toLowerCase()}_national`;
  const currentLevelCheck = await checkCurrentPolicyLevel(
    db,
    policyStoreId,
    validatedPolicyProvisions
  );
  if (currentLevelCheck) {
    return { status: 409, body: { error: currentLevelCheck.error } };
  }

  const snapshottedPolicyProvisions = await snapshotBillPolicyProvisions(
    db,
    { scope: "national", countryId },
    validatedPolicyProvisions
  );

  const now = new Date();
  const proposalWarning = await getBillProposalAutoFailWarning(
    db,
    countryId,
    sponsorChamberKey as BillProposalOriginChamber,
    now
  );
  if (proposalWarning && !confirmElectionRisk && !usingSovereignOverride) {
    return {
      status: 409,
      body: {
        error: getBillProposalAutoFailWarningError(proposalWarning),
        autoFailWarning: proposalWarning,
        requiresElectionRiskConfirmation: true,
      },
    };
  }

  if (
    validatedConstitutionalReformProvisions.length > 0 &&
    validatedConstitutionalReformProvisions.some(
      (p) => p.targetGovernmentType === runtimeState.governmentType
    )
  ) {
    return {
      status: 409,
      body: { error: "This country already uses that form of government." },
    };
  }

  const npiCost = getProvisionCostTotal(
    countProvisionsChargedNationalInfluence({
      policyProvisionCount: validatedPolicyProvisions.length,
      subsidyProvisionCount: validatedSubsidyProvisions.length,
      unionLawProvisionCount: validatedUnionLawProvisions.length,
      standaloneProvisionCount:
        validatedCentralBankProvisions.length +
        validatedEconomicSystemReformProvisions.length +
        validatedConstitutionalReformProvisions.length +
        validatedUpperChamberReformProvisions.length +
        validatedStimulusChecksProvisions.length +
        validatedElectoralLawProvisions.length +
        validatedEuroAdoptionProvisions.length +
        validatedEuropeanTreatyProvisions.length +
        validatedResetLawProvisions.length,
    })
  );
  const actionCost = BILL_PROPOSE_ACTION_COST;
  const currentNational = character.nationalInfluence ?? 0;
  if (!isAdmin) {
    const currentActions = character.actions ?? 0;
    if (npiCost > 0 && currentNational < npiCost) {
      return {
        status: 400,
        body: {
          error: `This bill costs ${npiCost} national political influence (you have ${currentNational.toFixed(0)}).`,
        },
      };
    }
    if (currentActions < actionCost) {
      return {
        status: 400,
        body: {
          error: `Proposing a bill costs ${actionCost} action points (you have ${currentActions}).`,
        },
      };
    }
    const spendResult = await charactersCollection(db).updateOne(
      {
        _id: character._id,
        actions: { $gte: actionCost },
        ...(npiCost > 0 ? { nationalInfluence: { $gte: npiCost } } : {}),
      },
      {
        $set: {
          updatedAt: now,
        },
        $inc: {
          actions: -actionCost,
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

  const votingEndsAt = new Date(now.getTime() + VOTING_DURATION_MS);
  const gameStateForTurn = await getGameState(db);
  const currentTurnForBill = gameStateForTurn?.currentTurn ?? 0;
  const votingEndsOnTurn = currentTurnForBill + VOTING_DURATION_HOURS;
  const chamberKey = sponsorChamberKey as BillChamber;
  const firstPolicy = snapshottedPolicyProvisions[0];
  const combinedProvisions = [
    ...snapshottedPolicyProvisions,
    ...validatedTariffProvisions,
    ...validatedSubsidyProvisions,
    ...validatedEmbargoProvisions,
    ...(corporateOperatingLimit ? [corporateOperatingLimit] : []),
    ...validatedUnionLawProvisions,
    ...validatedElectoralLawProvisions,
    ...validatedCentralBankProvisions,
    ...validatedEconomicSystemReformProvisions,
    ...validatedConstitutionalReformProvisions,
    ...validatedUpperChamberReformProvisions,
    ...validatedStimulusChecksProvisions,
    ...validatedPacContributionLawProvisions,
    ...validatedEuroAdoptionProvisions,
    ...validatedEuropeanTreatyProvisions,
    ...validatedResetLawProvisions,
  ];
  const stateId = getNationalDocId(countryId) ?? `${countryId.toLowerCase()}_national`;

  const bypassUsFloorGate = isNationalOmnibusSupply;
  const usesUsFloorGate = isUsCongress && !usingSovereignOverride && !bypassUsFloorGate;
  const omnibusTitle =
    isNationalOmnibusSupply && budgetProfile && supply.filing
      ? nationalOmnibusBillTitle(
          budgetProfile,
          supply.filing.supplyPlan.kind,
          supply.filing.supplyPlan.periodStart,
          supply.filing.supplyStatement.fiscalYear
        )
      : title.trim();
  const billId = new ObjectId();
  let omnibusBudgetFiscalYear: number | undefined;
  if (isNationalOmnibusSupply && supply.filing) {
    const annualRegistration = await registerAnnualBudgetForOmnibusBill(db, {
      countryId,
      gameState: gameStateForTurn ?? gameState,
      billId,
      supplyPlan: supply.filing.supplyPlan,
    });
    if (!annualRegistration.ok) {
      if (!isAdmin) {
        await charactersCollection(db).updateOne(
          { _id: character._id },
          {
            $inc: {
              actions: actionCost,
              ...(npiCost > 0 ? { nationalInfluence: npiCost } : {}),
            },
            $set: { updatedAt: new Date() },
          }
        );
      }
      return { status: annualRegistration.status, body: { error: annualRegistration.error } };
    }
    omnibusBudgetFiscalYear = annualRegistration.fiscalYear;
  }

  const bill: Omit<Bill, "_id"> & { _id: ObjectId } = {
    _id: billId,
    countryId,
    stateId,
    title: usPresidentialAmendmentMethod
      ? `${US_PRESIDENTIAL_METHOD_LABELS[usPresidentialAmendmentMethod]} amendment`
      : omnibusTitle,
    summary: usPresidentialAmendmentMethod
      ? US_PRESIDENTIAL_AMENDMENT_TEXT[usPresidentialAmendmentMethod]
      : summary.trim(),
    ...(usPresidentialAmendmentMethod && {
      usPresidentialAmendment: { method: usPresidentialAmendmentMethod },
    }),
    ...(fullText?.trim() ? { fullText: fullText.trim() } : {}),
    originChamber: chamberKey,
    currentChamber: isUsCongress && chamberKey === "joint" ? "house" : chamberKey,
    sponsorId: partySponsor?.npp._id ?? character._id,
    sponsorName: partySponsor?.npp.name ?? character.name,
    ...(partySponsor ? { nppSponsored: true, proposalPayerId: character._id } : {}),
    sponsorParty: character.party ?? undefined,
    ...(usingAdminOverride ? { adminProposed: true } : {}),
    status: usesUsFloorGate ? "proposed" : "active",
    ...(usesUsFloorGate ? { floorLeadershipGate: true } : {}),
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    category,
    ...(omnibusBudgetFiscalYear != null ? { budgetFiscalYear: omnibusBudgetFiscalYear } : {}),
    provisions: combinedProvisions,
    ...supply.filing,
    ...(firstPolicy && {
      legislationTypeId: firstPolicy.legislationTypeId,
      effectDirection: firstPolicy.effectDirection,
    }),
    ...(npiCost > 0 ? { proposalNpiCost: npiCost } : {}),
    ...(!isAdmin ? { proposalActionCost: actionCost } : {}),
    proposedAt: now,
    ...(!usesUsFloorGate ? { votingStartedAt: now, votingEndsAt, votingEndsOnTurn } : {}),
    createdAt: now,
    updatedAt: now,
  };

  try {
    const result = await insertOpenBill(db, bill, { immediatelyEnacted: usingSovereignOverride });
    if (isNationalOmnibusSupply && budgetProfile) {
      await notifyChambersVoteOpen(
        db,
        { ...bill, _id: result.insertedId } as Bill,
        budgetProfile.originChamberKey
      );
    }
    if (!partySponsor && !usingAdminOverride)
      await afterCommit(db, () => awardBillSponsored(authUser.userId, character._id));
    if (usingSovereignOverride) {
      await enactSingleplayerDecree(db, { ...bill, _id: result.insertedId } as Bill);
    }
    return {
      status: 201,
      body: {
        success: true,
        billId: result.insertedId.toString(),
        ...(usesUsFloorGate ? { message: "Bill proposed; awaiting a floor vote." } : {}),
        ...(isNationalOmnibusSupply && budgetProfile
          ? {
              message: omnibusAuthority?.isDelegate
                ? `${budgetProfile.cosmetic.workbenchTitle} introduced by ${budgetProfile.executiveTitle} delegation; ${budgetProfile.originChamberShortName} voting is now open.`
                : `${budgetProfile.cosmetic.workbenchTitle} introduced; ${budgetProfile.originChamberShortName} voting is now open.`,
            }
          : {}),
        ...(usingSovereignOverride
          ? { enacted: true, message: "Law enacted by head-of-state authority." }
          : {}),
      },
    };
  } catch (error) {
    if (!isAdmin) {
      await charactersCollection(db).updateOne(
        { _id: character._id },
        {
          $inc: {
            actions: actionCost,
            ...(npiCost > 0 ? { nationalInfluence: npiCost } : {}),
          },
          $set: { updatedAt: new Date() },
        }
      );
    }
    if (partySponsor && (error as { code?: number }).code === 11000)
      return {
        status: 409,
        body: { error: "Your party already has an NPP bill in progress. Please refresh." },
      };
    throw error;
  }
}

/**
 * Non-throwing: the first-bill achievement must never fail a proposal that
 * already landed (a throw here would reach the caller's catch and refund the
 * sponsor's actions for a bill that exists).
 */
async function awardBillSponsored(userId: string, characterId: ObjectId): Promise<void> {
  try {
    const { checkBillSponsoredAchievements } = await import("@/lib/achievements/triggers");
    await checkBillSponsoredAchievements(new ObjectId(userId), characterId);
  } catch (error) {
    console.error(
      JSON.stringify({
        error: "achievement_check_failed",
        operation: "bill_sponsored_achievement",
        timestamp: new Date().toISOString(),
        details: error instanceof Error ? error.message : "Unknown error",
      })
    );
  }
}
