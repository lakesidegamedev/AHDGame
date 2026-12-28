import type { Db, ObjectId } from "mongodb";
import type { Referendum } from "@/lib/db/types/referendum";
import { getCountryConfig } from "@/lib/constants/countries";
import { CURRENCY_SYMBOLS, type CurrencyCode } from "@/lib/constants/currencyCodes";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { statesCollection } from "@/lib/db/repositories/states";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import type { ExitNegotiationState, ExitSide } from "@/lib/referendum/rules/exitNegotiation";
import {
  sovereigntyMemberRegionIds,
  sovereigntyRegionIn,
} from "@/lib/referendum/rules/sovereigntyRegions";
import type { SovereigntyCrisisState } from "@/lib/referendum/rules/sovereigntyCrisis";
import { resolveDefenseLineFrom } from "@/lib/turn/defenseEnvelope";

export interface ExitTalksView {
  countryId: string;
  referendumId: string;
  regionName: string;
  parentName: string;
  currencySymbol: string;
  currentTurn: number;
  /** Sides this viewer may speak for. Empty for everyone else. */
  sides: ExitSide[];
  negotiation: ExitNegotiationState | null;
  crisis: SovereigntyCrisisState | null;
  /** What the split is measured against. */
  basis: { gdpShare: number; debt: number; cash: number; defenseLine: number };
}

/** The negotiating room, for a referendum that has one open. */
export async function loadExitTalksView(
  db: Db,
  ref: Referendum,
  viewer: { characterId: ObjectId | null; isAdmin: boolean; currentTurn: number }
): Promise<ExitTalksView | null> {
  const negotiation = ref.exitNegotiation ?? null;
  const crisis = ref.status === "crisis" ? (ref.sovereigntyCrisis ?? null) : null;
  const open = ref.status === "negotiating" || crisis != null;
  // Once agreed, the terms stay on show while parliament votes and afterwards.
  if (!open && negotiation?.status !== "agreed") return null;

  const members = sovereigntyMemberRegionIds(ref.regionId);
  const [states, budget, isNational, regionalOffice] = await Promise.all([
    statesCollection(db)
      .find({ countryId: ref.countryId }, { projection: { gdp: 1, name: 1 } })
      .toArray(),
    federalBudgetCollection(db).findOne({ countryId: ref.countryId }),
    open && viewer.characterId
      ? isSittingLeader(db, ref.countryId, viewer.characterId)
      : Promise.resolve(false),
    open && viewer.characterId
      ? governorOfficeStateCollection(db).findOne(
          {
            countryId: ref.countryId,
            stateId: { $in: members },
            characterId: viewer.characterId,
          },
          { projection: { _id: 1 } }
        )
      : Promise.resolve(null),
  ]);
  const total = states.reduce((sum, state) => sum + (state.gdp ?? 0), 0);
  const leaving = states
    .filter((state) => members.includes(String(state._id)))
    .reduce((sum, state) => sum + (state.gdp ?? 0), 0);
  const parent = getCountryConfig(ref.countryId);
  return {
    countryId: ref.countryId,
    referendumId: String(ref._id),
    regionName:
      sovereigntyRegionIn(ref.countryId, ref.regionId)?.displayName ??
      states.find((state) => String(state._id) === ref.regionId)?.name ??
      ref.regionId,
    parentName: parent.name,
    currencySymbol: CURRENCY_SYMBOLS[(budget?.currencyCode ?? parent.currencyCode) as CurrencyCode],
    currentTurn: viewer.currentTurn,
    sides: open
      ? [
          ...(isNational || viewer.isAdmin ? (["national"] as const) : []),
          ...(regionalOffice || viewer.isAdmin ? (["regional"] as const) : []),
        ]
      : [],
    negotiation,
    crisis,
    basis: {
      gdpShare: total > 0 ? leaving / total : 0,
      debt: budget?.debt?.principal ?? 0,
      cash: budget?.treasuryCashLocal ?? budget?.treasuryBalance ?? 0,
      defenseLine: resolveDefenseLineFrom(budget),
    },
  };
}
