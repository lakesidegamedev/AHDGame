import type { Db, ObjectId } from "mongodb";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { defenceContractsCollection } from "@/lib/db/repositories/defenceContracts";
import { extractionContractsCollection } from "@/lib/db/repositories/extractionContracts";
import { activeExtractionContractFilter } from "@/lib/db/collections/extractionContracts";

/** Rights and commitments do not follow a site merely because its owner changes. */
export async function sectorTransferObligationRefusal(
  db: Db,
  parentId: ObjectId,
  sectors: readonly CorporateSector[]
): Promise<string | null> {
  if (sectors.some((sector) => sector.forSale != null))
    return "A selected site is listed for sale. Remove its listing before transferring it.";
  if (sectors.some((sector) => sector.contractMutationOwner != null))
    return "A selected site is processing a government contract. Try again after it completes.";
  const defence = sectors.filter((sector) => sector.sectorType === "defense");
  if (
    defence.length &&
    (await defenceContractsCollection(db).findOne(
      {
        corporationId: parentId,
        sectorId: { $in: defence.map((sector) => sector._id) },
        status: { $in: ["pending", "active"] },
      },
      { projection: { _id: 1 } }
    ))
  )
    return "A selected site has a pending or active defence contract. Finish or resolve it before transferring the site.";
  const extraction = sectors.filter((sector) => sector.sectorType === "extraction");
  if (
    extraction.length &&
    (await extractionContractsCollection(db).findOne(
      {
        corporationId: parentId,
        $or: extraction.map((sector) => ({
          stateId: sector.stateId,
          ...(sector.countryId ? { countryId: sector.countryId } : {}),
        })),
        ...activeExtractionContractFilter(),
      },
      { projection: { _id: 1 } }
    ))
  )
    return "The parent holds extraction rights in a selected site's region. Those rights cannot follow the site; resolve them before transferring it.";
  return null;
}
