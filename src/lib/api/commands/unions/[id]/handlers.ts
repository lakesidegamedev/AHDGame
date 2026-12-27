/**
 * GET /api/unions/[id]: union detail plus CorporateSectors matching its
 * (countryId, sectorType) scope. Read-only, no auth; gated on
 * so live union data is not served when the
 * feature is disabled.
 */
import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporations";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { reconcileUnionOwnerCache } from "@/lib/unions/unionReconciliation";
import {
  isUnionLeadershipElectionOpen,
  LEADERSHIP_ELECTION_MIN_STRENGTH,
  ORGANIZE_ACTION_COST,
  ORGANIZE_STRENGTH_GAIN,
  unionStrength,
} from "@/lib/unions/unionEconomy";
import {
  ORGANIZE_SECTOR_ACTION_COST,
  ORGANIZE_SECTOR_TREASURY_COST,
  RAID_APPROVAL_EDGE_REQUIRED,
} from "@/lib/unions/commands/organizeSector";
import {
  UNDERGROUND_ACTION_COST,
  UNDERGROUND_MASS_STRENGTH_GAIN,
  UNDERGROUND_QUIET_STRENGTH_GAIN,
  undergroundHeatText,
  undergroundStatus,
  undergroundStrength,
} from "@/lib/unions/underground";
import { genericUnionName } from "@/lib/unions/unionNames";
import { getCachedGameStateCore } from "@/lib/gameState";
import { unionStrikeBlockReason } from "@/lib/unions/unionEconomy";
import { isUnionsBanned } from "@/lib/labour/unionLaws";
import { buildActiveNationalBillFilter } from "@/lib/legislature/nationalBillScope";
import { NATIONAL_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import {
  buildBargainingEscalationPlan,
  getBargainingMediationAvailability,
  isCollectiveAgreementActive,
} from "@/lib/unions/bargaining";
import {
  bargainingMacroInputs,
  bargainingPairKey,
  costOfLivingByState,
  employerBargainingOpenBlockedReason,
  loadBargainingLastEnded,
} from "@/lib/unions/commands/bargaining";
import { buildRatificationView, ratificationBlockReason } from "@/lib/unions/ratification";
import type { BargainingRatificationBallot } from "@/lib/db/types/union";
import { getAuthUserWithCharacter } from "@/lib/auth";
import type { PensionScheme } from "@/lib/db/types/pensionScheme";
import {
  describeFundingBand,
  pensionFundingBand,
  pensionFundingRatio,
  pensionSchemeAssetsAnchor,
} from "@/lib/pensions/rules";
import {
  averageAnnualWage,
  duesIncomePerTurn,
  maxDuesForWage,
  servicesCostPerTurn,
  unionApproval,
  unionMembers,
} from "@/lib/unions/unionDues";
import { paidUnionServices } from "@/lib/unions/rules";
import { normalizeServiceIds } from "@/lib/unions/unionServices";
import { clampPoliticalContributionPct } from "@/lib/unions/unionPoliticalContributions";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { billsCollection } from "@/lib/db/repositories/bills";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { unionOrganizersCollection } from "@/lib/db/repositories/unionOrganizers";
import { unionEndorsementsCollection } from "@/lib/db/repositories/unionEndorsements";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import type { Union, UnionCandidateEndorsement, UnionEndorsement } from "@/lib/db/types/union";
import { computeUnionMembershipStrength } from "@/lib/unions/rules/candidateEndorsements";
import { bargainingCampaignsCollection } from "@/lib/db/repositories/bargainingCampaigns";
import { collectiveAgreementsCollection } from "@/lib/db/repositories/collectiveAgreements";
import { bargainingRatificationBallotsCollection } from "@/lib/db/repositories/bargainingRatificationBallots";
import { pensionSchemesCollection } from "@/lib/db/repositories/pensionSchemes";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid union ID");
    }
    const db = await getDb();
    const union = await unionsCollection(db).findOne({ _id: new ObjectId(id) });
    if (!union) {
      return errorResponse(404, "Union not found");
    }

    // Code-review fix #8: self-heal a desynced Character.unionLeaderOf cache
    // on read, rather than leaving it permanently stale.
    await reconcileUnionOwnerCache(db, union);

    const [
      sectors,
      allUnionEndorsements,
      activeBills,
      gameState,
      activeAgreements,
      bargainingCampaigns,
      pensionScheme,
    ] = await Promise.all([
      corporateSectorsCollection(db)
        .find(
          { countryId: union.countryId, sectorType: union.sectorType },
          {
            projection: {
              corporationId: 1,
              stateId: 1,
              wageLevel: 1,
              workers: 1,
              unionization: 1,
              workerExpectationIndex: 1,
              wagePerWorker: 1,
              representingUnionId: 1,
              strikeStartedAtTurn: 1,
              strikeCooldownUntilTurn: 1,
            },
          }
        )
        .toArray(),
      unionEndorsementsCollection<UnionEndorsement | UnionCandidateEndorsement>(db)
        .find({ unionId: union._id })
        .sort({ createdAt: -1 })
        .limit(200)
        .toArray(),
      billsCollection(db)
        .find(buildActiveNationalBillFilter(union.countryId, NATIONAL_TERMINAL_STATUSES), {
          projection: { title: 1, status: 1, proposedAt: 1 },
        })
        .sort({ proposedAt: -1 })
        .limit(100)
        .toArray(),
      getCachedGameStateCore(db),
      collectiveAgreementsCollection(db)
        .find(
          { unionId: union._id, status: "active" },
          {
            projection: {
              employerCorporationId: 1,
              sectorIds: 1,
              wageLevel: 1,
              startsAtTurn: 1,
              expiresAtTurn: 1,
              noStrikeUntilTurn: 1,
            },
          }
        )
        .toArray(),
      bargainingCampaignsCollection(db)
        .find({ unionId: union._id })
        .sort({ updatedAt: -1 })
        .limit(50)
        .toArray(),
      pensionSchemesCollection<PensionScheme>(db).findOne({ unionId: union._id }),
    ]);
    const endorsements = allUnionEndorsements.filter(
      (row): row is UnionEndorsement => !("kind" in row && row.kind === "candidate")
    );
    const candidateEndorsementRows = allUnionEndorsements
      .filter((row): row is UnionCandidateEndorsement => "kind" in row && row.kind === "candidate")
      .sort(
        (a, b) =>
          (b.endorsedTurn ?? 0) - (a.endorsedTurn ?? 0) ||
          new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime()
      )
      .slice(0, 30);
    const currentTurn = gameState?.currentTurn ?? 0;

    // A8 phase 2: the funding ratio is TOTAL assets over liabilities, and total
    // assets are cash plus the marked value of the scheme's index-fund units.
    // Computed once here rather than inline four times, so the surface cannot
    // drift from the rule the top-up charge uses.
    const pensionSchemeView = pensionScheme
      ? (() => {
          const totalAssetsAnchor = pensionSchemeAssetsAnchor(pensionScheme);
          const fundingRatio = pensionFundingRatio(
            totalAssetsAnchor,
            pensionScheme.liabilitiesAnchor
          );
          const band = pensionFundingBand(fundingRatio);
          return {
            /** Cash only. `totalAssetsAnchor` is the number the ratio is built on. */
            assetsAnchor: pensionScheme.assetsAnchor,
            investedValueAnchor: pensionScheme.investedValueAnchor ?? 0,
            totalAssetsAnchor,
            liabilitiesAnchor: pensionScheme.liabilitiesAnchor,
            benefitsInPaymentAnchor: pensionScheme.benefitsInPaymentAnchor ?? 0,
            totalContributionsAnchor: pensionScheme.totalContributionsAnchor,
            totalTopUpsAnchor: pensionScheme.totalTopUpsAnchor,
            totalInvestedAnchor: pensionScheme.totalInvestedAnchor ?? 0,
            totalBenefitsPaidAnchor: pensionScheme.totalBenefitsPaidAnchor ?? 0,
            totalBenefitsUnpaidAnchor: pensionScheme.totalBenefitsUnpaidAnchor ?? 0,
            lastBenefitCutFraction: pensionScheme.lastBenefitCutFraction ?? 0,
            fundingRatio,
            band,
            explanation: describeFundingBand(band),
          };
        })()
      : null;
    const liveAgreements = activeAgreements.filter((agreement) =>
      isCollectiveAgreementActive(agreement, currentTurn)
    );
    const protectedSectorIds = new Set(
      liveAgreements
        .filter((agreement) => currentTurn < agreement.noStrikeUntilTurn)
        .flatMap((agreement) => agreement.sectorIds.map((sectorId) => sectorId.toString()))
    );
    // Player suggestion #93: a banned country's unions are frozen. Match the
    // list surfaces (`/api/unions/leaderboard`). A union seeded while a ban
    // was already enacted carries no `suspended` flag of its own, so the
    // country's budget flag is the source of truth either way.
    const suspended = union.suspended === true || (await isUnionsBanned(db, union.countryId));

    // Ratification ballots for the campaigns on this page. The route is public,
    // so the viewer is resolved optionally: an organizer sees their own weight
    // and their own ballot, everyone else sees only the tally. Same shape the
    // leadership vote route uses.
    const ratifyingCampaignIds = bargainingCampaigns
      .filter((campaign) => campaign.ratification)
      .map((campaign) => campaign._id);
    const [ratificationBallots, viewer] = await Promise.all([
      ratifyingCampaignIds.length
        ? bargainingRatificationBallotsCollection<BargainingRatificationBallot>(db)
            .find({ campaignId: { $in: ratifyingCampaignIds } })
            .toArray()
        : Promise.resolve([]),
      getAuthUserWithCharacter().catch(() => null),
    ]);
    const viewerCharacterId = viewer?.character?._id ?? null;
    // Public union detail cannot reveal a cell's strength or exposure.
    // Any domestic character may start a drive; existing organizers and the
    // union's player leader may read the cell's vague status.
    const canOrganizeUnderground = viewer?.character?.countryId === union.countryId;
    const viewerIsOrganizer =
      canOrganizeUnderground && viewerCharacterId
        ? await unionOrganizersCollection(db).findOne({
            unionId: union._id,
            characterId: viewerCharacterId,
            undergroundStrength: { $gt: 0 },
          })
        : null;
    const canSeeUnderground =
      !!viewerIsOrganizer ||
      !!(
        canOrganizeUnderground &&
        viewerCharacterId &&
        union.ownerType !== "npp" &&
        union.ownerId?.toString() === viewerCharacterId.toString()
      );

    const corpIds = [...new Set(sectors.map((s) => s.corporationId.toString()))].map(
      (s) => new ObjectId(s)
    );
    const representingUnionIds = [
      ...new Set(
        sectors.flatMap((s) => (s.representingUnionId ? [s.representingUnionId.toString()] : []))
      ),
    ].map((id) => new ObjectId(id));
    const billIds = endorsements.map((e) => e.billId);
    const [
      corps,
      representingUnions,
      bargainingMacro,
      lastEndedByPair,
      bargainingCostOfLiving,
      bills,
      candidateEndorsementPayload,
    ] = await Promise.all([
      corpIds.length
        ? corporationsCollection(db)
            .find({ _id: { $in: corpIds } }, { projection: { name: 1 } })
            .toArray()
        : Promise.resolve([]),
      representingUnionIds.length
        ? unionsCollection(db)
            .find({ _id: { $in: representingUnionIds } }, { projection: { name: 1, approval: 1 } })
            .toArray()
        : Promise.resolve([]),
      bargainingMacroInputs(db, union.countryId),
      loadBargainingLastEnded(db, [union._id]),
      costOfLivingByState(db, sectors),
      billIds.length
        ? billsCollection(db)
            .find({ _id: { $in: billIds } }, { projection: { title: 1 } })
            .toArray()
        : Promise.resolve([]),
      buildUnionCandidateEndorsementPayload(db, union, sectors, candidateEndorsementRows),
    ]);
    const unionNameById = new Map(representingUnions.map((u) => [u._id.toString(), u.name]));
    const unionApprovalById = new Map(
      representingUnions.map((u) => [u._id.toString(), unionApproval(u)])
    );
    const corpNameById = new Map(corps.map((c) => [c._id.toString(), c.name]));
    const sectorsByCorporation = new Map<string, typeof sectors>();
    for (const sector of sectors) {
      const key = sector.corporationId.toString();
      const group = sectorsByCorporation.get(key) ?? [];
      group.push(sector);
      sectorsByCorporation.set(key, group);
    }
    const openCampaignByEmployer = new Map(
      bargainingCampaigns
        .filter((campaign) => campaign.status === "negotiating" || campaign.status === "dispute")
        .map((campaign) => [campaign.employerCorporationId.toString(), campaign])
    );
    const agreementByEmployer = new Map(
      liveAgreements.map((agreement) => [agreement.employerCorporationId.toString(), agreement])
    );
    const billTitleById = new Map(bills.map((b) => [b._id!.toString(), b.title]));
    const stanceByBillId = new Map(
      endorsements.map((endorsement) => [endorsement.billId.toString(), endorsement.stance])
    );

    // Union dues v1: dues/services/approval are only ever priced against
    // sectors this union actually REPRESENTS (`representingUnionId` on the
    // sector), a strict subset of `sectors` above (which is every sector
    // matching the industry, still needed for bargaining/employer listings).
    const representedSectors = sectors.filter(
      (s) => s.representingUnionId?.toString() === union._id.toString()
    );
    const members = unionMembers(representedSectors);
    const annualWage = averageAnnualWage(representedSectors);
    const maxDuesPerWorkerAnnual = maxDuesForWage(annualWage);
    const duesPerWorkerAnnual = Math.min(
      Math.max(0, union.duesPerWorkerAnnual ?? 0),
      maxDuesPerWorkerAnnual
    );
    const activeServices = normalizeServiceIds(union.activeServices);
    const representedHeadcount = representedSectors.reduce((sum, s) => sum + (s.workers ?? 0), 0);

    const response = NextResponse.json({
      union: {
        id: union._id.toString(),
        name: union.name ?? genericUnionName(union.countryId, union.sectorType),
        logoUrl: union.logoUrl ?? null,
        ownerType: union.ownerType ?? "character",
        countryId: union.countryId,
        countryName: COUNTRY_CONFIGS[union.countryId]?.name ?? union.countryId,
        sectorType: union.sectorType,
        sectorLabel: OPERATING_SECTOR_TYPE_LABELS[union.sectorType] ?? union.sectorType,
        ownerId: union.ownerId?.toString() ?? null,
        pendingLeaderCharacterId: union.pendingLeaderCharacterId?.toString() ?? null,
        electionOpen: isUnionLeadershipElectionOpen(union),
        leadershipElectionMinStrength: LEADERSHIP_ELECTION_MIN_STRENGTH,
        strength: unionStrength(union),
        organizeActionCost: ORGANIZE_ACTION_COST,
        organizeStrengthGain: ORGANIZE_STRENGTH_GAIN,
        // Targeted sector drives quote their own action/treasury price, separate
        // from the rank-and-file organize drive above.
        organizeSectorActionCost: ORGANIZE_SECTOR_ACTION_COST,
        organizeSectorTreasuryCost: ORGANIZE_SECTOR_TREASURY_COST,
        raidApprovalEdgeRequired: RAID_APPROVAL_EDGE_REQUIRED,
        treasury: union.treasury,
        // Union dues v1, replaces `membershipPressure`. `members` is a real
        // headcount (workers in represented sectors), `approval` is what
        // anchors unionization drift in those sectors.
        members,
        approval: unionApproval(union),
        duesPerWorkerAnnual,
        // The dues and services panels price everything as a fraction of the
        // member-weighted annual wage, so they need the wage itself, not just
        // the ceiling derived from it. Without this the dues slider has no
        // scale to render against and disables itself.
        annualWage,
        maxDuesPerWorkerAnnual,
        duesIncomePerTurn: duesIncomePerTurn(members, duesPerWorkerAnnual),
        activeServices,
        paidServices: paidUnionServices(
          { ...union, suspended, ownerId: union.ownerId?.toString() ?? null },
          currentTurn
        ),
        servicesCostPerTurn: servicesCostPerTurn(members, annualWage, activeServices),
        politicalContributionPct: clampPoliticalContributionPct(union.politicalContributionPct),
        foundedByCharacterId: union.foundedByCharacterId?.toString() ?? null,
        demandedWageLevel: union.demandedWageLevel,
        suspended,
        // Illicit unions under ban: the shadow snapshot labor organizes
        // through. Exact heat never leaves the server; the UI renders only
        // the vague bracket. Null while legal, so the page cannot render a
        // dead underground panel next to the live organize loop.
        underground:
          suspended && canOrganizeUnderground
            ? {
                strength: canSeeUnderground ? undergroundStrength(union) : null,
                status: canSeeUnderground ? undergroundStatus(union, currentTurn) : null,
                heatText: canSeeUnderground ? undergroundHeatText(union) : null,
                exposedUntilTurn: canSeeUnderground ? (union.exposedUntilTurn ?? null) : null,
                actionCost: UNDERGROUND_ACTION_COST,
                quietGain: UNDERGROUND_QUIET_STRENGTH_GAIN,
                massGain: UNDERGROUND_MASS_STRENGTH_GAIN,
              }
            : null,
        currentTurn,
      },
      sectors: sectors.map((s) => ({
        sectorId: s._id.toString(),
        corporationId: s.corporationId.toString(),
        corporationName: corpNameById.get(s.corporationId.toString()) ?? "Unknown",
        stateId: s.stateId,
        wageLevel: s.wageLevel ?? 1,
        workers: s.workers ?? 0,
        wageGap:
          union.demandedWageLevel == null
            ? null
            : Math.round(Math.max(0, union.demandedWageLevel - (s.wageLevel ?? 1)) * 1000) / 1000,
        unionization: s.unionization ?? 0,
        // Union dues v1: which union (if any) currently holds this sector,
        // may be this union, a rival, or null (unrepresented, an
        // organize-sector target). See `POST .../organize-sector`.
        representingUnionId: s.representingUnionId?.toString() ?? null,
        representingUnionName: s.representingUnionId
          ? (unionNameById.get(s.representingUnionId.toString()) ?? null)
          : null,
        representingUnionApproval: s.representingUnionId
          ? (unionApprovalById.get(s.representingUnionId.toString()) ?? null)
          : null,
        strikeActive: s.strikeStartedAtTurn != null,
        strikeCooldownUntilTurn: s.strikeCooldownUntilTurn ?? null,
        strikeBlockReason: unionStrikeBlockReason(s, currentTurn, protectedSectorIds),
      })),
      // Union-wide membership: covered headcount over shops this union
      // actually represents, not every shop in the industry. Density is
      // members / that represented workforce.
      workforce: {
        totalWorkers: Math.round(representedHeadcount),
        unionizedWorkers: members,
        density: representedHeadcount > 0 ? members / representedHeadcount : 0,
      },
      // No union-wide strike preview: strikes are only callable via campaign-scoped escalationPreview entries below, built from the same strikeCallCost and STRIKE_CALL_MIN_UNIONIZATION.
      agreements: liveAgreements.map((agreement) => ({
        agreementId: agreement._id.toString(),
        employerCorporationId: agreement.employerCorporationId.toString(),
        sectorIds: agreement.sectorIds.map((sectorId) => sectorId.toString()),
        wageLevel: agreement.wageLevel,
        startsAtTurn: agreement.startsAtTurn,
        expiresAtTurn: agreement.expiresAtTurn,
        noStrikeUntilTurn: agreement.noStrikeUntilTurn,
      })),
      employerOptions: [...sectorsByCorporation.entries()]
        .map(([corporationId, locals]) => {
          const agreement = agreementByEmployer.get(corporationId);
          const openCampaign = openCampaignByEmployer.get(corporationId);
          return {
            corporationId,
            corporationName: corpNameById.get(corporationId) ?? "Unknown",
            localCount: locals.length,
            averageWageLevel:
              locals.reduce((sum, local) => sum + (local.wageLevel ?? 1), 0) / locals.length,
            averageUnionization:
              locals.reduce((sum, local) => sum + (local.unionization ?? 0), 0) / locals.length,
            openCampaignId: openCampaign?._id.toString() ?? null,
            agreementExpiresAtTurn: agreement?.expiresAtTurn ?? null,
            agreementWageLevel: agreement?.wageLevel ?? null,
            agreementNoStrikeUntilTurn: agreement?.noStrikeUntilTurn ?? null,
            openBlockedReason: employerBargainingOpenBlockedReason({
              hasOpenCampaign: openCampaign != null,
              agreementExpiresAtTurn: agreement?.expiresAtTurn ?? null,
              lastEndedAtTurn:
                lastEndedByPair.get(bargainingPairKey(union._id, new ObjectId(corporationId))) ??
                null,
              currentTurn,
              locals,
              treasury: union.treasury,
              laborTightness: bargainingMacro.laborTightness,
              lawSupport: bargainingMacro.lawSupport,
              costOfLivingByState: bargainingCostOfLiving,
            }),
          };
        })
        .sort((a, b) => {
          const aOpen = a.openBlockedReason == null ? 0 : 1;
          const bOpen = b.openBlockedReason == null ? 0 : 1;
          if (aOpen !== bOpen) return aOpen - bOpen;
          return a.corporationName.localeCompare(b.corporationName);
        }),
      // A8: the union's pension scheme, absent entirely when it has never
      // bargained one. Absence is the honest record that it never won a pension,
      // rather than a row of zeroes that looks like a scheme with no money.
      pensionScheme: pensionSchemeView,
      bargainingCampaigns: bargainingCampaigns.map((campaign) => {
        const mediationAvailability = getBargainingMediationAvailability(campaign, currentTurn);
        // The union goes in so the preview carries the same refusals the
        // escalate command applies, notably the union-wide strike cooldown.
        const escalationPlan = buildBargainingEscalationPlan(campaign, sectors, currentTurn, union);
        return {
          campaignId: campaign._id.toString(),
          employerCorporationId: campaign.employerCorporationId.toString(),
          employerName:
            corpNameById.get(campaign.employerCorporationId.toString()) ?? "Unknown employer",
          status: campaign.status,
          escalationLevel: campaign.escalationLevel,
          // Always sent, whether or not there is a further level to escalate to,
          // so the panel never has to compute money the server owns.
          heldUpkeepPerTurn: escalationPlan.heldUpkeepPerTurn,
          escalationPreview: escalationPlan.nextLevel
            ? {
                nextLevel: escalationPlan.nextLevel,
                supportRequired: escalationPlan.supportRequired,
                cashCost: escalationPlan.cashCost,
                upkeepPerTurn: escalationPlan.upkeepPerTurn,
                strikeCooldownUntilTurn: escalationPlan.strikeCooldownUntilTurn,
                blockedReason: escalationPlan.blockedReason,
                newStrikeLocalCount: escalationPlan.newStrikeLocals.length,
                targetLocals: escalationPlan.affectedLocals.map((local) => ({
                  sectorId: local._id.toString(),
                  stateId: local.stateId,
                })),
              }
            : null,
          mediation: campaign.mediation ?? null,
          mediationAvailable: mediationAvailability.available,
          mediationUnavailableReason: mediationAvailability.reason,
          ratification: campaign.ratification
            ? buildRatificationView(
                campaign.ratification,
                ratificationBallots.filter((ballot) => ballot.campaignId.equals(campaign._id)),
                viewerCharacterId
              )
            : null,
          ratificationBlockedReason: ratificationBlockReason(campaign, currentTurn),
          currentOffer: campaign.currentOffer,
          offers: campaign.offers,
          mandate: campaign.mandate,
          sectorCount: campaign.sectorIds.length,
          startedAtTurn: campaign.startedAtTurn,
          deadlineTurn: campaign.deadlineTurn,
          lastActionTurn: campaign.lastActionTurn,
          disputeStartedAtTurn: campaign.disputeStartedAtTurn ?? null,
          mediationAvailableTurn: mediationAvailability.availableTurn,
          endedAtTurn: campaign.endedAtTurn ?? null,
        };
      }),
      actionableBills: activeBills.map((bill) => ({
        billId: bill._id.toString(),
        billTitle: bill.title,
        status: bill.status,
        stance: stanceByBillId.get(bill._id.toString()) ?? null,
      })),
      endorsements: endorsements.map((e) => ({
        billId: e.billId.toString(),
        billTitle: billTitleById.get(e.billId.toString()) ?? "Unknown bill",
        stance: e.stance,
        createdAt: e.createdAt,
      })),
      ...candidateEndorsementPayload,
    });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}

async function buildUnionCandidateEndorsementPayload(
  db: Db,
  union: Pick<Union, "_id" | "countryId"> & { strength?: number },
  sectors: readonly {
    representingUnionId?: ObjectId | null;
    workers?: number;
    unionization?: number;
  }[],
  candidateEndorsementRows: UnionCandidateEndorsement[]
) {
  const heldSectors = sectors.filter((s) => s.representingUnionId?.equals(union._id));
  const totalWorkers = heldSectors.reduce((sum, s) => sum + Math.max(0, s.workers ?? 0), 0);
  const avgUnionization =
    totalWorkers > 0
      ? heldSectors.reduce(
          (sum, s) => sum + Math.max(0, s.workers ?? 0) * (s.unionization ?? 0),
          0
        ) / totalWorkers
      : heldSectors.length > 0
        ? heldSectors.reduce((sum, s) => sum + (s.unionization ?? 0), 0) / heldSectors.length
        : 20;
  const membershipStrength = computeUnionMembershipStrength({
    totalWorkers,
    avgUnionization,
    unionStrength: union.strength ?? 0,
  });

  const [activeElections, parties] = await Promise.all([
    electionsCollection(db)
      .find(
        { countryId: union.countryId, status: { $in: ["active", "upcoming"] } },
        { projection: { _id: 1, electionType: 1, state: 1, electionYear: 1 } }
      )
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray()
      .catch(() => []),
    politicalPartiesCollection(db)
      .find({ countryId: union.countryId }, { projection: { sequentialId: 1, name: 1 } })
      .toArray()
      .catch(() => []),
  ]);

  const partyNameById = new Map(parties.map((p) => [String(p.sequentialId), p.name]));
  const electionIds = activeElections.map((e) => e._id);
  const activeElectionIdSet = new Set(electionIds.map((id) => id.toString()));
  const missingEndorsedElectionIds = [
    ...new Map(
      candidateEndorsementRows
        .map((row) => row.electionId)
        .filter((id) => !activeElectionIdSet.has(id.toString()))
        .map((id) => [id.toString(), id])
    ).values(),
  ];
  const [extraElectionDocs, activeCandidates] = await Promise.all([
    missingEndorsedElectionIds.length > 0
      ? electionsCollection(db)
          .find(
            { _id: { $in: missingEndorsedElectionIds } },
            { projection: { _id: 1, electionType: 1, state: 1, electionYear: 1 } }
          )
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
    electionIds.length > 0
      ? electionCandidatesCollection(db)
          .find(
            { electionId: { $in: electionIds }, status: "active" },
            {
              projection: {
                _id: 1,
                electionId: 1,
                characterId: 1,
                nppId: 1,
                characterName: 1,
                party: 1,
              },
            }
          )
          .limit(200)
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
  ]);
  const electionDocs = [...activeElections, ...extraElectionDocs];

  const charIds = activeCandidates
    .map((c) => c.characterId)
    .filter((id): id is ObjectId => Boolean(id));
  const nppIds = activeCandidates.map((c) => c.nppId).filter((id): id is ObjectId => Boolean(id));
  const [candChars, candNpps] = await Promise.all([
    charIds.length > 0
      ? charactersCollection(db)
          .find({ _id: { $in: charIds } }, { projection: { _id: 1, name: 1, policies: 1 } })
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
    nppIds.length > 0
      ? nppsCollection(db)
          .find({ _id: { $in: nppIds } }, { projection: { _id: 1, name: 1, policies: 1 } })
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
  ]);
  const charById = new Map(candChars.map((c) => [c._id.toString(), c]));
  const nppById = new Map(candNpps.map((n) => [n._id.toString(), n]));

  const formatElectionLabel = (doc?: {
    electionType?: string;
    state?: string;
    electionYear?: number;
  }) => {
    if (!doc) return "Election";
    const typeLabel = String(doc.electionType ?? "election").replaceAll("_", " ");
    const yearPrefix = doc.electionYear ? `${doc.electionYear} ` : "";
    return doc.state ? `${yearPrefix}${doc.state} ${typeLabel}` : `${yearPrefix}${typeLabel}`;
  };
  const electionLabelById = new Map(
    electionDocs.map((doc) => [doc._id.toString(), formatElectionLabel(doc)])
  );

  const candidatesByElection = new Map<
    string,
    Array<{
      candidateId: string;
      candidateName: string;
      partyName: string;
      economicPosition: number;
    }>
  >();
  for (const cand of activeCandidates) {
    const key = cand.electionId.toString();
    const char = cand.characterId ? charById.get(cand.characterId.toString()) : undefined;
    const npp = cand.nppId ? nppById.get(cand.nppId.toString()) : undefined;
    const candidateName = char?.name ?? npp?.name ?? cand.characterName ?? "Candidate";
    const economicPosition =
      typeof char?.policies?.economic === "number"
        ? char.policies.economic
        : typeof npp?.policies?.economic === "number"
          ? npp.policies.economic
          : 0;
    const list = candidatesByElection.get(key) ?? [];
    list.push({
      candidateId: cand._id.toString(),
      candidateName,
      partyName: partyNameById.get(String(cand.party ?? "")) ?? "Independent",
      economicPosition,
    });
    candidatesByElection.set(key, list);
  }

  return {
    membershipStrength,
    candidateEndorsements: candidateEndorsementRows.map((row) => ({
      id: row._id.toString(),
      electionId: row.electionId.toString(),
      electionLabel: electionLabelById.get(row.electionId.toString()) ?? "Election",
      candidateId: row.candidateId.toString(),
      candidateName: row.candidateName,
      effectDelta: row.effectDelta,
      isBackfire: row.isBackfire,
      endorsedTurn: row.endorsedTurn,
      ...(row.status ? { status: row.status } : {}),
      ...(row.betrayedAtTurn !== undefined ? { betrayedAtTurn: row.betrayedAtTurn } : {}),
      ...(row.betrayedBillId ? { betrayedBillId: row.betrayedBillId } : {}),
      ...(row.betrayedBillTitle ? { betrayedBillTitle: row.betrayedBillTitle } : {}),
    })),
    endorsableElections: activeElections.map((election) => ({
      electionId: election._id.toString(),
      label: electionLabelById.get(election._id.toString()) ?? formatElectionLabel(election),
      candidates: candidatesByElection.get(election._id.toString()) ?? [],
    })),
  };
}
