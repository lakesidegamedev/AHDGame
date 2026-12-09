import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import type { Election } from "@/lib/db/types/election";
import { electionsCollection } from "@/lib/db/repositories/elections";

const BILL_STAGE_DURATION_MS = 24 * 60 * 60 * 1000;

export type BillProposalOriginChamber =
  "house" | "senate" | "joint" | "commons" | "bundestag" | "shugiin" | "sangiin" | "cabinet";

export interface BillProposalAutoFailWarning {
  countryId: CountryId;
  originChamber: BillProposalOriginChamber;
  originChamberName: string;
  lowerChamberKey: string;
  lowerChamberName: string;
  electionType: string;
  electionName: string;
  electionStatus: "upcoming" | "active";
  electionEndsAt: string;
  lowerChamberExposureStartsAt: string;
  lowerChamberExposureEndsAt: string;
}

interface LowerChamberExposureWindow {
  startsAt: Date;
  endsAt: Date;
  originChamberName: string;
  lowerChamberKey: string;
  lowerChamberName: string;
}

function describeOriginChamber(
  countryId: CountryId,
  originChamber: BillProposalOriginChamber
): string {
  const config = COUNTRY_CONFIGS[countryId];
  if (originChamber === "joint") return "Joint resolution";
  if (originChamber === "cabinet") return "Cabinet bill";
  if (originChamber === config.legislature.lowerChamber.key) {
    return config.legislature.lowerChamber.name;
  }
  if (originChamber === config.legislature.upperChamber?.key) {
    return config.legislature.upperChamber?.name ?? originChamber;
  }
  return originChamber;
}

function getLowerChamberExposureWindow(
  countryId: CountryId,
  originChamber: BillProposalOriginChamber,
  proposedAt: Date
): LowerChamberExposureWindow | null {
  const config = COUNTRY_CONFIGS[countryId];
  const lowerChamberKey = config.legislature.lowerChamber.key;
  const lowerChamberName = config.legislature.lowerChamber.name;
  const originChamberName = describeOriginChamber(countryId, originChamber);

  if (originChamber === lowerChamberKey || originChamber === "joint") {
    return {
      startsAt: proposedAt,
      endsAt: new Date(proposedAt.getTime() + BILL_STAGE_DURATION_MS),
      originChamberName,
      lowerChamberKey,
      lowerChamberName,
    };
  }

  if (originChamber === "senate" || originChamber === "sangiin" || originChamber === "cabinet") {
    return {
      startsAt: new Date(proposedAt.getTime() + BILL_STAGE_DURATION_MS),
      endsAt: new Date(proposedAt.getTime() + BILL_STAGE_DURATION_MS * 2),
      originChamberName,
      lowerChamberKey,
      lowerChamberName,
    };
  }

  return null;
}

function getTrackedLowerChamberElectionTypes(countryId: CountryId): string[] {
  const lowerChamberKey = COUNTRY_CONFIGS[countryId].legislature.lowerChamber.key;
  return [lowerChamberKey, `snap_${lowerChamberKey}`, "snap_lowerChamber"];
}

function describeElectionName(countryId: CountryId, electionType: string): string {
  const config = COUNTRY_CONFIGS[countryId];
  if (electionType === config.legislature.lowerChamber.key) {
    return `${config.legislature.lowerChamber.name} general election`;
  }
  if (
    electionType === `snap_${config.legislature.lowerChamber.key}` ||
    electionType === "snap_lowerChamber"
  ) {
    return `${config.legislature.lowerChamber.name} snap election`;
  }
  return electionType;
}

export async function getBillProposalAutoFailWarning(
  db: Db,
  countryId: CountryId,
  originChamber: BillProposalOriginChamber,
  proposedAt: Date = new Date()
): Promise<BillProposalAutoFailWarning | null> {
  const warnings = await getBillProposalAutoFailWarnings(
    db,
    countryId,
    [originChamber],
    proposedAt
  );
  return warnings[originChamber] ?? null;
}

/** Batch-compute auto-fail warnings for multiple origin chambers with a single election query. */
export async function getBillProposalAutoFailWarnings<T extends BillProposalOriginChamber>(
  db: Db,
  countryId: CountryId,
  originChambers: readonly T[],
  proposedAt: Date = new Date()
): Promise<Record<T, BillProposalAutoFailWarning | null>> {
  const result = Object.fromEntries(originChambers.map((c) => [c, null])) as Record<
    T,
    BillProposalAutoFailWarning | null
  >;
  const windows = originChambers
    .map((originChamber) => ({
      originChamber,
      exposureWindow: getLowerChamberExposureWindow(countryId, originChamber, proposedAt),
    }))
    .filter(
      (
        entry
      ): entry is {
        originChamber: T;
        exposureWindow: NonNullable<ReturnType<typeof getLowerChamberExposureWindow>>;
      } => entry.exposureWindow !== null
    );
  if (windows.length === 0) return result;

  const electionDocs = electionsCollection(db);
  if (typeof electionDocs.findOne !== "function") {
    return result;
  }

  const upcomingElection = await electionDocs.findOne(
    {
      countryId,
      electionType: { $in: getTrackedLowerChamberElectionTypes(countryId) },
      status: { $in: ["upcoming", "active"] },
      endTime: { $gte: proposedAt },
    },
    { sort: { endTime: 1 } }
  );

  if (!upcomingElection?.endTime) return result;

  const electionEndsAt = upcomingElection.endTime;
  for (const { originChamber, exposureWindow } of windows) {
    if (
      electionEndsAt.getTime() < exposureWindow.startsAt.getTime() ||
      electionEndsAt.getTime() > exposureWindow.endsAt.getTime()
    ) {
      continue;
    }
    result[originChamber] = {
      countryId,
      originChamber,
      originChamberName: exposureWindow.originChamberName,
      lowerChamberKey: exposureWindow.lowerChamberKey,
      lowerChamberName: exposureWindow.lowerChamberName,
      electionType: upcomingElection.electionType,
      electionName: describeElectionName(countryId, upcomingElection.electionType),
      electionStatus: upcomingElection.status as "upcoming" | "active",
      electionEndsAt: electionEndsAt.toISOString(),
      lowerChamberExposureStartsAt: exposureWindow.startsAt.toISOString(),
      lowerChamberExposureEndsAt: exposureWindow.endsAt.toISOString(),
    };
  }
  return result;
}

export function getBillProposalAutoFailWarningError(warning: BillProposalAutoFailWarning): string {
  return `The next ${warning.electionName} is expected to finalize while this proposal would still be in the ${warning.lowerChamberName}. Bills still in that chamber automatically fail when the election resolves.`;
}
