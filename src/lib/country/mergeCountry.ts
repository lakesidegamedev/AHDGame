import { hasRetainedFinancialEstate } from "@/lib/corporations/rules/retainedFinancialEstate";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
/**
 * Absorb one country into another: transfer every region first, then retire the
 * source shell (unlike `transferRegion`, the source's national layer disappears;
 * regions come first so re-running recovers any partial run idempotently).
 */
import { recordCorporationExit } from "@/lib/corporations/exits/recordCorporationExit";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { BillStatus } from "@/lib/db/types/legislation";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { officeRemapFor } from "@/lib/country/dissolvingOfficeRemap";
import { transferRegion } from "@/lib/referendum/transfer/transferRegion";
import { computeNationalMetrics } from "@/lib/nationalMetrics";
import { reseedJoinedRegionElections } from "@/lib/referendum/transfer/reseedJoinedRegionElections";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { LOWER_CHAMBER_FAIL_STATUSES } from "@/lib/turn/parliamentaryGovernment";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { blocOrgFor } from "@/lib/world/blocMembership";
import { admitMember } from "@/lib/internationalOrganizations/joinApplication";
import { loadFxScalePair } from "@/lib/country/mergeFxScale";
import { convertCorpCurrency } from "@/lib/corporations/convertCorpCurrency";
import { isMember } from "@/lib/internationalOrganizations/service";
import { removeOrganizationMembership } from "@/lib/internationalOrganizations/withdrawalBills";
import {
  releaseConstructionPropertyTransition,
  reserveSectorsForTransition,
} from "@/lib/corporations/securedConstructionProperty";
import {
  INTELLIGENCE_AGENCIES,
  INTELLIGENCE_COVERAGE,
  INTELLIGENCE_NETWORKS,
} from "@/lib/db/collections/intelligence";
import {
  INTERNATIONAL_ORGANIZATIONS,
  type InternationalOrganizationId,
} from "@/lib/constants/internationalOrganizations";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import type { Document } from "mongodb";
import { statesCollection } from "@/lib/db/repositories/states";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { billsCollection } from "@/lib/db/repositories/bills";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { subsidiesCollection } from "@/lib/db/repositories/subsidies";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";

export interface MergeCountryArgs {
  /** The country being absorbed. Retired when this completes. */
  fromCountryId: CountryId;
  /** The country that survives and takes the regions. */
  toCountryId: CountryId;
  currentTurn: number;
  /**
   * On a colliding TARIFF scope, whether the ABSORBED side's record takes the
   * slot. Defaults true, which is the winner-into-shell contract.
   *
   * ⚠️ FALSE WHEN THE SHELL IS THE WINNER. A tariff is legislated policy, not a
   * quantity: with the victor as the surviving shell, letting the absorbed side
   * win the collision would keep the LOSER's trade policy and delete the
   * winner's on the scopes where both had legislated.
   */
  absorbedTariffsWin?: boolean;
  /** Memberships the survivor should not inherit from the dissolved country. */
  excludedOrganizationIds?: readonly string[];
}

export interface MergeCountryResult {
  ok: boolean;
  error?: string;
  regionsTransferred: number;
  regionsSkipped: number;
  retired: boolean;
  /** In-flight races of the absorbed country cancelled with it. */
  electionsCancelled?: number;
}

export async function mergeCountry(db: Db, args: MergeCountryArgs): Promise<MergeCountryResult> {
  const { fromCountryId, toCountryId, currentTurn, absorbedTariffsWin = true } = args;
  const empty = { regionsTransferred: 0, regionsSkipped: 0, retired: false };

  if (fromCountryId === toCountryId) {
    return { ok: false, error: "A country cannot absorb itself.", ...empty };
  }

  const gameStates = countryGameStatesCollection(db);
  const already = await gameStates.findOne({ _id: fromCountryId });
  // Idempotent: a merge that already ran is a no-op, not an error. The turn
  // phase may see the same resolved crisis more than once.
  if (already?.dissolvedTurn != null) {
    return { ok: true, ...empty, retired: true };
  }

  // Refuse to retire a country into one that is itself gone.
  const target = await gameStates.findOne({ _id: toCountryId });
  if (target?.dissolvedTurn != null) {
    return { ok: false, error: "The absorbing country has itself been dissolved.", ...empty };
  }

  const regions = await statesCollection(db)
    .find(
      { countryId: fromCountryId },
      { projection: { _id: 1, name: 1, region: 1, votingSystem: 1 } }
    )
    .toArray();

  let regionsTransferred = 0;
  let regionsSkipped = 0;

  for (const region of regions) {
    const result = await transferRegion(db, {
      regionId: String(region._id),
      fromCountryId,
      toCountryId,
      // The absorbed country's own name becomes the province label, so a
      // unified state can still tell where a Land came from.
      province: COUNTRY_CONFIGS[fromCountryId].name,
      // The region KEEPS its own electoral system. `convertRegionDoc` defaults to
      // Ireland's PR-STV, which is right for a referendum transfer that converts a
      // region to its new country's rules and wrong for a merge: both halves of a
      // reunifying country already run the same elections, and switching them is a
      // constitutional change nobody agreed to.
      votingSystem: region.votingSystem,
      // The two COUNTRY-wide passes are deferred and run ONCE below. Per region
      // they are the same whole-world metrics recompute and the same
      // whole-country election re-seed, repeated for every Land — sixteen times
      // over for a German reunification. That is what made this too slow to
      // finish inside the request that started it.
      deferCountryWidePasses: true,
      // NULL: the source is dissolving, so nobody retreats into it.
      relocateToRegionId: null,
      currentTurn,
    });
    if (!result.ok) {
      // Stop at the first genuine failure rather than pressing on: a merge that
      // moved half a country and then retired it is worse than one that stopped
      // and can be re-run.
      return {
        ok: false,
        error: `Region ${String(region._id)} could not transfer (${result.skipped ?? "unknown"}).`,
        regionsTransferred,
        regionsSkipped,
        retired: false,
      };
    }
    if (result.skipped === "already-transferred") regionsSkipped++;
    else regionsTransferred++;
  }

  // The country-wide passes each region transfer deferred, run ONCE now that the
  // whole border has moved. Same end state, a fraction of the work: both read the
  // world as it stands rather than as it stood mid-loop, so running them per
  // region only ever produced intermediate answers that the next region replaced.
  //
  // Best-effort, matching how `transferRegion` treats the election re-seed: the
  // regions have already moved, and the turn's own phases recompute both. A
  // failure here must not fail a merge that has otherwise completed.
  await computeNationalMetrics(db).catch((err) =>
    console.error(`${fromCountryId}->${toCountryId} national metrics recompute failed:`, err)
  );
  await reseedJoinedRegionElections(db, toCountryId, new Date()).catch((err) =>
    console.error(`${toCountryId} election re-seed failed (retries next turn):`, err)
  );

  // National remnants the region loop cannot reach. Every step is filter-
  // idempotent (a re-run finds nothing still keyed to the source), and all run
  // BEFORE the shell retires so a failure leaves a recoverable, still-live
  // source rather than a retired country with dangling rows.
  await transferOrRetireOrgMemberships(
    db,
    fromCountryId,
    toCountryId,
    currentTurn,
    args.excludedOrganizationIds
  );
  await sweepNationalStrays(db, fromCountryId, toCountryId, absorbedTariffsWin);
  const electionsCancelled = await cancelAbsorbedElections(db, fromCountryId, toCountryId);

  // Retire the shell. Not deletion — the documents stay for history and the
  // wiki; the country simply stops being enumerated, simulated, or joinable.
  await gameStates.updateOne(
    { _id: fromCountryId },
    {
      $set: {
        dissolvedTurn: currentTurn,
        enabledForPlayers: false,
        updatedAt: new Date(),
      },
    },
    { upsert: true }
  );

  const fromName = COUNTRY_CONFIGS[fromCountryId].name;
  const toName = COUNTRY_CONFIGS[toCountryId].name;
  await recordCountryEvent(db, {
    countryId: toCountryId,
    turn: currentTurn,
    eventType: "region_transferred",
    title: `${fromName} was absorbed into ${toName}.`,
    details: {
      fromCountryId,
      toCountryId,
      regionsTransferred,
      electionsCancelled,
      merge: true,
    },
  });

  return { ok: true, regionsTransferred, regionsSkipped, retired: true, electionsCancelled };
}

/**
 * Bill statuses a country's dissolution can still overtake: the chamber-
 * dissolution list (one shared taxonomy — a status added there is
 * automatically overtaken here too) PLUS the past-the-floor statuses a
 * chamber dissolution spares but a COUNTRY dissolution cannot. `enrolled` and
 * `cabinet_review` are pending business until signed, and a bill cannot be
 * signed by a government that no longer exists. Everything else (`signed`,
 * `failed`, `withdrawn`, `override_failed`) is already terminal.
 */
const NON_TERMINAL_BILL_STATUSES: BillStatus[] = [
  ...LOWER_CHAMBER_FAIL_STATUSES,
  "enrolled",
  "cabinet_review",
  "filibustered",
];

/**
 * Move non-bloc organisation memberships onto the survivor and withdraw the
 * dissolving country. Bloc memberships are excluded so `adoptChallengerSettlement`
 * keeps control of alliance joins/withdrawals.
 */
async function transferOrRetireOrgMemberships(
  db: Db,
  fromCountryId: CountryId,
  toCountryId: CountryId,
  currentTurn: number,
  excludedOrganizationIds: readonly string[] = []
): Promise<void> {
  const memberships = await organizationMembershipsCollection<Document>(db)
    .find<{ organizationId: string }>({ countryId: fromCountryId })
    .toArray();
  if (memberships.length === 0) return;

  const preset = await getGameStatePresetOrDefault(db);
  const blocOrgs = new Set(
    [blocOrgFor(preset, "west"), blocOrgFor(preset, "east")].filter(Boolean) as string[]
  );

  for (const membership of memberships) {
    const orgId = membership.organizationId as InternationalOrganizationId;
    if (blocOrgs.has(orgId)) continue;

    if (!excludedOrganizationIds.includes(orgId) && !(await isMember(db, orgId, toCountryId))) {
      await admitMember(db, orgId, toCountryId, currentTurn);
    }
    const name =
      INTERNATIONAL_ORGANIZATIONS[orgId as keyof typeof INTERNATIONAL_ORGANIZATIONS]?.name ?? orgId;
    await removeOrganizationMembership(db, fromCountryId, orgId, name, currentTurn);
  }
}

/**
 * Migrate national rows with no region to ride (national NPPs, national subsidies,
 * non-colliding tariffs, and legislative history). In-flight bills lapse first, then
 * enacted bills re-scope so trade reconcile does not rebuild tariffs for the old state.
 */
async function sweepNationalStrays(
  db: Db,
  fromCountryId: CountryId,
  toCountryId: CountryId,
  absorbedTariffsWin: boolean
): Promise<void> {
  const now = new Date();
  await nppsCollection<Document>(db).updateMany(
    { countryId: fromCountryId },
    { $set: { countryId: toCountryId, updatedAt: now } }
  );
  // NATIONAL-scope subsidies: the region-scoped rows crossed with their regions
  // (the `subsidies` collection is in REGION_SCOPED_COLLECTIONS by stateId), so
  // whatever still carries the old countryId here is a national programme — the
  // unified treasury inherits the obligation.
  await subsidiesCollection<Document>(db).updateMany(
    { countryId: fromCountryId },
    { $set: { countryId: toCountryId, updatedAt: now } }
  );
  // On colliding tariff scopes, delete the loser's record so neither double-applies;
  // read winning scopes and delete from the losing side in lockstep (`absorbedTariffsWin`).
  const tariffWinner = absorbedTariffsWin ? fromCountryId : toCountryId;
  const tariffLoser = absorbedTariffsWin ? toCountryId : fromCountryId;
  const winningTariffs = await tariffsCollection<Document>(db)
    .find<{
      scopeType: string;
      targetSectorType?: unknown;
      targetOriginCountryId?: unknown;
      targetCorporationId?: unknown;
    }>({ countryId: tariffWinner })
    .toArray();
  if (winningTariffs.length > 0) {
    // One $or delete for every colliding scope, not a round trip per tariff.
    // An explicit null in each key matches both a missing and a null field, so
    // "economy_wide vs economy_wide" collides exactly like a shared sector.
    await tariffsCollection<Document>(db).deleteMany({
      countryId: tariffLoser,
      $or: winningTariffs.map((tariff) => ({
        scopeType: tariff.scopeType,
        targetSectorType: tariff.targetSectorType ?? null,
        targetOriginCountryId: tariff.targetOriginCountryId ?? null,
        targetCorporationId: tariff.targetCorporationId ?? null,
      })),
    });
  }
  await tariffsCollection<Document>(db).updateMany(
    { countryId: fromCountryId },
    { $set: { countryId: toCountryId, updatedAt: now } }
  );
  await billsCollection<Document>(db).updateMany(
    { countryId: fromCountryId, status: { $in: NON_TERMINAL_BILL_STATUSES } },
    { $set: { status: "failed", failedAt: now, updatedAt: now } }
  );
  await billsCollection<Document>(db).updateMany(
    { countryId: fromCountryId },
    { $set: { countryId: toCountryId, updatedAt: now } }
  );

  // Intelligence is PURGED, not transferred.
  //
  // A dissolved country leaves the registry entirely (`countryAccess` answers
  // `registered: false`), so rows naming it as owner or as target would be
  // invisible to every surface while still being read by the turn phase and the
  // operation gates. The absorbing country does not inherit them either: a
  // network is an accumulation of access built by a service that no longer
  // exists, and handing one country another's stations for free would make
  // dissolving a state a cheap way to buy reach.
  //
  // The operation log is deliberately left alone: it is an append-only
  // historical record, and the incidents did happen.
  await db.collection(INTELLIGENCE_AGENCIES).deleteMany({ countryId: fromCountryId });
  for (const collection of [INTELLIGENCE_NETWORKS, INTELLIGENCE_COVERAGE]) {
    await db.collection(collection).deleteMany({
      $or: [{ ownerCountryId: fromCountryId }, { targetCountryId: fromCountryId }],
    });
  }
  await mergeNationalCorporations(db, fromCountryId, toCountryId, now);
}

/**
 * Merge absorbed National Corporations (`headquartersState: ""`) onto the survivor,
 * folding into a single `isPrimaryNationalCorporation` so resolvers cannot hit the
 * dissolved shell. Cash transfers only on currency match (mismatches demote instead of dissolving).
 */
async function mergeNationalCorporations(
  db: Db,
  fromCountryId: CountryId,
  toCountryId: CountryId,
  now: Date
): Promise<void> {
  const corps = corporationsCollection<Document>(db);

  const incumbentId = (
    await corps.findOne(
      { countryOwnerId: toCountryId, isPrimaryNationalCorporation: true },
      { projection: { _id: 1 } }
    )
  )?._id;
  const absorbedIds = (
    await corps
      .find(
        { countryOwnerId: fromCountryId, isPrimaryNationalCorporation: true },
        { projection: { _id: 1 } }
      )
      .toArray()
  ).map((c) => c._id);

  // Corporations the REGION sweep cannot reach, captured before the re-scope
  // below makes them indistinguishable from the survivor's own. Both
  // `evacuateRegionPolitics` (domicile) and `convertTransferredResidentsCurrency`
  // (denomination) key on `headquartersState`, and
  // `buildNationalCorporationDoc` sets it to "" — a National Corporation sits in
  // no region — so neither pass has ever touched one.
  const strandedIds = (
    await corps
      .find(
        {
          countryId: fromCountryId,
          $or: [
            { headquartersState: "" },
            { headquartersState: null },
            { headquartersState: { $exists: false } },
          ],
        },
        { projection: { _id: 1 } }
      )
      .toArray()
  ).map((c) => c._id);

  // Everything the dissolved state owned is now owned by the survivor.
  await corps.updateMany(
    { countryOwnerId: fromCountryId },
    { $set: { countryOwnerId: toCountryId, updatedAt: now } }
  );

  // Domicile follows the state. Keyed on `countryId`, NOT on ownership: a firm
  // the dissolved state had nationalised ABROAD keeps its own domicile. Owning a
  // company is not the same as housing it, and conflating the two is how a merge
  // quietly annexes a foreign multinational.
  await corps.updateMany(
    { countryId: fromCountryId },
    { $set: { countryId: toCountryId, updatedAt: now } }
  );

  // Denomination follows the domicile, through the SHARED converter so a
  // National Corporation's capital, its sectors and its open orders all cross at
  // the one merge rate every other pot of money crosses at. Left undone, the
  // unified state's own enterprises keep quoting the currency of the country
  // that stopped existing.
  //
  // A missing rate leaves the balance alone rather than converting at 1. That is
  // the resident converter's policy, not the national treasury's, and it applies
  // here for the reason the treasury's does not: a corporation SURVIVES the
  // merge, so a later pass can still re-denominate it, whereas a dissolved
  // country's ledger has no later pass.
  if (strandedIds.length > 0) {
    const pair = await loadFxScalePair(db, fromCountryId, toCountryId);
    if (pair.kind === "convert") {
      const stranded = await corps.find<Corporation>({ _id: { $in: strandedIds } }).toArray();
      for (const corp of stranded) {
        await convertCorpCurrency(db, corp, pair.newCurrency, pair.fxByCurrency, now, true);
      }
    }
  }

  // With no incumbent the first absorbed primary simply becomes the survivor's —
  // returning here instead would leave the unified country with every absorbed
  // primary still flagged, which is the same two-primary state on a country that
  // had one of its own. The rest fold into it exactly as they would into an
  // incumbent.
  const survivorId = incumbentId ?? absorbedIds[0];
  if (!survivorId) return;

  // Re-read AFTER the re-scope and the conversion: the balances and currency
  // codes the fold below reasons about are the converted ones, not the values
  // these documents held when the merge started.
  const survivor = await corps.findOne({ _id: survivorId });
  if (!survivor) return;
  const absorbed = await corps.find<Corporation>({ _id: { $in: absorbedIds } }).toArray();
  const indebted = await bankLoansCollection(db)
    .find(
      {
        borrowerType: "corporation",
        borrowerId: { $in: absorbedIds },
        status: { $in: ["pending", "current", "arrears", "defaulted"] },
        outstanding: { $gt: 0 },
      },
      { projection: { borrowerId: 1 } }
    )
    .toArray();
  const heldBonds = await bondsCollection(db)
    .find(
      { "holders.corporationId": { $in: absorbedIds }, matured: false },
      { projection: { holders: 1 } }
    )
    .toArray();
  const debtIds = new Set([
    ...indebted.map((loan) => String(loan.borrowerId)),
    ...heldBonds.flatMap((bond) =>
      (bond.holders ?? []).map((holder) => String(holder.corporationId))
    ),
    ...absorbed
      .filter((shell) => hasRetainedFinancialEstate(shell))
      .map((shell) => String(shell._id)),
  ]);
  const foldIds = absorbedIds.filter((id) => !debtIds.has(String(id)));
  const deferredIds = absorbedIds.filter(
    (id) => debtIds.has(String(id)) && String(id) !== String(survivor._id)
  );
  if (deferredIds.length)
    await corps.updateMany(
      { _id: { $in: deferredIds } },
      { $set: { isPrimaryNationalCorporation: false, updatedAt: now } }
    );

  const absorbedSectors = await corporateSectorsCollection(db)
    .find({ corporationId: { $in: foldIds } })
    .toArray();
  const transitionKeys = await reserveSectorsForTransition(
    db,
    absorbedSectors,
    "country_national_corporation_merge",
    `country-merge:${fromCountryId}:${toCountryId}:${now.getTime()}`
  );
  if (!transitionKeys) {
    throw new Error(
      "A National Corporation site carries a construction loan. Consolidate after it is repaid."
    );
  }
  const transitionKeyBySectorId = new Map(
    absorbedSectors.map((sector, index) => [sector._id.toHexString(), transitionKeys[index]])
  );
  const movedSectorIds: ObjectId[] = [];

  for (const shell of absorbed) {
    if (String(shell._id) === String(survivor._id)) continue;
    if (debtIds.has(String(shell._id))) continue;

    for (const sector of absorbedSectors.filter(
      (row) => row.corporationId.toString() === shell._id.toString()
    )) {
      const transitionKey = transitionKeyBySectorId.get(sector._id.toHexString());
      if (!transitionKey) throw new Error("A secured sector reservation was lost");
      const moved = await corporateSectorsCollection(db).updateOne(
        {
          _id: sector._id,
          corporationId: shell._id,
          "constructionPropertyTransition.key": transitionKey,
        },
        { $set: { corporationId: survivor._id, updatedAt: now } }
      );
      if (moved.matchedCount !== 1)
        throw new Error("A sector changed during National Corporation consolidation");
      movedSectorIds.push(sector._id);
    }
    await bondsCollection(db).updateMany(
      { corporationId: shell._id },
      { $set: { corporationId: survivor._id, issuerName: survivor.name, updatedAt: now } }
    );
    await repointShareholderEntries(db, shell._id, survivor._id, now);

    const cash = Number(shell.liquidCapital ?? 0);
    const sameCurrency =
      (shell.liquidCurrencyCode ?? null) === (survivor.liquidCurrencyCode ?? null);
    if (cash !== 0 && sameCurrency) {
      await corps.updateOne(
        { _id: survivor._id },
        { $inc: { liquidCapital: cash }, $set: { updatedAt: now } }
      );
      await corps.updateOne({ _id: shell._id }, { $set: { liquidCapital: 0, updatedAt: now } });
    }

    // Anyone holding shares IN the shell would lose them with the document, so a
    // shell that was ever floated is demoted rather than dissolved. A National
    // Corporation is built with `totalShares: 0`, so this is a guard against the
    // unexpected, not an ordinary path.
    const hasOwnHolders = Array.isArray(shell.shareholders) && shell.shareholders.length > 0;
    if ((cash === 0 || sameCurrency) && !hasOwnHolders) {
      await corps.deleteOne({ _id: shell._id });
      await recordCorporationExit(db, shell, {
        reason: "national_corporation_merged",
        successorId: survivor._id,
        now,
      });
    } else {
      // Demote but keep: the invariant that matters is one PRIMARY, and a
      // stranded balance is easier to find on a named corporation than in a
      // deleted one.
      await corps.updateOne(
        { _id: shell._id },
        { $set: { isPrimaryNationalCorporation: false, updatedAt: now } }
      );
    }
  }

  await Promise.all(
    movedSectorIds.map((sectorId) =>
      releaseConstructionPropertyTransition(
        db,
        sectorId,
        transitionKeyBySectorId.get(sectorId.toHexString())!
      )
    )
  );
}

/**
 * Move a dissolving corporation's shareholdings onto the survivor, merging
 * duplicate holder rows with share-weighted cost basis on each issuer.
 */
async function repointShareholderEntries(
  db: Db,
  fromCorpId: unknown,
  toCorpId: unknown,
  now: Date
): Promise<void> {
  const corps = corporationsCollection<Document>(db);
  const issuers = await corps.find({ "shareholders.corporationId": fromCorpId }).toArray();

  const issuerOps: AnyBulkWriteOperation<Document>[] = [];
  for (const issuer of issuers) {
    const entries = (issuer.shareholders ?? []) as Array<{
      corporationId?: unknown;
      shares?: number;
      avgCostPerShare?: number;
    }>;
    const isFrom = (e: { corporationId?: unknown }) =>
      e.corporationId != null && String(e.corporationId) === String(fromCorpId);
    const isTo = (e: { corporationId?: unknown }) =>
      e.corporationId != null && String(e.corporationId) === String(toCorpId);

    const moving = entries.filter(isFrom);
    if (moving.length === 0) continue;
    const standing = entries.filter(isTo);

    const shares =
      moving.reduce((a, e) => a + Number(e.shares ?? 0), 0) +
      standing.reduce((a, e) => a + Number(e.shares ?? 0), 0);
    const cost =
      moving.reduce((a, e) => a + Number(e.shares ?? 0) * Number(e.avgCostPerShare ?? 0), 0) +
      standing.reduce((a, e) => a + Number(e.shares ?? 0) * Number(e.avgCostPerShare ?? 0), 0);

    const merged = {
      corporationId: toCorpId,
      shares,
      avgCostPerShare: shares > 0 ? cost / shares : 0,
    };
    const kept = entries.filter((e) => !isFrom(e) && !isTo(e));

    issuerOps.push({
      updateOne: {
        filter: { _id: issuer._id },
        update: { $set: { shareholders: [...kept, merged], updatedAt: now } },
      },
    });
  }
  if (issuerOps.length > 0) {
    await corps.bulkWrite(issuerOps, { ordered: false });
  }
}

/**
 * Cancel in-flight elections belonging to the absorbed state (including races
 * already re-keyed onto the survivor whose `electionType` belongs to the
 * dissolved constitution per `officeRemapFor`) so retired offices cannot resolve.
 */
async function cancelAbsorbedElections(
  db: Db,
  fromCountryId: CountryId,
  toCountryId: CountryId
): Promise<number> {
  const live = { status: { $in: ["active", "upcoming"] as const } };

  // 1. Every live race still keyed to the country being absorbed.
  const strays = await electionsCollection<{ _id: import("mongodb").ObjectId }>(db)
    .find({ countryId: fromCountryId, ...live })
    .project<{ _id: import("mongodb").ObjectId }>({ _id: 1 })
    .toArray();

  // 2. Live races on the SURVIVOR whose electionType belongs to the dissolved
  //    constitution — they arrived through the region re-key. The office remap
  //    table tells us which types were the absorbed side's (mapped or retiring,
  //    both end with the country); a type it does not name is some third
  //    constitution's business and is left alone. The survivor never scheduled
  //    these races itself — its own spawners only ever create its declared
  //    office families — so cancelling loses no contest the survivor's own
  //    machinery would not re-run.
  const table = officeRemapFor(fromCountryId, toCountryId);
  const absorbedTypes = new Set(table ? Object.keys(table) : []);
  const survivorLive = await electionsCollection<{
    _id: import("mongodb").ObjectId;
    electionType: string;
  }>(db)
    .find({ countryId: toCountryId, ...live })
    .project<{ _id: import("mongodb").ObjectId; electionType: string }>({ _id: 1, electionType: 1 })
    .toArray();
  const foreign = survivorLive.filter((e) => absorbedTypes.has(e.electionType));

  const ids = [...strays, ...foreign].map((e) => e._id);
  if (ids.length === 0) return 0;

  await electionCandidatesCollection<Document>(db).deleteMany({ electionId: { $in: ids } });
  const res = await electionsCollection<Document>(db).deleteMany({ _id: { $in: ids } });
  if ((res?.deletedCount ?? 0) > 0) {
    console.log(
      `[mergeCountry] ${fromCountryId}->${toCountryId}: cancelled ${res.deletedCount} in-flight ` +
        `election(s) of the absorbed country`
    );
  }
  return res?.deletedCount ?? 0;
}
