import type { Db } from "mongodb";
import {
  getCountryConfig,
  isParliamentarySystem,
  type CountryConfig,
  type CountryId,
} from "@/lib/constants/countries";
import { getEraMonetaryBaseline } from "@/lib/constants/monetaryEra";
import { MONETARY_BASELINES } from "@/lib/constants/currencies";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";
import { officeKeyForElectionType } from "@/lib/utils/electionLabels";
import { computeEconomicReferendum, type ReferendumResult } from "./economicReferendum";
import { loadReferendumInputs, loadStateReferendumInputs } from "@/lib/elections/referendumInputs";
import { loadResponseCredit } from "@/lib/elections/responseCredit";

/**
 * True when an election is the confidence-granting lower-chamber general race
 * in a parliamentary system (e.g., UK Commons / snap_commons, DE Bundestag, JP
 * Shugiin, IE Dail, CA Commons) so economic performance hits the ruling
 * coalition directly.
 */
export function isParliamentaryLowerChamberRace(args: {
  countryId: CountryId;
  electionType: string;
  governmentType?: CountryConfig["governmentType"];
  preset?: string;
}): boolean {
  const config = getCountryConfig(args.countryId);
  const govType = args.governmentType ?? config.governmentType;
  if (
    !isParliamentarySystem({
      governmentType: govType,
    } as Pick<CountryConfig, "governmentType">)
  ) {
    return false;
  }
  const officeKey = officeKeyForElectionType(args.electionType, args.countryId);
  return officeKey === getLowerChamberOfficeType(args.countryId, args.preset);
}

/**
 * Resolve national economic referendum share pts for a parliamentary coalition
 * race. Computed once per (countryId, turnNumber) and memoized by the caller.
 */
export async function loadParliamentaryReferendumSharePts(
  db: Db,
  countryId: CountryId,
  turnNumber: number,
  preset: string | undefined,
  eraYearNumber: number | null
): Promise<ReferendumResult | null> {
  const [miseryInputs, responseCredit, referendumConfig] = await Promise.all([
    loadReferendumInputs(db, countryId),
    loadResponseCredit(db, countryId, turnNumber),
    typeof gameConfigCollection(db).findOne === "function"
      ? gameConfigCollection(db).findOne(
          { _id: "default" },
          { projection: { consumerInflationExpectationsEnabled: 1 } }
        )
      : Promise.resolve(null),
  ]);
  const year = eraYearNumber ?? (preset ? getStartingYearForPreset(preset) : null);
  const eraInflationTarget =
    year === null
      ? undefined
      : (getEraMonetaryBaseline(countryId, year)?.targetInflation ??
        (year >= 1999 ? MONETARY_BASELINES[countryId]?.targetInflation : undefined));

  return computeEconomicReferendum(
    {
      ...miseryInputs,
      inflationTargetPct: eraInflationTarget,
      strongerPriceInstability: referendumConfig?.consumerInflationExpectationsEnabled === true,
    },
    1,
    preset,
    responseCredit
  );
}

/**
 * Resolve state economic referendum share pts for a regional executive own-race
 * (Governor / Premier / Minister-President), combining state unemployment,
 * poverty, real income trend, and cost of living with national inflation.
 */
export async function loadRegionalExecutiveReferendumSharePts(
  db: Db,
  countryId: CountryId,
  stateId: string,
  preset: string | undefined,
  eraYearNumber: number | null
): Promise<ReferendumResult | null> {
  const year = eraYearNumber ?? (preset ? getStartingYearForPreset(preset) : null);
  const [miseryInputs, referendumConfig] = await Promise.all([
    loadStateReferendumInputs(db, countryId, stateId),
    typeof gameConfigCollection(db).findOne === "function"
      ? gameConfigCollection(db).findOne(
          { _id: "default" },
          { projection: { consumerInflationExpectationsEnabled: 1 } }
        )
      : Promise.resolve(null),
  ]);
  const eraInflationTarget =
    year === null
      ? undefined
      : (getEraMonetaryBaseline(countryId, year)?.targetInflation ??
        (year >= 1999 ? MONETARY_BASELINES[countryId]?.targetInflation : undefined));

  return computeEconomicReferendum(
    {
      ...miseryInputs,
      inflationTargetPct: eraInflationTarget,
      strongerPriceInstability: referendumConfig?.consumerInflationExpectationsEnabled === true,
    },
    1,
    preset
  );
}
