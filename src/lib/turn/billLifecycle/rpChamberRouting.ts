import type { Db } from "mongodb";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

/**
 * Pure check for unicameral US RP bill routing: when the US runs in RP mode
 * (`regionMode === "rp"`) or has zero live `senate` seats, passed House bills
 * skip the second chamber and route directly to Presidential assent/veto.
 */
export function shouldRouteUsHouseBillDirectlyToExecutive(opts: {
  countryId?: string;
  currentChamber?: string;
  voteField: "votes" | "otherChamberVotes";
  regionMode?: "full" | "rp";
  senateSeatCount?: number;
}): boolean {
  if (opts.countryId !== undefined && !countryHasFeature("usAdmin", opts.countryId)) return false;
  if (opts.voteField !== "votes") return false;
  if (opts.currentChamber !== "house") return false;
  if (opts.regionMode === "rp") return true;
  if (opts.regionMode === "full") return false;
  return opts.senateSeatCount === 0;
}

/**
 * Returns true when a passed national US House bill should bypass the Senate
 * and route straight to Presidential assent/veto (RP mode only).
 */
export async function isUsHouseUnicameralRpRouting(
  db: Db,
  params: {
    configCountry: string;
    configLevel: string;
    billCountryId?: string;
    currentChamber?: string;
    voteField: "votes" | "otherChamberVotes";
  }
): Promise<boolean> {
  if (!countryHasFeature("usAdmin", params.configCountry)) return false;
  if (params.configLevel !== "national") return false;
  if (params.voteField !== "votes") return false;
  if (params.currentChamber !== "house") return false;

  const gsMode = await gameStateCollection<{ _id: string; regionMode?: "full" | "rp" }>(db).findOne(
    { _id: "current" },
    { projection: { regionMode: 1 } }
  );

  return shouldRouteUsHouseBillDirectlyToExecutive({
    countryId: params.billCountryId ?? params.configCountry,
    currentChamber: params.currentChamber,
    voteField: params.voteField,
    regionMode: gsMode?.regionMode,
  });
}

/**
 * Returns true when a passed national lower-chamber bill in Realpolitik mode
 * should bypass any suppressed upper chamber and route straight to executive
 * action (or enactment if the country has no separate executive window).
 */
export async function isRpUnicameralNationalRouting(
  db: Db,
  params: {
    configCountry: string;
    configLevel: string;
    billCountryId?: string;
    currentChamber?: string;
    voteField: "votes" | "otherChamberVotes";
  }
): Promise<boolean> {
  if (params.configLevel !== "national") return false;
  if (params.voteField !== "votes") return false;

  const gsMode = await gameStateCollection<{ _id: string; regionMode?: "full" | "rp" }>(db).findOne(
    { _id: "current" },
    { projection: { regionMode: 1 } }
  );

  if (gsMode?.regionMode === "rp") return true;
  return shouldRouteUsHouseBillDirectlyToExecutive({
    countryId: params.billCountryId ?? params.configCountry,
    currentChamber: params.currentChamber,
    voteField: params.voteField,
    regionMode: gsMode?.regionMode,
  });
}
