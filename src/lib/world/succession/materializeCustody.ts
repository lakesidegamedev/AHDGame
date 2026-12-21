import { ObjectId, type ClientSession, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Corporation } from "@/lib/db/types/corporation";
import type { MilitaryUnit } from "@/lib/db/types/militaryUnit";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import type { SuccessionCustodyAssignment } from "./rules/custody";
import type { FederationStateTransferPlan } from "./territoryTransferPlan";
import { type FederationArchivedRegionRow } from "./materializeTerritory";
import { type FederationArchivedPublicCorporation } from "./materializePublicCorporations";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import { federationCustodyRecordsCollection } from "@/lib/db/repositories/federationCustodyRecords";
import { federationArchivedRegionRowsCollection } from "@/lib/db/repositories/federationArchivedRegionRows";
import { federationArchivedPublicCorporationsCollection } from "@/lib/db/repositories/federationArchivedPublicCorporations";

export interface FederationCustodyRecord {
  _id: string;
  applicationId: string;
  assignment: SuccessionCustodyAssignment;
  /** Original unit or enterprise shell. Facility originals live in the region archive. */
  sourceDocument?: MilitaryUnit | Corporation;
}

function objectIdFromAsset(assetId: string, prefix: string): ObjectId {
  const value = assetId.slice(prefix.length);
  if (!assetId.startsWith(prefix) || !/^[a-f\d]{24}$/i.test(value))
    throw new Error("Federation custody asset has an invalid source ID");
  return new ObjectId(value);
}

/** Apply physical custody after departed regional rows have been archived, in
 * the same transaction. A background unit or shell leaves the detailed source;
 * a retained force must not be stationed in departed territory (unlocated or
 * off-map stations stay with the source). */
export async function materializeFederationCustody(input: {
  db: Db;
  session: ClientSession;
  applicationId: string;
  sourceCountryId: CountryId;
  assignments: readonly SuccessionCustodyAssignment[];
  transfers: readonly FederationStateTransferPlan[];
}): Promise<number> {
  const { db, session, applicationId, sourceCountryId, assignments, transfers } = input;
  const transferByState = new Map(transfers.map((row) => [row.stateId, row]));
  if (
    !applicationId ||
    transfers.length === 0 ||
    transferByState.size !== transfers.length ||
    new Set(assignments.map((assignment) => assignment.assetId)).size !== assignments.length
  )
    throw new Error("Federation custody needs a complete approved inventory");
  const forceIds: ObjectId[] = [];
  const shellIds: ObjectId[] = [];
  const enterpriseArchiveIds: string[] = [];
  const retainedSectorIds: ObjectId[] = [];
  for (const assignment of assignments) {
    if (assignment.assetId.startsWith("force:")) {
      if (assignment.kind !== "conventional-force" && assignment.kind !== "strategic-force")
        throw new Error("Federation custody force has an invalid kind");
      forceIds.push(objectIdFromAsset(assignment.assetId, "force:"));
    } else if (assignment.assetId.startsWith("enterprise-shell:")) {
      if (assignment.kind !== "public-enterprise")
        throw new Error("Federation custody enterprise shell has an invalid kind");
      shellIds.push(objectIdFromAsset(assignment.assetId, "enterprise-shell:"));
    } else if (assignment.assetId.startsWith("enterprise:")) {
      if (assignment.kind !== "public-enterprise")
        throw new Error("Federation custody enterprise has an invalid kind");
      const sectorId = objectIdFromAsset(assignment.assetId, "enterprise:");
      if (assignment.disposition === "aggregate-background") {
        enterpriseArchiveIds.push(`${applicationId}:corporateSectors:${sectorId.toString()}`);
      } else {
        retainedSectorIds.push(sectorId);
      }
    } else {
      throw new Error("Federation custody has an unknown asset type");
    }
  }

  const units = militaryUnitsCollection(db);
  const corporations = corporationsCollection(db);
  const sectors = corporateSectorsCollection(db);
  const archivedCorpColl =
    federationArchivedPublicCorporationsCollection<FederationArchivedPublicCorporation>(db);
  const archivedRowColl = federationArchivedRegionRowsCollection<FederationArchivedRegionRow>(db);

  const unitRows = forceIds.length
    ? await units
        .find({ _id: { $in: forceIds }, countryId: sourceCountryId }, { session })
        .toArray()
    : [];
  const corpRows = shellIds.length
    ? await corporations.find({ _id: { $in: shellIds } }, { session }).toArray()
    : [];
  const archivedCorpRows = shellIds.length
    ? await archivedCorpColl
        .find(
          {
            _id: { $in: shellIds.map((id) => `${applicationId}:${id.toString()}`) },
            applicationId,
          },
          { session }
        )
        .toArray()
    : [];
  const shellSectorRows = shellIds.length
    ? await sectors
        .find({ corporationId: { $in: shellIds } }, { projection: { corporationId: 1 }, session })
        .toArray()
    : [];
  const archivedEnterpriseRows = enterpriseArchiveIds.length
    ? await archivedRowColl
        .find(
          { _id: { $in: enterpriseArchiveIds }, applicationId, collection: "corporateSectors" },
          { session }
        )
        .toArray()
    : [];
  const retainedSectorRows = retainedSectorIds.length
    ? await sectors
        .find({ _id: { $in: retainedSectorIds }, countryId: sourceCountryId }, { session })
        .toArray()
    : [];

  const unitById = new Map(unitRows.map((row) => [row._id.toHexString(), row]));
  const corpById = new Map(corpRows.map((row) => [row._id.toHexString(), row]));
  const archivedCorpById = new Map(archivedCorpRows.map((row) => [row._id, row]));
  const sectorCountByCorpId = new Map<string, number>();
  for (const row of shellSectorRows) {
    const key = row.corporationId.toHexString();
    sectorCountByCorpId.set(key, (sectorCountByCorpId.get(key) ?? 0) + 1);
  }
  const archivedEnterpriseById = new Map(archivedEnterpriseRows.map((row) => [row._id, row]));
  const retainedSectorById = new Map(retainedSectorRows.map((row) => [row._id.toHexString(), row]));

  const deleteUnitIds: ObjectId[] = [];
  const deleteCorpIds: ObjectId[] = [];
  const records: FederationCustodyRecord[] = [];
  for (const assignment of assignments) {
    if (
      assignment.disposition !==
      (assignment.custodianEntityId === sourceCountryId
        ? "retain-detailed"
        : "aggregate-background")
    )
      throw new Error("Federation custody disposition disagrees with its custodian");
    let sourceDocument: MilitaryUnit | Corporation | undefined;
    if (assignment.assetId.startsWith("force:")) {
      const unitId = objectIdFromAsset(assignment.assetId, "force:");
      const unit = unitById.get(unitId.toHexString());
      if (!unit) throw new Error("Federation custody force is missing");
      const transfer = unit.station ? transferByState.get(unit.station) : undefined;
      if (
        (assignment.kind === "strategic-force") !==
        (unit.domain === "rocket" || unit.domain === "space")
      )
        throw new Error("Federation custody force changed location or kind");
      if (assignment.disposition === "retain-detailed") {
        // A ground unit is stationed on a strategic map region (eeu, nat) or
        // nowhere, never a state id, so its station cannot prove it sits in
        // departed territory. Only a retained strategic force carries a
        // state-level station that must follow its region (#4590).
        if (assignment.kind === "strategic-force" && transfer?.leavesDetailedSource)
          throw new Error("Retained federation force needs an approved playable station");
      } else {
        if (
          assignment.kind === "conventional-force" &&
          transfer &&
          transfer.successorEntityId !== assignment.custodianEntityId
        )
          throw new Error("Conventional federation force must follow its station");
        sourceDocument = unit;
        deleteUnitIds.push(unitId);
      }
    } else if (assignment.assetId.startsWith("enterprise-shell:")) {
      const corporationId = objectIdFromAsset(assignment.assetId, "enterprise-shell:");
      const corporation = corpById.get(corporationId.toHexString());
      const archived = archivedCorpById.get(`${applicationId}:${corporationId.toString()}`);
      if (archived && corporation)
        throw new Error("Federation public shell exists in both detailed and archived custody");
      const shell = corporation ?? archived?.value;
      if (
        !shell ||
        !isStateOwned(shell) ||
        (shell.countryOwnerId ?? shell.countryId) !== sourceCountryId ||
        (sectorCountByCorpId.get(corporationId.toHexString()) ?? 0) !== 0 ||
        (archived &&
          (assignment.disposition !== "aggregate-background" ||
            !archived.custodians.includes(assignment.custodianEntityId)))
      )
        throw new Error("Federation custody enterprise shell changed");
      if (assignment.disposition === "aggregate-background") {
        sourceDocument = shell;
        if (corporation) deleteCorpIds.push(corporationId);
      }
    } else if (assignment.assetId.startsWith("enterprise:")) {
      const sectorId = objectIdFromAsset(assignment.assetId, "enterprise:");
      if (assignment.disposition === "aggregate-background") {
        const archived = archivedEnterpriseById.get(
          `${applicationId}:corporateSectors:${sectorId.toString()}`
        );
        if (!archived || archived.successorEntityId !== assignment.custodianEntityId)
          throw new Error("Federation custody enterprise facility was not archived");
      } else {
        const sector = retainedSectorById.get(sectorId.toHexString());
        if (!sector || transferByState.get(sector.stateId)?.leavesDetailedSource !== false)
          throw new Error("Retained federation enterprise has no playable facility");
      }
    }
    records.push({
      _id: `${applicationId}:${assignment.assetId}`,
      applicationId,
      assignment,
      ...(sourceDocument ? { sourceDocument } : {}),
    });
  }
  if (deleteUnitIds.length) {
    const removed = await units.deleteMany(
      { _id: { $in: deleteUnitIds }, countryId: sourceCountryId },
      { session }
    );
    if (removed.deletedCount !== deleteUnitIds.length)
      throw new Error("Federation custody force changed");
  }
  if (deleteCorpIds.length) {
    const removed = await corporations.deleteMany({ _id: { $in: deleteCorpIds } }, { session });
    if (removed.deletedCount !== deleteCorpIds.length)
      throw new Error("Federation custody enterprise changed");
  }
  if (records.length)
    await federationCustodyRecordsCollection<FederationCustodyRecord>(db).insertMany(records, {
      session,
    });
  return records.length;
}
