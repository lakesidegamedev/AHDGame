import { describeUpperChamberReform } from "@/lib/constitution/upperChamberAmendment";
import { pendingFloorChamber, seatedPlayerFloorLeader } from "@/lib/congress/floorLeadership";
import {
  loadNationalSupplyExpirationSummary,
  resolveOmnibusBillDetailExtras,
} from "@/lib/appropriations/expiration";
import { enrichSupplyStatementWithBonuses } from "@/lib/appropriations/programBonuses";
import {
  resolveNationalBudgetProfile,
  usesNationalOmnibus,
} from "@/lib/appropriations/rules/countryBudgetProfile";
import { v2VotePosition } from "@/lib/resetLegislation/rules/politicalPositions";
import { billVotePositions } from "@/lib/legislature/votePositions";
/**
 * National bills display the active legislature and its current voting mandates.
 * listNationalLegislatureBills and getNationalBillDetail preserve concluded snapshots and identify the active deputy or president controls.
 */
import { getVotingUpperChamberKey } from "@/lib/countries/rules/officeLayout";
import { ObjectId, type Db } from "mongodb";
import type { AuthUser } from "@/lib/auth";
import { getPartyMap } from "@/lib/db/partyMap";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { COUNTRY_CONFIGS, type CountryId, type CountryConfig } from "@/lib/constants/countries";
import type { Character } from "@/lib/db/types/character";
import type { Bill, BillStatus } from "@/lib/db/types/legislation";
import { isPolicyProvision, type AxisPositions } from "@/lib/db/types/legislation";
import { buildVoteShiftPreview } from "@/lib/legislature/voteShiftPreview";
import { formatEmbargoProvisionLabel } from "@/lib/legislature/embargoProvisionLabel";
import { describeCorporateOperatingLimit } from "@/lib/corporations/foreignOperations/operatingLimits";
import { describeStimulusChecksProvision } from "@/lib/stimulusChecks/rules";
import { describePacContributionLawProvision } from "@/lib/pacs/rules/contributionLaws";
import {
  axisRelevant,
  billToDetail,
  directionLabel,
  effectTargetLabelFromMetricId,
  resolveBillProvisions,
  formatCreateDepartmentLabel,
} from "@/lib/congress/billEnrichment";
import { buildBillWhipPanelData } from "@/lib/congress/billWhipPanelData";
import { getBillWhipWindowStart } from "@/lib/congress/billWhipPhase";
import {
  buildScopedVoteInputs,
  buildVotesByParty,
  type ScopedVoteOfficial,
} from "@/lib/congress/billVoting";
import { resolveBillCardTally, type BillCardTally } from "@/lib/legislature/stateBillVoteScope";
import { snapshotWeightMap } from "@/lib/legislature/voteSnapshot";
import {
  buildChamberSeatMap,
  buildOverrideDisplay,
  type OverrideChamberDisplay,
} from "@/lib/congress/vetoOverrideTally";
import { resolveBillCountryId } from "@/lib/congress/resolveBillCountryId";
import {
  resolveOtherVoteChamberKey,
  resolvePrimaryVoteChamberKey,
} from "@/lib/congress/billVoteChamberScope";
import type { BillDetail } from "@/lib/legislature/dto/billDetail";
import type { BillDisplay, BillsResponse } from "@/lib/legislature/dto/billDisplay";
import {
  getBillProposalAutoFailWarning,
  type BillProposalAutoFailWarning,
  type BillProposalOriginChamber,
} from "@/lib/legislature/billAutoFailWarning";
import {
  canonicalizeLegislationTypeId,
  getLegislationTypeById,
  humanizeLegislationTypeId,
} from "@/lib/legislationTypeAliases";
import { getPartyHex, formatBillPositionLabel } from "@/lib/utils/politics";
import {
  billRequiresExecutiveAction,
  getInternationalActionLabel,
  getInternationalActionSummary,
} from "@/lib/internationalOrganizations/withdrawalBills";
import { NATIONAL_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import {
  buildActiveNationalBillFilter,
  buildNationalBillCountryScopeFilter,
} from "@/lib/legislature/nationalBillScope";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { isUkConfidenceCountry } from "@/lib/countries/uk/confidence/billConfidenceCountry";
import { mayRuleByDecree } from "@/lib/singleplayerHeadOfState";
import { loadBillLegislationTypes } from "@/lib/legislature/queries/loadBillLegislationTypes";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { billsCollection } from "@/lib/db/repositories/bills";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { treatyDecisionLabel } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import type { Document } from "mongodb";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";

const BILL_PAGE_LIMIT = 50;

interface NationalBillListArgs {
  countryId: CountryId;
  chamber: string;
  page?: number;
  authUser: AuthUser | null;
}

export interface NationalLegislatureBillsPage extends BillsResponse {
  page: number;
  limit: number;
}

function formatCountryName(countryId?: CountryId): string {
  if (!countryId) return "selected country";
  return COUNTRY_CONFIGS[countryId]?.name ?? countryId;
}

function formatSectorTypeLabel(sectorType?: string): string {
  if (!sectorType) return "selected sector";
  return sectorType.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function resolveVoteOfficeType(
  countryId: CountryId,
  chamberKey: string | undefined,
  lowerKey: string,
  runtimeCountry?: CountryConfig
): string | null {
  if (!chamberKey || chamberKey === "cabinet") return null;
  return getOfficeTypeForChamber(
    countryId,
    chamberKey === "joint" ? lowerKey : chamberKey,
    undefined,
    runtimeCountry
  );
}

/**
 * Live-scoped origin/other tallies for a national bill-list card. Shared by the
 * US Congress list and every country legislature list so The Count cannot
 * exceed the current chamber after a seat transfer.
 */
export function nationalBillListTallies(
  bill: Bill,
  officials: ScopedVoteOfficial[],
  countryId: CountryId,
  lowerKey: string,
  upperKey: string | null | undefined,
  runtimeCountry?: CountryConfig
): { origin: BillCardTally; other: BillCardTally } {
  const originOfficeType = resolveVoteOfficeType(
    countryId,
    resolvePrimaryVoteChamberKey(bill, lowerKey),
    lowerKey,
    runtimeCountry
  );
  const otherOfficeType = resolveVoteOfficeType(
    countryId,
    resolveOtherVoteChamberKey(bill, upperKey),
    lowerKey,
    runtimeCountry
  );
  return {
    origin: resolveBillCardTally(
      bill.votes,
      { for: bill.votesFor, against: bill.votesAgainst, abstain: bill.votesAbstain },
      bill.voteSnapshot,
      officials,
      originOfficeType ? { countryId, officeType: originOfficeType } : null
    ),
    other: resolveBillCardTally(
      bill.otherChamberVotes,
      {
        for: bill.otherChamberVotesFor ?? 0,
        against: bill.otherChamberVotesAgainst ?? 0,
        abstain: bill.otherChamberVotesAbstain ?? 0,
      },
      bill.otherChamberVoteSnapshot,
      officials,
      otherOfficeType ? { countryId, officeType: otherOfficeType } : null
    ),
  };
}

function describeTariffProvision(
  provision: Extract<Bill["provisions"], unknown[]>[number] & {
    type: "tariff";
  }
): string {
  const rateLabel = `${provision.rate}% tariff`;
  switch (provision.scopeType) {
    case "economy_wide":
      return `${rateLabel} on all imports`;
    case "sector":
      return `${rateLabel} on ${formatSectorTypeLabel(provision.targetSectorType)} imports`;
    case "origin_country":
      return `${rateLabel} on imports from ${formatCountryName(provision.targetOriginCountryId)}`;
    case "corporation":
      return `${rateLabel} on a targeted corporation`;
    default:
      return rateLabel;
  }
}

function describeSubsidyProvision(
  provision: Extract<Bill["provisions"], unknown[]>[number] & {
    type: "subsidy" | "end_subsidy";
  }
): string {
  const scopeLabel =
    provision.scopeType === "economy_wide"
      ? "the whole economy"
      : `the ${formatSectorTypeLabel(provision.targetSectorType)} sector`;
  const strategyLabel = provision.targetStrategyId ? ` (${provision.targetStrategyId})` : "";
  if (provision.type === "end_subsidy") {
    return `End subsidies for ${scopeLabel}${strategyLabel}`;
  }
  return `Grant subsidies to ${scopeLabel}${strategyLabel}${provision.domesticOnly ? " (domestic only)" : ""}`;
}

function sponsorProfileFields(
  sponsor: Pick<Character, "sequentialId" | "avatarUrl"> | undefined,
  border?: { borderKey: string | null; tintColor: string | null }
): Pick<
  BillDisplay,
  "sponsorSequentialId" | "sponsorAvatarUrl" | "sponsorBorderKey" | "sponsorTintColor"
> {
  return {
    ...(sponsor?.sequentialId != null ? { sponsorSequentialId: sponsor.sequentialId } : {}),
    ...(sponsor?.avatarUrl ? { sponsorAvatarUrl: sponsor.avatarUrl } : {}),
    sponsorBorderKey: border?.borderKey ?? null,
    sponsorTintColor: border?.tintColor ?? null,
  };
}

export async function listNationalLegislatureBills(
  db: Db,
  { countryId, chamber, page = 1, authUser }: NationalBillListArgs
): Promise<NationalLegislatureBillsPage> {
  const safePage = Math.max(1, page);
  const skip = (safePage - 1) * BILL_PAGE_LIMIT;
  const isAdmin = authUser?.isAdmin === true;
  const enabledCountries = isAdmin ? undefined : await getEnabledCountryIds();

  const preset = await getGameStatePreset(db);
  const { config } = await loadRuntimeCountryOffices(db, countryId, preset);

  const viewedOfficeType = getOfficeTypeForChamber(countryId, chamber, preset, config);
  const chamberFilter =
    viewedOfficeType === chamber ? chamber : { $in: [chamber, viewedOfficeType] };

  const billFilter: Record<string, unknown> = {
    ...buildNationalBillCountryScopeFilter(countryId),
    // A concurrent bill sits on both floors at once and `currentChamber` names
    // only the lower one, so filtering by it alone drops the bill out of the
    // upper chamber's tab — the chamber's own members would never see it.
    //
    // Nested under `$and`, not a bare `$or`: the UK country scope IS an `$or`,
    // and a second one on the same object would replace it and unscope the query.
    $and: [
      {
        $or: [
          {
            currentChamber: chamberFilter,
          },
          { status: "active_both" },
        ],
      },
    ],
  };

  // The bill list is already scoped to this country. If the viewed country
  // is not enabled for this non-admin viewer, show nothing, but do NOT
  // replace the scope with `{ $in: enabledCountries }`, which would pull in
  // every enabled country's bills.
  if (enabledCountries && !enabledCountries.includes(countryId)) {
    billFilter.countryId = "__disabled__";
  }

  const [bills, total, parties] = await Promise.all([
    billsCollection(db)
      .find(billFilter)
      .project<Bill>({ fullText: 0, supplyStatement: 0 })
      .sort({ proposedAt: -1 })
      .skip(skip)
      .limit(BILL_PAGE_LIMIT)
      .toArray(),
    billsCollection(db).countDocuments(billFilter),
    politicalPartiesCollection(db).find({ countryId }).toArray(),
  ]);
  const lowerKey = config.legislature.lowerChamber.key;
  const upperKeyForGet = config.legislature.upperChamber?.key;

  const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));
  const legislationTypeMap = await loadBillLegislationTypes(db, bills);

  // Load both chambers' CURRENT seat holders once so every card can live-scope
  // its tally. The stored votesFor/votesAgainst counters keep de-seated NPP
  // votes after a House repair or election, so The Count can exceed the
  // chamber (: 250-215 on a 435-seat House). Detail/resolution
  // already scope; only the list card did not. Mirrors the state-list fix.
  const chamberOfficeTypes = [
    getOfficeTypeForChamber(countryId, lowerKey, preset, config),
    ...(upperKeyForGet ? [getOfficeTypeForChamber(countryId, upperKeyForGet, preset, config)] : []),
  ];
  const chamberOfficials: ScopedVoteOfficial[] = await electedOfficialsCollection(db)
    .find(
      {
        countryId,
        officeType: { $in: chamberOfficeTypes },
      },
      {
        projection: {
          characterId: 1,
          countryId: 1,
          nppId: 1,
          officeType: 1,
          seatsHeld: 1,
        },
      }
    )
    .toArray();

  let myCharacterId: string | null = null;
  let myPolicies: AxisPositions | undefined;
  let canPropose = false;
  let isMember = false;
  let isMemberOfViewedChamber = false;
  let adminOverride = false;
  let hasActiveBill = false;

  if (authUser) {
    const char = await getCharacterByUserId(db, authUser.userId);
    myCharacterId = char?._id?.toString() ?? null;
    myPolicies = char?.policies;
    if (myCharacterId) {
      // In a bill-active bicameral legislature the upper chamber can also
      // originate bills, so its members count as proposers. `bicameral: false`
      // chambers are excluded. Era-aware: unicameral eras have no upper chamber.
      const memberOfficeTypes =
        config.legislature.bicameral && upperKeyForGet
          ? [lowerKey, upperKeyForGet].map((k) =>
              getOfficeTypeForChamber(countryId, k, preset, config)
            )
          : [getOfficeTypeForChamber(countryId, lowerKey, preset, config)];

      const [officials, activeBill] = await Promise.all([
        electedOfficialsCollection(db)
          .find({
            characterId: new ObjectId(myCharacterId),
            officeType: { $in: memberOfficeTypes },
            countryId,
          })
          .toArray(),
        billsCollection(db).findOne({
          sponsorId: new ObjectId(myCharacterId),
          ...buildActiveNationalBillFilter(countryId, NATIONAL_TERMINAL_STATUSES as BillStatus[]),
        }),
      ]);
      isMember = officials.length > 0;
      isMemberOfViewedChamber = officials.some(
        (o) => o.officeType === getOfficeTypeForChamber(countryId, chamber, preset, config)
      );
      hasActiveBill = !!activeBill;
      canPropose = isMember && !hasActiveBill;
      if (char && mayRuleByDecree(char, countryId)) {
        isMember = true;
        isMemberOfViewedChamber = chamber === lowerKey;
        canPropose = true;
        hasActiveBill = false;
      }
    }
    if (authUser.isAdmin) {
      canPropose = true;
      adminOverride = !isMember;
    }
  }

  if (
    config.legislature.lowerChamber.elected === false ||
    config.legislature.lowerChamber.seats < 1
  ) {
    canPropose = false;
    isMember = false;
    isMemberOfViewedChamber = false;
    adminOverride = false;
  }

  const proposalWarningOrigins: BillProposalOriginChamber[] =
    config.legislature.bicameral && upperKeyForGet
      ? ([lowerKey, upperKeyForGet] as BillProposalOriginChamber[])
      : ([lowerKey] as BillProposalOriginChamber[]);
  const proposalWarningsEntries = await Promise.all(
    proposalWarningOrigins.map(async (originChamber) => [
      originChamber,
      await getBillProposalAutoFailWarning(db, countryId, originChamber),
    ])
  );
  const proposalWarnings = Object.fromEntries(proposalWarningsEntries) as Record<
    string,
    BillProposalAutoFailWarning | null
  >;

  const activeBillsForProvisions = await billsCollection(db)
    .find(buildActiveNationalBillFilter(countryId, NATIONAL_TERMINAL_STATUSES as BillStatus[]), {
      projection: { provisions: 1 },
    })
    .toArray();
  const blockedProvisions: { legislationTypeId: string; policyOptionId: string }[] = [];
  for (const bill of activeBillsForProvisions) {
    if (!bill.provisions) continue;
    for (const provision of bill.provisions) {
      if (
        "type" in provision &&
        (provision.type === "tariff" ||
          provision.type === "subsidy" ||
          provision.type === "end_subsidy" ||
          provision.type === "nationalize" ||
          provision.type === "privatize" ||
          provision.type === "designate_strategic_sector" ||
          provision.type === "embargo" ||
          provision.type === "end_embargo")
      ) {
        continue;
      }
      const policyProvision = provision as { legislationTypeId?: string; policyOptionId?: string };
      if (policyProvision.legislationTypeId && policyProvision.policyOptionId) {
        blockedProvisions.push({
          legislationTypeId:
            canonicalizeLegislationTypeId(policyProvision.legislationTypeId) ??
            policyProvision.legislationTypeId,
          policyOptionId: policyProvision.policyOptionId,
        });
      }
    }
  }

  const myVoteMap = new Map<string, { origin: string | null; other: string | null }>();
  if (myCharacterId) {
    for (const bill of bills) {
      myVoteMap.set(bill._id.toString(), {
        origin: bill.votes?.[myCharacterId] ?? null,
        other: bill.otherChamberVotes?.[myCharacterId] ?? null,
      });
    }
  }

  const sponsorIds = [
    ...new Set(bills.flatMap((b) => (b.sponsorId ? [b.sponsorId.toString()] : []))),
  ];
  const sponsorChars =
    sponsorIds.length > 0
      ? await charactersCollection(db)
          .find(
            { _id: { $in: sponsorIds.map((id) => new ObjectId(id)) } },
            { projection: { _id: 1, sequentialId: 1, avatarUrl: 1, userId: 1 } }
          )
          .toArray()
      : [];
  const sponsorMap = new Map(sponsorChars.map((c) => [c._id.toString(), c]));
  const sponsorBorderMap = await fetchBordersByUserIds(
    db,
    sponsorChars.map((c) => c.userId).filter((id): id is NonNullable<typeof id> => Boolean(id))
  );

  const billDisplays: BillDisplay[] = bills.map((bill) => {
    const { origin: originTally, other: otherTally } = nationalBillListTallies(
      bill,
      chamberOfficials,
      countryId,
      lowerKey,
      upperKeyForGet ?? null,
      config
    );
    // On a concurrent bill BOTH chambers are open, so a member of whichever chamber
    // this page is showing may vote — into that chamber's own map. `canVoteOther` was
    // a hardcoded `false`, which would have hidden the vote button from every upper
    // chamber on every one of these bills.
    const canVoteOrigin =
      (bill.status === "active" || (bill.status === "active_both" && chamber === lowerKey)) &&
      isMemberOfViewedChamber;
    const canVoteOther =
      bill.status === "active_both" && chamber !== lowerKey && isMemberOfViewedChamber;
    const partySlug = bill.sponsorParty ?? "";
    const party = partyMap.get(partySlug);
    const firstPolicy = bill.provisions?.find(isPolicyProvision);
    const internationalActionLabel = bill.internationalAction
      ? getInternationalActionLabel(bill.internationalAction)
      : null;
    const internationalActionSummary = bill.internationalAction
      ? getInternationalActionSummary(bill.internationalAction)
      : null;
    const displayProvisions =
      bill.provisions?.map((provision) => {
        if (!isPolicyProvision(provision)) {
          if (provision.type === "corporate_operating_limit") {
            return {
              legislationTypeId: provision.type,
              legislationTypeName: describeCorporateOperatingLimit(provision),
              effectDirection: 0,
              directionLabel: "Center" as const,
              effectTargetLabel: undefined,
            };
          }
          if (provision.type === "embargo" || provision.type === "end_embargo") {
            const embargoLabel = formatEmbargoProvisionLabel(provision);
            return {
              legislationTypeId: provision.type,
              legislationTypeName: embargoLabel.summary,
              effectDirection: 0,
              directionLabel: "Center" as const,
              effectTargetLabel: embargoLabel.description,
            };
          }
          const legislationTypeName =
            provision.type === "tariff"
              ? describeTariffProvision(provision)
              : provision.type === "nationalize"
                ? "Nationalization"
                : provision.type === "privatize"
                  ? "Privatization"
                  : provision.type === "designate_strategic_sector"
                    ? "Strategic-Sector Designation"
                    : provision.type === "international_organization"
                      ? provision.subType === "join"
                        ? "Join Organization"
                        : provision.subType === "fund"
                          ? "Fund Organization"
                          : "Leave Organization"
                      : provision.type === "european_treaty"
                        ? treatyDecisionLabel(provision)
                        : provision.type === "euro_adoption"
                          ? "Currency Adoption"
                          : provision.type === "union_law"
                            ? "Union Law"
                            : provision.type === "electoral_law"
                              ? "Electoral Law"
                              : provision.type === "central_bank_independence"
                                ? "Central Bank Independence"
                                : provision.type === "economic_system_reform"
                                  ? "Economic System Reform"
                                  : provision.type === "constitutional_reform"
                                    ? "Constitutional Reform"
                                    : provision.type === "stimulus_checks"
                                      ? `Stimulus Checks (${describeStimulusChecksProvision(provision)})`
                                      : provision.type === "pac_contribution_law"
                                        ? `PAC Contribution Law (${describePacContributionLawProvision(provision)})`
                                        : // Ahead of the subsidy fallback, which is a catch-all.
                                          provision.type === "declare_war"
                                          ? "Declaration of War"
                                          : provision.type === "join_conflict"
                                            ? "Entry into the Conflict"
                                            : provision.type === "create_department"
                                              ? formatCreateDepartmentLabel(provision)
                                                  .legislationTypeName
                                              : provision.type === "reset_law"
                                                ? provision.titleSnapshot
                                                : provision.type === "upper_chamber_reform"
                                                  ? describeUpperChamberReform(provision.config)
                                                  : describeSubsidyProvision(provision);
          return {
            legislationTypeId: provision.type,
            legislationTypeName,
            ...(provision.type === "reset_law"
              ? {
                  ...v2VotePosition(provision),
                  positionLabel:
                    formatBillPositionLabel(
                      v2VotePosition(provision)?.economic,
                      v2VotePosition(provision)?.social
                    ) ?? undefined,
                }
              : {}),
            effectDirection: 0,
            directionLabel: "Center" as const,
            effectTargetLabel: undefined,
          };
        }

        const legislationType = getLegislationTypeById(
          legislationTypeMap,
          provision.legislationTypeId
        );
        const positionLabel =
          provision.economic != null || provision.social != null
            ? formatBillPositionLabel(provision.economic, provision.social)
            : undefined;
        const policyOption =
          provision.policyOptionId && legislationType?.policyOptions
            ? legislationType.policyOptions.find((option) => option.id === provision.policyOptionId)
            : undefined;
        const optionLabel = policyOption?.explanation ?? policyOption?.name;
        return {
          legislationTypeId:
            canonicalizeLegislationTypeId(provision.legislationTypeId) ??
            provision.legislationTypeId,
          legislationTypeName:
            legislationType?.name ??
            humanizeLegislationTypeId(provision.legislationTypeId) ??
            provision.legislationTypeId,
          effectDirection: provision.effectDirection,
          directionLabel: directionLabel(provision.effectDirection),
          ...(positionLabel ? { positionLabel } : {}),
          effectTargetLabel:
            optionLabel ??
            (legislationType?.effectTarget?.metricId
              ? effectTargetLabelFromMetricId(legislationType.effectTarget.metricId)
              : undefined),
          ...(provision.economic != null &&
            axisRelevant(legislationType, "economic") && { economic: provision.economic }),
          ...(provision.social != null &&
            axisRelevant(legislationType, "social") && { social: provision.social }),
        };
      }) ??
      (bill.internationalAction
        ? [
            {
              legislationTypeId: bill.internationalAction.type,
              legislationTypeName: internationalActionLabel ?? bill.internationalAction.type,
              effectDirection: 0,
              directionLabel: "Center" as const,
              effectTargetLabel: internationalActionSummary ?? undefined,
            },
          ]
        : undefined);
    const firstDisplayProvision = displayProvisions?.[0];
    const headlineLegislationTypeId =
      canonicalizeLegislationTypeId(
        bill.legislationTypeId ?? firstPolicy?.legislationTypeId ?? bill.internationalAction?.type
      ) ??
      firstDisplayProvision?.legislationTypeId ??
      null;
    const headlineLegislationType = getLegislationTypeById(
      legislationTypeMap,
      bill.legislationTypeId ?? firstPolicy?.legislationTypeId
    );
    const headlineDirection = bill.effectDirection ?? firstPolicy?.effectDirection ?? null;
    const headlinePositionLabel =
      firstPolicy && (firstPolicy.economic != null || firstPolicy.social != null)
        ? formatBillPositionLabel(firstPolicy.economic, firstPolicy.social)
        : firstDisplayProvision && "positionLabel" in firstDisplayProvision
          ? (firstDisplayProvision.positionLabel ?? null)
          : null;
    const headlineEffectTargetLabel = (() => {
      if (firstPolicy?.policyOptionId && headlineLegislationType?.policyOptions) {
        const option = headlineLegislationType.policyOptions.find(
          (candidate) => candidate.id === firstPolicy.policyOptionId
        );
        if (option) return option.explanation ?? option.name;
      }
      return headlineLegislationType?.effectTarget?.metricId
        ? effectTargetLabelFromMetricId(headlineLegislationType.effectTarget.metricId)
        : null;
    })();

    return {
      id: bill._id.toString(),
      title: bill.title,
      summary: bill.summary,
      ...(bill.adminProposed ? { adminProposed: true } : {}),
      countryId,
      originChamber: bill.originChamber,
      currentChamber: bill.currentChamber,
      sponsorId: bill.sponsorId?.toString() ?? null,
      sponsorName: bill.sponsorName,
      ...sponsorProfileFields(
        sponsorMap.get(bill.sponsorId?.toString() ?? ""),
        sponsorBorderMap.get(
          sponsorMap.get(bill.sponsorId?.toString() ?? "")?.userId?.toString() ?? ""
        )
      ),
      sponsorParty: partySlug,
      sponsorPartyName: party?.name ?? (partySlug || "Independent"),
      sponsorPartyColor: getPartyHex(partySlug, party?.color),
      status: bill.status,
      votesFor: originTally.for,
      votesAgainst: originTally.against,
      votesAbstain: originTally.abstain,
      totalVotes: originTally.for + originTally.against + originTally.abstain,
      otherChamberVotesFor: otherTally.for,
      otherChamberVotesAgainst: otherTally.against,
      otherChamberVotesAbstain: otherTally.abstain,
      category: bill.category ?? "general",
      legislationTypeId: headlineLegislationTypeId,
      legislationTypeName:
        headlineLegislationType?.name ??
        firstDisplayProvision?.legislationTypeName ??
        humanizeLegislationTypeId(
          bill.legislationTypeId ?? firstPolicy?.legislationTypeId ?? bill.internationalAction?.type
        ) ??
        null,
      effectDirection: headlineDirection,
      directionLabel: headlineDirection != null ? directionLabel(headlineDirection) : null,
      positionLabel: headlinePositionLabel,
      effectTargetLabel:
        headlineEffectTargetLabel ?? firstDisplayProvision?.effectTargetLabel ?? null,
      provisions: displayProvisions,
      proposedAt: bill.proposedAt.toISOString(),
      votingStartedAt: bill.votingStartedAt?.toISOString() ?? null,
      votingEndsAt: bill.votingEndsAt?.toISOString() ?? null,
      votingEndsOnTurn: bill.votingEndsOnTurn ?? null,
      // Was a hardcoded `null` — a literal that derives from nothing, so no status grep
      // could ever find it. A concurrent bill has a real upper-chamber deadline and the
      // UI counts down against it.
      otherChamberVotingEndsAt: bill.otherChamberVotingEndsAt?.toISOString() ?? null,
      otherChamberVotingEndsOnTurn: bill.otherChamberVotingEndsOnTurn ?? null,
      passedAt: bill.passedOriginAt?.toISOString() ?? null,
      enactedAt: bill.enactedAt?.toISOString() ?? null,
      myVote: (myVoteMap.get(bill._id.toString())?.origin ?? null) as
        "for" | "against" | "abstain" | null,
      myOtherChamberVote: (myVoteMap.get(bill._id.toString())?.other ?? null) as
        "for" | "against" | "abstain" | null,
      // On a concurrent bill BOTH chambers are open, so a member of whichever chamber
      // this page is showing may vote — into that chamber's own map. `canVoteOther` was
      // a hardcoded `false`, which would have hidden the vote button from every upper
      // chamber on every one of these bills.
      canVoteOrigin,
      canVoteOther,
      voteShiftPreview: buildVoteShiftPreview({
        provisions: billVotePositions(bill.provisions ?? []),
        ledger: bill.policyShiftLedger,
        characterId: myCharacterId,
        policies: myPolicies,
        previousVote: myCharacterId
          ? chamber !== lowerKey
            ? bill.otherChamberVotes?.[myCharacterId]
            : bill.votes?.[myCharacterId]
          : undefined,
        whippedFrom: myCharacterId
          ? chamber !== lowerKey
            ? bill.otherChamberWhippedFromVote?.[myCharacterId]
            : bill.whippedFromVote?.[myCharacterId]
          : undefined,
        canVote: canVoteOrigin || canVoteOther,
      }),
      requiresExecutiveAction: billRequiresExecutiveAction(bill),
      failedAt: bill.failedAt?.toISOString() ?? null,
      ...(bill.amendmentRevision !== undefined
        ? { amendmentRevision: bill.amendmentRevision }
        : {}),
      ...(bill.pingPongRound !== undefined ? { pingPongRound: bill.pingPongRound } : {}),
    };
  });

  const supplyExpiration = usesNationalOmnibus({ countryId })
    ? await loadNationalSupplyExpirationSummary(db, countryId, undefined, preset)
    : null;

  return {
    bills: billDisplays,
    canPropose,
    adminOverride,
    hasActiveBill,
    blockedProvisions,
    proposalWarnings,
    ...(supplyExpiration ? { supplyExpiration } : {}),
    total,
    page: safePage,
    limit: BILL_PAGE_LIMIT,
  };
}

export async function getNationalBillDetail(
  db: Db,
  billId: string,
  authUser: AuthUser | null
): Promise<BillDetail | null> {
  const bill = await billsCollection(db).findOne({ _id: new ObjectId(billId) });
  if (!bill) return null;

  const { provisionsResolved, legislationTypeName, legacyDirectionLabel, legacyEffectTargetLabel } =
    await resolveBillProvisions(db, bill);

  const country = await resolveBillCountryId(db, bill);
  const preset = await getGameStatePreset(db);
  const { config } = await loadRuntimeCountryOffices(db, country, preset);
  const lowerKey = config.legislature.lowerChamber.key;
  const upperKey = getVotingUpperChamberKey(config);

  let myCharacterId: string | null = null;
  let isHouseMember = false;
  let isSenateMember = false;
  let isPresident = false;
  let canCabinetVote = false;
  let viewerPartyId: string | null = null;
  let viewerCharacterObjectId: ObjectId | null = null;
  let viewerCountryId: CountryId | null = null;
  let viewerPolicies: AxisPositions | undefined;

  if (countryHasFeature("usLib", country)) {
    if (authUser) {
      // Resolve the account's active character: a multi-character player acts
      // as the character they selected, matching the bill list and state bills.
      const viewerCharacter = await getCharacterByUserId(db, authUser.userId);
      if (viewerCharacter) {
        myCharacterId = viewerCharacter._id.toString();
        viewerCharacterObjectId = viewerCharacter._id;
        viewerPartyId = viewerCharacter.party ?? null;
        viewerCountryId = viewerCharacter.countryId ?? null;
        viewerPolicies = viewerCharacter.policies;
        const [officials, presidentOfficial] = await Promise.all([
          electedOfficialsCollection(db)
            .find({
              characterId: viewerCharacter._id,
              officeType: {
                $in: [
                  getOfficeTypeForChamber(country, lowerKey, preset, config),
                  ...(upperKey ? [getOfficeTypeForChamber(country, upperKey, preset, config)] : []),
                ],
              },
              countryId: country,
            })
            .toArray(),
          electedOfficialsCollection(db).findOne({
            characterId: viewerCharacter._id,
            officeType: "president",
            countryId: country,
          }),
        ]);
        isHouseMember = officials.some(
          (official) =>
            official.officeType === getOfficeTypeForChamber(country, lowerKey, preset, config)
        );
        isSenateMember = upperKey
          ? officials.some(
              (official) =>
                official.officeType === getOfficeTypeForChamber(country, upperKey, preset, config)
            )
          : false;
        isPresident = Boolean(presidentOfficial);
      }
    }
  } else if (authUser) {
    // Active character, matching the list path (multi-character accounts).
    const character = await getCharacterByUserId(db, authUser.userId);
    if (character) {
      myCharacterId = character._id.toString();
      viewerCharacterObjectId = character._id;
      viewerPartyId = character.party ?? null;
      viewerCountryId = character.countryId ?? null;
      viewerPolicies = character.policies;
      const officials = await electedOfficialsCollection(db)
        .find({
          characterId: character._id,
          officeType: {
            $in: [
              getOfficeTypeForChamber(country, lowerKey, preset, config),
              ...(upperKey ? [getOfficeTypeForChamber(country, upperKey, preset, config)] : []),
              ...(config.officeTypes.some(
                (office) => office.key === "president" && office.isHeadOfState
              )
                ? ["president"]
                : []),
            ],
          },
          countryId: country,
        })
        .toArray();
      isHouseMember = officials.some(
        (official) =>
          official.officeType === getOfficeTypeForChamber(country, lowerKey, preset, config)
      );
      isSenateMember = upperKey
        ? officials.some(
            (official) =>
              official.officeType === getOfficeTypeForChamber(country, upperKey, preset, config)
          )
        : false;
      isPresident = officials.some((official) => official.officeType === "president");
      if (countryHasFeature("jpLib", country) && bill.status === "cabinet_review") {
        const governmentFormation = await getGovernmentFormationsCollection(db).findOne({
          _id: country,
        });
        const isPrimeMinister = governmentFormation?.pmCharacterId?.equals(character._id) ?? false;
        const cabinetMember = isPrimeMinister
          ? null
          : await cabinetMembersCollection<Document>(db).findOne({
              characterId: character._id,
              countryId: country,
            });
        canCabinetVote = isPrimeMinister || Boolean(cabinetMember);
      }
    }
  }

  if (
    config.legislature.lowerChamber.elected === false ||
    config.legislature.lowerChamber.seats < 1
  ) {
    isHouseMember = false;
    isSenateMember = false;
  }
  const partyMap = await getPartyMap(db, country);
  const allVoteKeys = [
    ...Object.keys(bill.votes ?? {}),
    ...Object.keys(bill.otherChamberVotes ?? {}),
  ];
  const characterVoteIds: string[] = [];
  const nppIds: string[] = [];
  const voteKeyToObjectId = new Map<string, string>();
  for (const voteKey of allVoteKeys) {
    if (voteKey.startsWith("npp_")) {
      const rawId = voteKey.slice(4);
      if (rawId && ObjectId.isValid(rawId)) {
        nppIds.push(rawId);
        voteKeyToObjectId.set(voteKey, rawId);
      }
    } else if (voteKey && ObjectId.isValid(voteKey)) {
      characterVoteIds.push(voteKey);
      voteKeyToObjectId.set(voteKey, voteKey);
    }
  }
  const uniqueCharacterIds = [...new Set(characterVoteIds)];
  const uniqueNppIds = [...new Set(nppIds)];

  const allParties = await politicalPartiesCollection(db)
    .find({ countryId: country })
    .project({ sequentialId: 1, slug: 1 })
    .toArray();
  const slugToSequentialId = new Map<string, string>();
  for (const party of allParties) {
    if (party.slug) slugToSequentialId.set(party.slug, String(party.sequentialId));
  }

  const voterPartyMap = new Map<string, string>();
  const [characters, npps] = await Promise.all([
    uniqueCharacterIds.length > 0
      ? charactersCollection(db)
          .find({ _id: { $in: uniqueCharacterIds.map((id) => new ObjectId(id)) } })
          .project({ _id: 1, party: 1 })
          .toArray()
      : Promise.resolve([]),
    uniqueNppIds.length > 0
      ? nppsCollection(db)
          .find({ _id: { $in: uniqueNppIds.map((id) => new ObjectId(id)) } })
          .project({ _id: 1, party: 1 })
          .toArray()
      : Promise.resolve([]),
  ]);

  const characterPartyMap = new Map(
    characters.map((character) => [character._id.toString(), character.party ?? "independent"])
  );
  const nppPartyMap = new Map(
    npps.map((npp) => {
      const slug = npp.party ?? "independent";
      const resolved = slugToSequentialId.get(slug);
      if (resolved) return [npp._id.toString(), resolved];
      // Slug lookup failed (parties without slug field). Check if the
      // raw party value is already a valid sequentialId for this country
      // — covers NPPs assigned by sequentialId directly.
      if (partyMap.has(slug)) return [npp._id.toString(), slug];
      // Unknown party — use the raw value (will display as-is).
      return [npp._id.toString(), slug];
    })
  );

  for (const [voteKey, objectId] of voteKeyToObjectId) {
    const party = voteKey.startsWith("npp_")
      ? (nppPartyMap.get(objectId) ?? "independent")
      : (characterPartyMap.get(objectId) ?? "independent");
    voterPartyMap.set(voteKey, party);
  }

  const orClauses: Record<string, unknown>[] = [];
  if (uniqueCharacterIds.length > 0) {
    orClauses.push({
      characterId: { $in: uniqueCharacterIds.map((id) => new ObjectId(id)) },
      nppId: null,
    });
  }
  if (uniqueNppIds.length > 0) {
    orClauses.push({ nppId: { $in: uniqueNppIds.map((id) => new ObjectId(id)) } });
  }
  const officials =
    orClauses.length > 0
      ? await electedOfficialsCollection(db)
          .find({
            $or: orClauses,
            // Filter to the bill's own country to prevent cross-country
            // NPP contamination from leaking through the weight map.
            // The buildScopedVoteInputs step below handles null/undefined
            // countryId via the officialCountryId() fallback.
            countryId: { $in: [country] },
          })
          .project<ScopedVoteOfficial>({
            characterId: 1,
            countryId: 1,
            nppId: 1,
            officeType: 1,
            seatsHeld: 1,
          })
          .toArray()
      : [];

  const whipPanel = await buildBillWhipPanelData(db, bill, country, {
    characterId: viewerCharacterObjectId,
    partyId: viewerPartyId,
    viewerCountryId,
    isAdmin: authUser?.isAdmin ?? false,
  });
  const primaryVoteChamberKey = resolvePrimaryVoteChamberKey(bill, lowerKey);
  const originVoteOfficeType = primaryVoteChamberKey
    ? resolveVoteOfficeType(country, primaryVoteChamberKey, lowerKey, config)
    : null;
  const otherVoteOfficeType = resolveVoteOfficeType(
    country,
    resolveOtherVoteChamberKey(bill, upperKey),
    lowerKey,
    config
  );
  const originVoteInputs = buildScopedVoteInputs(
    bill.votes,
    officials,
    originVoteOfficeType ? { countryId: country, officeType: originVoteOfficeType } : null
  );
  const otherVoteInputs = buildScopedVoteInputs(
    bill.otherChamberVotes,
    officials,
    otherVoteOfficeType ? { countryId: country, officeType: otherVoteOfficeType } : null
  );

  // A concluded voting phase has a frozen snapshot: derive per-party breakdown
  // (and headline) from it so a later election cannot recompute the tally.
  // Only an in-progress phase (no snapshot) live-scopes.
  const voteByPartyOrigin = bill.voteSnapshot
    ? buildVotesByParty(
        bill.voteSnapshot.votes,
        voterPartyMap,
        partyMap,
        snapshotWeightMap(bill.voteSnapshot)
      )
    : buildVotesByParty(
        originVoteInputs.votes,
        voterPartyMap,
        partyMap,
        originVoteInputs.weightMap
      );
  const voteByPartyOther = bill.otherChamberVoteSnapshot
    ? buildVotesByParty(
        bill.otherChamberVoteSnapshot.votes,
        voterPartyMap,
        partyMap,
        snapshotWeightMap(bill.otherChamberVoteSnapshot)
      )
    : buildVotesByParty(otherVoteInputs.votes, voterPartyMap, partyMap, otherVoteInputs.weightMap);

  // Read-only per-party whip summary for the chamber now voting: every seated
  // party shows its national whip direction, defaulting to "free vote" when none.
  // A bill that has moved to its second chamber is whipped there, not in the
  // origin chamber; concurrent and veto-override ballots keep the origin view.
  const whipWindowStart = getBillWhipWindowStart(bill);
  const whipChamber =
    bill.status === "active_both" || bill.status === "veto_override"
      ? bill.originChamber
      : (bill.currentChamber ?? bill.originChamber);
  const originWhips = await billWhipsCollection(db)
    .find({
      targetType: "bill",
      targetId: bill._id,
      issuedBy: "nationalParty",
      chamber: whipChamber,
      ...(whipWindowStart ? { createdAt: { $gte: whipWindowStart } } : {}),
    })
    .toArray();
  const whipDirectionByParty = new Map<string, "for" | "against">();
  for (const whip of [...originWhips].sort((a, b) => a.attemptNumber - b.attemptNumber)) {
    whipDirectionByParty.set(whip.partyId, whip.direction);
  }
  const whipParties =
    whipChamber === bill.originChamber
      ? voteByPartyOrigin
      : [
          ...voteByPartyOther,
          ...voteByPartyOrigin.filter((p) => !voteByPartyOther.some((o) => o.party === p.party)),
        ];
  const whipCounts = whipParties.map((p) => ({
    partyId: p.party,
    partyName: p.partyName,
    partyColor: p.partyColor,
    direction: whipDirectionByParty.get(p.party) ?? null,
  }));

  const characterIdsForSequentialLookup: string[] = [];
  if (bill.sponsorId) characterIdsForSequentialLookup.push(bill.sponsorId.toString());
  for (const coSponsor of bill.coSponsors ?? []) {
    characterIdsForSequentialLookup.push(coSponsor.characterId.toString());
  }
  for (const filibuster of bill.filibusterInvocations ?? []) {
    characterIdsForSequentialLookup.push(filibuster.characterId);
  }
  const uniqueLookupIds = [...new Set(characterIdsForSequentialLookup)].filter(
    (id) => id && ObjectId.isValid(id)
  );
  const sequentialIdMap = new Map<string, number>();
  if (uniqueLookupIds.length > 0) {
    const characterDocs = await charactersCollection(db)
      .find(
        { _id: { $in: uniqueLookupIds.map((id) => new ObjectId(id)) } },
        { projection: { _id: 1, sequentialId: 1 } }
      )
      .toArray();
    for (const character of characterDocs) {
      if (character.sequentialId != null) {
        sequentialIdMap.set(character._id.toString(), character.sequentialId);
      }
    }
  }

  // Per-chamber seat-weighted veto override tally (US presidential veto only).
  // Recomputed from current seat holders so the displayed numbers match the
  // enactment rule (2/3 of each chamber's SEATS), independent of the running
  // combined vetoOverrideVotesFor/Against aggregate.
  let overrideDisplay: OverrideChamberDisplay | null = null;
  const hasOverrideActivity =
    bill.vetoOverrideVotes != null ||
    bill.overrideVotingEndsAt != null ||
    bill.overrideEnactedAt != null ||
    bill.overrideFailedAt != null;
  if (bill.overrideDisplaySnapshot) {
    // A resolved override has a frozen per-chamber display — use it so a later
    // election cannot recompute (and collapse) the historical override.
    overrideDisplay = bill.overrideDisplaySnapshot;
  } else if (hasOverrideActivity && upperKey != null) {
    const overrideOfficials = await electedOfficialsCollection(db)
      .find({ officeType: { $in: ["house", "senate"] }, countryId: country })
      .project<ScopedVoteOfficial>({
        characterId: 1,
        countryId: 1,
        nppId: 1,
        officeType: 1,
        seatsHeld: 1,
      })
      .toArray();
    overrideDisplay = buildOverrideDisplay(
      bill.vetoOverrideVotes,
      buildChamberSeatMap(overrideOfficials)
    );
  }

  const detail = billToDetail(
    bill,
    country,
    partyMap,
    legislationTypeName,
    provisionsResolved,
    legacyDirectionLabel,
    legacyEffectTargetLabel,
    myCharacterId,
    isHouseMember,
    isSenateMember,
    isPresident,
    voteByPartyOrigin,
    voteByPartyOther,
    whipPanel,
    sequentialIdMap,
    canCabinetVote,
    lowerKey,
    upperKey,
    overrideDisplay
  ) as BillDetail;
  // Cabinet review votes never move positions, so no preview there.
  const previewChamberOpen = bill.status !== "cabinet_review";
  const voteShiftPreview = buildVoteShiftPreview({
    provisions: billVotePositions(bill.provisions ?? []),
    ledger: bill.policyShiftLedger,
    characterId: myCharacterId,
    policies: viewerPolicies,
    previousVote: myCharacterId
      ? detail.canVoteOther
        ? bill.otherChamberVotes?.[myCharacterId]
        : bill.votes?.[myCharacterId]
      : undefined,
    whippedFrom: myCharacterId
      ? detail.canVoteOther
        ? bill.otherChamberWhippedFromVote?.[myCharacterId]
        : bill.whippedFromVote?.[myCharacterId]
      : undefined,
    canVote: previewChamberOpen && (detail.canVoteOrigin || detail.canVoteOther),
  });
  const [ukGovernment, ukClock] =
    isUkConfidenceCountry(country) && (viewerCharacterObjectId || bill.confidenceDesignation)
      ? await Promise.all([
          getGovernmentFormationsCollection(db).findOne({ _id: "UK", status: "formed" }),
          gameStateCollection(db).findOne(
            { _id: "current" },
            { projection: { currentTurn: 1, isProcessing: 1, processingTargetTurn: 1 } }
          ),
        ])
      : [null, null];
  const designation = bill.confidenceDesignation;
  const confidenceMatterActive = Boolean(
    designation &&
    bill.status === "active" &&
    ukGovernment?.pmCharacterId?.equals(designation.pmCharacterId) &&
    ukGovernment.formedAt?.getTime() === designation.formedAt.getTime() &&
    ukGovernment.formedTurn === designation.formedTurn
  );
  const floorChamber = pendingFloorChamber(bill);
  const [floorLeader, omnibusExtras, enrichedSupplyStatement] = await Promise.all([
    floorChamber && viewerCharacterObjectId
      ? seatedPlayerFloorLeader(db, floorChamber)
      : Promise.resolve(null),
    resolveOmnibusBillDetailExtras(
      db,
      bill,
      country,
      viewerCharacterObjectId,
      Boolean(authUser?.isAdmin)
    ),
    detail.supplyStatement
      ? enrichSupplyStatementWithBonuses(db, { countryId: country }, detail.supplyStatement)
      : Promise.resolve(undefined),
  ]);
  const budgetProfile =
    bill.category === "appropriations" && usesNationalOmnibus({ countryId: country })
      ? resolveNationalBudgetProfile(country, config)
      : undefined;
  return {
    ...detail,
    ...(enrichedSupplyStatement ? { supplyStatement: enrichedSupplyStatement } : {}),
    ...(budgetProfile ? { budgetProfile } : {}),
    whipCounts,
    voteShiftPreview,
    canAmendOmnibus: omnibusExtras.canAmendOmnibus,
    ...(omnibusExtras.amendOmnibusBlockedReason
      ? { amendOmnibusBlockedReason: omnibusExtras.amendOmnibusBlockedReason }
      : {}),
    ...(omnibusExtras.supplyExpiration ? { supplyExpiration: omnibusExtras.supplyExpiration } : {}),
    confidenceMatter: Boolean(bill.confidenceDesignation),
    confidenceMatterActive,
    canDesignateConfidence: Boolean(
      ukGovernment?.formedAt &&
      ukGovernment.pmCharacterId?.equals(viewerCharacterObjectId) &&
      isHouseMember &&
      ukClock &&
      !ukClock.isProcessing &&
      ukClock.processingTargetTurn == null &&
      bill.votingEndsOnTurn != null &&
      bill.votingEndsOnTurn - ukClock.currentTurn >= 1 &&
      !isVotingDeadlinePassed(
        bill.votingEndsAt,
        new Date(),
        bill.votingEndsOnTurn,
        ukClock.currentTurn
      ) &&
      bill.status === "active" &&
      bill.currentChamber === "commons" &&
      !bill.confidenceDesignation
    ),
    awaitingFloorLeadership: !!floorChamber,
    canOpenFloorVote: !!floorLeader && floorLeader.equals(viewerCharacterObjectId),
  };
}
