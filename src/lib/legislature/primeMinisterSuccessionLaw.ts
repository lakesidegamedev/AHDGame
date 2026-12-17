import type { Db, ObjectId } from "mongodb";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import type { LegislationType } from "@/lib/db/types/legislation";

const REQUIRE_ELECTION = 1;
export const PRIME_MINISTER_SUCCESSION_LAW_IDS = {
  UK: "uk_prime_minister_succession_election",
  JP: "jp_prime_minister_succession_election",
} as const;

export function supportsPrimeMinisterSuccessionLaw(
  countryId: string
): countryId is keyof typeof PRIME_MINISTER_SUCCESSION_LAW_IDS {
  return Object.hasOwn(PRIME_MINISTER_SUCCESSION_LAW_IDS, countryId);
}

export const primeMinisterSuccessionLegislationTypes: LegislationType[] = (
  [
    ["uk", PRIME_MINISTER_SUCCESSION_LAW_IDS.UK],
    ["jp", PRIME_MINISTER_SUCCESSION_LAW_IDS.JP],
  ] as const
).map(([countryScope, id]) => {
  return {
    _id: id,
    countryScope,
    name: "Prime Minister Succession and Elections Act",
    description:
      "Sets whether replacing a prime minister mid-term requires a lower-house election.",
    explanation:
      "The first government after a lower-house election forms as usual. This law determines whether a later appointment that changes the prime minister in that parliament requires a fresh election.",
    policyDomain: "governance",
    subCategory: "Elections",
    nationalOnly: true,
    allowedScope: "national",
    positions: [],
    policyOptions: [
      {
        id: `${id}_ordinary_formation`,
        name: "Ordinary government formation",
        explanation: "Parliament may appoint a replacement prime minister during its term.",
        stance: "center",
        effectDirection: -1,
        economic: 0,
        social: 0,
      },
      {
        id: `${id}_require_election`,
        name: "Require a fresh election",
        explanation:
          "Once a different prime minister takes office mid-term, the lower house dissolves and a snap election begins. The first prime minister confirmed after an election can take office normally.",
        stance: "center",
        effectDirection: 1,
        economic: 0,
        social: 0,
      },
    ],
  };
});

type PrimeMinister = Pick<GovernmentFormation, "pmCharacterId" | "pmNppId">;
type Mandate = NonNullable<GovernmentFormation["primeMinisterMandate"]>;

function primeMinisterKey(pm: PrimeMinister): string | null {
  if (pm.pmCharacterId) return `player:${String(pm.pmCharacterId)}`;
  if (pm.pmNppId) return `npp:${String(pm.pmNppId)}`;
  return null;
}

export function currentPrimeMinisterMandate(
  countryId: string,
  government: Pick<GovernmentFormation, "cycle" | "primeMinisterMandate" | keyof PrimeMinister>
): Mandate | undefined {
  if (!supportsPrimeMinisterSuccessionLaw(countryId)) return;
  const incumbent = primeMinisterKey(government);
  return (
    government.primeMinisterMandate ??
    (incumbent ? { incumbent, cycle: government.cycle ?? 0 } : undefined)
  );
}

export async function primeMinisterSuccessionUpdate(
  db: Db,
  countryId: string,
  government: GovernmentFormation | null,
  nomineeCharacterId: ObjectId | null,
  nomineeNppId?: ObjectId | null,
  continuing = false
): Promise<Pick<GovernmentFormation, "primeMinisterMandate" | "pmSuccessionElectionRequired">> {
  if (!government || !supportsPrimeMinisterSuccessionLaw(countryId)) return {};
  const incumbent = primeMinisterKey({ pmCharacterId: nomineeCharacterId, pmNppId: nomineeNppId });
  if (!incumbent) return {};
  const cycle = government.cycle ?? 0;
  const previous = currentPrimeMinisterMandate(countryId, government);
  const primeMinisterMandate = { incumbent, cycle };
  if (
    continuing ||
    primeMinisterKey(government) === incumbent ||
    previous?.cycle !== cycle ||
    previous.incumbent === incumbent
  ) {
    return { primeMinisterMandate };
  }

  const law = await enactedLawsCollection(db).findOne(
    {
      countryId,
      legislationTypeId: PRIME_MINISTER_SUCCESSION_LAW_IDS[countryId],
      scope: "national",
      repealedAt: { $exists: false },
    },
    { projection: { policyOptionIndex: 1 }, sort: { enactedAt: -1, _id: -1 } }
  );
  return {
    primeMinisterMandate,
    ...(law?.policyOptionIndex === REQUIRE_ELECTION ? { pmSuccessionElectionRequired: true } : {}),
  };
}
