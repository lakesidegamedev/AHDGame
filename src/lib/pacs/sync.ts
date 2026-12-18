import type { AnyBulkWriteOperation, Db, Document } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { politicalGroupsCollection } from "@/lib/db/repositories/politicalGroups";
import { pacRulesForCountry } from "./rules/config";
import { establishedGroupTemplates } from "./rules/defaults";
import { partySponsorHead, unionSponsorHead } from "./sponsorControl";

export async function syncCountryPoliticalGroups(
  db: Db,
  countryId: CountryId,
  now: Date,
  options?: { includeSponsored?: boolean }
): Promise<void> {
  const rules = pacRulesForCountry(countryId);
  if (!rules.enabled) return;
  const groups = politicalGroupsCollection<Document>(db);
  const templates = establishedGroupTemplates(countryId);
  const operations: AnyBulkWriteOperation<Document>[] = [];

  for (const template of templates) {
    const sourceKey = `established:${countryId.toLowerCase()}:${template.slug}`;
    operations.push({
      updateOne: {
        filter: { sourceKey },
        update: {
          $set: {
            name: template.name,
            policyArea: template.policyArea,
            description: template.description,
            alignedSectorTypes: template.alignedSectorTypes,
            updatedAt: now,
          },
          $setOnInsert: {
            sourceKey,
            countryId,
            kind: "established" as const,
            headCharacterId: null,
            treasury: 0,
            actionBudget: rules.defaultActionBudget,
            disbursementPct: 0,
            scrutiny: 0,
            unallocatedReceipts: 0,
            createdAt: now,
          },
        },
        upsert: true,
      },
    });
  }

  if (options?.includeSponsored) {
    const [parties, unions] = await Promise.all([
      politicalPartiesCollection(db)
        .find(
          { countryId },
          {
            projection: {
              _id: 1,
              sequentialId: 1,
              name: 1,
              abbreviation: 1,
              chairId: 1,
              viceChairId: 1,
            },
          }
        )
        .toArray(),
      unionsCollection(db)
        .find(
          { countryId, suspended: { $ne: true } },
          {
            projection: {
              _id: 1,
              name: 1,
              sectorType: 1,
              ownerId: 1,
              ownerType: 1,
            },
          }
        )
        .toArray(),
    ]);

    for (const party of parties) {
      const sourceKey = `party:${countryId.toLowerCase()}:${party.sequentialId}`;
      operations.push({
        updateOne: {
          filter: { sourceKey },
          update: {
            $set: {
              headCharacterId: partySponsorHead(party),
              updatedAt: now,
            },
            $setOnInsert: {
              sourceKey,
              name: `${party.name} PAC`,
              countryId,
              kind: "party" as const,
              policyArea: "party",
              description: `Party-sponsored PAC for ${party.name}.`,
              sponsorPartyId: String(party.sequentialId),
              treasury: 0,
              actionBudget: rules.defaultActionBudget,
              disbursementPct: 0,
              scrutiny: 0,
              unallocatedReceipts: 0,
              createdAt: now,
            },
          },
          upsert: true,
        },
      });
    }

    for (const union of unions) {
      const sourceKey = `union:${union._id.toHexString()}`;
      operations.push({
        updateOne: {
          filter: { sourceKey },
          update: {
            $set: {
              headCharacterId: unionSponsorHead(union),
              updatedAt: now,
            },
            $setOnInsert: {
              sourceKey,
              name: `${union.name} PAC`,
              countryId,
              kind: "union" as const,
              policyArea: union.sectorType,
              description: `Union-sponsored PAC for ${union.name}.`,
              sponsorUnionId: union._id,
              treasury: 0,
              actionBudget: rules.defaultActionBudget,
              disbursementPct: 0,
              scrutiny: 0,
              unallocatedReceipts: 0,
              createdAt: now,
            },
          },
          upsert: true,
        },
      });
    }
  }

  if (operations.length > 0) await groups.bulkWrite(operations);
}
