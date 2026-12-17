import { logger } from "@/lib/observability/logger";
import { refundConversionConstruction } from "../refundConversionConstruction";
import { updateParliamentaryGovernmentSeats } from "@/lib/turn/parliamentaryGovernment";
import { withSessionDb, afterCommit, unboundDb, boundSession } from "@/lib/db/sessionDb";
/**
 * Atomic driver that transfers a region from one country to another (NI →
 * Ireland). Modeled on `triggerSystemConversion`: run the focused migration
 * steps in dependency order, recompute both countries' national figures, and
 * record a country-history event for each side. Idempotent — re-firing on an
 * already-transferred region is a no-op.
 *
 * Order matters:
 *   1. Evacuate — NPPs relocate out (stay in the source country, corps follow),
 *                 players go Independent, region party orgs + officeholders +
 *                 seats are dissolved. NO party doc moves.
 *   2. Rescope   — flip countryId on the remaining region-scoped collections
 *                 (incl. the player residents left behind).
 *   3. Region    — convert the states doc + size the seat allocation.
 *   4. Recompute — national metrics for both countries; record history.
 */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { convertLawPrograms } from "../conversionPrograms";
import { convertPublicCurrency } from "./convertPublicCurrency";
import { loadFxScalePair } from "@/lib/country/mergeFxScale";
import { carryNorthernIrelandMPs, mirrorNorthernIrelandMPs } from "./carryNorthernIrelandMPs";

import type { State } from "@/lib/db/types/state";
import { computeNationalMetrics } from "@/lib/nationalMetrics";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import {
  evacuateRegionPolitics,
  type EvacuateRegionPoliticsResult,
} from "./evacuateRegionPolitics";
import { rescopeRegionToCountry } from "./regionScopedCollections";
import { convertRegionDoc } from "./convertRegionDoc";
import { reapportionNationalBudget } from "./reapportionNationalBudget";
import { convertTransferredResidentsCurrency } from "./convertTransferredResidentsCurrency";
import {
  reseedJoinedRegionElections,
  reseedTreatyRegionElections,
} from "./reseedJoinedRegionElections";
import { rescaleRegionDelegations } from "@/lib/country/apportionChamber";
import {
  transferCededResetV2Region,
  transferResetV2RegionToIreland,
} from "./transferResetV2Region";
import { ensureIrelandResetV2ForReunification } from "@/lib/countries/ie/resetV2/ensureForReunification";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import type { Document } from "mongodb";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { countiesCollection } from "@/lib/db/repositories/counties";

export interface TransferRegionArgs {
  regionId: string;
  fromCountryId: CountryId;
  toCountryId: CountryId;
  province: string;
  /** Optional display name the region takes in its new country (NIR → "Ulster"). */
  displayName?: string;
  /**
   * The electoral system the region adopts, defaulting to Ireland's PR-STV.
   *
   * A REFERENDUM transfer converts the region to its new country's system. A
   * MERGE preserves the region's own system, because both halves of a
   * reunifying country already run the same elections and converting them would
   * be a change nobody voted for.
   */
  votingSystem?: State["votingSystem"];
  /**
   * Where evacuated NPPs (+ their corporations) relocate in the source country.
   * NULL when the source is being dissolved by a merge — they cross with the
   * region instead. See `evacuateRegionPolitics`.
   */
  relocateToRegionId: string | null;
  currentTurn: number;
  /** Treaty cessions transfer the live books between two continuing governments. */
  peaceCession?: { year: number; regionType?: State["regionType"] };
  /**
   * Skip the two COUNTRY-wide passes at the end, leaving them to the caller.
   *
   * `computeNationalMetrics` recomputes every country in the world and
   * `reseedJoinedRegionElections` re-seeds a whole country's races. Neither is
   * region-scoped, so a merge transferring many regions would repeat both per
   * region. A single transfer leaves this false and pays for both; a merge sets
   * it and runs them once when the loop is done.
   */
  deferCountryWidePasses?: boolean;
}

export interface TransferRegionResult {
  ok: boolean;
  skipped?: "already-transferred" | "region-not-found" | "source-country-changed";
  report?: {
    evacuated: EvacuateRegionPoliticsResult;
    rescoped: Array<{ collection: string; matched: number }>;
  };
}

export async function transferRegion(
  db: Db,
  args: TransferRegionArgs
): Promise<TransferRegionResult> {
  return withSessionDb(db, (transactionDb) =>
    transferRegionInTransaction(transactionDb, args, unboundDb(db))
  );
}

async function transferRegionInTransaction(
  db: Db,
  args: TransferRegionArgs,
  originalDb: Db
): Promise<TransferRegionResult> {
  const {
    regionId,
    fromCountryId,
    toCountryId,
    province,
    displayName,
    votingSystem,
    relocateToRegionId,
    currentTurn,
    peaceCession,
    deferCountryWidePasses = false,
  } = args;

  // Idempotency: bail if the region doesn't exist or already belongs to target.
  const region = await statesCollection(db).findOne({ _id: regionId });
  if (!region) return { ok: false, skipped: "region-not-found" };
  if (region.countryId === toCountryId) {
    if (countryHasFeature("ukLib", fromCountryId) && countryHasFeature("ieLib", toCountryId)) {
      await ensureIrelandResetV2ForReunification(db);
      await transferResetV2RegionToIreland(db, regionId);
    }
    return { ok: true, skipped: "already-transferred" };
  }
  if (region.countryId !== fromCountryId) {
    return { ok: false, skipped: "source-country-changed" };
  }

  if (countryHasFeature("ukLib", fromCountryId) && countryHasFeature("ieLib", toCountryId)) {
    await ensureIrelandResetV2ForReunification(db);
  }

  const reunifyingNorthernIreland =
    regionId === "NIR" &&
    countryHasFeature("ukLib", fromCountryId) &&
    countryHasFeature("ieLib", toCountryId);
  const carriedMPs = reunifyingNorthernIreland
    ? await electedOfficialsCollection(db)
        .find({ countryId: "UK", state: "NIR", officeType: "commons" })
        .toArray()
    : [];
  const currencyPair = await loadFxScalePair(db, fromCountryId, toCountryId);
  if (currencyPair?.kind === "missing-rate")
    throw new Error("Region transfer requires usable exchange rates");
  const currencyScale = currencyPair?.kind === "convert" ? currencyPair.scale : 1;
  if (peaceCession && !reunifyingNorthernIreland) {
    await transferCededResetV2Region(db, regionId, fromCountryId, toCountryId, currencyScale);
  }
  if (reunifyingNorthernIreland) {
    // The carried delegation can include NPPs living elsewhere in the UK.
    // Their corporations follow them after evacuation, so resolve worldwide
    // construction and freeze its native currency BEFORE either HQ changes.
    const incomingCorps = await corporationsCollection(db)
      .find(
        {
          ceoType: "npp",
          ceoId: { $in: carriedMPs.flatMap((mp) => (mp.nppId ? [mp.nppId] : [])) },
        },
        { projection: { _id: 1 } }
      )
      .toArray();
    const incomingIds = incomingCorps.map((corp) => corp._id);
    await refundConversionConstruction(db, regionId, currentTurn, incomingIds);
    if (currencyPair?.kind === "convert") {
      // Freeze inferred GBP before countryId changes, including legacy unstamped corporations.
      await corporationsCollection<Document>(db).updateMany(
        {
          $and: [{ $or: [{ headquartersState: regionId }, { _id: { $in: incomingIds } }] }],
          $or: [
            { liquidCurrencyCode: { $exists: false } },
            { liquidCurrencyCode: null },
            { liquidCurrencyCode: "" },
          ],
        },
        { $set: { liquidCurrencyCode: currencyPair.oldCurrency } }
      );
    }
  }
  const evacuated = await evacuateRegionPolitics(db, {
    regionId,
    fromCountryId,
    toCountryId,
    relocateToRegionId,
  });
  await carryNorthernIrelandMPs(db, carriedMPs, new Date());
  const rescoped = await rescopeRegionToCountry(db, regionId, fromCountryId, toCountryId);
  await convertRegionDoc(db, {
    regionId,
    toCountryId,
    province,
    displayName,
    votingSystem,
    ...(peaceCession ? { accession: { ...peaceCession, fromCountryId, turn: currentTurn } } : {}),
  });
  // Departing UK regions no longer use the Westminster constituency layer.
  // Population remains on the transferred state and cohort documents.
  if (countryHasFeature("ukLib", fromCountryId) && !countryHasFeature("ukLib", toCountryId))
    await countiesCollection<Document>(db).deleteMany({ countryId: "UK", stateId: regionId });
  if (countryHasFeature("ukLib", fromCountryId) && countryHasFeature("ieLib", toCountryId)) {
    await transferResetV2RegionToIreland(db, regionId, currencyScale);
  }

  // A delegation carried in by a DISSOLVING source is sized for the chamber it
  // left, not the one it joined: East Germany's Saxony holds 151 Volkskammer
  // seats against the Bundestag delegation Saxony actually gets. Rescaled HERE
  // rather than inside `evacuateRegionPolitics`, because the size comes from the
  // region's `houseDistricts` / `stateSenateSeats` and `convertRegionDoc` only
  // just wrote them. On the evacuate path there is no carried delegation to
  // rescale -- the officials were deleted -- so this is a no-op.
  if (relocateToRegionId === null || reunifyingNorthernIreland) {
    await rescaleRegionDelegations(db, { regionId, countryId: toCountryId, now: new Date() });
    if (reunifyingNorthernIreland) {
      const seated = await electedOfficialsCollection(db)
        .find({ countryId: "IE", state: "NIR", officeType: "dail" })
        .toArray();
      await mirrorNorthernIrelandMPs(db, seated, new Date());
    }
  }

  // Shift the region's GDP-weighted share of national tax bases + spending
  // baselines from the source country to the target (the budget docs stay
  // country-level; only their economy-sized magnitudes move). The dissolving
  // signal lets the LAST region of a merge carry the whole residual base
  // (weight 1), which a surviving source's transfer must never do. Best-effort:
  // a failure here must not abort the otherwise-complete transfer.
  const budgetShift = () =>
    reapportionNationalBudget(
      db,
      regionId,
      fromCountryId,
      toCountryId,
      relocateToRegionId === null,
      currencyScale
    );

  if (boundSession(db)) await budgetShift();
  else
    await budgetShift().catch((err) =>
      logger.error("transferRegion", `${regionId} budget reapportion failed:`, err, {
        regionId,
        fromCountryId,
        toCountryId,
      })
    );

  if (currencyPair.kind === "convert") {
    await convertPublicCurrency(db, regionId, currencyScale);
  }

  await convertLawPrograms(db, {
    regionId,
    countryId: toCountryId,
    fromCountryId,
    scale: currencyScale,
  });

  // Re-denominate the region's corps + resident players into the new country's
  // currency (sterling to Irish pounds). Best-effort: a forex hiccup must not abort the
  // transfer (balances can be re-converted; the region has already moved).
  if (boundSession(db))
    await convertTransferredResidentsCurrency(
      db,
      regionId,
      fromCountryId,
      toCountryId,
      true,
      currencyPair
    );
  else
    await convertTransferredResidentsCurrency(db, regionId, fromCountryId, toCountryId).catch(
      (err) =>
        logger.error("transferRegion", `${regionId} currency conversion failed:`, err, {
          regionId,
          fromCountryId,
          toCountryId,
        })
    );

  if (reunifyingNorthernIreland || peaceCession) {
    await updateParliamentaryGovernmentSeats(db, fromCountryId);
    await updateParliamentaryGovernmentSeats(db, toCountryId);
  }

  // Both of the following are COUNTRY-wide, not region-scoped, so a merge moving
  // many regions runs them once at the end instead of once per region. See
  // `deferCountryWidePasses` — doing them per region is what made a live
  // reunification too slow to finish inside the request that started it.
  await afterCommit(db, async () => {
    if (!deferCountryWidePasses) {
      // Recompute every country's national figures (drops NI from the old country,
      // adds it to the new) before recording history.
      await computeNationalMetrics(originalDb).catch((err) =>
        logger.error("transferRegion", `${regionId} metrics recompute failed:`, err, {
          regionId,
          fromCountryId,
          toCountryId,
        })
      );

      // Seed the joined region's races + grow its new chamber NOW, so the transfer's
      // full effects are visible immediately rather than next turn. Best-effort: the
      // turn's election phase re-runs the same idempotent spawners as a safety net.
      const reseed = peaceCession ? reseedTreatyRegionElections : reseedJoinedRegionElections;
      await reseed(originalDb, toCountryId, new Date()).catch((err) =>
        logger.error(
          "transferRegion",
          `${regionId} election re-seed failed (retries next turn):`,
          err,
          { regionId, fromCountryId, toCountryId }
        )
      );
    }
  });

  const details = { regionId, fromCountryId, toCountryId };
  await recordCountryEvent(db, {
    countryId: fromCountryId,
    turn: currentTurn,
    eventType: "region_transferred",
    title: `${regionId} leaves ${fromCountryId} to join ${toCountryId}`,
    details,
  }).catch((err) =>
    logger.error("transferRegion", `${regionId} transfer history (from) failed:`, err, {
      regionId,
      fromCountryId,
      toCountryId,
    })
  );
  await recordCountryEvent(db, {
    countryId: toCountryId,
    turn: currentTurn,
    eventType: "region_transferred",
    title: `${regionId} joins ${toCountryId}`,
    details,
  }).catch((err) =>
    logger.error("transferRegion", `${regionId} transfer history (to) failed:`, err, {
      regionId,
      fromCountryId,
      toCountryId,
    })
  );

  return { ok: true, report: { evacuated, rescoped } };
}
