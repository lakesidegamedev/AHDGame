import { arabTradeMultiplier } from "@/lib/livingConflict/rules/arabRegional";
import type { LivingConflictState } from "@/lib/livingConflict/types";
import {
  crisisEconomicExposure,
  crisisMacroOutputMultiplier,
  russiaUkraineMacroMultiplier,
} from "@/lib/livingConflict/rules/economicExposure";
import type { Db } from "mongodb";
import { getMacroCountriesCollection } from "@/lib/db/collections/macroCountries";
import { computeMacroContribution } from "./kernel";
import { computeBackgroundOutlookModifiers } from "@/lib/antagonist/rules/backgroundOutlookEffects";
import { ACTIVE_MACRO_COUNTRY_FILTER, isActiveMacroCountry } from "./retirement";
import { isMacroTickTurn, MACRO_TICK_INTERVAL } from "./schedule";
import { advanceMacroGrowth } from "./rules/growth";
import { scaleMacroCapacity, tradeCapacityFactorAtTick } from "./rules/tradeFeedback";
import { MACRO_TURNS_PER_YEAR } from "./seedBuilder";
import {
  advanceBackgroundNation,
  isBackgroundNation,
  loadBackgroundNationContext,
  type BackgroundNationUpdate,
} from "./backgroundNation";
import { macroAggregateOutput, realizedOutputFactor } from "./rules/backgroundBudget";
import { markNationalIndexFunds, type NationalIndexMark } from "./nationalIndexFunds";
import {
  applyBackgroundForeignPolicy,
  loadBackgroundForeignContext,
  planBackgroundForeignPolicy,
  type ForeignPolicyPlan,
} from "./backgroundForeignPolicy";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { Document } from "mongodb";
import { livingConflictsCollection } from "@/lib/db/repositories/livingConflicts";

export interface MacroCountryTurnResult {
  countriesConsidered: number;
  countriesUpdated: number;
  updatedEntityIds: string[];
  /** Background countries that held a national election this tick (#5702). */
  nationalElections?: string[];
  /** Scripted foreign policy actions this tick (#5702 section 5). */
  foreignPolicy?: Awaited<ReturnType<typeof applyBackgroundForeignPolicy>>;
}

/**
 * Refresh sphere-macro kernels on their deterministic six-turn schedule.
 * Non-tick turns are a no-op; held contributions stay as last computed.
 */
export async function processMacroCountryTurn(
  db: Db,
  turn: number
): Promise<MacroCountryTurnResult> {
  const collection = await getMacroCountriesCollection(db);
  const tickBucket = (turn - 1) % MACRO_TICK_INTERVAL;
  const countries = await collection
    .find(
      { tickBucket, ...ACTIVE_MACRO_COUNTRY_FILTER },
      // The contribution is recomputed; brief history belongs to country briefings.
      { projection: { contribution: 0, briefMemory: 0 } }
    )
    .toArray();
  const updatedEntityIds: string[] = [];
  const nationalElections: string[] = [];
  let foreignPolicy: MacroCountryTurnResult["foreignPolicy"];
  const now = new Date();

  for (const country of countries) {
    // Retained as an invariant check and for simple test/in-memory adapters
    // that do not implement Mongo filters.
    if (!isActiveMacroCountry(country)) continue;
    if (!isMacroTickTurn(turn, country.entityId)) continue;
    updatedEntityIds.push(country.entityId);
  }
  const due = countries.filter(
    (country) => isActiveMacroCountry(country) && isMacroTickTurn(turn, country.entityId)
  );
  if (due.length > 0) {
    const backgroundDue = due.filter(isBackgroundNation);
    const [config, crisis, nationReads, foreignContext] = await Promise.all([
      gameStateCollection<Document>(db).findOne(
        { _id: "current" as never },
        { projection: { currentYear: 1, resetWorldId: 1 } }
      ),
      livingConflictsCollection<LivingConflictState>(db)
        .find(
          {
            defKey: {
              $in: ["yugoslav_dissolution", "russia_ukraine_security", "arab_uprisings"],
            },
          },
          {
            projection: {
              defKey: 1,
              hasOpened: 1,
              status: 1,
              phaseLevel: 1,
              tracks: 1,
              representedActors: 1,
              arabRegional: 1,
              realizedInfrastructureDamage: 1,
            },
          }
        )
        .toArray(),
      loadBackgroundNationContext(db, due, {
        year: null,
        worldSeed: "",
        turnsPerYear: MACRO_TURNS_PER_YEAR,
      }),
      loadBackgroundForeignContext(db, backgroundDue, turn),
    ]);
    const nationContext = nationReads
      ? {
          ...nationReads,
          year:
            typeof config?.currentYear === "number" && Number.isFinite(config.currentYear)
              ? config.currentYear
              : 2027,
          worldSeed: String(config?.resetWorldId ?? "world"),
        }
      : null;
    const indexMarks: NationalIndexMark[] = [];
    // Scripted foreign policy for the same countries (#5702 section 5).
    const foreignPlans: ForeignPolicyPlan[] = [];
    const countryWrite = collection.bulkWrite(
      due.map((country) => {
        const exposure = crisisEconomicExposure(
          crisis,
          { _id: country.entityId, countryId: country.entityId },
          country.livingConflictExposure,
          turn,
          MACRO_TICK_INTERVAL
        );
        const persistExposure =
          country.livingConflictExposure ||
          exposure.displacedShare > 0 ||
          exposure.hostingShare > 0 ||
          exposure.infrastructureDamage > 0;
        const baseShock =
          Number.isFinite(country.shockModifier) && country.shockModifier > 0
            ? country.shockModifier
            : 1;
        const shockModifier =
          baseShock *
          crisisMacroOutputMultiplier(exposure) *
          arabTradeMultiplier(
            crisis?.find((state) => state.defKey === "arab_uprisings"),
            country.entityId
          ) *
          russiaUkraineMacroMultiplier(crisis, country.entityId);
        const outlookMods = computeBackgroundOutlookModifiers(
          country.backgroundPolicyOutlook,
          turn
        );
        const effectiveTrendGrowth =
          country.trendGrowth !== undefined
            ? country.trendGrowth + outlookMods.growthDelta
            : outlookMods.growthDelta !== 0
              ? outlookMods.growthDelta
              : undefined;
        const effectiveTradeExposure =
          outlookMods.tradeExposureDelta !== 0
            ? Math.min(0.95, Math.max(0.05, country.tradeExposure + outlookMods.tradeExposureDelta))
            : country.tradeExposure;
        const effectiveStability =
          outlookMods.stabilityDelta !== 0
            ? Math.min(0.95, Math.max(0.15, country.stability + outlookMods.stabilityDelta))
            : country.stability;
        // Annual trend growth since the last tick (2027 background countries;
        // documents without a trend return null and keep their sectors).
        const trendSectors = advanceMacroGrowth({
          sectors: country.sectors,
          trendGrowth: effectiveTrendGrowth,
          shockModifier,
          lastTickTurn: country.lastMacroTickTurn,
          turn,
          turnsPerYear: MACRO_TURNS_PER_YEAR,
        });
        // Capacity follows the exports that really sold on funded turns since
        // the last tick (background countries only; 1 everywhere else).
        const tradeFactor = tradeCapacityFactorAtTick({
          fundedTrade: country.fundedTrade,
          lastTickTurn: country.lastMacroTickTurn,
          tradeExposure: effectiveTradeExposure,
        });
        const grownSectors =
          tradeFactor === 1
            ? trendSectors
            : scaleMacroCapacity(trendSectors ?? country.sectors, tradeFactor);
        const outputFactor = realizedOutputFactor(effectiveStability, shockModifier);
        const nation: BackgroundNationUpdate | null = nationContext
          ? advanceBackgroundNation(
              country,
              nationContext,
              turn,
              macroAggregateOutput(grownSectors ?? country.sectors, outputFactor)
            )
          : null;
        if (nation?.indexMark) indexMarks.push(nation.indexMark);
        if (nation?.events.some((event) => event.kind === "election")) {
          nationalElections.push(country.entityId);
        }
        const foreignPlan =
          foreignContext && isBackgroundNation(country)
            ? planBackgroundForeignPolicy(
                { ...country, tradeExposure: effectiveTradeExposure },
                nation?.set.nationalPolitics ?? country.nationalPolitics,
                foreignContext,
                turn
              )
            : null;
        if (foreignPlan) foreignPlans.push(foreignPlan);
        return {
          updateOne: {
            filter: { _id: country._id },
            update: {
              $set: {
                ...(grownSectors ? { sectors: grownSectors } : {}),
                contribution: computeMacroContribution(
                  {
                    ...country,
                    ...(grownSectors ? { sectors: grownSectors } : {}),
                    stability: effectiveStability,
                    tradeExposure: effectiveTradeExposure,
                    shockModifier,
                  },
                  turn
                ),
                realizedOutputFactor: outputFactor,
                ...(persistExposure ? { livingConflictExposure: exposure } : {}),
                ...(nation?.set ?? {}),
                ...(foreignPlan ? { foreignPolicy: foreignPlan.state } : {}),
                lastMacroTickTurn: turn,
                updatedAt: now,
              },
            },
          },
        };
      }),
      { ordered: false }
    );
    await Promise.all([countryWrite, markNationalIndexFunds(db, indexMarks, turn, now)]);
    if (foreignContext && foreignPlans.length > 0) {
      foreignPolicy = await applyBackgroundForeignPolicy(
        db,
        foreignPlans,
        foreignContext,
        turn,
        now
      );
    }
  }

  return {
    countriesConsidered: countries.length,
    countriesUpdated: updatedEntityIds.length,
    updatedEntityIds,
    ...(nationalElections.length > 0 ? { nationalElections } : {}),
    ...(foreignPolicy ? { foreignPolicy } : {}),
  };
}
