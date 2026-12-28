/**
 * What an AI-led government can see of the European treaties, and how it acts on
 * one: a seated member of the leader's party introduces an ordinary bill. The
 * parliament still decides.
 */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { NPP } from "@/lib/db/types/npp";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";
import { loadIntegrationLadder } from "@/lib/internationalOrganizations/europeanIntegration/ladderService";
import {
  EUROPEAN_TREATY_IDS,
  type EuropeanTreatyId,
} from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import {
  EUROPEAN_TREATY_NAMES,
  mayTakeTreatyAction,
  treatyOption,
  treatyOptions,
  type EuropeanTreatyOption,
  type TreatyAction,
} from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { proposeNppEuropeanBill } from "@/lib/nppAutonomy/proposeNppEuropeanBill";

export interface EuropeanTreatyBrief {
  treaties: Array<{
    treaty: EuropeanTreatyId;
    name: string;
    status: string;
    parties: string[];
    approvedBy: string[];
    applicant: string | null;
  }>;
  /** Decisions this country's parliament could be asked to take now. */
  options: EuropeanTreatyOption[];
}

/** Null where European integration does not run on treaties. */
export async function loadEuropeanTreatyBrief(
  db: Db,
  countryId: CountryId
): Promise<EuropeanTreatyBrief | null> {
  const world = await loadIntegrationLadder(db);
  if (!world) return null;
  const { ladder, turn } = world;
  return {
    treaties: EUROPEAN_TREATY_IDS.flatMap((treaty) => {
      const record = ladder[treaty];
      if (!record) return [];
      return [
        {
          treaty,
          name: EUROPEAN_TREATY_NAMES[treaty],
          status: record.status,
          parties: [...record.parties],
          approvedBy: Object.entries(record.decisions)
            .filter(([, decision]) => decision.approved)
            .map(([id]) => id),
          applicant: record.application?.countryId ?? null,
        },
      ];
    }),
    options: treatyOptions(ladder, countryId, turn),
  };
}

export type SponsorTreatyResult = { ok: true; sponsorName: string } | { ok: false; reason: string };

export async function sponsorEuropeanTreaty(
  db: Db,
  input: {
    countryId: CountryId;
    party: string | null | undefined;
    treaty: EuropeanTreatyId;
    action: TreatyAction;
    reason: string;
    turn: number;
    now: Date;
  }
): Promise<SponsorTreatyResult> {
  const { countryId, treaty, action, turn } = input;
  const world = await loadIntegrationLadder(db);
  if (!world) return { ok: false, reason: "European treaties do not run in this world." };
  if (!mayTakeTreatyAction(world.ladder, treaty, countryId, action, turn))
    return { ok: false, reason: "That treaty decision is not open to this country now." };
  if (!input.party) return { ok: false, reason: "The government head has no party." };

  const seats = await electedOfficialsCollection<
    Pick<ElectedOfficial, "countryId" | "nppId" | "officeType">
  >(db)
    .find(
      { countryId, officeType: getLowerChamberOfficeType(countryId), nppId: { $ne: null } },
      { projection: { countryId: 1, nppId: 1, officeType: 1 } }
    )
    .toArray();
  const seated = seats.flatMap((seat) => (seat.nppId ? [seat.nppId] : []));
  const sponsor = await nppsCollection<Pick<NPP, "_id" | "name" | "party">>(db).findOne(
    { _id: { $in: seated }, party: input.party },
    { projection: { name: 1, party: 1 }, sort: { _id: 1 } }
  );
  const seat = seats.find((row) => String(row.nppId) === String(sponsor?._id));
  if (!sponsor || !seat)
    return { ok: false, reason: "The governing party holds no computer-run seat to sponsor it." };

  const introduced = await proposeNppEuropeanBill(
    db,
    countryId,
    sponsor,
    seat,
    { kind: "treaty", ...treatyOption(world.ladder, treaty, action), reasons: [input.reason] },
    turn,
    input.now
  );
  return introduced
    ? { ok: true, sponsorName: sponsor.name }
    : {
        ok: false,
        reason: "Parliament is already considering this treaty or decided it recently.",
      };
}
