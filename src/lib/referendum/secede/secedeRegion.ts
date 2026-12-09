import { refundConversionConstruction } from "../refundConversionConstruction";
import { updateParliamentaryGovernmentSeats } from "@/lib/turn/parliamentaryGovernment";
import { withSessionDb, unboundDb, afterCommit } from "@/lib/db/sessionDb";
/**
 * Atomic driver that stands a seceding region up as its registered successor
 * country (Scotland and Wales from the UK). Composes the SP2b + SP2c steps in dependency order,
 * recomputes both countries' national figures, and records a country-history
 * event for each side. Idempotent — re-firing on an already-seceded region is a
 * no-op.
 *
 * Order matters:
 *   1. Activate   — register the country at runtime (SP2a; no COUNTRY_ORDER edit).
 *   2. Expand     — insert the sub-regions + fan the aggregate's data out, re-home
 *                   residents/devolved artifacts to the capital (SP2b).
 *   3. Economy    — stand up the federal budget from the region's GDP share +
 *                   split treasury/debt (SP2b).
 *   4. Parties    — reconcile region parties to the configured majors (SP2c).
 *   5. Officials  — retire departing mandates + retain FM as head of government (SP2c).
 *   6. Elections  — seed the standup chamber cycle (SP2c).
 *   7. Recompute  — national metrics for the parent + the new country.
 *   8. History    — record a secession event for both sides.
 */
import { convertLawPrograms } from "../conversionPrograms";
import { standupElections } from "./standupElections";
import { ObjectId, type Db } from "mongodb";
import { computeNationalMetrics } from "@/lib/nationalMetrics";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import type { CountryId } from "@/lib/constants/countries";
import { activateCountry } from "@/lib/country/registeredCountries";
import { CAPITAL_SUBREGION, isResetV2Successor, isSecedingCountryId } from "./subRegions";
import { isSovereigntyBloc, sovereigntyRegionIn } from "../rules/sovereigntyRegions";
import { secedeBloc } from "./secedeBloc";
import { expandToSubRegions } from "./expandToSubRegions";
import { promoteEconomyToNational } from "./promoteEconomyToNational";
import { splitParties } from "./splitParties";
import { carryOverOfficials } from "./carryOverOfficials";
import { promoteResetV2ForIndependence } from "./promoteResetV2";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionsCollection } from "@/lib/db/repositories/elections";
import type { Document } from "mongodb";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { logger } from "@/lib/observability/logger";

export interface SecedeRegionArgs {
  regionId: string;
  fromCountryId: CountryId;
  currentTurn: number;
}

export interface SecedeRegionResult {
  ok: boolean;
  skipped?: "already-seceded" | "region-not-found" | "unsupported-region";
  report?: {
    split: { wholesale: number; independentized: number };
    carried: { msps: number; headOfGov: 0 | 1 };
    inserted: number;
  };
}

export async function secedeRegion(db: Db, args: SecedeRegionArgs): Promise<SecedeRegionResult> {
  return withSessionDb(db, (transactionDb) =>
    secedeRegionInTransaction(transactionDb, args, unboundDb(db))
  );
}

async function secedeRegionInTransaction(
  db: Db,
  args: SecedeRegionArgs,
  originalDb: Db
): Promise<SecedeRegionResult> {
  const { regionId, fromCountryId, currentTurn } = args;
  const entry = sovereigntyRegionIn(fromCountryId, regionId);
  const toCountryId = entry?.kind === "independence" ? entry.successorCountryId : null;
  if (!entry?.actuates || !isSecedingCountryId(toCountryId)) {
    return { ok: false, skipped: "unsupported-region" };
  }

  if (isSovereigntyBloc(entry))
    return secedeBloc(db, originalDb, entry, toCountryId, fromCountryId, currentTurn);

  // Guard: the region's aggregate states doc must exist; bail if already expanded.
  const aggregate = await statesCollection(db).findOne({ _id: regionId });
  const capital = await statesCollection(db).findOne({ _id: CAPITAL_SUBREGION[toCountryId] });
  if (capital) {
    await promoteResetV2ForIndependence(db, toCountryId, currentTurn);
    return { ok: true, skipped: "already-seceded" };
  }
  if (!aggregate) return { ok: false, skipped: "region-not-found" };

  await refundConversionConstruction(db, regionId, currentTurn);

  // 1. Register the country at runtime.
  await activateCountry(db, toCountryId);

  const oldRaces = await electionsCollection<Document>(db)
    .find(
      {
        countryId: fromCountryId,
        state: regionId,
        status: { $in: ["active", "upcoming", "completed"] },
      },
      { projection: { _id: 1 } }
    )
    .toArray();
  const electionIds = oldRaces.map((row) => row._id);
  await electionCandidatesCollection<Document>(db).deleteMany({ electionId: { $in: electionIds } });
  await electionsCollection<Document>(db).deleteMany({ _id: { $in: electionIds } });

  // 2-3. Stand up the data + economy.
  const expanded = await expandToSubRegions(db, toCountryId);
  await promoteEconomyToNational(db, fromCountryId, toCountryId, currentTurn);
  await promoteResetV2ForIndependence(db, toCountryId, currentTurn);

  if (isResetV2Successor(toCountryId)) {
    await convertLawPrograms(db, { regionId, countryId: toCountryId, independent: true });
  }

  // 4-5. Government: parties then officials (officials consume the split idMap).
  const split = await splitParties(db, regionId, fromCountryId, toCountryId);
  const carried = await carryOverOfficials(db, regionId, fromCountryId, toCountryId, split.idMap);

  await updateParliamentaryGovernmentSeats(db, fromCountryId);
  await standupElections(db, toCountryId, currentTurn, new Date());
  await finishSecession(db, originalDb, {
    label: regionId,
    title: regionId,
    details: { regionId, fromCountryId, toCountryId },
    fromCountryId,
    toCountryId,
    currentTurn,
  });

  return {
    ok: true,
    report: {
      split: {
        wholesale: split.wholesale,
        independentized: split.independentized,
      },
      carried,
      inserted: expanded.inserted,
    },
  };
}

/**
 * The steps every secession ends with: UN membership for the new country, a
 * national metrics recompute after commit, and history events on both sides.
 */
export async function finishSecession(
  db: Db,
  originalDb: Db,
  args: {
    label: string;
    title: string;
    details: Record<string, unknown>;
    fromCountryId: CountryId;
    toCountryId: CountryId;
    currentTurn: number;
  }
): Promise<void> {
  const { label, title, details, fromCountryId, toCountryId, currentTurn } = args;
  await organizationMembershipsCollection<Document>(db).updateOne(
    { organizationId: "UN", countryId: toCountryId },
    {
      $setOnInsert: {
        _id: new ObjectId(),
        organizationId: "UN",
        countryId: toCountryId,
        status: "active",
        joinedAt: new Date(),
        joinedTurn: currentTurn,
      },
    },
    { upsert: true }
  );
  await afterCommit(db, async () => {
    await computeNationalMetrics(originalDb).catch((err) =>
      logger.error("secedeRegion", "Secession national-metrics recompute failed", err, { label })
    );
  });
  await recordCountryEvent(db, {
    countryId: fromCountryId,
    turn: currentTurn,
    eventType: "region_seceded",
    title: `${title} secedes from ${fromCountryId}`,
    details,
  }).catch((err) =>
    logger.error("secedeRegion", "Source country secession history failed", err, { label })
  );
  await recordCountryEvent(db, {
    countryId: toCountryId,
    turn: currentTurn,
    eventType: "region_seceded",
    title: `${title} becomes an independent country`,
    details,
  }).catch((err) =>
    logger.error("secedeRegion", "New country secession history failed", err, { label })
  );
}
