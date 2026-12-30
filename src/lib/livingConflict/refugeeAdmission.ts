import type { Db } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import {
  REFUGEE_ADMISSION_LAW_IDS,
  refugeeAdmissionAuthorization,
  type RefugeeAdmissionAuthorization,
} from "./rules/refugeeReception";

/** The host's enacted asylum and border laws, folded into an admission multiplier. */
export async function loadRefugeeAdmissionAuthorization(
  db: Db,
  countryId: string
): Promise<RefugeeAdmissionAuthorization> {
  const laws = await enactedLawsCollection(db)
    .find(
      {
        scope: "national",
        repealedAt: { $exists: false },
        legislationTypeId: { $in: [...REFUGEE_ADMISSION_LAW_IDS] },
        ...(countryId === COUNTRY_CONFIGS.US.id
          ? { $or: [{ countryId }, { countryId: { $exists: false } }] }
          : { countryId }),
      },
      { projection: { legislationTypeId: 1, policyOptionIndex: 1, enactedAt: 1 } }
    )
    .toArray();
  return refugeeAdmissionAuthorization(
    laws.map((law) => ({
      legislationTypeId: law.legislationTypeId,
      policyOptionIndex: law.policyOptionIndex,
      enactedAt: law.enactedAt instanceof Date ? law.enactedAt.getTime() : Number.NaN,
    }))
  );
}
