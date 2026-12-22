import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { SovereignCrisisState } from "@/lib/db/types/federalBudget";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";
import { impeachmentsCollection } from "@/lib/db/repositories/impeachments";
import { clamp } from "@/lib/numeric/rules";

export const MAX_GOVERNING_ACCOUNTABILITY_DRAG = 0.28;
export const WAR_EXHAUSTION_PENALTY_CAP = 0.1;
export const SOVEREIGN_CRISIS_PENALTY_CAP = 0.15;
export const CABINET_SCANDAL_PENALTY_CAP = 0.1;
export const GOVERNOR_IMPEACHMENT_DRAG = 0.12;
export const CANDIDATE_IMPEACHMENT_DRAG = 0.15;

const DEFAULT_AFTERMATH_TURNS = 96;
const REJECTED_NOMINATION_WINDOW_TURNS = 48;

export interface ActiveImpeachmentRecord {
  targetOffice: string;
  state?: string;
  targetCharacterId?: string;
  targetNppId?: string;
}

export interface GoverningAccountabilityInputs {
  currentTurn: number;
  warExhaustion?: number | null;
  warApprovalTotal?: number | null;
  sovereignCrisisState?: SovereignCrisisState | null;
  lastDefaultTurn?: number | null;
  imfSovereignBailoutActive?: boolean;
  actingCabinetCount?: number;
  recentRejectedNominationsCount?: number;
  activeOrRecentImpeachments?: ActiveImpeachmentRecord[];
}

export interface GoverningAccountabilityResult {
  warDrag: number;
  sovereignDrag: number;
  scandalDrag: number;
  nationalPartyDrag: number;
  activeOrRecentImpeachments: ActiveImpeachmentRecord[];
}

/**
 * Pure governing-party ballot drag combining war weariness, sovereign default /
 * IMF bailouts, and cabinet confirmation or impeachment scandals. Applied
 * against ruling-party candidates in national and midterm elections.
 */
export function computeGoverningAccountability(
  inputs: GoverningAccountabilityInputs
): GoverningAccountabilityResult {
  const exhaustion =
    typeof inputs.warExhaustion === "number" && Number.isFinite(inputs.warExhaustion)
      ? inputs.warExhaustion
      : 0;
  const warApproval =
    typeof inputs.warApprovalTotal === "number" && Number.isFinite(inputs.warApprovalTotal)
      ? inputs.warApprovalTotal
      : 0;
  const warFromExhaustion =
    exhaustion < -2 ? Math.min(WAR_EXHAUSTION_PENALTY_CAP, (-exhaustion - 2) * 0.0055) : 0;
  const warFromApproval = warApproval < -3 ? Math.min(0.06, (-warApproval - 3) * 0.004) : 0;
  const warDrag = Math.max(warFromExhaustion, warFromApproval);

  const inSovereignCrisis =
    inputs.sovereignCrisisState === "crisisPending" ||
    inputs.sovereignCrisisState === "crisisResolving";
  const crisisBase = inSovereignCrisis ? 0.08 : 0;
  const turnsSinceDefault =
    typeof inputs.lastDefaultTurn === "number" &&
    Number.isFinite(inputs.lastDefaultTurn) &&
    inputs.currentTurn >= inputs.lastDefaultTurn
      ? inputs.currentTurn - inputs.lastDefaultTurn
      : null;
  const defaultDecay =
    turnsSinceDefault !== null && turnsSinceDefault <= DEFAULT_AFTERMATH_TURNS
      ? Math.max(0, 1 - turnsSinceDefault / DEFAULT_AFTERMATH_TURNS) * 0.1
      : 0;
  const imfDrag = inputs.imfSovereignBailoutActive === true ? 0.05 : 0;
  const sovereignDrag = Math.min(
    SOVEREIGN_CRISIS_PENALTY_CAP,
    Math.max(crisisBase, defaultDecay) + imfDrag
  );

  const actingDrag = Math.min(0.04, Math.max(0, inputs.actingCabinetCount ?? 0) * 0.008);
  const rejectedDrag = Math.min(
    0.045,
    Math.max(0, inputs.recentRejectedNominationsCount ?? 0) * 0.015
  );
  const impeachments = inputs.activeOrRecentImpeachments ?? [];
  const nationalImpDrag = impeachments.some((imp) => imp.targetOffice !== "governor") ? 0.05 : 0;
  const scandalDrag = Math.min(
    CABINET_SCANDAL_PENALTY_CAP,
    actingDrag + rejectedDrag + nationalImpDrag
  );

  const nationalPartyDrag = Math.min(
    MAX_GOVERNING_ACCOUNTABILITY_DRAG,
    warDrag + sovereignDrag + scandalDrag
  );

  return {
    warDrag,
    sovereignDrag,
    scandalDrag,
    nationalPartyDrag,
    activeOrRecentImpeachments: impeachments,
  };
}

/**
 * Build per-party nominal weight multipliers (< 1.0) for parties bearing the
 * national governing accountability drag. Neutral 1.0 parties are omitted.
 */
export function buildAccountabilityModifierByParty(args: {
  dragFraction: number;
  governingPartyIds: ReadonlySet<string>;
  partyIdsInRace: ReadonlySet<string>;
}): Map<string, number> {
  const modifiers = new Map<string, number>();
  const drag = clamp(args.dragFraction, 0, MAX_GOVERNING_ACCOUNTABILITY_DRAG);
  if (drag <= 0 || args.governingPartyIds.size === 0) return modifiers;
  for (const partyId of args.partyIdsInRace) {
    if (args.governingPartyIds.has(partyId)) {
      modifiers.set(partyId, 1 - drag);
    }
  }
  return modifiers;
}

/**
 * Load country-wide war exhaustion, sovereign crisis/IMF bailout status,
 * acting/rejected cabinet failures, and active/recent impeachments in one batch.
 */
export async function loadCountryAccountability(
  db: Db,
  countryId: CountryId,
  currentTurn: number
): Promise<GoverningAccountabilityResult> {
  const approvalsCol = governmentApprovalsCollection(db);
  const budgetCol = federalBudgetCollection(db);
  const cabinetCol = cabinetMembersCollection(db);
  const nomCol = cabinetNominationsCollection(db);
  const impCol = impeachmentsCollection(db);

  const cutoffDate = new Date(Date.now() - REJECTED_NOMINATION_WINDOW_TURNS * 3_600_000);

  const [approvalDoc, budgetDoc, actingCabinetCount, recentRejectedNominationsCount, impDocs] =
    await Promise.all([
      typeof approvalsCol.findOne === "function"
        ? approvalsCol.findOne(
            { _id: countryId },
            { projection: { warExhaustion: 1, warApprovalTotal: 1 } }
          )
        : Promise.resolve(null),
      typeof budgetCol.findOne === "function"
        ? budgetCol.findOne(
            { _id: getNationalBudgetId(countryId) as never },
            {
              projection: {
                sovereignCrisisState: 1,
                lastDefaultTurn: 1,
                imfSovereignBailoutActive: 1,
              },
            }
          )
        : Promise.resolve(null),
      typeof cabinetCol.countDocuments === "function"
        ? cabinetCol.countDocuments({ countryId, acting: true })
        : Promise.resolve(0),
      typeof nomCol.countDocuments === "function"
        ? nomCol.countDocuments({
            countryId,
            status: "rejected",
            $or: [
              { votingEndsOnTurn: { $gte: currentTurn - REJECTED_NOMINATION_WINDOW_TURNS } },
              { rejectedAt: { $gte: cutoffDate } },
            ],
          })
        : Promise.resolve(0),
      typeof impCol.find === "function"
        ? impCol
            .find(
              {
                countryId,
                $or: [
                  { stage: { $in: ["house", "senate"] } },
                  {
                    stage: "convicted",
                    resolvedOnTurn: { $gte: currentTurn - DEFAULT_AFTERMATH_TURNS },
                  },
                ],
              },
              {
                projection: {
                  targetOffice: 1,
                  state: 1,
                  targetCharacterId: 1,
                  targetNppId: 1,
                },
              }
            )
            .toArray()
        : Promise.resolve([]),
    ]);

  const activeOrRecentImpeachments: ActiveImpeachmentRecord[] = impDocs.map((doc) => ({
    targetOffice: doc.targetOffice,
    ...(doc.state ? { state: doc.state } : {}),
    ...(doc.targetCharacterId ? { targetCharacterId: doc.targetCharacterId.toString() } : {}),
    ...(doc.targetNppId ? { targetNppId: doc.targetNppId.toString() } : {}),
  }));

  return computeGoverningAccountability({
    currentTurn,
    warExhaustion: approvalDoc?.warExhaustion,
    warApprovalTotal: approvalDoc?.warApprovalTotal,
    sovereignCrisisState: budgetDoc?.sovereignCrisisState,
    lastDefaultTurn: budgetDoc?.lastDefaultTurn,
    imfSovereignBailoutActive: budgetDoc?.imfSovereignBailoutActive,
    actingCabinetCount,
    recentRejectedNominationsCount,
    activeOrRecentImpeachments,
  });
}
