import type { Db } from "mongodb";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { WESTERN_SANCTIONS_BLOC } from "@/lib/trade/rules/investmentSanctions";

export interface DiplomacyMapOverlay {
  warCountryIds: string[];
  sanctionSourceIds: string[];
  sanctionTargetIds: string[];
  activeWarCount: number;
  activeSanctionCount: number;
}

/** Lightweight country-set overlay for `/world` Wars & Sanctions map modes. */
export async function loadDiplomacyMapOverlay(db: Db): Promise<DiplomacyMapOverlay> {
  const gameState = await gameStateCollection<{
    _id: string;
    currentTurn?: number;
    currentYear?: number;
    preset?: string;
  }>(db).findOne({ _id: "current" }, { projection: { currentTurn: 1, currentYear: 1, preset: 1 } });
  const currentTurn = gameState?.currentTurn ?? 0;
  const currentYear = gameState?.currentYear ?? 2027;
  const preset = gameState?.preset ?? null;

  const [conflicts, embargoes] = await Promise.all([
    conflictsCollection<Pick<ConflictDoc, "sideA" | "sideB" | "status">>(db)
      .find(
        { status: { $ne: "resolved" } },
        { projection: { "sideA.countries": 1, "sideB.countries": 1, status: 1 } }
      )
      .toArray(),
    tradeEmbargoesCollection<Pick<TradeEmbargo, "sourceCountry" | "targetCountry" | "expiresTurn">>(
      db
    )
      .find(
        { $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }] },
        { projection: { sourceCountry: 1, targetCountry: 1, expiresTurn: 1 } }
      )
      .toArray(),
  ]);

  const warCountryIds = new Set<string>();
  for (const conflict of conflicts) {
    for (const c of conflict.sideA?.countries ?? []) warCountryIds.add(c);
    for (const c of conflict.sideB?.countries ?? []) warCountryIds.add(c);
  }

  const sanctionSourceIds = new Set<string>();
  const sanctionTargetIds = new Set<string>();
  for (const embargo of embargoes) {
    sanctionSourceIds.add(embargo.sourceCountry);
    sanctionTargetIds.add(embargo.targetCountry);
  }

  const is2027World = preset === "2027-default" || (preset == null && currentYear >= 2027);
  if (is2027World) {
    const lockoutTarget = "RU";
    sanctionTargetIds.add(lockoutTarget);
    for (const code of Object.keys(COUNTRY_CONFIGS)) {
      if (code !== lockoutTarget && WESTERN_SANCTIONS_BLOC.has(code)) {
        sanctionSourceIds.add(code);
      }
    }
  }

  return {
    warCountryIds: [...warCountryIds].sort(),
    sanctionSourceIds: [...sanctionSourceIds].sort(),
    sanctionTargetIds: [...sanctionTargetIds].sort(),
    activeWarCount: conflicts.length,
    activeSanctionCount: embargoes.length + (is2027World ? 1 : 0),
  };
}
